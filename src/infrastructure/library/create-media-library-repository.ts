import type { MediaLibraryRepository } from "@/application/library-ports";
import { createRepository } from "@/infrastructure/database/repository-runtime";
import { SqliteMediaRepository } from "./sqlite-media-repository";
import { LocalStorageMediaRepository } from "./local-storage-media-repository";

export function createMediaLibraryRepository(): Promise<MediaLibraryRepository> {
  return createRepository<MediaLibraryRepository>("media", () => new SqliteMediaRepository(), () => new LocalStorageMediaRepository());
}
