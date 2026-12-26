import { createPinia, setActivePinia } from "pinia";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { animeOnlineStorageKey, unassignedAnimeEpisode } from "@/domain/anime-online";
import type { ResourceItem } from "@/domain/resource";
import { animeOnlineCandidatesFromResources, parseAnimeOnlineUrl, savedAnimeOnlineCandidates, searchPublicAnimeVideos } from "@/infrastructure/video/anime-online-sources";
import { useAnimeOnlineStore } from "@/stores/anime-online";

const mediaId = "bangumi:124";
const bvid = "BV1UqHi6uEie";
const directUrl = "https://media.example.test/first.mp4";
const hlsUrl = "https://media.example.test/stream/index.m3u8";

afterEach(() => vi.unstubAllGlobals());

describe("online anime addresses", () => {
  it("detects ordinary file and HLS URLs and safely keeps signed query parameters", () => {
    expect(parseAnimeOnlineUrl(`${hlsUrl}?token=opaque#ignored`)).toEqual({
      kind: "hls", url: `${hlsUrl}?token=opaque`, playbackUrl: `${hlsUrl}?token=opaque`,
    });
    expect(parseAnimeOnlineUrl("https://media.example.test/FIRST.WEBM")).toMatchObject({ kind: "direct" });
    expect(parseAnimeOnlineUrl("https://media.example.test/play?id=3", "direct")).toMatchObject({ kind: "direct" });
    expect(parseAnimeOnlineUrl("https://media.example.test/play?id=3")).toBeUndefined();
    expect(parseAnimeOnlineUrl(directUrl, "hls")).toBeUndefined();
  });

  it.each([
    "http://media.example.test/video.mp4", "file:///D:/video.mp4", "https://user:pass@media.example.test/video.mp4",
    "https://localhost/video.mp4", "https://media.local/video.mp4", "https://media.home.arpa/video.mp4",
    "https://127.0.0.1/video.mp4", "https://[::1]/video.mp4", "https://media.example.test:9443/video.mp4",
    `https://www.bilibili.com.example.test/video/${bvid}/`, `https://www.bilibili.com/video/${bvid}/?p=1&p=2`,
    "https://example.test/player.html",
  ])("rejects unsupported source input %s", (address) => expect(parseAnimeOnlineUrl(address)).toBeUndefined());

  it("derives the official embed from a canonical public submission and part", () => {
    expect(parseAnimeOnlineUrl(`https://www.bilibili.com/video/${bvid}/?p=2&spm_id_from=example`)).toEqual({
      kind: "embed", url: `https://www.bilibili.com/video/${bvid}/?p=2`,
      playbackUrl: `https://player.bilibili.com/player.html?bvid=${bvid}&page=2&autoplay=0`,
    });
    expect(parseAnimeOnlineUrl(`https://www.bilibili.com/video/${bvid}/`, "direct")).toBeUndefined();
  });
});

function resource(id: string, url: string, extra: Partial<ResourceItem> = {}): ResourceItem {
  return { id, mediaId, sourceId: "fixture", sourceItemId: id, title: id, protocol: "http", targetUrl: url,
    metadata: {}, createdAt: "2026-12-09T00:00:00Z", ...extra };
}

describe("online anime candidates", () => {
  it("uses the current work and episode, keeps unknown submissions for review and ignores downloads", () => {
    const rows = animeOnlineCandidatesFromResources(mediaId, [
      resource("本集", directUrl, { episode: 2 }),
      resource("重复", directUrl, { episode: 2 }),
      resource("其他集", "https://media.example.test/ep3.mp4", { episode: 3 }),
      resource("同名不同作品", "https://media.example.test/other.mp4", { mediaId: "bangumi:125", episode: 2 }),
      resource("下载", "magnet:?xt=urn:btih:00000000", { protocol: "magnet", episode: 2 }),
      resource("动态视频地址", "https://media.example.test/play?id=3", { episode: 2, format: "MP4" }),
      resource("公开预告", `https://www.bilibili.com/video/${bvid}`, { metadata: { warnings: ["仅预告"], uploader: "作者", durationLabel: "0:37" } }),
    ], 2);
    expect(rows.map(({ label, kind }) => [label, kind])).toEqual([["本集", "direct"], ["动态视频地址", "direct"], ["公开预告", "embed"]]);
    expect(rows[2]).toMatchObject({ uploader: "作者", durationLabel: "0:37", warnings: ["仅预告", "请先核对作品和集数。"] });
  });

  it("maps public search results without invoking a download inspector", async () => {
    const fetcher = vi.fn(async () => Response.json({ code: 0, data: { result: [
      { bvid, title: "作品 <em>预告</em>", author: "作者", duration: "0:25" },
    ] } }));
    vi.stubGlobal("fetch", fetcher);
    await expect(searchPublicAnimeVideos(`${bvid}?p=2`)).resolves.toEqual([expect.objectContaining({ kind: "embed", url: expect.stringContaining("?p=2") })]);
    expect(fetcher).not.toHaveBeenCalled();
    await expect(searchPublicAnimeVideos("作品")).resolves.toEqual([expect.objectContaining({ kind: "embed", label: "作品 预告", uploader: "作者", warnings: expect.arrayContaining(["请先核对作品和集数。"]) })]);
    expect(fetcher).toHaveBeenCalledOnce();
  });

  it("propagates cancellation for saved reads and direct and remote public searches", async () => {
    const signal = AbortSignal.abort();
    await expect(savedAnimeOnlineCandidates(mediaId, 2, signal)).rejects.toMatchObject({ name: "AbortError" });
    await expect(searchPublicAnimeVideos(bvid, signal)).rejects.toMatchObject({ name: "AbortError" });
    const fetcher = vi.fn(() => new Promise<Response>(() => {}));
    vi.stubGlobal("fetch", fetcher);
    const run = new AbortController();
    const pending = searchPublicAnimeVideos("作品", run.signal);
    run.abort();
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
  });
});

describe("per-episode online source choices", () => {
  const records = new Map<string, string>();
  const storage = { getItem: (key: string) => records.get(key) ?? null, setItem: vi.fn((key: string, value: string) => { records.set(key, value); }) };

  beforeEach(() => {
    records.clear(); storage.setItem.mockClear();
    vi.stubGlobal("window", { localStorage: storage });
    setActivePinia(createPinia());
  });

  it("persists independent choices, reuses a source id and removes only the specified episode source", async () => {
    const store = useAnimeOnlineStore();
    const hls = await store.saveSource(mediaId, "11", { url: hlsUrl, label: "首选", verifiedEpisode: true });
    const direct = await store.saveSource(mediaId, "11", { url: directUrl });
    const other = await store.saveSource(mediaId, "12", { url: directUrl, label: "第 2 集" });
    expect(direct).toMatchObject({ verifiedEpisode: false });
    expect(store.selectedFor(mediaId, "11")?.id).toBe(direct.id);
    await expect(store.saveSource(mediaId, "11", { url: `${hlsUrl}#chapter`, label: "重新命名" })).resolves.toMatchObject({
      id: hls.id, label: "重新命名", verifiedEpisode: true,
    });
    await store.selectSource(mediaId, "11", direct.id);
    await store.removeSource(mediaId, "12", direct.id);
    setActivePinia(createPinia());
    const restored = useAnimeOnlineStore();
    expect(restored.selectedFor(mediaId, "11")?.id).toBe(direct.id);
    expect(restored.sourcesFor(mediaId, "12")).toEqual([other]);
    await restored.removeSource(mediaId, "11", direct.id);
    expect(restored.selectedFor(mediaId, "11")?.id).toBe(hls.id);
  });

  it("enables episode verification only for confirmed direct or HLS playback with an episode id", async () => {
    const store = useAnimeOnlineStore();
    await expect(store.saveSource(mediaId, "11", { url: bvid, verifiedEpisode: true })).resolves.toMatchObject({ verifiedEpisode: false });
    await expect(store.saveSource(mediaId, unassignedAnimeEpisode, { url: directUrl, verifiedEpisode: true })).resolves.toMatchObject({ verifiedEpisode: false });
    await expect(store.saveSource(mediaId, "invalid", { url: directUrl, verifiedEpisode: true })).rejects.toThrow("选择作品和剧集");
  });

  it("keeps manual playback when auto lookup completes and carries an explicit line preference across episodes", async () => {
    const store = useAnimeOnlineStore();
    const manual = await store.saveSource(mediaId, "11", { url: directUrl });
    const preferred = { providerId: "girigiri", lineKey: "work:33:chs" } as const;
    await expect(store.saveSource(mediaId, "11", { url: hlsUrl, catalogueLine: preferred }, { ifEmpty: true })).resolves.toMatchObject({ id: manual.id });
    expect(store.sourcesFor(mediaId, "11")).toHaveLength(1);
    const chosen = await store.saveSource(mediaId, "11", { url: hlsUrl, catalogueLine: preferred }, { rememberLine: true });
    const fallback = { providerId: "girigiri", lineKey: "work:33:cht" } as const;
    await store.saveSource(mediaId, "12", { url: hlsUrl, catalogueLine: fallback }, { ifEmpty: true });
    await expect(store.saveSource(mediaId, "11", { url: `${hlsUrl}?renew=1`, catalogueLine: preferred })).resolves.toMatchObject({ id: chosen.id });
    setActivePinia(createPinia());
    const restored = useAnimeOnlineStore();
    expect(restored.preferredLineFor(mediaId)).toEqual(preferred);
    expect(restored.selectedFor(mediaId, "11")).toMatchObject({ id: chosen.id, url: `${hlsUrl}?renew=1` });
    expect(restored.selectedFor(mediaId, "12")?.catalogueLine).toEqual(fallback);
  });

  it("refreshes the same automatic URL without losing its id or replacing a later manual choice", async () => {
    const store = useAnimeOnlineStore();
    const line = { providerId: "girigiri", lineKey: "work:33:chs" } as const;
    const original = await store.saveSource(mediaId, "11", { url: hlsUrl, catalogueLine: line });
    const renewed = { url: hlsUrl + "?renew=1", catalogueLine: line };
    await store.refreshSource(original, renewed);
    const current = store.selectedFor(mediaId, "11")!;
    expect(current).toMatchObject({ id: original.id, url: renewed.url, verifiedEpisode: false });
    await store.refreshSource(original, { ...renewed, url: hlsUrl + "?stale=1" });
    expect(store.selectedFor(mediaId, "11")).toEqual(current);
    const manual = await store.saveSource(mediaId, "11", { url: directUrl });
    await store.refreshSource(current, { ...renewed, url: hlsUrl + "?renew=2" });
    expect(store.selectedFor(mediaId, "11")).toEqual(manual);
    const verified = await store.saveSource(mediaId, "11", { ...renewed, verifiedEpisode: true });
    await store.refreshSource(verified, { ...renewed, url: hlsUrl + "?renew=3" });
    expect(store.selectedFor(mediaId, "11")).toEqual(verified);
  });

  it("retires marked Seven Color v1 records while preserving other choices and playback positions", async () => {
    const retired = { providerId: "7sefun", lineKey: "work:42:B" } as const;
    const giri = { providerId: "girigiri", lineKey: "work:33:chs" } as const;
    const signed = directUrl + "?dis_k=example&dis_t=1";
    const oldSigned = { id: "retired-signed", mediaId, episodeId: "11", label: "七色 · B线",
      url: signed, kind: "direct", verifiedEpisode: true, catalogueLine: retired };
    const oldPlain = { ...oldSigned, id: "retired-plain", episodeId: "12", url: directUrl };
    const keptGiri = { ...oldSigned, id: "kept-giri", label: "Giri", url: hlsUrl, kind: "hls", catalogueLine: giri };
    const manual = { ...oldSigned, id: "manual", episodeId: "13", catalogueLine: undefined };
    const alternate = { ...manual, id: "alternate", label: "个人备用", url: directUrl };
    const other = { ...keptGiri, id: "other", mediaId: "bangumi:125" };
    const state = JSON.stringify({
      sources: [oldSigned, keptGiri, oldPlain, alternate, manual, other],
      selected: {
        [JSON.stringify([mediaId, "11"])]: oldSigned.id,
        [JSON.stringify([mediaId, "12"])]: oldPlain.id,
        [JSON.stringify([mediaId, "13"])]: manual.id,
        [JSON.stringify([other.mediaId, "11"])]: other.id,
      },
      preferred: { [mediaId]: retired, [other.mediaId]: giri },
    });
    const positionKey = "acgn-hub.anime-online-position.v1:" + manual.id;
    records.set(animeOnlineStorageKey, state);
    records.set(positionKey, "42.5");
    const store = useAnimeOnlineStore();

    expect(store.readable).toBe(true);
    expect(store.sourcesFor(mediaId, "11").map((source) => source.id)).toEqual([keptGiri.id]);
    expect(store.selectedFor(mediaId, "11")).toMatchObject({ id: keptGiri.id, verifiedEpisode: true, catalogueLine: giri });
    expect(store.sourcesFor(mediaId, "12")).toEqual([]);
    expect(store.selectedFor(mediaId, "12")).toBeUndefined();
    expect(store.selectedFor(mediaId, "13")).toMatchObject({ id: manual.id, label: manual.label, url: signed });
    expect(store.selectedFor(other.mediaId, "11")?.id).toBe(other.id);
    expect(store.preferredLineFor(mediaId)).toBeUndefined();
    expect(store.preferredLineFor(other.mediaId)).toEqual(giri);
    expect(storage.setItem).not.toHaveBeenCalled();
    expect(records.get(animeOnlineStorageKey)).toBe(state);

    await expect(store.saveSource(mediaId, "13", { url: signed, label: manual.label })).resolves.toMatchObject({
      id: manual.id, label: manual.label, url: signed, verifiedEpisode: true,
    });
    const normalized = JSON.parse(records.get(animeOnlineStorageKey)!);
    expect(normalized.sources.map(({ id }: { id: string }) => id)).toEqual([keptGiri.id, alternate.id, manual.id, other.id]);
    expect(normalized.selected).toEqual({
      [JSON.stringify([mediaId, "13"])]: manual.id,
      [JSON.stringify([other.mediaId, "11"])]: other.id,
    });
    expect(normalized.preferred).toEqual({ [other.mediaId]: giri });
    expect(records.get(positionKey)).toBe("42.5");

    const replacement = await store.saveSource(mediaId, "12", { url: hlsUrl, catalogueLine: giri }, { ifEmpty: true });
    expect(replacement.id).not.toBe(oldPlain.id);
    setActivePinia(createPinia());
    const restored = useAnimeOnlineStore();
    expect(restored.selectedFor(mediaId, "11")?.id).toBe(keptGiri.id);
    expect(restored.selectedFor(mediaId, "12")).toEqual(replacement);
    expect(restored.selectedFor(mediaId, "13")?.id).toBe(manual.id);
  });

  it("reports unreadable configuration separately and preserves raw records rather than clearing it", async () => {
    const store = useAnimeOnlineStore();
    await store.saveSource(mediaId, "11", { url: directUrl });
    records.set(animeOnlineStorageKey, "{broken json");
    store.refresh();
    expect(store.readable).toBe(false);
    expect(store.selectedFor(mediaId, "11")?.url).toBe(directUrl);
    await expect(store.saveSource(mediaId, "11", { url: hlsUrl })).rejects.toThrow("无法读取");
    expect(records.get(animeOnlineStorageKey)).toBe("{broken json");
    expect(storage.setItem).toHaveBeenCalledOnce();
  });
});
