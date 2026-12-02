import { isTauriRuntime } from "./runtime";

export const repositoryStorageKeys = {
  library: "acgn-hub.media-library.v1",
  resources: "acgn-hub.resources.v1",
  sources: "acgn-hub.source-configs.v1",
  "media-titles": "acgn-hub.media-titles.v1",
  "confirmed-source-works": "acgn-hub.confirmed-source-works.v1",
} as const;
type RepositoryKind = keyof typeof repositoryStorageKeys;

function revisionKey(kind: RepositoryKind): string {
  return `acgn-hub.repository-change.${kind}.v1`;
}

export async function withRepositoryWriteLock<T>(kind: RepositoryKind, write: () => Promise<T>): Promise<T> {
  const locks = typeof window === "undefined" ? undefined : window.navigator?.locks;
  return locks ? await locks.request(repositoryStorageKeys[kind], write) : write();
}

/** A SQLite commit wakes other views without copying records into web storage. */
export function notifyRepositoryChange(kind: RepositoryKind): void {
  if (!isTauriRuntime()) return;
  try { window.localStorage.setItem(revisionKey(kind), `${Date.now()}:${Math.random()}`); }
  catch { /* Other views can still refresh on activation. */ }
}

export function watchRepositoryChanges(kind: RepositoryKind, refresh: () => void): () => void {
  if (typeof window === "undefined" || typeof window.addEventListener !== "function") return () => {};
  const changeKey = revisionKey(kind);
  const onStorage = (event: StorageEvent) => {
    if (event.key !== null && event.key !== changeKey && event.key !== repositoryStorageKeys[kind]) return;
    try { if (event.storageArea !== window.localStorage) return; }
    catch { return; }
    refresh();
  };
  const onVisible = () => { if (document.visibilityState === "visible") refresh(); };
  window.addEventListener("storage", onStorage);
  window.addEventListener("focus", refresh);
  document.addEventListener("visibilitychange", onVisible);
  return () => {
    window.removeEventListener("storage", onStorage);
    window.removeEventListener("focus", refresh);
    document.removeEventListener("visibilitychange", onVisible);
  };
}
