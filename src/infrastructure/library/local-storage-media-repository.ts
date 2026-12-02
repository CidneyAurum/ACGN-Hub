import { initializeStoredArray, readStoredArray, updateStoredArray, assertRecord } from "@/infrastructure/database/stored-array";
import type { Media } from "@/domain/media";
import type { MediaLibraryRepository } from "@/application/library-ports";
import { repositoryStorageKeys } from "@/shared/repository-changes";

const MEDIA_LIBRARY_KEY = repositoryStorageKeys.library;

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export class LocalStorageMediaRepository implements MediaLibraryRepository {
  constructor(private readonly storage: StorageLike = window.localStorage) {}

  async initialize(): Promise<void> {
    initializeStoredArray(this.storage, MEDIA_LIBRARY_KEY);
  }

  async list(): Promise<Media[]> {
    return readStoredArray(this.storage, MEDIA_LIBRARY_KEY, isMedia);
  }

  async upsert(media: Media): Promise<void> {
    assertRecord(media, isMedia, "Media");
    await updateStoredArray(this.storage, MEDIA_LIBRARY_KEY, isMedia, (current) =>
      [media, ...current.filter((item) => item.id !== media.id)]);
  }

  async remove(id: string): Promise<void> {
    await updateStoredArray(this.storage, MEDIA_LIBRARY_KEY, isMedia, (current) => current.filter((item) => item.id !== id));
  }
}

export function isMedia(value: unknown): value is Media {
  if (!value || typeof value !== "object") return false;
  const item = value as Partial<Media>;
  return typeof item.id === "string" && item.id.length > 0 && typeof item.title === "string" && item.title.trim().length > 0 &&
    ["anime", "manga", "novel", "visual_novel"].includes(item.type ?? "") &&
    Array.isArray(item.aliases) && item.aliases.every((alias) => typeof alias === "string") &&
    Array.isArray(item.externalIds) && item.externalIds.every((externalId) => externalId && typeof externalId.provider === "string" && typeof externalId.value === "string") &&
    (item.description === undefined || typeof item.description === "string") &&
    (item.coverUrl === undefined || typeof item.coverUrl === "string") &&
    (item.originalTitle === undefined || typeof item.originalTitle === "string") &&
    (item.releaseYear === undefined || (Number.isInteger(item.releaseYear) && item.releaseYear > 0)) &&
    typeof item.metadata === "object" && item.metadata !== null && !Array.isArray(item.metadata);
}
