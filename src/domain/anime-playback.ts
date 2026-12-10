import { isBangumiNumericId, isEpisodeNumber, type AnimeEpisode } from "./anime-episodes";
import type { DownloadTask } from "./download";
import { downloadOutputPathKey, getCompletedDownloadOutputs } from "./download-output";
import type { LocalDownloadTask } from "./local-download";
import { getLocalViewerKind, isLocalFileHash, type LocalViewerSession, type ViewerProgressOwner, type ViewerProgressStorage } from "./local-viewer";
import type { ResourceItem } from "./resource";

const bindingPrefix = "acgn-hub.anime-video-episode.v1:";

export interface AnimeVideoIdentity {
  path: string;
  session: Pick<LocalViewerSession, "kind" | "sizeBytes" | "contentSha256">;
  owner: ViewerProgressOwner;
}

export interface AnimeVideoBinding {
  mediaId: string;
  subjectId: string;
  mediaTitle: string;
  episode: AnimeEpisode;
}

export function animeVideoBindingKey({ path, session, owner }: AnimeVideoIdentity): string | undefined {
  const pathKey = downloadOutputPathKey(path);
  if (!pathKey || session.kind !== "video" || getLocalViewerKind(path) !== "video" ||
      !Number.isSafeInteger(session.sizeBytes) || session.sizeBytes <= 0 || !isLocalFileHash(session.contentSha256) ||
      (owner.collection !== "local" && owner.collection !== "engine") || !owner.id) return;
  return bindingPrefix + JSON.stringify([owner.collection, owner.id, pathKey, session.sizeBytes, session.contentSha256]);
}

// Null is an explicit unbind, including for a file whose metadata is otherwise enough to auto-match.
export function savedAnimeVideoBinding(storage: ViewerProgressStorage, identity: AnimeVideoIdentity): AnimeVideoBinding | null | undefined {
  const key = animeVideoBindingKey(identity);
  if (!key) return;
  try {
    const raw = storage.getItem(key);
    if (raw === null) return;
    const saved = JSON.parse(raw) as Partial<AnimeVideoBinding> | null;
    if (saved === null) return null;
    if (!saved || typeof saved.mediaId !== "string" || !saved.mediaId.trim() || !isBangumiNumericId(saved.subjectId) ||
        saved.mediaId.startsWith("bangumi:") && saved.mediaId !== `bangumi:${saved.subjectId}` ||
        typeof saved.mediaTitle !== "string" || !saved.mediaTitle.trim() || !saved.episode) return;
    const { id, number, title, airDate } = saved.episode;
    if (!isBangumiNumericId(id) || !isEpisodeNumber(number) || typeof title !== "string") return;
    return { mediaId: saved.mediaId, subjectId: saved.subjectId, mediaTitle: saved.mediaTitle,
      episode: { id, number, title, ...(typeof airDate === "string" ? { airDate } : {}) } };
  } catch { return; }
}

export function saveAnimeVideoBinding(storage: ViewerProgressStorage, identity: AnimeVideoIdentity, binding: AnimeVideoBinding | null): boolean {
  const key = animeVideoBindingKey(identity);
  if (!key) return false;
  try { storage.setItem(key, JSON.stringify(binding)); return true; }
  catch { return false; }
}

export function singleAnimeVideoEpisodeNumber(input: {
  path: string;
  localTask?: LocalDownloadTask;
  engineTask?: DownloadTask;
  resource?: ResourceItem;
  configuredRoots?: readonly string[];
}): number | undefined {
  const { path, localTask, engineTask, resource, configuredRoots } = input;
  const key = downloadOutputPathKey(path);
  if (!key || getLocalViewerKind(path) !== "video") return;
  if (localTask) {
    const reading = localTask.reading;
    if (localTask.kind === "video" && localTask.stage === "completed" && downloadOutputPathKey(localTask.outputPath) === key &&
        reading?.mediaId && isEpisodeNumber(reading.unitNumber)) return reading.unitNumber;
    return;
  }
  if (!engineTask?.mediaId || engineTask.state !== "completed" || !resource || resource.mediaId !== engineTask.mediaId ||
      resource.id !== engineTask.resourceId || !isEpisodeNumber(resource.episode) ||
      resource.metadata.videoKind === "clip" || resource.metadata.videoKind === "compilation" ||
      Array.isArray(resource.metadata.warnings) && resource.metadata.warnings.length > 0) return;
  if (engineTask.files.filter((file) => getLocalViewerKind(file) === "video").length > 1) return;
  const videos = getCompletedDownloadOutputs(engineTask, configuredRoots).filter((file) => getLocalViewerKind(file.path) === "video");
  if (videos.length === 1 && downloadOutputPathKey(videos[0].path) === key) return resource.episode;
}

export function reachesAnimeWatchThreshold(position: number, duration: number): boolean {
  return Number.isFinite(duration) && duration >= 120 && Number.isFinite(position) && position / duration >= 0.9;
}
