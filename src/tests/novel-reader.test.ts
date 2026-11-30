import { describe, expect, it } from "vitest";
import { canAutoContinueReading, parseEpubDocument, parseNovelText } from "@/domain/novel-reader";

describe("plain text novel structure", () => {
  it("uses EPUB's actual chapter order and keeps illustrations between their original paragraphs", () => {
    const parsed = parseEpubDocument({ blocks: [
      { text: "月下的相遇", heading: true }, { text: "前段", heading: false },
      { text: "原书插图", heading: false, imageIndex: 0 }, { text: "后段 <script>literal</script>", heading: false },
      { text: "回到家中", heading: true },
    ], chapters: [{ title: "月下的相遇", blockIndex: 0 }, { title: "回到家中", blockIndex: 4 }], imageCount: 1 });
    expect(parsed.structured).toBe(true);
    expect(parsed.chapters.map((chapter) => chapter.title)).toEqual(["月下的相遇", "回到家中"]);
    expect(parsed.blocks[2]).toMatchObject({ imageIndex: 0 });
    expect(parsed.blocks[3].text).toContain("<script>literal</script>");
    expect(parsed.blocks[4].chapterIndex).toBe(1);
    expect(parsed.chapters[1].id).toBe(parsed.blocks[4].id);
  });
  it("recognizes Chinese chapters, volume labels and book afterwords without interpreting HTML", () => {
    const parsed = parseNovelText("\uFEFF序章\r\n<script>literal</script>\r\n\r\n第一章 启程\n第一段。\n第二行。\n\n第2卷 新的旅程\n卷内容\n\n后记\n&<>");
    expect(parsed.chapters.map((chapter) => chapter.title)).toEqual(["序章", "第一章 启程", "第2卷 新的旅程", "后记"]);
    expect(parsed.blocks.find((block) => block.text.includes("script"))?.heading).toBe(false);
    expect(parsed.blocks.find((block) => block.text.includes("第一段"))?.text).toBe("第一段。\n第二行。");
    for (const chapter of parsed.chapters) expect(parsed.blocks[chapter.blockIndex].id).toBe(chapter.id);
  });

  it("does not misclassify ordinary prose as a chapter and retains unstructured content", () => {
    const text = "第一章的故事现在开始。\n这是正文里的序章说明。\n\n<script>alert(1)</script>";
    const parsed = parseNovelText(text);
    expect(parsed.structured).toBe(false);
    expect(parsed.chapters).toEqual([]);
    expect(parsed.blocks.map((block) => block.text).join("\n\n")).toBe(text);
  });

  it("recognizes Traditional Chinese chapter and interlude titles without turning prose into headings", () => {
    const parsed = parseNovelText("第兩節：起點\n第一段。\n\n間章之一 來信\n第二段。\n\n間章的意義另見正文。\n\n间章·正文中提到的样式。\n\n间章：远方\n第三段。");
    expect(parsed.chapters.map((chapter) => chapter.title)).toEqual(["第兩節：起點", "間章之一 來信", "间章：远方"]);
    expect(parsed.blocks.some((block) => !block.heading && block.text.includes("間章的意義"))).toBe(true);
  });

  it("links Roman chapter entries to the body instead of the book's printed contents", () => {
    const text = [
      "Contents", "", " CHAPTER I.     The Gate", " CHAPTER II.    The Garden", "",
      "CHAPTER I.", "The Gate", "", "First body paragraph.", "",
      "CHAPTER II.", "The Garden", "", "Second body paragraph.",
    ].join("\n");
    const parsed = parseNovelText(text);
    expect(parsed.chapters.map(chapter => chapter.title)).toEqual(["CHAPTER I. The Gate", "CHAPTER II. The Garden"]);
    expect(parsed.blocks[0].text).toBe("Contents");
    for (const [i, chapter] of parsed.chapters.entries()) {
      expect(parsed.blocks[chapter.blockIndex]).toMatchObject({ id: chapter.id, heading: true, chapterIndex: i });
      expect(parsed.blocks[chapter.blockIndex + 1].text).toBe(i === 0 ? "First body paragraph." : "Second body paragraph.");
    }
    expect(parsed.blocks.filter(block => !block.heading).map(block => block.text).join("\n")).toContain(" CHAPTER II.    The Garden");
  });

  it("accepts conventional Roman headings and leaves invalid numerals and prose in body text", () => {
    const parsed = parseNovelText([
      "Chapter iv: A Return", "Some text.", "Chapter XLIX", "A single line of story.", "",
      "CHAPTER IIV.", "Chapter XIV was the hardest chapter to write.", "Chapter civil rights came next.",
      "Chapter 12 The Last Page", "End.",
    ].join("\n"));
    expect(parsed.chapters.map(chapter => chapter.title)).toEqual(["Chapter iv: A Return", "Chapter XLIX", "Chapter 12 The Last Page"]);
    expect(parsed.blocks[parsed.chapters[1].blockIndex + 1].text).toBe("A single line of story.");
  });

  it("keeps a bare chapter navigable when only the printed table gives it a subtitle", () => {
    const parsed = parseNovelText("Table of Contents\nChapter I: The gate\nChapter II: A new day\n\nCHAPTER I.\nThe Gate\n\nFirst paragraph.\n\nCHAPTER II.\nAn ordinary first sentence.");
    expect(parsed.chapters.map(chapter => chapter.title)).toEqual(["CHAPTER I. The Gate", "CHAPTER II."]);
    expect(parsed.blocks.at(-1)?.text).toBe("An ordinary first sentence.");
  });

  it("bounds the number of rendered blocks and never discards the remaining text", () => {
    const text = Array.from({ length: 15_000 }, (_, index) => `段落${index}`).join("\n\n");
    const parsed = parseNovelText(text);
    expect(parsed.blocks.length).toBeLessThanOrEqual(12_001);
    expect(parsed.blocks.at(-1)?.text).toContain("段落14999");
  });

  it("keeps late chapters navigable when a long TXT exceeds the paragraph budget", () => {
    const paragraphs = Array.from({ length: 12_100 }, (_, index) => `段落${index}`);
    const text = ["第一章 起程", ...paragraphs, "第二章 归来", "最后一段"].join("\n\n");
    const parsed = parseNovelText(text);
    expect(parsed.chapters.map(chapter => chapter.title)).toEqual(["第一章 起程", "第二章 归来"]);
    expect(parsed.blocks.length).toBeLessThanOrEqual(12_000);
    expect(parsed.blocks.map(block => block.text).join("\n\n")).toBe(text);
    const last = parsed.chapters[1];
    expect(parsed.blocks[last.blockIndex]).toMatchObject({ id: last.id, heading: true, chapterIndex: 1 });
  });
});

describe("automatic next volume eligibility", () => {
  const input = { enabled: true, interacted: true, ready: true, atEnd: true, hasNext: true, cancelled: false };
  it("requires user reading interaction, completed rendering and another downloaded unit", () => {
    expect(canAutoContinueReading(input)).toBe(true);
    for (const key of ["enabled", "interacted", "ready", "atEnd", "hasNext"] as const) expect(canAutoContinueReading({ ...input, [key]: false })).toBe(false);
    expect(canAutoContinueReading({ ...input, cancelled: true })).toBe(false);
  });
});
