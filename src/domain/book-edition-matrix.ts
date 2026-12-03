import type { DownloadTask } from "./download";
import { downloadOutputPathKey, getCompletedDownloadOutputs } from "./download-output";
import { legacyBookEdition, resourceBookEdition, validBookEdition } from "./book-reading-edition";
import type { LocalDownloadTask } from "./local-download";
import type { ResourceItem } from "./resource";
import { resourceBookUnitNumber } from "./resource";
import type { SourceConfig } from "./source";

type BookFormat = "txt" | "epub" | "cbz";
type BookKind = "novel" | "manga";

export interface BookEditionResource {
  resource: ResourceItem;
  sourceName: string;
  config?: SourceConfig;
}

export interface BookEditionFile {
  collection: "local" | "engine";
  id: string;
  path: string;
  allowedRoot: string;
  status: "completed" | "active" | "paused";
}

interface BookUnit {
  key: string;
  number?: number;
  title: string;
  resources: BookEditionResource[];
  files: BookEditionFile[];
}

export interface BookEditionGroup {
  key: string;
  label: string;
  units: BookUnit[];
  completed: number;
}

export interface BookEditionRow extends BookUnit {
  alternatives: Array<BookEditionResource & { edition: string }>;
}

export function bookEditionFileKey(file: BookEditionFile): string {
  return JSON.stringify([file.collection, file.id, file.path]);
}

function bookFormat(kind: BookKind, pathOrFormat: string): BookFormat | undefined {
  const extension = pathOrFormat.toLowerCase().split(".").pop();
  if (kind === "manga") return extension === "cbz" ? extension : undefined;
  return extension === "txt" || extension === "epub" ? extension : undefined;
}

function numberedTitle(kind: BookKind, title: string): number | undefined {
  const label = title.normalize("NFKC").trim();
  const unit = kind === "novel" ? "卷巻" : "话話章节節";
  const prefix = kind === "novel" ? "Vol(?:ume)?\\.?" : "Ch(?:apter)?\\.?";
  const arabic = "\\d{1,5}(?:\\.\\d{1,3})?";
  const chinese = "[零〇一二两兩三四五六七八九十百千]{1,8}";
  const matched = label.match(new RegExp(`^(?:第\\s*(${arabic}|${chinese})\\s*[${unit}]|${prefix}\\s*(${arabic})(?:$|[\\s：:·-]))`, "i"));
  const raw = matched?.[1] ?? matched?.[2];
  if (!raw) return;
  if (/^\d/.test(raw)) return Number(raw);
  const digits: Record<string, number> = { 零: 0, 〇: 0, 一: 1, 二: 2, 两: 2, 兩: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
  if (!/[十百千]/.test(raw)) return Number([...raw].map((character) => digits[character]).join(""));
  const multipliers: Record<string, number> = { 十: 10, 百: 100, 千: 1_000 };
  let result = 0;
  let digit: number | undefined;
  for (const character of raw) {
    const multiplier = multipliers[character];
    if (multiplier) { result += (digit ?? 1) * multiplier; digit = undefined; }
    else digit = digits[character];
  }
  return result + (digit ?? 0);
}

function knownNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 100_000 ? value : undefined;
}

function catalogueUnit(kind: BookKind, item: ResourceItem): { title: string; number?: number } {
  const title = String((kind === "novel" ? item.metadata.volumeTitle : item.metadata.chapterName) || item.title);
  // LNovel exposes this field as the entry's offset in the returned list.
  // Treat it as ordering information, since missing entries shift the offset.
  const indexedNovel = kind === "novel" && item.sourceId.startsWith("lnovel:");
  const number = kind === "manga" ? knownNumber(item.chapter) : indexedNovel || /(?:番外|外[传傳]|特典|附录|後記)/u.test(title) ? undefined : resourceBookUnitNumber(item);
  return { title, number: kind === "novel" ? numberedTitle(kind, title) ?? number : number ?? numberedTitle(kind, title) };
}

function commonUnitTitle(kind: BookKind, number: number): string { return `第 ${number} ${kind === "novel" ? "卷" : "话"}`; }

export function buildBookEditionGroups(input: {
  mediaId: string;
  kind: BookKind;
  resources: readonly BookEditionResource[];
  localTasks: readonly LocalDownloadTask[];
  engineTasks: readonly DownloadTask[];
  ownedLocalOutput: (id: string) => string | undefined;
  configuredRoots: readonly string[];
}): BookEditionGroup[] {
  const { mediaId, kind, resources, localTasks, engineTasks, ownedLocalOutput, configuredRoots } = input;
  const groups = new Map<string, { key: string; label: string; units: Map<string, BookUnit> }>();
  const shelfResources = new Map<string, { key: string; label: string; number?: number; title: string; format: BookFormat }>();
  const resourcesById = new Map(resources.map(({ resource }) => [resource.id, resource]));

  function unit(edition: { key: string; label: string }, item: { number?: number; title: string; fallback: string }): BookUnit {
    const group = groups.get(edition.key) ?? { ...edition, units: new Map<string, BookUnit>() };
    groups.set(edition.key, group);
    const key = item.number !== undefined ? `number:${item.number}` : `unknown:${item.fallback}`;
    const existing = group.units.get(key) ?? { key, number: item.number,
      title: item.number !== undefined ? commonUnitTitle(kind, item.number) : item.title, resources: [], files: [] };
    group.units.set(key, existing);
    return existing;
  }

  for (const entry of resources) {
    const { resource, sourceName, config } = entry;
    if (resource.mediaId !== undefined && resource.mediaId !== mediaId || resource.metadata.downloadMode === "external_link") continue;
    const format = bookFormat(kind, resource.format ?? (resource.metadata.downloadMode === "novel_txt" ? "txt"
      : ["manga_cbz", "jmcomic_cbz"].includes(String(resource.metadata.downloadMode)) ? "cbz" : ""));
    const edition = resourceBookEdition(resource, config);
    if (!format || !edition) continue;
    const key = JSON.stringify(["edition", edition, format]);
    const qualifier = [resource.metadata.editionLabel, resource.metadata.groupWord, resource.language].filter((label) => typeof label === "string" && label.trim());
    const label = [...new Set([sourceName, ...qualifier, resource.sourceItemId, format.toUpperCase()])].join(" · ");
    const known = { key, label, format, ...catalogueUnit(kind, resource) };
    shelfResources.set(resource.id, known);
    unit(known, { ...known, fallback: resource.id }).resources.push(entry);
  }

  function localEdition(path: string, sourceName: string, format: BookFormat, edition?: string) {
    const pathKey = downloadOutputPathKey(path) ?? path;
    const folder = pathKey.slice(0, pathKey.lastIndexOf("/"));
    const editionKey = JSON.stringify([edition ? "edition" : "directory", edition ?? folder, format]);
    return groups.get(editionKey) ?? { key: editionKey,
      label: `${sourceName} · ${edition ? "已保存版本" : folder.split("/").pop() || "本地文件"} · ${format.toUpperCase()}` };
  }

  for (const task of localTasks) {
    const reading = task.reading;
    if (task.kind !== kind || reading?.mediaId !== mediaId || task.stage === "failed" || task.stage === "cancelled") continue;
    const format = bookFormat(kind, task.outputPath);
    if (!format || task.stage === "completed" && ownedLocalOutput(task.id) !== task.outputPath) continue;
    const recorded = reading.resourceId ? resourcesById.get(reading.resourceId) : undefined;
    const edition = validBookEdition(reading.bookEdition) ? reading.bookEdition : recorded ? legacyBookEdition(recorded, false) : undefined;
    const group = localEdition(task.outputPath, task.sourceName, format, edition);
    const title = reading.unitTitle ?? task.title;
    const number = kind === "novel"
      ? numberedTitle(kind, title) ?? (reading.resourceId?.startsWith("lnovel:") ? undefined : knownNumber(reading.unitNumber))
      : knownNumber(reading.unitNumber) ?? numberedTitle(kind, title);
    unit(group, { title, number, fallback: reading.resourceId ?? task.id }).files.push({
      collection: "local", id: task.id, path: task.outputPath, allowedRoot: task.directory, status: task.stage === "completed" ? "completed" : "active",
    });
  }

  for (const task of engineTasks) {
    if (task.mediaId !== mediaId || task.state === "failed" || task.state === "cancelled") continue;
    const associated = task.resourceId ? shelfResources.get(task.resourceId) : undefined;
    if (task.state !== "completed") {
      if (associated && task.resourceId) unit(associated, { ...associated, fallback: task.resourceId }).files.push({
        collection: "engine", id: task.id, path: "", allowedRoot: task.directory, status: task.state === "paused" ? "paused" : "active",
      });
      continue;
    }
    const outputs = getCompletedDownloadOutputs(task, configuredRoots);
    for (const output of outputs) {
      const format = bookFormat(kind, output.path);
      if (!format) continue;
      const known = outputs.length === 1 && associated?.format === format ? associated : undefined;
      const group = known ?? localEdition(output.path, task.sourceName || "本地下载", format);
      const filename = output.label.replace(/\.[^.]+$/, "");
      const title = known?.title ?? filename;
      const number = known?.number ?? numberedTitle(kind, filename);
      unit(group, { title, number, fallback: known && task.resourceId ? task.resourceId : output.path }).files.push({
        collection: "engine", id: task.id, path: output.path, allowedRoot: output.allowedRoot, status: "completed",
      });
    }
  }

  return [...groups.values()].map(({ key, label, units }) => ({ key, label,
    units: sortedUnits(units.values()), completed: [...units.values()].filter(({ files }) => files.some((file) => file.status === "completed")).length,
  })).sort((left, right) => right.completed - left.completed || left.label.localeCompare(right.label));
}

function sortedUnits<T extends BookUnit>(values: Iterable<T>): T[] {
  return [...values].sort((left, right) => (left.number ?? Infinity) - (right.number ?? Infinity) || left.title.localeCompare(right.title, undefined, { numeric: true }));
}

export function bookEditionRows(kind: BookKind, groups: readonly BookEditionGroup[], key: string): BookEditionRow[] {
  const selected = groups.find((group) => group.key === key);
  if (!selected) return [];
  const alternatives = new Map<number, BookEditionRow["alternatives"]>();
  for (const group of groups) {
    if (group.key === key) continue;
    for (const { number, resources } of group.units) {
      if (number === undefined || !resources.length) continue;
      const matches = alternatives.get(number) ?? [];
      matches.push(...resources.map((entry) => ({ ...entry, edition: group.label })));
      alternatives.set(number, matches);
    }
  }
  const rows = selected.units.map((unit) => ({ ...unit, alternatives: unit.number === undefined ? [] : alternatives.get(unit.number) ?? [] }));
  const numbers = rows.flatMap(({ number }) => number !== undefined ? [number] : []);
  const explicitlyNumbered = new Set(numbers);
  const integers = numbers.filter((number) => number > 0 && Number.isInteger(number));
  const min = Math.min(...integers);
  const max = Math.max(...integers);
  // Gaps outside the observed range are unknown. Avoid synthesizing thousands
  // of entries for catalogues that use date codes as chapter numbers.
  if (integers.length > 1 && max - min <= 500) {
    for (let number = min; number < max; number++) {
      if (!explicitlyNumbered.has(number)) rows.push({ key: `number:${number}`, number, title: commonUnitTitle(kind, number),
        files: [], resources: [], alternatives: alternatives.get(number) ?? [] });
    }
  }
  return sortedUnits(rows);
}
