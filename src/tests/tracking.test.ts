import { afterEach, describe, expect, it, vi } from "vitest";
import { createPinia, setActivePinia } from "pinia";
import { animeSubjectId, type AnimeEpisode } from "@/domain/anime-episodes";
import { portableShelfRecords } from "@/domain/profile-backup";
import { isEpisodeWatched, readTracking, useTrackingStore } from "@/stores/tracking";
import type { Media } from "@/domain/media";
const state = vi.hoisted(() => ({ items: [] as Media[] }));
vi.mock("@/infrastructure/library/create-media-library-repository", () => ({
  createMediaLibraryRepository: async () => ({
    list: async () => [...state.items],
    upsert: async (media: Media) => { state.items = [media, ...state.items.filter((item) => item.id !== media.id)]; },
  }),
}));
const media: Media = { id: "bangumi:400602", type: "anime", title: "芙莉莲", aliases: [], externalIds: [], metadata: { rating: 8.5 } };
const episode = (number: number): AnimeEpisode => ({ id: (1227086 + number).toString(), number, title: `第 ${number} 集` });

describe("local anime tracking", () => {
  afterEach(() => { state.items = []; });
  it("saves tracking progress within the existing media record without losing metadata", async () => {
    setActivePinia(createPinia());
    const store = useTrackingStore();
    await store.setStatus(media, "watching");
    await store.advance(media);
    expect(state.items[0].metadata.rating).toBe(8.5);
    expect(readTracking(state.items[0])).toMatchObject({ status: "watching", episode: 1 });
    await store.update(media, { total: 2 });
    await store.advance(media);
    expect(readTracking(state.items[0])).toMatchObject({ status: "completed", episode: 2 });
  });

  it("keeps separate watched episodes and fills gaps without losing legacy progress", async () => {
    setActivePinia(createPinia());
    state.items = [{ ...media, metadata: { ...media.metadata, tracking: { status: "watching", episode: 2, total: 4 } } }];
    const store = useTrackingStore();
    await store.setEpisodeWatched(media, episode(4), true);
    await store.setEpisodeWatched(media, episode(1), false);
    const watched = () => [1, 2, 3, 4].map((number) => isEpisodeWatched(store.get(media), episode(number)));
    expect(watched()).toEqual([false, true, false, true]);
    expect(store.get(media)).toMatchObject({ episode: 2, total: 4, status: "watching" });
    await store.advance(media);
    expect(watched()).toEqual([true, true, false, true]);
    await store.advance(media);
    expect(watched()).toEqual([true, true, true, true]);
    expect(store.get(media)).toMatchObject({ episode: 4, status: "completed" });
    await store.setEpisodeWatched(media, episode(2), false);
    expect(watched()).toEqual([true, false, true, true]);
    expect(store.get(media)).toMatchObject({ episode: 3, status: "watching" });
  });

  it("merges concurrent updates and preserves individual marks in library backup", async () => {
    setActivePinia(createPinia());
    const store = useTrackingStore();
    await Promise.all([
      store.setEpisodeWatched(media, episode(4), true),
      store.setEpisodeWatched(media, episode(2), true),
      store.setEpisodeWatched(media, episode(4), true),
    ]);
    const restored = readTracking(portableShelfRecords(state.items)[0]);
    expect(restored).toMatchObject({ episode: 2, status: "watching" });
    expect([1, 2, 3, 4].map((number) => isEpisodeWatched(restored, episode(number)))).toEqual([false, true, false, true]);
  });

  it("rejects a conflicting Bangumi identity or a non-anime work", async () => {
    setActivePinia(createPinia());
    const store = useTrackingStore();
    const conflicting = { ...media, externalIds: [{ provider: "bangumi", value: "2" }] };
    expect(animeSubjectId(conflicting)).toBeUndefined();
    await expect(store.setEpisodeWatched(conflicting, episode(1), true)).rejects.toThrow("剧集身份无效");
    await expect(store.setEpisodeWatched({ ...media, type: "manga" }, episode(1), true)).rejects.toThrow("剧集身份无效");
    expect(state.items).toEqual([]);
  });
});
