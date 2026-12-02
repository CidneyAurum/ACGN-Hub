import { confirmedSourceProviderId, isConfirmedSourceItemId, isConfirmedSourceType, type ConfirmedSourceType } from "./confirmed-source-work";
import type { Media } from "./media";
import type { SourceConfig } from "./source";

export interface SourceDisplayNameIdentity {
  type: ConfirmedSourceType;
  catalogue: string;
  itemId: string;
}

type Catalogue = Omit<SourceDisplayNameIdentity, "itemId">;

export function isSourceDisplayNameIdentity(value: unknown): value is SourceDisplayNameIdentity {
  if (!value || typeof value !== "object" || Array.isArray(value) || Object.keys(value).length !== 3) return false;
  const { type, catalogue, itemId } = value as Partial<SourceDisplayNameIdentity>;
  return isConfirmedSourceType(type) && typeof catalogue === "string" && /^[a-f0-9]{64}$/.test(catalogue) &&
    isConfirmedSourceItemId(type, itemId);
}

export const displayNameCatalogueKey = ({ type, catalogue }: Catalogue): string => `${type}:${catalogue}`;
export const canonicalSourceItemId = (type: ConfirmedSourceType, itemId: string): string => type === "mangadex" ? itemId.toLowerCase() : itemId;
export const sourceDisplayNameKey = (identity: SourceDisplayNameIdentity): string =>
  `source-name:${displayNameCatalogueKey(identity)}:${canonicalSourceItemId(identity.type, identity.itemId)}`;
export const catalogueSourceMediaId = (identity: SourceDisplayNameIdentity): string =>
  `source:catalogue:${displayNameCatalogueKey(identity)}:${canonicalSourceItemId(identity.type, identity.itemId)}`;
export const isCatalogueSourceMediaId = (id: string): boolean => /^source:catalogue:[a-z0-9_]+:[a-f0-9]{64}:[^:]+$/u.test(id);

export function sourceDisplayNameFromKey(key: string): SourceDisplayNameIdentity | undefined {
  const [prefix, type, catalogue, itemId, ...extra] = key.split(":");
  if (prefix !== "source-name" || extra.length) return;
  const identity = { type, catalogue, itemId };
  return isSourceDisplayNameIdentity(identity) ? identity : undefined;
}

export function displayNameCatalogueProviderId(config: Pick<SourceConfig, "url" | "type" | "token">): string | undefined {
  if (!isConfirmedSourceType(config.type) || (config.type === "copymanga" && config.token?.trim())) return;
  try {
    const url = new URL(config.url);
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.search || url.hash) return;
    if (config.type === "mangabz" && (url.protocol !== "https:" || url.port || !["mangabz.com", "www.mangabz.com"].includes(url.hostname))) return;
    return confirmedSourceProviderId(config.type, url.href.replace(/\/+$/u, ""));
  } catch { return undefined; }
}

export async function displayNameCatalogue(config: SourceConfig, selectedProviderId?: string): Promise<Catalogue | undefined> {
  const providerId = displayNameCatalogueProviderId(config);
  if (!isConfirmedSourceType(config.type) || !providerId || (selectedProviderId !== undefined && selectedProviderId !== providerId) ||
    !globalThis.crypto?.subtle) return;
  const bytes = new TextEncoder().encode(JSON.stringify(["acgn-hub.source-display-name.v1", providerId]));
  const digest = await globalThis.crypto.subtle.digest("SHA-256", bytes);
  const catalogue = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
  return { type: config.type, catalogue };
}

export async function sourceDisplayNameIdentity(config: SourceConfig, providerId: string, itemId: string): Promise<SourceDisplayNameIdentity | undefined> {
  if (!isConfirmedSourceType(config.type) || !isConfirmedSourceItemId(config.type, itemId)) return;
  const catalogue = await displayNameCatalogue(config, providerId);
  return catalogue && { ...catalogue, itemId };
}

export function sourceDisplayNameForMedia(media: Pick<Media, "id" | "metadata">): SourceDisplayNameIdentity | undefined {
  const { sourceDisplayName, sourceConfigId, sourceType, sourceItemId } = media.metadata;
  if (!isSourceDisplayNameIdentity(sourceDisplayName) || sourceDisplayName.type !== sourceType ||
    !isConfirmedSourceItemId(sourceDisplayName.type, sourceItemId) ||
    canonicalSourceItemId(sourceDisplayName.type, sourceDisplayName.itemId) !== canonicalSourceItemId(sourceDisplayName.type, sourceItemId) ||
    typeof sourceConfigId !== "string" || !sourceConfigId) return;
  const expected = isCatalogueSourceMediaId(media.id) ? catalogueSourceMediaId(sourceDisplayName) : `source:${sourceConfigId}:${sourceItemId}`;
  if (media.id === expected) return sourceDisplayName;
}

export function displayNameKey(media: Pick<Media, "id" | "metadata">): string {
  const source = sourceDisplayNameForMedia(media);
  return source ? sourceDisplayNameKey(source) : media.id;
}
