import { z } from "zod";
import type { SourceHealth, SourceProvider, SourceSearchQuery, SourceSearchResult, SourceSearchPage } from "@/application/source-ports";
import type { DownloadTarget } from "@/domain/download";
import type { MediaType } from "@/domain/media";
import type { ResourceItem } from "@/domain/resource";
import { sanitizeFileName } from "@/domain/organization";
import { createJsonFetcher, type JsonFetcher } from "@/infrastructure/metadata/json-transport";
import { abortableRequest } from "@/infrastructure/metadata/abortable-request";
import { timeoutSignal, anySignal, disposeAbortSignal, throwIfAborted } from "@/shared/abort-signals";
import { sourceSearchTerms } from "./source-matching";
import { matchesGalgameTitle } from "./galgame-title-matching";

export const LETMOE_BASE = "https://www.letmoe.com";
const positiveId = z.number().int().positive().safe().max(999_999_999_999);
const idPattern = /^[1-9]\d{0,11}$/;
const string = z.string().max(8_000).nullish().transform((value) => value ?? "");
const strings = z.array(z.string().max(100)).max(40).nullish().transform((value) => value ?? []);
const gameSchema = z.object({
  id: positiveId, name_zh_cn: string, name_zh_tw: string, name_ja_jp: string, name_en_us: string,
  name: string, release_date: string, portrait_hash: string,
  catalog: z.object({ medium: string, titles: z.array(z.object({ title: string })).max(500).default([]) }).nullish(),
});
const editionSchema = z.object({
  id: positiveId, game_id: positiveId, title: string, game_name: string, resource_type: string, status: string,
  language: strings, platform: strings, runtime: strings, version_label: string,
  description_html: z.string().max(200_000).nullish().transform((value) => value ?? ""),
  install_note_html: z.string().max(100_000).nullish().transform((value) => value ?? ""),
  file_size_bytes: z.number().int().nonnegative().safe().nullish(), file_size_text: string,
  direct_mirror_count: z.number().int().nonnegative().max(1_000).default(0),
  mirror_count: z.number().int().nonnegative().max(1_000).default(0),
  download_blocked: z.boolean().default(false), download_blocked_at: z.unknown().optional(), download_block_reason: string,
  created: string, updated: string, checksum_blake3: string,
});
const fileSchema = z.object({
  mirror_id: positiveId, state: string,
  file_count: z.number().int().nonnegative().max(1_000_000).default(0),
  total_bytes: z.number().int().nonnegative().safe().optional(),
  entries: z.array(z.object({ path: z.string().max(4_096), size: z.number().int().nonnegative().safe() })).max(50_000),
  truncated: z.boolean().default(false),
});
const mirrorSchema = z.object({ id: positiveId, kind: string, url_or_s3_key: z.string().max(16_384) });
type Game = z.infer<typeof gameSchema>;
type Edition = z.infer<typeof editionSchema>;
type Archive = z.infer<typeof fileSchema>;
const LANGUAGES: Record<string, string> = { "zh-cn": "简体中文", "zh-tw": "繁体中文", "ja-jp": "日文", "en-us": "英文" };
const PLATFORMS: Record<string, string> = { win: "Windows", and: "Android", mac: "macOS", lin: "Linux", ios: "iOS", swi: "Switch", web: "网页" };
const TYPES: Record<string, string> = { game: "游戏本体", patch: "补丁", trial: "试玩版", demo: "试玩版", collection: "合集", save: "存档", ost: "原声", other: "其它资源" };
export interface LetMoeSourceProviderOptions { fetcher?: JsonFetcher; signal?: AbortSignal; timeoutMs?: number; operationTimeoutMs?: number }

/** Read-only public site catalogue. Reveal is a download action and is called only by resolve. */
export class LetMoeSourceProvider implements SourceProvider {
  readonly id = "letmoe:" + LETMOE_BASE;
  readonly name = "LetMoe · 一起萌";
  readonly supportedTypes: MediaType[] = ["visual_novel"];
  private readonly fetcher: JsonFetcher;
  private readonly signal?: AbortSignal;
  private readonly timeoutMs: number;
  private readonly operationTimeoutMs: number;
  private readonly pageSizes = new Map<string, number>();

  constructor(baseUrl = LETMOE_BASE, options: LetMoeSourceProviderOptions = {}) {
    let parsed: URL;
    try { parsed = new URL(baseUrl); } catch { throw new Error("LetMoe 来源地址必须是 https://www.letmoe.com"); }
    if (parsed.origin !== LETMOE_BASE || parsed.username || parsed.password || parsed.search || parsed.hash || !/^\/?$/.test(parsed.pathname)) {
      throw new Error("LetMoe 来源地址必须是 https://www.letmoe.com");
    }
    this.fetcher = options.fetcher ?? createJsonFetcher();
    this.signal = options.signal;
    this.timeoutMs = Number.isFinite(options.timeoutMs) ? Math.min(30_000, Math.max(500, options.timeoutMs!)) : 15_000;
    this.operationTimeoutMs = Number.isFinite(options.operationTimeoutMs) ? Math.min(60_000, Math.max(500, options.operationTimeoutMs!)) : 45_000;
  }

  async search(query: SourceSearchQuery): Promise<SourceSearchResult[]> {
    return (await this.searchPage(query)).items;
  }

  async searchPage(query: SourceSearchQuery): Promise<SourceSearchPage> {
    return this.withBudget((signal) => this.loadSearchPage(query, signal), query.signal);
  }

  private async loadSearchPage(query: SourceSearchQuery, operationSignal: AbortSignal): Promise<SourceSearchPage> {
    if (query.mediaType !== "visual_novel") return { items: [], hasMore: false };
    const page = query.page ?? 1;
    if (!Number.isSafeInteger(page) || page < 1 || page > 200) throw new Error("LetMoe 搜索页码无效");
    const input = query.keyword.trim();
    const explicit = parseInput(input);
    if (explicit) {
      if (page !== 1) return { items: [], hasMore: false };
      if (explicit.kind === "resource") {
        const edition = await this.loadEdition(explicit.id, operationSignal);
        const result = this.toSearchResult(await this.loadGame(String(edition.game_id), operationSignal));
        return { items: [{ ...result, sourceItemId: "resource:" + explicit.id, raw: { ...result.raw, selectedResourceId: explicit.id, selectedVersion: edition.title } }], hasMore: false };
      }
      return { items: [this.toSearchResult(await this.loadGame(explicit.id, operationSignal))], hasMore: false };
    }
    const terms = sourceSearchTerms(input, query.aliases, 3);
    if (!terms.length) return { items: [], hasMore: false };
    const details = new Map<number, Promise<Game>>();
    const waiting: Array<() => void> = [];
    let active = 0;
    const fetchDetail = async (id: number) => {
      if (active < 3) active++;
      else await new Promise<void>((ready) => waiting.push(ready));
      try {
        throwIfAborted(operationSignal);
        return await this.loadGame(String(id), operationSignal);
      } finally {
        const next = waiting.shift();
        if (next) next();
        else active--;
      }
    };
    const detail = (id: number) => {
      let pending = details.get(id);
      if (!pending) {
        pending = fetchDetail(id);
        details.set(id, pending);
      }
      return pending;
    };
    const responses = await Promise.allSettled(terms.map(async (term) => {
      const response = z.object({ items: z.array(z.unknown()).max(100), total: z.number().int().nonnegative() })
        .parse(await this.request(`/games?q=${encodeURIComponent(term)}&page=${page}`, operationSignal));
      if (page === 1 && response.items.length) {
        this.pageSizes.set(term, response.items.length);
        if (this.pageSizes.size > 50) this.pageSizes.delete(this.pageSizes.keys().next().value!);
      }
      const pageSize = this.pageSizes.get(term);
      const hasMore = page < 200 && response.items.length > 0 && (pageSize === undefined
        ? response.items.length < response.total : (page - 1) * pageSize + response.items.length < response.total);
      const lookupIds = new Set<number>();
      let aliasFailures = 0;
      let unreadableSummaries = 0;
      const candidates = await Promise.all(response.items.map(async (value) => {
        const parsed = gameSchema.safeParse(value);
        if (!parsed.success) { unreadableSummaries++; return; }
        if (parsed.data.catalog?.medium && parsed.data.catalog.medium !== "galgame") return;
        let game = parsed.data;
        if (!matchesGalgameTitle(terms, gameNames(game))) {
          if (!lookupIds.has(game.id) && lookupIds.size >= 8) return;
          lookupIds.add(game.id);
          // Search summaries omit catalog aliases. Verify those against the
          // exact game's detail rather than accepting unrelated fuzzy hits.
          try { game = await detail(game.id); }
          catch {
            throwIfAborted(this.signal);
            aliasFailures++;
            return;
          }
        }
        if (matchesGalgameTitle(terms, gameNames(game))) return game;
      }));
      const matches = candidates.filter((candidate): candidate is Game => candidate !== undefined);
      if (!matches.length && unreadableSummaries) throw new Error("LetMoe 返回的作品摘要格式异常，请稍后重新搜索。");
      if (!matches.length && aliasFailures) throw new Error("LetMoe 作品别名核对暂时失败，请稍后重新搜索。");
      return { items: matches, hasMore, partial: aliasFailures > 0 || unreadableSummaries > 0 };
    }));
    throwIfAborted(this.signal);
    if (responses.every((result) => result.status === "rejected")) throw responses[0].status === "rejected" ? responses[0].reason : new Error("LetMoe 搜索失败");
    const games = new Map<string, Game>();
    for (const result of responses) if (result.status === "fulfilled") for (const game of result.value.items) {
      const key = String(game.id);
      const previous = games.get(key);
      if (!previous || gameNames(game).length > gameNames(previous).length) games.set(key, game);
    }
    if (!games.size) {
      throwIfAborted(operationSignal);
      const failed = responses.find((result) => result.status === "rejected");
      if (failed?.status === "rejected") throw failed.reason;
    }
    const incomplete = responses.some((result) => result.status === "rejected" || result.value.partial);
    const warnings = [
      ...(incomplete ? ["部分检索或别名资料未能读取，已保留准确匹配的作品；可重新搜索补全。"] : []),
      ...(games.size > 100 ? ["本页不同别名的匹配超过 100 部，仅显示前 100 部，请缩小关键词。"] : []),
    ];
    return { items: [...games.values()].slice(0, 100).map((game) => {
      const result = this.toSearchResult(game);
      return warnings.length ? { ...result, raw: { ...result.raw, warnings } } : result;
    }),
      hasMore: responses.some((result) => result.status === "fulfilled" && result.value.hasMore) };
  }

  async listResources(sourceItemId: string): Promise<ResourceItem[]> {
    return this.withBudget((signal) => this.loadResources(sourceItemId, signal));
  }

  private async loadResources(sourceItemId: string, operationSignal: AbortSignal): Promise<ResourceItem[]> {
    const explicitResource = sourceItemId.match(/^resource:([1-9]\d{0,11})$/)?.[1];
    let game: Game;
    let ids: number[];
    let loadedEdition: Edition | undefined;
    let truncated = false;
    let pageFailed = false;
    if (explicitResource) {
      loadedEdition = await this.loadEdition(explicitResource, operationSignal);
      if (isBlocked(loadedEdition)) return [];
      game = await this.loadGame(String(loadedEdition.game_id), operationSignal);
      ids = [loadedEdition.id];
    } else {
      assertId(sourceItemId);
      game = await this.loadGame(sourceItemId, operationSignal);
      const seen = new Set<number>(); ids = [];
      for (let page = 1; page <= 5; page++) {
        let result: { items: Array<{ id: number }>; total: number };
        try {
          result = z.object({ items: z.array(z.object({ id: positiveId })).max(100), total: z.number().int().nonnegative() })
            .parse(await this.request(`/games/${game.id}/resources?page=${page}`, operationSignal));
        } catch (cause) {
          throwIfAborted(this.signal);
          if (!ids.length) throw cause;
          pageFailed = true; break;
        }
        let newIds = 0;
        for (const item of result.items) {
          if (seen.has(item.id)) continue;
          seen.add(item.id); ids.push(item.id); newIds++;
        }
        if (ids.length >= 80) { truncated = ids.length > 80 || ids.length < result.total; ids = ids.slice(0, 80); break; }
        if (!result.items.length || ids.length >= result.total) break;
        if (!newIds || page === 5) { truncated = true; break; }
      }
    }
    const versions: ResourceItem[][] = new Array(ids.length);
    let cursor = 0; let failedVersions = 0;
    await Promise.all(Array.from({ length: Math.min(3, ids.length) }, async () => {
      while (cursor < ids.length) {
        const position = cursor++; const id = ids[position];
        versions[position] = [];
        if (operationSignal.aborted) { throwIfAborted(this.signal); failedVersions++; continue; }
        try {
          const edition = loadedEdition ?? await this.loadEdition(String(id), operationSignal);
          if (edition.game_id !== game.id) throw new Error("LetMoe 资源关联了其它作品，未展示此版本");
          if (isBlocked(edition)) continue;
          let files: Archive[];
          try { files = edition.direct_mirror_count > 0 ? await this.loadArchives(String(id), operationSignal) : []; }
          catch {
            throwIfAborted(this.signal); failedVersions++;
            const fallback = this.toResource(game, edition, undefined, truncated);
            fallback.metadata.warnings = [...fallback.metadata.warnings as string[], "此版本的文件目录读取失败，暂提供原站入口；可重新检索后再试。"];
            versions[position] = [fallback]; continue;
          }
          const ready = files.filter((file) => file.state === "ready");
          const uniqueArchive = edition.direct_mirror_count === 1 && files.length === 1 && ready.length === 1;
          versions[position] = ready.map((file) => this.toResource(game, edition, file, truncated, uniqueArchive));
          if (!ready.length || edition.mirror_count > ready.length) versions[position].push(this.toResource(game, edition, undefined, truncated));
        } catch { throwIfAborted(this.signal); failedVersions++; }
      }
    }));
    const items = versions.flat();
    if (!items.length && (failedVersions || pageFailed)) throw new Error(operationSignal.aborted
      ? "LetMoe 版本读取已超时，请重新检索；未提供未经核对的文件。" : "LetMoe 版本暂时读取失败，请重新检索；没有将失败当作没有资源。");
    const warnings = [
      ...(failedVersions ? [`有 ${failedVersions} 个版本未能完整读取，已保留其它成功结果；可重新检索补全。`] : []),
      ...(pageFailed ? ["后续版本目录暂时读取失败，已保留本次可读取的版本；可重新检索补全。"] : []),
    ];
    if (warnings.length) for (const item of items) {
      item.metadata.warnings = [...item.metadata.warnings as string[], ...warnings]; item.metadata.partialResults = true;
    }
    return items;
  }

  async resolve(resourceId: string): Promise<DownloadTarget> {
    const identity = resourceId.startsWith(this.id + ":") ? resourceId.slice(this.id.length + 1).match(/^([1-9]\d{0,11}):([1-9]\d{0,11}):([1-9]\d{0,11}|page)$/) : null;
    if (!identity) throw new Error("LetMoe 文件身份无效，请重新选择资源");
    const [, gameId, resource, mirrorId] = identity;
    const edition = await this.loadEdition(resource);
    if (String(edition.game_id) !== gameId || isBlocked(edition)) throw new Error("LetMoe 资源已变更或停止下载，请到原站确认");
    if (mirrorId === "page") return { protocol: "http", url: resourcePage(resource) };
    const file = (await this.loadArchives(resource)).find((item) => String(item.mirror_id) === mirrorId && item.state === "ready");
    if (!file || !edition.direct_mirror_count) throw new Error("LetMoe 原文件已移除或尚未就绪，请重新选择版本");
    // Source counts successful reveal requests as downloads; never prefetch this during search/health/list.
    const revealed = z.object({ resource_id: positiveId, mirrors: z.array(mirrorSchema).max(1_000) }).parse(await this.request(`/resources/${resource}/reveal`));
    if (String(revealed.resource_id) !== resource) throw new Error("LetMoe 下载响应对应了其它资源");
    const mirrors = revealed.mirrors.filter((item) => String(item.id) === mirrorId);
    if (mirrors.length !== 1 || mirrors[0].kind !== "s3") throw new Error("LetMoe 此文件不再是已核验的直链，请到原站确认");
    const url = checkedFileUrl(mirrors[0].url_or_s3_key);
    return { protocol: "http", url, filename: downloadName(edition.game_name || edition.title || `LetMoe ${gameId}`, edition, file.mirror_id) };
  }

  async healthCheck(): Promise<SourceHealth> {
    const checkedAt = new Date().toISOString();
    try {
      z.object({ items: z.array(z.unknown()), total: z.number().int().nonnegative() }).parse(await this.request("/games?q=CLANNAD&page=1"));
      return { ok: true, checkedAt, message: "公开目录可读取；直链和网盘版本分别展示，文件链接只在开始下载时获取" };
    } catch (cause) { return { ok: false, checkedAt, message: cause instanceof Error ? cause.message : "LetMoe 目录暂时不可用" }; }
  }

  private async loadGame(id: string, signal?: AbortSignal): Promise<Game> {
    assertId(id);
    const game = gameSchema.parse(await this.request(`/games/${id}`, signal));
    if (String(game.id) !== id || !gameNames(game).length || (game.catalog?.medium && game.catalog.medium !== "galgame")) throw new Error("LetMoe 作品身份或类型不匹配");
    return game;
  }
  private async loadEdition(id: string, signal?: AbortSignal): Promise<Edition> {
    assertId(id);
    const edition = editionSchema.parse(await this.request(`/resources/${id}`, signal));
    if (String(edition.id) !== id) throw new Error("LetMoe 资源详情身份不匹配");
    return edition;
  }
  private async loadArchives(id: string, signal?: AbortSignal): Promise<Archive[]> {
    const result = z.object({ items: z.array(fileSchema).max(1_000) }).parse(await this.request(`/resources/${id}/files`, signal));
    if (new Set(result.items.map((file) => file.mirror_id)).size !== result.items.length) throw new Error("LetMoe 文件目录存在重复身份");
    return result.items;
  }
  private toSearchResult(game: Game): SourceSearchResult {
    const aliases = gameNames(game);
    return { sourceId: this.id, sourceItemId: String(game.id), title: aliases[0], aliases,
      ...(game.release_date.match(/^\d{4}-/) ? { releaseYear: Number(game.release_date.slice(0, 4)) } : {}),
      raw: { sourceUrl: `${LETMOE_BASE}/game/${game.id}`, aliases, provider: this.name } };
  }
  private toResource(game: Game, edition: Edition, file: Archive | undefined, truncated: boolean, uniqueArchive = false): ResourceItem {
    const platformLabels = edition.platform.map((value) => PLATFORMS[value] ?? value);
    const filePlatforms = edition.platform.length === 1 ? edition.platform : [];
    const filePlatformLabels = edition.platform.length === 1 ? platformLabels : ["文件平台未单独注明"];
    const language = edition.language.map((value) => LANGUAGES[value] ?? value).join(" / ");
    const type = resourceType(edition);
    const translation = declaresMachineTranslation(edition.title, edition.description_html)
      ? "机器翻译（来源说明）" : "翻译方式见来源说明";
    const warnings = ["文件由社区用户上传；语言与版本依据来源声明，未逐作验证运行和翻译质量。"];
    if (edition.platform.length !== 1) warnings.push(`原站条目适用 ${platformLabels.join(" / ") || "未注明平台"}；未把条目平台直接当作每个文件的平台，请核对原站文件目录。`);
    if (translation.startsWith("机器")) warnings.push(translation);
    if (type !== "game") warnings.push("此条目不是独立完整游戏本体，请核对用途与所需底本。");
    if (truncated) warnings.push("本次最多读取五页、80 个资源版本，完整版本目录请到原站查看。");
    if (!file) warnings.push("这是原站资源页，网盘和其它获取方式请在原站选择；不会将网页交给文件下载器。");
    const page = resourcePage(String(edition.id));
    const title = [gameNames(game)[0], edition.title, TYPES[type] ?? "其它资源", language, file ? `文件 ${file.mirror_id}` : "原站入口"].filter(Boolean).join(" · ");
    return { id: `${this.id}:${game.id}:${edition.id}:${file?.mirror_id ?? "page"}`, sourceId: this.id, sourceItemId: String(game.id),
      title, protocol: "http", targetUrl: file ? `${page}?acgn_file=${file.mirror_id}` : page, ...(language ? { language } : {}),
      ...(file ? { format: "ZIP" } : {}),
      ...(file && uniqueArchive && edition.file_size_bytes ? { sizeBytes: edition.file_size_bytes } : {}),
      ...(edition.created ? { publishedAt: edition.created } : {}),
      metadata: { provider: this.name, downloadMode: file ? "direct_file" : "external_link", ...(file ? { needsFreshDownloadTarget: true } : {}),
        resourceLabel: file ? "文件直链（开始时获取）" : "原站 / 网盘入口", sourceUrl: page,
        letmoeGameId: String(game.id), letmoeResourceId: String(edition.id), ...(file ? { letmoeMirrorId: String(file.mirror_id) } : {}),
        resourceType: type, resourceTypeLabel: TYPES[type] ?? "其它资源", languages: edition.language, languageLabels: edition.language.map((value) => LANGUAGES[value] ?? value),
        platforms: file ? filePlatforms : edition.platform, platformLabels: file ? filePlatformLabels : platformLabels,
        declaredPlatforms: edition.platform, runtimes: edition.runtime, translationLabel: translation, translationType: translation.startsWith("机器") ? "machine" : "unknown",
        editionLabel: edition.title, version: edition.version_label, description: plain(edition.description_html), sourceUpdatedAt: edition.updated,
        sourceSize: edition.file_size_text, hashVerified: false,
        ...(file && uniqueArchive && /^[a-f\d]{64}$/i.test(edition.checksum_blake3) ? { sourceHashAlgorithm: "blake3", sourceHash: edition.checksum_blake3 } : {}),
        ...(file ? { fileCount: file.file_count, archiveEntries: file.entries.slice(0, 100).map((entry) => entry.path), archiveListTruncated: file.truncated || file.entries.length > 100,
          downloadFileName: downloadName(gameNames(game)[0], edition, file.mirror_id) } : {}),
        searchTerms: [edition.title, TYPES[type], edition.version_label, translation, ...edition.runtime], warnings,
      }, createdAt: new Date().toISOString() };
  }
  private async withBudget<T>(read: (signal: AbortSignal) => Promise<T>, caller?: AbortSignal): Promise<T> {
    const timeout = timeoutSignal(this.operationTimeoutMs);
    const signal = caller ? anySignal([caller, timeout]) : timeout;
    try { throwIfAborted(this.signal); throwIfAborted(caller); return await read(signal); }
    catch (cause) {
      throwIfAborted(this.signal);
      throwIfAborted(caller);
      if (timeout.aborted) throw new Error("LetMoe 整体读取已超时，请稍后重新检索");
      throw cause;
    } finally { disposeAbortSignal(signal); disposeAbortSignal(timeout); }
  }
  private async request(path: string, operationSignal?: AbortSignal): Promise<unknown> {
    const timed = timeoutSignal(this.timeoutMs);
    const signal = this.signal || operationSignal ? anySignal([timed, ...(this.signal ? [this.signal] : []), ...(operationSignal ? [operationSignal] : [])]) : timed;
    try {
      const response = await abortableRequest(() => this.fetcher(`${LETMOE_BASE}/api/v1${path}`, {
        method: "GET", headers: { Accept: "application/json" }, credentials: "omit", timeoutMs: this.timeoutMs, signal,
      }), signal);
      if (response.status === 429) throw new Error("LetMoe 请求过于频繁，请稍后重试");
      if (response.status < 200 || response.status >= 300) throw new Error(`LetMoe 公开目录 HTTP ${response.status}`);
      const payload = z.object({ code: z.number().int(), data: z.unknown() }).parse(await abortableRequest(() => response.json(), signal));
      if (payload.code !== 0) throw new Error(`LetMoe 公开目录错误码 ${payload.code}，请打开原站确认`);
      return payload.data;
    } catch (cause) {
      throwIfAborted(this.signal);
      if (timed.aborted || operationSignal?.aborted) throw new Error("LetMoe 请求超时，请稍后重试");
      if (cause instanceof Error && cause.message.startsWith("LetMoe ")) throw cause;
      throw new Error("LetMoe 目录读取失败或格式发生变化，请稍后重试或打开原站");
    } finally { disposeAbortSignal(signal); disposeAbortSignal(timed); }
  }
}

function assertId(value: string): void { if (!idPattern.test(value)) throw new Error("LetMoe 条目 ID 无效"); }
function parseInput(value: string): { kind: "game" | "resource"; id: string } | undefined {
  if (idPattern.test(value)) return { kind: "game", id: value };
  const id = value.match(/^resource:([1-9]\d{0,11})$/)?.[1];
  if (id) return { kind: "resource", id };
  if (!/^https?:\/\//i.test(value)) return;
  let url: URL;
  try { url = new URL(value); } catch { throw new Error("LetMoe 作品链接无效"); }
  const match = url.pathname.match(/^\/(game|resource)\/([1-9]\d{0,11})\/?$/);
  if (url.origin !== LETMOE_BASE || url.username || url.password || url.search || url.hash || !match) throw new Error("请使用 LetMoe 官方游戏页或资源页链接");
  return { kind: match[1] as "game" | "resource", id: match[2] };
}
function gameNames(game: Game): string[] { return [...new Set([game.name_zh_cn, game.name_zh_tw, game.name_ja_jp, game.name_en_us, game.name, ...(game.catalog?.titles.map((item) => item.title) ?? [])].map((name) => name.trim()).filter(Boolean))]; }
function resourcePage(id: string): string { return `${LETMOE_BASE}/resource/${id}`; }
function isBlocked(edition: Edition): boolean { return Boolean(edition.download_blocked || edition.download_blocked_at || edition.status !== "active"); }
function plain(html: string): string { return html.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, "").replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim().slice(0, 4_000); }
/** A model name or AI image processing is not a translation declaration. */
function declaresMachineTranslation(title: string, html: string): boolean {
  const text = `${title}。${plain(html.replace(/<\/?(?:p|li|h[1-6]|br)\b[^>]*>/gi, "。"))}`.normalize("NFKC");
  const model = String.raw`\b(?:AI\b|Gemini[a-z\d._-]*|DeepSeek[a-z\d._-]*|ChatGPT[a-z\d._-]*|GPT[a-z\d._-]*)(?:\s+(?:\d[a-z\d._-]*|pro|flash|lite|neon|carbon)){0,3}`;
  const declaration = new RegExp(String.raw`机器翻译|機器翻譯|机翻|機翻|\bmachine[-\s]+(?:translation|translated)\b|${model}\s*(?:翻译|翻譯|汉化|漢化|translation\b)|(?:翻译|翻譯|汉化|漢化)\s*[:：]\s*${model}|\btranslated\s+(?:by|with|using)\s+${model}`, "gi");
  let positive = false; let denied = false;
  for (const match of text.matchAll(declaration)) {
    const before = text.slice(Math.max(0, match.index! - 80), match.index);
    const after = text.slice(match.index! + match[0].length, match.index! + match[0].length + 40);
    const prohibition = /(?:禁止|严禁|嚴禁|拒绝|拒絕|不允许|不允許)\s*(?:任何\s*)?$|\b(?:prohibit(?:ed)?|forbid(?:den)?|ban(?:ned)?)\s+(?:any\s+)?$/i.test(before)
      || /^\s*(?:(?:is|was)\s+)?(?:prohibited|forbidden|disallowed)\b/i.test(after);
    const uncertain = /(?:是否|是不是|有无|有無|会不会|會不會|能否|如果|假如|若|如)(?:使用|采用|採用)?\s*$/i.test(before)
      || /^\s*(?:版)?\s*[?？]/.test(after);
    if (prohibition || uncertain) continue;
    const negative = /(?:非|并非|並非|不是|未(?:使用|采用|採用|经过|經過)?|没有(?:使用|采用|採用|经过|經過)?|沒有(?:使用|採用|經過)?|无|無|不(?:是|用|使用|采用|採用))\s*(?:任何|纯|純|完全)?\s*$/i.test(before)
      || /\b(?:not|no|without|never|don't|do not|does not)\s+(?:(?:use|using|any|a|an|the)\s+)?$/i.test(before)
      || /^\s*(?:(?:is|was)\s+)?not\s+(?:used|employed)\b/i.test(after);
    if (negative) denied = true;
    else positive = true;
  }
  // Conflicting identity claims stay unknown; do not turn ambiguity into a
  // promise of human translation or silently exclude the version.
  return positive && !denied;
}
function resourceType(edition: Edition): string {
  if (["trial", "demo", "patch", "collection", "save", "ost"].includes(edition.resource_type)) return edition.resource_type === "demo" ? "trial" : edition.resource_type;
  if (edition.resource_type !== "game") return "other";
  return /体验版|體驗版|体験版|\bdemo\b|\btrial\b/i.test(edition.title) ? "trial" : "game";
}
function downloadName(title: string, edition: Edition, mirror: number): string {
  const suffix = ` - LetMoe-${edition.id}-${mirror}.zip`;
  const stem = sanitizeFileName([title, edition.title, edition.version_label].filter(Boolean).join(" - ")).slice(0, 180 - suffix.length).replace(/[\uD800-\uDBFF]$/, "");
  return stem + suffix;
}
function checkedFileUrl(value: string): string {
  let url: URL;
  try { url = new URL(value); } catch { throw new Error("LetMoe 未返回有效文件链接"); }
  if (url.origin !== "https://dl.imoe.uk" || url.username || url.password || url.search || url.hash
    || !/^\/letmoe\/[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}\.zip$/i.test(url.pathname)) throw new Error("LetMoe 文件地址不属于已核验的公开 ZIP 分发路径");
  return url.toString();
}
