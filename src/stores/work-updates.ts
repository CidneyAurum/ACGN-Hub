import { onScopeDispose, ref, shallowRef } from "vue";
import { defineStore } from "pinia";
import { updateWorkSnapshot, workUpdateStorageKey as storageKey, type UnreadWorkUpdate, type WorkUpdateSnapshot } from "@/domain/work-updates";
import type { ConfirmedSourceWork } from "@/domain/confirmed-source-work";
import { exportWorkUpdateBackup, parseWorkUpdateBackup, planWorkUpdateImport } from "@/domain/work-update-backup";
import { abortableRequest } from "@/infrastructure/metadata/abortable-request";

const failureStorageKey = "acgn-hub.work-update-failures.v1";
const checkSequenceKey = "acgn-hub.work-update-check-sequence.v1";

export interface WorkUpdateFailure {
  message: string;
  failedAt: string;
  afterCheck: string | null;
}

interface WorkUpdateState {
  snapshots: Map<string, StoredSnapshot>;
  failures: Map<string, StoredFailure>;
}
type StoredSnapshot = WorkUpdateSnapshot & { checkSequence?: number };
type StoredFailure = WorkUpdateFailure & { checkSequence?: number };

function isCheckSequence(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

function isSnapshot(value: unknown): value is StoredSnapshot {
  if (!value || typeof value !== "object") return false;
  const snapshot = value as Partial<StoredSnapshot>;
  return isStoredTime(snapshot.checkedAt)
    && (snapshot.checkSequence === undefined || isCheckSequence(snapshot.checkSequence))
    && Array.isArray(snapshot.seen) && snapshot.seen.every((id) => typeof id === "string" && id.length > 0)
    && Array.isArray(snapshot.unread) && snapshot.unread.every((item) => item && typeof item.id === "string"
      && typeof item.title === "string");
}

function loadSnapshots(): Map<string, StoredSnapshot> {
  const data: unknown = JSON.parse(window.localStorage.getItem(storageKey) ?? "[]");
  if (!Array.isArray(data) || !data.every((entry) =>
    Array.isArray(entry) && typeof entry[0] === "string" && isSnapshot(entry[1]))) {
    throw new Error("追更记录格式无效，原记录已保留。");
  }
  return new Map(data);
}

function isStoredTime(value: unknown): value is string {
  return typeof value === "string" && Number.isFinite(Date.parse(value));
}

function failureMessage(message: string): string {
  return message.replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/https?:\/\/[^\s<>"'，。；、！？）】」]+/giu, (url) => {
      try { return new URL(url).origin; }
      catch { return "[网络地址]"; }
    })
    .trim().slice(0, 500) || "来源检查失败。";
}

function loadFailures(): Map<string, StoredFailure> {
  const failures = new Map<string, StoredFailure>();
  try {
    const data: unknown = JSON.parse(window.localStorage.getItem(failureStorageKey) ?? "[]");
    if (!Array.isArray(data)) return failures;
    for (const entry of data) {
      if (!Array.isArray(entry) || typeof entry[0] !== "string" || !entry[1] || typeof entry[1] !== "object") continue;
      const { message, failedAt, afterCheck, checkSequence } = entry[1] as Partial<StoredFailure>;
      if (typeof message !== "string" || !message.trim() || !isStoredTime(failedAt) ||
        (afterCheck !== null && !isStoredTime(afterCheck))) continue;
      failures.set(entry[0], { message: failureMessage(message), failedAt, afterCheck,
        ...(isCheckSequence(checkSequence) ? { checkSequence } : {}) });
    }
  } catch {
    // Optional failure details must not make successful checks or backups unreadable.
  }
  return failures;
}

function saveFailures(failures: ReadonlyMap<string, StoredFailure>): void {
  if (failures.size) window.localStorage.setItem(failureStorageKey, JSON.stringify([...failures]));
  else window.localStorage.removeItem(failureStorageKey);
}

function lastCommittedCheck({ snapshots, failures }: WorkUpdateState, key: string): number {
  return Math.max(snapshots.get(key)?.checkSequence ?? 0, failures.get(key)?.checkSequence ?? 0);
}

export const useWorkUpdatesStore = defineStore("work-updates", () => {
  const state = shallowRef<WorkUpdateState>({ snapshots: new Map(), failures: new Map() });
  const error = ref("");

  function refresh(): void {
    const failures = loadFailures();
    try {
      state.value = { snapshots: loadSnapshots(), failures };
      error.value = "";
    } catch {
      state.value = { snapshots: state.value.snapshots, failures };
      error.value = "追更记录无法读取，原记录已保留。";
    }
  }

  function onStorage(event: StorageEvent): void {
    if ((event.key === storageKey || event.key === failureStorageKey || event.key === null) &&
      event.storageArea === window.localStorage) refresh();
  }

  if (typeof window !== "undefined") {
    refresh();
    if (typeof window.addEventListener === "function") {
      window.addEventListener("storage", onStorage);
      onScopeDispose(() => window.removeEventListener("storage", onStorage));
    }
  }

  async function beginCheck(signal?: AbortSignal): Promise<number | undefined> {
    if (signal?.aborted) return;
    const reserve = () => {
      if (signal?.aborted) return;
      const stored = window.localStorage.getItem(checkSequenceKey);
      let last = 0;
      if (stored === null) {
        for (const entry of loadSnapshots().values()) last = Math.max(last, entry.checkSequence ?? 0);
        for (const entry of loadFailures().values()) last = Math.max(last, entry.checkSequence ?? 0);
      } else {
        last = Number(stored);
        if (!isCheckSequence(last)) throw new Error("Invalid check sequence");
      }
      const next = last + 1;
      if (!isCheckSequence(next)) throw new Error("Check sequence exhausted");
      window.localStorage.setItem(checkSequenceKey, String(next));
      return next;
    };
    try {
      const locks = window.navigator?.locks;
      // Ticket allocation must not wait behind a pending result write or block directory reads.
      return await (locks ? locks.request(checkSequenceKey, { signal }, reserve) : reserve());
    } catch {
      if (!signal?.aborted) error.value = "无法开始追更检查，原记录已保留。";
    }
  }

  async function commitStorage(
    update: (current: WorkUpdateState) => boolean, signal?: AbortSignal, canCommit?: () => Promise<boolean>,
  ): Promise<boolean> {
    if (signal?.aborted) return false;
    const commit = async (): Promise<boolean> => {
      if (canCommit && !await abortableRequest(canCommit, signal)) return false;
      if (signal?.aborted) return false;
      const current = { snapshots: loadSnapshots(), failures: loadFailures() };
      const committed = update(current);
      state.value = current;
      error.value = "";
      return committed;
    };
    try {
      const locks = window.navigator.locks;
      return await (locks ? locks.request(storageKey, { signal }, commit) : commit());
    } catch {
      if (signal?.aborted) return false;
      error.value = "追更记录无法保存，原记录已保留。";
      throw new Error(error.value);
    }
  }

  function write(
    update: (current: Map<string, StoredSnapshot>) => void | false, signal?: AbortSignal,
    canCommit?: () => Promise<boolean>,
  ): Promise<boolean> {
    return commitStorage(({ snapshots }) => {
      if (update(snapshots) === false) return false;
      window.localStorage.setItem(storageKey, JSON.stringify([...snapshots]));
      return true;
    }, signal, canCommit);
  }

  function record(key: string, resources: UnreadWorkUpdate[], sequence: number, signal?: AbortSignal, canCommit?: () => Promise<boolean>,
    onAdded?: (added: readonly UnreadWorkUpdate[]) => void): Promise<boolean> {
    return commitStorage((current) => {
      if (sequence <= lastCommittedCheck(current, key)) return false;
      const { snapshots, failures } = current;
      const previous = snapshots.get(key);
      const timestamp = Date.now();
      const checkedAt = new Date(Math.max(timestamp, previous ? Date.parse(previous.checkedAt) + 1 : timestamp)).toISOString();
      const snapshot = updateWorkSnapshot(previous, resources, checkedAt);
      snapshots.set(key, { ...snapshot, checkSequence: sequence });
      window.localStorage.setItem(storageKey, JSON.stringify([...snapshots]));
      if (failures.delete(key)) {
        try { saveFailures(failures); }
        catch {
          // The success already committed. Its new checkedAt also hides the old failure on reload.
        }
      }
      if (onAdded) onAdded(snapshot.unread.slice(previous?.unread.length ?? 0));
      return true;
    }, signal, canCommit);
  }

  function recordFailure(
    key: string, message: string, sequence: number, signal?: AbortSignal, canCommit?: () => Promise<boolean>,
  ): Promise<boolean> {
    return commitStorage((current) => {
      if (sequence <= lastCommittedCheck(current, key)) return false;
      const { snapshots, failures } = current;
      failures.set(key, { message: failureMessage(message), failedAt: new Date().toISOString(),
        afterCheck: snapshots.get(key)?.checkedAt ?? null, checkSequence: sequence });
      saveFailures(failures);
      return true;
    }, signal, canCommit);
  }

  async function markRead(keys: string[], currentKeys?: () => ReadonlySet<string>): Promise<void> {
    // A check may find new updates while this action waits for another tab.
    const visible = keys.map((key) => [key, new Set(state.value.snapshots.get(key)?.unread.map(({ id }) => id))] as const);
    await write((current) => {
      const allowed = currentKeys?.();
      for (const [key, ids] of visible) {
        if (allowed && !allowed.has(key)) continue;
        const snapshot = current.get(key);
        if (snapshot?.unread.length) current.set(key, { ...snapshot, unread: snapshot.unread.filter(({ id }) => !ids.has(id)) });
      }
    });
  }

  async function markItemRead(key: string, id: string): Promise<void> {
    await write((current) => {
      const snapshot = current.get(key);
      if (!snapshot?.unread.some((item) => item.id === id)) return;
      current.set(key, { ...snapshot, unread: snapshot.unread.filter((item) => item.id !== id) });
    });
  }

  function find(key: string): WorkUpdateSnapshot | undefined {
    return state.value.snapshots.get(key);
  }

  function findFailure(key: string): WorkUpdateFailure | undefined {
    const { snapshots, failures } = state.value;
    const failure = failures.get(key);
    if (!failure || failure.afterCheck !== (snapshots.get(key)?.checkedAt ?? null)) return;
    const { message, failedAt, afterCheck } = failure;
    return { message, failedAt, afterCheck };
  }

  function exportBackup(bindings: readonly ConfirmedSourceWork[]) {
    return exportWorkUpdateBackup(loadSnapshots(), bindings);
  }

  function previewBackup(text: string, bindings: readonly ConfirmedSourceWork[]) {
    return planWorkUpdateImport(parseWorkUpdateBackup(text), bindings, loadSnapshots()).summary;
  }

  async function importBackup(text: string, currentBindings: () => Promise<readonly ConfirmedSourceWork[]>) {
    const records = parseWorkUpdateBackup(text);
    let bindings: readonly ConfirmedSourceWork[] = [];
    let bindingError: Error | undefined;
    let summary = { added: 0, kept: 0, unavailable: 0, ambiguous: 0 };
    await write((current) => {
      const plan = planWorkUpdateImport(records, bindings, current);
      summary = plan.summary;
      if (!plan.changes.size) return false;
      for (const [key, snapshot] of plan.changes) {
        const checkSequence = current.get(key)?.checkSequence;
        current.set(key, checkSequence === undefined ? snapshot : { ...snapshot, checkSequence });
      }
    }, undefined, async () => {
      try { bindings = await currentBindings(); return true; }
      catch (cause) {
        bindingError = cause instanceof Error ? cause : new Error("无法读取当前来源绑定");
        return false;
      }
    });
    if (bindingError) throw bindingError;
    return summary;
  }

  return { beginCheck, find, record, findFailure, recordFailure, markRead, markItemRead, error, exportBackup, previewBackup, importBackup };
});
