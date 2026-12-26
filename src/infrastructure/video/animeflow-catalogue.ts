import { XMLParser } from "fast-xml-parser";
import { isBangumiNumericId, isEpisodeNumber } from "@/domain/anime-episodes";
import { decodeNovelEntities } from "@/infrastructure/sources/novel-text";
import { throwIfAborted } from "@/shared/abort-signals";
import { parseAnimeOnlineUrl } from "./anime-online-sources";
import { fetchBuiltinAnimeSource, isAnimeSourceTimeout } from "./builtin-anime-transport";

export type AnimeFlowSourceId = "girigiri" | "age" | "xfdmnext";

export interface AnimeFlowWork {
  id: string;
  title: string;
  pageUrl?: string;
  year?: number;
}

export interface AnimeFlowEpisodeLink {
  label: string;
  line: string;
  url: string;
  kind: "video" | "page";
}

const girigiriApi = "https://m3u8.girigirilove.com/api.php/Vod/";
const ageHomepage = "https://www.agedm.io";
const xfdmHomepage = "https://next.xifanacg.com";
const xfdmApi = "https://api.xifanacg.com/rest/v1/rpc/";

export const animeFlowSources = [
  { id: "girigiri", name: "girigiri 愛動漫", homepage: "https://ani.girigirilove.com" },
  { id: "age", name: "AGE 动漫", homepage: ageHomepage },
  { id: "xfdmnext", name: "稀饭动漫", homepage: xfdmHomepage },
] as const satisfies readonly { id: AnimeFlowSourceId; name: string; homepage: string }[];

const ageDetailPath = /^\/detail\/([1-9]\d*)(?:\.html)?$/;
const ageEpisodePath = /^\/play\/([1-9]\d*)(?:\.html)?$/;

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function records(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value) ? value.map(record) : [];
}

function text(value: unknown, size = 240): string {
  return typeof value === "string" ? value.replace(/[\x00-\x1f\x7f\s]+/g, " ").trim().slice(0, size) : "";
}

function numericId(value: unknown): string | undefined {
  const id = typeof value === "number" ? String(value) : value;
  return isBangumiNumericId(id) ? id : undefined;
}

function episodeNumber(label: string): number | undefined {
  const standardized = label.normalize("NFKC");
  const match = /^(?:第\s*)?(\d{1,5})\s*[集话話]$/.exec(standardized)
    ?? /^(?:ep(?:isode)?[.\s]*)?(\d{1,5})$/i.exec(standardized);
  const number = Number(match?.[1]);
  return isEpisodeNumber(number) ? number : undefined;
}

function siteUrl(address: unknown, origin: string): URL | undefined {
  if (typeof address !== "string" || !address.trim() || address.length > 4096 || /[\x00-\x1f\x7f]/.test(address)) return;
  try {
    const url = new URL(address, origin);
    if (url.origin === origin && !url.username && !url.password) return url;
  } catch { return; }
}

function mediaUrl(address: unknown): string | undefined {
  if (typeof address !== "string") return;
  const url = parseAnimeOnlineUrl(address);
  return url && url.kind !== "embed" ? url.playbackUrl : undefined;
}

function queryUrl(base: string, query: Record<string, string>): string {
  return `${base}?${new URLSearchParams(query)}`;
}

function basicWork(row: Record<string, unknown>, idKey: string, titleKey: string): AnimeFlowWork[] {
  const id = numericId(row[idKey]);
  const title = text(row[titleKey]);
  return id && title ? [{ id, title }] : [];
}

function json(body: string): unknown {
  try { return JSON.parse(body); } catch { throw new Error("片源返回了无效的目录数据。"); }
}

// Bound the search parameter only. Matching still compares the complete titles.
export function giriSearchTerm(keyword: string): string {
  return [...keyword.trim()].slice(0, 50).join("").trimEnd();
}

export class GiriKeywordError extends Error {
  constructor() { super("Giri 不接受这个搜索词，请用较短的片名重试。"); }
}

export function giriLookupError(cause: unknown): string {
  if (isAnimeSourceTimeout(cause)) return "Giri 查询超时";
  if (cause instanceof GiriKeywordError) return cause.message;
  const message = cause instanceof Error ? cause.message : typeof cause === "string" ? cause : "";
  const status = /HTTP (\d{3})\b/u.exec(message)?.[1];
  if (status) return "Giri 暂时不可用（HTTP " + status + "）";
  if (message.includes("NETWORK_DNS")) return "无法解析 Giri 域名";
  if (message.includes("NETWORK_TLS")) return "无法与 Giri 建立安全连接";
  if (/NETWORK_|连接|Failed to fetch/iu.test(message)) return "无法连接 Giri，请检查网络";
  if (/目录|响应|返回内容/u.test(message)) return "Giri 未返回有效目录";
  return "Giri 查询失败，请稍后重试";
}

function girigiriInfo(body: string, search = false): Record<string, unknown> {
  const response = record(json(body));
  if (search && String(response.code) === "1001") throw new GiriKeywordError();
  if (response.code !== 1 && response.code !== "1") throw new Error("girigiri 暂时无法返回目录。");
  return record(response.info);
}

async function xfdmRequest(path: "search_animes" | "get_anime_detail", body: object, signal?: AbortSignal): Promise<unknown> {
  return json(await fetchBuiltinAnimeSource("xfdmnext", xfdmApi + path, { method: "POST", body: JSON.stringify(body), signal }));
}

type HtmlPart = HtmlNode | string;
interface HtmlNode { tag: string; attributes: Record<string, unknown>; parts: HtmlPart[] }

const htmlParser = new XMLParser({
  preserveOrder: true, ignoreAttributes: false, attributeNamePrefix: "", processEntities: false,
  stopNodes: ["*.script", "*.style"], parseTagValue: false, trimValues: false, allowBooleanAttributes: true,
  unpairedTags: ["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track", "wbr"],
});

function readHtml(body: string): HtmlNode {
  let count = 0;
  const convert = (entries: unknown, depth: number): HtmlPart[] => {
    if (!Array.isArray(entries)) return [];
    if (depth > 80) throw new Error("页面嵌套过深");
    return entries.flatMap((item: unknown): HtmlPart[] => {
      if (++count > 30_000) throw new Error("页面节点过多");
      const entry = record(item);
      if (typeof entry["#text"] === "string") return [entry["#text"]];
      const tag = Object.keys(entry).find((key) => key !== ":@" && !/^[?!#]/.test(key));
      return tag ? [{ tag: tag.toLowerCase(), attributes: record(entry[":@"]), parts: convert(entry[tag], depth + 1) }] : [];
    });
  };
  try { return { tag: "root", attributes: {}, parts: convert(htmlParser.parse(body), 0) }; }
  catch { throw new Error("片源返回的页面格式无效或过大。"); }
}

function children(node: HtmlNode): HtmlNode[] {
  return node.parts.filter((part): part is HtmlNode => typeof part !== "string");
}

function descendants(node: HtmlNode): HtmlNode[] {
  return children(node).flatMap((child) => [child, ...descendants(child)]);
}

function attribute(node: HtmlNode | undefined, key: string): string {
  const value = node?.attributes[key];
  return typeof value === "string" ? decodeNovelEntities(value) : "";
}

function hasClass(node: HtmlNode, name: string): boolean {
  return attribute(node, "class").split(/\s+/).includes(name);
}

function htmlContent(node?: HtmlNode): string {
  if (!node || node.tag === "script" || node.tag === "style") return "";
  return node.parts.map((part) => typeof part === "string" ? decodeNovelEntities(part) : htmlContent(part)).join("");
}

function htmlText(node?: HtmlNode): string {
  return text(htmlContent(node));
}

function ageWorks(body: string): AnimeFlowWork[] {
  const nodes = descendants(readHtml(body));
  const seen = new Map<string, AnimeFlowWork>();
  const sections = nodes.filter((node) => attribute(node, "id") === "cata_video_list")
    .flatMap((node) => descendants(node).filter(({ tag }) => tag === "h5"));
  for (const section of sections) {
    for (const anchor of descendants(section).filter(({ tag }) => tag === "a")) {
      const url = siteUrl(attribute(anchor, "href"), ageHomepage);
      const id = url && numericId(ageDetailPath.exec(url.pathname)?.[1]);
      const title = htmlText(anchor) || text(attribute(anchor, "title"))
        || text(attribute(descendants(anchor).find(({ tag }) => tag === "img"), "alt"));
      if (url && id && title && !seen.has(id)) seen.set(id, { id, title, pageUrl: ageHomepage + url.pathname });
    }
  }
  return [...seen.values()];
}

export async function searchAnimeFlow(sourceId: AnimeFlowSourceId, keyword: string, signal?: AbortSignal): Promise<AnimeFlowWork[]> {
  throwIfAborted(signal);
  const query = keyword.trim();
  if (!query) return [];
  if (query.length > 160 || /[\x00-\x1f\x7f]/.test(query)) throw new Error("请输入有效的番剧名称。");
  switch (sourceId) {
    case "girigiri": {
      const url = queryUrl(girigiriApi + "get_list", { vod_name: giriSearchTerm(query), offset: "0", limit: "24" });
      const info = girigiriInfo(await fetchBuiltinAnimeSource(sourceId, url, { signal }), true);
      return records(info.rows).flatMap((row) => {
        const [work] = basicWork(row, "vod_id", "vod_name");
        if (!work) return [];
        const year = Number(row.vod_year);
        return [Number.isInteger(year) && year >= 1900 && year <= 2999 ? { ...work, year } : work];
      });
    }
    case "age": {
      const url = queryUrl(ageHomepage + "/search", { query });
      return ageWorks(await fetchBuiltinAnimeSource(sourceId, url, { signal }));
    }
    case "xfdmnext": {
      const result = await xfdmRequest("search_animes", { search_term: query, page_number: 1, items_per_page: 24 }, signal);
      return records(result).flatMap((row) => basicWork(row, "id", "title"));
    }
  }
}

function girigiriEpisodes(info: Record<string, unknown>, requested: number): AnimeFlowEpisodeLink[] {
  if (typeof info.vod_play_url !== "string") return [];
  const names = typeof info.vod_play_from === "string" ? info.vod_play_from.split("$$$") : [];
  return info.vod_play_url.split("$$$").flatMap((road, index): AnimeFlowEpisodeLink[] => {
    const line = text(names[index]) || `线路 ${index + 1}`;
    const matching = new Map<string, AnimeFlowEpisodeLink>();
    for (const entry of road.split("#")) {
      const delimiter = entry.indexOf("$");
      if (delimiter < 0) continue;
      const label = text(entry.slice(0, delimiter));
      if (episodeNumber(label) !== requested) continue;
      const url = mediaUrl(entry.slice(delimiter + 1));
      if (url) matching.set(url, { label, line, url, kind: "video" });
    }
    return matching.size === 1 ? [...matching.values()] : [];
  });
}

function ageEpisodes(body: string, id: string, requested: number): AnimeFlowEpisodeLink[] {
  const nodes = descendants(readHtml(body));
  const buttons = nodes.filter((node) => hasClass(node, "nav") && hasClass(node, "nav-pills"))
    .flatMap((node) => descendants(node).filter(({ tag }) => tag === "button"));
  const tabs = nodes.filter((node) => hasClass(node, "tab-content")).flatMap(children);
  const matching = new Map<string, AnimeFlowEpisodeLink>();
  tabs.forEach((tab, index) => {
    const tabId = attribute(tab, "id");
    const button = tabId && buttons.find((element) =>
      (attribute(element, "data-bs-target") || attribute(element, "data-target")) === `#${tabId}`
      || attribute(element, "aria-controls") === tabId);
    const line = htmlText(button || buttons[index]) || `线路 ${index + 1}`;
    for (const anchor of descendants(tab).filter(({ tag }) => tag === "a")) {
      const label = htmlText(anchor) || text(attribute(anchor, "title"));
      if (episodeNumber(label) !== requested) continue;
      const url = siteUrl(attribute(anchor, "href"), ageHomepage);
      if (url && ageEpisodePath.exec(url.pathname)?.[1] === id) matching.set(url.href, { label, line, url: url.href, kind: "page" });
    }
  });
  return [...matching.values()];
}

function xfdmEpisodes(detail: Record<string, unknown>, id: string, requested: number): AnimeFlowEpisodeLink[] {
  const matching = new Map<string, AnimeFlowEpisodeLink>();
  for (const source of records(detail.sources)) {
    for (const episode of records(source.episodes)) {
      const episodeId = numericId(episode.id);
      if (episode.kind !== "main" || numericId(episode.episode_number) !== String(requested) || !episodeId) continue;
      const title = text(episode.title);
      const line = text(source.name) || "原站播放";
      const url = `${xfdmHomepage}/anime/${id}/play/${episodeId}`;
      const previous = matching.get(episodeId);
      if (!previous) matching.set(episodeId, { label: title || `第 ${requested} 集`, line, url, kind: "page" });
      else if (previous.line !== line) previous.line = "原站播放";
    }
  }
  return [...matching.values()];
}

export async function listAnimeFlowEpisode(
  sourceId: AnimeFlowSourceId, work: AnimeFlowWork, requested: number, signal?: AbortSignal,
): Promise<AnimeFlowEpisodeLink[]> {
  throwIfAborted(signal);
  const id = numericId(work.id);
  if (!id || !isEpisodeNumber(requested)) return [];
  switch (sourceId) {
    case "girigiri": {
      const url = queryUrl(girigiriApi + "get_detail", { vod_id: id });
      const info = girigiriInfo(await fetchBuiltinAnimeSource(sourceId, url, { signal }));
      return numericId(info.vod_id) === id ? girigiriEpisodes(info, requested) : [];
    }
    case "age": {
      const page = siteUrl(work.pageUrl, ageHomepage);
      const url = page && ageDetailPath.exec(page.pathname)?.[1] === id ? ageHomepage + page.pathname : `${ageHomepage}/detail/${id}`;
      return ageEpisodes(await fetchBuiltinAnimeSource(sourceId, url, { signal }), id, requested);
    }
    case "xfdmnext": {
      const detail = record(await xfdmRequest("get_anime_detail", { p_id: Number(id) }, signal));
      return numericId(record(detail.anime).id) === id ? xfdmEpisodes(detail, id, requested) : [];
    }
  }
}
