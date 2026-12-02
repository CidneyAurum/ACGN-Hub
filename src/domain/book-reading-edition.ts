import { sourceEndpointRevision } from "./exact-source-work";
import type { ResourceItem } from "./resource";
import { displayNameCatalogueProviderId } from "./source-display-name";
import type { SourceConfig } from "./source";

type SourceBook = Pick<ResourceItem, "sourceId" | "sourceItemId" | "metadata">;
const format = "acgn-hub.book-edition.v1";
const groupId = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

function boundedText(value: unknown, max: number): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= max && value.trim() === value && !/[\u0000-\u001f\u007f]/u.test(value);
}

function readEdition(value: unknown): unknown[] | undefined {
  if (!boundedText(value, 4_096)) return;
  try {
    const fields: unknown = JSON.parse(value);
    if (!Array.isArray(fields) || fields.length !== 6 || fields[0] !== format || !boundedText(fields[1], 1_024) ||
      !boundedText(fields[2], 512) || (fields[3] !== null && !boundedText(fields[3], 160))) return;
    const groups: unknown = fields[4];
    if (groups !== null && (!Array.isArray(groups) || groups.length > 32 || !groups.every((id) => typeof id === "string" && groupId.test(id)))) return;
    const connection: unknown = fields[5];
    if (connection !== null && (!Array.isArray(connection) || connection.length !== 2 || !connection.every((s) => boundedText(s, 512)))) return;
    return fields;
  } catch { return undefined; }
}

export function validBookEdition(value: unknown): value is string {
  return readEdition(value) !== undefined;
}

export function resourceBookEdition(resource: SourceBook, config?: SourceConfig): string | undefined {
  const { sourceId, sourceItemId, metadata } = resource;
  if (!boundedText(sourceId, 1_024) || sourceId === "manual" || !boundedText(sourceItemId, 512)) return;
  const mangaDex = sourceId.startsWith("mangadex:");
  const itemId = mangaDex && groupId.test(sourceItemId.toLowerCase()) ? sourceItemId.toLowerCase() : sourceItemId;
  const saved = readEdition(metadata.bookEdition);
  if (!config && saved?.[1] === sourceId && saved[2] === itemId) return JSON.stringify(saved);

  let variant: string | null = null;
  let groups: string[] | null = null;
  if (sourceId.startsWith("copymanga:")) {
    if (boundedText(metadata.groupWord, 160)) variant = metadata.groupWord;
  } else if (mangaDex) {
    const language = typeof metadata.translatedLanguage === "string" ? metadata.translatedLanguage.toLowerCase() : "";
    if (/^[a-z]{2,3}(?:-[a-z0-9]{2,8}){0,2}$/.test(language)) variant = language;
    const ids: unknown = metadata.scanlationGroupIds;
    if (Array.isArray(ids) && ids.length <= 32 && ids.every((id) => typeof id === "string" && groupId.test(id))) groups = [...new Set(ids)].sort();
  }
  const connection = config && displayNameCatalogueProviderId(config) !== sourceId ? [config.id, sourceEndpointRevision(config)] : null;
  const identity = JSON.stringify([format, sourceId, itemId, variant, groups, connection]);
  return validBookEdition(identity) ? identity : undefined;
}

/** A legacy task may only recover its edition from a matching source-scoped raw resource ID. */
export function legacyBookEdition(resource: ResourceItem, catalogueVerified: boolean): string | undefined {
  const { id, sourceId, sourceItemId, metadata } = resource;
  const prefix = `${sourceId}:${sourceItemId}:`;
  const scope = id.startsWith(prefix);
  if (sourceId.startsWith("lnovel:") || sourceId.startsWith("wenku8_epub:")) {
    if (scope) return resourceBookEdition(resource);
  } else if (sourceId === "mangabz:https://mangabz.com") {
    if (id.startsWith(`mangabz:${sourceItemId}:`)) return resourceBookEdition(resource);
  } else if (sourceId.startsWith("copymanga:")) {
    if (scope && metadata.authentication === "public_or_login" && typeof metadata.groupWord === "string" &&
      id.startsWith(`${prefix}${metadata.groupWord}:`) && !readEdition(metadata.bookEdition)?.[5]) return resourceBookEdition(resource);
  } else if (sourceId.startsWith("mangadex:") && catalogueVerified && id.startsWith(`mangadex:${sourceItemId}:`)) {
    return resourceBookEdition(resource);
  }
}
