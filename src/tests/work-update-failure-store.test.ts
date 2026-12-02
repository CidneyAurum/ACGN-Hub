import { createPinia } from "pinia";
import { afterEach, expect, it, vi } from "vitest";
import type { ConfirmedSourceWork } from "@/domain/confirmed-source-work";
import { exportWorkUpdateBackup } from "@/domain/work-update-backup";
import { workUpdateKey } from "@/domain/work-updates";
import { useWorkUpdatesStore } from "@/stores/work-updates";

const snapshotKey = "acgn-hub.work-updates.v1";
const failureKey = "acgn-hub.work-update-failures.v1";
const sequenceKey = "acgn-hub.work-update-check-sequence.v1";
const binding: ConfirmedSourceWork = {
  mediaId: "bangumi:900001", configId: "source-a", configType: "lnovel", endpoint: "https://books.example.test/library",
  sourceItemId: "71", title: "目录作品",
};
const key = workUpdateKey(binding);
const checkedAt = "2026-12-01T10:00:00.000Z";
const volume = { id: "volume-a", title: "第一卷" };
const nextVolume = { id: "volume-b", title: "第二卷" };
const initialSnapshot = { checkedAt, seen: [volume.id], unread: [volume] };

function installStorage() {
  const data = new Map<string, string>();
  const storage = {
    getItem: (entry: string) => data.get(entry) ?? null,
    setItem: (entry: string, value: string) => { data.set(entry, value); },
    removeItem: vi.fn((entry: string) => { data.delete(entry); }),
  };
  const listeners = new Set<(event: { key: string; storageArea: typeof storage }) => void>();
  let locked: Promise<unknown> = Promise.resolve();
  const request = vi.fn((_name: string, _options: LockOptions, commit: () => Promise<boolean>) => {
    const next = locked.then(commit);
    locked = next.catch(() => undefined);
    return next;
  });
  vi.stubGlobal("window", {
    localStorage: storage, navigator: { locks: { request } },
    addEventListener: (_type: string, listener: (event: { key: string; storageArea: typeof storage }) => void) => listeners.add(listener),
    removeEventListener: (_type: string, listener: (event: { key: string; storageArea: typeof storage }) => void) => listeners.delete(listener),
  });
  return {
    storage, request,
    notify: (entry: string) => listeners.forEach((listener) => listener({ key: entry, storageArea: storage })),
  };
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function start(store: ReturnType<typeof useWorkUpdatesStore>): Promise<number> {
  const sequence = await store.beginCheck();
  expect(sequence).toBeGreaterThan(0);
  return sequence!;
}

it("marks and imports snapshots when the failure journal is corrupted", async () => {
  const { storage } = installStorage();
  storage.setItem(snapshotKey, JSON.stringify([[key, initialSnapshot]]));
  storage.setItem(failureKey, "broken failure journal");
  const store = useWorkUpdatesStore(createPinia());
  expect(store.find(key)).toEqual(initialSnapshot);
  expect(store.findFailure(key)).toBeUndefined();

  await store.markItemRead(key, volume.id);
  const marked = { ...initialSnapshot, unread: [] };
  expect(JSON.parse(storage.getItem(snapshotKey)!)).toEqual([[key, marked]]);
  const imported = { ...initialSnapshot, seen: [volume.id, nextVolume.id], unread: [volume, nextVolume] };
  const backup = exportWorkUpdateBackup(new Map([[key, imported]]), [binding]);
  expect(await store.importBackup(backup.text, async () => [binding])).toMatchObject({ added: 1 });
  expect(store.find(key)).toEqual({ ...imported, unread: [nextVolume] });
  expect(storage.getItem(failureKey)).toBe("broken failure journal");
  expect(store.error).toBe("");
});

it("hides an old failure after same-millisecond success even if cleanup cannot write", async () => {
  const { storage, notify } = installStorage();
  storage.setItem(snapshotKey, JSON.stringify([[key, initialSnapshot]]));
  vi.setSystemTime(new Date(checkedAt));
  const writer = useWorkUpdatesStore(createPinia());
  const reader = useWorkUpdatesStore(createPinia());

  expect(await writer.recordFailure(key, "网络失败\nhttps://user:password@books.example.test/library?token=private", await start(writer))).toBe(true);
  notify(failureKey);
  expect(reader.findFailure(key)).toEqual({
    message: "网络失败 https://books.example.test", failedAt: checkedAt, afterCheck: checkedAt,
  });
  storage.removeItem.mockImplementationOnce(() => { throw new Error("cleanup failed"); });
  expect(await writer.record(key, [volume, nextVolume], await start(writer))).toBe(true);
  notify(snapshotKey);
  expect(writer.find(key)?.checkedAt).toBe("2026-12-01T10:00:00.001Z");
  expect(reader.find(key)?.unread).toEqual([volume, nextVolume]);
  expect(writer.findFailure(key)).toBeUndefined();
  expect(reader.findFailure(key)).toBeUndefined();
  expect(storage.getItem(failureKey)).not.toBeNull();
  expect(writer.error).toBe("");
});

it("ignores a failure still queued on an older successful baseline", async () => {
  const { storage, request } = installStorage();
  const writer = useWorkUpdatesStore(createPinia());
  const reader = useWorkUpdatesStore(createPinia());
  let allowCommit!: (result: boolean) => void;
  const gate = new Promise<boolean>((resolve) => { allowCommit = resolve; });

  const older = await start(reader);
  const newer = await start(writer);
  const success = writer.record(key, [volume], newer, undefined, () => gate);
  const lateFailure = reader.recordFailure(key, "旧请求失败", older);
  allowCommit(true);
  expect(await success).toBe(true);
  expect(await lateFailure).toBe(false);
  expect(request.mock.calls.map(([name]) => name)).toEqual([sequenceKey, sequenceKey, snapshotKey, snapshotKey]);
  expect(reader.find(key)?.seen).toEqual([volume.id]);
  expect(reader.findFailure(key)).toBeUndefined();
  expect(storage.getItem(failureKey)).toBeNull();
});

it("keeps the last usable catalogue when a newer attempt fails before an older attempt returns", async () => {
  const { storage } = installStorage();
  storage.setItem(snapshotKey, JSON.stringify([[key, initialSnapshot]]));
  const writer = useWorkUpdatesStore(createPinia());
  const reader = useWorkUpdatesStore(createPinia());
  const older = await start(writer);
  const newer = await start(reader);
  expect(await reader.recordFailure(key, "刚才检查失败", newer)).toBe(true);
  const persisted = storage.getItem(failureKey);
  expect(await writer.record(key, [volume, nextVolume], older)).toBe(false);
  expect(writer.find(key)).toEqual(initialSnapshot);
  expect(writer.findFailure(key)?.message).toBe("刚才检查失败");
  expect(storage.getItem(failureKey)).toBe(persisted);
});

it("lets pending attempts finish in start order while retaining each source's own latest result", async () => {
  const { storage } = installStorage();
  storage.setItem(snapshotKey, JSON.stringify([[key, initialSnapshot]]));
  const writer = useWorkUpdatesStore(createPinia());
  const other = useWorkUpdatesStore(createPinia());
  const first = await start(writer);
  const second = await start(other);
  const cancelled = await start(other);
  const unrelated = await start(other);
  const stopped = new AbortController();
  stopped.abort();
  expect(await other.record(key, [volume], cancelled, stopped.signal)).toBe(false);
  const otherKey = workUpdateKey({ ...binding, sourceItemId: "72" });
  expect(await other.record(otherKey, [volume], unrelated)).toBe(true);
  expect(await writer.record(key, [volume, nextVolume], first)).toBe(true);
  const checked = writer.find(key);
  expect(await other.recordFailure(key, "最新检查失败", second)).toBe(true);
  expect(other.findFailure(key)?.afterCheck).toBe(checked?.checkedAt);
  expect(other.find(key)).toEqual(checked);
});

it("preserves successful order across a history import and recovers a missing allocator", async () => {
  const { storage } = installStorage();
  storage.setItem(snapshotKey, JSON.stringify([[key, initialSnapshot]]));
  const writer = useWorkUpdatesStore(createPinia());
  const older = await start(writer);
  const newer = await start(writer);
  expect(await writer.record(key, [volume, nextVolume], newer)).toBe(true);
  const importedVolume = { id: "volume-c", title: "第三卷" };
  const backup = exportWorkUpdateBackup(new Map([[key, { ...initialSnapshot, seen: [importedVolume.id], unread: [importedVolume] }]]), [binding]);
  expect(await writer.importBackup(backup.text, async () => [binding])).toMatchObject({ added: 1 });
  expect(writer.exportBackup([binding]).text).not.toContain("checkSequence");
  expect(await writer.recordFailure(key, "过期失败", older)).toBe(false);
  expect(await writer.record(key, [volume, { id: "obsolete", title: "过期卷" }], older)).toBe(false);
  expect(writer.find(key)?.seen).toEqual([volume.id, nextVolume.id, importedVolume.id]);
  storage.removeItem(sequenceKey);
  expect(await start(writer)).toBeGreaterThan(newer);
});
