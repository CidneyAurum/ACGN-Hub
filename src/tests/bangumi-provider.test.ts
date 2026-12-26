import { describe, expect, it, vi, type MockedFunction } from "vitest";
import { BangumiProvider, BangumiProviderError } from "@/infrastructure/metadata/bangumi-provider";
import { MemoryCache } from "@/infrastructure/metadata/memory-cache";
import {
  bangumiCharactersFixture,
  bangumiDetailFixture,
  bangumiDetailsFixture,
  bangumiPersonsFixture,
  bangumiSearchFixture,
} from "@/tests/fixtures/bangumi";
import type { JsonFetcher } from "@/infrastructure/metadata/json-transport";

function response(status: number, body: unknown) {
  return { status, json: async () => body };
}

function fetcher(...responses: Array<ReturnType<typeof response>>): MockedFunction<JsonFetcher> {
  const mock = vi.fn() as MockedFunction<JsonFetcher>;
  for (const item of responses) mock.mockResolvedValueOnce(item);
  return mock;
}

describe("BangumiProvider", () => {
  it("searches anime and maps Bangumi subjects to Media", async () => {
    const request = fetcher(response(200, bangumiSearchFixture));
    const provider = new BangumiProvider({ fetcher: request, minIntervalMs: 0, sleep: async () => {} });

    const result = await provider.search({ keyword: "芙莉莲", type: "anime" });

    expect(result[0]).toMatchObject({
      id: "bangumi:12345",
      type: "anime",
      title: "葬送的芙莉莲",
      originalTitle: "葬送のフリーレン",
      releaseYear: 2023,
      coverUrl: "https://lain.bgm.tv/pic/cover/l/aa/bb/12345_abc.jpg",
    });
    expect(request).toHaveBeenCalledWith(
      "https://api.bgm.tv/v0/search/subjects?limit=20&offset=0",
      expect.objectContaining({ method: "POST" }),
    );
    const init = request.mock.calls[0][1];
    expect(JSON.parse(String(init.body))).toMatchObject({ keyword: "芙莉莲", filter: { type: [2], nsfw: false } });
  });

  it("caches detail requests", async () => {
    const request = fetcher(response(200, bangumiDetailFixture));
    const provider = new BangumiProvider({ fetcher: request, cache: new MemoryCache(), minIntervalMs: 0 });

    await provider.getById("bangumi:12345");
    await provider.getById("12345");

    expect(request).toHaveBeenCalledTimes(1);
  });

  it("paginates and caches regular episodes by their subject-local number", async () => {
    const regular = { subject_id: 12345, type: 0, name: "Original title" };
    const request = fetcher(
      response(200, { total: 5, offset: 0, data: [
        { ...regular, id: 502, ep: 2, sort: 14, name_cn: "新的一天", airdate: "2026-02-14" },
        { ...regular, id: 503, type: 1, sort: 1, name: "Special" },
      ] }),
      response(200, { total: 5, offset: 2, data: [
        { ...regular, id: 501, ep: 1, sort: 13 },
        { ...regular, id: 504, ep: null, sort: 3 },
        { ...regular, id: 505, ep: 3.5, sort: 4 },
      ] }),
    );
    const provider = new BangumiProvider({ fetcher: request, minIntervalMs: 0 });
    const expected = [
      { id: "501", number: 1, seriesNumber: 13, title: "Original title" },
      { id: "502", number: 2, seriesNumber: 14, title: "新的一天", airDate: "2026-02-14" },
      { id: "504", number: 3, title: "Original title" },
    ];
    await expect(provider.getAnimeEpisodes("bangumi:12345")).resolves.toEqual(expected);
    await expect(provider.getAnimeEpisodes("12345")).resolves.toEqual(expected);
    expect(request.mock.calls.map(([url]) => url)).toEqual([
      "https://api.bgm.tv/v0/episodes?subject_id=12345&type=0&limit=100&offset=0",
      "https://api.bgm.tv/v0/episodes?subject_id=12345&type=0&limit=100&offset=2",
    ]);
  });

  it("rejects another subject's episodes and leaves conflicting numbers out of the catalogue", async () => {
    const regular = { type: 0, ep: 1, sort: 1 };
    const request = fetcher(
      response(200, { total: 1, data: [{ ...regular, id: 501, subject_id: 12346 }] }),
      response(200, { total: 2, data: [
        { ...regular, id: 501, subject_id: 12345 },
        { ...regular, id: 502, subject_id: 12345 },
      ] }),
    );
    const provider = new BangumiProvider({ fetcher: request, minIntervalMs: 0 });
    await expect(provider.getAnimeEpisodes("12345")).rejects.toMatchObject({ code: "invalid_response" });
    await expect(provider.getAnimeEpisodes("12345")).resolves.toEqual([]);
  });

  it.each(["getById", "getDetails"] as const)("rejects the wrong subject ID in %s before caching or supplementary requests", async (method) => {
    const request = fetcher(
      response(200, { ...bangumiDetailsFixture, id: 54321 }),
      response(200, bangumiDetailsFixture),
      response(200, bangumiCharactersFixture),
      response(200, bangumiPersonsFixture),
    );
    const provider = new BangumiProvider({ fetcher: request, minIntervalMs: 0 });

    await expect(provider[method]("bangumi:12345")).rejects.toMatchObject({ code: "invalid_response" });
    expect(request.mock.calls.map(([url]) => url)).toEqual(["https://api.bgm.tv/v0/subjects/12345"]);

    const expected = method === "getById" ? { id: "bangumi:12345" } : { externalId: "12345" };
    await expect(provider[method]("12345")).resolves.toMatchObject(expected);
    await expect(provider[method]("bangumi:12345")).resolves.toMatchObject(expected);
    expect(request).toHaveBeenCalledTimes(method === "getById" ? 2 : 4);
  });

  it("retries a rate-limited request", async () => {
    const request = fetcher(response(429, {}), response(200, bangumiSearchFixture));
    const provider = new BangumiProvider({ fetcher: request, minIntervalMs: 0, maxRetries: 1, sleep: async () => {} });

    await expect(provider.search({ keyword: "芙莉莲" })).resolves.toHaveLength(1);
    expect(request).toHaveBeenCalledTimes(2);
  });

  it("rejects malformed responses", async () => {
    const provider = new BangumiProvider({ fetcher: fetcher(response(200, { data: [{}] })), minIntervalMs: 0 });

    await expect(provider.search({ keyword: "bad fixture" })).rejects.toMatchObject({
      code: "invalid_response",
    });
  });

  it("keeps Bangumi books isolated between manga and novels", async () => {
    const books = {
      total: 2,
      limit: 20,
      offset: 0,
      data: [
        { id: 1, type: 1, name: "Manga", name_cn: "漫画作品", platform: "漫画", tags: [] },
        { id: 2, type: 1, name: "Novel", name_cn: "小说作品", platform: "小说", tags: [] },
      ],
    };
    const request = fetcher(response(200, books), response(200, books));
    const provider = new BangumiProvider({ fetcher: request, minIntervalMs: 0, sleep: async () => {} });

    await expect(provider.search({ keyword: "作品", type: "manga" })).resolves.toMatchObject([{ id: "bangumi:1", type: "manga" }]);
    await expect(provider.search({ keyword: "作品", type: "novel" })).resolves.toMatchObject([{ id: "bangumi:2", type: "novel" }]);
  });

  it("keeps infobox aliases for source matching", async () => {
    const request = fetcher(response(200, {
      id: 55770,
      type: 2,
      name: "進撃の巨人",
      name_cn: "进击的巨人",
      infobox: [{ key: "别名", value: [{ v: "Attack on Titan" }, { v: "Shingeki no Kyojin" }] }],
    }));
    const provider = new BangumiProvider({ fetcher: request, minIntervalMs: 0 });

    await expect(provider.getById("55770")).resolves.toMatchObject({
      aliases: ["進撃の巨人", "进击的巨人", "Attack on Titan", "Shingeki no Kyojin"],
    });
  });

  it("keeps the reviewed series name and aliases through search and detail while leaving individual volumes alone", async () => {
    const series = { id: 573423, type: 1, name: "あそびのかんけい", name_cn: "玩玩的恋爱关系", platform: "小说",
      infobox: [{ key: "别名", value: [{ v: "玩乐关系" }, { v: "桌游咖" }] }] };
    const volume = { ...series, id: 661517, name: "あそびのかんけい (4)", name_cn: "玩玩的恋爱关系 (4)" };
    const request = fetcher(response(200, { data: [volume] }), response(200, series), response(200, { data: [series] }));
    const provider = new BangumiProvider({ fetcher: request, minIntervalMs: 0 });
    const entries = await provider.search({ keyword: "玩乐关系", type: "novel" });
    expect(entries).toMatchObject([
      { id: "bangumi:573423", title: "玩乐关系", originalTitle: series.name, aliases: expect.arrayContaining([series.name_cn, "玩樂關係", "桌游咖"]) },
      { id: "bangumi:661517", title: volume.name_cn },
    ]);
    expect(JSON.parse(String(request.mock.calls[0][1].body)).keyword).toBe("玩乐关系");
    expect(request.mock.calls[1][0]).toBe("https://api.bgm.tv/v0/subjects/573423");
    await expect(provider.search({ keyword: "玩玩的恋爱关系", type: "novel" })).resolves.toEqual([entries[0]]);
    await expect(provider.getById("573423")).resolves.toEqual(entries[0]);
    expect(request).toHaveBeenCalledTimes(3);
  });

  it("can open a reviewed title by its stable ID when the metadata search endpoint is unavailable", async () => {
    const subject = { id: 573423, type: 1, name: "あそびのかんけい", name_cn: "玩玩的恋爱关系", platform: "小说" };
    const request = fetcher(response(503, {}), response(200, subject));
    const provider = new BangumiProvider({ fetcher: request, minIntervalMs: 0, maxRetries: 0 });
    await expect(provider.search({ keyword: "玩樂關係", type: "novel" })).resolves.toMatchObject([{ id: "bangumi:573423", title: "玩乐关系" }]);
    expect(request.mock.calls.map(([url]) => url)).toEqual([
      "https://api.bgm.tv/v0/search/subjects?limit=20&offset=0", "https://api.bgm.tv/v0/subjects/573423",
    ]);
  });

  it("keeps an authoritative novel platform despite manga adaptation tags in search and detail", async () => {
    const novel = { id: 613150, type: 1, name: "Novel with a manga adaptation", platform: "小说", tags: [{ name: "漫画", count: 4 }, { name: "轻小说", count: 50 }], rating: { score: 8.2, total: 120 } };
    const manga = { id: 100, type: 1, name: "Manga adapted from prose", platform: "漫画", tags: [{ name: "小说", count: 100 }] };
    const mixed = { id: 200, type: 1, name: "Unknown book", tags: [{ name: "漫画" }, { name: "小说" }] };
    const artbook = { id: 300, type: 1, name: "Illustrations", platform: "画集", tags: [{ name: "漫画" }] };
    const page = { data: [novel, manga, mixed, artbook] };
    const request = fetcher(response(200, page), response(200, page), response(200, novel));
    const provider = new BangumiProvider({ fetcher: request, minIntervalMs: 0 });
    await expect(provider.search({ keyword: "adaptation", type: "novel" })).resolves.toMatchObject([{ id: "bangumi:613150", type: "novel" }]);
    await expect(provider.search({ keyword: "adaptation", type: "manga" })).resolves.toMatchObject([{ id: "bangumi:100", type: "manga" }]);
    await expect(provider.getById("bangumi:613150")).resolves.toMatchObject({ type: "novel", metadata: { rating: 8.2, ratingCount: 120 } });
  });

  it("builds structured details from subject, characters and persons", async () => {
    const request = fetcher(
      response(200, bangumiDetailsFixture),
      response(200, bangumiCharactersFixture),
      response(200, bangumiPersonsFixture),
    );
    const provider = new BangumiProvider({ fetcher: request, minIntervalMs: 0 });

    const details = await provider.getDetails!("bangumi:12345");

    expect(details).toMatchObject({
      providerId: "bangumi",
      externalId: "12345",
      summary: "魔法使芙莉莲的旅途。",
      episodes: 28,
      airDate: "2023-09-29",
      studios: ["MADHOUSE"],
      rating: { score: 8.8, count: 4200 },
    });
    // Tags sorted by count descending.
    expect(details.tags.slice(0, 2)).toEqual(["奇幻", "冒险"]);
    expect(details.characters).toMatchObject([
      { name: "芙莉莲", role: "主角", actors: [{ name: "种崎敦美" }] },
      { name: "菲伦", role: "配角", actors: [{ name: "市之濑加那" }] },
    ]);
    expect(details.staff).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: "斋藤圭一郎", role: "导演" }),
    ]));
  });

  it("degrades to subject-only details when character or person endpoints fail", async () => {
    const request = fetcher(
      response(200, bangumiDetailsFixture),
      response(500, {}),
      response(404, {}),
    );
    const provider = new BangumiProvider({ fetcher: request, minIntervalMs: 0, maxRetries: 0 });

    const details = await provider.getDetails!("12345");

    expect(details.characters).toEqual([]);
    expect(details.staff).toEqual([]);
    expect(details.tags.length).toBeGreaterThan(0);
  });
});
