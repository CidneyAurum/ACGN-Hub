import { describe, expect, it, vi } from "vitest";
import type { TextFetcher } from "@/application/feed-ports";
import { searchSourceCandidates } from "@/application/resource-discovery";
import { createSourceProvider } from "@/infrastructure/sources/create-source-provider";
import { DEFAULT_RESOURCE_SOURCE_CONFIGS } from "@/infrastructure/sources/default-sources";
import { AuthorNovelSourceProvider, AUTHOR_NOVEL_SOURCE_URL } from "@/infrastructure/sources/author-novel-source-provider";

const RELEASE = "be27e745bf43ba34e18bd1f6fff1b42feaee1c40";
const TITLE = "空間魔導書與少年魔法師";
const AUTHOR = "睡半夜怎麼三更";
const BOOK_URL = `${AUTHOR_NOVEL_SOURCE_URL}/resolve/${RELEASE}/%E5%85%A8%E6%9B%B8.txt`;

describe("author-released novels", () => {
  it("accepts only the licensed release page as a source and the fixed download identity", async () => {
    const source = new AuthorNovelSourceProvider(`${AUTHOR_NOVEL_SOURCE_URL}/`);
    expect(() => new AuthorNovelSourceProvider("https://huggingface.co/datasets/other/novel")).toThrow("已核验");
    expect(() => new AuthorNovelSourceProvider(`${AUTHOR_NOVEL_SOURCE_URL}?sign=untrusted`)).toThrow("已核验");
    expect(await source.listResources("another-work")).toEqual([]);
    await expect(source.resolve("https://huggingface.co/datasets/other/novel/resolve/main/file.txt")).rejects.toThrow("没有此下载项");
  });

  it("matches the exact work or formal author and lists the same credited book without network traffic", async () => {
    const fetcher = vi.fn<TextFetcher>();
    const source = new AuthorNovelSourceProvider(undefined, fetcher);
    for (const keyword of [AUTHOR, TITLE, "空间魔导书与少年魔法师", AUTHOR_NOVEL_SOURCE_URL, BOOK_URL]) {
      const [work] = await source.search({ mediaType: "novel", keyword, aliases: [] });
      expect(work).toMatchObject({ title: TITLE, sourceItemId: "space-grimoire", raw: { authors: [AUTHOR], chapterCount: 283 } });
    }
    for (const keyword of ["魔法師", "三更", `${AUTHOR} 之外`, "https://huggingface.co/datasets/other/novel"]) {
      expect(await source.search({ mediaType: "novel", keyword, aliases: [] })).toEqual([]);
    }
    expect(await source.search({ mediaType: "manga", keyword: TITLE, aliases: [] })).toEqual([]);
    expect(await source.search({ mediaType: "novel", keyword: TITLE, aliases: [], page: 2 })).toEqual([]);
    const [resource] = await source.listResources("space-grimoire");
    expect(resource).toMatchObject({ targetUrl: BOOK_URL, title: `${TITLE} · 全书`, language: "繁体中文", format: "TXT", sizeBytes: 5_253_226,
      metadata: { downloadMode: "direct_file", partCount: 10, chapterCount: 283, authors: [AUTHOR], license: "CC BY 4.0", sourceRevision: RELEASE } });
    expect(resource.metadata.warnings).toContain(`作者：${AUTHOR} · CC BY 4.0`);
    expect(await source.resolve(resource.id)).toEqual({ url: BOOK_URL, protocol: "http", filename: `${TITLE} · 全书.txt` });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("finds the author among actual source candidates using the enabled preset", async () => {
    const preset = DEFAULT_RESOURCE_SOURCE_CONFIGS.find((source) => source.id === "builtin:author-novel")!;
    expect(preset.enabled).toBe(false);
    expect(createSourceProvider(preset)).toBeInstanceOf(AuthorNovelSourceProvider);
    const result = await searchSourceCandidates({ mediaType: "novel", keyword: AUTHOR, sources: [{ ...preset, enabled: true }] });
    expect(result.failures).toEqual([]);
    expect(result.candidates).toHaveLength(1);
    expect(result.candidates[0].candidate.title).toBe(TITLE);
  });

  it("checks the pinned attribution card with an anonymous narrow request, excluding whole-book retrieval", async () => {
    const fetcher = vi.fn<TextFetcher>().mockResolvedValue({ status: 200, text: async () => `---\nlicense: cc-by-4.0\n---\n${TITLE}\n${AUTHOR}` });
    const source = new AuthorNovelSourceProvider(undefined, fetcher);
    expect(await source.healthCheck()).toMatchObject({ ok: true, message: expect.stringContaining("正文请在下载时核验") });
    expect(fetcher).toHaveBeenCalledExactlyOnceWith(`${AUTHOR_NOVEL_SOURCE_URL}/raw/${RELEASE}/README.md`, expect.objectContaining({ method: "GET", credentials: "omit" }));
    fetcher.mockResolvedValueOnce({ status: 200, text: async () => "<html>missing license</html>" });
    expect(await source.healthCheck()).toMatchObject({ ok: false, message: expect.stringContaining("署名和许可") });
    fetcher.mockResolvedValueOnce({ status: 429, text: async () => "throttled" });
    expect(await source.healthCheck()).toMatchObject({ ok: false, message: expect.stringContaining("HTTP 429") });
  });
});
