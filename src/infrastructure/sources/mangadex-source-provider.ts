import { throwIfAborted } from "@/shared/abort-signals";
import { MinIntervalLimiter } from "@/infrastructure/metadata/rate-limiter";
import { withRequestTimeout } from "@/infrastructure/metadata/abortable-request";
import { z } from "zod";
import type { SourceHealth, SourceProvider, SourceSearchQuery, SourceSearchResult } from "@/application/source-ports";
import type { DownloadTarget } from "@/domain/download";
import type { MangaChapterDescriptor } from "@/domain/manga";
import type { MediaType } from "@/domain/media";
import type { ResourceItem } from "@/domain/resource";
import { createJsonFetcher, type JsonFetcher } from "@/infrastructure/metadata/json-transport";
import { parseDownloadTarget } from "@/shared/validation";
import { sourceCatalogueTitleSearch } from "./source-matching";
import { isMangaDexLinkInput, mangaDexWorkId, normalizeMangaDexId } from "./mangadex-links";

// Catalogue searches, paged feeds and @Home lookups share the public API.
const apiLimiter = new MinIntervalLimiter(250);

class MangaDexUnavailable extends Error {}

const mangaSchema = z.object({
  id: z.string().min(1),
  attributes: z.object({
    title: z.record(z.string(), z.string()).default({}),
    altTitles: z.array(z.record(z.string(), z.string())).default([]),
    year: z.number().int().optional().nullable(),
  }).passthrough(),
  relationships: z.array(z.object({
    type: z.string(),
    attributes: z.object({ fileName: z.string().optional() }).passthrough().optional(),
  }).passthrough()).default([]),
}).passthrough();

const mangaSearchResponseSchema = z.object({
  result: z.string(),
  data: z.array(mangaSchema).default([]),
}).passthrough();
const mangaDetailResponseSchema = z.object({ result: z.literal("ok"), data: mangaSchema });

const chapterSchema = z.object({
  id: z.string().min(1),
  attributes: z.object({
    title: z.string().nullable().optional(),
    chapter: z.string().nullable().optional(),
    volume: z.string().nullable().optional(),
    translatedLanguage: z.string().default(""),
    pages: z.number().int().nonnegative().default(0),
    externalUrl: z.string().nullish(),
  }).passthrough(),
}).passthrough();

const chapterFeedResponseSchema = z.object({
  result: z.string(),
  data: z.array(chapterSchema).default([]),
  total: z.number().nonnegative().optional(),
}).passthrough();

const atHomeResponseSchema = z.object({
  result: z.string(),
  baseUrl: z.string().url(),
  chapter: z.object({
    hash: z.string().min(1),
    data: z.array(z.string().min(1)).default([]),
  }).passthrough(),
}).passthrough();

type Manga = z.infer<typeof mangaSchema>;
type Chapter = z.infer<typeof chapterSchema>;

interface MangaDexSourceProviderOptions {
  fetcher?: JsonFetcher;
  timeoutMs?: number;
}

interface ChapterEntry {
  resource: ResourceItem;
  chapterId: string;
}

/**
 * MangaDex adapter. It follows the public API flow used by open-source
 * MangaDex downloaders: title search -> chapter feed -> @Home page images.
 */
export class MangaDexSourceProvider implements SourceProvider {
  readonly id: string;
  readonly name = "MangaDex 漫画";
  readonly supportedTypes: MediaType[] = ["manga"];
  private readonly baseUrl: string;
  private readonly fetcher: JsonFetcher;
  private readonly timeoutMs: number;
  private readonly manga = new Map<string, Manga>();
  private readonly chapters = new Map<string, ChapterEntry>();

  constructor(baseUrl = "https://api.mangadex.org", options: MangaDexSourceProviderOptions = {}) {
    const parsed = new URL(baseUrl);
    if (!["http:", "https:"].includes(parsed.protocol) || parsed.username || parsed.password) {
      throw new Error("MangaDex API 地址必须是不带认证信息的 HTTP/HTTPS 地址");
    }
    this.baseUrl = parsed.origin;
    this.id = "mangadex:" + this.baseUrl;
    this.fetcher = options.fetcher ?? createJsonFetcher();
    this.timeoutMs = options.timeoutMs ?? 15_000;
  }

  async search(query: SourceSearchQuery): Promise<SourceSearchResult[]> {
    if (query.mediaType !== "manga") return [];
    const directId = mangaDexWorkId(query.keyword, this.baseUrl);
    if (directId) {
      const work = await this.loadMangaById(directId, query.signal);
      this.manga.clear();
      this.chapters.clear();
      return [this.rememberWork(work)];
    }
    if (isMangaDexLinkInput(query.keyword)) return [];
    const { terms, match, fallbackTerm } = sourceCatalogueTitleSearch(query.keyword, query.aliases);
    if (!terms.length) return [];
    const result = new Map<string, { item: Manga; score: number }>();
    let succeeded = false;
    let failure: unknown;
    for (const keyword of terms) {
      if (keyword === fallbackTerm && !succeeded) break;
      let items: Manga[];
      try {
        items = await this.searchManga(keyword, query.signal);
        succeeded = true;
      } catch (cause) {
        throwIfAborted(query.signal);
        if (cause instanceof MangaDexUnavailable) {
          if (result.size) break;
          throw cause;
        }
        failure = cause;
        continue;
      }
      for (const item of items) {
        const { score } = match(preferredTitle(item), titleAliases(item));
        if (score <= 0) continue;
        result.set(item.id, { item, score });
      }
      if ([...result.values()].some(({ score }) => score >= 100)) break;
    }
    if (!succeeded && failure) throw failure;
    this.manga.clear();
    this.chapters.clear();
    return [...result.values()].sort((left, right) => right.score - left.score).slice(0, 12).map(({ item }) => this.rememberWork(item));
  }

  async listResources(sourceItemId: string, signal?: AbortSignal): Promise<ResourceItem[]> {
    let item = this.manga.get(sourceItemId);
    if (!item) {
      item = await this.loadMangaById(sourceItemId, signal);
      this.manga.set(sourceItemId, item);
    }
    const chapters = await this.loadChapters(sourceItemId, signal);
    const result: ResourceItem[] = [];
    for (const chapter of chapters) {
      if (!chapter.attributes.pages || chapter.attributes.externalUrl) continue;
      const language = chapter.attributes.translatedLanguage || "";
      const scanlationGroupIds = chapterScanlationGroups(chapter.relationships);
      const credits = chapterCredits(chapter.relationships);
      const chapterName = formatChapter(chapter) + (credits ? " · " + credits : "");
      const chapterNumber = parseNumber(chapter.attributes.chapter);
      const volumeNumber = parseNumber(chapter.attributes.volume);
      const resource: ResourceItem = {
        id: "mangadex:" + sourceItemId + ":" + chapter.id,
        sourceId: this.id,
        sourceItemId,
        title: preferredTitle(item) + " · " + chapterName,
        protocol: "http",
        targetUrl: "https://mangadex.org/chapter/" + chapter.id,
        ...(chapterNumber !== undefined ? { chapter: chapterNumber } : {}),
        ...(volumeNumber !== undefined ? { volume: volumeNumber } : {}),
        language,
        format: "CBZ",
        metadata: {
          provider: "MangaDex",
          downloadMode: "manga_cbz",
          mangaId: sourceItemId,
          chapterId: chapter.id,
          chapterName,
          seriesTitle: preferredTitle(item),
          translatedLanguage: language,
          ...(scanlationGroupIds ? { scanlationGroupIds } : {}),
          pages: chapter.attributes.pages,
        },
        createdAt: new Date().toISOString(),
      };
      this.chapters.set(resource.id, { resource, chapterId: chapter.id });
      result.push(resource);
    }
    // Resolve @Home only on reading or download. Probing every
    // chapter here adds many requests and hides valid entries on outages.
    if (!result.length) throw new Error("MangaDex 已连接并找到作品，但中、日、英目录中没有可下载图片章节。站外链接和零页章节无法在应用内阅读，请换一部作品或来源。");
    return result
      .sort((left, right) => mangaLanguageScore(right.language) - mangaLanguageScore(left.language) || (left.chapter ?? 0) - (right.chapter ?? 0));
  }

  restoreResource(resource: ResourceItem): void {
    if (resource.sourceId !== this.id || resource.metadata.provider !== "MangaDex") return;
    const chapterId = metadataString(resource, "chapterId");
    if (!chapterId) throw new Error("已保存的 MangaDex 章节缺少标识，请重新搜索资源");
    this.chapters.set(resource.id, { resource, chapterId });
  }

  async resolve(resourceId: string): Promise<DownloadTarget> {
    const entry = this.chapters.get(resourceId);
    if (!entry) throw new Error("MangaDex 章节已过期，请重新刷新来源");
    return parseDownloadTarget(entry.resource.targetUrl);
  }

  async prepareMangaDownload(resourceId: string, signal?: AbortSignal): Promise<MangaChapterDescriptor> {
    const entry = this.chapters.get(resourceId);
    if (!entry) throw new Error("MangaDex 章节已过期，请重新刷新来源");
    const response = atHomeResponseSchema.parse(await this.fetchJson(this.baseUrl + "/at-home/server/" + encodeURIComponent(entry.chapterId), signal));
    if (response.result !== "ok") throw new Error("MangaDex 章节图片服务不可用");
    const imageUrls = response.chapter.data.map((fileName) => response.baseUrl + "/data/" + response.chapter.hash + "/" + encodeURIComponent(fileName));
    if (!imageUrls.length) throw new Error("MangaDex 章节没有可下载图片");
    return {
      imageUrls,
      title: metadataString(entry.resource, "seriesTitle") || "MangaDex",
      chapter: metadataString(entry.resource, "chapterName") || "章节",
      referer: "https://mangadex.org/",
    };
  }

  async healthCheck(): Promise<SourceHealth> {
    const checkedAt = new Date().toISOString();
    try {
      const response = await this.fetchJson(this.baseUrl + "/manga?title=" + encodeURIComponent("One Piece") + "&limit=1");
      const parsed = mangaSearchResponseSchema.safeParse(response);
      if (!parsed.success || parsed.data.result !== "ok") throw new Error("MangaDex API 响应无效");
      return { ok: true, checkedAt, message: "搜索接口连接正常；具体章节的图片可用性将在下载时检查" };
    } catch (cause) {
      return { ok: false, checkedAt, message: cause instanceof Error ? cause.message : "MangaDex API 不可用" };
    }
  }

  private async searchManga(keyword: string, signal?: AbortSignal): Promise<Manga[]> {
    const url = this.baseUrl + "/manga?title=" + encodeURIComponent(keyword) + "&limit=24&offset=0&order[relevance]=desc&includes[]=cover_art";
    const parsed = mangaSearchResponseSchema.safeParse(await this.fetchJson(url, signal));
    if (!parsed.success || parsed.data.result !== "ok") throw new Error("MangaDex 搜索响应无效");
    return parsed.data.data;
  }

  private async loadMangaById(sourceItemId: string, signal?: AbortSignal): Promise<Manga> {
    const url = this.baseUrl + "/manga/" + encodeURIComponent(sourceItemId) + "?includes[]=cover_art";
    const response = mangaDetailResponseSchema.safeParse(await this.fetchJson(url, signal));
    if (!response.success) throw new Error("MangaDex 作品详情不可用，请检查来源作品 ID");
    const item = response.data.data;
    const expected = normalizeMangaDexId(sourceItemId);
    const matches = expected ? normalizeMangaDexId(item.id) === expected : item.id === sourceItemId;
    if (!matches || (item.type !== undefined && item.type !== "manga")) throw new Error("MangaDex 返回的作品 ID 与请求不匹配");
    return item;
  }

  private rememberWork(item: Manga): SourceSearchResult {
    this.manga.set(item.id, item);
    const coverFile = item.relationships.find((relationship) => relationship.type === "cover_art")?.attributes?.fileName;
    return {
      sourceId: this.id,
      sourceItemId: item.id,
      title: preferredTitle(item),
      ...(coverFile ? { coverUrl: "https://uploads.mangadex.org/covers/" + item.id + "/" + encodeURIComponent(coverFile) + ".256.jpg" } : {}),
      ...(typeof item.attributes.year === "number" ? { releaseYear: item.attributes.year } : {}),
      raw: { ...item, chineseTitle: chineseTitle(item) },
    };
  }

  private async loadChapters(mangaId: string, signal?: AbortSignal): Promise<Chapter[]> {
    const languages = ["zh", "zh-hk", "zh-tw", "ja", "en"];
    const query = languages.map((language) => "translatedLanguage[]=" + encodeURIComponent(language)).join("&");
    const chapters = new Map<string, Chapter>();
    for (let offset = 0; offset < 2_000; offset += 100) {
      const url = this.baseUrl + "/manga/" + encodeURIComponent(mangaId) + "/feed?limit=100&offset=" + offset + "&order[volume]=asc&order[chapter]=asc&includes[]=scanlation_group&" + query;
      const parsed = chapterFeedResponseSchema.safeParse(await this.fetchJson(url, signal));
      if (!parsed.success || parsed.data.result !== "ok") throw new Error("MangaDex 章节列表响应无效");
      const before = chapters.size;
      for (const chapter of parsed.data.data) chapters.set(chapter.id, chapter);
      if (parsed.data.data.length < 100 || chapters.size === before ||
        (parsed.data.total !== undefined && offset + 100 >= parsed.data.total)) break;
    }
    return [...chapters.values()].sort((left, right) => chapterSortValue(left) - chapterSortValue(right));
  }

  private async fetchJson(url: string, caller?: AbortSignal): Promise<unknown> {
    if (this.baseUrl === "https://api.mangadex.org") await apiLimiter.wait(caller);
    try {
      return await withRequestTimeout(this.timeoutMs, caller, async (signal) => {
        const response = await this.fetcher(url, {
          method: "GET", headers: { Accept: "application/json" }, timeoutMs: this.timeoutMs, signal,
        });
        if (response.status === 429) throw new MangaDexUnavailable("MangaDex 请求过于频繁（HTTP 429），请稍后再试。");
        if (response.status === 403) throw new MangaDexUnavailable("MangaDex 暂时拒绝访问（HTTP 403），请稍后在原站确认。");
        if (response.status < 200 || response.status >= 300) throw new Error("MangaDex API HTTP " + response.status);
        return response.json();
      });
    } catch (cause) {
      throwIfAborted(caller);
      if (cause instanceof SyntaxError) throw new MangaDexUnavailable("MangaDex API 未返回有效数据，可能需要浏览器验证或正在维护。");
      if (typeof cause === "string" && (cause.startsWith("[NETWORK_") || cause.startsWith("MangaDex API "))) {
        throw new MangaDexUnavailable(cause);
      }
      if (cause instanceof Error && cause.name === "TimeoutError") throw new MangaDexUnavailable("MangaDex 请求超时，请稍后重试。");
      throw cause;
    }
  }
}

function titleAliases(item: Manga): string[] {
  return [
    ...Object.values(item.attributes.title),
    ...item.attributes.altTitles.flatMap((value) => Object.values(value)),
  ];
}

function chineseTitle(item: Manga): string | undefined {
  for (const lang of ["zh", "zh-hk", "zh-tw"]) {
    const title = item.attributes.title[lang] || item.attributes.altTitles.find((alias) => alias[lang])?.[lang];
    if (title?.trim()) return title.trim();
  }
}

function preferredTitle(item: Manga): string {
  const titles = item.attributes.title;
  const translated = item.attributes.altTitles.find((alias) => alias.zh)?.zh
    || item.attributes.altTitles.find((alias) => alias["zh-hk"])?.["zh-hk"];
  return titles.zh || titles["zh-hk"] || titles["zh-tw"] || titles.en || translated || Object.values(titles)[0] || item.id;
}

function chapterCredits(relationships: unknown): string {
  if (!Array.isArray(relationships)) return "";
  const names = relationships.flatMap((entry) => {
    const name = entry?.attributes?.name;
    return entry?.type === "scanlation_group" && typeof name === "string" && name.trim() ? [name.trim()] : [];
  });
  return [...new Set(names)].join(" / ");
}

function chapterScanlationGroups(relationships: unknown): string[] | undefined {
  if (!Array.isArray(relationships)) return;
  const ids = new Set<string>();
  for (const relation of relationships) {
    if (relation?.type !== "scanlation_group") continue;
    const id = typeof relation.id === "string" ? normalizeMangaDexId(relation.id) : undefined;
    if (!id) return;
    ids.add(id);
    if (ids.size > 32) return;
  }
  return [...ids].sort();
}

function formatChapter(chapter: Chapter): string {
  const volume = chapter.attributes.volume ? "Vol." + chapter.attributes.volume + " " : "";
  const number = chapter.attributes.chapter ? "Ch." + chapter.attributes.chapter : "Oneshot";
  const title = chapter.attributes.title?.trim();
  return volume + number + (title ? " · " + title : "") + " [" + (chapter.attributes.translatedLanguage || "unknown") + "]";
}

function chapterSortValue(chapter: Chapter): number {
  const value = parseNumber(chapter.attributes.chapter);
  return value ?? Number.MAX_SAFE_INTEGER;
}

function parseNumber(value: string | null | undefined): number | undefined {
  if (!value?.trim()) return undefined;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function metadataString(resource: ResourceItem, key: string): string {
  const value = resource.metadata[key];
  return typeof value === "string" ? value.trim() : "";
}

function mangaLanguageScore(language: string | undefined): number {
  return language === "zh" ? 3 : language === "zh-hk" || language === "zh-tw" ? 2 : language === "en" ? 1 : 0;
}

function normalize(value: string): string {
  return value.normalize("NFKC").toLocaleLowerCase().replace(/[\p{P}\p{S}\s]+/gu, "");
}
