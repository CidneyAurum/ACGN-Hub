import type { Media } from "./media";

export interface AnimeEpisode {
  id: string;
  number: number;
  /** Continuous numbering for catalogues that combine separately listed installments. */
  seriesNumber?: number;
  title: string;
  airDate?: string;
}

interface EpisodeOverride {
  id: string;
  number: number;
  watched: boolean;
}

export interface AnimeEpisodeProgress {
  /** Older records only knew how many episodes were watched, starting from one. */
  through: number;
  overrides: EpisodeOverride[];
}

export const maxTrackedEpisodes = 99_999;

export function isBangumiNumericId(value: unknown): value is string {
  return typeof value === "string" && /^[1-9]\d*$/.test(value) && Number.isSafeInteger(Number(value));
}

export function isEpisodeNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value > 0 && value <= maxTrackedEpisodes;
}

export function animeSubjectId(media: Media): string | undefined {
  if (media.type !== "anime") return;
  const localId = media.id.startsWith("bangumi:") ? media.id.slice("bangumi:".length) : undefined;
  const remoteIds = [...new Set(media.externalIds.filter(({ provider }) => provider === "bangumi").map(({ value }) => value))];
  if (remoteIds.length > 1 || (remoteIds.length === 1 && !isBangumiNumericId(remoteIds[0]))) return;
  if (localId !== undefined && (!isBangumiNumericId(localId) || (remoteIds.length && remoteIds[0] !== localId))) return;
  return localId ?? remoteIds[0];
}

export function readAnimeEpisodeProgress(value: unknown): AnimeEpisodeProgress | undefined {
  if (!value || typeof value !== "object") return;
  const { through, overrides } = value as Partial<AnimeEpisodeProgress>;
  if ((through !== 0 && !isEpisodeNumber(through)) || !Array.isArray(overrides) || overrides.length > maxTrackedEpisodes) return;
  const numbers = new Set<number>();
  const identities = new Set<string>();
  const valid: EpisodeOverride[] = [];
  for (const choice of overrides) {
    if (!choice || !isBangumiNumericId(choice.id) || !isEpisodeNumber(choice.number) || typeof choice.watched !== "boolean"
      || numbers.has(choice.number) || identities.has(choice.id)) continue;
    numbers.add(choice.number);
    identities.add(choice.id);
    valid.push({ id: choice.id, number: choice.number, watched: choice.watched });
  }
  return { through, overrides: valid };
}

export function watchedEpisodeCount({ through, overrides }: AnimeEpisodeProgress): number {
  return overrides.reduce((count, choice) => count + Number(choice.watched) - Number(choice.number <= through), through);
}
