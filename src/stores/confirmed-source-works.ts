import { computed, onScopeDispose, ref } from "vue";
import { defineStore } from "pinia";
import type { SourceSearchResult } from "@/application/source-ports";
import {
  confirmedSourceMediaType, confirmedSourceWorkFields, confirmedSourceWorkKey, isConfirmedSourceWork, makeConfirmedSourceWork,
  matchesConfirmedSourceWork, type ConfirmedSourceWork,
} from "@/domain/confirmed-source-work";
import {
  parseConfirmedSourceBackup, planConfirmedSourceImport, serializeConfirmedSourceBackup,
} from "@/domain/confirmed-source-work-backup";
import { validDisplayName } from "@/domain/display-name-backup";
import { isHanTitleVariant } from "@/domain/han-title-variants";
import type { Media, MediaType } from "@/domain/media";
import { exactTitleKey } from "@/domain/media-titles";
import type { SourceConfig } from "@/domain/source";
import { repositoryStorageKeys, withRepositoryWriteLock } from "@/shared/repository-changes";
import { newId } from "@/shared/runtime";
import { useSourceConfigStore } from "./source-config";

const storageKey = repositoryStorageKeys["confirmed-source-works"];
type StoredBinding = ConfirmedSourceWork & { revision?: string };
const bindingSnapshot = (binding?: StoredBinding): string | null => binding ? JSON.stringify(binding) : null;

function readRecords(): StoredBinding[] {
  try {
    const data: unknown = JSON.parse(window.localStorage.getItem(storageKey) ?? "[]");
    if (!Array.isArray(data) || !data.every(isConfirmedSourceWork)) throw new Error("Invalid records");
    const unique = new Set(data.map(confirmedSourceWorkKey));
    if (unique.size !== data.length) throw new Error("Duplicate records");
    return data.map((binding) => ({ ...confirmedSourceWorkFields(binding),
      ...("revision" in binding && typeof binding.revision === "string" ? { revision: binding.revision } : {}) }));
  } catch (cause) {
    throw new Error("来源作品绑定无法读取，原记录已保留。", { cause });
  }
}

export const useConfirmedSourceWorksStore = defineStore("confirmed-source-works", () => {
  const records = ref<StoredBinding[]>([]);
  const error = ref("");
  const sources = useSourceConfigStore();
  const revisions = computed(() => new Map(records.value.map((binding) => [confirmedSourceWorkKey(binding), binding.revision ?? ""])));

  function refresh(): void {
    try {
      records.value = readRecords();
      error.value = "";
    } catch (cause) {
      records.value = [];
      error.value = cause instanceof Error ? cause.message : "来源作品绑定无法读取。";
    }
  }

  function storageChanged(event: StorageEvent): void {
    if ((event.key === storageKey || event.key === null) && event.storageArea === window.localStorage) refresh();
  }

  if (typeof window !== "undefined") {
    refresh();
    if (typeof window.addEventListener === "function") {
      window.addEventListener("storage", storageChanged);
      onScopeDispose(() => window.removeEventListener("storage", storageChanged));
    }
  }

  function persist(next: StoredBinding[]): void {
    try {
      window.localStorage.setItem(storageKey, JSON.stringify(next));
    } catch (cause) {
      throw new Error("来源作品绑定无法保存，原记录已保留。", { cause });
    }
    records.value = next;
    error.value = "";
  }

  function bindingSearchSnapshot(mediaId: string): ReadonlyMap<string, string> {
    const current = readRecords();
    records.value = current;
    error.value = "";
    return new Map(current.filter((binding) => binding.mediaId === mediaId)
      .map((binding) => [binding.configId, JSON.stringify(binding)]));
  }

  async function confirm(
    media: Media, config: SourceConfig, candidate: SourceSearchResult, isCurrent?: () => boolean, expectedSnapshot?: string | null,
  ): Promise<void> {
    const binding = makeConfirmedSourceWork(media, config, candidate);
    if (!binding) throw new Error("这个候选没有可绑定的来源作品 ID。");
    const matchesSlot = (item: ConfirmedSourceWork) => item.mediaId === binding.mediaId && item.configId === binding.configId;
    const expected = expectedSnapshot === undefined ? bindingSnapshot(records.value.find(matchesSlot)) : expectedSnapshot;
    await withRepositoryWriteLock("confirmed-source-works", () => sources.withCurrentConfigs((configs) => {
      const source = configs.find((item) => item.id === binding.configId);
      if ((isCurrent && !isCurrent()) || !source?.enabled || !matchesConfirmedSourceWork(binding, source) ||
        source.url !== config.url || source.token !== config.token || source.connectionRevision !== config.connectionRevision) {
        throw new Error("来源配置或检索结果已更改，请重新搜索后绑定。");
      }
      const current = readRecords();
      const latest = current.find(matchesSlot);
      const alreadyBound = latest && JSON.stringify(confirmedSourceWorkFields(latest)) === JSON.stringify(binding);
      if (bindingSnapshot(latest) !== expected && (expectedSnapshot !== undefined || !alreadyBound)) {
        records.value = current; error.value = "";
        throw new Error(expectedSnapshot === undefined ? "这条绑定已更改，请重新确认。" : "这条绑定已更改，请重新搜索后再确认。");
      }
      if (alreadyBound) { records.value = current; error.value = ""; return; }
      persist([...current.filter((item) => !matchesSlot(item)), { ...binding, revision: newId() }]);
    }));
  }

  function find(mediaId: string, config: SourceConfig): ConfirmedSourceWork | undefined {
    const binding = records.value.find((item) => item.mediaId === mediaId && matchesConfirmedSourceWork(item, config));
    return binding && confirmedSourceWorkFields(binding);
  }

  function list(mediaId: string): ConfirmedSourceWork[] {
    return records.value.filter((item) => item.mediaId === mediaId).map(confirmedSourceWorkFields);
  }

  function listAll(): ConfirmedSourceWork[] {
    return records.value.map(confirmedSourceWorkFields);
  }

  function revisionFor(binding: Pick<ConfirmedSourceWork, "mediaId" | "configId">): string {
    return revisions.value.get(confirmedSourceWorkKey(binding)) ?? "";
  }

  function titleAliases(media: Pick<Media, "id" | "type">, configs: readonly SourceConfig[]): string[] {
    const configById = new Map(configs.map((config) => [config.id, config]));
    const aliases = new Map<string, string>();
    for (const item of list(media.id)) {
      const config = configById.get(item.configId);
      const name = item.title.trim();
      if (confirmedSourceMediaType(item) !== media.type || !config ||
        !matchesConfirmedSourceWork(item, config) || !validDisplayName(name)) continue;
      const key = exactTitleKey(name);
      if (!aliases.has(key)) aliases.set(key, name);
    }
    return [...aliases.values()];
  }

  function hasTitleMatch(keyword: string, type: MediaType): boolean {
    const key = exactTitleKey(keyword);
    if (!key) return false;
    return records.value.some((item) => confirmedSourceMediaType(item) === type && validDisplayName(item.title.trim()) &&
      (exactTitleKey(item.title) === key || isHanTitleVariant(keyword, item.title)));
  }

  function matchingTitleAliases(keyword: string, type: MediaType, configs: readonly SourceConfig[]): Map<string, string[]> {
    const query = exactTitleKey(keyword);
    if (!query) return new Map();
    const configById = new Map(configs.map((config) => [config.id, config]));
    const matches = new Map<string, Map<string, string>>();
    const exact = new Set<string>();
    for (const item of records.value) {
      const name = item.title.trim();
      if (confirmedSourceMediaType(item) !== type || !validDisplayName(name)) continue;
      const title = exactTitleKey(name);
      if (title !== query && !isHanTitleVariant(keyword, name)) continue;
      const config = configById.get(item.configId);
      if (!config || !matchesConfirmedSourceWork(item, config)) continue;
      const aliases = matches.get(item.mediaId) ?? new Map<string, string>();
      if (!aliases.has(title)) aliases.set(title, name);
      matches.set(item.mediaId, aliases);
      if (title === query) exact.add(item.mediaId);
    }
    const ids = [...exact, ...[...matches.keys()].filter((id) => !exact.has(id))];
    return new Map(ids.map((id) => [id, [...matches.get(id)!.values()]]));
  }

  function readMatchingSnapshot(expected: ConfirmedSourceWork, expectedRevision: string): StoredBinding[] {
    const current = readRecords();
    records.value = current;
    error.value = "";
    const binding = current.find(({ mediaId, configId }) => mediaId === expected.mediaId && configId === expected.configId);
    if (!binding || (binding.revision ?? "") !== expectedRevision ||
      JSON.stringify(confirmedSourceWorkFields(binding)) !== JSON.stringify(confirmedSourceWorkFields(expected))) {
      throw new Error("这条绑定已更改，请重新确认。");
    }
    return current;
  }

  function verifySelection(expected: ConfirmedSourceWork, revision: string): Promise<void> {
    return withRepositoryWriteLock("confirmed-source-works", async () => { readMatchingSnapshot(expected, revision); });
  }

  function remove(expected: ConfirmedSourceWork, revision: string): Promise<void> {
    return withRepositoryWriteLock("confirmed-source-works", async () => {
      const current = readMatchingSnapshot(expected, revision);
      persist(current.filter(({ mediaId, configId }) => mediaId !== expected.mediaId || configId !== expected.configId));
    });
  }

  function exportBackup(): { text: string; count: number; omitted: number } {
    const bindings = readRecords();
    return { text: serializeConfirmedSourceBackup(bindings), count: bindings.length, omitted: 0 };
  }

  function previewBackup(text: string, configs: readonly SourceConfig[]) {
    return planConfirmedSourceImport(parseConfirmedSourceBackup(text), configs, readRecords()).summary;
  }

  async function importBackup(text: string) {
    const incoming = parseConfirmedSourceBackup(text);
    return withRepositoryWriteLock("confirmed-source-works", () => sources.withCurrentConfigs((configs) => {
      const current = readRecords();
      const { additions, summary } = planConfirmedSourceImport(incoming, configs, current);
      if (additions.length) persist([...current, ...additions.map((binding) => ({ ...binding, revision: newId() }))]);
      else { records.value = current; error.value = ""; }
      return summary;
    }));
  }

  return { confirm, find, list, listAll, bindingSearchSnapshot, revisionFor, verifySelection, titleAliases, hasTitleMatch, matchingTitleAliases, remove, error, refresh, exportBackup, previewBackup, importBackup };
});
