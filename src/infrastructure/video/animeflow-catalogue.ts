import { XMLParser } from "fast-xml-parser";
import { isBangumiNumericId, isEpisodeNumber } from "@/domain/anime-episodes";
import { decodeNovelEntities } from "@/infrastructure/sources/novel-text";
import { throwIfAborted } from "@/shared/abort-signals";
import { parseAnimeOnlineUrl, parseSevenColorMediaUrl } from "./anime-online-sources";
import { fetchBuiltinAnimeSource } from "./builtin-anime-transport";

export type AnimeFlowSourceId = "girigiri" | "7sefun" | "age" | "xfdmnext";

export interface AnimeFlowWork {
  id: string;
  title: string;
  pageUrl?: string;
}

export interface AnimeFlowEpisodeLink {
  label: string;
  line: string;
  url: string;
  kind: "video" | "page";
  needsResolve?: true;
}

const girigiriApi = "https://m3u8.girigirilove.com/api.php/Vod/";
const sevenHomepage = "https://www.7sefun.top";
const ageHomepage = "https://www.agedm.io";
const xfdmHomepage = "https://next.xifanacg.com";
const xfdmApi = "https://api.xifanacg.com/rest/v1/rpc/";

export const animeFlowSources = [
  { id: "girigiri", name: "girigiri 愛動漫", homepage: "https://ani.girigirilove.com" },
  { id: "7sefun", name: "七色动漫", homepage: sevenHomepage },
  { id: "age", name: "AGE 动漫", homepage: ageHomepage },
  { id: "xfdmnext", name: "稀饭动漫", homepage: xfdmHomepage },
] as const satisfies readonly { id: AnimeFlowSourceId; name: string; homepage: string }[];

const sevenDetailPath = /^\/voddetail\/([1-9]\d*)\.html$/;
const sevenEpisodePath = /^\/vodplay\/([1-9]\d*)-\d+-\d+\.html$/;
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

export function sevenColorEpisodePage(address: string, workId?: string): URL | undefined {
  const url = siteUrl(address, sevenHomepage);
  const id = url && sevenEpisodePath.exec(url.pathname)?.[1];
  if (url && id && !url.search && !url.hash && (workId === undefined || id === workId)) return url;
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

function girigiriInfo(body: string): Record<string, unknown> {
  const response = record(json(body));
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

function htmlWorks(body: string, sourceId: "7sefun" | "age"): AnimeFlowWork[] {
  const nodes = descendants(readHtml(body));
  const seen = new Map<string, AnimeFlowWork>();
  const origin = sourceId === "7sefun" ? sevenHomepage : ageHomepage;
  const detailPath = sourceId === "7sefun" ? sevenDetailPath : ageDetailPath;
  const sections = sourceId === "7sefun"
    ? nodes.filter((node) => hasClass(node, "video") && hasClass(node, "anim"))
    : nodes.filter((node) => attribute(node, "id") === "cata_video_list").flatMap((node) => descendants(node).filter(({ tag }) => tag === "h5"));
  for (const section of sections) {
    const parts = descendants(section);
    const cardTitle = sourceId === "7sefun" ? htmlText(parts.find((node) => hasClass(node, "video-by"))) : "";
    for (const anchor of parts.filter(({ tag }) => tag === "a")) {
      const url = siteUrl(attribute(anchor, "href"), origin);
      const id = url && numericId(detailPath.exec(url.pathname)?.[1]);
      const title = cardTitle || htmlText(anchor) || text(attribute(anchor, "title"))
        || text(attribute(descendants(anchor).find(({ tag }) => tag === "img"), "alt"));
      if (url && id && title && !seen.has(id)) seen.set(id, { id, title, pageUrl: origin + url.pathname });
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
      const url = queryUrl(girigiriApi + "get_list", { vod_name: query, offset: "0", limit: "24" });
      const info = girigiriInfo(await fetchBuiltinAnimeSource(sourceId, url, { signal }));
      return records(info.rows).flatMap((row) => basicWork(row, "vod_id", "vod_name"));
    }
    case "7sefun": {
      const read = async (word: string) => {
        const url = queryUrl(sevenHomepage + "/vodsearch/-------------.html", { wd: word });
        return htmlWorks(await fetchBuiltinAnimeSource(sourceId, url, { signal }), sourceId);
      };
      const works = await read(query);
      const compact = query.replace(/([\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}])\s+(?=[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}])/gu, "$1");
      return works.length || compact === query ? works : read(compact);
    }
    case "age": {
      const url = queryUrl(ageHomepage + "/search", { query });
      return htmlWorks(await fetchBuiltinAnimeSource(sourceId, url, { signal }), sourceId);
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

function sevenEpisodes(body: string, id: string, requested: number): AnimeFlowEpisodeLink[] {
  const matching = new Map<string, AnimeFlowEpisodeLink>();
  for (const section of descendants(readHtml(body)).filter((node) => hasClass(node, "chat"))) {
    let line = "";
    for (const node of descendants(section)) {
      if (hasClass(node, "chat-header")) line = htmlText(descendants(node).find((child) => hasClass(child, "chat-stream-bfq")));
      if (!line || !hasClass(node, "vod-play-list-container")) continue;
      for (const anchor of descendants(node).filter(({ tag }) => tag === "a")) {
        const label = htmlText(anchor) || text(attribute(anchor, "title"));
        if (episodeNumber(label) !== requested) continue;
        const url = sevenColorEpisodePage(attribute(anchor, "href"), id);
        if (url) {
          matching.set(url.href, { label, line, url: url.href, kind: "page", needsResolve: true });
        }
      }
    }
  }
  return [...matching.values()];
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
    case "7sefun": {
      const url = `${sevenHomepage}/voddetail/${id}.html`;
      return sevenEpisodes(await fetchBuiltinAnimeSource(sourceId, url, { signal }), id, requested);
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

function sevenMedia(body: string): string | undefined {
  for (const script of descendants(readHtml(body)).filter(({ tag }) => tag === "script")) {
    if (attribute(script, "src")) continue;
    const raw = script.parts.filter((part): part is string => typeof part === "string").join("");
    const assignment = /^\s*(?:var\s+)?player_aaaa\s*=\s*(\{[\s\S]*\})\s*;?\s*$/.exec(raw);
    if (!assignment || assignment[1].length > 32_768) continue;
    try {
      const player = record(JSON.parse(assignment[1]));
      if (player.flag !== "play" || Number(player.points ?? 0) !== 0 || typeof player.url !== "string" || player.url.length > 16_384) continue;
      switch (String(player.encrypt ?? 0)) {
        case "0": return parseSevenColorMediaUrl(player.url)?.url;
        case "1": return parseSevenColorMediaUrl(decodeURIComponent(player.url))?.url;
        case "2": return parseSevenColorMediaUrl(decodeURIComponent(atob(player.url)))?.url;
      }
    } catch { /* An unsupported player declaration does not provide a media URL. */ }
  }
}

export async function resolveAnimeFlowLink(sourceId: AnimeFlowSourceId, entry: AnimeFlowEpisodeLink, signal?: AbortSignal): Promise<AnimeFlowEpisodeLink | undefined> {
  throwIfAborted(signal);
  if (entry.kind === "video") {
    const url = sourceId === "7sefun" ? parseSevenColorMediaUrl(entry.url)?.url : mediaUrl(entry.url);
    return url ? { ...entry, url } : undefined;
  }
  if (sourceId !== "7sefun" || !entry.needsResolve) return entry;
  const url = sevenColorEpisodePage(entry.url);
  if (!url) return;
  const media = sevenMedia(await fetchBuiltinAnimeSource(sourceId, url.href, { signal }));
  throwIfAborted(signal);
  return { label: entry.label, line: entry.line, url: media ?? url.href, kind: media ? "video" : "page" };
}
