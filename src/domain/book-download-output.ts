import { sourceEndpointRevision } from "./exact-source-work";
import type { Media } from "./media";
import { joinWindowsPath, sanitizeFileName, sanitizeMobileFileName } from "./organization";
import type { ResourceItem } from "./resource";
import { catalogueSourceMediaId, displayNameCatalogueProviderId, sourceDisplayNameForMedia } from "./source-display-name";
import type { SourceConfig } from "./source";

const encoder = new TextEncoder();

export function bookDownloadUnitSuffix(stem: string): string {
  return stem.match(/ \[[a-f0-9]{24}\]$/u)?.[0] ?? "";
}

async function fingerprint(parts: unknown[]): Promise<string> {
  const bytes = await globalThis.crypto.subtle.digest("SHA-256", encoder.encode(JSON.stringify(parts)));
  return Array.from(new Uint8Array(bytes).subarray(0, 12), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function fitLabel(value: string, limit: number, length: (text: string) => number): string {
  let clipped = "";
  let used = 0;
  for (const point of value) {
    used += length(point);
    if (used > limit) break;
    clipped += point;
  }
  return clipped.replace(/[. ]+$/u, "");
}

export async function bookDownloadOutput(input: {
  root: string;
  title: string;
  filename: string;
  media: Pick<Media, "id" | "metadata">;
  resource: Pick<ResourceItem, "id" | "sourceId" | "sourceItemId">;
  config?: SourceConfig;
}): Promise<{ directory: string; filename: string; path: string }> {
  const { root, title, media, resource, config } = input;
  const mobile = root.startsWith("/") && !root.startsWith("//");
  const sanitize = mobile ? sanitizeMobileFileName : sanitizeFileName;
  const length = (value: string) => mobile ? encoder.encode(value).length : value.length;
  const owner = sourceDisplayNameForMedia(media);
  const sourceRevision = config && displayNameCatalogueProviderId(config) !== resource.sourceId
    ? [config.id, sourceEndpointRevision(config)] : undefined;
  const scope = [owner ? catalogueSourceMediaId(owner) : media.id, resource.sourceId, resource.sourceItemId, sourceRevision];
  const digest = await fingerprint(scope);
  const label = fitLabel(sanitize(title), mobile ? 90 : 52, length) || "未命名作品";
  const directory = joinWindowsPath(root, `${label} [${digest}]`);

  const name = input.filename.trim().replace(/[. ]+$/u, "");
  const extension = name.match(/\.[a-z0-9]{1,8}$/i)?.[0] ?? "";
  const stem = sanitize(extension ? name.slice(0, -extension.length) : name);
  const prefix = `${resource.sourceId}:`;
  const unit = resource.id.startsWith(prefix) ? ["scoped", resource.id.slice(prefix.length)] : ["raw", resource.id];
  const unitSuffix = ` [${await fingerprint(unit)}]`;
  const maxLength = mobile ? 190 : 135;
  const filename = `${fitLabel(stem, maxLength - length(unitSuffix + extension), length)}${unitSuffix}${extension}`;
  return { directory, filename, path: joinWindowsPath(directory, filename) };
}
