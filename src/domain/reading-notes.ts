import { isLocalFileHash, type ViewerProgressOwner } from "./local-viewer";
import type { ParsedNovel } from "./novel-reader";

export const READING_NOTES_STORAGE_KEY = "acgn-hub.reading-notes.v1";
export const READING_NOTES_CHANGED = "acgn-hub:reading-notes-changed";
export const READING_NOTE_MAX_LENGTH = 1_200;
export const READING_NOTES_LIMIT = 500;
export type ReadingLocation = { kind: "text"; block: number; offset: number } | { kind: "comic"; page: number };

export interface ReadingNoteIdentity extends ViewerProgressOwner {
  kind: ReadingLocation["kind"];
  contentSha256: string;
}

export interface ReadingNote extends ReadingNoteIdentity {
  noteId: string;
  location: ReadingLocation;
  title: string;
  chapter?: string;
  excerpt?: string;
  note: string;
  createdAt: number;
  updatedAt: number;
}

function validIndex(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 && value < 40_000;
}

function record(value: unknown): Record<string, unknown> | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return;
  return value as Record<string, unknown>;
}

export function readingLocation(value: unknown): ReadingLocation | undefined {
  const fields = record(value);
  if (fields?.kind === "text" && validIndex(fields.block) && typeof fields.offset === "number" &&
      Number.isFinite(fields.offset) && fields.offset >= 0 && fields.offset <= 1) {
    return { kind: "text", block: fields.block, offset: fields.offset };
  }
  if (fields?.kind === "comic" && validIndex(fields.page)) return { kind: "comic", page: fields.page };
}

function nonempty(value: unknown, limit: number): value is string {
  return typeof value === "string" && Boolean(value.trim()) && value.length <= limit && !value.includes("\0");
}

function readReadingNote(value: unknown): ReadingNote | undefined {
  const item = record(value);
  if (!item) return;
  const { collection, id, kind, contentSha256, noteId, title, chapter, excerpt, note, createdAt, updatedAt } = item;
  const location = readingLocation(item.location);
  if ((collection !== "local" && collection !== "engine") || !nonempty(id, 1_024) || !isLocalFileHash(contentSha256) ||
      !location || kind !== location.kind || !nonempty(noteId, 125) || !nonempty(title, 300) ||
      (chapter !== undefined && !nonempty(chapter, 240)) || (excerpt !== undefined && !nonempty(excerpt, 180)) ||
      typeof note !== "string" || note.length > READING_NOTE_MAX_LENGTH || note.includes("\0") ||
      typeof createdAt !== "number" || !Number.isSafeInteger(createdAt) || createdAt < 0 ||
      typeof updatedAt !== "number" || !Number.isSafeInteger(updatedAt) || updatedAt < createdAt) return;
  return { collection, id, kind: location.kind, contentSha256, noteId, location, title, chapter, excerpt, note, createdAt, updatedAt };
}

export function normalizeReadingNotes(value: unknown): ReadingNote[] {
  if (!Array.isArray(value)) return [];
  return mergeReadingNotes([], value.map(readReadingNote).filter((item) => item !== undefined));
}

export function parseReadingNotes(raw: string | null): ReadingNote[] {
  try { return normalizeReadingNotes(JSON.parse(raw ?? "[]")); }
  catch { return []; }
}

export function sameReadingNoteFile(left: ReadingNoteIdentity, right: ReadingNoteIdentity): boolean {
  return left.collection === right.collection && left.id === right.id && left.kind === right.kind && left.contentSha256 === right.contentSha256;
}

export function mergeReadingNotes(current: readonly ReadingNote[], incoming: readonly ReadingNote[]): ReadingNote[] {
  const merged = new Map(current.map((note) => [note.noteId, note]));
  for (const candidate of [...incoming].sort((left, right) => right.updatedAt - left.updatedAt)) {
    const existing = merged.get(candidate.noteId);
    if (existing ? sameReadingNoteFile(existing, candidate) && candidate.updatedAt > existing.updatedAt : merged.size < READING_NOTES_LIMIT) {
      merged.set(candidate.noteId, candidate);
    }
  }
  return [...merged.values()].sort((left, right) => right.updatedAt - left.updatedAt).slice(0, READING_NOTES_LIMIT);
}

export function chapterAt(novel: ParsedNovel, block: number): string | undefined {
  let low = 0;
  let high = novel.chapters.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (novel.chapters[middle].blockIndex <= block) low = middle + 1;
    else high = middle;
  }
  return novel.chapters[low - 1]?.title;
}

export function describeReadingLocation(location: ReadingLocation, chapter?: string): string {
  return location.kind === "comic" ? `第 ${location.page + 1} 页` : chapter || `第 ${location.block + 1} 段`;
}

function markdownText(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/[\\`*_\[\]#~!|]/g, "\\$&");
}

export function readingNotesMarkdown(notes: readonly ReadingNote[]): string {
  const sorted = [...notes].sort((a, b) => (a.location.kind === "text" ? a.location.block : a.location.page) -
    (b.location.kind === "text" ? b.location.block : b.location.page) || a.createdAt - b.createdAt);
  return ["# " + markdownText(sorted[0]?.title.replace(/\s+/g, " ") || "阅读书签"), ...sorted.map((item) => {
    const lines = [`## ${markdownText(describeReadingLocation(item.location, item.chapter).replace(/\s+/g, " "))}`];
    if (item.excerpt) lines.push("\n" + markdownText(item.excerpt).split(/\r\n?|\n/).map((line) => `> ${line}`).join("\n"));
    if (item.note) lines.push("\n" + markdownText(item.note).split(/\r\n?|\n/).map((line) => `> ${line}`).join("\n"));
    return lines.join("\n");
  })].join("\n\n") + "\n";
}

export function encodeReadingLocation(location: ReadingLocation): string {
  return JSON.stringify(location);
}

export function parseReadingLocation(value: unknown): ReadingLocation | undefined {
  if (value === undefined) return;
  if (typeof value === "string" && value.length < 150) {
    try {
      const location = readingLocation(JSON.parse(value));
      if (location) return location;
    } catch { /* Invalid link. */ }
  }
  throw new Error("此段落入口已失效，请重新搜索。");
}
