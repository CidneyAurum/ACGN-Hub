import { describe, expect, it } from "vitest";
import type { Media } from "@/domain/media";
import { LocalMediaIndex, rankMedia } from "@/infrastructure/metadata/search-matcher";

function media(overrides: Partial<Media>): Media {
  return {
    id: overrides.id ?? "test:1",
    type: overrides.type ?? "anime",
    title: overrides.title ?? "",
    aliases: overrides.aliases ?? [],
    externalIds: overrides.externalIds ?? [],
    metadata: overrides.metadata ?? {},
    ...overrides,
  };
}

describe("search matcher", () => {
  it("prefers a Chinese exact title over a foreign alias", () => {
    const result = rankMedia("葬送的芙莉莲", [
      media({ id: "a", title: "Sousou no Frieren", aliases: ["葬送的芙莉莲"] }),
      media({ id: "b", title: "葬送的芙莉莲", originalTitle: "葬送のフリーレン" }),
    ]);

    expect(result[0].media.id).toBe("b");
    expect(result[0].reason).toBe("exact");
  });

  it("matches Chinese pinyin and a small typo", () => {
    const item = media({ id: "a", title: "葬送的芙莉莲" });

    expect(rankMedia("zangsongdefulilian", [item])[0]?.reason).toBe("pinyin");
    expect(rankMedia("Frierex", [media({ id: "b", title: "Frieren" })])[0]?.reason).toBe("fuzzy");
  });

  it("ranks the literal match above a script variant while preserving both works", () => {
    const result = rankMedia("苍穹来客", [
      media({ id: "variant", title: "蒼穹來客" }),
      media({ id: "literal", title: "苍穹来客" }),
    ]);
    expect(result.map(({ media: item, reason }) => [item.id, reason])).toEqual([["literal", "exact"], ["variant", "alias"]]);
  });

  it("does not rank another media type", () => {
    const result = rankMedia("同名作品", [
      media({ id: "anime", type: "anime", title: "同名作品" }),
      media({ id: "novel", type: "novel", title: "同名作品" }),
    ]);

    expect(result).toHaveLength(2);
    expect(result.map((item) => item.media.type)).toEqual(["anime", "novel"]);
  });

  it("uses the latest title of one ID while preserving its previous aliases and separate homonyms", () => {
    const result = rankMedia("通行译名", [
      media({ id: "bangumi:1", title: "旧目录标题", aliases: ["通行译名"] }),
      media({ id: "bangumi:1", title: "新目录标题" }),
      media({ id: "bangumi:2", title: "通行译名" }),
    ]);
    expect(result.map(({ media: item, reason }) => [item.id, item.title, reason])).toEqual([
      ["bangumi:2", "通行译名", "exact"],
      ["bangumi:1", "新目录标题", "alias"],
    ]);
  });

  it("keeps the catalogue aliases after thin metadata refreshes and a new index instance", () => {
    const entries = new Map<string, string>();
    const storage = {
      getItem: (key: string) => entries.get(key) ?? null,
      setItem: (key: string, value: string) => { entries.set(key, value); },
    };
    const index = new LocalMediaIndex(storage);
    const detailIndex = new LocalMediaIndex(storage);
    detailIndex.remember([media({ title: "旧目录标题", originalTitle: "原著の名前", aliases: ["通行译名"] })]);
    index.remember([media({ title: "新目录标题" })]);
    const restored = new LocalMediaIndex(storage);
    expect(restored.search("通行译名", "anime")[0]?.media.title).toBe("新目录标题");
    expect(restored.search("旧目录标题", "anime")[0]?.reason).toBe("alias");
    expect(restored.search("原著の名前", "anime")[0]?.reason).toBe("alias");
  });
});
