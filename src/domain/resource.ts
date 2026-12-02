import type { DownloadProtocol } from "@/domain/download";

export interface ResourceItem {
  id: string;
  sourceId: string;
  sourceItemId: string;
  mediaId?: string;
  title: string;
  protocol: DownloadProtocol;
  targetUrl: string;
  episode?: number;
  chapter?: number;
  volume?: number;
  language?: string;
  resolution?: string;
  format?: string;
  sizeBytes?: number;
  publishedAt?: string;
  metadata: Record<string, unknown>;
  createdAt: string;
}

function isResourceUnitNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 100_000;
}

export function resourceBookUnitNumber(resource: Pick<ResourceItem, "volume" | "chapter" | "episode" | "metadata">): number | undefined {
  if (isResourceUnitNumber(resource.volume)) return resource.volume;
  const order = resource.metadata.volumeOrder;
  if (isResourceUnitNumber(order) && order > 0 && Number.isSafeInteger(order)) return order;
  if (isResourceUnitNumber(resource.chapter)) return resource.chapter;
  if (isResourceUnitNumber(resource.episode)) return resource.episode;
}

export function resourceDedupeKey(resource: Pick<ResourceItem, "protocol" | "targetUrl"> & Partial<Pick<ResourceItem, "metadata">>): string {
  // Official releases may share one landing page across platforms or editions.
  // Keep those records distinct while ordinary file downloads still dedupe by URL.
  const releaseId = resource.metadata?.downloadMode === "external_link" && typeof resource.metadata.vndbReleaseId === "string"
    && /^r[1-9]\d*$/.test(resource.metadata.vndbReleaseId) ? resource.metadata.vndbReleaseId : undefined;
  const suffix = releaseId ? `#release=${releaseId}` : "";
  try {
    const parsed = new URL(resource.targetUrl);
    parsed.hash = "";
    return `${resource.protocol}:${parsed.toString()}${suffix}`;
  } catch {
    return `${resource.protocol}:${resource.targetUrl.trim()}${suffix}`;
  }
}
