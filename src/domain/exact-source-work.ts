import { isConfirmedSourceItemId, isConfirmedSourceType } from "./confirmed-source-work";
import type { Media } from "./media";
import type { SourceConfig } from "./source";
import {
  canonicalSourceItemId, catalogueSourceMediaId, displayNameCatalogueProviderId, isCatalogueSourceMediaId, isSourceDisplayNameIdentity,
  sourceDisplayNameForMedia, sourceDisplayNameKey, type SourceDisplayNameIdentity,
} from "./source-display-name";

export function sourceEndpointRevision(config: SourceConfig): string {
  return config.endpointRevision ?? config.createdAt;
}

export function exactSourceMediaId(config: SourceConfig, itemId: string, identity?: SourceDisplayNameIdentity): string {
  if (isSourceDisplayNameIdentity(identity) && identity.type === config.type &&
    canonicalSourceItemId(identity.type, identity.itemId) === canonicalSourceItemId(identity.type, itemId) &&
    displayNameCatalogueProviderId(config)) {
    return catalogueSourceMediaId(identity);
  }
  return `source:${config.id}:connection:${encodeURIComponent(sourceEndpointRevision(config))}:${itemId}`;
}

export function canReuseLegacySourceMedia(existing: Media, incoming: Media): boolean {
  const { sourceConfigId: configId, sourceType: type, sourceItemId: itemId, sourceProviderId: providerId } = existing.metadata;
  const next = incoming.metadata;
  if (existing.type !== incoming.type || typeof configId !== "string" || !configId || !isConfirmedSourceType(type) ||
    !isConfirmedSourceItemId(type, itemId) || isCatalogueSourceMediaId(existing.id) || existing.id !== `source:${configId}:${itemId}` || next.sourceType !== type ||
    !isConfirmedSourceItemId(type, next.sourceItemId) || canonicalSourceItemId(type, itemId) !== canonicalSourceItemId(type, next.sourceItemId)) return false;

  if (existing.metadata.sourceDisplayName !== undefined) {
    const prior = sourceDisplayNameForMedia(existing);
    const current = sourceDisplayNameForMedia(incoming);
    return !!prior && !!current && sourceDisplayNameKey(prior) === sourceDisplayNameKey(current);
  }
  // Older CopyManga records did not say whether a token scoped the account.
  const prefix = `${type}:`;
  return type !== "copymanga" && next.sourceConfigId === configId && typeof providerId === "string" && providerId === next.sourceProviderId &&
    providerId.startsWith(prefix) && displayNameCatalogueProviderId({ type, url: providerId.slice(prefix.length) }) === providerId;
}
