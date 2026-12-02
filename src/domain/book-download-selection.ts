import type { ResourceItem } from "./resource";

const editionMark = /网译|網譯|台版|臺版|大陆版|大陸版|简中版|簡中版|繁中版|电子版|電子版|实体版|實體版|重译|重譯|修订版|修訂版|机翻|機翻|官方译本|官方譯本/gu;

export function hasMixedBookEditions(resources: readonly ResourceItem[]): boolean {
  const editions = new Set<string>();
  const unitLabels = new Set<string>();
  const chapters = new Set<number>();
  for (const resource of resources) {
    const title = resource.title.normalize("NFKC");
    const unitLabel = title.replace(editionMark, "").replace(/\(\s*\)/gu, "").trim();
    const titleEdition = [...new Set(title.match(editionMark) ?? [])].sort();
    const editionLabel = typeof resource.metadata.editionLabel === "string" ? resource.metadata.editionLabel : "";
    editions.add(JSON.stringify([resource.sourceId, resource.sourceItemId, resource.format, resource.language, editionLabel, titleEdition]));
    if (editions.size > 1 || unitLabels.has(unitLabel) ||
      (resource.chapter !== undefined && chapters.has(resource.chapter))) return true;
    unitLabels.add(unitLabel);
    if (resource.chapter !== undefined) chapters.add(resource.chapter);
  }
  return false;
}

function bookUnitLabel({ volume, chapter, metadata }: ResourceItem): string {
  const volumeOrder = [volume, metadata.volumeOrder].find((value) => typeof value === "number" && Number.isSafeInteger(value) && value > 0);
  if (volumeOrder !== undefined) return `第 ${volumeOrder} 卷`;
  return typeof chapter === "number" && Number.isFinite(chapter) && chapter >= 0 ? `第 ${chapter} 话` : "";
}

function shortResourceId(id: string): string {
  let hash = 0x811c9dc5;
  for (const character of id) hash = Math.imul(hash ^ character.codePointAt(0)!, 0x01000193) >>> 0;
  return hash.toString(16).padStart(8, "0");
}

export function duplicateBookResourceLabels(resources: readonly ResourceItem[], sourceNames: Readonly<Record<string, string>>): Map<string, string> {
  const groups = new Map<string, ResourceItem[]>();
  for (const resource of resources) {
    const key = resource.title.normalize("NFKC").trim().replace(/\s+/gu, " ");
    const group = groups.get(key);
    if (group) group.push(resource); else groups.set(key, [resource]);
  }

  const labels = new Map<string, string>();
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    const counts = new Map<string, number>();
    const entries = group.map((resource) => {
      const unit = bookUnitLabel(resource);
      const edition = typeof resource.metadata.editionLabel === "string" ? resource.metadata.editionLabel.trim() : "";
      const source = sourceNames[resource.id]?.trim() ?? "";
      const identifier = `编号 ${shortResourceId(resource.id)}`;
      const join = (...parts: string[]) => parts.filter(Boolean).join(" · ");
      const candidates = new Set([unit, join(unit, edition), join(unit, source), join(unit, edition, source), join(unit, identifier)].filter(Boolean));
      for (const candidate of candidates) counts.set(candidate, (counts.get(candidate) ?? 0) + 1);
      return { resource, candidates, fallback: join(unit, identifier) };
    });
    const stableIds = group.map(({ id }) => id).sort();
    for (const { resource, candidates, fallback } of entries) {
      const label = [...candidates].find((candidate) => counts.get(candidate) === 1) ?? `${fallback}-${stableIds.indexOf(resource.id) + 1}`;
      labels.set(resource.id, `${resource.title} · ${label}`);
    }
  }
  return labels;
}
