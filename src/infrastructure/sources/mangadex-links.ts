const uuidPattern = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const uuid = new RegExp(`^${uuidPattern}$`, "i");
const titlePath = new RegExp(`^/title/(${uuidPattern})(?:/[^/]+)?/?$`, "i");
const apiPath = new RegExp(`^/manga/(${uuidPattern})/?$`, "i");
const website = /^(?:www\.)?mangadex\.org$/i;
const bareHost = /^(?:(?:www|api)\.)?mangadex\.org\//i;

export function isMangaDexLinkInput(value: string): boolean {
  const input = value.trim();
  return /^(?:[a-z][a-z\d+.-]*:\/\/|\/\/|www\.)/i.test(input) || bareHost.test(input);
}

export function normalizeMangaDexId(value: string): string | undefined {
  return uuid.test(value) ? value.toLowerCase() : undefined;
}

export function canonicalMangaDexWorkLink(value: string): string | undefined {
  if (!isMangaDexLinkInput(value)) return;
  const id = mangaDexWorkId(value);
  return id ? `https://mangadex.org/title/${id}` : undefined;
}

/** Extract an identity only. The provider sends requests to its configured API. */
export function mangaDexWorkId(value: string, apiBase?: string): string | undefined {
  const input = value.trim();
  const id = normalizeMangaDexId(input);
  if (id) return id;
  if (!isMangaDexLinkInput(input)) return;
  try {
    const url = new URL(bareHost.test(input) ? "https://" + input : input);
    if (!["https:", "http:"].includes(url.protocol) || url.username || url.password) return;
    if (!url.port && website.test(url.hostname)) return titlePath.exec(url.pathname)?.[1].toLowerCase();
    if ((!url.port && url.hostname === "api.mangadex.org") || (apiBase && url.origin === new URL(apiBase).origin)) {
      return apiPath.exec(url.pathname)?.[1].toLowerCase();
    }
  } catch { /* Malformed links cannot establish a work identity. */ }
}
