import type { ResourceItem } from "@/domain/resource";

export interface ResourceRepository {
  initialize(): Promise<void>;
  upsert(resource: ResourceItem): Promise<void>;
  remove(id: string, mediaId: string | undefined): Promise<void>;
  list(): Promise<ResourceItem[]>;
  listForMedia(mediaId: string): Promise<ResourceItem[]>;
  findById(id: string, mediaId: string | undefined): Promise<ResourceItem | undefined>;
}
