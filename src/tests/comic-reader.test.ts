import { describe, expect, it, vi, afterEach } from "vitest";
import { createPinia } from "pinia";
import lz from "lz-string";
import { chapterKey, comicKey, comicSequence, matchesComicChapter, recommend, uniqueChapter } from "@/domain/comic-reader";
import { mergeComicData, noteAt, noteKey, noteMarkdown, useComicReader } from "@/stores/comic-reader";
import { PublicComicSource, cabinetPages } from "@/infrastructure/sources/public-comic-source";
import type { ResourceItem } from "@/domain/resource";
import { onlineImage } from "@/infrastructure/manga/comic-pages";
import { comicError, comicTitleIncludes, singleMatch } from "@/infrastructure/manga/comic-catalogue";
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
  it("matches one Chinese spelling across sources without choosing between duplicate editions", () => {
    const zh = { ...work, title: "孤獨搖滾" };
    expect(singleMatch([zh], "孤独摇滚！")).toBe(zh);
    expect(comicTitleIncludes(zh.title + " · 第01话", "孤独摇滚")).toBe(true);
    expect(singleMatch([zh, { ...work, title: "孤独摇滚！" }], "孤独摇滚")).toBeUndefined();
    expect(singleMatch([{ ...work, title: "孤獨搖滾 外傳" }], "孤独摇滚！")).toBeUndefined();
  });
  it("describes a WebView timeout in the reader's language", () => {
    expect(comicError(new DOMException("signal timed out", "TimeoutError"))).toMatch(/超时.*重试/);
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

describe("漫画筛选和连续阅读", () => {
  it.each([
    ["第01话", "第1話", true], ["第12话", "1", false], ["第101話", "01", false],
    ["第01卷", "1话", false], ["第01卷", "1", true], ["第1.5话", "1", false],
    ["Vol.1 Ch.13.5 · Extra [en]", "5", false], ["Vol.4 Ch.50.5 · Special [en]", "0", false],
    ["Vol.5 Ch.57.9 · Extra [en]", "5", false], ["Vol.1 Ch.13.5 · Extra [en]", "13.5", true],
    ["第005話 番外", "第5话", true], ["第3卷 特典", "第03卷", true],
    ["Oneshot [en] · Group 5", "5", false], ["Vol.1 Ch.13.5 · Extra [en]", "extra", true],
    ["Vol.2 Ch.10.5 · 海边 [zh]", "10.5", true], ["第十话 星光", "星光", true],
  ] as const)("filters %s by %s", (label, filter, expected) => {
    expect(matchesComicChapter(label, filter)).toBe(expected);
  });

  it("sorts decimal numbers without relying on chapter metadata and keeps extras separate", () => {
    const one = item("第01话", "a"), extra = item("番外", "b"), half = item("第1.5话", "c"), two = item("第02话", "d");
    expect(comicSequence([two, extra, half, one], one)).toEqual([one, half, two]);
    expect(comicSequence([one, extra, two], extra)).toEqual([extra]);
    expect(uniqueChapter("Vol.1 Ch.13.5 · Extra [en]", [item("第13.5话", "match")])).toBeUndefined();
    expect(chapterKey("第02卷第10話")).toBe("chapter:10");
  });
});

describe("漫画阅读记录并发更新", () => {
  afterEach(() => vi.unstubAllGlobals());
  it("re-reads the latest notes and preferences before changing progress, and rejects a conflicting draft", () => {
    const data = new Map<string, string>();
    vi.stubGlobal("localStorage", { getItem: (key: string) => data.get(key) ?? null, setItem: (k: string, v: string) => data.set(k, v) });
    const first = useComicReader(createPinia()), second = useComicReader(createPinia());
    const original = { ...noteAt(location, "当前页"), body: "最初" };
    expect(first.updateNote(original, undefined)).toBe(true);
    second.save({ reverse: true });
    const before = second.state.notes[0];
    expect(before.body).toBe("最初");
    expect(first.updateNote({ ...original, body: "最新" }, first.state.notes[0])).toBe(true);
    second.remember({ work, chapter: "第1话", resourceId: "c1", page: 3 });
    expect(second.updateNote({ ...before, body: "另一窗口" }, before)).toBe(false);
    expect(second.updateNote(before, before, true)).toBe(false);
    const reopened = useComicReader(createPinia());
    expect(reopened.state.notes[0].body).toBe("最新");
    expect(reopened.state.history[0].page).toBe(3);
    expect(reopened.state.reverse).toBe(true);
  });
  it("does not overwrite a malformed or externally replaced file", () => {
    const setItem = vi.fn();
    vi.stubGlobal("localStorage", { getItem: () => "bad data", setItem });
    const reader = useComicReader(createPinia());
    expect(reader.save({ fitWidth: true })).toBe(false);
    expect(setItem).not.toHaveBeenCalled();
  });
});

describe("漫画页请求", () => {
  afterEach(() => vi.unstubAllGlobals());
  it("reports the requested page number through the native reader even when the transport fails", async () => {
    const invoke = vi.fn().mockRejectedValue("读取第 12 页失败：HTTP 503");
    vi.stubGlobal("window", { __TAURI_INTERNALS__: { invoke } });
    const descriptor = { pageCount: 22, referer: "https://example.org/", pageUrl: async (page: number) => "https://example.org/" + page + ".jpg" };
    await expect(onlineImage(descriptor, 12, new AbortController().signal)).rejects.toContain("第 12 页");
    expect(invoke.mock.calls[0].slice(0, 2)).toEqual(["read_manga_page", { pageNumber: 12, url: "https://example.org/12.jpg", referer: descriptor.referer }]);
  });
});
