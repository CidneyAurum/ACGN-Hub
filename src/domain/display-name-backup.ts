import { isSourceDisplayNameIdentity, sourceDisplayNameKey, type SourceDisplayNameIdentity } from "./source-display-name";

export type DisplayNamePreference = { id: string; title: string } | { source: SourceDisplayNameIdentity; title: string };

const format = "acgn-hub.display-names";
const maxEntries = 4_000;
export const displayNameBackupMaxBytes = 2 * 1024 * 1024;
export const displayNameMaxLength = 160;

export function validDisplayName(value: unknown): value is string {
  return typeof value === "string" && !!value.trim() && value.length <= displayNameMaxLength && !/[\u0000-\u001f\u007f]/u.test(value);
}

export const portableDisplayNameId = (id: string): boolean => /^(?:bangumi:[1-9]\d{0,15}|vndb:v[1-9]\d{0,15})$/.test(id);
const legacySourceId = /^source:(?:builtin:)?[a-z0-9_-]{1,80}:[a-z0-9_:-]{1,120}$/i;
export const displayNamePreferenceKey = (entry: DisplayNamePreference): string => "source" in entry ? sourceDisplayNameKey(entry.source) : entry.id;

function validateBackupSize(text: string): void {
  if (text.length > displayNameBackupMaxBytes || new TextEncoder().encode(text).length > displayNameBackupMaxBytes) {
    throw new Error("显示名称备份超过 2 MB");
  }
}

export function serializeDisplayNameBackup(preferences: DisplayNamePreference[]): string {
  if (preferences.length > maxEntries) throw new Error("显示名称备份最多支持 4000 条记录");
  const version = preferences.some((entry) => "source" in entry) ? 2 : 1;
  const text = JSON.stringify({ format, version, preferences }, null, 2) + "\n";
  validateBackupSize(text);
  return text;
}

export function parseDisplayNameBackup(text: string): DisplayNamePreference[] {
  validateBackupSize(text);
  let value: unknown;
  try { value = JSON.parse(text.replace(/^\uFEFF/, "")); }
  catch { throw new Error("备份不是有效的 JSON"); }
  const backup = value as { format?: unknown; version?: unknown; preferences?: unknown } | null;
  if (backup?.format !== format || (backup.version !== 1 && backup.version !== 2) || !Array.isArray(backup.preferences) ||
    (backup.version === 2 && Object.keys(backup).length !== 3)) {
    throw new Error("这不是受支持的显示名称备份");
  }
  if (backup.preferences.length > maxEntries) throw new Error("显示名称备份最多支持 4000 条记录");
  const ids = new Set<string>();
  return backup.preferences.map((entry: unknown) => {
    const item = entry as { id?: unknown; source?: unknown; title?: unknown } | null;
    if (!item || typeof item !== "object" || Array.isArray(item) || !validDisplayName(item.title)) {
      throw new Error("备份中有无效的作品 ID 或显示名称");
    }
    const title = item.title.trim();
    let preference: DisplayNamePreference;
    if (backup.version === 2 && Object.keys(item).length === 2 && isSourceDisplayNameIdentity(item.source)) {
      preference = { source: item.source, title };
    } else if (typeof item.id === "string" && (backup.version === 1
      ? portableDisplayNameId(item.id.toLowerCase()) || legacySourceId.test(item.id)
      : Object.keys(item).length === 2 && portableDisplayNameId(item.id))) {
      preference = { id: legacySourceId.test(item.id) ? item.id : item.id.toLowerCase(), title };
    } else {
      throw new Error("备份中有无效的作品 ID 或显示名称");
    }
    const key = displayNamePreferenceKey(preference);
    if (ids.has(key)) throw new Error("备份中有重复的作品 ID");
    ids.add(key);
    return preference;
  });
}
