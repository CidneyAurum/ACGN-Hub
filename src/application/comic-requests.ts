import type { SourceConfig } from "@/domain/source";
import type { ResourceItem } from "@/domain/resource";
import type { MangaReaderChapter } from "@/domain/manga";
import type { ComicWork } from "@/domain/comic-reader";
import { throwIfAborted } from "@/shared/abort-signals";
import { useSourceConfigStore } from "@/stores/source-config";
import { findComics } from "@/infrastructure/manga/comic-catalogue";
import { comicConfig, comicPages, loadComic, onlineImage } from "@/infrastructure/manga/comic-pages";

function current(rows: readonly SourceConfig[], expected: SourceConfig): boolean {
  const saved = rows.find((row) => row.id === expected.id);
  return !!saved?.enabled && saved.type === expected.type && saved.url === expected.url &&
    saved.token === expected.token && saved.createdAt === expected.createdAt &&
    saved.connectionRevision === expected.connectionRevision && saved.endpointRevision === expected.endpointRevision;
}

/** A tab can miss storage events. Check the saved connection at each network boundary,
 * without keeping the source repository locked while the network responds. */
export function useComicRequests() {
  const sources = useSourceConfigStore();
  async function run<T>(config: SourceConfig, signal: AbortSignal, start: () => Promise<T>, release?: (value: T) => void) {
    function check(rows: readonly SourceConfig[]) {
      throwIfAborted(signal);
      if (!current(rows, config)) {
        void sources.refresh();
        throw new Error("漫画来源配置已更改，请刷新目录后重试。");
      }
    }
    const { request } = await sources.withCurrentConfigs((rows) => {
      check(rows);
      const request = start();
      void request.catch(() => undefined);
      return { request };
    });
    const result = await request;
    try {
      throwIfAborted(signal);
      await sources.withCurrentConfigs(check);
      throwIfAborted(signal);
      return result;
    } catch (error) {
      release?.(result);
      throw error;
    }
  }
  return {
    search(config: SourceConfig, keyword: string, signal: AbortSignal) {
      return run(config, signal, () => findComics(config, keyword, signal));
    },
    catalogue(work: ComicWork, signal: AbortSignal) {
      const config = comicConfig(sources.enabledConfigs, work);
      return run(config, signal, () => loadComic([config], work, signal));
    },
    chapter(work: ComicWork, item: ResourceItem, signal: AbortSignal) {
      const config = comicConfig(sources.enabledConfigs, work);
      return run(config, signal, () => comicPages([config], work, item, signal));
    },
    image(work: ComicWork, chapter: MangaReaderChapter, page: number, signal: AbortSignal) {
      const config = comicConfig(sources.enabledConfigs, work);
      return run(config, signal, () => onlineImage(chapter, page, signal), (image) => image.release());
    },
  };
}
