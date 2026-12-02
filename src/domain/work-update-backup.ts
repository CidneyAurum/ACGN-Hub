import { confirmedSourceWorkFields, isConfirmedSourceWork, type ConfirmedSourceWork } from "./confirmed-source-work";
import { workUpdateKey, type UnreadWorkUpdate, type WorkUpdateSnapshot } from "./work-updates";

const format = "acgn-hub.work-updates";
const version = 1;
const maxRecords = 4_000;
export const workUpdateBackupMaxBytes = 2 * 1024 * 1024;

export interface WorkUpdateBackupRecord {
  binding: ConfirmedSourceWork;
  snapshot: WorkUpdateSnapshot;
}

export interface WorkUpdateBackupSummary {
  added: number;
  kept: number;
  unavailable: number;
  ambiguous: number;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function hasFields(object: Record<string, unknown>, fields: readonly string[]): boolean {
  return Object.keys(object).length === fields.length && fields.every((field) => Object.prototype.hasOwnProperty.call(object, field));
}

function safeText(value: unknown): value is string {
  return typeof value === "string" && !!value.trim() && !/[\u0000-\u001f\u007f]/u.test(value);
}

function isCheckDate(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/u.test(value)) return false;
  const time = Date.parse(value);
  if (!Number.isFinite(time)) return false;
  const canonical = new Date(time).toISOString();
  return value === canonical || value.replace(/Z$/u, ".000Z") === canonical;
}

function backupCheckDate(value: unknown, strict: boolean): string | undefined {
  if (isCheckDate(value)) return value;
  if (strict || typeof value !== "string") return;
  const time = Date.parse(value);
  if (!Number.isFinite(time)) return;
  const canonical = new Date(time).toISOString();
  return isCheckDate(canonical) ? canonical : undefined;
}

function snapshotFields(value: unknown, strict = false): WorkUpdateSnapshot | undefined {
  if (!isObject(value) || (strict && !hasFields(value, ["checkedAt", "seen", "unread"]))) return;
  const { seen, unread } = value;
  const checkedAt = backupCheckDate(value.checkedAt, strict);
  if (!checkedAt || !Array.isArray(seen) || !seen.every(safeText) || !Array.isArray(unread)) return;

  const known = new Set(seen);
  const unreadIds = new Set<string>();
  const items: UnreadWorkUpdate[] = [];
  for (const item of unread) {
    if (!isObject(item) || (strict && !hasFields(item, ["id", "title"]))) return;
    const { id } = item;
    if (!safeText(id) || !known.has(id) || unreadIds.has(id)) return;
    const title = strict || typeof item.title !== "string"
      ? item.title
      : item.title.replace(/[\u0000-\u001f\u007f]+/gu, " ").trim() || id;
    if (!safeText(title)) return;
    unreadIds.add(id);
    items.push({ id, title });
  }
  return { checkedAt, seen: [...known], unread: items };
}

function validateSize(text: string): void {
  if (text.length > workUpdateBackupMaxBytes || new TextEncoder().encode(text).length > workUpdateBackupMaxBytes) {
    throw new Error("追更记录备份超过 2 MB");
  }
}

function validateCount(records: readonly unknown[]): void {
  if (records.length > maxRecords) throw new Error("追更记录备份最多支持 4000 条记录");
}

export function exportWorkUpdateBackup(
  snapshots: ReadonlyMap<string, WorkUpdateSnapshot>, bindings: readonly ConfirmedSourceWork[],
): { text: string; count: number; omitted: number } {
  const validBindings = bindings.filter(isConfirmedSourceWork);
  const bindingsByKey = new Map(validBindings.map((binding) => [workUpdateKey(binding), binding]));
  const records: WorkUpdateBackupRecord[] = [];
  for (const [key, stored] of snapshots) {
    const binding = bindingsByKey.get(key);
    const snapshot = binding && snapshotFields(stored);
    if (binding && snapshot) records.push({ binding: confirmedSourceWorkFields(binding), snapshot });
  }
  validateCount(records);
  const text = JSON.stringify({ format, version, records }) + "\n";
  validateSize(text);
  return { text, count: records.length, omitted: snapshots.size - records.length };
}

export function parseWorkUpdateBackup(text: string): WorkUpdateBackupRecord[] {
  validateSize(text);
  let value: unknown;
  try { value = JSON.parse(text.replace(/^\uFEFF/u, "")); }
  catch { throw new Error("备份不是有效的 JSON"); }
  if (!isObject(value) || !hasFields(value, ["format", "version", "records"]) || value.format !== format ||
      value.version !== version || !Array.isArray(value.records)) throw new Error("这不是受支持的追更记录备份");
  validateCount(value.records);

  const keys = new Set<string>();
  return value.records.map((entry: unknown) => {
    if (!isObject(entry) || !hasFields(entry, ["binding", "snapshot"])) throw new Error("备份中有无效的追更记录");
    const { binding } = entry;
    if (!isObject(binding) || !hasFields(binding, ["mediaId", "configId", "configType", "endpoint", "sourceItemId", "title"]) ||
        !isConfirmedSourceWork(binding)) throw new Error("备份中有无效的来源绑定");
    const snapshot = snapshotFields(entry.snapshot, true);
    if (!snapshot) throw new Error("备份中有无效的追更记录");
    const key = workUpdateKey(binding);
    if (keys.has(key)) throw new Error("备份中有重复的追更记录");
    keys.add(key);
    return { binding: confirmedSourceWorkFields(binding), snapshot };
  });
}

function portableIdentity(binding: ConfirmedSourceWork): string {
  return JSON.stringify([binding.mediaId, binding.configType, binding.endpoint, binding.sourceItemId]);
}

function mergeSnapshot(previous: WorkUpdateSnapshot, incoming: WorkUpdateSnapshot): WorkUpdateSnapshot {
  const known = new Set(previous.seen);
  const newIds = new Set(incoming.seen.filter((id) => !known.has(id)));
  const checkedAt = Date.parse(incoming.checkedAt) > Date.parse(previous.checkedAt) ? incoming.checkedAt : previous.checkedAt;
  if (!newIds.size && checkedAt === previous.checkedAt) return previous;
  return {
    checkedAt,
    seen: [...previous.seen, ...newIds],
    unread: [...previous.unread, ...incoming.unread.filter(({ id }) => newIds.has(id))],
  };
}

export function planWorkUpdateImport(
  records: readonly WorkUpdateBackupRecord[], bindings: readonly ConfirmedSourceWork[], current: ReadonlyMap<string, WorkUpdateSnapshot>,
): { changes: Map<string, WorkUpdateSnapshot>; summary: WorkUpdateBackupSummary } {
  const bindingsByIdentity = new Map<string, Map<string, ConfirmedSourceWork>>();
  for (const binding of bindings) {
    const identity = portableIdentity(binding);
    const candidates = bindingsByIdentity.get(identity) ?? new Map<string, ConfirmedSourceWork>();
    candidates.set(binding.configId, binding);
    bindingsByIdentity.set(identity, candidates);
  }

  const summary: WorkUpdateBackupSummary = { added: 0, kept: 0, unavailable: 0, ambiguous: 0 };
  const proposed = new Map<string, WorkUpdateSnapshot[]>();
  for (const { binding, snapshot } of records) {
    const candidates = bindingsByIdentity.get(portableIdentity(binding));
    if (!candidates?.size) { summary.unavailable++; continue; }
    const target = candidates.get(binding.configId) ?? (candidates.size === 1 ? candidates.values().next().value : undefined);
    if (!target) { summary.ambiguous++; continue; }
    const key = workUpdateKey(target);
    const group = proposed.get(key) ?? [];
    group.push(snapshot);
    proposed.set(key, group);
  }

  const changes = new Map<string, WorkUpdateSnapshot>();
  for (const [key, snapshots] of proposed) {
    if (snapshots.length > 1) { summary.ambiguous += snapshots.length; continue; }
    const previous = current.get(key);
    const next = previous ? mergeSnapshot(previous, snapshots[0]) : snapshots[0];
    if (next === previous) summary.kept++;
    else changes.set(key, next);
  }
  summary.added = changes.size;
  return { changes, summary };
}
