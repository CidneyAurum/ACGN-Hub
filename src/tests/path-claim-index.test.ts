import { expect, it } from "vitest";
import { PathClaimIndex } from "@/domain/path-claim-index";

it("matches the separator-boundary ownership checks, including one excluded owner", () => {
  const paths = ["", "/", "/books", "/books/a.cbz", "/books/ARCHIVE", "/books-archive", "c:", "c:/books",
    "c:/books/1.cbz", "c:/books/10.cbz", "//server/share", "//server/share/books", "/server/share"];
  // Include case-sensitive and UNC spellings and overlapping claims from the
  // same owner. An index query may ignore every claim from that owner only.
  for (let seed = 0; seed < paths.length; seed++) {
    const claims = paths.filter((_, i) => (i + seed) % 4 === 0).flatMap((path, i) => [[path, `task${i % 2}`], [path, "task1"]]);
    const index = new PathClaimIndex();
    for (const [path, id] of claims) index.add(path, id);
    for (const path of paths) for (const except of [undefined, "task0", "task1", "task2"]) {
      const others = claims.filter(([, id]) => id !== except);
      expect(index.hasExact(path, except)).toBe(others.some(([claim]) => claim === path));
      expect(index.hasOverlap(path, except)).toBe(others.some(([claim]) =>
        claim === path || claim.startsWith(path + "/") || path.startsWith(claim + "/")));
    }
  }
});
