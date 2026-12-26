import { invoke } from "@tauri-apps/api/core";
import { isTauriRuntime } from "@/shared/runtime";
import { prepareLocalViewer, closeLocalViewer, localViewerPageUrl } from "@/infrastructure/media/local-viewer-service";
import { sourceEndpointRevision } from "@/domain/exact-source-work";
import type { ComicWork } from "@/domain/comic-reader";
import { throwIfAborted } from "@/shared/abort-signals";
import type { MangaReaderChapter } from "@/domain/manga";
import type { ResourceItem } from "@/domain/resource";
import type { SourceConfig } from "@/domain/source";
import type { LocalDownloadTask } from "@/domain/local-download";
import { createSourceProvider } from "../sources/create-source-provider";
import { withRequestTimeout } from "../metadata/abortable-request";

export interface ComicBook { work: ComicWork; chapters: ResourceItem[] }
export interface PageImage { url: string; width: number; height: number; speed?: number; release(): void }

export function comicConfig(configs: readonly SourceConfig[], work: ComicWork) {
  const config = configs.find((c) => c.enabled && c.id === work.configId && sourceEndpointRevision(c) === work.revision);
  if (!config) throw new Error("漫画来源已关闭或变更，请重新选择。");
  return config;
}

export async function loadComic(configs: SourceConfig[], work: ComicWork, signal?: AbortSignal): Promise<ComicBook> {
  const provider = createSourceProvider(comicConfig(configs, work));
  const chapters = (await provider.listResources(work.itemId, signal)).filter((r) =>
    r.sourceId === provider.id && r.sourceItemId === work.itemId && r.metadata.downloadMode === "manga_cbz");
  if (!chapters.length) throw new Error("这个版本暂无可阅读章节");
  return { work, chapters };
}

export async function comicPages(configs: SourceConfig[], work: ComicWork, chapter: ResourceItem, signal: AbortSignal): Promise<MangaReaderChapter> {
  throwIfAborted(signal);
  const provider = createSourceProvider(comicConfig(configs, work), [chapter]);
  if (provider.id !== chapter.sourceId || work.itemId !== chapter.sourceItemId || chapter.metadata.downloadMode !== "manga_cbz") {
    throw new Error("章节与来源不匹配，请刷新目录");
  }
  if (provider.openMangaChapter) return provider.openMangaChapter(chapter.id, signal);
  if (!provider.prepareMangaDownload) throw new Error("该来源暂不支持在线阅读");
  const descriptor = await provider.prepareMangaDownload(chapter.id, signal);
  throwIfAborted(signal);
  if (!descriptor.imageUrls.length) throw new Error("来源没有返回可阅读的页面");
  return {
    pageCount: descriptor.imageUrls.length,
    referer: descriptor.referer,
    pageUrl: async (page) => descriptor.imageUrls[page - 1],
  };
}

async function dimensions(url: string, release: () => void): Promise<PageImage> {
  const img = new Image();
  img.src = url;
  try {
    await img.decode();
    if (!img.naturalWidth || !img.naturalHeight) throw new Error();
    return { url, width: img.naturalWidth, height: img.naturalHeight, release };
  } catch { release(); throw new Error("这页无法解码，请重试或更换来源。"); }
}

// Keep page URLs in memory only. Timing excludes catalogue queries and decoding.
export async function onlineImage(chapter: MangaReaderChapter, page: number, signal: AbortSignal): Promise<PageImage> {
  throwIfAborted(signal);
  if (!Number.isInteger(page) || page < 1 || page > chapter.pageCount) throw new Error("这个版本没有第 " + page + " 页");
  const url = await chapter.pageUrl(page, signal);
  if (!url) throw new Error("这个版本没有第 " + page + " 页");
  if (signal.aborted) throw signal.reason;
  const start = performance.now();
  const bytes = isTauriRuntime()
    ? await invoke<ArrayBuffer>("read_manga_page", { url, referer: chapter.referer ?? null, pageNumber: page })
    : await withRequestTimeout(30000, signal, async (current) => {
      const response = await fetch(url, { signal: current, cache: "no-store", credentials: "omit" });
      if (!response.ok) throw new Error("读取第 " + page + " 页失败，HTTP " + response.status);
      return response.arrayBuffer();
    });
  if (signal.aborted) throw signal.reason;
  if (!bytes.byteLength || bytes.byteLength > 50 * 1024 * 1024) throw new Error("图片为空或大于 50 MB");
  const speed = bytes.byteLength * 1000 / Math.max(1, performance.now() - start);
  const objectUrl = URL.createObjectURL(new Blob([bytes]));
  return { ...await dimensions(objectUrl, () => URL.revokeObjectURL(objectUrl)), speed };
}

export async function localImage(task: LocalDownloadTask, owned: string | undefined, page: number, signal: AbortSignal) {
  if (task.stage !== "completed" || task.kind !== "manga" || owned !== task.outputPath) throw new Error("本地漫画已失效");
  const session = await prepareLocalViewer({ kind: "comic", title: task.title, path: owned, allowedRoot: task.directory }, { signal });
  const release = () => { void closeLocalViewer(session.sessionId).catch(() => undefined); };
  if (page > (session.pageCount ?? 0) || task.contentFingerprint && task.contentFingerprint.contentSha256 !== session.contentSha256) {
    release(); throw new Error("本地文件已变化或缺少该页");
  }
  return dimensions(localViewerPageUrl(session.sessionId, page - 1), release);
}
