import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createPinia, setActivePinia } from "pinia";
import { useSourceConfigStore } from "@/stores/source-config";
import type { SourceConfig } from "@/domain/source";

const { repository, factory } = vi.hoisted(() => ({
  repository: { list: vi.fn(), upsert: vi.fn(), remove: vi.fn() }, factory: vi.fn(),
}));
vi.mock("@/infrastructure/database/create-source-config-repository", () => ({ createSourceConfigRepository: factory }));

describe("source configuration upgrades", () => {
  let rows: SourceConfig[];
  const config: SourceConfig = { id: "builtin:copymanga", type: "copymanga", name: "我的地址", url: "https://configured.example", token: "test-value", enabled: false, createdAt: "2026-01-01", updatedAt: "2026-01-01" };

  beforeEach(() => {
    setActivePinia(createPinia());
    const values = new Map<string, string>();
    const storage = { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => { values.set(key, value); } };
    vi.stubGlobal("localStorage", storage);
    vi.stubGlobal("window", { localStorage: storage });
    rows = [{ ...config }];
    repository.list.mockReset().mockImplementation(async () => rows);
    repository.upsert.mockReset().mockImplementation(async (item: SourceConfig) => { rows = [...rows.filter((row) => row.id !== item.id), item]; });
    repository.remove.mockReset().mockImplementation(async (id: string) => { rows = rows.filter((row) => row.id !== id); });
    factory.mockReset().mockResolvedValue(repository);
  });
  afterEach(() => vi.unstubAllGlobals());

  it("preserves addresses, credentials, disabled sources and removed presets on an upgrade", async () => {
    localStorage.setItem("acgn-hub.resource-source-migration.v14", "1");
    const store = useSourceConfigStore();
    await store.initialize();
    expect(store.configs.find((row) => row.id === config.id)).toEqual(config);
    expect(store.configs.filter((row) => row.id !== config.id).map((row) => row.id).sort()).toEqual(["builtin:mangabz", "builtin:public-video"]);
    expect(store.configs.every((row) => !row.enabled)).toBe(true);
    expect(repository.upsert).toHaveBeenCalledTimes(2);
    expect(repository.remove).not.toHaveBeenCalled();
  });

  it("adds optional presets for a first setup without overwriting an existing preset id", async () => {
    const store = useSourceConfigStore();
    await store.initialize();
    expect(store.configs.find((item) => item.id === config.id)).toEqual(config);
    expect(store.configs.length).toBeGreaterThan(1);
    expect(store.configs.every((item) => !item.enabled)).toBe(true);
    expect(store.configs.some((item) => ["weebcentral", "kuaikan"].includes(item.type))).toBe(false);
    expect(repository.remove).not.toHaveBeenCalled();
  });

  it("can retry an initialization whose repository failed to load", async () => {
    repository.list.mockRejectedValueOnce(new Error("database unavailable"));
    const store = useSourceConfigStore();
    await store.initialize();
    expect(store.error).toContain("database unavailable");
    await store.initialize();
    expect(store.error).toBe("");
    expect(store.configs.some((item) => item.id === config.id)).toBe(true);
    expect(factory).toHaveBeenCalledTimes(2);
  });

  it("does not seed SQLite presets over legacy source records awaiting import", async () => {
    rows = [];
    localStorage.setItem("acgn-hub.source-configs.v1", JSON.stringify([config]));
    const store = useSourceConfigStore();
    await store.initialize();
    expect(store.configs).toEqual([]);
    expect(repository.upsert).not.toHaveBeenCalled();
  });

  it("does not reinsert the new source after a user has removed it", async () => {
    localStorage.setItem("acgn-hub.resource-source-migration.v17", "1");
    await useSourceConfigStore().initialize();
    expect(repository.upsert).not.toHaveBeenCalled();
    expect(rows).toEqual([config]);
  });

  it("keeps an already configured MangaBZ provider on v16 without adding retired presets", async () => {
    localStorage.setItem("acgn-hub.resource-source-migration.v16", "1");
    const existing: SourceConfig = { ...config, id: "my:mangabz", type: "mangabz", name: "我的漫画源", url: "https://mangabz.com", enabled: true };
    rows.push(existing);
    const store = useSourceConfigStore();
    await store.initialize();
    expect(store.configs.find((item) => item.id === existing.id)).toEqual(existing);
    expect(store.configs.some((item) => item.id === "builtin:mangabz" || item.type === "public_video")).toBe(false);
    expect(store.configs.some((item) => ["weebcentral", "kuaikan"].includes(item.type))).toBe(false);
    expect(repository.upsert).not.toHaveBeenCalled();
  });

  it("offers only MangaBZ once to a pre-v17 install that has not configured it", async () => {
    localStorage.setItem("acgn-hub.resource-source-migration.v16", "1");
    const store = useSourceConfigStore();
    await store.initialize();
    expect(repository.upsert).toHaveBeenCalledOnce();
    expect(store.configs.find((item) => item.type === "mangabz")).toMatchObject({ id: "builtin:mangabz", enabled: false });
    expect(store.configs.some((item) => ["weebcentral", "kuaikan"].includes(item.type))).toBe(false);
  });

  it("v18 removes only retired source configurations and preserves other settings, media and download records", async () => {
    localStorage.setItem("acgn-hub.resource-source-migration.v17", "1");
    const manga: SourceConfig = { ...config, id: "custom:manga", type: "mangabz", name: "保留漫画源", url: "https://mangabz.com", enabled: true };
    const rss: SourceConfig = { ...config, id: "custom:rss", type: "rss", name: "保留订阅", url: "https://example.test/rss", token: "another-token" };
    rows.push(manga, rss,
      { ...config, id: "custom:weeb", type: "weebcentral", enabled: true },
      { ...config, id: "builtin:kuaikan", type: "kuaikan", enabled: false });
    const retained = ["acgn-hub.media-library.v1", "acgn-hub.resources.v1", "acgn-hub.download-tasks.v1", "acgn-hub.local-files.v1"];
    for (const key of retained) localStorage.setItem(key, JSON.stringify([{ id: key, path: "D:\\Library\\existing.cbz" }]));
    const originals = retained.map((key) => [key, localStorage.getItem(key)] as const);
    const store = useSourceConfigStore();
    await store.initialize();
    expect(repository.remove.mock.calls.map(([id]) => id).sort()).toEqual(["builtin:kuaikan", "custom:weeb"]);
    expect(repository.upsert).not.toHaveBeenCalled();
    expect(rows).toEqual([config, manga, rss]);
    expect(store.configs).toEqual(expect.arrayContaining([config, manga, rss]));
    expect(store.enabledConfigs).toEqual([manga]);
    expect(localStorage.getItem("acgn-hub.resource-source-migration.v18")).toBe("1");
    for (const [key, raw] of originals) expect(localStorage.getItem(key)).toBe(raw);
    await expect(store.save({ ...config, type: "weebcentral" })).rejects.toThrow("已撤下");
    await expect(store.save({ ...config, type: "kuaikan" })).rejects.toThrow("已撤下");
    expect(repository.upsert).not.toHaveBeenCalled();
  });

  it("does not restore removed MangaBZ from v17, including when retired sources are present", async () => {
    localStorage.setItem("acgn-hub.resource-source-migration.v17", "1");
    rows.push({ ...config, id: "old-weeb", type: "weebcentral" }, { ...config, id: "old-kuaikan", type: "kuaikan" });
    const store = useSourceConfigStore();
    await store.initialize();
    expect(rows).toEqual([config]);
    expect(store.configs).toEqual([config]);
    expect(repository.upsert).not.toHaveBeenCalled();
  });

  it("retries failed retirement without marking v18 complete or exposing retired rows", async () => {
    localStorage.setItem("acgn-hub.resource-source-migration.v17", "1");
    rows.push({ ...config, id: "old-kuaikan", type: "kuaikan", enabled: true });
    repository.remove.mockRejectedValueOnce(new Error("configuration database locked"));
    const store = useSourceConfigStore();
    await store.initialize();
    expect(store.error).toContain("locked");
    expect(store.configs).toEqual([config]);
    expect(store.enabledConfigs).toEqual([]);
    expect(localStorage.getItem("acgn-hub.resource-source-migration.v18")).toBeNull();
    await store.initialize();
    expect(store.error).toBe("");
    expect(rows).toEqual([config]);
    expect(localStorage.getItem("acgn-hub.resource-source-migration.v18")).toBe("1");
  });

  it("also retires stale configuration rows when the v18 marker already exists", async () => {
    localStorage.setItem("acgn-hub.resource-source-migration.v18", "1");
    rows.push({ ...config, id: "stale:weeb", type: "weebcentral" });
    await useSourceConfigStore().initialize();
    expect(rows).toEqual([config]);
    expect(repository.remove).toHaveBeenCalledWith("stale:weeb");
    expect(repository.upsert).not.toHaveBeenCalled();
  });

  it("revises the persisted connection on each real change without treating a name or health update as a new connection", async () => {
    localStorage.setItem("acgn-hub.resource-source-migration.v18", "1");
    const store = useSourceConfigStore();
    const secondWindow = useSourceConfigStore(createPinia());
    await Promise.all([store.initialize(), secondWindow.initialize()]);
    const current = () => rows.find(({ id }) => id === config.id)!;

    await store.patch(config, { name: "本次改名" });
    expect(current().connectionRevision).toBeUndefined(); // Existing configurations require no migration write.
    const revisions: string[] = [];
    for (const change of [
      { enabled: true },
      { enabled: false },
      { url: "https://configured.example/other" },
      { url: config.url },
      { token: "new-token" },
      { token: config.token },
      { type: "mangadex" as const },
      { type: config.type },
    ]) {
      await store.patch(current(), change);
      expect(current().connectionRevision).toEqual(expect.any(String));
      revisions.push(current().connectionRevision!);
    }
    expect(new Set(revisions).size).toBe(revisions.length);

    const staleConnectionRevision = secondWindow.configs[0]?.connectionRevision;
    expect(staleConnectionRevision).toBeUndefined();
    await secondWindow.patch(current(), { token: " test-value " });
    await secondWindow.recordHealth(current(), { ok: true, checkedAt: config.createdAt });
    expect(current().connectionRevision).toBe(revisions.at(-1));
    expect(current().token).toBe(config.token);

    await store.remove(config.id);
    await secondWindow.save(config);
    expect(current().connectionRevision).toEqual(expect.any(String));
    expect(revisions).not.toContain(current().connectionRevision);
  });

  it("merges unrelated fields but rejects edits to an address changed by another window", async () => {
    localStorage.setItem("acgn-hub.resource-source-migration.v18", "1");
    const first = useSourceConfigStore();
    const second = useSourceConfigStore(createPinia());
    await Promise.all([first.initialize(), second.initialize()]);
    const original = first.configs[0];
    const changed = await second.patch(original, { url: "https://configured.example/new", enabled: true });
    await expect(first.patch(original, { url: "https://configured.example/stale" })).rejects.toThrow("来源配置已更改");
    await expect(first.patch(original, { token: "wrong-endpoint-token" })).rejects.toThrow("来源配置已更改");
    await expect(first.patch(original, { name: "并发改名" })).resolves.toMatchObject({
      url: changed.url, enabled: true, name: "并发改名", connectionRevision: changed.connectionRevision, endpointRevision: changed.endpointRevision,
    });
    await expect(first.remove(original.id, original)).rejects.toThrow("来源配置已更改");
    await expect(first.save(original)).rejects.toThrow("已经配置");
    expect(rows[0]).toMatchObject({ url: changed.url, enabled: true, name: "并发改名", token: original.token });
  });

  it("rejects a late probe after an address round-trip or removal while preserving fresh edits", async () => {
    localStorage.setItem("acgn-hub.resource-source-migration.v18", "1");
    const first = useSourceConfigStore();
    const second = useSourceConfigStore(createPinia());
    await Promise.all([first.initialize(), second.initialize()]);
    const original = first.configs[0];
    const result = { ok: true, checkedAt: "2026-12-02T08:00:10Z" };
    const moved = await second.patch(original, { url: "https://configured.example/new" });
    const restored = await second.patch(moved, { url: original.url });
    expect(restored.endpointRevision).not.toBe(original.endpointRevision);
    await expect(first.recordHealth(original, result)).resolves.toBe(false);

    const renamed = await second.patch(restored, { enabled: true, name: "新来源名称" });
    expect(renamed.endpointRevision).toBe(restored.endpointRevision);
    await expect(first.recordHealth(restored, result, "2026-12-02T08:00:09Z")).resolves.toBe(true);
    await expect(first.recordHealth(restored, { ok: false, checkedAt: "2026-12-02T08:00:12Z" }, "2026-12-02T08:00:08Z")).resolves.toBe(false);
    expect(rows[0]).toMatchObject({ ...renamed, lastHealth: { ...result, startedAt: "2026-12-02T08:00:09Z" } });

    await second.remove(original.id);
    await expect(first.recordHealth(restored, result)).resolves.toBe(false);
    await expect(first.patch(restored, { enabled: false })).rejects.toThrow("来源配置已更改");
    expect(rows).toEqual([]);
  });
});
