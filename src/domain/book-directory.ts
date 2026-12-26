import type { ResourceItem } from "./resource";
import { resourceMatchesKeywords } from "./galgame-resource";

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


export type BookKind = "novel" | "manga";
export interface BookFilters {
  category: string;
  language: string;
  illustrated: boolean;
  reverse: boolean;
}

export function newBookFilters(): BookFilters {
  return { category: "", language: "", illustrated: false, reverse: false };
}

export function directoryCategory(item: ResourceItem, kind: BookKind): string {
  if (kind === "manga") {
    const key = chapterKey(chapterLabel(item));
    return key?.startsWith("volume:") ? "单行本" : key || item.chapter != null ? "分话" : "其他";
  }
  if (item.metadata.downloadMode === "external_link") return "站外阅读";
  const format = item.format?.trim().toUpperCase();
  if (format === "TXT" || format === "EPUB") return format;
  return item.metadata.downloadMode === "novel_txt" ? "TXT" : "其他";
}

export function hasIllustrations(item: ResourceItem): boolean {
  return item.format?.toLowerCase() === "epub" && typeof item.metadata.imageCount === "number" && item.metadata.imageCount > 0;
}

export function matchesBookResource(item: ResourceItem, kind: BookKind, filter: BookFilters, query: string): boolean {
  if (filter.category && directoryCategory(item, kind) !== filter.category) return false;
  if (kind === "novel") {
    if (filter.illustrated && !hasIllustrations(item)) return false;
  } else {
    if (filter.language && chapterLanguage(item) !== filter.language) return false;
    // A plain number is an exact selection, including decimal and full-width numbers.
    const input = query.normalize("NFKC").replace(/\s+/g, "");
    if (/^第?\d+(?:\.\d+)?[话話章卷巻回集]?$/.test(input)) {
      const label = chapterLabel(item);
      return matchesComicChapter(label, input) ||
        (!comicUnitKey(label) && item.chapter != null && matchesComicChapter("第" + item.chapter + "话", input));
    }
    if (matchesComicChapter(chapterLabel(item), query)) return true;
  }
  return resourceMatchesKeywords(item, query);
}
