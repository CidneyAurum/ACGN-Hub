export type AnimeOnlineSourceKind = "direct" | "hls" | "embed";

export interface AnimeOnlineCatalogueLine {
  providerId: "girigiri" | "7sefun";
  lineKey: string;
}

export interface AnimeOnlineSourceInput {
  url: string;
  label?: string;
  kind?: AnimeOnlineSourceKind;
  verifiedEpisode?: boolean;
  catalogueLine?: AnimeOnlineCatalogueLine;
}

export interface AnimeOnlineSource {
  id: string;
  mediaId: string;
  episodeId: string;
  kind: AnimeOnlineSourceKind;
  label: string;
  url: string;
  playbackUrl: string;
  verifiedEpisode: boolean;
  catalogueLine?: AnimeOnlineCatalogueLine;
}

export interface AnimeOnlineCandidate {
  id: string;
  label: string;
  url: string;
  kind: AnimeOnlineSourceKind;
  durationLabel?: string;
  uploader?: string;
  warnings: string[];
}

export const animeOnlineStorageKey = "acgn-hub.anime-online.v1";
export const unassignedAnimeEpisode = "unassigned";
