import type { AnimeOnlineCandidate, AnimeOnlineSource, AnimeOnlineSourceKind } from "@/domain/anime-online";
import { isEpisodeNumber } from "@/domain/anime-episodes";
import type { ResourceItem } from "@/domain/resource";
import { createResourceRepository } from "@/infrastructure/database/create-resource-repository";
import { abortableRequest } from "@/infrastructure/metadata/abortable-request";
import { parsePublicVideoInput, PublicVideoSourceProvider } from "@/infrastructure/sources/public-video-source-provider";
import { throwIfAborted } from "@/shared/abort-signals";

type PlaybackAddress = Pick<AnimeOnlineSource, "url" | "playbackUrl" | "kind">;

const maxAddressLength = 4096;
const reservedHostname = /(?:^|\.)(?:localhost|localdomain|local|internal|onion|home\.arpa)$/i;
const ipv4Literal = /^(?:\d{1,3}\.){3}\d{1,3}$/;
const hostPattern = /^(?:[a-z\d](?:[a-z\d-]*[a-z\d])?\.)+[a-z\d](?:[a-z\d-]*[a-z\d])?$/i;
const unknownEpisodeNotice = "请先核对作品和集数。";
const sevenPlaybackCredential = /^(?:dis_[kt]|hdnea|hdnts|__gda__|.*(?:token|signature|expires?|auth[_-]?key|secret)|(?:sig|key|vkey|rkey|session))$/i;

export function parseAnimeOnlineUrl(value: string, expected?: AnimeOnlineSourceKind): PlaybackAddress | undefined {
  const input = value.trim();
  if (!input || input.length > maxAddressLength || /[\u0000-\u001f\u007f]/.test(input)) return;
  const publicVideo = parsePublicVideoInput(input);
  if (publicVideo) {
    if (expected !== undefined && expected !== "embed") return;
    const player = new URL("https://player.bilibili.com/player.html");
    player.searchParams.set("bvid", publicVideo.bvid);
    player.searchParams.set("page", String(publicVideo.page));
    player.searchParams.set("autoplay", "0");
    return { kind: "embed", url: publicVideo.url, playbackUrl: player.href };
  }
  if (expected === "embed") return;

  let source: URL;
  try { source = new URL(input); } catch { return; }
  if (source.protocol !== "https:" || source.username || source.password || source.port ||
      !hostPattern.test(source.hostname) || reservedHostname.test(source.hostname) || ipv4Literal.test(source.hostname)) return;
  const detected = /\.m3u8$/i.test(source.pathname) ? "hls" : /\.(?:mp4|webm|m4v)$/i.test(source.pathname) ? "direct" : undefined;
  if (expected && detected && expected !== detected) return;
  const kind = expected ?? detected;
  if (!kind) return;
  source.hash = "";
  if (source.href.length > maxAddressLength) return;
  return { kind, url: source.href, playbackUrl: source.href };
}

export function parseSevenColorMediaUrl(value: string): PlaybackAddress | undefined {
  const address = parseAnimeOnlineUrl(value);
  if (!address || address.kind === "embed") return;
  const parameters = new URL(address.url).searchParams.keys();
  if (![...parameters].some((key) => sevenPlaybackCredential.test(key))) return address;
}

function shortText(value: unknown, limit = 200): string | undefined {
  if (typeof value !== "string") return;
  const clean = value.replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, limit);
  return clean || undefined;
}

function candidate(label: string, address: PlaybackAddress, metadata: Record<string, unknown>, needsReview: boolean): AnimeOnlineCandidate {
  const warnings = Array.isArray(metadata.warnings) ? metadata.warnings.flatMap((value) => shortText(value) ?? []).slice(0, 8) : [];
  if (needsReview && !warnings.includes(unknownEpisodeNotice)) warnings.push(unknownEpisodeNotice);
  const durationLabel = shortText(metadata.durationLabel, 40);
  const uploader = shortText(metadata.uploader, 100);
  return { id: address.url, label, url: address.url, kind: address.kind, warnings,
    ...(durationLabel ? { durationLabel } : {}), ...(uploader ? { uploader } : {}) };
}

function distinctCandidates(rows: AnimeOnlineCandidate[]): AnimeOnlineCandidate[] {
  const unique = new Map<string, AnimeOnlineCandidate>();
  for (const row of rows) if (!unique.has(row.id)) unique.set(row.id, row);
  return [...unique.values()];
}

export function animeOnlineCandidateFromResource(resource: ResourceItem, episodeNumber?: number): AnimeOnlineCandidate | undefined {
  if (resource.protocol !== "http") return;
  if (isEpisodeNumber(resource.episode) && episodeNumber !== undefined && resource.episode !== episodeNumber) return;
  const format = resource.format?.trim();
  const hint = format && /^(?:hls|m3u8)$/i.test(format) ? "hls" : format && /^(?:mp4|webm|m4v)$/i.test(format) ? "direct" : undefined;
  const address = parseAnimeOnlineUrl(resource.targetUrl) ?? (hint ? parseAnimeOnlineUrl(resource.targetUrl, hint) : undefined);
  if (!address) return;
  const needsReview = address.kind === "embed" || !isEpisodeNumber(episodeNumber) || resource.episode !== episodeNumber;
  return candidate(shortText(resource.title) ?? "已保存资源", address, resource.metadata, needsReview);
}

export function animeOnlineCandidatesFromResources(mediaId: string, resources: readonly ResourceItem[], episodeNumber?: number): AnimeOnlineCandidate[] {
  return distinctCandidates(resources.flatMap((resource) => resource.mediaId === mediaId
    ? animeOnlineCandidateFromResource(resource, episodeNumber) ?? [] : []));
}

export async function savedAnimeOnlineCandidates(mediaId: string, episodeNumber?: number, signal?: AbortSignal): Promise<AnimeOnlineCandidate[]> {
  throwIfAborted(signal);
  if (!mediaId.trim()) return [];
  const repository = await abortableRequest(createResourceRepository, signal);
  const resources = await abortableRequest(() => repository.listForMedia(mediaId), signal);
  return animeOnlineCandidatesFromResources(mediaId, resources, episodeNumber);
}

/** Query the existing public-search endpoint; resolving a source never invokes the download inspector. */
export async function searchPublicAnimeVideos(keyword: string, signal?: AbortSignal): Promise<AnimeOnlineCandidate[]> {
  throwIfAborted(signal);
  const query = keyword.trim();
  if (!query) return [];
  const known = parsePublicVideoInput(query);
  const address = known && parseAnimeOnlineUrl(query, "embed");
  if (known && address) return [candidate(known.itemId, address, {}, true)];
  if (query.length > 160 || /[\u0000-\u001f\u007f]/.test(query) || /^(?:[a-z][a-z\d+.-]*:\/\/|[a-z]:\\|file:|blob:|data:|javascript:)/i.test(query)) {
    throw new Error("请输入番剧名称、BV 号或 B 站公开投稿链接。");
  }

  const results = await new PublicVideoSourceProvider().search({ keyword: query, aliases: [], mediaType: "anime", signal });
  return distinctCandidates(results.flatMap((result) => {
    const source = typeof result.raw?.sourceUrl === "string" ? result.raw.sourceUrl : result.sourceItemId;
    const address = parseAnimeOnlineUrl(source, "embed");
    return address ? [candidate(shortText(result.title) ?? result.sourceItemId, address, result.raw ?? {}, true)] : [];
  }));
}
