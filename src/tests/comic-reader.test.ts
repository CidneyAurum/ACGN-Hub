import { describe, expect, it, vi, afterEach } from "vitest";
import lz from "lz-string";
import { chapterKey, comicKey, comicSequence, recommend, uniqueChapter } from "@/domain/comic-reader";
import { mergeComicData, noteAt, noteKey, noteMarkdown } from "@/stores/comic-reader";
import { PublicComicSource, cabinetPages } from "@/infrastructure/sources/public-comic-source";
import type { ResourceItem } from "@/domain/resource";
import { singleMatch } from "@/infrastructure/manga/comic-catalogue";
import { bookContentKey } from "@/domain/local-book-library";

const work = { configId: "comic", itemId: "23", revision: "v1", title: "同学", source: "来源" };
const location = { edition: comicKey(work), title: work.title, chapterId: "c1", chapter: "第一章", page: 2 };
const item = (label: string, id: string, series = "a"): ResourceItem => ({
  id, sourceId: "test", sourceItemId: series, title: label, metadata: { chapterName: label },
  targetUrl: "https://example.org/" + id, protocol: "http", createdAt: "2026-01-01",
});

describe("漫画跨源与私人记录", () => {
  it("matches a single numbered chapter and distinguishes decimals and volumes", () => {
    expect(chapterKey("第 ０１ 話")).toBe(chapterKey("Vol.2 Ch.1 · subtitle [zh]"));
    expect(chapterKey("卷1")).not.toBe(chapterKey("1"));
    expect(chapterKey("第1.50话")).toBe("chapter:1.5");
    const chapter = item("第01话", "first");
    expect(uniqueChapter("1", [item("第1卷", "vol"), chapter])).toBe(chapter);
    expect(uniqueChapter("1", [chapter, item("第1話", "second")])).toBeUndefined();
    expect(uniqueChapter("第1话", [item("第1话 番外", "side")])).toBeUndefined();
    expect(uniqueChapter("第1话", [item("第1话（上）", "part")])).toBeUndefined();
  });
  it("does not silently change edition, work or unit when advancing", () => {
    const a = item("第1话", "c1"), b = item("第2话", "c2");
    expect(comicSequence([a, item("第1卷", "vol"), item("第2话", "x", "b"), b], a)).toEqual([a, b]);
    expect(singleMatch([work, { ...work, itemId: "another" }], "同學")).toBeUndefined();
    expect(comicKey({ ...work, revision: "v2" })).not.toBe(comicKey(work));
  });
  it("ranks by normalized pixels and measured rate, or just pixels offline", () => {
    const a = { width: 1000, height: 2000, speed: 10 };
    const b = { width: 900, height: 1800, speed: 100 };
    expect(recommend([a, b], "balanced")).toBe(b);
    expect(recommend([a, b], "quality")).toBe(a);
    expect(recommend([a, b], "speed")).toBe(b);
    expect(recommend([{ width: 20, height: 10 }, { width: 20, height: 20 }], "speed")?.height).toBe(20);
    expect(recommend([], "balanced")).toBeUndefined();
  });
  it("never overwrites an existing note or merges distinct pages and editions", () => {
    const first = { ...noteAt(location, "当前页"), body: "原感想" };
    const other = noteAt({ ...location, edition: "another" }, "当前页");
    const chapter = noteAt(location, "章节"), series = noteAt(location, "作品");
    expect(new Set([first, chapter, series, other].map(noteKey)).size).toBe(4);
    const current = { version: 1 as const, notes: [first], history: [], favorites: [work], filter: "原图" as const, mode: "quality" as const, includeDex: false };
    const merged = mergeComicData(current, JSON.stringify({ ...current, notes: [{ ...first, body: "覆盖" }, other, other] }));
    expect(merged.notes).toEqual([first, other]);
    expect(merged.favorites).toHaveLength(1);
    expect(noteMarkdown(merged.notes)).toContain("第 2 页");
    expect(() => mergeComicData(current, "{}")).toThrow();
  });
  it("deduplicates a renamed CBZ/ZIP by size and SHA-256", () => {
    const fingerprint = { sizeBytes: 90, modifiedAt: "2026", contentSha256: "a".repeat(64) };
    expect(bookContentKey("a.cbz", fingerprint)).toBe(bookContentKey("b.ZIP", fingerprint));
    expect(bookContentKey("a.cbz", fingerprint)).not.toBe(bookContentKey("a.cbz", { ...fingerprint, sizeBytes: 91 }));
  });
});

describe("public comic adapters", () => {
  afterEach(() => vi.unstubAllGlobals());
  it("reads a compressed table without executing remote scripts", async () => {
    const dict = lz.compressToBase64("SMH|imgData|path|files|sl");
    const data = '{"2":"/folder/","3":["a.jpg","b.png"],"4":{"e":9999,"m":"test"}}';
    const pages = await cabinetPages("<script>dangerous();}('0.1(" + data + ")',5,5,'" + dict + "'.split('|'),0,{}))</script>");
    expect(pages).toEqual(["https://us.hamreus.com/folder/a.jpg?e=9999&m=test","https://us.hamreus.com/folder/b.png?e=9999&m=test"]);
    await expect(cabinetPages("window.location='invalid'")).rejects.toThrow();
    await expect(cabinetPages('SMH.imgData({"path":"//other/","files":["1.png"],"sl":{"e":1,"m":"x"}})')).rejects.toThrow();
  });
  it("scopes MangaGui links to the chosen work and restores only the corresponding chapter", async () => {
    const get = vi.fn(async (url: string) => new Response(url.includes("/s/") ? '<a href="/comic/22/" title="同学"></a>'
      : url.endsWith(".html") ? '<script>SMH.imgData({"path":"/p/","files":["01.jpg"],"sl":{"e":999,"m":"ok"}})</script>'
      : '<h1>同学</h1><div class="chapter-list"><a href="/comic/23/99.html">第2话</a><a href="/comic/22/33.html" title="第1话">1</a></div>'));
    vi.stubGlobal("fetch", get);
    const config = { type: "manhuagui" as const, url: "https://www.manhuagui.com" };
    const source = new PublicComicSource(config);
    expect(await source.search({ keyword: "同学", aliases: [], mediaType: "manga" })).toHaveLength(1);
    const items = await source.listResources("22");
    expect(items).toHaveLength(1);
    const restored = new PublicComicSource(config);
    restored.restoreResource({ ...items[0], sourceItemId: "44" });
    await expect(restored.prepareMangaDownload(items[0].id)).rejects.toThrow();
    restored.restoreResource(items[0]);
    expect((await restored.prepareMangaDownload(items[0].id)).imageUrls[0]).toContain("/p/01.jpg");
    expect(() => new PublicComicSource({ ...config, url: "https://other.example" })).toThrow();
  });
});
