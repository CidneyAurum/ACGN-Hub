import { defineStore } from "pinia";
import { computed, onScopeDispose, ref, shallowRef } from "vue";
import { z } from "zod";
import { animeOnlineStorageKey, unassignedAnimeEpisode, type AnimeOnlineCatalogueLine, type AnimeOnlineSource, type AnimeOnlineSourceInput } from "@/domain/anime-online";
import { isBangumiNumericId } from "@/domain/anime-episodes";
import { parseAnimeOnlineUrl } from "@/infrastructure/video/anime-online-sources";
import { newId } from "@/shared/runtime";

const catalogueLine = z.object({ providerId: z.literal("girigiri"), lineKey: z.string().min(1).max(256) });
const storedCatalogueLine = z.discriminatedUnion("providerId", [
  catalogueLine,
  catalogueLine.extend({ providerId: z.literal("7sefun") }),
]);
const storedSource = z.object({
  id: z.string().min(1), mediaId: z.string(), episodeId: z.string(),
  label: z.string().min(1).max(120), url: z.string(), kind: z.enum(["direct", "hls", "embed"]),
  verifiedEpisode: z.boolean(), catalogueLine: storedCatalogueLine.optional(),
});
const storedState = z.object({ sources: z.array(storedSource), selected: z.record(z.string(), z.string()),
  preferred: z.record(z.string(), storedCatalogueLine).default({}) });
const readError = "无法读取已保存的在线播放线路。";
const writeError = "无法保存在线播放线路。";

interface AnimeOnlineState {
  sources: AnimeOnlineSource[];
  selected: Record<string, string>;
  preferred: Record<string, AnimeOnlineCatalogueLine>;
}

function emptyState(): AnimeOnlineState { return { sources: [], selected: {}, preferred: {} }; }

function episodeKey(mediaId: string, episodeId: string): string { return JSON.stringify([mediaId, episodeId]); }

function validScope(mediaId: string, episodeId: string): boolean {
  return !!mediaId && mediaId.length <= 256 && mediaId.trim() === mediaId && !/[\u0000-\u001f\u007f]/.test(mediaId) &&
    (episodeId === unassignedAnimeEpisode || isBangumiNumericId(episodeId));
}

function requireScope(mediaId: string, episodeId: string): void {
  if (!validScope(mediaId, episodeId)) throw new Error("请先选择作品和剧集。");
}

function readState(): AnimeOnlineState {
  try {
    const raw = window.localStorage.getItem(animeOnlineStorageKey);
    if (raw === null) return emptyState();
    const parsed = storedState.parse(JSON.parse(raw));
    const ids = new Set<string>();
    const retiredIds = new Set<string>();
    const sources: AnimeOnlineSource[] = [];
    for (const { catalogueLine: line, ...row } of parsed.sources) {
      if (ids.has(row.id)) throw new Error(readError);
      ids.add(row.id);
      if (line?.providerId === "7sefun") {
        retiredIds.add(row.id);
        continue;
      }
      const playback = parseAnimeOnlineUrl(row.url, row.kind);
      if (!playback || !validScope(row.mediaId, row.episodeId)) throw new Error(readError);
      sources.push({
        ...row, ...playback, verifiedEpisode: canVerify(row.kind, row.episodeId) && row.verifiedEpisode,
        ...(line ? { catalogueLine: line } : {}),
      });
    }
    const selected = Object.fromEntries(Object.entries(parsed.selected).filter(([, id]) => !retiredIds.has(id)));
    const preferred = Object.fromEntries(Object.entries(parsed.preferred).flatMap(([mediaId, line]) =>
      line.providerId === "girigiri" ? [[mediaId, line] as const] : [],
    ));
    return { sources, selected, preferred };
  } catch (cause) { throw new Error(readError, { cause }); }
}

function withinEpisode(source: AnimeOnlineSource, mediaId: string, episodeId: string): boolean {
  return source.mediaId === mediaId && source.episodeId === episodeId;
}

function episodeSources(current: AnimeOnlineState, mediaId: string, episodeId: string): AnimeOnlineSource[] {
  return current.sources.filter((source) => withinEpisode(source, mediaId, episodeId));
}

function selectedSource(current: AnimeOnlineState, mediaId: string, episodeId: string): AnimeOnlineSource | undefined {
  const sources = episodeSources(current, mediaId, episodeId);
  const selected = current.selected[episodeKey(mediaId, episodeId)];
  return sources.find(({ id }) => id === selected) ?? sources[0];
}

function canVerify(kind: AnimeOnlineSource["kind"], episodeId: string): boolean {
  return kind !== "embed" && episodeId !== unassignedAnimeEpisode;
}

export const useAnimeOnlineStore = defineStore("anime-online", () => {
  const state = shallowRef<AnimeOnlineState>(emptyState());
  const error = ref("");
  const readable = computed(() => error.value !== readError);

  function refresh(): void {
    try { state.value = readState(); error.value = ""; }
    catch { error.value = readError; }
  }

  function onStorage(event: StorageEvent): void {
    if (event.key === null || event.key === animeOnlineStorageKey) refresh();
  }

  if (typeof window !== "undefined") {
    refresh();
    if (typeof window.addEventListener === "function") {
      window.addEventListener("storage", onStorage);
      onScopeDispose(() => window.removeEventListener("storage", onStorage));
    }
  }

  function sourcesFor(mediaId: string, episodeId: string): AnimeOnlineSource[] {
    return episodeSources(state.value, mediaId, episodeId);
  }

  function selectedFor(mediaId: string, episodeId: string): AnimeOnlineSource | undefined {
    return selectedSource(state.value, mediaId, episodeId);
  }

  function preferredLineFor(mediaId: string): AnimeOnlineCatalogueLine | undefined {
    return Object.prototype.hasOwnProperty.call(state.value.preferred, mediaId) ? state.value.preferred[mediaId] : undefined;
  }

  async function commit<T>(change: (current: AnimeOnlineState) => T): Promise<T> {
    const write = () => {
      const current = readState();
      const result = change(current);
      window.localStorage.setItem(animeOnlineStorageKey, JSON.stringify({
        sources: current.sources.map(({ playbackUrl: _derived, ...row }) => row), selected: current.selected, preferred: current.preferred,
      }));
      state.value = current;
      error.value = "";
      return result;
    };
    try {
      const locks = window.navigator?.locks;
      return locks ? await locks.request(animeOnlineStorageKey, write) : write();
    } catch (cause) {
      error.value = cause instanceof Error && cause.message === readError ? readError : writeError;
      throw new Error(error.value, { cause });
    }
  }

  async function saveSource(mediaId: string, episodeId: string, input: AnimeOnlineSourceInput,
    options: { ifEmpty?: boolean; rememberLine?: boolean } = {}): Promise<AnimeOnlineSource> {
    requireScope(mediaId, episodeId);
    const address = parseAnimeOnlineUrl(input.url, input.kind);
    if (!address) throw new Error("请填写有效的 HTTPS 视频、HLS 地址或 B 站公开投稿链接。");
    const label = input.label?.replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, 120);
    const line = canVerify(address.kind, episodeId) && catalogueLine.safeParse(input.catalogueLine);
    const identity = line && line.success ? line.data : undefined;
    return commit((current) => {
      const existing = options.ifEmpty && selectedSource(current, mediaId, episodeId);
      if (existing) return existing;
      const previousIndex = current.sources.findIndex((source) => withinEpisode(source, mediaId, episodeId) &&
        ((source.kind === address.kind && source.url === address.url) || (identity &&
          source.catalogueLine?.providerId === identity.providerId && source.catalogueLine.lineKey === identity.lineKey)));
      const previous = current.sources[previousIndex];
      const sourceLine = identity ?? previous?.catalogueLine;
      const source: AnimeOnlineSource = {
        ...address, id: previous?.id ?? newId(), mediaId, episodeId,
        label: label || previous?.label || (address.kind === "embed" ? "B 站公开投稿" : new URL(address.url).hostname),
        verifiedEpisode: canVerify(address.kind, episodeId) && (input.verifiedEpisode ?? previous?.verifiedEpisode ?? false),
        ...(sourceLine ? { catalogueLine: sourceLine } : {}),
      };
      if (previousIndex === -1) current.sources.push(source);
      else current.sources[previousIndex] = source;
      current.selected[episodeKey(mediaId, episodeId)] = source.id;
      if (options.rememberLine && source.catalogueLine) {
        current.preferred = { ...current.preferred, [mediaId]: source.catalogueLine };
      }
      return source;
    });
  }

  async function refreshSource(previous: AnimeOnlineSource, input: AnimeOnlineSourceInput): Promise<void> {
    const { mediaId, episodeId } = previous;
    requireScope(mediaId, episodeId);
    const address = parseAnimeOnlineUrl(input.url, input.kind);
    if (!address || address.kind === "embed" || !input.catalogueLine) return;
    const line = input.catalogueLine;
    await commit((current) => {
      // A lookup can finish after another window changed, removed or confirmed the selection.
      const selected = selectedSource(current, mediaId, episodeId);
      if (!selected || selected.id !== previous.id || selected.url !== previous.url || selected.verifiedEpisode
        || selected.catalogueLine?.providerId !== line.providerId || selected.catalogueLine.lineKey !== line.lineKey) return;
      if (episodeSources(current, mediaId, episodeId).some((source) => source.url === address.url)) return;
      Object.assign(selected, address);
    });
  }

  async function selectSource(mediaId: string, episodeId: string, id: string): Promise<void> {
    requireScope(mediaId, episodeId);
    await commit((current) => {
      const source = episodeSources(current, mediaId, episodeId).find((source) => source.id === id);
      if (source) {
        current.selected[episodeKey(mediaId, episodeId)] = id;
        if (source.catalogueLine) current.preferred = { ...current.preferred, [mediaId]: source.catalogueLine };
      }
    });
  }

  async function removeSource(mediaId: string, episodeId: string, id: string): Promise<void> {
    requireScope(mediaId, episodeId);
    await commit((current) => {
      current.sources = current.sources.filter((source) => source.id !== id || !withinEpisode(source, mediaId, episodeId));
      const key = episodeKey(mediaId, episodeId);
      if (current.selected[key] === id) delete current.selected[key];
    });
  }

  return { error, readable, refresh, sourcesFor, selectedFor, preferredLineFor, saveSource, refreshSource, selectSource, removeSource };
});
