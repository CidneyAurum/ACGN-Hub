import { matchAuthorName } from "./author";
import { foldUnambiguousHanTitle } from "./han-title-variants";
import type { Media, MediaType } from "./media";
import { exactTitleKey } from "./media-titles";

export interface SourceTitleCandidate {
  config: { type: string; url: string; name?: string };
  candidate: {
    sourceItemId: string;
    title: string;
    aliases?: readonly string[];
    raw?: Record<string, unknown>;
  };
  warnings?: readonly string[];
}

// Each adapter represents one catalogue family even when a user configures
// several mirrors. Feeds, uploaded files and release attachments are excluded.
const workCatalogues: ReadonlyMap<string, MediaType> = new Map([
  ["lnovel", "novel"], ["wenku8_epub", "novel"], ["author_novel", "novel"],
  ["copymanga", "manga"], ["mangabz", "manga"], ["komiic", "manga"], ["manhuagui", "manga"], ["mangadex", "manga"],
  ["kungal", "visual_novel"], ["letmoe", "visual_novel"], ["shionlib", "visual_novel"],
  ["vndb_release", "visual_novel"], ["itch_freeware", "visual_novel"],
]);

interface Evidence { family: string; host: string; workId: string; title: string; key: string; sourceName: string }

const otherEdition = /同人|合集|插[画畫]集|衍生|番外|外[传傳]|(?:第\s*)[\d一二三四五六七八九十]+\s*[卷巻季期]|[（(]\s*(?:第\s*)?\d+\s*(?:卷|巻)?\s*[）)]\s*$|\bvol(?:ume)?\.?\s*\d+|\b(?:demo|trial|fanbook)\b/iu;
const mismatch = /同人|合集|衍生|番外|外[传傳]|不同作品|可能属于|不属于|身份不|匹配不/iu;
const authorLabel = /^(?:作者|著[者作]|原作|原作者|原著|author|writer)$/iu;

const isChinese = (value: string) => /\p{Script=Han}/u.test(value) &&
  !/[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u.test(value);
const consensusTitleKey = (value: string) => foldUnambiguousHanTitle(exactTitleKey(value));

export function sourceAuthorEvidence(media: Media, detail?: Record<string, unknown>): "agree" | "conflict" | "unknown" {
  const raw = record(media.metadata.raw);
  const authors = [...names(media.metadata.authors), ...names(raw?.authors), ...infoboxAuthors(raw?.infobox)];
  return compareAuthors(authors, sourceAuthors(detail));
}

export function isNovelWorkCatalogue(type: string): boolean {
  return workCatalogues.get(type) === "novel";
}

export function sourceAuthorsDisagree(left?: Record<string, unknown>, right?: Record<string, unknown>): boolean {
  return compareAuthors(sourceAuthors(left), sourceAuthors(right)) === "conflict";
}

function sourceAuthors(detail?: Record<string, unknown>): string[] {
  return [...names(detail?.authors), ...names(detail?.author)];
}

function authorScript(name: string): string | undefined {
  if (/[\p{Script=Hiragana}\p{Script=Katakana}]/u.test(name)) return "kana";
  if (/\p{Script=Hangul}/u.test(name)) return "hangul";
  if (/\p{Script=Han}/u.test(name)) return "han";
  if (/\p{Script=Latin}/u.test(name)) return "latin";
  if (/\p{Script=Cyrillic}/u.test(name)) return "cyrillic";
}

function compareAuthors(left: string[], right: string[]): "agree" | "conflict" | "unknown" {
  if (left.some((name) => right.some((other) => matchAuthorName({ name, aliases: [] }, other) === 100))) return "agree";
  if (!left.length || !right.length) return "unknown";
  const rightScripts = new Set(right.map(authorScript).filter(Boolean));
  // Unlike different names in the same script, a transliteration cannot be
  // contradicted just because the catalogues spell the name differently.
  return left.some((name) => rightScripts.has(authorScript(name))) ? "conflict" : "unknown";
}

/** Eligible names can be shown as choices even if only one source uses them. */
export function sourceDisplayTitleOptions(media: Media, candidates: readonly SourceTitleCandidate[]): string[] {
  const { evidence } = titleEvidence(media, candidates);
  return [...new Map(evidence.map(({ title }) => [exactTitleKey(title), title])).values()];
}

export function sourceDisplayTitleEvidence(media: Media, candidates: readonly SourceTitleCandidate[], title: string): string[] {
  const key = consensusTitleKey(title);
  return [...new Set(titleEvidence(media, candidates).evidence.filter((entry) => entry.key === key).map(({ sourceName }) => sourceName))];
}

/** Use an alternative automatically only when separate catalogues agree. */
export function inferSourceDisplayTitle(media: Media, candidates: readonly SourceTitleCandidate[]): string | undefined {
  const { evidence, ambiguous } = titleEvidence(media, candidates);
  if (ambiguous || evidence.length < 2) return undefined;
  const { key, title } = evidence[0];
  if (key === consensusTitleKey(media.title) || evidence.some((item) => item.key !== key)) return undefined;
  if (new Set(evidence.map(({ family }) => family)).size < 2 || new Set(evidence.map(({ host }) => host)).size < 2) return undefined;
  return evidence.find((item) => exactTitleKey(item.title) === key)?.title ?? title;
}

function titleEvidence(media: Media, candidates: readonly SourceTitleCandidate[]): { evidence: Evidence[]; ambiguous: boolean } {
  const evidence: Evidence[] = [];
  let ambiguous = false;
  if (otherEdition.test(media.title) || otherEdition.test(media.originalTitle ?? "")) return { evidence, ambiguous };
  const metadata = media.metadata;
  const raw = record(metadata.raw);
  const known = new Set([media.title, media.originalTitle ?? "", ...media.aliases].map(consensusTitleKey));
  const original = exactTitleKey(media.originalTitle ?? (typeof raw?.name === "string" ? raw.name : media.title));
  const families = new Map<string, Evidence[]>();
  for (const { config, candidate, warnings } of candidates) {
    const family = config.type;
    if (workCatalogues.get(family) !== media.type || warnings?.some((item) => mismatch.test(item))) continue;
    const title = candidate.title.trim();
    if (!isChinese(title) || otherEdition.test(title) || title.length > 160 || /[\r\n\u0000-\u001f]/u.test(title)) continue;
    const detail = candidate.raw;
    if (!candidate.sourceItemId || /^(?:file|resource|edition):/i.test(candidate.sourceItemId) ||
        detail?.selectedResourceId || detail?.selectedVersion ||
        (typeof detail?.editionLabel === "string" && otherEdition.test(detail.editionLabel))) continue;
    const host = hostname(config.url);
    if (!host) continue;
    const key = consensusTitleKey(title);
    const author = sourceAuthorEvidence(media, detail);
    if (author === "conflict") continue;
    const declaredAliases = [...(candidate.aliases ?? []), ...names(detail?.originalTitle)].map(exactTitleKey);
    if (!known.has(key) && (!original || !declaredAliases.includes(original) || author !== "agree")) continue;
    const namesFromFamily = families.get(family) ?? [];
    namesFromFamily.push({ family, host, workId: candidate.sourceItemId, title, key, sourceName: config.name ?? family });
    families.set(family, namesFromFamily);
  }
  // An ambiguous catalogue cannot supply a name, and its competing matches
  // must not disappear from the decision to change the display automatically.
  for (const [first, ...rest] of families.values()) {
    if (rest.some((item) => item.workId !== first.workId || item.key !== first.key)) ambiguous = true;
    else evidence.push(first, ...rest);
  }
  return { evidence, ambiguous };
}

function hostname(value: string): string | undefined {
  try {
    const url = new URL(value);
    if (!["https:", "http:"].includes(url.protocol)) return undefined;
    return url.hostname.toLowerCase().replace(/^www\./, "");
  } catch { return undefined; }
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function names(value: unknown): string[] {
  return (Array.isArray(value) ? value : [value]).flatMap((entry) => {
    if (typeof entry === "string") return entry.trim() ? [entry.trim()] : [];
    const person = record(entry);
    if (!person || typeof person.name !== "string" || !person.name.trim()) return [];
    return typeof person.position !== "string" || authorLabel.test(person.position) ? [person.name.trim()] : [];
  });
}

function infoboxAuthors(value: unknown): string[] {
  return Array.isArray(value) ? value.flatMap((item) => {
    const field = record(item);
    if (!field || typeof field.key !== "string" || !authorLabel.test(field.key.trim())) return [];
    return names(Array.isArray(field.value) ? field.value.map((entry) => record(entry)?.v ?? entry) : field.value);
  }) : [];
}
