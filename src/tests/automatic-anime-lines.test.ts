import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Media } from "@/domain/media";
import { GiriKeywordError, listAnimeFlowEpisode, searchAnimeFlow, type AnimeFlowEpisodeLink } from "@/infrastructure/video/animeflow-catalogue";
import { lookupAutomaticAnimeLines } from "@/infrastructure/video/automatic-anime-lines";

vi.mock(import("@/infrastructure/video/animeflow-catalogue"), async (importOriginal) => ({
  ...await importOriginal(),
  listAnimeFlowEpisode: vi.fn(),
  searchAnimeFlow: vi.fn(),
}));

const search = vi.mocked(searchAnimeFlow);
const episodes = vi.mocked(listAnimeFlowEpisode);
const main: AnimeFlowEpisodeLink = { label: "第2集", line: "简中线路", kind: "video", url: "https://video.example.test/2.m3u8" };
const backup: AnimeFlowEpisodeLink = { label: "第2集", line: "CHT", kind: "video", url: "https://video.example.test/2.mp4" };

let nextId = 100;
function media(title: string, other: Partial<Media> = {}): Media {
  return { id: "bangumi:" + nextId++, type: "anime", title, aliases: [], metadata: {}, externalIds: [], ...other };
}

beforeEach(() => {
  vi.resetAllMocks();
  search.mockResolvedValue([]);
  episodes.mockResolvedValue([main]);
});

describe("automatic anime lines", () => {
  it("queries Giri and keeps existing simplified and traditional playback identities", async () => {
    const title = "胆大党 第二季";
    const work = { id: "42", title: "胆 大 党（第２季）！" };
    search.mockResolvedValue([
      { id: "11", title: "胆大党" }, { id: "21", title: "胆大党 第三季" },
      { id: "31", title: "胆大党 第二季 总集篇" }, work, { ...work, title },
    ]);
    episodes.mockResolvedValue([main, backup, { ...backup, line: "备用" }]);
    const signal = new AbortController().signal;
    const lines = await lookupAutomaticAnimeLines(media(title), 2, signal);
    expect(lines).toEqual([
      { url: main.url, kind: "hls", providerId: "girigiri", label: "简中", lineKey: '["girigiri","42","简中线路"]' },
      { url: backup.url, kind: "direct", providerId: "girigiri", label: "繁中", lineKey: '["girigiri","42","cht"]' },
    ]);
    expect(search).toHaveBeenCalledExactlyOnceWith("girigiri", title, signal);
    expect(episodes).toHaveBeenCalledExactlyOnceWith("girigiri", expect.objectContaining({ id: "42" }), 2, signal);
  });

  it.each([
    ["Ａｎｉｍｅ 新　番：Season 2？", "Anime新番 第２季…"],
    ["冬 夜のた び　第 二 シ ー ズ ン。", "冬夜のたび第2期"],
    ["별　빛 시 즌 ２！", "별빛시즌2"],
  ])("normalizes full-width characters, CJK spacing and final punctuation in %s", async (title, candidate) => {
    search.mockResolvedValue([{ id: "42", title: candidate }]);
    await expect(lookupAutomaticAnimeLines(media(title), 2)).resolves.toHaveLength(1);
  });

  it("accepts a season-qualified alternate language after a search misses the primary title", async () => {
    const target = media("虚构作品 第二季", { originalTitle: "仮の物語 第2期", aliases: ["Fantasy Season 2", "Fantasy"] });
    const match = { id: "42", title: "Fantasy 2nd Season" };
    search.mockImplementation(async (_source, query) => query === "Fantasy Season 2" ? [match] : []);
    await expect(lookupAutomaticAnimeLines(target, 2)).resolves.toHaveLength(1);
    expect(episodes).toHaveBeenCalledWith("girigiri", match, 2, undefined);
  });

  it.each([
    ["虚构作品 第二季", ["虚构作品", "虚构作品 第三季"], "虚构作品"],
    ["虚构作品 Ⅱ", ["虚构作品"], "虚构作品"],
    ["鬼灭之刃 柱训练篇", ["Demon Slayer", "鬼灭之刃"], "Demon Slayer"],
    ["虚构作品", ["虚构作品 总集篇"], "虚构作品 总集篇"],
    ["虚构作品 第二季 Part 2", ["虚构作品 第二季 Part 1"], "虚构作品 第二季 Part 1"],
  ])("rejects a different season, named arc or compilation when looking up %s", async (title, aliases, candidate) => {
    search.mockResolvedValue([{ id: "11", title: candidate }]);
    await expect(lookupAutomaticAnimeLines(media(title, { aliases }), 2)).resolves.toEqual([]);
    expect(episodes).not.toHaveBeenCalled();
  });

  it("uses continuous numbers only when a full, unambiguous combined stage title matches", async () => {
    const target = media("飙马野郎 JOJO的奇妙冒险 第二&第三赛段", {
      originalTitle: "スティール・ボール・ラン ジョジョの奇妙な冒険 2nd & 3rd STAGE",
      releaseYear: 2026, aliases: ["SBR", "A long alias ".repeat(6)],
    });
    const work = { id: "42", title: "JOJO的奇妙冒险 飙马野郎", year: 2026 };
    search.mockImplementation(async (_provider, query) => query === "飙马野郎" ? [
      { ...work, id: "13", title: "JOJO的奇妙冒险 飙马野郎 总集篇" }, work,
    ] : []);
    await expect(lookupAutomaticAnimeLines(target, { number: 1, seriesNumber: 2 })).resolves.toHaveLength(1);
    await lookupAutomaticAnimeLines(target, { number: 11, seriesNumber: 12 });
    expect(search.mock.calls.map(([, query]) => query)).toEqual([target.title, "飙马野郎"]);
    expect(episodes.mock.calls.map(([, found, number]) => [found.id, number])).toEqual([["42", 2], ["42", 12]]);
    await expect(lookupAutomaticAnimeLines(target, 1)).resolves.toEqual([]);
    expect(episodes).toHaveBeenCalledTimes(2);
  });

  it("keeps local episode numbers for a separate stage or ordinary season catalogue", async () => {
    for (const title of ["飞翔传说 第2、3阶段", "飞翔传说 第二季"]) {
      const exact = { id: "43", title };
      search.mockResolvedValue([{ id: "42", title: "飞翔传说" }, exact]);
      await lookupAutomaticAnimeLines(media(title), { number: 1, seriesNumber: 13 });
      expect(episodes).toHaveBeenLastCalledWith("girigiri", exact, 1, undefined);
    }
  });

  it("rejects partial titles, acronyms, wrong years and ambiguous matches even with an absolute episode number", async () => {
    const target = media("飞翔传说 星之轨迹 第二赛段", { releaseYear: 2026, aliases: ["星之轨迹", "ABC"] });
    for (const rows of [
      [{ id: "1", title: "星之轨迹" }, { id: "2", title: "ABC" }, { id: "3", title: "飞翔传说 星之轨迹", year: 2002 }],
      [{ id: "1", title: "飞翔传说 星之轨迹" }, { id: "2", title: "星之轨迹 飞翔传说" }],
    ]) {
      search.mockResolvedValue(rows);
      await expect(lookupAutomaticAnimeLines(target, { number: 1, seriesNumber: 13 })).resolves.toEqual([]);
    }
    expect(episodes).not.toHaveBeenCalled();
  });

  it("continues past a rejected keyword and never compares just a truncated search prefix", async () => {
    const title = "很长的作品名称".repeat(10);
    const target = media(title, { originalTitle: "另一种名称" });
    search.mockRejectedValueOnce(new GiriKeywordError()).mockResolvedValueOnce([{ id: "1", title: target.originalTitle! }]);
    await expect(lookupAutomaticAnimeLines(target, 1)).resolves.toHaveLength(1);
    expect(search.mock.calls.map(([, query]) => query)).toEqual([title.slice(0, 50), "另一种名称"]);
    search.mockResolvedValue([{ id: "1", title: title.slice(0, 50) }]);
    await expect(lookupAutomaticAnimeLines(media(title), 1)).resolves.toEqual([]);
  });

  it("rejects multiple catalogue identities and conflicting authoritative seasons", async () => {
    search.mockResolvedValue([{ id: "11", title: "测试番" }, { id: "42", title: "测试　番！" }]);
    await expect(lookupAutomaticAnimeLines(media("测试番"), 2)).resolves.toEqual([]);
    expect(search).toHaveBeenCalledTimes(1);
    await expect(lookupAutomaticAnimeLines(media("测试番 第二季", { originalTitle: "テスト 第3期" }), 2))
      .resolves.toEqual([]);
    expect(search).toHaveBeenCalledTimes(1);
    expect(episodes).not.toHaveBeenCalled();
  });

  it("caches the chosen catalogue per work while fetching and distinguishing each episode", async () => {
    const target = media("测试番");
    search.mockResolvedValue([{ id: "42", title: target.title }]);
    episodes.mockResolvedValueOnce([main]).mockResolvedValueOnce([{ ...main, url: "https://video.example.test/3.m3u8" }]);
    const [first] = await lookupAutomaticAnimeLines(target, 2);
    const [next] = await lookupAutomaticAnimeLines(target, 3);
    expect(search).toHaveBeenCalledTimes(1);
    expect(episodes.mock.calls.map(([, , number]) => number)).toEqual([2, 3]);
    expect(next.url).not.toBe(first.url);
    expect(next.lineKey).toBe(first.lineKey);
    await lookupAutomaticAnimeLines(media(target.title), 2);
    expect(search).toHaveBeenCalledTimes(2);
  });

  it("keeps duplicate provider line keys bounded and limited to the current episode", async () => {
    const target = media("线路测试");
    const repeated = '长线路"'.repeat(60);
    search.mockResolvedValue([{ id: "42", title: target.title }]);
    episodes.mockResolvedValue([{ ...main, line: repeated }, { ...backup, line: repeated }]);
    const first = await lookupAutomaticAnimeLines(target, 2);
    const next = await lookupAutomaticAnimeLines(target, 3);
    expect(new Set(first.map(({ lineKey }) => lineKey)).size).toBe(2);
    expect(first.every(({ lineKey }) => lineKey.length <= 256)).toBe(true);
    expect(next.every(({ lineKey }) => !first.some((line) => line.lineKey === lineKey))).toBe(true);
  });

  it("only offers HTTPS media from the catalogue", async () => {
    const target = media("测试番");
    search.mockResolvedValue([{ id: "42", title: target.title }]);
    episodes.mockResolvedValue([
      main,
      { ...main, kind: "page", url: "https://video.example.test/player.html" },
      { ...main, url: "https://www.bilibili.com/video/BV1UqHi6uEie/" },
      { ...main, url: "http://video.example.test/invalid.m3u8" },
      backup,
    ]);

    const lines = await lookupAutomaticAnimeLines(target, 2);
    expect(lines.map(({ url }) => url)).toEqual([main.url, backup.url]);
  });

  it("discards a catalogue response received after changing episodes", async () => {
    const target = media("切集测试");
    const controller = new AbortController();
    search.mockResolvedValue([{ id: "42", title: target.title }]);
    episodes.mockImplementationOnce(async () => {
      controller.abort();
      return [main];
    });

    await expect(lookupAutomaticAnimeLines(target, 2, controller.signal)).rejects.toMatchObject({ name: "AbortError" });
  });

  it("propagates failures and cancellation instead of caching an empty result", async () => {
    const target = media("测试番");
    const failure = new Error("片源暂时失败");
    const work = { id: "42", title: target.title };
    const controller = new AbortController();
    search.mockImplementationOnce(async () => {
      controller.abort();
      return [work];
    }).mockRejectedValueOnce(failure).mockResolvedValueOnce([work]);
    await expect(lookupAutomaticAnimeLines(target, 2, controller.signal)).rejects.toMatchObject({ name: "AbortError" });
    expect(episodes).not.toHaveBeenCalled();
    await expect(lookupAutomaticAnimeLines(target, 2)).rejects.toBe(failure);
    episodes.mockRejectedValueOnce(failure);
    await expect(lookupAutomaticAnimeLines(target, 2)).rejects.toBe(failure);
    await expect(lookupAutomaticAnimeLines(target, 2)).resolves.toHaveLength(1);
    expect(search).toHaveBeenCalledTimes(3);
  });
});
