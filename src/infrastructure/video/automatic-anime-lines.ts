import { isEpisodeNumber, type AnimeEpisode } from "@/domain/anime-episodes";
import { foldUnambiguousHanTitle } from "@/domain/han-title-variants";
import type { Media } from "@/domain/media";
import { MemoryCache } from "@/infrastructure/metadata/memory-cache";
import { throwIfAborted } from "@/shared/abort-signals";
import { GiriKeywordError, giriSearchTerm, listAnimeFlowEpisode, searchAnimeFlow, type AnimeFlowWork } from "./animeflow-catalogue";
import { parseAnimeOnlineUrl } from "./anime-online-sources";

const providerId = "girigiri";

export interface AutomaticAnimeLine {
  url: string;
  kind: "hls" | "direct";
  label: string;
  providerId: typeof providerId;
  lineKey: string;
}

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
const stageSuffix = /\s*(?:第\s*[0-9一二两兩三四五六七八九十]{1,3}(?:\s*[&、和至-]\s*第?\s*[0-9一二两兩三四五六七八九十]{1,3})*\s*(?:[赛賽]段|[阶階]段)|\b\d{1,2}(?:st|nd|rd|th)(?:\s*[&-]\s*\d{1,2}(?:st|nd|rd|th))*\s+stage)$/iu;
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
  // A stage-less alias (especially an acronym) is not a separate season match.
  if (primary.some(({ query }) => stageSuffix.test(query))) {
    return primary.filter(({ query }) => stageSuffix.test(query));
  }
  const namedArc = primary.some(({ query }) => arcTitle.test(query));
  const aliases = namedArc ? [] : media.aliases.flatMap((title) => {
    const alias = identifyTitle(title);
    if (!alias || primary.some(({ key }) => key !== alias.key && key.startsWith(alias.key))) return [];
    return [alias];
  });
  return [...primary, ...aliases].filter((title) => title.season === season && title.part === part && title.compilation === compilation);
}

interface CatalogueMatch {
  work: AnimeFlowWork;
  combined: boolean;
}

// Some directories use a single entry for numbered stages and put the franchise
// before the subtitle. A short query can find it, but only the full name can match.
function combinedTitles(identities: TitleIdentity[]): TitleIdentity[] {
  return identities.flatMap(({ query }) => {
    if (!stageSuffix.test(query)) return [];
    const base = query.replace(stageSuffix, "").trim();
    const words = base.split(" ");
    const names = [base];
    if (words.length === 2 && words.every((word) => word.length >= 3)) names.push(words[1] + " " + words[0]);
    return names.flatMap((name) => identifyTitle(name) ?? []);
  });
}

export function giriStageKeyword(title: string): string | undefined {
  const query = title.normalize("NFKC").trim();
  if (!stageSuffix.test(query)) return;
  const base = query.replace(stageSuffix, "").trim();
  const first = base.split(" ")[0];
  return giriSearchTerm(first.length >= 3 ? first : base || query);
}

async function matchingWork(media: Media, allowCombined: boolean, signal?: AbortSignal): Promise<CatalogueMatch | undefined> {
  const identities = matchingTitles(media);
  if (!identities.length) return;
  const combined = allowCombined ? combinedTitles(identities) : [];
  const keys = new Set(identities.map(({ key }) => key));
  const combinedKeys = new Set(combined.map(({ key }) => key));
  const cacheKey = JSON.stringify([media.id, media.releaseYear, [...keys].sort(), [...combinedKeys].sort()]);
  const cached = catalogues.get<CatalogueMatch>(cacheKey);
  if (cached) return cached;

  const knownNames = [...new Set(identities.map(({ query }) => query))];
  const queries = [...new Set([
    knownNames[0],
    ...(combined.length ? [giriStageKeyword(knownNames[0]) ?? knownNames[0]] : []),
    ...knownNames.slice(1, 3),
    ...combined.map(({ query }) => query),
    ...identities.flatMap(({ query, base }) => [query, compactCjk(query), base]),
  ].map(giriSearchTerm))].slice(0, maxQueries);
  let rejected: GiriKeywordError | undefined;
  for (const query of queries) {
    let works: AnimeFlowWork[];
    try {
      works = await searchAnimeFlow(providerId, query, signal);
    } catch (cause) {
      throwIfAborted(signal);
      if (!(cause instanceof GiriKeywordError)) throw cause;
      rejected = cause;
      continue;
    }
    throwIfAborted(signal);
    const exact = new Map<string, AnimeFlowWork>();
    const merged = new Map<string, AnimeFlowWork>();
    for (const work of works) {
      const title = identifyTitle(work.title);
      if (!title) continue;
      if (keys.has(title.key)) exact.set(work.id, work);
      else if (combinedKeys.has(title.key) && (!work.year || !media.releaseYear || work.year === media.releaseYear)) {
        merged.set(work.id, work);
      }
    }
    const matching = exact.size ? exact : merged;
    if (matching.size > 1) return;
    const work = matching.values().next().value;
    if (work) {
      const match = { work, combined: !exact.size };
      catalogues.set(cacheKey, match, catalogueTtl);
      return match;
    }
  }
  if (rejected) throw rejected;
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

export async function lookupAutomaticAnimeLines(
  media: Media, episode: number | Pick<AnimeEpisode, "number" | "seriesNumber">, signal?: AbortSignal,
): Promise<AutomaticAnimeLine[]> {
  throwIfAborted(signal);
  const { number, seriesNumber } = typeof episode === "number" ? { number: episode } : episode;
  if (media.type !== "anime" || !isEpisodeNumber(number)) return [];
  const match = await matchingWork(media, isEpisodeNumber(seriesNumber) && seriesNumber > number, signal);
  if (!match) return [];
  const { work } = match;
  const episodeNumber = match.combined && seriesNumber ? seriesNumber : number;
  throwIfAborted(signal);
  const links = (await listAnimeFlowEpisode(providerId, work, episodeNumber, signal)).slice(0, maxLines)
    .map((entry) => {
      const name = entry.line.normalize("NFKC").trim().replace(/\s+/gu, " ");
      return { entry, name, identity: compactCjk(name).toLowerCase().slice(0, 80) };
    });
  throwIfAborted(signal);
  const distinct = new Map<string, AutomaticAnimeLine>();
  for (const [index, { entry, name, identity }] of links.entries()) {
    if (entry.kind !== "video") continue;
    const address = parseAnimeOnlineUrl(entry.url);
    if (!address || address.kind === "embed" || distinct.has(address.url)) continue;
    const key: (string | number)[] = [providerId, work.id, identity];
    // Indistinguishable upstream names cannot safely carry a preference across episodes.
    if (links.some((other, otherIndex) => otherIndex !== index && other.identity === identity)) key.push(episodeNumber, index);
    distinct.set(address.url, {
      url: address.url, kind: address.kind, label: lineLabel(name), providerId,
      lineKey: JSON.stringify(key),
    });
  }
  return [...distinct.values()];
}
