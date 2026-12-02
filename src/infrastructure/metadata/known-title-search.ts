import type { MetadataProvider } from "@/application/metadata-ports";
import type { Media, MediaType } from "@/domain/media";
import { verifiedSearchIdentity } from "@/domain/media-titles";
import { abortableRequest } from "./abortable-request";

export const MAX_KNOWN_TITLE_LOOKUPS = 6;

function catalogueProvider(id: string, providers: readonly MetadataProvider[]): MetadataProvider | undefined {
  const catalogue = /^bangumi:[1-9]\d{0,15}$/.test(id) ? "bangumi" : /^vndb:v[1-9]\d{0,15}$/.test(id) ? "vndb" : undefined;
  return catalogue ? providers.find((provider) => provider.id === catalogue) : undefined;
}

export function knownCatalogueIds(ids: string[], providers: readonly MetadataProvider[]): string[] {
  return ids.filter((id) => catalogueProvider(id, providers));
}

export async function* recoverKnownTitles(
  ids: string[], type: MediaType, providers: readonly MetadataProvider[], signal: AbortSignal,
  hasResult: (id: string) => boolean,
): AsyncGenerator<Media> {
  let attempted = 0;
  for (const id of ids) {
    if (signal.aborted || attempted === MAX_KNOWN_TITLE_LOOKUPS) return;
    const provider = catalogueProvider(id, providers);
    if (!provider || hasResult(id)) continue;
    attempted++;
    const item = await abortableRequest(() => provider.getById(id), signal).catch(() => undefined);
    if (!signal.aborted && item && verifiedSearchIdentity(item, id, type)) yield item;
  }
}
