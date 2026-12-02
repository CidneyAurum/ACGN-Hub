import { createPinia } from "pinia";
import { afterEach, expect, it, vi } from "vitest";
import { workUpdateStorageKey } from "@/domain/work-updates";
import { useWorkUpdatePreferencesStore } from "@/stores/work-update-preferences";

const storageKey = "acgn-hub.work-update-preferences.v1";
const first = "bangumi:573423";
const second = "bangumi:573424";

function installStorage(withLocks = true) {
  const data = new Map<string, string>();
  const storage = {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: vi.fn((key: string, value: string) => { data.set(key, value); }),
  };
  const listeners = new Set<(event: { key: string; storageArea: typeof storage }) => void>();
  let locked = Promise.resolve();
  const request = vi.fn((_name: string, commit: () => void) => {
    const next = locked.then(commit);
    locked = next.catch(() => undefined);
    return next;
  });
  vi.stubGlobal("window", {
    localStorage: storage, navigator: withLocks ? { locks: { request } } : {},
    addEventListener: (_type: string, listener: (event: { key: string; storageArea: typeof storage }) => void) => listeners.add(listener),
    removeEventListener: (_type: string, listener: (event: { key: string; storageArea: typeof storage }) => void) => listeners.delete(listener),
  });
  return {
    storage, request,
    notify: () => listeners.forEach((listener) => listener({ key: storageKey, storageArea: storage })),
  };
}

afterEach(() => { vi.unstubAllGlobals(); });

it("defaults to tracking without a revision, and keeps a new revision after resuming", async () => {
  const { storage } = installStorage(false);
  const store = useWorkUpdatePreferencesStore(createPinia());
  expect(store.isPaused(first)).toBe(false);
  expect(store.revision(first)).toBe("");
  await store.setPaused(first, false);
  expect(storage.getItem(storageKey)).toBeNull();

  await store.setPaused(first, true);
  const paused = store.revision(first);
  expect(paused).toBeTruthy();
  await store.setPaused(first, true);
  expect(store.revision(first)).toBe(paused);

  await store.setPaused(first, false);
  const reopened = useWorkUpdatePreferencesStore(createPinia());
  expect(reopened.isPaused(first)).toBe(false);
  expect(reopened.revision(first)).toBeTruthy();
  expect(reopened.revision(first)).not.toBe(paused);
});

it("serializes edits from two stores on the update lock and synchronizes both records", async () => {
  const { request, notify } = installStorage();
  const left = useWorkUpdatePreferencesStore(createPinia());
  const right = useWorkUpdatePreferencesStore(createPinia());
  await Promise.all([left.setPaused(first, true), right.setPaused(second, true)]);
  notify();
  expect(request.mock.calls.map(([lock]) => lock)).toEqual([workUpdateStorageKey, workUpdateStorageKey]);
  expect(left.isPaused(second)).toBe(true);
  expect(right.isPaused(first)).toBe(true);
  expect(left.revision(first)).toBe(right.revision(first));
});

it("preserves a known pause and the raw text when preferences cannot be read", async () => {
  const { storage, notify } = installStorage();
  const store = useWorkUpdatePreferencesStore(createPinia());
  await store.setPaused(first, true);
  const known = store.revision(first);
  const damaged = "broken preference journal";
  storage.setItem(storageKey, damaged);
  notify();
  expect(store.isPaused(first)).toBe(true);
  expect(store.revision(first)).toBe(known);
  expect(store.readable).toBe(false);
  expect(store.error).toContain("无法读取");
  await expect(store.setPaused(first, false)).rejects.toThrow("无法读取");
  expect(storage.getItem(storageKey)).toBe(damaged);
  expect(store.isPaused(first)).toBe(true);
});

it("retains the persisted state when a write fails and allows retrying", async () => {
  const { storage } = installStorage();
  const store = useWorkUpdatePreferencesStore(createPinia());
  await store.setPaused(first, true);
  const known = store.revision(first);
  storage.setItem.mockImplementationOnce(() => { throw new Error("quota"); });
  await expect(store.setPaused(first, false)).rejects.toThrow("无法保存");
  expect(store.isPaused(first)).toBe(true);
  expect(store.revision(first)).toBe(known);
  expect(store.readable).toBe(true);
  expect(store.error).toContain("无法保存");

  await store.setPaused(first, false);
  expect(store.isPaused(first)).toBe(false);
  expect(store.revision(first)).not.toBe(known);
  expect(store.error).toBe("");
});
