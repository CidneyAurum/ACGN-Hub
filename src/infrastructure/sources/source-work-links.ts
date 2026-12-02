import type { SourceConfig } from "@/domain/source";
import { canonicalLNovelWorkLink, usesOfficialLNovelOrigin } from "./lnovel-links";
import { canonicalMangaDexWorkLink } from "./mangadex-links";

type SourceWorkLink =
  | { url: string; provider: "mangadex"; type: "manga"; name: "MangaDex" }
  | { url: string; provider: "lnovel"; type: "novel"; name: "LNovel" };

export function identifySourceWorkLink(value: string): SourceWorkLink | undefined {
  const mangaDex = canonicalMangaDexWorkLink(value);
  if (mangaDex) return { url: mangaDex, provider: "mangadex", type: "manga", name: "MangaDex" };
  const lnovel = canonicalLNovelWorkLink(value);
  if (lnovel) return { url: lnovel, provider: "lnovel", type: "novel", name: "LNovel" };
}

export function sourceMatchesWorkLink(source: SourceConfig, work: SourceWorkLink): boolean {
  return source.type === work.provider && (work.provider !== "lnovel" || usesOfficialLNovelOrigin(source.url));
}
