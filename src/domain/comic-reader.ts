import { chapterKey, chapterLabel } from "./book-directory";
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
export { chapterLabel, chapterLanguage, compactChapter, chapterKey, comicUnitKey, isChineseChapter, matchesComicChapter } from "./book-directory";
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
