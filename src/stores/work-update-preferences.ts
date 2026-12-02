import { defineStore } from "pinia";
import { computed, onScopeDispose, ref, shallowRef } from "vue";
import { workUpdateStorageKey } from "@/domain/work-updates";
import { newId } from "@/shared/runtime";

const storageKey = "acgn-hub.work-update-preferences.v1";
const readError = "追更暂停设置无法读取，原设置已保留。";
const writeError = "追更暂停设置无法保存，原设置已保留。";

interface WorkUpdatePreference {
  paused: boolean;
  revision: string;
}

function isPreference(value: unknown): value is WorkUpdatePreference {
  if (!value || typeof value !== "object") return false;
  const item = value as Partial<WorkUpdatePreference>;
  return typeof item.paused === "boolean" && typeof item.revision === "string" && !!item.revision.trim();
}

function loadPreferences(): Map<string, WorkUpdatePreference> {
  let entries: unknown;
  try { entries = JSON.parse(window.localStorage.getItem(storageKey) ?? "[]"); }
  catch { throw new Error(readError); }
  if (!Array.isArray(entries)) throw new Error(readError);
  const current = new Map<string, WorkUpdatePreference>();
  for (const entry of entries) {
    if (!Array.isArray(entry) || entry.length !== 2) throw new Error(readError);
    const [id, value] = entry;
    if (typeof id !== "string" || !id.trim() || current.has(id) || !isPreference(value)) throw new Error(readError);
    current.set(id, { paused: value.paused, revision: value.revision });
  }
  return current;
}

export const useWorkUpdatePreferencesStore = defineStore("work-update-preferences", () => {
  const preferences = shallowRef(new Map<string, WorkUpdatePreference>());
  const error = ref("");
  const readable = computed(() => error.value !== readError);

  function refresh(): void {
    try {
      preferences.value = loadPreferences();
      error.value = "";
    } catch {
      error.value = readError;
    }
  }

  function onStorage(event: StorageEvent): void {
    if ((event.key === storageKey || event.key === null) && event.storageArea === window.localStorage) refresh();
  }

  if (typeof window !== "undefined") {
    refresh();
    if (typeof window.addEventListener === "function") {
      window.addEventListener("storage", onStorage);
      onScopeDispose(() => window.removeEventListener("storage", onStorage));
    }
  }

  function isPaused(id: string): boolean {
    return preferences.value.get(id)?.paused ?? false;
  }

  function revision(id: string): string {
    return preferences.value.get(id)?.revision ?? "";
  }

  async function setPaused(id: string, paused: boolean): Promise<void> {
    if (!id.trim()) return;
    const commit = (): void => {
      const current = loadPreferences();
      preferences.value = current;
      error.value = "";
      if ((current.get(id)?.paused ?? false) !== paused) {
        // Resuming changes the revision so a scan started before a pause cannot commit late.
        const next = new Map(current);
        next.set(id, { paused, revision: newId() });
        window.localStorage.setItem(storageKey, JSON.stringify([...next]));
        preferences.value = next;
      }
    };
    try {
      const locks = window.navigator?.locks;
      if (locks) await locks.request(workUpdateStorageKey, commit);
      else commit();
    } catch (cause) {
      if (cause instanceof Error && cause.message === readError) error.value = readError;
      else if (readable.value) error.value = writeError;
      throw new Error(error.value);
    }
  }

  return { isPaused, revision, refresh, setPaused, readable, error };
});
