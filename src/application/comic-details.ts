import { useRouter } from "vue-router";
import { onBeforeUnmount } from "vue";
import { useSourceConfigStore } from "@/stores/source-config";
import { useMediaLibraryStore } from "@/stores/media-library";
import { useSearchSessionStore } from "@/stores/search-session";
import { exactSourceMediaId } from "@/domain/exact-source-work";
import { sourceDisplayNameIdentity } from "@/domain/source-display-name";
import { comicConfig, type ComicBook } from "@/infrastructure/manga/comic-pages";

/** Use the same source-scoped media identity as the main resource search. */
export function useComicDetails() {
  const router = useRouter(), sources = useSourceConfigStore();
  const library = useMediaLibraryStore(), session = useSearchSessionStore();
  let disposed = false;
  onBeforeUnmount(() => { disposed = true; });
  return async (book: ComicBook, current: () => boolean, keyword?: string, coverUrl?: string) => {
    const { work, chapters } = book;
    const config = comicConfig(sources.enabledConfigs, work);
    const provider = chapters[0].sourceId;
    const identity = await sourceDisplayNameIdentity(config, provider, work.itemId);
    if (disposed || !current()) return;
    const media = await sources.withCurrentConfigs(async (configs) => {
      if (disposed || !current()) return;
      const latest = comicConfig(configs, work);
      if (latest.connectionRevision !== config.connectionRevision) throw new Error("漫画来源已变更，请重新选择。");
      const id = exactSourceMediaId(config, work.itemId, identity);
      const cover = coverUrl || library.items.find((item) => item.id === id)?.coverUrl;
      return library.saveSourceSelection({
        id, ...(cover ? { coverUrl: cover } : {}), type: "manga", title: work.title, aliases: [work.title], externalIds: [],
        metadata: { sourceConfigId: config.id, sourceItemId: work.itemId, sourceEndpointRevision: work.revision, sourceDisplayName: identity,
          sourceProviderId: provider, sourceType: config.type, sourceTitle: work.title, sourceQuery: keyword || work.title },
      });
    });
    if (!media || disposed || !current()) return;
    session.remember([{ media, score: 100, reason: "exact" }]);
    await router.push("/media/" + encodeURIComponent(media.id));
  };
}
