import type { Media } from "./media";
import type { SourceConfig } from "./source";

const workTypes = {
  lnovel: "novel",
  wenku8_epub: "novel",
  mangadex: "manga",
  copymanga: "manga",
  komiic: "manga",
  manhuagui: "manga",
  mangabz: "manga",
} as const;

export type ConfirmedSourceType = keyof typeof workTypes;

export interface ConfirmedSourceWork {
  readonly mediaId: string;
  readonly configId: string;
  readonly configType: ConfirmedSourceType;
  readonly endpoint: string;
  readonly sourceItemId: string;
  readonly title: string;
}

const bangumiId = /^bangumi:[1-9]\d{0,15}$/;
const controls = /[\u0000-\u001f\u007f]/u;
const sourceItemIds: Record<ConfirmedSourceType, RegExp> = {
  lnovel: /^[1-9]\d{0,8}$/,
  wenku8_epub: /^[1-9]\d{0,8}$/,
  mangadex: /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i,
  copymanga: /^[\p{L}\p{N}_-]{1,160}$/u,
  komiic: /^[1-9]\d{0,11}$/,
  manhuagui: /^[1-9]\d{0,11}$/,
  mangabz: /^[1-9]\d{0,11}$/,
};

type SourceCandidateIdentity = { sourceId: string; sourceItemId: string; title: string };

export function isConfirmedSourceType(value: unknown): value is ConfirmedSourceType {
  return typeof value === "string" && Object.prototype.hasOwnProperty.call(workTypes, value);
}

export function isConfirmedSourceItemId(type: ConfirmedSourceType, value: unknown): value is string {
  return typeof value === "string" && sourceItemIds[type].test(value);
}

function safeText(value: unknown, maximum: number): value is string {
  return typeof value === "string" && !!value.trim() && value.length <= maximum && !controls.test(value);
}

function endpointOf(value: string): string | undefined {
  try {
    const url = new URL(value);
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) return;
    return url.origin + url.pathname.replace(/\/+$/u, "");
  } catch { return; }
}

export function confirmedSourceProviderId(configType: ConfirmedSourceType, endpoint: string): string {
  if (configType === "mangabz") return "mangabz:https://mangabz.com";
  return `${configType}:${configType === "wenku8_epub" ? endpoint : new URL(endpoint).origin}`;
}

export function supportsConfirmedSourceWork(media: Pick<Media, "id" | "type">, config: SourceConfig): boolean {
  return bangumiId.test(media.id) && isConfirmedSourceType(config.type) && workTypes[config.type] === media.type &&
    safeText(config.id, 300) && Boolean(endpointOf(config.url));
}

export function makeConfirmedSourceWork(
  media: Pick<Media, "id" | "type">, config: SourceConfig, candidate: SourceCandidateIdentity,
): ConfirmedSourceWork | undefined {
  const endpoint = endpointOf(config.url);
  const configType = config.type;
  if (!endpoint || !isConfirmedSourceType(configType) || !supportsConfirmedSourceWork(media, config) ||
    candidate.sourceId !== confirmedSourceProviderId(configType, endpoint) || !isConfirmedSourceItemId(configType, candidate.sourceItemId) ||
    !safeText(candidate.title.trim(), 500)) return;
  return { mediaId: media.id, configId: config.id, configType, endpoint, sourceItemId: candidate.sourceItemId, title: candidate.title.trim() };
}

export function canConfirmSourceCandidate(media: Pick<Media, "id" | "type">, config: SourceConfig, candidate: SourceCandidateIdentity): boolean {
  return !!makeConfirmedSourceWork(media, config, candidate);
}

export function isConfirmedSourceWork(value: unknown): value is ConfirmedSourceWork {
  if (!value || typeof value !== "object") return false;
  const item = value as Partial<ConfirmedSourceWork>;
  return typeof item.mediaId === "string" && bangumiId.test(item.mediaId) && safeText(item.configId, 300) &&
    isConfirmedSourceType(item.configType) && typeof item.endpoint === "string" && item.endpoint === endpointOf(item.endpoint) &&
    isConfirmedSourceItemId(item.configType, item.sourceItemId) && safeText(item.title, 500);
}

export function matchesConfirmedSourceWork(binding: ConfirmedSourceWork, config: SourceConfig): boolean {
  return binding.configId === config.id && matchesConfirmedSourceEndpoint(binding, config);
}

export function matchesConfirmedSourceEndpoint(binding: ConfirmedSourceWork, config: SourceConfig): boolean {
  return binding.configType === config.type && binding.endpoint === endpointOf(config.url);
}

export function confirmedSourceMediaType(binding: ConfirmedSourceWork): Media["type"] {
  return workTypes[binding.configType];
}

export function confirmedSourceWorkKey(binding: Pick<ConfirmedSourceWork, "mediaId" | "configId">): string {
  return JSON.stringify([binding.mediaId, binding.configId]);
}

export function confirmedSourceWorkFields(binding: ConfirmedSourceWork): ConfirmedSourceWork {
  const { mediaId, configId, configType, endpoint, sourceItemId, title } = binding;
  return { mediaId, configId, configType, endpoint, sourceItemId, title };
}
