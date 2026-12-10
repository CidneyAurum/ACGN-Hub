import { computed, onScopeDispose, ref } from "vue";
import { defineStore } from "pinia";
import type { Media } from "@/domain/media";
import { planLibraryRestore } from "@/domain/profile-backup";
import { canReuseLegacySourceMedia } from "@/domain/exact-source-work";
import type { MediaLibraryRepository } from "@/application/library-ports";
import { createMediaLibraryRepository } from "@/infrastructure/library/create-media-library-repository";
import { notifyRepositoryChange, watchRepositoryChanges, withRepositoryWriteLock } from "@/shared/repository-changes";

export const useMediaLibraryStore = defineStore("media-library", () => {
  const items = ref<Media[]>([]);
  const loading = ref(false);
  const error = ref("");
  let repository: MediaLibraryRepository | undefined;
  let operations: Promise<unknown> = Promise.resolve();
  let refreshing: Promise<void> | undefined;
  let reloadRequested = false;
  let started = false;

  const sortedItems = computed(() => [...items.value].sort((a, b) => a.title.localeCompare(b.title)));

  function enqueue<T>(action: () => Promise<T>): Promise<T> {
    const pending = operations.then(action);
    operations = pending.catch(() => undefined);
    return pending;
  }

  function refresh(): Promise<void> {
    started = true;
    reloadRequested = true;
    if (refreshing) return refreshing;
    refreshing = enqueue(async () => {
      try {
        while (reloadRequested) {
          reloadRequested = false;
          try {
            repository ??= await withRepositoryWriteLock("library", createMediaLibraryRepository);
            const latest = await repository.list();
            if (reloadRequested) continue;
            items.value = latest;
            error.value = "";
          } catch (cause) {
            repository = undefined;
            if (!reloadRequested) error.value = cause instanceof Error ? cause.message : "本地作品库读取失败，请重试";
          }
        }
      } finally {
        refreshing = undefined;
        loading.value = false;
      }
    });
    loading.value = !repository;
    return refreshing;
  }

  function initialize(): Promise<void> {
    return refreshing ?? (repository ? Promise.resolve() : refresh());
  }

  async function writeMedia<T extends Media | undefined>(resolve: (repository: MediaLibraryRepository) => T | Promise<T>): Promise<T> {
    await initialize();
    return enqueue(() => withRepositoryWriteLock("library", async () => {
      if (!repository) throw new Error("本地作品库尚未初始化");
      const media = await resolve(repository);
      if (!media) return media;
      await repository.upsert(media);
      items.value = [media, ...items.value.filter((item) => item.id !== media.id)];
      notifyRepositoryChange("library");
      return media;
    }));
  }

  async function save(media: Media): Promise<void> {
    await writeMedia(() => media);
  }

  async function updateMedia(media: Media, change: (current: Media) => Media | undefined): Promise<void> {
    await writeMedia(async (current) => {
      const saved = (await current.list()).find((item) => item.id === media.id);
      return change(saved ?? media);
    });
  }

  async function restoreBackup(incoming: readonly Media[]) {
    await initialize();
    return enqueue(() => withRepositoryWriteLock("library", async () => {
      if (!repository) throw new Error("本地作品库尚未初始化");
      const current = await repository.list();
      const plan = planLibraryRestore(incoming, current);
      const saved: Media[] = [];
      try {
        for (const media of plan.additions) { await repository.upsert(media); saved.push(media); }
      } finally {
        items.value = [...saved, ...current];
        if (saved.length) notifyRepositoryChange("library");
      }
      return plan.summary;
    }));
  }

  function saveSourceSelection(media: Media): Promise<Media> {
    return writeMedia(async (current) => {
      const stored = await current.list();
      const previous = stored.find((item) => item.id === media.id) ?? stored.find((item) => canReuseLegacySourceMedia(item, media));
      if (!previous) return media;
      const tracking = previous.metadata.tracking;
      const legacy = previous.id !== media.id;
      return { ...media, id: previous.id, metadata: { ...media.metadata,
        ...(legacy ? { sourceConfigId: previous.metadata.sourceConfigId, sourceItemId: previous.metadata.sourceItemId } : {}),
        ...(tracking !== undefined ? { tracking } : {}) } };
    });
  }

  async function remove(mediaId: string): Promise<void> {
    await initialize();
    await enqueue(() => withRepositoryWriteLock("library", async () => {
      if (!repository) throw new Error("本地作品库尚未初始化");
      await repository.remove(mediaId);
      items.value = items.value.filter((item) => item.id !== mediaId);
      notifyRepositoryChange("library");
    }));
  }

  function isSaved(mediaId: string): boolean {
    return items.value.some((item) => item.id === mediaId);
  }

  onScopeDispose(watchRepositoryChanges("library", () => { if (started) void refresh(); }));

  return { items: sortedItems, loading, error, initialize, refresh, save, updateMedia, restoreBackup, saveSourceSelection, remove, isSaved };
});
