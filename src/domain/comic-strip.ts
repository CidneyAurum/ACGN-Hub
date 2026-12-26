/** Geometry is one-based, like the online reader. All coordinates are CSS pixels. */
export interface StripLayout {
  width: number;
  viewport: number;
  tops: number[];
  height: number;
}

export function stripLayout(count: number, width: number, viewport: number, ratios: ReadonlyMap<number, number>): StripLayout {
  const tops = [0, 0];
  for (let page = 1; page <= count; page++) {
    tops.push(tops[page] + Math.max(1, Math.round(width * (ratios.get(page) ?? 1.42))));
  }
  // Even a short last page can be aligned at the top on a tall screen.
  return { width, viewport, tops, height: Math.max(tops[count] + viewport, tops[count + 1] + 64) };
}

export function stripPageAt({ tops }: StripLayout, y: number): number {
  let low = 1, high = tops.length - 2;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (tops[mid] <= y) low = mid;
    else high = mid - 1;
  }
  return low;
}

/** If an earlier page turns out to be a two-page spread, keep the same line in view. */
export function restoreStripTop(before: StripLayout, after: StripLayout, top: number): number {
  const page = stripPageAt(before, top);
  const progress = (top - before.tops[page]) / (before.tops[page + 1] - before.tops[page]);
  const restored = after.tops[page] + Math.max(0, Math.min(1, progress)) * (after.tops[page + 1] - after.tops[page]);
  if (before.width === after.width && before.viewport === after.viewport) return restored;
  // Rotating can move the reading line across a seam even when the top edge stays anchored.
  const current = stripWindow(before, top).current;
  const next = stripWindow(after, restored).current;
  if (next === current) return restored;
  if (next < current) return after.tops[current];
  return Math.max(after.tops[current], after.tops[current + 1] - readingOffset(after, current) - 1);
}

function readingOffset(layout: StripLayout, first: number) {
  const height = layout.tops[first + 1] - layout.tops[first];
  return Math.min(height / 2, layout.viewport * .28, 160);
}

export function stripWindow(layout: StripLayout, top: number) {
  const first = stripPageAt(layout, top);
  const last = stripPageAt(layout, top + layout.viewport - 1);
  const current = stripPageAt(layout, top + readingOffset(layout, first));
  const pages: number[] = [];
  // Prioritize the page under the reading line, then visible pages and the neighbours.
  for (let i = Math.max(1, first - 1); i <= Math.min(layout.tops.length - 2, last + 1); i++) pages.push(i);
  pages.sort((a, b) => Math.abs(a - current) - Math.abs(b - current) || b - a);
  return { current, pages: pages.slice(0, 6) };
}
