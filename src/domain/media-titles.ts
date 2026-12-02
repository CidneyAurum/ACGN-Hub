import type { Media } from "./media";

// Reviewed identities use stable IDs, so similarly named works and individual
// volumes keep their own titles. Sources can still supply additional aliases.
const reviewedTitles = [{
  id: "bangumi:573423",
  type: "novel",
  title: "玩乐关系",
  aliases: ["玩樂關係", "玩玩的恋爱关系", "玩玩的戀愛關係", "あそびのかんけい", "桌游咖"],
  sourceWorks: [{ provider: "lnovel:https://lnovel.animes.garden", itemId: "4649" }],
}] as const;

export function mediaTitleVariants(media: Media): string[] {
  return [...new Set([media.title, media.originalTitle, ...media.aliases]
    .flatMap((value) => value?.trim() ? [value.trim()] : []))];
}

export const exactTitleKey = (value: string) => value.normalize("NFKC").toLowerCase().trim().replace(/\s+/gu, " ");

export function verifiedSearchIdentity(media: Media, id: string, type: Media["type"]): boolean {
  if (media.id !== id || media.type !== type) return false;
  return !id.startsWith("bangumi:") || (media.metadata.raw as { nsfw?: boolean } | undefined)?.nsfw !== true;
}

export function applyReviewedMediaTitle(media: Media): Media {
  const reviewed = reviewedTitles.find(({ id, type }) => id === media.id && type === media.type);
  return reviewed ? { ...media, title: reviewed.title, aliases: [...new Set([...mediaTitleVariants(media), ...reviewed.aliases])] } : media;
}

export function reviewedDisplayTitle(id: string): string | undefined {
  return reviewedTitles.find((entry) => entry.id === id)?.title;
}

export function findReviewedMediaTitle(keyword: string, type: Media["type"]): string | undefined {
  const key = exactTitleKey(keyword);
  return reviewedTitles.find((entry) => entry.type === type && [entry.title, ...entry.aliases]
    .some((title) => exactTitleKey(title) === key))?.id;
}

export function findReviewedSourceItem(media: Media, provider: string): string | undefined {
  const entry = reviewedTitles.find(({ id, type }) => id === media.id && type === media.type);
  return entry?.sourceWorks.find((item) => item.provider === provider)?.itemId;
}
