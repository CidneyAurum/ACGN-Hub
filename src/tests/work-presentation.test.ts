import { describe, expect, it } from "vitest";
import { coverSwatch } from "@/shared/cover-color";
import { defaultEpisode } from "@/shared/anime-resume";
import { unassignedAnimeEpisode } from "@/domain/anime-online";
import { directoryCategory, hasIllustrations, matchesBookResource, newBookFilters } from "@/domain/book-directory";
import type { ResourceItem } from "@/domain/resource";

function entry(title: string, fields: Partial<ResourceItem> = {}): ResourceItem {
  return {
    title, id: title, sourceId: "mangadex:example", sourceItemId: "1", language: "zh",
    metadata: { chapterName: title }, createdAt: "2026-10-01", targetUrl: "https://example.test/", protocol: "http",
    ...fields,
  };
}
describe("cover accent", () => {
  it("ignores fully transparent, near-white and monochrome pixels", () => {
    expect(coverSwatch(new Uint8ClampedArray([240, 5, 0, 0, 245, 243, 245, 255, 50, 50, 50, 255]))).toBeUndefined();
    expect(coverSwatch(new Uint8ClampedArray([210, 62, 60, 255, 190, 42, 34, 255, 120, 150, 240, 255])))
      .toEqual(["#ff9b9b", "#b83946"]);
  });
  it("chooses distinct readable tones for dark and light surfaces", () => {
    const blue = coverSwatch(new Uint8ClampedArray([10, 10, 200, 255]));
    expect(blue).toEqual(["#a6b5ff", "#4959c4"]);
  });
});
describe("detail episode selection", () => {
  const episodes = [
    { id: "10", number: 1, title: "启程" }, { id: "14", number: 2, title: "归来" },
    { id: "18", number: 3, title: "彼岸", airDate: "2999-01-01" },
  ];
  it("prefers a real saved episode and otherwise finds the first unwatched aired episode", () => {
    expect(defaultEpisode(episodes, "14", () => false)?.number).toBe(2);
    expect(defaultEpisode(episodes, "18", (ep) => ep.number === 1)?.number).toBe(2);
    expect(defaultEpisode(episodes, "missing", (ep) => ep.number === 2)?.number).toBe(1);
    expect(defaultEpisode(episodes, undefined, () => true)?.number).toBe(1);
    expect(defaultEpisode(episodes, unassignedAnimeEpisode, () => false)).toBeUndefined();
    expect(defaultEpisode(episodes.slice(2), undefined, () => false)).toBeUndefined();
  });
});
describe("typed book directory", () => {
  it("keeps a decimal chapter, volume and whole chapter distinct, even with full-width input", () => {
    const items = ["第1话", "第10话", "第1.5话", "第1卷", "番外"].map((title) => entry(title));
    const filter = newBookFilters();
    const find = (query: string) => items.filter((item) => matchesBookResource(item, "manga", filter, query)).map(({ title }) => title);
    expect(find("1")).toEqual(["第1话", "第1卷"]);
    expect(find("第１話")).toEqual(["第1话"]);
    expect(find("１．５")).toEqual(["第1.5话"]);
    filter.category = "单行本";
    expect(find("1")).toEqual(["第1卷"]);
    expect(find("1话")).toEqual([]);
    filter.language = "英文";
    expect(find("1")).toEqual([]);
  });
  it("shows only EPUBs explicitly reporting illustrations, and retains unclassified resources", () => {
    const books = [
      entry("第一卷", { format: "epub", metadata: { imageCount: 1 } }),
      entry("第二卷", { format: "EPUB", metadata: {} }),
      entry("第三卷", { metadata: { downloadMode: "novel_txt", imageCount: 1 } }),
      entry("其他", { metadata: {} }),
    ];
    expect(books.map((item) => directoryCategory(item, "novel"))).toEqual(["EPUB", "EPUB", "TXT", "其他"]);
    expect(books.filter(hasIllustrations)).toEqual([books[0]]);
    const filter = { ...newBookFilters(), illustrated: true };
    expect(books.filter((item) => matchesBookResource(item, "novel", filter, ""))).toEqual([books[0]]);
  });
});
