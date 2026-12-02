import { describe, expect, it } from "vitest";
import { MangaDexSourceProvider } from "@/infrastructure/sources/mangadex-source-provider";
import type { JsonFetcher } from "@/infrastructure/metadata/json-transport";

function response(body: unknown): { status: number; json: () => Promise<unknown> } {
  return { status: 200, json: async () => body };
}

const directMangaId = "a1c7c817-4e59-43b7-9365-09675a149a6f";

function expectDirectMangaRequest(requests: string[]): void {
  expect(requests).toHaveLength(1);
  const request = new URL(requests[0]);
  expect(request.origin).toBe("https://api.example");
  expect(request.pathname).toBe(`/manga/${directMangaId}`);
  expect([...request.searchParams]).toEqual([["includes[]", "cover_art"]]);
}

describe("MangaDexSourceProvider", () => {
  it.each([
    directMangaId,
    directMangaId.toUpperCase(),
    `https://mangadex.org/title/${directMangaId}`,
    `https://mangadex.org/title/${directMangaId}/site-slug?tab=chapters#reader`,
    `https://api.mangadex.org/manga/${directMangaId}?includes[]=author`,
  ])("looks up %s through the configured API without searching titles or chapters", async (keyword) => {
    const requests: string[] = [];
    const provider = new MangaDexSourceProvider("https://api.example", { fetcher: async (url) => {
      requests.push(url);
      return response({
        result: "ok",
        data: { id: directMangaId, attributes: { title: { en: "Unrelated display title" }, year: 2024 } },
      });
    } });

    await expect(provider.search({ keyword, aliases: ["Do not search this title"], mediaType: "manga" }))
      .resolves.toMatchObject([{ sourceId: provider.id, sourceItemId: directMangaId, title: "Unrelated display title", releaseYear: 2024 }]);
    expectDirectMangaRequest(requests);
  });

  it.each([
    `https://mangadex.org/chapter/${directMangaId}`,
    `https://mangadex.org.example/title/${directMangaId}`,
    `https://mangadex.org@elsewhere.example/title/${directMangaId}`,
    `https://user@api.mangadex.org/manga/${directMangaId}`,
    `https://elsewhere.example/?title=${directMangaId}`,
    "https://mangadex.org/title/not-a-manga-id",
  ])("ignores unsupported links without sending them to the title endpoint: %s", async (keyword) => {
    const requests: string[] = [];
    const provider = new MangaDexSourceProvider("https://api.example", { fetcher: async (url) => {
      requests.push(url);
      return response({ result: "ok", data: [] });
    } });

    await expect(provider.search({ keyword, aliases: [], mediaType: "manga" })).resolves.toEqual([]);
    expect(requests).toEqual([]);
  });

  it("rejects a different manga ID instead of searching titles or reading its chapters", async () => {
    const requests: string[] = [];
    const provider = new MangaDexSourceProvider("https://api.example", { fetcher: async (url) => {
      requests.push(url);
      return response({
        result: "ok",
        data: { id: "b0b721ff-c388-4486-aa0f-c2b0bb321512", attributes: { title: { en: "Different manga" } } },
      });
    } });

    await expect(provider.search({ keyword: directMangaId, aliases: ["Do not fall back"], mediaType: "manga" }))
      .rejects.toThrow(/不匹配|不一致/);
    expectDirectMangaRequest(requests);
  });

  it("rejects a non-manga entity even when its UUID matches the direct lookup", async () => {
    const requests: string[] = [];
    const provider = new MangaDexSourceProvider("https://api.example", { fetcher: async (url) => {
      requests.push(url);
      return response({
        result: "ok",
        data: { id: directMangaId, type: "author", attributes: { title: { en: "Not a work" } } },
      });
    } });

    await expect(provider.search({ keyword: directMangaId, aliases: [], mediaType: "manga" })).rejects.toThrow();
    expectDirectMangaRequest(requests);
  });

  it("propagates a failed direct lookup without retrying as a title search", async () => {
    const requests: string[] = [];
    const provider = new MangaDexSourceProvider("https://api.example", { fetcher: async (url) => {
      requests.push(url);
      return { ...response({ result: "error" }), status: 404 };
    } });

    await expect(provider.search({ keyword: directMangaId, aliases: ["Do not fall back"], mediaType: "manga" }))
      .rejects.toThrow("404");
    expectDirectMangaRequest(requests);
  });

  it("cancels an in-flight direct lookup without retrying it", async () => {
    const requests: string[] = [];
    const controller = new AbortController();
    let startRequest!: () => void;
    const started = new Promise<void>((resolve) => { startRequest = resolve; });
    const fetcher: JsonFetcher = (url) => {
      requests.push(url);
      startRequest();
      return new Promise(() => {});
    };
    const provider = new MangaDexSourceProvider("https://api.example", { fetcher });
    const lookup = provider.search({ keyword: directMangaId, aliases: [], mediaType: "manga", signal: controller.signal });
    const rejected = expect(lookup).rejects.toMatchObject({ name: "AbortError" });
    await started;
    controller.abort();
    await rejected;
    expectDirectMangaRequest(requests);
  });

  it("tries the original title and its known alias before a one-to-one script variant", async () => {
    const requested: string[] = [];
    const fetcher: JsonFetcher = async (url) => {
      const title = new URL(url).searchParams.get("title") ?? "";
      requested.push(title);
      return response({ result: "ok", data: title === "蒼穹來客" ? [
        { id: "right", attributes: { title: { "zh-tw": "蒼穹來客" } } },
        { id: "unrelated", attributes: { title: { "zh-tw": "雨聲手記" } } },
      ] : [] });
    };
    const provider = new MangaDexSourceProvider("https://api.example", { fetcher });

    const matches = await provider.search({ keyword: "苍穹来客", aliases: ["Skybound Visitors"], mediaType: "manga" });

    expect(requested).toEqual(["苍穹来客", "Skybound Visitors", "蒼穹來客"]);
    expect(matches.map(({ sourceItemId, title }) => [sourceItemId, title])).toEqual([["right", "蒼穹來客"]]);
  });

  it("reports a real-world empty chapter feed instead of implying the title is downloadable", async () => {
    const provider = new MangaDexSourceProvider("https://api.example", { fetcher: async (url) => url.includes("/feed?")
      ? response({ result: "ok", total: 0, data: [] })
      : response({ result: "ok", data: { id: "b0b721ff-c388-4486-aa0f-c2b0bb321512", attributes: { title: { en: "Sousou no Frieren" } } } }) });
    await expect(provider.listResources("b0b721ff-c388-4486-aa0f-c2b0bb321512")).rejects.toThrow("没有可下载图片章节");
  });

  it("uses the feed's canonical translator IDs without making additional requests", async () => {
    const first = "8469dc76-f690-483b-a59f-8e8792dde926";
    const second = "fe7f7131-be5e-4d74-bf57-32224abce4a6";
    const paths: string[] = [];
    const chapters = [
      [{ type: "scanlation_group", id: second }, { type: "user", id: directMangaId },
        { type: "scanlation_group", id: first.toUpperCase() }, { type: "scanlation_group", id: first }],
      [{ type: "scanlation_group", id: first }, { type: "scanlation_group", id: "invalid" }],
      undefined,
    ];
    const provider = new MangaDexSourceProvider("https://api.example", { fetcher: async (url) => {
      const path = new URL(url).pathname;
      paths.push(path);
      return path.endsWith("/feed") ? response({ result: "ok", total: 3, data: chapters.map((relationships, i) => ({
        id: `chapter-${i}`, attributes: { chapter: String(i + 1), translatedLanguage: "zh-tw", pages: 1 }, relationships,
      })) }) : response({ result: "ok", data: { id: directMangaId, attributes: { title: { en: "Example" } } } });
    } });
    const resources = await provider.listResources(directMangaId);
    expect(resources.map(({ metadata }) => metadata.scanlationGroupIds)).toEqual([[first, second], undefined, undefined]);
    expect(resources.every(({ metadata }) => metadata.translatedLanguage === "zh-tw")).toBe(true);
    expect(paths).toEqual([`/manga/${directMangaId}`, `/manga/${directMangaId}/feed`]);
  });

  it("restores a saved chapter without requiring another title search", async () => {
    const provider = new MangaDexSourceProvider("https://api.example", { fetcher: async () => response({ result: "ok", baseUrl: "https://images.example", chapter: { hash: "saved", data: ["one.jpg"] } }) });
    provider.restoreResource({
      id: "saved-chapter", sourceId: provider.id, sourceItemId: "manga-1", title: "测试漫画 · 第1话", protocol: "http", targetUrl: "https://mangadex.org/chapter/chapter-1", createdAt: "2026-01-01",
      metadata: { provider: "MangaDex", chapterId: "chapter-1", seriesTitle: "测试漫画", chapterName: "第1话", downloadMode: "manga_cbz" },
    });
    await expect(provider.prepareMangaDownload("saved-chapter")).resolves.toMatchObject({ title: "测试漫画", chapter: "第1话", imageUrls: ["https://images.example/data/saved/one.jpg"] });
  });

  it("lists later chapter pages without probing or silently limiting the list to 30", async () => {
    const requested: string[] = [];
    const fetcher: JsonFetcher = async (url) => {
      requested.push(url);
      if (url.includes("/manga?")) return response({ result: "ok", data: [{ id: "manga-1", attributes: { title: { zh: "测试漫画" } } }] });
      if (!url.includes("/feed?")) throw new Error("Chapter images must not be probed during listing");
      const offset = Number(new URL(url).searchParams.get("offset"));
      return response({ result: "ok", total: 101, data: Array.from({ length: offset ? 1 : 100 }, (_, index) => ({ id: `chapter-${offset + index}`, attributes: { chapter: String(offset + index), translatedLanguage: "zh", pages: 1 } })) });
    };
    const provider = new MangaDexSourceProvider("https://api.example", { fetcher });
    await provider.search({ keyword: "测试漫画", aliases: [], mediaType: "manga" });
    const resources = await provider.listResources("manga-1");
    expect(resources).toHaveLength(101);
    expect(requested).toHaveLength(3);
  });

  it("searches titles, lists chapters and resolves @Home images", async () => {
    const fetcher: JsonFetcher = async (url) => {
      if (url.includes("/manga?")) {
        return response({
          result: "ok",
          data: [{
            id: "manga-1",
            attributes: { title: { en: "Test Manga" }, altTitles: [{ zh: "测试漫画" }], year: 2024 },
            relationships: [{ type: "cover_art", attributes: { fileName: "cover.png" } }],
          }],
        });
      }
      if (url.includes("/feed?")) {
        return response({
          result: "ok",
          data: [{ id: "chapter-1", attributes: { chapter: "1", title: "开始", translatedLanguage: "zh", pages: 2 } }],
        });
      }
      return response({
        result: "ok",
        baseUrl: "https://uploads.example",
        chapter: { hash: "hash-1", data: ["page 1.jpg", "page 2.jpg"] },
      });
    };
    const provider = new MangaDexSourceProvider("https://api.example", { fetcher });
    const matches = await provider.search({ keyword: "测试漫画", aliases: [], mediaType: "manga" });
    const resources = await provider.listResources(matches[0].sourceItemId);
    const descriptor = await provider.prepareMangaDownload(resources[0].id);

    expect(matches[0].title).toBe("Test Manga");
    expect(matches[0].coverUrl).toContain("cover.png");
    expect(resources[0].metadata.downloadMode).toBe("manga_cbz");
    expect(descriptor.imageUrls).toEqual([
      "https://uploads.example/data/hash-1/page%201.jpg",
      "https://uploads.example/data/hash-1/page%202.jpg",
    ]);
  });
});
