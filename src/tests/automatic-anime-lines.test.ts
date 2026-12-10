import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Media } from "@/domain/media";
import {
  listAnimeFlowEpisode, resolveAnimeFlowLink, searchAnimeFlow, type AnimeFlowEpisodeLink,
} from "@/infrastructure/video/animeflow-catalogue";
import {
  automaticAnimeProviderIds, lookupAutomaticAnimeLines, type AutomaticAnimeLine, type AutomaticAnimeVideoLine,
} from "@/infrastructure/video/automatic-anime-lines";

vi.mock(import("@/infrastructure/video/animeflow-catalogue"), async (importOriginal) => ({
  ...await importOriginal(),
  listAnimeFlowEpisode: vi.fn(),
  resolveAnimeFlowLink: vi.fn(),
  searchAnimeFlow: vi.fn(),
}));

const search = vi.mocked(searchAnimeFlow);
const episodes = vi.mocked(listAnimeFlowEpisode);
const resolve = vi.mocked(resolveAnimeFlowLink);
const main: AnimeFlowEpisodeLink = { label: "第2集", line: "简中线路", kind: "video", url: "https://video.example.test/2.m3u8" };
const backup: AnimeFlowEpisodeLink = { label: "第2集", line: "CHT", kind: "video", url: "https://video.example.test/2.mp4" };
const sevenPage: AnimeFlowEpisodeLink = {
  label: "第2集", line: "七色线路 A", kind: "page", needsResolve: true, url: "https://www.7sefun.top/vodplay/42-1-2.html",
};

let nextId = 100;
function media(title: string, other: Partial<Media> = {}): Media {
  return { id: "bangumi:" + nextId++, type: "anime", title, aliases: [], metadata: {}, externalIds: [], ...other };
}

function videoLines(lines: AutomaticAnimeLine[]): AutomaticAnimeVideoLine[] {
  return lines.filter((line) => line.kind !== "page");
}

beforeEach(() => {
  vi.resetAllMocks();
  search.mockResolvedValue([]);
  episodes.mockResolvedValue([main]);
  resolve.mockImplementation(async (_provider, entry) => entry);
});

describe("automatic anime lines", () => {
  it("queries the four supported providers and keeps simplified and traditional labels short", async () => {
    expect(automaticAnimeProviderIds).toEqual(["girigiri", "7sefun", "age", "xfdmnext"]);
    const title = "胆大党 第二季";
    const work = { id: "42", title: "胆 大 党（第２季）！" };
    search.mockResolvedValue([
      { id: "11", title: "胆大党" }, { id: "21", title: "胆大党 第三季" },
      { id: "31", title: "胆大党 第二季 总集篇" }, work, { ...work, title },
    ]);
    episodes.mockResolvedValue([main, backup, { ...backup, line: "备用" }]);
    const signal = new AbortController().signal;
    const lines = await lookupAutomaticAnimeLines("girigiri", media(title), 2, signal);
    expect(lines).toEqual([
      { url: main.url, kind: "hls", providerId: "girigiri", label: "简中", lineKey: expect.any(String) },
      { url: backup.url, kind: "direct", providerId: "girigiri", label: "繁中", lineKey: expect.any(String) },
    ]);
    expect(episodes).toHaveBeenCalledWith("girigiri", expect.objectContaining({ id: "42" }), 2, signal);
    const [first, second] = videoLines(lines);
    expect(first.lineKey).not.toBe(second.lineKey);
  });

  it.each([
    ["Ａｎｉｍｅ 新　番：Season 2？", "Anime新番 第２季…"],
    ["冬 夜のた び　第 二 シ ー ズ ン。", "冬夜のたび第2期"],
    ["별　빛 시 즌 ２！", "별빛시즌2"],
  ])("normalizes full-width characters, CJK spacing and final punctuation in %s", async (title, candidate) => {
    search.mockResolvedValue([{ id: "42", title: candidate }]);
    await expect(lookupAutomaticAnimeLines("girigiri", media(title), 2)).resolves.toHaveLength(1);
  });

  it("accepts a season-qualified alternate language after a search misses the primary title", async () => {
    const target = media("虚构作品 第二季", { originalTitle: "仮の物語 第2期", aliases: ["Fantasy Season 2", "Fantasy"] });
    const match = { id: "42", title: "Fantasy 2nd Season" };
    search.mockImplementation(async (_source, query) => query === "Fantasy Season 2" ? [match] : []);
    await expect(lookupAutomaticAnimeLines("girigiri", target, 2)).resolves.toHaveLength(1);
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
    await expect(lookupAutomaticAnimeLines("girigiri", media(title, { aliases }), 2)).resolves.toEqual([]);
    expect(episodes).not.toHaveBeenCalled();
  });

  it("rejects multiple catalogue identities and conflicting authoritative seasons", async () => {
    search.mockResolvedValue([{ id: "11", title: "测试番" }, { id: "42", title: "测试　番！" }]);
    await expect(lookupAutomaticAnimeLines("girigiri", media("测试番"), 2)).resolves.toEqual([]);
    expect(search).toHaveBeenCalledTimes(1);
    await expect(lookupAutomaticAnimeLines("girigiri", media("测试番 第二季", { originalTitle: "テスト 第3期" }), 2))
      .resolves.toEqual([]);
    expect(search).toHaveBeenCalledTimes(1);
    expect(episodes).not.toHaveBeenCalled();
  });

  it("caches the chosen catalogue per provider and work while fetching and distinguishing each episode", async () => {
    const target = media("测试番");
    search.mockResolvedValue([{ id: "42", title: target.title }]);
    episodes.mockResolvedValueOnce([main]).mockResolvedValueOnce([{ ...main, url: "https://video.example.test/3.m3u8" }]);
    const [first] = videoLines(await lookupAutomaticAnimeLines("girigiri", target, 2));
    const [next] = videoLines(await lookupAutomaticAnimeLines("girigiri", target, 3));
    expect(search).toHaveBeenCalledTimes(1);
    expect(episodes.mock.calls.map(([, , number]) => number)).toEqual([2, 3]);
    expect(next.url).not.toBe(first.url);
    expect(next.lineKey).toBe(first.lineKey);
    await lookupAutomaticAnimeLines("7sefun", target, 2);
    await lookupAutomaticAnimeLines("girigiri", media(target.title), 2);
    expect(search).toHaveBeenCalledTimes(3);
  });

  it("keeps duplicate provider line keys bounded and limited to the current episode", async () => {
    const target = media("线路测试");
    const repeated = '长线路"'.repeat(60);
    search.mockResolvedValue([{ id: "42", title: target.title }]);
    episodes.mockResolvedValue([{ ...main, line: repeated }, { ...backup, line: repeated }]);
    const first = videoLines(await lookupAutomaticAnimeLines("girigiri", target, 2));
    const next = videoLines(await lookupAutomaticAnimeLines("girigiri", target, 3));
    expect(new Set(first.map(({ lineKey }) => lineKey)).size).toBe(2);
    expect(first.every(({ lineKey }) => lineKey.length <= 256)).toBe(true);
    expect(next.every(({ lineKey }) => !first.some((line) => line.lineKey === lineKey))).toBe(true);
  });

  it("keeps the original page as metadata for a resolved video and shows explicit webpage fallbacks separately", async () => {
    const target = media("可播放作品");
    const pageOnly = { ...sevenPage, line: "七色线路 B", needsResolve: undefined, url: "https://www.7sefun.top/vodplay/42-2-2.html" };
    const duplicateVideo = { ...sevenPage, line: "七色线路 C", url: "https://www.7sefun.top/vodplay/42-3-2.html" };
    search.mockResolvedValue([{ id: "42", title: target.title }]);
    episodes.mockResolvedValue([sevenPage, pageOnly, duplicateVideo, { ...pageOnly, line: "duplicate" },
      { ...main, url: "https://www.bilibili.com/video/BV1A11111111/" }]);
    resolve.mockImplementation(async (_provider, entry) => entry === sevenPage || entry === duplicateVideo ? main : entry);
    const external = { url: pageOnly.url, label: "七色线路 B", providerId: "7sefun", kind: "page" };
    await expect(lookupAutomaticAnimeLines("7sefun", target, 2)).resolves.toEqual([
      { url: main.url, label: "七色线路 A", providerId: "7sefun", kind: "hls", pageUrl: sevenPage.url, lineKey: expect.any(String) },
      external,
    ]);
    expect(resolve).not.toHaveBeenCalledWith("7sefun", pageOnly, undefined);
    resolve.mockImplementation(async (_provider, entry) => entry);
    await expect(lookupAutomaticAnimeLines("7sefun", target, 2)).resolves.toEqual([
      { url: sevenPage.url, label: "七色线路 A", providerId: "7sefun", kind: "page" },
      external,
      { url: duplicateVideo.url, label: "七色线路 C", providerId: "7sefun", kind: "page" },
    ]);
  });

  it.each([
    ["age", "https://www.agedm.io/play/42?playid=2_7", "https://www.agedm.io/play/43?playid=2_7"],
    ["xfdmnext", "https://next.xifanacg.com/anime/42/play/210", "https://next.xifanacg.com/anime/43/play/210"],
  ] as const)("returns only the matched episode's own HTTPS watch pages for %s", async (provider, url, otherWork) => {
    const target = media("有官网的作品");
    const entry: AnimeFlowEpisodeLink = { kind: "page", label: "第 2 集", line: "原站播放", url };
    search.mockResolvedValue([{ id: "42", title: target.title }]);
    episodes.mockResolvedValue([entry, { ...entry, line: "同一原站页" }, { ...entry, url: otherWork },
      { ...entry, url: url.replace("https:", "http:") }, { ...entry, url: url.replace("https://", "https://name@") },
      { ...entry, url: new URL(url).origin }, { ...entry, url: url.replace(new URL(url).origin, "https://evil.example.test") }, main]);
    await expect(lookupAutomaticAnimeLines(provider, target, 2)).resolves.toEqual([{ url, label: entry.line, providerId: provider, kind: "page" }]);
    expect(episodes).toHaveBeenCalledWith(provider, { id: "42", title: target.title }, 2, undefined);
    expect(resolve).not.toHaveBeenCalled();
  });

  it("keeps the original seven-color episode page and other lines when one resolver times out", async () => {
    const target = media("七色作品");
    const available = { ...sevenPage, line: "七色线路 B", url: "https://www.7sefun.top/vodplay/42-2-2.html" };
    const external = { ...sevenPage, line: "七色线路 C", url: "https://www.7sefun.top/vodplay/42-3-2.html" };
    search.mockResolvedValue([{ id: "42", title: target.title }]);
    episodes.mockResolvedValue([sevenPage, available, external]);
    resolve.mockImplementation(async (_provider, entry) => {
      if (entry === sevenPage) throw new DOMException("片源超时", "TimeoutError");
      return entry === available ? main : entry;
    });
    await expect(lookupAutomaticAnimeLines("7sefun", target, 2)).resolves.toEqual([
      { url: sevenPage.url, label: sevenPage.line, providerId: "7sefun", kind: "page" },
      { url: main.url, label: available.line, providerId: "7sefun", kind: "hls", pageUrl: available.url, lineKey: expect.any(String) },
      { url: external.url, label: external.line, providerId: "7sefun", kind: "page" },
    ]);
  });

  it.each([
    ["a network error", new TypeError("片源网络错误")],
    ["no resolved link", undefined],
    ["an invalid media address", { ...main, url: "http://video.example.test/2.mp4" }],
    ["an unrelated webpage", { ...sevenPage, url: "https://www.7sefun.top/vodplay/43-1-2.html" }],
  ] as const)("keeps only the validated original seven-color episode page after %s", async (_reason, outcome) => {
    const target = media("七色线路回退");
    const otherWork = { ...sevenPage, url: "https://www.7sefun.top/vodplay/43-1-2.html" };
    const unexpectedQuery = { ...sevenPage, url: sevenPage.url + "?next=unknown" };
    search.mockResolvedValue([{ id: "42", title: target.title }]);
    episodes.mockResolvedValue([sevenPage, otherWork, unexpectedQuery]);
    if (outcome instanceof Error) resolve.mockRejectedValueOnce(outcome);
    else resolve.mockResolvedValueOnce(outcome);

    await expect(lookupAutomaticAnimeLines("7sefun", target, 2)).resolves.toEqual([
      { url: sevenPage.url, label: sevenPage.line, providerId: "7sefun", kind: "page" },
    ]);
    expect(resolve).toHaveBeenCalledTimes(1);
    expect(resolve).toHaveBeenCalledWith("7sefun", sevenPage, undefined);
  });

  it("rejects an episode lookup when the caller aborts a seven-color resolver", async () => {
    const target = media("切集测试");
    const controller = new AbortController();
    let resolverStarted: (() => void) | undefined;
    const started = new Promise<void>((resolve) => { resolverStarted = resolve; });
    search.mockResolvedValue([{ id: "42", title: target.title }]);
    episodes.mockResolvedValue([main, sevenPage]);
    resolve.mockImplementation(async (_provider, entry, signal) => {
      if (entry === main) return entry;
      return new Promise((_, reject) => {
        signal?.addEventListener("abort", () => reject(new Error("响应已取消")), { once: true });
        resolverStarted?.();
      });
    });
    const pending = lookupAutomaticAnimeLines("7sefun", target, 2, controller.signal);
    const cancellation = expect(pending).rejects.toMatchObject({ name: "AbortError" });
    await started;
    controller.abort();
    await cancellation;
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
    await expect(lookupAutomaticAnimeLines("girigiri", target, 2, controller.signal)).rejects.toMatchObject({ name: "AbortError" });
    expect(episodes).not.toHaveBeenCalled();
    await expect(lookupAutomaticAnimeLines("girigiri", target, 2)).rejects.toBe(failure);
    resolve.mockRejectedValueOnce(failure);
    await expect(lookupAutomaticAnimeLines("girigiri", target, 2)).rejects.toBe(failure);
    await expect(lookupAutomaticAnimeLines("girigiri", target, 2)).resolves.toHaveLength(1);
    expect(search).toHaveBeenCalledTimes(3);
  });
});
