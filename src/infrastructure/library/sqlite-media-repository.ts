import type Database from "@tauri-apps/plugin-sql";
import { loadDatabase, initializeRepository, ensureColumns, executeTransaction, serializeDatabaseWrite } from "@/infrastructure/database/repository-runtime";
import { assertRecord } from "@/infrastructure/database/stored-array";
import type { MediaLibraryRepository } from "@/application/library-ports";
import type { ExternalId, Media, MediaType } from "@/domain/media";
import { isMedia } from "./local-storage-media-repository";

interface MediaRow {
  id: string;
  type: MediaType;
  title: string;
  original_title: string | null;
  aliases_json: string;
  cover_url: string | null;
  description: string | null;
  release_year: number | null;
  metadata_json: string;
  external_ids_json: string;
}

export class SqliteMediaRepository implements MediaLibraryRepository {
  private db?: Database;

  initialize(): Promise<void> {
    return initializeRepository(this, "作品数据库", async () => {
      this.db = await loadDatabase();
      await this.db.execute(`
        CREATE TABLE IF NOT EXISTS media (
          id TEXT PRIMARY KEY,
          type TEXT NOT NULL CHECK (type IN ('anime', 'manga', 'novel', 'visual_novel')),
          title TEXT NOT NULL,
          original_title TEXT,
          aliases_json TEXT NOT NULL DEFAULT '[]',
          cover_url TEXT,
          description TEXT,
          release_year INTEGER,
          metadata_json TEXT NOT NULL DEFAULT '{}',
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        )
      `);
      await ensureColumns(this.db, "media", { description: "TEXT", release_year: "INTEGER" });
      await this.db.execute(`
        CREATE TABLE IF NOT EXISTS external_ids (
          media_id TEXT NOT NULL,
          provider TEXT NOT NULL,
          external_id TEXT NOT NULL,
          PRIMARY KEY (provider, external_id)
        )
      `);
    });
  }

  async list(): Promise<Media[]> {
    // One SELECT gives a consistent media/external-ID snapshot during native writes.
    const rows = await this.getDb().select<MediaRow[]>(`
      SELECT media.*,
        (SELECT json_group_array(json_object('provider', provider, 'value', external_id))
         FROM external_ids WHERE media_id = media.id) AS external_ids_json
      FROM media ORDER BY title COLLATE NOCASE
    `);
    return rows.map(fromRow);
  }

  async upsert(media: Media): Promise<void> {
    assertRecord(media, isMedia, "作品");
    this.getDb();
    const now = new Date().toISOString();
    await serializeDatabaseWrite(() => executeTransaction([
      { sql: `INSERT INTO media (id, type, title, original_title, aliases_json, cover_url, description, release_year, metadata_json, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
          type = excluded.type, title = excluded.title, original_title = excluded.original_title,
          aliases_json = excluded.aliases_json, cover_url = excluded.cover_url, description = excluded.description,
          release_year = excluded.release_year, metadata_json = excluded.metadata_json, updated_at = excluded.updated_at`,
        values: [media.id, media.type, media.title, media.originalTitle ?? null, JSON.stringify(media.aliases), media.coverUrl ?? null,
          media.description ?? null, media.releaseYear ?? null, JSON.stringify(media.metadata), now, now] },
      { sql: "DELETE FROM external_ids WHERE media_id = ?", values: [media.id] },
      ...media.externalIds.map((externalId) => ({
        // A conflicting external ID must roll back instead of stealing another work's ID.
        sql: "INSERT INTO external_ids (media_id, provider, external_id) VALUES (?, ?, ?)",
        values: [media.id, externalId.provider, externalId.value],
      })),
    ]));
  }

  async remove(mediaId: string): Promise<void> {
    this.getDb();
    await serializeDatabaseWrite(() => executeTransaction([
      { sql: "DELETE FROM external_ids WHERE media_id = ?", values: [mediaId] },
      { sql: "DELETE FROM media WHERE id = ?", values: [mediaId] },
    ]));
  }

  private getDb(): Database {
    if (!this.db) throw new Error("作品数据库尚未初始化");
    return this.db;
  }
}

function fromRow(row: MediaRow): Media {
  let media: unknown;
  try {
    media = {
      id: row.id, type: row.type, title: row.title,
      ...(row.original_title ? { originalTitle: row.original_title } : {}),
      aliases: JSON.parse(row.aliases_json) as unknown,
      ...(row.cover_url ? { coverUrl: row.cover_url } : {}),
      ...(row.description ? { description: row.description } : {}),
      ...(row.release_year !== null && row.release_year !== undefined ? { releaseYear: row.release_year } : {}),
      externalIds: JSON.parse(row.external_ids_json ?? "[]") as ExternalId[],
      metadata: JSON.parse(row.metadata_json) as unknown,
    };
  } catch (cause) {
    throw new Error("作品数据库包含损坏的 JSON，原始记录已保留", { cause });
  }
  assertRecord(media, isMedia, "数据库作品");
  return media;
}
