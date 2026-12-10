import { isEpisodeNumber } from "@/domain/anime-episodes";
import type { AnimeOnlineCatalogueLine } from "@/domain/anime-online";
import { foldUnambiguousHanTitle } from "@/domain/han-title-variants";
import type { Media } from "@/domain/media";
import { MemoryCache } from "@/infrastructure/metadata/memory-cache";
import { throwIfAborted } from "@/shared/abort-signals";
import { animeFlowSources, listAnimeFlowEpisode, resolveAnimeFlowLink, searchAnimeFlow, type AnimeFlowEpisodeLink, type AnimeFlowWork } from "./animeflow-catalogue";
import { parseAnimeOnlineUrl } from "./anime-online-sources";

export const automaticAnimeProviderIds = ["girigiri", "7sefun", "age", "xfdmnext"] as const;
export type AutomaticAnimeProviderId = typeof automaticAnimeProviderIds[number];

export interface AutomaticAnimeVideoLine {
  url: string;
  kind: "hls" | "direct";
  label: string;
  providerId: AnimeOnlineCatalogueLine["providerId"];
  lineKey: string;
  pageUrl?: string;
}

export interface AutomaticAnimeWebLine {
  url: string;
  kind: "page";
  label: string;
  providerId: AutomaticAnimeProviderId;
}

export type AutomaticAnimeLine = AutomaticAnimeVideoLine | AutomaticAnimeWebLine;

interface TitleIdentity {
  query: string;
  key: string;
  base: string;
  season?: number | "final";
  part?: number;
  compilation: boolean;
}

const catalogues = new MemoryCache(96);
const catalogueTtl = 30 * 60 * 1000;
const maxQueries = 5;
const maxLines = 8;
const trailingPunctuation = /(?:[!?.,:;。…、~—–-]\s*)+$/u;
const cjkGaps = /([\p{Script=Han}\p{Script_Extensions=Hiragana}\p{Script_Extensions=Katakana}\p{Script=Hangul}]) +| +(?=[\p{Script=Han}\p{Script_Extensions=Hiragana}\p{Script_Extensions=Katakana}\p{Script=Hangul}])/gu;
const seasonMarker = /第\s*([0-9一二两兩三四五六七八九十]{1,3})\s*(?:季|期|シーズン)|\b(?:season\s*|s)(\d{1,2})\b|\b(\d{1,2})(?:st|nd|rd|th)\s+season\b|시즌\s*(\d{1,2})\b/giu;
const finalSeasonMarker = /最[终終](?:一)?季|最後一季|ファイナルシーズン|파이널\s*시즌|\bfinal\s+season\b/giu;
const partMarker = /第\s*([0-9一二两兩三四五六七八九十]{1,3})\s*(?:部分|クール)|\b(?:part|cour)\s*(\d{1,2})\b/giu;
const numberedTitleEnding = /(?:[ .:_-]+(0?[2-9]|[1-9]\d|ii|iii|iv|v|vi|vii|viii|ix|x)|(?<=[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}])([2-9]))$/iu;
const compilationTitle = /[总總総]集[篇編编]?|合集|合輯|[导導]演剪[辑輯](?:版)?|\b(?:recap|compilation|director'?s cut)\b/iu;
const arcTitle = /(?:[篇編章]|편|\b(?:arc|chapter|saga))["'」』)\]]*$/iu;
const tokens = /\u001f(?:s(?:\d+|final)|p\d+)\u001f/gu;

function ordinal(value: string): number | undefined {
  if (/^\d+$/u.test(value)) {
    const number = Number(value);
    return number >= 1 && number <= 99 ? number : undefined;
  }
  const chineseDigit = (character: string) => "一二三四五六七八九".indexOf(character.replace(/[两兩]/u, "二")) + 1;
  const roman = ["", "i", "ii", "iii", "iv", "v", "vi", "vii", "viii", "ix", "x"].indexOf(value.toLowerCase());
  if (roman > 0) return roman;
  if (value.length === 1 && value !== "十") return chineseDigit(value) || undefined;
  const [tens, units, extra] = value.split("十");
  if (units === undefined || extra !== undefined || tens.length > 1 || units.length > 1) return;
  return 10 * (tens ? chineseDigit(tens) : 1) + (units ? chineseDigit(units) : 0);
}

function compactCjk(title: string): string {
  return title.replace(cjkGaps, "$1");
}

function identifyTitle(raw: string): TitleIdentity | undefined {
  if (/[\u0000-\u001f\u007f]/u.test(raw)) return;
  const query = raw.normalize("NFKC").trim().replace(trailingPunctuation, "").trim().replace(/\s+/gu, " ");
  if (!query || query.length > 160) return;
  const seasons = new Set<TitleIdentity["season"]>();
  const parts = new Set<number>();
  const tagged = compactCjk(query)
    .replace(seasonMarker, (match, eastern, prefix, suffix, korean) => {
      const number = ordinal(eastern ?? prefix ?? suffix ?? korean);
      if (number === undefined) return match;
      seasons.add(number);
      return `\u001fs${number}\u001f`;
    })
    .replace(finalSeasonMarker, () => { seasons.add("final"); return "\u001fsfinal\u001f"; })
    .replace(partMarker, (match, eastern, western) => {
      const number = ordinal(eastern ?? western);
      if (number === undefined) return match;
      parts.add(number);
      return `\u001fp${number}\u001f`;
    })
    .replace(/\(\s*(\u001f[^\u001f]+\u001f)\s*\)|\[\s*(\u001f[^\u001f]+\u001f)\s*\]/gu, "$1$2")
    .replace(/[ :·–—-]+(?=\u001f)|(?<=\u001f) +/gu, "");
  if (seasons.size > 1 || parts.size > 1) return;

  const ending = numberedTitleEnding.exec(query);
  const season = [...seasons][0] ?? (!parts.size && ending ? ordinal(ending[1] ?? ending[2]) : undefined);
  const base = tagged.replace(tokens, " ").replace(/\s+/gu, " ").trim();
  if (!base) return;
  const key = foldUnambiguousHanTitle(compactCjk(tagged).toLowerCase());
  return { query, key, base, season, part: [...parts][0], compilation: compilationTitle.test(query) };
}

function matchingTitles(media: Media): TitleIdentity[] {
  const primary = [media.title, media.originalTitle].flatMap((title) => title ? identifyTitle(title) ?? [] : []);
  if (!primary.length) return [];
  const seasons = new Set(primary.flatMap(({ season }) => season === undefined ? [] : [season]));
  const parts = new Set(primary.flatMap(({ part }) => part === undefined ? [] : [part]));
  if (seasons.size > 1 || parts.size > 1) return [];
  const season = [...seasons][0];
  const part = [...parts][0];
  const compilation = primary.some((title) => title.compilation);
  // A broad alias on a named arc or a title with its own subtitle can point to the first season.
  const namedArc = primary.some(({ query }) => arcTitle.test(query));
  const aliases = namedArc ? [] : media.aliases.flatMap((title) => {
    const alias = identifyTitle(title);
    if (!alias || primary.some(({ key }) => key !== alias.key && key.startsWith(alias.key))) return [];
    return [alias];
  });
  return [...primary, ...aliases].filter((title) => title.season === season && title.part === part && title.compilation === compilation);
}

async function matchingWork(providerId: AutomaticAnimeProviderId, media: Media, signal?: AbortSignal): Promise<AnimeFlowWork | undefined> {
  const identities = matchingTitles(media);
  if (!identities.length) return;
  const keys = new Set(identities.map(({ key }) => key));
  const cacheKey = JSON.stringify([providerId, media.id, [...keys].sort()]);
  const cached = catalogues.get<AnimeFlowWork>(cacheKey);
  if (cached) return cached;

  const knownNames = [...new Set(identities.map(({ query }) => query))];
  const queries = [...new Set([
    ...knownNames.slice(0, 3),
    ...identities.flatMap(({ query, base }) => [query, compactCjk(query), base]),
  ])].slice(0, maxQueries);
  for (const query of queries) {
    const works = await searchAnimeFlow(providerId, query, signal);
    throwIfAborted(signal);
    const matching = new Map(works.flatMap((work) => {
      const title = identifyTitle(work.title);
      return title && keys.has(title.key) ? [[work.id, work] as const] : [];
    }));
    if (matching.size > 1) return;
    const work = matching.values().next().value;
    if (work) {
      catalogues.set(cacheKey, work, catalogueTtl);
      return work;
    }
  }
}

function lineLabel(name: string): string {
  const compact = name.replace(/[\s_-]/gu, "");
  const simplified = /^(?:chs|sc|zhhans|zhcn)$/iu.test(compact) || /[简簡][体體中字]/u.test(name);
  const traditional = /^(?:cht|tc|zhhant|zhtw|zhhk)$/iu.test(compact) || /[繁正][体體中字]/u.test(name);
  if (simplified && traditional) return "简繁";
  if (simplified) return "简中";
  if (traditional) return "繁中";
  return [...name].slice(0, 24).join("") || "线路";
}

function episodePageUrl(providerId: AutomaticAnimeProviderId, workId: string, value: string): string | undefined {
  if (value.length > 4096 || /[\u0000-\u001f\u007f]/u.test(value)) return;
  const origin = animeFlowSources.find((source) => source.id === providerId)?.homepage;
  let url: URL;
  try { url = new URL(value); } catch { return; }
  if (url.protocol !== "https:" || url.origin !== origin || url.username || url.password || url.hash) return;
  switch (providerId) {
    case "7sefun":
      return !url.search && /^\/vodplay\/([1-9]\d*)-\d+-\d+\.html$/.exec(url.pathname)?.[1] === workId ? url.href : undefined;
    case "age": {
      const parameters = [...url.searchParams];
      return /^\/play\/([1-9]\d*)(?:\.html)?$/.exec(url.pathname)?.[1] === workId && parameters.length === 1
        && parameters[0][0] === "playid" && /^\d+_\d+$/.test(parameters[0][1]) ? url.href : undefined;
    }
    case "xfdmnext":
      return !url.search && /^\/anime\/([1-9]\d*)\/play\/[1-9]\d*$/.exec(url.pathname)?.[1] === workId ? url.href : undefined;
    case "girigiri":
      return;
  }
}

async function resolveEpisodeEntry(
  providerId: AutomaticAnimeProviderId, entry: AnimeFlowEpisodeLink, signal?: AbortSignal,
): Promise<AnimeFlowEpisodeLink | undefined> {
  try {
    return await resolveAnimeFlowLink(providerId, entry, signal);
  } catch (error) {
    throwIfAborted(signal);
    if (providerId !== "7sefun") throw error;
    // One failed Seven Color player page should not discard other lines for the episode.
  }
}

export async function lookupAutomaticAnimeLines(
  providerId: AutomaticAnimeProviderId, media: Media, episodeNumber: number, signal?: AbortSignal,
): Promise<AutomaticAnimeLine[]> {
  throwIfAborted(signal);
  if (media.type !== "anime" || !isEpisodeNumber(episodeNumber)) return [];
  const work = await matchingWork(providerId, media, signal);
  if (!work) return [];
  throwIfAborted(signal);
  const links = (await listAnimeFlowEpisode(providerId, work, episodeNumber, signal)).slice(0, maxLines)
    .map((entry) => {
      const name = entry.line.normalize("NFKC").trim().replace(/\s+/gu, " ");
      return { entry, name, identity: compactCjk(name).toLowerCase().slice(0, 80) };
    });
  throwIfAborted(signal);
  const lines = await Promise.all(links.map(async ({ entry, name, identity }, index): Promise<AutomaticAnimeLine | undefined> => {
    const label = lineLabel(name);
    const pageUrl = entry.kind === "page" ? episodePageUrl(providerId, work.id, entry.url) : undefined;
    if (entry.kind === "page") {
      if (!pageUrl) return;
      if (!entry.needsResolve || providerId !== "7sefun") return { url: pageUrl, kind: "page", label, providerId };
    }
    if (providerId !== "girigiri" && providerId !== "7sefun") return;
    const resolved = await resolveEpisodeEntry(providerId, entry, signal);
    if (resolved?.kind === "page" && pageUrl && episodePageUrl(providerId, work.id, resolved.url) === pageUrl) {
      return { url: pageUrl, kind: "page", label, providerId };
    }
    const address = resolved?.kind === "video" ? parseAnimeOnlineUrl(resolved.url) : undefined;
    if (!address || address.kind === "embed") return;
    const key: (string | number)[] = [providerId, work.id, identity];
    // Indistinguishable upstream names cannot safely carry a preference across episodes.
    if (links.some((other, otherIndex) => otherIndex !== index && other.identity === identity)) key.push(episodeNumber, index);
    return {
      url: address.url, kind: address.kind, label, providerId,
      lineKey: JSON.stringify(key),
      ...(pageUrl ? { pageUrl } : {}),
    };
  }));
  throwIfAborted(signal);
  const distinct = new Map<string, AutomaticAnimeLine>();
  for (const line of lines) {
    if (!line) continue;
    const key = (line.kind === "page" ? "page:" : "video:") + line.url;
    if (!distinct.has(key)) distinct.set(key, line);
  }
  return [...distinct.values()];
}
