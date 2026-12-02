import { expect, it } from "vitest";
import { hasMixedBookEditions } from "@/domain/book-download-selection";
import type { ResourceItem } from "@/domain/resource";

function volume(number: number, title: string, overrides: Partial<ResourceItem> = {}): ResourceItem {
  return { id: String(number), sourceId: "lnovel", sourceItemId: "4649", title, format: "TXT",
    language: "简体中文", protocol: "http", targetUrl: "https://example.test/vol/" + number,
    createdAt: "2026-11-30T00:00:00Z", metadata: {}, volume: number, ...overrides };
}

it("keeps batch selection for distinct volumes of a single edition", () => {
  expect(hasMixedBookEditions([volume(1, "作品 1"), volume(2, "作品 2")])).toBe(false);
  expect(hasMixedBookEditions([volume(1, "作品 1（網譯）"), volume(2, "作品 2（網譯）")])).toBe(false);
});

it("requires individual selection for different translations even within one catalogue work", () => {
  expect(hasMixedBookEditions([volume(5, "玩乐关系 1"), volume(1, "玩乐关系 1 (网译)")])).toBe(true);
  expect(hasMixedBookEditions([volume(1, "作品 1"), volume(2, "作品 2", { format: "EPUB" })])).toBe(true);
  expect(hasMixedBookEditions([volume(1, "同一卷"), volume(2, "同一卷")])).toBe(true);
});
