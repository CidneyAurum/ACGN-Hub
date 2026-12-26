import type { LocalDownloadReading } from "./local-download";
import type { ResourceItem } from "./resource";
import { resourceBookEdition } from "./book-reading-edition";
import { sourceEndpointRevision } from "./exact-source-work";
import type { SourceConfig } from "./source";

export interface ComicWork {
  configId: string; revision: string; itemId: string; title: string; source: string;
}
export interface ComicPosition {
  work: ComicWork; resourceId: string; chapter: string; page: number;
}
export interface ComicLocation {
  edition: string; title: string; chapterId: string; chapter: string; page: number;
}
export function comicWork(config: SourceConfig, itemId: string, title: string): ComicWork {
  return { configId: config.id, revision: sourceEndpointRevision(config), source: config.name, itemId, title };
}
export function comicKey(work: ComicWork) {
  return JSON.stringify([work.configId, work.revision, work.itemId]);
}
export function chapterLabel(item: ResourceItem) {
  return String(item.metadata.chapterName || item.title);
}
export function chapterLanguage(item: ResourceItem) {
  const code = String(item.language || item.metadata.translatedLanguage || "").toLowerCase();
  if (code === "zh-hk" || code === "zh-tw" || code === "zh-hant") return "繁中";
  if (code === "zh" && item.sourceId.startsWith("mangadex:")) return "简中";
  if (code.startsWith("zh")) return "中文";
  return code === "en" ? "英文" : code === "ja" ? "日文" : code;
}
export function isChineseChapter(item: ResourceItem) {
  return ["中文", "简中", "繁中"].includes(chapterLanguage(item));
}
export function compactChapter(item: ResourceItem) {
  if (!item.sourceId.startsWith("mangadex:") || item.chapter == null) return chapterLabel(item);
  return "第" + item.chapter + "话";
}
export function localComicLocation(reading: LocalDownloadReading | undefined, hash: string, title: string, page: number): ComicLocation {
  return {
    edition: reading?.comicEdition || reading?.bookEdition || reading?.editionId || "local:" + hash,
    title: reading?.seriesTitle || title,
    chapter: reading?.unitTitle || title,
    chapterId: reading?.resourceId || hash,
    page,
  };
}

export function comicLocation(position: ComicPosition): ComicLocation {
  return { edition: comicKey(position.work), title: position.work.title + " · " + position.work.source,
    chapterId: position.resourceId, chapter: position.chapter, page: position.page };
}

// Numbered extras are searchable, but can only be matched across sources by hand.
export function chapterKey(label: string): string | undefined {
  if (/番外|特別|特别|特典|附录|外传|外傳|短篇|序章|加筆|加笔|extra|special|oneshot|[上下中]篇|[(（][上下中][)）]/i.test(label.normalize("NFKC"))) return;
  return comicUnitKey(label);
}

export function comicUnitKey(label: string): string | undefined {
  const text = label.normalize("NFKC").trim().replace(/([卷巻])(?=第?\s*\d)/g, "$1 ");
  const chapter = text.match(/(?:^|\s)(?:第\s*)?(\d+(?:\.\d+)?)\s*[话話章回集](?![上下中])/)
    ?? text.match(/(?:^|\s)(?:ch(?:apter)?\.?|話|话)\s*(\d+(?:\.\d+)?)(?=\s|$)/i)
    ?? text.match(/^(\d+(?:\.\d+)?)$/);
  if (chapter) return "chapter:" + Number(chapter[1]);
  const volume = text.match(/^(?:第\s*)?(\d+(?:\.\d+)?)\s*[卷巻](?:$|\s|[·:])/) ?? text.match(/^(?:vol\.?|卷|巻)\s*(\d+(?:\.\d+)?)$/i);
  if (volume) return "volume:" + Number(volume[1]);
}

/** A number is an exact unit filter. A bare number may refer to either a volume or a chapter. */
export function matchesComicChapter(label: string, filter: string): boolean {
  const normalize = (value: string) => value.normalize("NFKC").toLowerCase().replace(/話/g, "话").replace(/巻/g, "卷").replace(/\s+/g, "");
  const query = normalize(filter);
  if (!query) return true;
  const unit = query.match(/^(?:第)?(\d+(?:\.\d+)?)([话卷章回集])?$/);
  if (!unit) return normalize(label).includes(query);
  const key = comicUnitKey(label);
  if (!key) return false;
  const [kind, number] = key.split(":");
  return Number(number) === Number(unit[1]) && (!unit[2] || kind === (unit[2] === "卷" ? "volume" : "chapter"));
}

export function uniqueChapter(label: string, items: ResourceItem[]): ResourceItem | undefined {
  const key = chapterKey(label);
  if (!key) return;
  const matches = items.filter((item) => chapterKey(chapterLabel(item)) === key);
  return matches.length === 1 ? matches[0] : undefined;
}

export function comicSequence(resources: ResourceItem[], current: ResourceItem) {
  const edition = resourceBookEdition(current);
  if (!edition) return [current];
  const kind = chapterKey(chapterLabel(current))?.split(":")[0];
  const entries = resources.flatMap((item) => {
    if (resourceBookEdition(item) !== edition) return [];
    const key = chapterKey(chapterLabel(item))?.split(":");
    if (key?.[0] !== kind) return [];
    return [{ item, number: key ? Number(key[1]) : Infinity }];
  });
  return entries.sort((a, b) => a.number - b.number).map(({ item }) => item);
}

export type CompareMode = "balanced" | "quality" | "speed";
export interface Sample { width: number; height: number; speed?: number }
export function recommend<T extends Sample>(samples: T[], mode: CompareMode): T | undefined {
  const pixels = Math.max(1, ...samples.map((s) => s.width * s.height));
  const speed = Math.max(0, ...samples.map((s) => s.speed ?? 0));
  const qualityWeight = !speed || mode === "quality" ? 1 : mode === "speed" ? 0 : 0.6;
  const score = (s: T) => qualityWeight * s.width * s.height / pixels + (1 - qualityWeight) * (s.speed ?? 0) / (speed || 1);
  return [...samples].sort((a, b) => score(b) - score(a))[0];
}

export const imageFilters = { 原图: "none", 轻度增强: "contrast(1.09) saturate(1.05)", 高对比: "contrast(1.28) saturate(1.08)" };
