import { sourceWorkResourceSearchLocation } from "./source-work-link";

const bangumiSite = /^(?:bgm\.tv|bangumi\.tv|chii\.in)$/i;
const bareCatalogueHost = /^(?:bgm\.tv|bangumi\.tv|chii\.in|api\.bgm\.tv|vndb\.org)\//i;
const bangumiPath = /^\/subject\/([1-9]\d{0,14})\/?$/;
const bangumiApiPath = /^\/v0\/subjects\/([1-9]\d{0,14})\/?$/;
const vndbPath = /^\/(v[1-9]\d{0,15})\/?$/i;

function metadataWorkId(value: string): string | undefined {
  const input = value.trim();
  if (!bareCatalogueHost.test(input) && !/^https?:\/\//i.test(input)) return;
  try {
    const url = new URL(bareCatalogueHost.test(input) ? "https://" + input : input);
    if (url.username || url.password || url.port) return;
    if (bangumiSite.test(url.hostname) || url.hostname === "api.bgm.tv") {
      const pattern = url.hostname === "api.bgm.tv" ? bangumiApiPath : bangumiPath;
      const match = pattern.exec(url.pathname);
      return match ? `bangumi:${match[1]}` : undefined;
    }
    if (url.hostname === "vndb.org") {
      const match = vndbPath.exec(url.pathname);
      return match ? `vndb:${match[1].toLowerCase()}` : undefined;
    }
  } catch { /* An invalid URL cannot establish a catalogue identity. */ }
}

export function searchLinkLocation(value: string) {
  const id = metadataWorkId(value);
  return id ? { path: "/media/" + encodeURIComponent(id) } : sourceWorkResourceSearchLocation(value);
}
