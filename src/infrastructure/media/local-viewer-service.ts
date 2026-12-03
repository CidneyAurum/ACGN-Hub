import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import { isLocalFileHash, type LocalFileFingerprint, type LocalFileMetadata, type LocalViewerSession, type LocalViewerTarget } from "@/domain/local-viewer";
import type { EpubDocument } from "@/domain/novel-reader";
import { isTauriRuntime } from "@/shared/runtime";

const SESSION_ID = /^[A-Fa-f0-9]{32}$/;

type MediaCheckTarget = Pick<LocalViewerTarget, "path" | "allowedRoot">;

/** Only the reader requests a content hash. Download existence checks stay metadata-only. */
export function checkLocalMediaFiles(targets: readonly MediaCheckTarget[]): Promise<Array<LocalFileMetadata | null> | undefined>;
export function checkLocalMediaFiles(targets: readonly MediaCheckTarget[], includeContent: true): Promise<Array<LocalFileFingerprint | null> | undefined>;
export async function checkLocalMediaFiles(
  targets: readonly MediaCheckTarget[], includeContent = false,
): Promise<Array<LocalFileMetadata | null> | undefined> {
  if (!isTauriRuntime()) return;
  try {
    const entries: Array<LocalFileMetadata | null> = [];
    for (let index = 0; index < targets.length; index += 40) {
      const chunk = targets.slice(index, index + 40).map(({ path, allowedRoot }) => ({ path, allowedRoot }));
      const result = await invoke<Array<LocalFileMetadata & Partial<LocalFileFingerprint> | null>>("check_local_media_files", {
        targets: chunk, ...(includeContent ? { includeContent } : {}),
      });
      if (!Array.isArray(result) || result.length !== chunk.length || result.some((item) =>
        item !== null && (!item || !Number.isSafeInteger(item.sizeBytes) || item.sizeBytes <= 0 ||
          typeof item.modifiedAt !== "string" || !item.modifiedAt || item.modifiedAt.length > 128 ||
          includeContent && !isLocalFileHash(item.contentSha256)))) return;
      entries.push(...result);
    }
    return entries;
  } catch { return; }
}

function sessionId(value: unknown): value is string { return typeof value === "string" && SESSION_ID.test(value); }

function parseEpub(value: unknown): EpubDocument | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "object" || Array.isArray(value)) throw new Error("EPUB 正文信息无效。");
  const book = value as Record<string, unknown>;
  if (!Array.isArray(book.blocks) || !book.blocks.length || book.blocks.length > 40_000
    || !Array.isArray(book.chapters) || book.chapters.length > 1_000
    || typeof book.imageCount !== "number" || !Number.isSafeInteger(book.imageCount) || book.imageCount < 0 || book.imageCount > 1_000) {
    throw new Error("EPUB 目录或插图信息无效。");
  }
  const imageCount = book.imageCount;
  let textLength = 0;
  const blocks = book.blocks.map((value): EpubDocument["blocks"][number] => {
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("EPUB 正文段落无效。");
    const block = value as Record<string, unknown>;
    const imageIndex = block.imageIndex;
    if (typeof block.text !== "string" || typeof block.heading !== "boolean"
      || imageIndex !== undefined && imageIndex !== null && (typeof imageIndex !== "number" || !Number.isSafeInteger(imageIndex) || imageIndex < 0 || imageIndex >= imageCount)
      || block.heading && imageIndex !== undefined && imageIndex !== null) throw new Error("EPUB 正文段落无效。");
    textLength += block.text.length;
    if (textLength > 20 * 1024 * 1024) throw new Error("EPUB 正文过大。");
    return { text: block.text, heading: block.heading, ...(typeof imageIndex === "number" ? { imageIndex } : {}) };
  });
  let previousIndex = -1;
  const chapters = book.chapters.map((value): EpubDocument["chapters"][number] => {
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("EPUB 章节无效。");
    const chapter = value as Record<string, unknown>;
    if (typeof chapter.title !== "string" || !chapter.title.trim() || chapter.title.length > 1_000
      || typeof chapter.blockIndex !== "number" || !Number.isSafeInteger(chapter.blockIndex)
      || chapter.blockIndex <= previousIndex || chapter.blockIndex >= blocks.length || !blocks[chapter.blockIndex].heading) throw new Error("EPUB 章节索引无效。");
    previousIndex = chapter.blockIndex;
    return { title: chapter.title, blockIndex: chapter.blockIndex };
  });
  return { blocks, chapters, imageCount };
}

function parseSession(value: unknown, expected: LocalViewerTarget["kind"]): LocalViewerSession {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("本地观看服务返回了无效的文件信息。");
  const item = value as Record<string, unknown>;
  const epub = item.kind === "text" ? parseEpub(item.epub) : undefined;
  if (!sessionId(item.sessionId) || item.kind !== expected || typeof item.title !== "string" || !item.title.trim()
    || typeof item.sizeBytes !== "number" || !Number.isSafeInteger(item.sizeBytes) || item.sizeBytes < 0
    || typeof item.modifiedAt !== "string" || !item.modifiedAt || item.modifiedAt.length > 128 || !isLocalFileHash(item.contentSha256)
    || (item.kind === "comic" && (typeof item.pageCount !== "number" || !Number.isSafeInteger(item.pageCount) || item.pageCount < 1))
    || (item.kind === "text" && typeof item.text !== "string" && !epub)) {
    throw new Error("本地观看服务返回了无效的文件信息，请重试。");
  }
  return {
    sessionId: item.sessionId, kind: expected, title: item.title,
    sizeBytes: item.sizeBytes, modifiedAt: item.modifiedAt, contentSha256: item.contentSha256,
    ...(item.kind === "comic" ? { pageCount: item.pageCount as number } : {}),
    ...(item.kind === "text" && typeof item.text === "string" ? { text: item.text } : {}),
    ...(epub ? { epub } : {}),
  };
}

export interface ViewerVerificationProgress { bytesRead: number; totalBytes: number }
interface ViewerPreparationOptions {
  signal?: AbortSignal;
  onVerification?: (progress: ViewerVerificationProgress) => void;
}

export async function prepareLocalViewer(target: LocalViewerTarget, options?: ViewerPreparationOptions): Promise<LocalViewerSession> {
  if (!isTauriRuntime()) throw new Error("应用内观看本地下载需要使用桌面版。");
  const signal = options?.signal;
  const cancelled = () => new DOMException("已取消本地文件校验", "AbortError");
  if (signal?.aborted) throw cancelled();
  const ipc = window.__TAURI_INTERNALS__ as { invoke?: unknown } | undefined;
  const tracked = options && typeof ipc?.invoke === "function";
  const requestId = tracked ? await invoke<string>("begin_local_viewer_preparation") : undefined;
  if (tracked && !sessionId(requestId)) throw new Error("无法开始本地文件校验");
  const stopNative = () => { if (requestId) void invoke("cancel_local_viewer_preparation", { requestId }).catch(() => undefined); };
  let timer: ReturnType<typeof setTimeout> | undefined;
  let finished = false;
  const pollProgress = async () => {
    try {
      const update = await invoke<ViewerVerificationProgress | null>("get_local_viewer_preparation_progress", { requestId });
      if (!finished && !signal?.aborted && update && Number.isSafeInteger(update.totalBytes) && update.totalBytes > 0 &&
          Number.isSafeInteger(update.bytesRead) && update.bytesRead >= 0 && update.bytesRead <= update.totalBytes) options?.onVerification?.(update);
    } catch { /* Progress is optional during normal reading. */ }
    finally { if (!finished && !signal?.aborted) timer = setTimeout(pollProgress, 220); }
  };
  signal?.addEventListener("abort", stopNative, { once: true });
  let raw: unknown;
  try {
    if (signal?.aborted) { stopNative(); throw cancelled(); }
    if (requestId && options?.onVerification) timer = setTimeout(pollProgress, 220);
    raw = await invoke<unknown>("prepare_local_viewer", { path: target.path, allowedRoot: target.allowedRoot, ...(requestId ? { requestId } : {}) });
    if (signal?.aborted) throw cancelled();
    return parseSession(raw, target.kind);
  }
  catch (cause) {
    const id = raw && typeof raw === "object" ? (raw as Record<string, unknown>).sessionId : undefined;
    if (sessionId(id)) await closeLocalViewer(id).catch(() => undefined);
    throw signal?.aborted ? cancelled() : cause;
  } finally {
    finished = true;
    if (timer) clearTimeout(timer);
    signal?.removeEventListener("abort", stopNative);
  }
}

export function closeLocalViewer(id: string): Promise<void> {
  if (!sessionId(id)) return Promise.reject(new Error("本地观看会话无效。"));
  return invoke<void>("close_local_viewer", { sessionId: id });
}

export function localViewerPageUrl(id: string, index: number): string {
  if (!sessionId(id) || !Number.isSafeInteger(index) || index < 0) throw new Error("漫画页码无效。");
  // Tauri encodes the entire filePath (including /). Convert only the opaque
  // token, then append protocol routing segments as real URL separators.
  return `${convertFileSrc(id, "acgn-local")}/page/${index}`;
}

export function localViewerVideoUrl(id: string): string {
  if (!sessionId(id)) throw new Error("本地观看会话无效。");
  return `${convertFileSrc(id, "acgn-local")}/video`;
}

export async function openLocalViewerWithSystem(target: LocalViewerTarget): Promise<void> {
  if (!isTauriRuntime()) throw new Error("打开本地文件需要使用桌面版。");
  await invoke("open_downloaded_media", { path: target.path, allowedRoot: target.allowedRoot, preferSystem: true });
}
