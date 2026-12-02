import { describe, expect, it } from "vitest";
import { resourceDedupeKey, type ResourceItem } from "@/domain/resource";
import { LocalStorageResourceRepository, type ResourceStorageLike } from "@/infrastructure/database/resource-repository";

class MemoryStorage implements ResourceStorageLike {
  private readonly values = new Map<string, string>();

  getItem(key: string): string | null {
    return this.values.get(key) ?? null;
  }

  setItem(key: string, value: string): void {
    this.values.set(key, value);
  }
}

const resource: ResourceItem = {
  id: "rss:fixture:episode-01",
  sourceId: "rss:fixture",
  sourceItemId: "episode-01",
  mediaId: "bangumi:1",
  title: "Episode 01",
  protocol: "http",
  targetUrl: "https://example.com/episode-01.mkv",
  metadata: { resolution: "1080p" },
  createdAt: "2026-08-17T00:00:00.000Z",
};

describe("LocalStorageResourceRepository", () => {
  it("persists a resource and its media association", async () => {
    const repository = new LocalStorageResourceRepository(new MemoryStorage());
    await repository.initialize();
    await repository.upsert(resource);

    await expect(repository.findById(resource.id, resource.mediaId)).resolves.toEqual(resource);
    await expect(repository.list()).resolves.toEqual([resource]);
  });

  it("stores, updates and removes equal raw IDs and URLs within the exact owner", async () => {
    const storage = new MemoryStorage();
    const repository = new LocalStorageResourceRepository(storage);
    const other = { ...resource, mediaId: "bangumi:2", title: "另一部作品的第 1 集" };
    const unowned = { ...resource, mediaId: undefined, title: "未关联的旧记录" };
    const secondId = { ...resource, id: "another-raw-id" };
    await Promise.all([repository.upsert(resource), repository.upsert(other), repository.upsert(unowned), repository.upsert(secondId)]);
    const reopened = new LocalStorageResourceRepository(storage);
    await expect(reopened.findById(resource.id, other.mediaId)).resolves.toEqual(other);
    await expect(reopened.findById(resource.id, undefined)).resolves.toEqual(unowned);
    await expect(reopened.findById(resource.id, "bangumi:3")).resolves.toBeUndefined();
    await expect(reopened.listForMedia(resource.mediaId!)).resolves.toEqual([secondId, resource]);

    const updated = { ...resource, title: "修订的分卷标题" };
    await reopened.upsert(updated);
    await expect(reopened.findById(resource.id, resource.mediaId)).resolves.toEqual(updated);
    await reopened.remove(resource.id, resource.mediaId);
    await expect(reopened.findById(resource.id, resource.mediaId)).resolves.toBeUndefined();
    await expect(reopened.list()).resolves.toEqual([secondId, unowned, other]);
  });

  it("deduplicates equivalent resource URLs across sources", () => {
    expect(resourceDedupeKey(resource)).toBe(resourceDedupeKey({ protocol: resource.protocol, targetUrl: `${resource.targetUrl}#mirror` }));
  });
});
