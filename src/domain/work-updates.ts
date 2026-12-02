import type { ConfirmedSourceWork } from "./confirmed-source-work";
import type { ResourceItem } from "./resource";

export const workUpdateStorageKey = "acgn-hub.work-updates.v1";

export interface UnreadWorkUpdate {
  id: string;
  title: string;
}

export interface WorkUpdateSnapshot {
  checkedAt: string;
  seen: string[];
  unread: UnreadWorkUpdate[];
}

export function workUpdateFailureMessage(cause: unknown): string {
  const message = (cause instanceof Error ? cause.message : typeof cause === "string" ? cause : "").trim();
  if ((cause instanceof Error && cause.name === "TimeoutError") || /^\[NETWORK_TIMEOUT\]/.test(message)) {
    return "读取来源目录超时，可以重试。";
  }
  return message || "来源检查失败。";
}

export function workUpdateKey(binding: ConfirmedSourceWork): string {
  return JSON.stringify([binding.mediaId, binding.configId, binding.configType, binding.endpoint, binding.sourceItemId]);
}

export function workUpdateItemId(binding: ConfirmedSourceWork, resource: Pick<ResourceItem, "id" | "volume">): string {
  return binding.configType === "wenku8_epub" && resource.volume !== undefined ? `volume:${resource.volume}` : resource.id;
}

export function workUpdateListing(
  binding: ConfirmedSourceWork,
  resources: readonly ResourceItem[],
): UnreadWorkUpdate[] {
  return resources.map((resource) => ({ id: workUpdateItemId(binding, resource), title: resource.title }));
}

export function updateWorkSnapshot(
  previous: WorkUpdateSnapshot | undefined,
  resources: readonly UnreadWorkUpdate[],
  checkedAt: string,
): WorkUpdateSnapshot {
  const seen = new Set(previous?.seen);
  const unread = [...(previous?.unread ?? [])];
  for (const { id, title } of resources) {
    if (!id || !title.trim() || seen.has(id)) continue;
    seen.add(id);
    if (previous) unread.push({ id, title });
  }
  return { checkedAt, seen: [...seen], unread };
}
