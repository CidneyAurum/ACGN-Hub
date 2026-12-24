import type { DownloadTask } from "./download";
import { getCompletedDownloadOutputs } from "./download-output";
import type { LocalDownloadTask } from "./local-download";
import type { EpubDocument } from "./novel-reader";

export type LocalViewerKind = "comic" | "video" | "text";
export interface LocalFileMetadata { sizeBytes: number; modifiedAt: string }
export interface LocalFileFingerprint extends LocalFileMetadata { contentSha256: string }
type ReadingMoveStamp = LocalFileMetadata & { contentSha256?: string };
export interface ReadingMoveFingerprint { before: ReadingMoveStamp; after: ReadingMoveStamp }
export interface ViewerProgressOwner { collection: "local" | "engine"; id: string }

export interface LocalViewerTarget {
  path: string;
  allowedRoot: string;
  title: string;
  kind: LocalViewerKind;
}

export interface LocalViewerSession extends LocalFileFingerprint {
  sessionId: string;
  kind: LocalViewerKind;
  title: string;
  pageCount?: number;
  text?: string;
  epub?: EpubDocument;
}

const MAX_RESUME_PATH_LENGTH = 32_768;
const MAX_RESUME_TIMESTAMP_LENGTH = 128;
// JSON string escapes use at most six characters per UTF-16 code unit.
const MAX_RESUME_QUERY_LENGTH = (MAX_RESUME_PATH_LENGTH + MAX_RESUME_TIMESTAMP_LENGTH) * 6 + 128;
const RESUME_UNAVAILABLE = "此续读入口已失效，请返回首页重新核对。";
const RESUME_CONTROL_CHARACTER = /\p{Cc}/u;

export function getLocalViewerKind(path: string): LocalViewerKind | undefined {
  if (/\.(?:cbz|zip)$/i.test(path)) return "comic";
  if (/\.(?:txt|epub)$/i.test(path)) return "text";
  if (/\.(?:mp4|mkv|webm|m4v|mov|avi|ts)$/i.test(path)) return "video";
  return undefined;
}

export function isLocalFileHash(value: unknown): value is string {
  return typeof value === "string" && value.length === 64 && /^[0-9a-f]+$/.test(value);
}

export function sameLocalFileFingerprint(left: LocalFileFingerprint, right: LocalFileFingerprint): boolean {
  return left.sizeBytes === right.sizeBytes && left.modifiedAt === right.modifiedAt && left.contentSha256 === right.contentSha256;
}

export function encodeLocalViewerResumeExpectation(
  path: string, fingerprint: LocalFileFingerprint & { kind: "comic" | "text" },
): string {
  return JSON.stringify([path, fingerprint.kind, fingerprint.sizeBytes, fingerprint.modifiedAt, fingerprint.contentSha256]);
}

/** The query records an expectation. Only the current task can authorize a file. */
export function parseLocalViewerResumeExpectation(query: unknown): (LocalFileFingerprint & { path: string; kind: "comic" | "text" }) | undefined {
  if (query === undefined) return undefined;
  if (typeof query !== "string" || !query || query.length > MAX_RESUME_QUERY_LENGTH) throw new Error(RESUME_UNAVAILABLE);
  let value: unknown;
  try { value = JSON.parse(query); }
  catch { throw new Error(RESUME_UNAVAILABLE); }
  if (!Array.isArray(value) || value.length !== 5) throw new Error(RESUME_UNAVAILABLE);
  const [path, kind, sizeBytes, modifiedAt, contentSha256] = value;
  if (typeof path !== "string" || !path.trim() || path.length > MAX_RESUME_PATH_LENGTH || path.includes("\0") ||
      (kind !== "comic" && kind !== "text") || getLocalViewerKind(path) !== kind ||
      typeof sizeBytes !== "number" || !Number.isSafeInteger(sizeBytes) || sizeBytes <= 0 ||
      typeof modifiedAt !== "string" || !modifiedAt.trim() || modifiedAt.length > MAX_RESUME_TIMESTAMP_LENGTH || RESUME_CONTROL_CHARACTER.test(modifiedAt) ||
      !isLocalFileHash(contentSha256)) {
    throw new Error(RESUME_UNAVAILABLE);
  }
  return { path, kind, sizeBytes, modifiedAt, contentSha256 };
}

/** Routes identify a task; only its current, registered output can grant a path. */
export function resolveLocalViewerTarget(input: {
  collection: unknown;
  id: unknown;
  file?: unknown;
  localTasks: readonly LocalDownloadTask[];
  engineTasks: readonly DownloadTask[];
  ownedLocalOutput: (id: string) => string | undefined;
  configuredRoots: readonly string[];
}): LocalViewerTarget {
  if (typeof input.id !== "string" || !input.id || !["local", "engine"].includes(String(input.collection))) {
    throw new Error("观看入口无效，请从已完成的下载记录打开。");
  }
  let path: string;
  let allowedRoot: string;
  let title: string;
  if (input.collection === "local") {
    if (input.file !== undefined && input.file !== null) throw new Error("本地生成任务不接受额外的文件路径，请重新从下载记录打开。");
    const task = input.localTasks.find((item) => item.id === input.id);
    if (!task || task.stage !== "completed") throw new Error("该任务尚未完成，或下载记录已被移除。");
    const owned = input.ownedLocalOutput(task.id);
    if (!owned || owned !== task.outputPath) throw new Error("此任务已不再拥有该成品，请从当前下载记录打开。");
    path = owned; allowedRoot = task.directory; title = task.title;
  } else if (input.collection === "engine") {
    const task = input.engineTasks.find((item) => item.id === input.id);
    if (!task || task.state !== "completed") throw new Error("该任务尚未完成，或下载记录已被移除。");
    const choices = getCompletedDownloadOutputs(task, input.configuredRoots);
    if (input.file !== undefined && input.file !== null && typeof input.file !== "string") throw new Error("文件选择无效，请重新从下载记录打开。");
    const selected = typeof input.file === "string" ? choices.find((item) => item.path === input.file)
      : choices.length === 1 ? choices[0] : undefined;
    if (!selected) throw new Error(choices.length > 1 ? "请在下载中心选择一个已完成的文件后打开。" : "此文件不在该任务当前登记的成品中，请重新从下载记录打开。");
    path = selected.path; allowedRoot = selected.allowedRoot; title = selected.label;
  } else {
    throw new Error("观看入口无效，请从已完成的下载记录打开。");
  }
  const kind = getLocalViewerKind(path);
  if (!kind) throw new Error("此格式暂不支持应用内观看，请使用系统默认程序打开。");
  return { path, allowedRoot, title, kind };
}

export interface ViewerProgressStorage { getItem(key: string): string | null; setItem(key: string, value: string): void }
export const LEGACY_VIEWER_PROGRESS_PREFIX = "acgn-hub.viewer-progress.v1:";
export const LOCAL_VIEWER_PROGRESS_PREFIX = "acgn-hub.viewer-progress.v2:";
export type NovelReadingAnchor = { edge: "start" | "end" } | { block: number; offset: number };

/** A replaced file must never inherit another file's reading position. */
export function localViewerProgressKey(path: string, session: LocalFileFingerprint & { kind: LocalViewerKind }, owner?: ViewerProgressOwner): string {
  const identity = [path, session.kind, session.sizeBytes, session.modifiedAt, session.contentSha256];
  return LOCAL_VIEWER_PROGRESS_PREFIX + JSON.stringify(owner ? [...identity, owner.collection, owner.id] : identity);
}

export function parseLocalViewerProgress(raw: string | null): { position: number; anchor?: NovelReadingAnchor } | undefined {
  try {
    if (raw === null) return undefined;
    const value: unknown = JSON.parse(raw);
    if (typeof value === "number") return Number.isFinite(value) && value >= 0 ? { position: value } : undefined;
    if (!value || typeof value !== "object" || Array.isArray(value)) return;
    const { position, anchor } = value as { position?: unknown; anchor?: unknown };
    if (typeof position !== "number" || !Number.isFinite(position) || position < 0 || position > 1) return;
    if (!anchor || typeof anchor !== "object" || Array.isArray(anchor)) return { position };
    const { edge, block, offset } = anchor as { edge?: unknown; block?: unknown; offset?: unknown };
    if (edge === "start" || edge === "end") return { position, anchor: { edge } };
    if (typeof block === "number" && Number.isSafeInteger(block) && block >= 0 &&
      typeof offset === "number" && Number.isFinite(offset) && offset >= 0 && offset <= 1) return { position, anchor: { block, offset } };
    return { position };
  } catch { return undefined; }
}

export function readLocalViewerProgress(storage: ViewerProgressStorage, key: string): number | undefined {
  try { return parseLocalViewerProgress(storage.getItem(key))?.position; }
  catch { return undefined; }
}

export function writeLocalViewerProgress(storage: ViewerProgressStorage, key: string, value: number, anchor?: NovelReadingAnchor): boolean {
  if (!key || !Number.isFinite(value) || value < 0 || (anchor && value > 1)) return false;
  try { storage.setItem(key, JSON.stringify(anchor ? { position: value, anchor } : value)); return true; }
  catch { return false; }
}

export function clampComicPage(value: number, pageCount: number): number {
  if (!Number.isSafeInteger(pageCount) || pageCount < 1) return 0;
  return Math.min(pageCount - 1, Math.max(0, Number.isFinite(value) ? Math.floor(value) : 0));
}

/** Bound decoded images to the current page and its two neighbours. */
export function comicPageWindow(center: number, pageCount: number): number[] {
  if (!Number.isSafeInteger(pageCount) || pageCount < 1) return [];
  const current = clampComicPage(center, pageCount);
  return [current - 1, current, current + 1].filter((index) => index >= 0 && index < pageCount);
}

export function clampVideoPosition(value: number | undefined, duration: number): number | undefined {
  if (value === undefined || !Number.isFinite(value) || value < 0 || !Number.isFinite(duration) || duration <= 0) return undefined;
  return Math.min(value, Math.max(0, duration - 0.1));
}
