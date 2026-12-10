import type { Media } from "./media";
import { animeSubjectId, readAnimeEpisodeProgress, watchedEpisodeCount } from "./anime-episodes";
import { isMedia } from "@/infrastructure/library/local-storage-media-repository";
import { getLocalViewerKind, isLocalFileHash, LOCAL_VIEWER_PROGRESS_PREFIX, parseLocalViewerProgress, type ViewerProgressOwner } from "./local-viewer";
import { normalizeReadingNotes, type ReadingNote } from "./reading-notes";
import { RECENT_READING_KEY, type RecentReadingStorage } from "./recent-reading";
import { parseDisplayNameBackup } from "./display-name-backup";
import { parseConfirmedSourceBackup } from "./confirmed-source-work-backup";
import { parseWorkUpdateBackup } from "./work-update-backup";
import { displayNameCatalogueProviderId, sourceDisplayNameForMedia } from "./source-display-name";
import { isConfirmedSourceItemId, isConfirmedSourceType } from "./confirmed-source-work";

export const profileBackupMaxBytes = 16 * 1024 * 1024;
const format = "acgn-hub.profile-backup";
const maximumRecords = 8_000;

export interface PortableReadingPosition extends ViewerProgressOwner {
  kind: "text" | "comic" | "video";
  contentSha256: string;
  sizeBytes: number;
  fileName: string;
  value: string;
  readAt?: number;
  chapter?: string;
}

export interface ProfileBackupSections {
  library: Media[];
  displayNames: string;
  bindings: string;
  updates: string;
  positions: PortableReadingPosition[];
  notes: ReadingNote[];
}

export function fileLeaf(path: string): string { return path.split(/[\\/]/).pop() ?? ""; }

function printable(value: unknown, limit: number): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= limit && !/[\p{Cc}]/u.test(value);
}

export function portableBackupIdentifier(value: unknown, maximum = 1_024): value is string {
  if (!printable(value, maximum)) return false;
  const decoded = value.replace(/%([0-9a-f]{2})/gi, (_, hex: string) => String.fromCharCode(Number.parseInt(hex, 16)));
  return !/[?&#]|:\/\/|\\|[\x00-\x1f\x7f]/.test(decoded);
}

function coverUrl(value: string | undefined): string | undefined {
  if (!value) return;
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" && url.protocol !== "http:") return;
    if (url.username || url.password) return;
    url.hash = "";
    url.search = "";
    return url.href;
  } catch { return; }
}

// Media metadata can contain endpoint-specific opaque fields. The portable shelf
// stores user tracking and public display fields; bindings use their own schema.
export function portableShelfRecords(library: readonly Media[]): Media[] {
  return library.filter(({ id }) => portableBackupIdentifier(id)).map(portableMedia);
}

function portableMedia(media: Media): Media {
  const raw = media.metadata.tracking as Record<string, unknown> | undefined;
  const episodeProgress = animeSubjectId(media) ? readAnimeEpisodeProgress(raw?.episodeProgress) : undefined;
  const tracking = raw && ["wish", "watching", "completed", "on_hold", "dropped"].includes(String(raw.status)) ? {
    status: raw.status, episode: episodeProgress ? watchedEpisodeCount(episodeProgress)
      : Number.isSafeInteger(raw.episode) ? Math.min(99_999, Math.max(0, Number(raw.episode))) : 0,
    ...(Number.isSafeInteger(raw.total) && Number(raw.total) > 0 ? { total: Math.min(99_999, Number(raw.total)) } : {}),
    ...(typeof raw.updatedAt === "string" && Number.isFinite(Date.parse(raw.updatedAt)) ? { updatedAt: raw.updatedAt } : {}),
    ...(episodeProgress ? { episodeProgress } : {}),
  } : undefined;
  const { sourceConfigId, sourceType, sourceItemId, sourceProviderId } = media.metadata;
  const source = isConfirmedSourceType(sourceType) && isConfirmedSourceItemId(sourceType, sourceItemId) && portableBackupIdentifier(sourceConfigId, 240) ? {
    sourceConfigId, sourceType, sourceItemId, sourceDisplayName: sourceDisplayNameForMedia(media),
    ...(typeof sourceProviderId === "string" && sourceProviderId.startsWith(`${sourceType}:`) &&
        displayNameCatalogueProviderId({ type: sourceType, url: sourceProviderId.slice(sourceType.length + 1) }) === sourceProviderId ? { sourceProviderId } : {}),
  } : {};
  return { id: media.id, type: media.type, title: media.title, originalTitle: media.originalTitle,
    aliases: media.aliases.filter((alias) => printable(alias, 400)).slice(0, 100), description: media.description?.slice(0, 12_000),
    coverUrl: coverUrl(media.coverUrl), releaseYear: media.releaseYear,
    externalIds: media.externalIds.filter(({ provider, value }) => portableBackupIdentifier(provider, 90) && portableBackupIdentifier(value, 500)).slice(0, 32),
    metadata: { ...source, ...(tracking ? { tracking } : {}) } };
}

export function planLibraryRestore(incoming: readonly Media[], current: readonly Media[]) {
  const ids = new Set(current.map(({ id }) => id));
  const externalKey = ({ provider, value }: Media["externalIds"][number]) => JSON.stringify([provider, value]);
  const identifiers = new Set(current.flatMap(({ externalIds }) => externalIds.map(externalKey)));
  const additions: Media[] = [];
  let kept = 0;
  let ambiguous = 0;
  for (const media of incoming) {
    if (ids.has(media.id)) { kept++; continue; }
    const keys = media.externalIds.map(externalKey);
    if (keys.some((key) => identifiers.has(key)) || new Set(keys).size !== keys.length) { ambiguous++; continue; }
    additions.push(media);
    ids.add(media.id);
    for (const key of keys) identifiers.add(key);
  }
  return { additions, summary: { added: additions.length, kept, ambiguous } };
}

export function portableReadingIdentity({ collection, id, kind, contentSha256 }: Pick<PortableReadingPosition, "collection" | "id" | "kind" | "contentSha256">): string {
  return JSON.stringify([collection, id, kind, contentSha256]);
}

function parsePosition(raw: unknown): PortableReadingPosition | undefined {
  if (!raw || typeof raw !== "object") return;
  const { collection, id, kind, contentSha256, sizeBytes, fileName, value, readAt, chapter } = raw as Partial<PortableReadingPosition>;
  if ((collection !== "local" && collection !== "engine") || !portableBackupIdentifier(id) || !isLocalFileHash(contentSha256) ||
      !printable(fileName, 260) || /[\\/:]/.test(fileName) || !kind || kind !== getLocalViewerKind(fileName) ||
      typeof sizeBytes !== "number" || !Number.isSafeInteger(sizeBytes) || sizeBytes <= 0 || typeof value !== "string" || value.length > 300) return;
  const parsed = parseLocalViewerProgress(value);
  if (!parsed || (kind === "text" && parsed.position > 1) || (kind === "comic" && !Number.isSafeInteger(parsed.position))) return;
  return { collection, id, kind, contentSha256, sizeBytes, fileName, value: JSON.stringify(parsed.anchor ? parsed : parsed.position),
    ...(typeof readAt === "number" && Number.isFinite(readAt) && readAt >= 0 ? { readAt } : {}),
    ...(printable(chapter, 240) ? { chapter } : {}) };
}

export function exportPortableReadingPositions(storage: RecentReadingStorage): PortableReadingPosition[] {
  const bookmarks = new Map<string, { readAt?: unknown; chapter?: unknown }>();
  try {
    const raw: unknown = JSON.parse(storage.getItem(RECENT_READING_KEY) ?? "[]");
    if (Array.isArray(raw)) for (const item of raw) {
      if (item && typeof item.path === "string") bookmarks.set(JSON.stringify([
        item.path, item.kind, item.sizeBytes, item.modifiedAt, item.contentSha256, item.collection, item.id,
      ]), { readAt: item.readAt, chapter: item.chapter });
    }
  } catch { /* Raw reading positions can be exported without their shelf labels. */ }
  const positions = new Map<string, PortableReadingPosition>();
  for (let index = 0; index < storage.length; index++) {
    const key = storage.key(index);
    if (!key?.startsWith(LOCAL_VIEWER_PROGRESS_PREFIX)) continue;
    const identity = key.slice(LOCAL_VIEWER_PROGRESS_PREFIX.length);
    let fields: unknown;
    try { fields = JSON.parse(identity); } catch { continue; }
    if (!Array.isArray(fields) || fields.length !== 7 || typeof fields[0] !== "string") continue;
    const [path, kind, sizeBytes, , contentSha256, collection, id] = fields;
    const item = parsePosition({ collection, id, kind, contentSha256, sizeBytes, fileName: fileLeaf(path), value: storage.getItem(key), ...bookmarks.get(identity) });
    if (!item) continue;
    const itemKey = JSON.stringify([portableReadingIdentity(item), item.fileName]);
    if (!positions.has(itemKey) || (item.readAt ?? 0) > (positions.get(itemKey)?.readAt ?? 0)) positions.set(itemKey, item);
  }
  return [...positions.values()];
}

function verifySize(text: string): void {
  if (text.length > profileBackupMaxBytes || new TextEncoder().encode(text).length > profileBackupMaxBytes) throw new Error("完整备份超过 16 MiB");
}

export function serializeProfileBackup(sections: ProfileBackupSections): string {
  if (sections.library.length + sections.positions.length + sections.notes.length > maximumRecords) throw new Error("完整备份最多支持 8000 条记录");
  const text = JSON.stringify({ format, version: 1, sections: { ...sections, library: portableShelfRecords(sections.library) } }) + "\n";
  verifySize(text);
  return text;
}

export function parseProfileBackup(text: string): ProfileBackupSections {
  verifySize(text);
  let raw: unknown;
  try { raw = JSON.parse(text.replace(/^\uFEFF/, "")); }
  catch { throw new Error("备份不是有效的 JSON"); }
  const backup = raw as { format?: unknown; version?: unknown; sections?: Record<string, unknown> } | null;
  if (backup?.format !== format || backup.version !== 1 || !backup.sections) throw new Error("完整备份版本无法读取");
  const { library, displayNames, bindings, updates, positions, notes } = backup.sections;
  if (!Array.isArray(library) || !Array.isArray(positions) || !Array.isArray(notes) || typeof displayNames !== "string" ||
      typeof bindings !== "string" || typeof updates !== "string" || library.length + positions.length + notes.length > maximumRecords ||
      !library.every((item) => isMedia(item) && portableBackupIdentifier(item.id) && printable(item.title, 400))) throw new Error("完整备份记录格式无效或超过 8000 条");
  const parsedPositions = positions.map(parsePosition);
  const parsedNotes = normalizeReadingNotes(notes);
  if (parsedPositions.some((position) => !position) || parsedNotes.length !== notes.length || parsedNotes.some(({ id }) => !portableBackupIdentifier(id))) {
    throw new Error("完整备份包含无效或重复的阅读记录");
  }
  parseDisplayNameBackup(displayNames);
  parseConfirmedSourceBackup(bindings);
  parseWorkUpdateBackup(updates);
  return { library: library.map(portableMedia), displayNames, bindings, updates,
    positions: parsedPositions.filter((position) => position !== undefined), notes: parsedNotes };
}
