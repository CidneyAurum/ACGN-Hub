import { describe, expect, it } from "vitest";
import { bookResultRoute, bookSearchTerm, findBookText } from "@/domain/book-content-search";
import { parseLocalViewerResumeExpectation } from "@/domain/local-viewer";
import { parseNovelText } from "@/domain/novel-reader";
import {
  mergeReadingNotes, normalizeReadingNotes, parseReadingLocation, parseReadingNotes, readingNotesMarkdown,
  READING_NOTES_LIMIT, type ReadingNote,
} from "@/domain/reading-notes";

const contentSha256 = "ab".repeat(32);
const note: ReadingNote = {
  collection: "local", id: "book", contentSha256, kind: "text", title: "山海 [第三卷]", chapter: "第一章 <灯塔>",
  location: { kind: "text", block: 2, offset: 0.2 }, noteId: "sample", excerpt: "大雁越过山脊", note: "中文\n后续回看", createdAt: 100, updatedAt: 101,
};

describe("reading notes", () => {
  it("rejects old or invalid identity and locations during storage or backup reads", () => {
    expect(parseReadingNotes(JSON.stringify([note]))).toEqual([note]);
    expect(normalizeReadingNotes([{ ...note, contentSha256: undefined }, { ...note, location: { kind: "comic", page: 0 } },
      { ...note, location: { kind: "text", block: 40_000, offset: 0 } }, { ...note, updatedAt: 0 }])).toEqual([]);
  });

  it("keeps an existing note when a different file claims its ID, and preserves full local libraries", () => {
    const other = { ...note, contentSha256: "ba".repeat(32), updatedAt: 300, note: "不同版本" };
    expect(mergeReadingNotes([note], [other])).toEqual([note]);
    const edited = { ...note, updatedAt: 202, note: "保留最新批注" };
    expect(mergeReadingNotes([note], [edited])).toEqual([edited]);
    const local = Array.from({ length: READING_NOTES_LIMIT }, (_, index) => ({ ...note, noteId: String(index) }));
    expect(mergeReadingNotes(local, [{ ...note, noteId: "overflow", updatedAt: 999 }])).toEqual(local);
  });

  it("exports readable Unicode Markdown with escaped text and chronological locations", () => {
    const exported = readingNotesMarkdown([note]);
    expect(exported).toContain("# 山海 \\[第三卷\\]");
    expect(exported).toContain("## 第一章 &lt;灯塔&gt;");
    expect(exported).toContain("> 中文\n> 后续回看");
  });

  it("links a normalized search match to the reader's exact block and content expectation", () => {
    const [hit] = findBookText(parseNovelText("第一章 起点\n\n有一封信说：ＬＩＧＨＴ House。"), bookSearchTerm("  light HOUSE  "));
    expect(hit).toMatchObject({ chapter: "第一章 起点", location: { kind: "text", block: 1, offset: 0 } });
    const book = { collection: "engine" as const, id: "txt", path: "C:\\Book\\one.txt", allowedRoot: "C:\\Book", kind: "text" as const, title: "小说一" };
    const fingerprint = { contentSha256, modifiedAt: "25", sizeBytes: 25 };
    const link = bookResultRoute(book, fingerprint, hit.location);
    expect(link).toMatchObject({ path: "/viewer/engine/txt", query: { file: book.path } });
    expect(parseLocalViewerResumeExpectation(link.query.resume)).toMatchObject({ ...fingerprint, path: book.path });
    expect(parseReadingLocation(link.query.at)).toEqual(hit.location);
    expect(() => parseReadingLocation('["text", 1, 0]')).toThrow("入口已失效");
  });
});
