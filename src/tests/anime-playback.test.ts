import { describe, expect, it } from "vitest";
import {
  animeVideoBindingKey, reachesAnimeWatchThreshold, saveAnimeVideoBinding, savedAnimeVideoBinding,
  singleAnimeVideoEpisodeNumber, type AnimeVideoBinding, type AnimeVideoIdentity,
} from "@/domain/anime-playback";
import type { DownloadTask } from "@/domain/download";
import type { LocalDownloadTask } from "@/domain/local-download";
import type { ResourceItem } from "@/domain/resource";

const root = "D:\\ACGN-E2E\\Library";
const first = root + "\\Episode 01.mp4";
const second = root + "\\Episode 02.mp4";
const when = "2026-12-09T03:15:20.000Z";
const identity: AnimeVideoIdentity = { path: first, owner: { collection: "engine", id: "one" },
  session: { kind: "video", sizeBytes: 200, contentSha256: "a".repeat(64) } };
const binding: AnimeVideoBinding = { mediaId: "bangumi:21", subjectId: "21", mediaTitle: "纸城",
  episode: { id: "101", number: 1, title: "旅程开始" } };

function storage() {
  const data = new Map<string, string>();
  return { getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => { data.set(key, value); } };
}

const engineTask: DownloadTask = {
  id: "one", mediaId: binding.mediaId, resourceId: "release-1", engineId: "aria2", directory: root,
  sourceUrl: "https://fixture.example.test/one.mp4", protocol: "http", state: "completed",
  files: [first], totalBytes: 200, completedBytes: 200, speedBytesPerSecond: 0,
  dedupeKey: "one", createdAt: when, updatedAt: when,
};
const resource: ResourceItem = {
  id: "release-1", mediaId: binding.mediaId, sourceId: "test", sourceItemId: "show",
  title: "纸城 - 第01话", protocol: "http", targetUrl: engineTask.sourceUrl, episode: 1, metadata: {}, createdAt: when,
};
const localTask: LocalDownloadTask = {
  id: "local-one", kind: "video", stage: "completed", directory: root, sourceName: "test",
  title: "纸城 - 第01话", outputPath: first, completedUnits: 100, totalUnits: 100, createdAt: when, updatedAt: when,
  reading: { mediaId: binding.mediaId, seriesTitle: "纸城", unitNumber: 1 },
};

describe("anime playback identity and progress", () => {
  it("persists the chosen episode and an explicit unbind for the same verified video", () => {
    const store = storage();
    expect(savedAnimeVideoBinding(store, identity)).toBeUndefined();
    expect(saveAnimeVideoBinding(store, identity, binding)).toBe(true);
    const alias = { ...identity, path: "d:/acgn-e2e/library/episode 01.mp4" };
    expect(savedAnimeVideoBinding(store, alias)).toEqual(binding);
    expect(saveAnimeVideoBinding(store, alias, null)).toBe(true);
    expect(savedAnimeVideoBinding(store, identity)).toBeNull();
  });

  it("does not reuse a correction for other outputs, replaced content, or another download owner", () => {
    const store = storage();
    saveAnimeVideoBinding(store, identity, binding);
    expect(savedAnimeVideoBinding(store, { ...identity, path: second })).toBeUndefined();
    expect(savedAnimeVideoBinding(store, { ...identity, owner: { collection: "local", id: "one" } })).toBeUndefined();
    expect(savedAnimeVideoBinding(store, { ...identity, session: { ...identity.session, contentSha256: "b".repeat(64) } })).toBeUndefined();
    expect(animeVideoBindingKey({ ...identity, session: { ...identity.session, contentSha256: "invalid" } })).toBeUndefined();
  });

  it("accepts episode evidence only from matching single-episode download metadata", () => {
    expect(singleAnimeVideoEpisodeNumber({ path: first, engineTask, resource })).toBe(1);
    expect(singleAnimeVideoEpisodeNumber({ path: first, engineTask: { ...engineTask, files: [first, root + "\\subtitle.ass"] }, resource })).toBe(1);
    expect(singleAnimeVideoEpisodeNumber({ path: first, engineTask: { ...engineTask, files: [first, second] }, resource })).toBeUndefined();
    expect(singleAnimeVideoEpisodeNumber({ path: first, engineTask, resource: { ...resource, mediaId: "bangumi:42" } })).toBeUndefined();
    expect(singleAnimeVideoEpisodeNumber({ path: first, engineTask, resource: { ...resource, metadata: { videoKind: "clip" } } })).toBeUndefined();
    expect(singleAnimeVideoEpisodeNumber({ path: first, engineTask, resource: { ...resource, episode: undefined } })).toBeUndefined();
    expect(singleAnimeVideoEpisodeNumber({ path: first, localTask })).toBe(1);
    expect(singleAnimeVideoEpisodeNumber({ path: second, localTask })).toBeUndefined();
    expect(singleAnimeVideoEpisodeNumber({ path: first, localTask: { ...localTask, stage: "downloading" } })).toBeUndefined();
  });

  it("uses 90 percent of a valid duration of at least two minutes", () => {
    expect(reachesAnimeWatchThreshold(108, 120)).toBe(true);
    expect(reachesAnimeWatchThreshold(107.99, 120)).toBe(false);
    expect(reachesAnimeWatchThreshold(119, 119)).toBe(false);
    expect(reachesAnimeWatchThreshold(Infinity, 120)).toBe(false);
    expect(reachesAnimeWatchThreshold(180, NaN)).toBe(false);
  });
});
