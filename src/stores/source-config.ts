import { computed, onScopeDispose, ref } from "vue";
import { defineStore } from "pinia";
import { isRetiredSourceType, type SourceConfig } from "@/domain/source";
import type { SourceConfigRepository } from "@/application/source-config-ports";
import { createSourceConfigRepository } from "@/infrastructure/database/create-source-config-repository";
import { DEFAULT_RESOURCE_SOURCE_CONFIGS } from "@/infrastructure/sources/default-sources";
import { notifyRepositoryChange, watchRepositoryChanges, withRepositoryWriteLock } from "@/shared/repository-changes";
import { newId } from "@/shared/runtime";

const SOURCE_MIGRATION_KEY = "acgn-hub.resource-source-migration.v18";
type SourcePatch = Partial<Pick<SourceConfig, "name" | "url" | "token" | "enabled" | "type">>;
const editableFields = ["name", "url", "token", "enabled", "type"] as const;
const normalizedToken = (token?: string) => token?.trim() || undefined;

function sameEndpoint(left: SourceConfig, right: SourceConfig): boolean {
  return left.type === right.type && left.url === right.url && normalizedToken(left.token) === normalizedToken(right.token);
}

function revisedConfig(config: SourceConfig, previous?: SourceConfig): SourceConfig {
  const matchesEndpoint = previous && sameEndpoint(previous, config);
  return { ...config,
    token: normalizedToken(config.token),
    connectionRevision: matchesEndpoint && previous.enabled === config.enabled ? previous.connectionRevision : newId(),
    endpointRevision: matchesEndpoint ? previous.endpointRevision : newId(),
    lastHealth: matchesEndpoint ? previous.lastHealth : undefined,
  };
}

export const useSourceConfigStore = defineStore("source-config", () => {
  const configs = ref<SourceConfig[]>([]);
  const loading = ref(false);
  const error = ref("");
  let repository: SourceConfigRepository | undefined;
  let initializing: Promise<void> | undefined;
  let pendingOperation = Promise.resolve();

  const activeConfigs = computed(() => configs.value.filter((config) => !isRetiredSourceType(config.type)));
  const enabledConfigs = computed(() => activeConfigs.value.filter((config) => config.enabled));

  function serialize<T>(operation: () => Promise<T>): Promise<T> {
    const result = pendingOperation.then(operation);
    pendingOperation = result.then(() => undefined, () => undefined);
    return result;
  }

  async function initialize(): Promise<void> {
    if (initializing) return initializing;
    if (repository) return;
    loading.value = true;
    error.value = "";
    initializing = (async () => {
      try {
        repository = await withRepositoryWriteLock("sources", async () => {
          const created = await createSourceConfigRepository();
          configs.value = await created.list();
          await migrateResourceSources(created);
          return created;
        });
      } catch (cause) {
        repository = undefined;
        error.value = cause instanceof Error ? cause.message : "来源配置读取失败";
      } finally {
        loading.value = false;
        initializing = undefined;
      }
    })();
    return initializing;
  }

  async function refresh(): Promise<void> {
    const needsFreshRead = !!(repository || initializing);
    await initialize();
    const current = repository;
    if (!current || !needsFreshRead) return;
    await serialize(async () => {
      try {
        configs.value = await current.list();
        error.value = "";
      } catch (cause) {
        error.value = cause instanceof Error ? cause.message : "来源配置读取失败";
      }
    });
  }

  async function withCurrentConfigs<T>(action: (configs: readonly SourceConfig[]) => T): Promise<T> {
    await initialize();
    const current = repository;
    if (!current) throw new Error(error.value || "来源配置尚未初始化");
    return serialize(() => withRepositoryWriteLock("sources", async () =>
      action((await current.list()).filter((config) => !isRetiredSourceType(config.type)))));
  }

  async function migrateResourceSources(repository: SourceConfigRepository): Promise<void> {
    // Only these source configuration rows are retired. Collection items,
    // resource history, download records, media files and all other sources stay.
    // Clean on every initialization so stale legacy rows can never become active.
    for (const config of configs.value.filter((item) => isRetiredSourceType(item.type))) await repository.remove(config.id);
    configs.value = configs.value.filter((config) => !isRetiredSourceType(config.type));
    if (typeof window === "undefined") return;
    try {
      if (window.localStorage.getItem(SOURCE_MIGRATION_KEY) === "1") return;
      // Existing configuration belongs to the user. Upgrades must not reset
      // addresses, credentials, enablement, or reinsert a removed preset.
      const version16Complete = window.localStorage.getItem("acgn-hub.resource-source-migration.v16") === "1";
      const version17Complete = window.localStorage.getItem("acgn-hub.resource-source-migration.v17") === "1";
      const previouslyInitialized = Array.from({ length: 17 }, (_, index) => index + 1)
        .some((version) => window.localStorage.getItem(`acgn-hub.resource-source-migration.v${version}`) === "1");
      let hasLegacySources = false;
      try {
        const legacy: unknown = JSON.parse(window.localStorage.getItem("acgn-hub.source-configs.v1") ?? "[]");
        hasLegacySources = Array.isArray(legacy) && legacy.length > 0;
      } catch { hasLegacySources = true; }
      if (!previouslyInitialized && !hasLegacySources) {
        const existingIds = new Set(configs.value.map((config) => config.id));
        const existingUrls = new Set(configs.value.map((config) => config.url));
        for (const config of DEFAULT_RESOURCE_SOURCE_CONFIGS.filter((item) => !isRetiredSourceType(item.type))) {
          if (!existingIds.has(config.id) && !existingUrls.has(config.url)) await repository.upsert(revisedConfig(config));
        }
      } else if (previouslyInitialized && !hasLegacySources) {
        // v17 already offered MangaBZ. A v18 upgrade must not restore a preset
        // the user removed, while pre-v17 installs may receive that opt-in once.
        const newTypes = version17Complete ? [] : ["mangabz", ...(!version16Complete ? ["public_video"] : [])];
        for (const preset of DEFAULT_RESOURCE_SOURCE_CONFIGS.filter((config) => newTypes.includes(config.type))) {
          if (!configs.value.some((config) => config.id === preset.id || config.type === preset.type || config.url === preset.url)) {
            await repository.upsert(revisedConfig(preset));
          }
        }
      }
      configs.value = await repository.list();
      window.localStorage.setItem(SOURCE_MIGRATION_KEY, "1");
    } catch {
      // 来源迁移失败不能阻断用户手动配置来源。
    }
  }

  async function modify<T>(action: (current: SourceConfigRepository, latest: SourceConfig[]) => Promise<T>): Promise<T> {
    await initialize();
    const current = repository;
    if (!current) throw new Error("来源配置尚未初始化");
    return serialize(() => withRepositoryWriteLock("sources", async () => {
      const latest = await current.list();
      configs.value = latest;
      error.value = "";
      return action(current, latest);
    }));
  }

  async function storeConfig(repository: SourceConfigRepository, latest: SourceConfig[], next: SourceConfig): Promise<SourceConfig> {
    await repository.upsert(next);
    configs.value = [next, ...latest.filter(({ id }) => id !== next.id)];
    notifyRepositoryChange("sources");
    return next;
  }

  async function save(config: SourceConfig): Promise<SourceConfig> {
    if (isRetiredSourceType(config.type)) throw new Error("此来源已撤下，不能重新添加配置；已有文件和下载记录仍保留");
    return modify((current, latest) => {
      if (latest.some(({ id, url }) => id === config.id || url === config.url)) throw new Error("此来源已经配置，请刷新后编辑已有来源");
      return storeConfig(current, latest, revisedConfig(config));
    });
  }

  function patch(expected: SourceConfig, changes: SourcePatch): Promise<SourceConfig> {
    return modify(async (current, latest) => {
      const previous = latest.find(({ id }) => id === expected.id);
      const stale = "来源配置已更改，请核对后重试";
      if (!previous || previous.createdAt !== expected.createdAt || previous.type !== expected.type) throw new Error(stale);
      const value = (config: SourceConfig, field: keyof SourcePatch) => field === "token" ? normalizedToken(config.token) : config[field];
      const fields = editableFields.filter((field) => Object.prototype.hasOwnProperty.call(changes, field));
      const proposed = { ...previous, ...changes };
      const changed = fields.filter((field) => value(previous, field) !== value(proposed, field));
      if (!changed.length) return previous;
      if (changed.some((field) => value(previous, field) !== value(expected, field)) ||
        (changed.some((field) => field === "url" || field === "token" || field === "type") &&
          (previous.endpointRevision !== expected.endpointRevision || !sameEndpoint(previous, expected)))) throw new Error(stale);
      if (isRetiredSourceType(proposed.type)) throw new Error("此来源已撤下，不能修改配置");
      if (proposed.url !== previous.url && latest.some(({ id, url }) => id !== previous.id && url === proposed.url)) {
        throw new Error("该地址已经配置，请编辑已有来源");
      }
      return storeConfig(current, latest, revisedConfig({ ...proposed, updatedAt: new Date().toISOString() }, previous));
    });
  }

  function recordHealth(expected: SourceConfig, result: NonNullable<SourceConfig["lastHealth"]>, startedAt?: string): Promise<boolean> {
    return modify(async (current, latest) => {
      const previous = latest.find(({ id }) => id === expected.id);
      if (!previous || previous.createdAt !== expected.createdAt || previous.endpointRevision !== expected.endpointRevision ||
        !sameEndpoint(previous, expected)) return false;
      const previousCheck = previous.lastHealth?.startedAt ?? previous.lastHealth?.checkedAt;
      if (previousCheck && Date.parse(previousCheck) > Date.parse(startedAt ?? result.checkedAt)) return false;
      await storeConfig(current, latest, { ...previous, lastHealth: { ...result, ...(startedAt ? { startedAt } : {}) } });
      return true;
    });
  }

  function remove(id: string, expected?: SourceConfig): Promise<void> {
    return modify(async (current, latest) => {
      const previous = latest.find((item) => item.id === id);
      if (!previous) return;
      if (expected && (id !== expected.id || previous.createdAt !== expected.createdAt || previous.connectionRevision !== expected.connectionRevision ||
        !sameEndpoint(previous, expected) || previous.name !== expected.name || previous.enabled !== expected.enabled)) {
        throw new Error("来源配置已更改，请核对后重试");
      }
      await current.remove(id);
      configs.value = latest.filter((item) => item.id !== id);
      notifyRepositoryChange("sources");
    });
  }

  onScopeDispose(watchRepositoryChanges("sources", () => {
    if (repository || initializing || error.value) void refresh();
  }));

  return { configs: computed(() => [...activeConfigs.value].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))), enabledConfigs, loading, error, initialize, refresh, withCurrentConfigs, save, patch, recordHealth, remove };
});
