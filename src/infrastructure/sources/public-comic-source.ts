import { z } from "zod";
import type { SourceProvider, SourceSearchQuery, SourceSearchResult } from "@/application/source-ports";
import type { ResourceItem } from "@/domain/resource";
import type { SourceConfig } from "@/domain/source";
import { parseDownloadTarget } from "@/shared/validation";
import { withRequestTimeout } from "../metadata/abortable-request";
import { createJsonFetcher } from "../metadata/json-transport";
import { createTextFetcher } from "../feeds/text-transport";
import { sourceCatalogueTitleSearch } from "./source-matching";
import { content, descendants, hasClass, parseHtml } from "./manga-html";

const origins = { komiic: "https://komiic.com", manhuagui: "https://www.manhuagui.com" };
const queries = {
  searchComicAndAuthorQuery: "($keyword: String!) { searchComicsAndAuthors(keyword: $keyword) { comics { id title imageUrl authors { name } } } }",
  comicByIds: "($comicIds: [ID]!) { comicByIds(comicIds: $comicIds) { title } }",
  chapterByComicId: "($comicId: ID!) { chaptersByComicId(comicId: $comicId) { id serial type } }",
  imagesByChapterId: "($chapterId: ID!) { imagesByChapterId(chapterId: $chapterId) { kid } }",
};
const id = z.string().regex(/^[1-9]\d{0,11}$/);
const searchResult = z.object({ searchComicsAndAuthors: z.object({ comics: z.array(z.object({
  id, title: z.string(), imageUrl: z.string().nullish(), authors: z.array(z.object({ name: z.string() })).nullish(),
})) }) });
const chapterResult = z.object({ chaptersByComicId: z.array(z.object({
  id, serial: z.union([z.string(), z.number()]), type: z.string(),
})) });
const pagesResult = z.object({ imagesByChapterId: z.array(z.object({ kid: z.string().min(1).max(512) })).min(1).max(1000) });
type Work = { id: string; title: string; coverUrl?: string; authors?: string[] };
type Chapter = { id: string; name: string; volume?: boolean };

async function query(operationName: keyof typeof queries, variables: Record<string, string | string[]>, signal?: AbortSignal) {
  return withRequestTimeout(12000, signal, async (requestSignal) => {
    const response = await createJsonFetcher()(origins.komiic + "/api/query", {
      method: "POST", timeoutMs: 12000, signal: requestSignal, headers: { "Content-Type": "application/json", Referer: origins.komiic + "/" },
      body: JSON.stringify({ operationName, variables, query: "query " + operationName + queries[operationName] }),
    });
    if (response.status !== 200) throw new Error("Komiic 请求失败，HTTP " + response.status);
    const result = z.object({ data: z.unknown(), errors: z.array(z.unknown()).optional() }).parse(await response.json());
    if (!result.data || result.errors?.length) throw new Error("Komiic 未开放此内容或查询额度已用完，请稍后再试");
    return result.data;
  });
}

async function html(path: string, signal?: AbortSignal) {
  return withRequestTimeout(12000, signal, async (requestSignal) => {
    const response = await createTextFetcher()(origins.manhuagui + path, {
      signal: requestSignal, headers: { Referer: origins.manhuagui + "/", "User-Agent": globalThis.navigator?.userAgent || "ACGN Hub" },
    });
    if (response.status !== 200) throw new Error("漫画柜请求失败，HTTP " + response.status);
    const body = await response.text();
    if (body.length > 4_000_000 || /cf-chl-|<title>Just a moment/i.test(body)) throw new Error("漫画柜页面过大或需要原站验证");
    return body;
  });
}

// Read only the chapter data table. Never evaluate scripts from a catalogue.
export async function cabinetPages(body: string): Promise<string[]> {
  const packed = body.match(/\}\(\s*'((?:[^'\\]|\\.){1,160000})'\s*,\s*(\d+)\s*,\s*(\d+)\s*,\s*'([A-Za-z0-9+/=]{1,32000})'/);
  let text = body;
  if (packed) {
    const radix = Number(packed[2]), count = Number(packed[3]);
    if (radix < 2 || radix > 62 || count > 8000) throw new Error("漫画柜图片索引无效");
    const { default: lz } = await import("lz-string");
    const table = lz.decompressFromBase64(packed[4])?.split("|");
    if (!table || table.length < count) throw new Error("漫画柜图片列表不完整");
    const symbols = "0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ";
    let length = 0;
    text = packed[1].replace(/\\'/g, "'").replace(/\\\\/g, "\\").replace(/\b[0-9a-zA-Z]+\b/g, (token) => {
      let index = 0;
      for (const digit of token) {
        const n = symbols.indexOf(digit);
        if (n >= radix || index >= count) return token;
        index = index * radix + n;
      }
      const value = index < count && table[index] || token;
      if ((length += value.length) > 500_000) throw new Error("漫画柜图片索引过大");
      return value;
    });
  }
  const fragment = text.match(/SMH\.imgData\(\s*(\{[^\r\n]{1,500000}?\})\s*\)/)?.[1];
  if (!fragment) throw new Error("漫画柜未提供公开图片列表，请检查访问权限");
  const data = z.object({
    path: z.string().regex(/^\/(?!\/)[^?#\\]*\/$/), files: z.array(z.string().regex(/^[^/?#\\]+$/)).min(1).max(1000),
    sl: z.object({ e: z.coerce.number().int().positive(), m: z.string().min(1) }),
  }).parse(JSON.parse(fragment));
  return data.files.map((file) => {
    const url = new URL("https://us.hamreus.com" + data.path + file);
    url.searchParams.set("e", String(data.sl.e));
    url.searchParams.set("m", data.sl.m);
    return url.href;
  });
}

export class PublicComicSource implements SourceProvider {
  readonly supportedTypes: ["manga"] = ["manga"];
  readonly id: string;
  readonly name: string;
  private readonly origin: string;
  private readonly works = new Map<string, Work>();
  private readonly chapters = new Map<string, ResourceItem>();

  constructor(config: Pick<SourceConfig, "url" | "type">) {
    if (config.type !== "komiic" && config.type !== "manhuagui") throw new Error("未知漫画来源");
    this.origin = origins[config.type];
    this.name = config.type === "komiic" ? "Komiic" : "漫画柜";
    if (new URL(config.url).href !== this.origin + "/") throw new Error(this.name + " 地址固定为 " + this.origin);
    this.id = config.type + ":" + this.origin;
  }

  private async lookup(keyword: string, signal?: AbortSignal): Promise<Work[]> {
    if (this.origin === origins.komiic) {
      const data = searchResult.parse(await query("searchComicAndAuthorQuery", { keyword }, signal));
      return data.searchComicsAndAuthors.comics.map((book) => ({
        id: book.id, title: book.title, coverUrl: book.imageUrl || undefined, authors: book.authors?.map((a) => a.name),
      }));
    }
    const root = parseHtml(await html("/s/" + encodeURIComponent(keyword) + "_p1.html", signal));
    const books = new Map<string, Work>();
    for (const a of descendants(root).filter((node) => node.tag === "a")) {
      const item = /^\/comic\/([1-9]\d{0,11})\/?$/.exec(a.attributes.href)?.[1];
      if (!item) continue;
      const img = a.children.find((n) => n.tag === "img");
      const title = (a.attributes.title || img?.attributes.alt || content(a)).trim();
      const cover = img?.attributes["data-src"] || img?.attributes.src;
      if (title && !books.has(item)) books.set(item, {
        id: item, title, ...(cover?.startsWith("//") ? { coverUrl: "https:" + cover } : {}),
      });
    }
    return [...books.values()];
  }

  async search(input: SourceSearchQuery): Promise<SourceSearchResult[]> {
    if (input.mediaType !== "manga") return [];
    const search = sourceCatalogueTitleSearch(input.keyword, input.aliases);
    const matches = new Map<string, Work>();
    for (const term of search.terms) {
      for (const work of await this.lookup(term, input.signal)) {
        if (search.match(work.title).score > 0) matches.set(work.id, work);
      }
      if ([...matches.values()].some((w) => search.match(w.title).score >= 100)) break;
    }
    return [...matches.values()].sort((a, b) => search.match(b.title).score - search.match(a.title).score).slice(0, 24).map((w) => {
      this.works.set(w.id, w);
      return { sourceId: this.id, sourceItemId: w.id, title: w.title, coverUrl: w.coverUrl, raw: { authors: w.authors ?? [] } };
    });
  }

  async listResources(sourceItemId: string, signal?: AbortSignal): Promise<ResourceItem[]> {
    const comicId = id.parse(sourceItemId);
    let title = this.works.get(comicId)?.title;
    let chapters: Chapter[];
    if (this.origin === origins.komiic) {
      if (!title) title = z.object({ comicByIds: z.array(z.object({ title: z.string() })).min(1) }).parse(await query("comicByIds", { comicIds: [comicId] }, signal)).comicByIds[0].title;
      const data = chapterResult.parse(await query("chapterByComicId", { comicId }, signal));
      chapters = data.chaptersByComicId.map((c) => ({
        id: c.id, volume: c.type === "book", name: /^\d+(\.\d+)?$/.test(String(c.serial))
          ? "第" + c.serial + (c.type === "book" ? "卷" : "话") : String(c.serial),
      }));
    } else {
      const nodes = descendants(parseHtml(await html("/comic/" + comicId + "/", signal)));
      const heading = nodes.find((n) => n.tag === "h1");
      if (heading) title = content(heading).trim() || title;
      const links = new Map<string, Chapter>();
      for (const list of nodes.filter((n) => hasClass(n, "chapter-list"))) {
        for (const a of descendants(list).filter((n) => n.tag === "a")) {
          const match = /^\/comic\/(\d+)\/([1-9]\d{0,11})\.html$/.exec(a.attributes.href);
          if (match?.[1] !== comicId) continue;
          const name = (a.attributes.title || content(a)).trim().replace(/\s*[（(]\d+\s*P[）)]$/i, "");
          if (name) links.set(match[2], { id: match[2], name, volume: /卷|巻/.test(name) });
        }
      }
      chapters = [...links.values()];
    }
    if (!title || !chapters.length) throw new Error(this.name + " 暂无可读取的公开目录");
    const seriesTitle = title;
    return chapters.map((entry): ResourceItem => {
      const number = Number(entry.name.match(/\d+(?:\.\d+)?/)?.[0]);
      const resource: ResourceItem = {
        id: this.id + ":" + comicId + ":" + entry.id, sourceId: this.id, sourceItemId: comicId,
        title: seriesTitle + " · " + entry.name, protocol: "http", format: "CBZ", language: "zh",
        ...(Number.isFinite(number) ? entry.volume ? { volume: number } : { chapter: number } : {}),
        targetUrl: this.origin + "/comic/" + comicId + (this.origin === origins.komiic
          ? "/chapter/" + entry.id + "/images/all" : "/" + entry.id + ".html"),
        metadata: { provider: this.name, seriesTitle, chapterName: entry.name, chapterId: entry.id, chapterCount: chapters.length, downloadMode: "manga_cbz" },
        createdAt: new Date().toISOString(),
      };
      this.restoreResource(resource);
      return resource;
    }).sort((a, b) => (a.chapter ?? a.volume ?? Infinity) - (b.chapter ?? b.volume ?? Infinity));
  }

  restoreResource(resource: ResourceItem) {
    if (resource.sourceId !== this.id || !id.safeParse(resource.sourceItemId).success || !id.safeParse(resource.metadata.chapterId).success) return;
    if (resource.id !== this.id + ":" + resource.sourceItemId + ":" + resource.metadata.chapterId) return;
    this.chapters.set(resource.id, resource);
  }

  private resource(key: string) {
    const resource = this.chapters.get(key);
    if (!resource) throw new Error("请重新读取漫画目录");
    return resource;
  }

  async resolve(key: string) { return parseDownloadTarget(this.resource(key).targetUrl); }

  async prepareMangaDownload(key: string, signal?: AbortSignal) {
    const item = this.resource(key);
    const chapterId = id.parse(item.metadata.chapterId);
    const path = "/comic/" + item.sourceItemId + "/";
    const komiic = this.origin === origins.komiic;
    const imageUrls = komiic
      ? pagesResult.parse(await query("imagesByChapterId", { chapterId }, signal)).imagesByChapterId.map(({ kid }) => this.origin + "/api/image/" + encodeURIComponent(kid))
      : await cabinetPages(await html(path + chapterId + ".html", signal));
    return { title: String(item.metadata.seriesTitle), chapter: String(item.metadata.chapterName), imageUrls,
      referer: this.origin + (komiic ? path + "chapter/" + chapterId + "/images/all" : "/") };
  }

  async healthCheck() {
    const checkedAt = new Date().toISOString();
    try {
      const ok = (await this.lookup("海賊王")).length > 0;
      return { checkedAt, ok, message: ok ? "公开目录可用，图片权限需逐章确认" : "未取得目录，请检查原站状态" };
    } catch { return { checkedAt, ok: false, message: this.name + " 暂时无法访问" }; }
  }
}
