import { describe, expect, it } from "vitest";
import { restoreStripTop, stripLayout, stripPageAt, stripWindow } from "@/domain/comic-strip";

describe("online strip geometry", () => {
  it("retains the vertical reading line when previous pages change size", () => {
    const before = stripLayout(5, 1000, 600, new Map([[3, 2]]));
    const after = stripLayout(5, 1000, 600, new Map([[1, .5], [2, 1], [3, 2]]));
    expect(restoreStripTop(before, after, before.tops[3] + 900)).toBe(2400);
    expect(stripPageAt(after, 2400)).toBe(3);
    const rotated = stripLayout(5, 400, 800, new Map([[1, .5], [2, 1], [3, 2]]));
    expect(restoreStripTop(after, rotated, 2400)).toBe(960);
  });
  it("keeps the visible page across rotations near the seam between pages", () => {
    const portrait = stripLayout(5, 400, 800, new Map());
    const landscape = stripLayout(5, 800, 320, new Map());
    for (const [from, to] of [[portrait, landscape], [landscape, portrait]]) {
      for (const fraction of [.70, .82, .94, 1, 1.12]) {
        const top = from.tops[2] * fraction;
        const restored = restoreStripTop(from, to, top);
        expect(stripWindow(to, restored).current).toBe(stripWindow(from, top).current);
      }
    }
  });
  it("makes even a landscape last page reachable and clips the display window for long chapters", () => {
    const layout = stripLayout(2000, 400, 820, new Map([[2000, .47]]));
    const end = layout.height - layout.viewport;
    expect(stripWindow(layout, end)).toMatchObject({ current: 2000, pages: [2000, 1999] });
    expect(stripWindow(layout, layout.tops[999]).current).toBe(999);
    expect(stripWindow(layout, layout.tops[999]).pages.length).toBeLessThanOrEqual(6);
    expect(stripWindow(layout, 0).current).toBe(1);
    expect(stripWindow(layout, -20).current).toBe(1);
  });
  it("treats a page boundary as the next page even when the old page is extra tall", () => {
    const layout = stripLayout(3, 900, 650, new Map([[1, 10], [2, .55]]));
    expect(stripPageAt(layout, 8999)).toBe(1);
    expect(stripPageAt(layout, 9000)).toBe(2);
    expect(stripWindow(layout, 8600).current).toBe(1);
    expect(stripWindow(layout, 9000).current).toBe(2);
  });
});
