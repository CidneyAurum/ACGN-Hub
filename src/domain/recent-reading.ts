import type { DownloadTask } from "./download";
import { downloadOutputPathKey, getCompletedDownloadOutputs } from "./download-output";
import { sourceDisplayNameForReading, type LocalDownloadTask } from "./local-download";
import {
  getLocalViewerKind, LOCAL_VIEWER_PROGRESS_PREFIX, localViewerProgressKey, parseLocalViewerProgress,
  type LocalFileFingerprint, type LocalViewerKind, type ViewerProgressStorage,
} from "./local-viewer";
import type { SourceDisplayNameIdentity } from "./source-display-name";

export const RECENT_READING_KEY = "acgn-hub.recent-reading.v1";
const MAX_RECENT_READS = 40;
const MAX_FILE_CHECKS = 60;

type ReadingKind = Exclude<LocalViewerKind, "video">;
type Collection = "local" | "engine";

interface ReadingIdentity extends LocalFileFingerprint {
  path: string;
  kind: ReadingKind;
}

interface ReadingOwner {
  collection: Collection;
  id: string;
}

export interface RecentReadingRecord extends ReadingIdentity, ReadingOwner {
  readAt: number;
  chapter?: string;
}

export interface RecentReadingStorage extends ViewerProgressStorage {
  readonly length: number;
  key(index: number): string | null;
}

export interface RecentReadingFile {
  collection: Collection;
  id: string;
  kind: ReadingKind;
  path: string;
  allowedRoot: string;
  title: string;
  unitTitle?: string;
  mediaId?: string;
  sourceDisplayName?: SourceDisplayNameIdentity;
}
interface ReadingPosition extends ReadingIdentity { position: number; owner?: ReadingOwner }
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

function readingIdentity(path: unknown, kind: unknown, sizeBytes: unknown, modifiedAt: unknown): ReadingIdentity | undefined {
  if (typeof path !== "string" || !path || !isReadingKind(kind) ||
      typeof sizeBytes !== "number" || !Number.isSafeInteger(sizeBytes) || sizeBytes <= 0 ||
      typeof modifiedAt !== "string" || !modifiedAt || modifiedAt.length > 128) return;
  return { path, kind, sizeBytes, modifiedAt };
}

function readRecord(item: unknown): RecentReadingRecord | undefined {
  if (!item || typeof item !== "object" || Array.isArray(item)) return;
  const record = item as Record<string, unknown>;
  const identity = readingIdentity(record.path, record.kind, record.sizeBytes, record.modifiedAt);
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

function scopedProgressKey(file: ReadingIdentity, owner: ReadingOwner): string {
  return LOCAL_VIEWER_PROGRESS_PREFIX + JSON.stringify([file.path, file.kind, file.sizeBytes, file.modifiedAt, owner.collection, owner.id]);
}

function sameOwner(left: ReadingOwner, right: ReadingOwner): boolean {
  return left.collection === right.collection && left.id === right.id;
}

function legacyOwners(storage: ViewerProgressStorage, records: readonly RecentReadingRecord[]): RecentReadingRecord[] {
  return records.filter((record) => storage.getItem(scopedProgressKey(record, record)) === null);
}

export function readerProgressKey(storage: ViewerProgressStorage, record: ReadingIdentity & ReadingOwner): string {
  const scoped = scopedProgressKey(record, record);
  if (storage.getItem(scoped) !== null) return scoped;
  const identity = readingVersionKey(record);
  const owners = legacyOwners(storage, readRecords(storage).filter((item) => readingVersionKey(item) === identity));
  return owners.length && !owners.some((owner) => sameOwner(owner, record)) ? scoped : localViewerProgressKey(record.path, record);
}

export function readerProgressWriteKey(storage: ViewerProgressStorage, record: ReadingIdentity & ReadingOwner): string {
  const current = readerProgressKey(storage, record);
  return storage.getItem(current) === null ? scopedProgressKey(record, record) : current;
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
      if (!Array.isArray(parts) || (parts.length !== 4 && parts.length !== 6)) continue;
      const identity = readingIdentity(parts[0], parts[1], parts[2], parts[3]);
      const reading = parseLocalViewerProgress(storage.getItem(key));
      if (!identity || !reading || identity.kind === "text" && reading.position > 1) continue;
      let owner: ReadingOwner | undefined;
      if (parts.length === 6) {
        const [, , , , collection, id] = parts;
        if ((collection !== "local" && collection !== "engine") || typeof id !== "string" || !id) continue;
        owner = { collection, id };
      }
      const bucket = positions.get(identity.path) ?? [];
      bucket.push({ ...identity, position: reading.position, owner });
      positions.set(identity.path, bucket);
    }
  } catch { /* Some browsers may refuse storage access. */ }
  return positions;
}

function exactFingerprint(left: LocalFileFingerprint, right: LocalFileFingerprint): boolean {
  return left.sizeBytes === right.sizeBytes && left.modifiedAt === right.modifiedAt;
}

function readingPathKey(path: string): string {
  return downloadOutputPathKey(path) ?? path;
}

function readingVersionKey(file: ReadingIdentity): string {
  return localViewerProgressKey(readingPathKey(file.path), file);
}

type MovedReadingFingerprint = { before: LocalFileFingerprint; after: LocalFileFingerprint };

function movedReadingIdentities(id: string, from: string, to: string, fingerprint: MovedReadingFingerprint) {
  if (!id.trim() || from === to) return;
  const kind = getLocalViewerKind(from);
  if (!isReadingKind(kind) || from.slice(from.lastIndexOf(".")).toLowerCase() !== to.slice(to.lastIndexOf(".")).toLowerCase()) return;
  const original = readingIdentity(from, kind, fingerprint?.before?.sizeBytes, fingerprint?.before?.modifiedAt);
  const moved = readingIdentity(to, kind, fingerprint?.after?.sizeBytes, fingerprint?.after?.modifiedAt);
  // Native file timestamps are decimal nanoseconds. Zero signals unavailable metadata.
  if (!original || !moved || original.sizeBytes !== moved.sizeBytes ||
      !/^[1-9]\d*$/.test(original.modifiedAt) || !/^[1-9]\d*$/.test(moved.modifiedAt)) return;
  return { original, moved };
}

/** False means the saved position has a known owner, but belongs to another task. */
function planReadingRebind(storage: ViewerProgressStorage, id: string, from: ReadingIdentity, to: ReadingIdentity, fromScoped: boolean): string | false | undefined {
  const stored = storage.getItem(RECENT_READING_KEY);
  if (stored === null) return;
  let raw: unknown;
  try { raw = JSON.parse(stored); } catch { return; }
  if (!Array.isArray(raw)) return;
  const records = raw.map(readRecord);
  const fromKey = readingVersionKey(from);
  const toKey = readingVersionKey(to);
  const belongsToTask = ({ collection, id: owner }: RecentReadingRecord) => collection === "engine" && owner === id;
  if (records.some((record) => record && belongsToTask(record) && readingVersionKey(record) === toKey)) return;
  const index = records.findIndex((record) => record && belongsToTask(record) && readingVersionKey(record) === fromKey);
  if (index < 0) return !fromScoped && records.some((record) => record && readingVersionKey(record) === fromKey) ? false : undefined;
  // The old position key remains, so keep its task association alongside the new one.
  const source = raw[index];
  const retained = raw.filter((_, offset) => offset !== index).slice(0, MAX_RECENT_READS - 2);
  retained.splice(Math.min(index, retained.length), 0, { ...source, ...to }, source);
  return JSON.stringify(retained);
}

function rebindReadingPosition(storage: ViewerProgressStorage, id: string, original: ReadingIdentity, moved: ReadingIdentity) {
  const owner: ReadingOwner = { collection: "engine", id };
  const sourceKey = readerProgressKey(storage, { ...original, ...owner });
  const fromScoped = sourceKey === scopedProgressKey(original, owner);
  const existingTargetKey = readerProgressKey(storage, { ...moved, ...owner });
  if (storage.getItem(existingTargetKey) !== null) return;
  const targetKey = fromScoped ? scopedProgressKey(moved, owner) : existingTargetKey;
  const stored = storage.getItem(sourceKey);
  const source = parseLocalViewerProgress(stored);
  if (stored === null || !source || original.kind === "text" && source.position > 1) return;
  const bookmarks = planReadingRebind(storage, id, original, moved, fromScoped);
  if (bookmarks !== false) return { targetKey, stored, bookmarks };
}

/** Carry an exact reading position after the native rename has verified both sides. */
export function carryRenamedReadingProgress(
  storage: ViewerProgressStorage, id: string, from: string, to: string,
  fingerprint: MovedReadingFingerprint,
): boolean {
  try {
    const identities = movedReadingIdentities(id, from, to, fingerprint);
    if (!identities) return false;
    const rebind = rebindReadingPosition(storage, id, identities.original, identities.moved);
    if (!rebind) return false;
    storage.setItem(rebind.targetKey, rebind.stored);
    try { if (rebind.bookmarks !== undefined) storage.setItem(RECENT_READING_KEY, rebind.bookmarks); }
    catch { /* The transferred position works even when recent-reading metadata is unavailable. */ }
    return true;
  } catch { return false; }
}

/** Replay a verified organization receipt. Keep it pending on storage failures. */
export function replayOrganizedReadingProgress(
  storage: ViewerProgressStorage, id: string, from: string, to: string, fingerprint: MovedReadingFingerprint,
): "handled" | "retry" {
  try {
    const identities = movedReadingIdentities(id, from, to, fingerprint);
    if (!identities) return "handled";
    const rebind = rebindReadingPosition(storage, id, identities.original, identities.moved);
    if (!rebind) return "handled";

    // Write the bookmark first. If writing the position is interrupted, another
    // replay can use the unchanged source key without replacing a newer target bookmark.
    if (rebind.bookmarks !== undefined) storage.setItem(RECENT_READING_KEY, rebind.bookmarks);
    if (storage.getItem(rebind.targetKey) === null) storage.setItem(rebind.targetKey, rebind.stored);
    return "handled";
  } catch { return "retry"; }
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
  const pathClaims = new Map<string, number>();
  const add = (file: RecentReadingFile): void => {
    const key = readingPathKey(file.path);
    pathClaims.set(key, (pathClaims.get(key) ?? 0) + 1);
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
    const uniquePath = pathClaims.get(readingPathKey(file.path)) === 1;
    const matching: CandidatePosition[] = [];
    let latestReadAt = 0;
    for (const { path, kind, sizeBytes, modifiedAt, position, owner } of positions.get(file.path) ?? []) {
      if (kind !== file.kind) continue;
      const identity = { path, kind, sizeBytes, modifiedAt };
      const bookmarks = records.get(readingVersionKey(identity)) ?? [];
      if (owner ? !sameOwner(owner, file) : storage.getItem(scopedProgressKey(identity, file)) !== null) continue;
      const owners = owner ? bookmarks : legacyOwners(storage, bookmarks);
      const record = owners.find((record) => sameOwner(record, file));
      // An unscoped position without a bookmark is usable only for a unique claim.
      if (!owner && !record && (owners.length || !uniquePath)) continue;
      const readAt = record?.readAt ?? 0;
      matching.push({ position, sizeBytes, modifiedAt, readAt, chapter: record?.chapter });
      latestReadAt = Math.max(latestReadAt, readAt);
    }
    return matching.length ? [{ ...file, positions: matching, latestReadAt }] : [];
  })
    .sort((left, right) => right.latestReadAt - left.latestReadAt)
    .slice(0, MAX_FILE_CHECKS);
}

export function verifiedRecentReading(
  candidates: readonly ReadingCandidate[], fingerprints: readonly (LocalFileFingerprint | null)[],
  limit = 5,
): RecentReadingItem[] {
  const verified: Array<{ file: RecentReadingItem; readAt: number }> = [];
  for (const [index, item] of candidates.entries()) {
    const fingerprint = fingerprints[index];
    if (!fingerprint) continue;
    const location = item.positions.find((candidate) => exactFingerprint(candidate, fingerprint));
    if (!location) continue;
    const { positions: _positions, latestReadAt: _latestReadAt, ...file } = item;
    verified.push({ file: { ...file, sizeBytes: fingerprint.sizeBytes, modifiedAt: fingerprint.modifiedAt,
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
