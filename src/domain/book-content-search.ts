import type { DownloadTask } from "./download";
import { getCompletedDownloadOutputs } from "./download-output";
import type { LocalDownloadTask } from "./local-download";
import { encodeLocalViewerResumeExpectation, getLocalViewerKind, type LocalFileFingerprint, type LocalViewerTarget, type ViewerProgressOwner } from "./local-viewer";
import type { ParsedNovel } from "./novel-reader";
import { chapterAt, encodeReadingLocation, type ReadingLocation, type ReadingNote } from "./reading-notes";

export interface SearchableBook extends ViewerProgressOwner, LocalViewerTarget {
  kind: "text" | "comic";
  unit?: string;
}

export interface BookSearchMatch {
  location: ReadingLocation;
  chapter?: string;
  excerpt: string;
}

export function searchableBooks(input: {
  localTasks: readonly LocalDownloadTask[];
  engineTasks: readonly DownloadTask[];
  ownedLocalOutput: (id: string) => string | undefined;
  configuredRoots: readonly string[];
}): SearchableBook[] {
  const books: SearchableBook[] = [];
  for (const task of input.localTasks) {
    if (task.stage !== "completed" || input.ownedLocalOutput(task.id) !== task.outputPath) continue;
    const kind = getLocalViewerKind(task.outputPath);
    if (kind !== "text" && kind !== "comic") continue;
    books.push({ collection: "local", id: task.id, kind, path: task.outputPath, allowedRoot: task.directory,
      title: task.reading?.seriesTitle || task.title, unit: task.reading?.unitTitle });
  }
  for (const task of input.engineTasks) {
    for (const output of getCompletedDownloadOutputs(task, input.configuredRoots)) {
      const kind = getLocalViewerKind(output.path);
      if (kind === "text" || kind === "comic") books.push({ ...output, collection: "engine", id: task.id, kind, title: output.label });
    }
  }
  return books;
}

export function bookSearchTerm(value: string): string {
  return value.normalize("NFKC").toLowerCase().replace(/\s+/g, " ").trim();
}

export function findBookText(novel: ParsedNovel, term: string, limit = 8): BookSearchMatch[] {
  const hits: BookSearchMatch[] = [];
  if (!term || limit < 1) return hits;
  for (const [block, value] of novel.blocks.entries()) {
    const searchable = value.text.normalize("NFKC").replace(/\s+/g, " ");
    const index = searchable.toLowerCase().indexOf(term);
    if (index < 0) continue;
    const left = Math.max(0, index - 36);
    const right = Math.min(searchable.length, index + term.length + 60);
    const excerpt = `${left > 0 ? "…" : ""}${searchable.slice(left, right)}${right < searchable.length ? "…" : ""}`;
    hits.push({ location: { kind: "text", block, offset: 0 }, chapter: chapterAt(novel, block), excerpt });
    if (hits.length >= limit) break;
  }
  return hits;
}

export function matchesReadingNote(note: ReadingNote, term: string): boolean {
  return Boolean(term) && [note.note, note.excerpt, note.chapter, note.title].some((value) => value && bookSearchTerm(value).includes(term));
}

export function bookResultRoute(book: SearchableBook, fingerprint: LocalFileFingerprint, location: ReadingLocation) {
  return {
    path: `/viewer/${book.collection}/${encodeURIComponent(book.id)}`,
    query: {
      ...(book.collection === "engine" ? { file: book.path } : {}),
      resume: encodeLocalViewerResumeExpectation(book.path, { ...fingerprint, kind: book.kind }),
      at: encodeReadingLocation(location),
    },
  };
}
