import { onScopeDispose, ref } from "vue";
import { defineStore } from "pinia";
import type { Media } from "@/domain/media";

interface CollectionGroupLink {
  primaryId: string;
  sourceId: string;
}

const key = "acgn-hub.collection-groups.v1";

export function isCatalogueCollectionWork(media: Media): boolean {
  return /^(?:bangumi:[1-9]\d*|vndb:v[1-9]\d*)$/.test(media.id);
}

function isGroupLink(value: unknown): value is CollectionGroupLink {
  if (!value || typeof value !== "object") return false;
  const item = value as Partial<CollectionGroupLink>;
  return typeof item.primaryId === "string" && /^(?:bangumi:[1-9]\d*|vndb:v[1-9]\d*)$/.test(item.primaryId) &&
    typeof item.sourceId === "string" && item.sourceId.startsWith("source:") && item.sourceId.length > 7;
}

function readLinks(): CollectionGroupLink[] {
  const value: unknown = JSON.parse(localStorage.getItem(key) ?? "[]");
  if (!Array.isArray(value) || !value.every(isGroupLink) || new Set(value.map(({ sourceId }) => sourceId)).size !== value.length) {
    throw new Error("收藏归并记录无法读取，原记录已保留。");
  }
  return value;
}

export const useCollectionGroupsStore = defineStore("collection-groups", () => {
  const links = ref<CollectionGroupLink[]>([]);
  const error = ref("");

  function reload(): void {
    try { links.value = readLinks(); error.value = ""; }
    catch { links.value = []; error.value = "收藏归并记录无法读取，原记录已保留。"; }
  }

  function onStorage(event: StorageEvent): void {
    if ((event.key === key || event.key === null) && event.storageArea === localStorage) reload();
  }

  if (typeof window !== "undefined") {
    reload();
    window.addEventListener("storage", onStorage);
    onScopeDispose(() => window.removeEventListener("storage", onStorage));
  }

  function activeLinks(items: readonly Media[]): CollectionGroupLink[] {
    const byId = new Map(items.map((item) => [item.id, item]));
    return links.value.filter(({ primaryId, sourceId }) => {
      const primary = byId.get(primaryId);
      const source = byId.get(sourceId);
      return !!primary && !!source && primary.type === source.type;
    });
  }

  function persist(next: CollectionGroupLink[]): void {
    localStorage.setItem(key, JSON.stringify(next));
    links.value = next;
    error.value = "";
  }

  function merge(primary: Media, source: Media, collection: readonly Media[]): void {
    if (!isCatalogueCollectionWork(primary) || !source.id.startsWith("source:") || primary.type !== source.type ||
      !collection.some((item) => item.id === primary.id && item.type === primary.type) ||
      !collection.some((item) => item.id === source.id && item.type === source.type)) {
      throw new Error("请选择已收藏且分类一致的作品资料和来源作品。");
    }
    const current = readLinks();
    if (current.some(({ sourceId }) => sourceId === source.id)) throw new Error("该来源收藏已归并，请先解除原归并。");
    persist([...current, { primaryId: primary.id, sourceId: source.id }]);
  }

  function split(primaryId: string, sourceId: string): void {
    const current = readLinks();
    persist(current.filter((item) => item.primaryId !== primaryId || item.sourceId !== sourceId));
  }

  return { error, activeLinks, merge, split };
});
