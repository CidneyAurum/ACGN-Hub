const officialHost = "lnovel.animes.garden";
const officialOrigin = "https://" + officialHost;
const bareOfficialHost = /^lnovel\.animes\.garden\//i;
const numericId = /^\d{1,9}$/;
const workPath = /^\/(?:api\/bili\/|bili\/)?novel\/(\d{1,9})(?:\.html)?\/?$/;

export function isLNovelLinkInput(value: string): boolean {
  const input = value.trim();
  return /^(?:[a-z][a-z\d+.-]*:\/\/|\/\/|www\.)/i.test(input) || bareOfficialHost.test(input);
}

function linkFromInput(input: string): URL | undefined {
  try {
    const url = new URL(bareOfficialHost.test(input) ? "https://" + input : input);
    if (!["https:", "http:"].includes(url.protocol) || url.username || url.password) return;
    return url;
  } catch { /* Only a valid work link can supply an ID. */ }
}

function positiveId(value: string | undefined): number | undefined {
  if (value && numericId.test(value) && Number(value) > 0) return Number(value);
}

function isOfficialHost(link: URL): boolean {
  return !link.port && link.hostname === officialHost;
}

export function usesOfficialLNovelOrigin(value: string): boolean {
  return linkFromInput(value.trim())?.origin === officialOrigin;
}

export function canonicalLNovelWorkLink(value: string): string | undefined {
  const link = linkFromInput(value.trim());
  if (!link || !isOfficialHost(link)) return;
  const id = positiveId(workPath.exec(link.pathname)?.[1]);
  return id === undefined ? undefined : `${officialOrigin}/bili/novel/${id}`;
}

/** The link establishes an ID; the adapter still calls its configured API. */
export function lNovelWorkIdFromInput(value: string, baseUrl?: string): number | undefined {
  const input = value.trim();
  const directId = positiveId(input);
  if (directId !== undefined) return directId;
  const link = linkFromInput(input);
  if (!link) return;
  try {
    const configuredOrigin = baseUrl ? new URL(baseUrl).origin : undefined;
    if (isOfficialHost(link) && (!configuredOrigin || configuredOrigin === officialOrigin)
      || link.origin === configuredOrigin || /(?:^|\.)linovelib\.com$/i.test(link.hostname)) {
      return positiveId(workPath.exec(link.pathname)?.[1]);
    }
  } catch { /* A bad source address cannot establish a work identity. */ }
}
