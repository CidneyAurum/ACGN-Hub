import type { Media } from "./media";

// Reviewed identities use stable IDs, so similarly named works and individual
// volumes keep their own titles. Sources can still supply additional aliases.
const reviewedTitles = [{
  id: "bangumi:573423",
  type: "novel",
  title: "玩乐关系",
  aliases: ["玩樂關係", "玩玩的恋爱关系", "玩玩的戀愛關係", "あそびのかんけい", "桌游咖"],
}] as const;

export function mediaTitleVariants(media: Media): string[] {
  return [...new Set([media.title, media.originalTitle, ...media.aliases]
    .flatMap((value) => value?.trim() ? [value.trim()] : []))];
}

export function applyReviewedMediaTitle(media: Media): Media {
  const reviewed = reviewedTitles.find(({ id, type }) => id === media.id && type === media.type);
  return reviewed ? { ...media, title: reviewed.title, aliases: [...new Set([...mediaTitleVariants(media), ...reviewed.aliases])] } : media;
}

export function findReviewedMediaTitle(keyword: string, type: Media["type"]): string | undefined {
  const key = keyword.normalize("NFKC").trim().toLowerCase();
  return reviewedTitles.find((entry) => entry.type === type && [entry.title, ...entry.aliases]
    .some((title) => title.normalize("NFKC").toLowerCase() === key))?.id;
}
