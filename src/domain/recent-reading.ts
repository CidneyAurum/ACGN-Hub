import type { DownloadTask } from "./download";
import { downloadOutputPathKey, getCompletedDownloadOutputs } from "./download-output";
import { sourceDisplayNameForReading, type LocalDownloadTask } from "./local-download";
import {
  getLocalViewerKind, isLocalFileHash, LOCAL_VIEWER_PROGRESS_PREFIX, localViewerProgressKey, parseLocalViewerProgress, sameLocalFileFingerprint,
  type LocalFileFingerprint, type LocalViewerKind, type ReadingMoveFingerprint, type ViewerProgressOwner, type ViewerProgressStorage,
} from "./local-viewer";
import type { SourceDisplayNameIdentity } from "./source-display-name";

export const LEGACY_RECENT_READING_KEY = "acgn-hub.recent-reading.v1";
export const RECENT_READING_KEY = "acgn-hub.recent-reading.v2";
export const RECENT_READING_LIMIT = 5;
const MAX_RECENT_READS = 40;
const MAX_FILE_CHECKS = 60;

type ReadingKind = Exclude<LocalViewerKind, "video">;

interface ReadingIdentity extends LocalFileFingerprint {
  path: string;
  kind: ReadingKind;
}

export interface RecentReadingRecord extends ReadingIdentity, ViewerProgressOwner {
  readAt: number;
  chapter?: string;
}

export interface RecentReadingStorage extends ViewerProgressStorage {
  readonly length: number;
  key(index: number): string | null;
}

export interface RecentReadingFile extends ViewerProgressOwner {
  kind: ReadingKind;
  path: string;
  allowedRoot: string;
  title: string;
  unitTitle?: string;
  mediaId?: string;
  sourceDisplayName?: SourceDisplayNameIdentity;
}
interface ReadingPosition extends ReadingIdentity, ViewerProgressOwner { position: number }
interface CandidatePosition extends LocalFileFingerprint { position: number; readAt: number; chapter?: string }
interface ReadingCandidate extends RecentReadingFile {
  positions: CandidatePosition[];
  latestReadAt: number;
}

export interface RecentReadingItem extends RecentReadingFile, LocalFileFingerprint {
  position: number;
  chapter?: string;
}

function isReadingKind(value: unknown): value is ReadingKind {
  return value === "comic" || value === "text";
}

function readingIdentity(path: unknown, kind: unknown, sizeBytes: unknown, modifiedAt: unknown, contentSha256: unknown): ReadingIdentity | undefined {
  if (typeof path !== "string" || !path || !isReadingKind(kind) ||
      typeof sizeBytes !== "number" || !Number.isSafeInteger(sizeBytes) || sizeBytes <= 0 ||
      typeof modifiedAt !== "string" || !modifiedAt || modifiedAt.length > 128 || !isLocalFileHash(contentSha256)) return;
  return { path, kind, sizeBytes, modifiedAt, contentSha256 };
}

function readRecord(item: unknown): RecentReadingRecord | undefined {
  if (!item || typeof item !== "object" || Array.isArray(item)) return;
  const record = item as Record<string, unknown>;
  const identity = readingIdentity(record.path, record.kind, record.sizeBytes, record.modifiedAt, record.contentSha256);
  const { collection, id, readAt, chapter } = record;
  if (!identity || (collection !== "local" && collection !== "engine") || typeof id !== "string" || !id ||
      typeof readAt !== "number" || !Number.isFinite(readAt) || readAt < 0) return;
  return {
    ...identity, collection, id, readAt,
    ...(typeof chapter === "string" && chapter.trim() ? { chapter: chapter.trim().slice(0, 240) } : {}),
  };
}

function parseRecords(stored: string | null): RecentReadingRecord[] {
  try {
    const raw: unknown = JSON.parse(stored ?? "[]");
    if (!Array.isArray(raw)) return [];
    return raw.map(readRecord).filter((item) => item !== undefined)
      .sort((left, right) => right.readAt - left.readAt).slice(0, MAX_RECENT_READS);
  } catch { return []; }
}

function readRecords(storage: ViewerProgressStorage): RecentReadingRecord[] {
  try { return parseRecords(storage.getItem(RECENT_READING_KEY)); }
  catch { return []; }
}

function sameOwner(left: ViewerProgressOwner, right: ViewerProgressOwner): boolean {
  return left.collection === right.collection && left.id === right.id;
}

export function rememberRecentReading(storage: ViewerProgressStorage, record: RecentReadingRecord): void {
  const valid = readRecord(record);
  if (!valid) return;
  try {
    const key = readingVersionKey(valid);
    const existing = parseRecords(storage.getItem(RECENT_READING_KEY)).filter((item) =>
      item.collection !== valid.collection || item.id !== valid.id || readingVersionKey(item) !== key);
    storage.setItem(RECENT_READING_KEY, JSON.stringify([valid, ...existing].slice(0, MAX_RECENT_READS)));
  } catch { /* Existing reading positions still work when bookmark metadata cannot be stored. */ }
}

function savedPositions(storage: RecentReadingStorage): Map<string, ReadingPosition[]> {
  const positions = new Map<string, ReadingPosition[]>();
  try {
    for (let index = 0; index < storage.length; index++) {
      const key = storage.key(index);
      if (!key?.startsWith(LOCAL_VIEWER_PROGRESS_PREFIX)) continue;
      let parts: unknown;
      try { parts = JSON.parse(key.slice(LOCAL_VIEWER_PROGRESS_PREFIX.length)); } catch { continue; }
      if (!Array.isArray(parts) || parts.length !== 7) continue;
      const [path, kind, sizeBytes, modifiedAt, contentSha256, collection, id] = parts;
      const identity = readingIdentity(path, kind, sizeBytes, modifiedAt, contentSha256);
      const reading = parseLocalViewerProgress(storage.getItem(key));
      if (!identity || !reading || identity.kind === "text" && reading.position > 1) continue;
      if ((collection !== "local" && collection !== "engine") || typeof id !== "string" || !id) continue;
      const bucket = positions.get(identity.path) ?? [];
      bucket.push({ ...identity, position: reading.position, collection, id });
      positions.set(identity.path, bucket);
    }
  } catch { /* Some browsers may refuse storage access. */ }
  return positions;
}

function readingPathKey(path: string): string {
  return downloadOutputPathKey(path) ?? path;
}

function readingVersionKey(file: ReadingIdentity): string {
  return localViewerProgressKey(readingPathKey(file.path), file);
}

function movedReadingIdentities(id: string, from: string, to: string, fingerprint: ReadingMoveFingerprint) {
  if (!id.trim() || from === to) return;
  const kind = getLocalViewerKind(from);
  if (!isReadingKind(kind) || from.slice(from.lastIndexOf(".")).toLowerCase() !== to.slice(to.lastIndexOf(".")).toLowerCase()) return;
  const original = readingIdentity(from, kind, fingerprint?.before?.sizeBytes, fingerprint?.before?.modifiedAt, fingerprint?.before?.contentSha256);
  const moved = readingIdentity(to, kind, fingerprint?.after?.sizeBytes, fingerprint?.after?.modifiedAt, fingerprint?.after?.contentSha256);
  if (!original || !moved || original.sizeBytes !== moved.sizeBytes ||
      original.contentSha256 !== moved.contentSha256) return;
  return { original, moved };
}

function planReadingRebind(storage: ViewerProgressStorage, owner: ViewerProgressOwner, from: ReadingIdentity, to: ReadingIdentity): string | undefined {
  const records = parseRecords(storage.getItem(RECENT_READING_KEY));
  const fromKey = readingVersionKey(from);
  const toKey = readingVersionKey(to);
  if (records.some((record) => sameOwner(record, owner) && readingVersionKey(record) === toKey)) return;
  const index = records.findIndex((record) => sameOwner(record, owner) && readingVersionKey(record) === fromKey);
  if (index < 0) return;
  // The old position key remains, so keep its task association alongside the new one.
  const source = records[index];
  const retained = records.filter((_, offset) => offset !== index).slice(0, MAX_RECENT_READS - 2);
  retained.splice(Math.min(index, retained.length), 0, { ...source, ...to }, source);
  return JSON.stringify(retained);
}

function rebindReadingPosition(storage: ViewerProgressStorage, owner: ViewerProgressOwner, original: ReadingIdentity, moved: ReadingIdentity) {
  const sourceKey = localViewerProgressKey(original.path, original, owner);
  const targetKey = localViewerProgressKey(moved.path, moved, owner);
  if (storage.getItem(targetKey) !== null) return;
  const stored = storage.getItem(sourceKey);
  const source = parseLocalViewerProgress(stored);
  if (stored === null || !source || original.kind === "text" && source.position > 1) return;
  const bookmarks = planReadingRebind(storage, owner, original, moved);
  return { targetKey, stored, bookmarks };
}

/** Carry an exact reading position after the native rename has verified both sides. */
export function carryRenamedReadingProgress(
  storage: ViewerProgressStorage, id: string, from: string, to: string,
  fingerprint: ReadingMoveFingerprint,
): boolean {
  try {
    const identities = movedReadingIdentities(id, from, to, fingerprint);
    if (!identities) return false;
    const rebind = rebindReadingPosition(storage, { collection: "engine", id }, identities.original, identities.moved);
    if (!rebind) return false;
    storage.setItem(rebind.targetKey, rebind.stored);
    try { if (rebind.bookmarks !== undefined) storage.setItem(RECENT_READING_KEY, rebind.bookmarks); }
    catch { /* The transferred position works even when recent-reading metadata is unavailable. */ }
    return true;
  } catch { return false; }
}

/** Replay a verified organization receipt. Keep it pending on storage failures. */
export function replayOrganizedReadingProgress(
  storage: ViewerProgressStorage, id: string, from: string, to: string, fingerprint: ReadingMoveFingerprint,
): "handled" | "retry" {
  return replayReadingMove(storage, { collection: "engine", id }, from, to, fingerprint);
}

export function replayRelinkedBookProgress(
  storage: ViewerProgressStorage, id: string, from: string, to: string, fingerprint: ReadingMoveFingerprint,
): "handled" | "retry" {
  return replayReadingMove(storage, { collection: "local", id }, from, to, fingerprint);
}

function replayReadingMove(
  storage: ViewerProgressStorage, owner: ViewerProgressOwner, from: string, to: string, fingerprint: ReadingMoveFingerprint,
): "handled" | "retry" {
  try {
    const identities = movedReadingIdentities(owner.id, from, to, fingerprint);
    if (!identities) return "handled";
    const rebind = rebindReadingPosition(storage, owner, identities.original, identities.moved);
    if (!rebind) return "handled";

    // Write the bookmark first. If writing the position is interrupted, another
    // replay can use the unchanged source key without replacing a newer target bookmark.
    if (rebind.bookmarks !== undefined) storage.setItem(RECENT_READING_KEY, rebind.bookmarks);
    if (storage.getItem(rebind.targetKey) === null) storage.setItem(rebind.targetKey, rebind.stored);
    return "handled";
  } catch { return "retry"; }
}

/** Only a previously verified reader digest can identify an older registered output. */
type RegisteredBook = Pick<LocalDownloadTask, "id" | "outputPath" | "contentFingerprint">;

/** One lookup per shelf computation. Most imported books already have a full fingerprint. */
export function bookFingerprintLookup(storage: RecentReadingStorage) {
  let recent: RecentReadingRecord[] | undefined;
  let positions: Map<string, ReadingPosition[]> | undefined;
  return (task: RegisteredBook): LocalFileFingerprint | undefined => {
    if (task.contentFingerprint) return task.contentFingerprint;
    const kind = getLocalViewerKind(task.outputPath);
    const owner: ViewerProgressOwner = { collection: "local", id: task.id };
    recent ??= readRecords(storage);
    const latest = recent.find((record) => sameOwner(record, owner) && record.path === task.outputPath && record.kind === kind);
    if (latest) {
      const { sizeBytes, modifiedAt, contentSha256 } = latest;
      return { sizeBytes, modifiedAt, contentSha256 };
    }
    positions ??= savedPositions(storage);
    const candidates = (positions.get(task.outputPath) ?? []).filter((record) => sameOwner(record, owner) && record.kind === kind);
    if (candidates.length === 1) {
      const { sizeBytes, modifiedAt, contentSha256 } = candidates[0];
      return { sizeBytes, modifiedAt, contentSha256 };
    }
  };
}

export function registeredBookFingerprint(storage: RecentReadingStorage, task: RegisteredBook): LocalFileFingerprint | undefined {
  return bookFingerprintLookup(storage)(task);
}

export function collectRecentReading(input: {
  storage: RecentReadingStorage;
  localTasks: readonly LocalDownloadTask[];
  engineTasks: readonly DownloadTask[];
  ownedLocalOutput: (id: string) => string | undefined;
  configuredRoots: readonly string[];
}): ReadingCandidate[] {
  const { storage, localTasks, engineTasks, ownedLocalOutput, configuredRoots } = input;
  const positions = savedPositions(storage);
  if (!positions.size) return [];
  const records = new Map<string, RecentReadingRecord[]>();
  for (const record of readRecords(storage)) {
    const key = readingVersionKey(record);
    const owners = records.get(key) ?? [];
    owners.push(record);
    records.set(key, owners);
  }
  const files: RecentReadingFile[] = [];
  const add = (file: RecentReadingFile): void => {
    if (positions.has(file.path)) files.push(file);
  };

  for (const task of localTasks) {
    const kind = getLocalViewerKind(task.outputPath);
    if (task.stage !== "completed" || !isReadingKind(kind) ||
        ownedLocalOutput(task.id) !== task.outputPath) continue;
    const sourceDisplayName = sourceDisplayNameForReading(task.reading?.mediaId, task.reading?.sourceDisplayName);
    add({ collection: "local", id: task.id, path: task.outputPath, allowedRoot: task.directory, kind,
      title: task.reading?.seriesTitle || task.title, unitTitle: task.reading?.unitTitle, mediaId: task.reading?.mediaId,
      ...(sourceDisplayName ? { sourceDisplayName } : {}) });
  }
  for (const task of engineTasks) {
    for (const output of getCompletedDownloadOutputs(task, configuredRoots)) {
      const kind = getLocalViewerKind(output.path);
      if (!isReadingKind(kind)) continue;
      add({ ...output, collection: "engine", id: task.id, kind, title: output.label, mediaId: task.mediaId });
    }
  }
  return files.flatMap((file): ReadingCandidate[] => {
    const matching: CandidatePosition[] = [];
    let latestReadAt = 0;
    for (const entry of positions.get(file.path) ?? []) {
      if (entry.kind !== file.kind || !sameOwner(entry, file)) continue;
      const { sizeBytes, modifiedAt, contentSha256, position } = entry;
      const record = records.get(readingVersionKey(entry))?.find((record) => sameOwner(record, file));
      const readAt = record?.readAt ?? 0;
      matching.push({ position, sizeBytes, modifiedAt, contentSha256, readAt, chapter: record?.chapter });
      latestReadAt = Math.max(latestReadAt, readAt);
    }
    return matching.length ? [{ ...file, positions: matching, latestReadAt }] : [];
  })
    .sort((left, right) => right.latestReadAt - left.latestReadAt)
    .slice(0, MAX_FILE_CHECKS);
}

export function verifiedRecentReading(
  candidates: readonly ReadingCandidate[], fingerprints: readonly (LocalFileFingerprint | null)[],
  limit = RECENT_READING_LIMIT,
): RecentReadingItem[] {
  const verified: Array<{ file: RecentReadingItem; readAt: number }> = [];
  for (const [index, item] of candidates.entries()) {
    const fingerprint = fingerprints[index];
    if (!fingerprint) continue;
    const location = item.positions.find((candidate) => sameLocalFileFingerprint(candidate, fingerprint));
    if (!location) continue;
    const { positions: _positions, latestReadAt: _latestReadAt, ...file } = item;
    verified.push({ file: { ...file, sizeBytes: fingerprint.sizeBytes, modifiedAt: fingerprint.modifiedAt, contentSha256: fingerprint.contentSha256,
      position: location.position, ...(location.chapter ? { chapter: location.chapter } : {}) }, readAt: location.readAt });
  }
  const result: RecentReadingItem[] = [];
  const paths = new Set<string>();
  for (const { file } of verified.sort((left, right) => right.readAt - left.readAt)) {
    if (result.length >= limit) break;
    const key = readingPathKey(file.path);
    if (paths.has(key)) continue;
    paths.add(key);
    result.push(file);
  }
  return result;
}
