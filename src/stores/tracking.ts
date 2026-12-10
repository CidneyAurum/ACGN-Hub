import { defineStore } from "pinia";
import { animeSubjectId, isBangumiNumericId, isEpisodeNumber, maxTrackedEpisodes, readAnimeEpisodeProgress, watchedEpisodeCount,
  type AnimeEpisode, type AnimeEpisodeProgress } from "@/domain/anime-episodes";
import type { Media } from "@/domain/media";
import { useMediaLibraryStore } from "./media-library";

export type TrackingStatus = "wish" | "watching" | "completed" | "on_hold" | "dropped";
export interface Tracking {
  status: TrackingStatus;
  episode: number;
  total?: number;
  updatedAt?: string;
  episodeProgress?: AnimeEpisodeProgress;
}
export const trackingLabels: Record<TrackingStatus, string> = { wish: "想看", watching: "在看", completed: "看过", on_hold: "搁置", dropped: "不再追" };

export function readTracking(media: Media): Tracking {
  const value = media.metadata.tracking as Partial<Tracking> | undefined;
  const episodeProgress = animeSubjectId(media) ? readAnimeEpisodeProgress(value?.episodeProgress) : undefined;
  const episode = episodeProgress ? watchedEpisodeCount(episodeProgress) : isEpisodeNumber(value?.episode) ? value.episode : 0;
  const total = isEpisodeNumber(value?.total) ? value.total : undefined;
  return {
    status: value?.status && Object.prototype.hasOwnProperty.call(trackingLabels, value.status) ? value.status : "wish",
    episode,
    ...(total !== undefined ? { total: episodeProgress ? Math.max(total, episode) : total } : {}),
    updatedAt: value?.updatedAt,
    ...(episodeProgress ? { episodeProgress } : {}),
  };
}

export function isEpisodeWatched(tracking: Tracking, episode: AnimeEpisode): boolean {
  const progress = tracking.episodeProgress;
  return progress?.overrides.find(({ id }) => id === episode.id)?.watched ?? episode.number <= (progress?.through ?? tracking.episode);
}

function advanceEpisodeProgress(progress: AnimeEpisodeProgress): AnimeEpisodeProgress {
  const byNumber = new Map(progress.overrides.map((choice) => [choice.number, choice]));
  let next = progress.overrides.reduce((number, choice) =>
    !choice.watched && choice.number <= progress.through ? Math.min(number, choice.number) : number, progress.through + 1);
  while (byNumber.get(next)?.watched) next++;
  if (!isEpisodeNumber(next)) throw new Error("观看进度需要是有效集数");
  return {
    through: Math.max(progress.through, next),
    overrides: progress.overrides.map((choice) => choice.number === next ? { ...choice, watched: true } : choice),
  };
}

export const useTrackingStore = defineStore("tracking", () => {
  const library = useMediaLibraryStore();
  function get(media: Media): Tracking { return readTracking(library.items.find((item) => item.id === media.id) ?? media); }

  function write(media: Media, change: (previous: Tracking) => Tracking | undefined): Promise<void> {
    return library.updateMedia(media, (current) => {
      const tracking = change(readTracking(current));
      if (!tracking) return;
      return { ...current, metadata: { ...current.metadata, tracking: { ...tracking, updatedAt: new Date().toISOString() } } };
    });
  }

  function update(media: Media, patch: Partial<Tracking>): Promise<void> {
    return write(media, (previous) => {
      const tracking = { ...previous, ...patch };
      if (patch.episode !== undefined && patch.episode !== previous.episode && patch.episodeProgress === undefined) delete tracking.episodeProgress;
      if (tracking.episode !== 0 && !isEpisodeNumber(tracking.episode)) throw new Error("观看进度需要是有效集数");
      if (tracking.total !== undefined && !isEpisodeNumber(tracking.total)) throw new Error("总集数无效");
      if (tracking.episodeProgress) {
        tracking.episode = watchedEpisodeCount(tracking.episodeProgress);
        if (tracking.total !== undefined) tracking.total = Math.max(tracking.total, tracking.episode);
      } else if (tracking.total !== undefined) {
        tracking.episode = Math.min(tracking.episode, tracking.total);
      }
      return tracking;
    });
  }

  function setStatus(media: Media, status: TrackingStatus): Promise<void> { return update(media, { status }); }

  function advance(media: Media, knownTotal?: number): Promise<void> {
    return write(media, (previous) => {
      const total = previous.total ?? (isEpisodeNumber(knownTotal) ? knownTotal : undefined);
      const canAdvance = total === undefined || previous.episode < total;
      const episodeProgress = canAdvance && previous.episodeProgress ? advanceEpisodeProgress(previous.episodeProgress) : previous.episodeProgress;
      const nextCount = previous.episode + Number(canAdvance);
      const episode = episodeProgress ? watchedEpisodeCount(episodeProgress) : Math.min(total ?? nextCount, nextCount);
      if (episode !== 0 && !isEpisodeNumber(episode)) throw new Error("观看进度需要是有效集数");
      return { ...previous, episode, ...(total !== undefined ? { total } : {}), ...(episodeProgress ? { episodeProgress } : {}),
        status: total !== undefined && episode >= total ? "completed" : "watching" };
    });
  }

  async function setEpisodeWatched(media: Media, episode: AnimeEpisode, watched: boolean, knownTotal?: number): Promise<void> {
    if (!animeSubjectId(media) || !isBangumiNumericId(episode.id) || !isEpisodeNumber(episode.number)) throw new Error("剧集身份无效");
    await write(media, (previous) => {
      if (isEpisodeWatched(previous, episode) === watched) return;
      const saved = previous.episodeProgress ?? { through: previous.episode, overrides: [] };
      const episodeProgress = {
        through: saved.through,
        overrides: [...saved.overrides.filter((choice) => choice.id !== episode.id && choice.number !== episode.number),
          { id: episode.id, number: episode.number, watched }],
      };
      const count = watchedEpisodeCount(episodeProgress);
      const declaredTotal = isEpisodeNumber(knownTotal) ? Math.max(previous.total ?? 0, knownTotal) : previous.total;
      const total = declaredTotal !== undefined ? Math.max(declaredTotal, count, episode.number) : undefined;
      let status = previous.status;
      if (status !== "on_hold" && status !== "dropped") {
        if (!watched && status === "completed") status = "watching";
        if (watched && status === "wish") status = "watching";
        if (watched && total !== undefined && count >= total) status = "completed";
      }
      return { ...previous, episode: count, ...(total !== undefined ? { total } : {}), status, episodeProgress };
    });
  }

  return { get, update, setStatus, advance, setEpisodeWatched };
});
