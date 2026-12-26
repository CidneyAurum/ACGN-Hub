import type { AnimeEpisode } from "@/domain/anime-episodes";
import { unassignedAnimeEpisode } from "@/domain/anime-online";
import type { useAnimeOnlineStore } from "@/stores/anime-online";

export const positionPrefix = "acgn-hub.anime-online-position.v1:";
export const lastEpisodePrefix = "acgn-hub.anime-online-last-episode.v1:";

export function lastPlayedEpisode(mediaId: string, online: Pick<ReturnType<typeof useAnimeOnlineStore>, "selectedFor">): string | undefined {
  try {
    const episodeId = window.localStorage.getItem(lastEpisodePrefix + mediaId);
    const selected = episodeId && online.selectedFor(mediaId, episodeId);
    if (selected && Number(window.localStorage.getItem(positionPrefix + selected.id)) > 1) return selected.episodeId;
  } catch { /* Start from the tracking list when storage is unavailable. */ }
}

export function isScheduled(episode: AnimeEpisode): boolean {
  const date = new Date();
  const today = [date.getFullYear(), String(date.getMonth() + 1).padStart(2, "0"), String(date.getDate()).padStart(2, "0")].join("-");
  return !!episode.airDate && episode.airDate > today;
}

// The detail page and player must agree even when there are gaps in the watched list.
export function defaultEpisode(episodes: AnimeEpisode[], remembered: string | undefined, watched: (episode: AnimeEpisode) => boolean): AnimeEpisode | undefined {
  if (remembered === unassignedAnimeEpisode) return;
  const aired = episodes.filter((episode) => !isScheduled(episode));
  return aired.find(({ id }) => id === remembered) ?? aired.find((episode) => !watched(episode)) ?? aired[0];
}
