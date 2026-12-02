import {
  confirmedSourceWorkFields, confirmedSourceWorkKey, isConfirmedSourceWork, matchesConfirmedSourceEndpoint,
  type ConfirmedSourceWork,
} from "./confirmed-source-work";
import type { SourceConfig } from "./source";

const format = "acgn-hub.confirmed-source-works";
const version = 1;
const maxEntries = 4_000;
export const confirmedSourceBackupMaxBytes = 2 * 1024 * 1024;

export interface ConfirmedSourceBackupSummary {
  added: number;
  kept: number;
  unavailable: number;
  ambiguous: number;
}

function validateSize(text: string): void {
  if (text.length > confirmedSourceBackupMaxBytes || new TextEncoder().encode(text).length > confirmedSourceBackupMaxBytes) {
    throw new Error("来源绑定备份超过 2 MB");
  }
}

function validateCount(bindings: readonly unknown[]): void {
  if (bindings.length > maxEntries) throw new Error("来源绑定备份最多支持 4000 条记录");
}

export function serializeConfirmedSourceBackup(bindings: readonly ConfirmedSourceWork[]): string {
  validateCount(bindings);
  const text = JSON.stringify({ format, version, bindings: bindings.map(confirmedSourceWorkFields) }, null, 2) + "\n";
  validateSize(text);
  return text;
}

export function parseConfirmedSourceBackup(text: string): ConfirmedSourceWork[] {
  validateSize(text);
  let json: unknown;
  try { json = JSON.parse(text.replace(/^\uFEFF/, "")); }
  catch { throw new Error("备份不是有效的 JSON"); }
  const backup = json as { format?: unknown; version?: unknown; bindings?: unknown } | null;
  if (backup?.format !== format || backup.version !== version || !Array.isArray(backup.bindings)) {
    throw new Error("这不是受支持的来源绑定备份");
  }
  validateCount(backup.bindings);
  const seen = new Set<string>();
  return backup.bindings.map((value: unknown) => {
    if (!isConfirmedSourceWork(value)) throw new Error("备份中有无效的来源绑定");
    const key = confirmedSourceWorkKey(value);
    if (seen.has(key)) throw new Error("备份中有重复的作品与来源绑定");
    seen.add(key);
    return confirmedSourceWorkFields(value);
  });
}

export function planConfirmedSourceImport(
  bindings: readonly ConfirmedSourceWork[], configs: readonly SourceConfig[], current: readonly ConfirmedSourceWork[],
): { additions: ConfirmedSourceWork[]; summary: ConfirmedSourceBackupSummary } {
  const occupied = new Set(current.map(confirmedSourceWorkKey));
  const proposed = new Map<string, ConfirmedSourceWork[]>();
  const summary: ConfirmedSourceBackupSummary = { added: 0, kept: 0, unavailable: 0, ambiguous: 0 };
  for (const binding of bindings) {
    const matches = configs.filter((config) => matchesConfirmedSourceEndpoint(binding, config));
    const exact = matches.find((config) => config.id === binding.configId);
    const target = exact ?? (matches.length === 1 ? matches[0] : undefined);
    if (!target) {
      if (matches.length) summary.ambiguous++;
      else summary.unavailable++;
      continue;
    }
    const reassigned = { ...binding, configId: target.id };
    if (!isConfirmedSourceWork(reassigned)) { summary.unavailable++; continue; }
    const key = confirmedSourceWorkKey(reassigned);
    if (occupied.has(key)) { summary.kept++; continue; }
    const group = proposed.get(key) ?? [];
    group.push(reassigned);
    proposed.set(key, group);
  }

  const additions: ConfirmedSourceWork[] = [];
  for (const group of proposed.values()) {
    const first = group[0];
    if (group.some(({ sourceItemId }) => sourceItemId !== first.sourceItemId)) {
      summary.ambiguous += group.length;
      continue;
    }
    additions.push(first);
    summary.kept += group.length - 1;
  }
  summary.added = additions.length;
  return { additions, summary };
}
