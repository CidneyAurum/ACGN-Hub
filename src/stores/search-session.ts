import { ref } from "vue";
import { defineStore } from "pinia";
import type { SearchCandidate } from "@/application/metadata-ports";
import type { MediaType } from "@/domain/media";
import { isMedia } from "@/infrastructure/library/local-storage-media-repository";

const STORAGE_KEY = "acgn-hub.search-session.v1";
const SEARCH_VIEW_KEY = "acgn-hub.search-view.v1";
const TTL_MS = 30 * 60 * 1000;
const CLOCK_SKEW_MS = 60 * 1000;

interface StoredCandidate extends SearchCandidate {
  storedAt: number;
}

interface StoredSearchView {
  keyword: string;
  type: MediaType;
  person?: string;
  candidates: SearchCandidate[];
  storedAt: number;
}

export const useSearchSessionStore = defineStore("search-session", () => {
  const entries = ref<Record<string, StoredCandidate>>({});
  const searchView = ref<StoredSearchView>();

  initialize();

  function remember(candidates: SearchCandidate[]): void {
    const next = { ...entries.value };
    const storedAt = Date.now();
    for (const candidate of candidates.filter(isCandidate)) next[candidate.media.id] = { ...candidate, storedAt };
    entries.value = prune(next);
    persist();
  }

  function rememberSearch(keyword: string, type: MediaType, candidates: SearchCandidate[], person?: string): void {
    remember(candidates);
    searchView.value = { keyword: keyword.trim(), type, ...(person ? { person } : {}),
      candidates: candidates.filter((item) => isRestorableSearchMatch(item, type)), storedAt: Date.now() };
    persistSearchView();
  }

  function restoreSearch(): Omit<StoredSearchView, "storedAt"> | undefined {
    const value = searchView.value;
    if (!value || !isFresh(value.storedAt) || !value.keyword.trim()) return undefined;
    return { keyword: value.keyword, type: value.type, candidates: value.candidates, ...(value.person ? { person: value.person } : {}) };
  }

  function clearSearch(): void {
    searchView.value = undefined;
    if (typeof window === "undefined") return;
    try {
      window.sessionStorage.removeItem(SEARCH_VIEW_KEY);
    } catch {
      // 会话缓存不可用时仍可使用内存结果。
    }
  }

  function find(mediaId: string): SearchCandidate | undefined {
    const item = Object.prototype.hasOwnProperty.call(entries.value, mediaId) ? entries.value[mediaId] : undefined;
    if (!item || !isFresh(item.storedAt)) return undefined;
    return { media: item.media, score: item.score, reason: item.reason };
  }

  function relatedTo(current: SearchCandidate["media"]): SearchCandidate["media"][] {
    // Stay within the recently browsed catalog. Opening a work must not trigger
    // extra searches or expose private source records in recommendations.
    const tags = (media: SearchCandidate["media"]) => {
      const raw = media.metadata.raw as { tags?: unknown } | undefined;
      const values = media.metadata.tags ?? raw?.tags;
      if (!Array.isArray(values)) return [];
      return values.flatMap((value) => {
        const tag = typeof value === "string" ? value : value?.name;
        return typeof tag === "string" && tag ? [tag] : [];
      });
    };
    const own = new Set(tags(current));
    const rank = (media: SearchCandidate["media"]) =>
      tags(media).filter((name) => own.has(name)).length * 2 + Number(!!current.releaseYear && current.releaseYear === media.releaseYear);
    return Object.values(entries.value).filter(({ media, storedAt }) =>
      isFresh(storedAt) && media.id !== current.id && media.type === current.type &&
      media.id.startsWith("bangumi:") && media.coverUrl && !(media.metadata.raw as { nsfw?: boolean } | undefined)?.nsfw)
      .map(({ media }) => ({ media, rank: rank(media) }))
      .sort((a, b) => b.rank - a.rank).slice(0, 6).map(({ media }) => media);
  }

  function initialize(): void {
    if (typeof window === "undefined") return;
    try {
      const parsed: unknown = JSON.parse(window.sessionStorage.getItem(STORAGE_KEY) ?? "{}");
      entries.value = prune(parsed);
    } catch {
      entries.value = {};
    }
    try {
      searchView.value = parseSearchView(JSON.parse(window.sessionStorage.getItem(SEARCH_VIEW_KEY) ?? "null"));
    } catch {
      searchView.value = undefined;
    }
  }

  function persist(): void {
    if (typeof window === "undefined") return;
    try {
      window.sessionStorage.setItem(STORAGE_KEY, JSON.stringify(entries.value));
    } catch {
      // 会话缓存不可用时仍可使用内存结果。
    }
  }

  function persistSearchView(): void {
    if (typeof window === "undefined") return;
    try {
      if (searchView.value) window.sessionStorage.setItem(SEARCH_VIEW_KEY, JSON.stringify(searchView.value));
    } catch {
      // 会话缓存不可用时仍可使用内存结果。
    }
  }

  function prune(value: unknown): Record<string, StoredCandidate> {
    if (!isRecord(value)) return {};
    const valid = Object.values(value)
      .filter((item): item is StoredCandidate => isCandidate(item) && isFresh((item as StoredCandidate).storedAt))
      .sort((left, right) => right.storedAt - left.storedAt)
      .slice(0, 500);
    const unique = new Map<string, StoredCandidate>();
    for (const item of valid) if (!unique.has(item.media.id)) unique.set(item.media.id, item);
    return Object.fromEntries(unique);
  }

  return { remember, rememberSearch, restoreSearch, clearSearch, find, relatedTo };
});

function isMediaType(value: unknown): value is MediaType {
  return value === "anime" || value === "manga" || value === "novel" || value === "visual_novel";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isFresh(value: unknown): value is number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) return false;
  const age = Date.now() - value;
  return age >= -CLOCK_SKEW_MS && age <= TTL_MS;
}

function isCandidate(value: unknown): value is SearchCandidate {
  if (!isRecord(value) || !isMedia(value.media) || typeof value.score !== "number" || !Number.isFinite(value.score)) return false;
  if (value.reason === "author") {
    const { authorId, authorName } = value.media.metadata;
    return typeof authorId === "string" && /^[1-9]\d*$/.test(authorId) && typeof authorName === "string" && Boolean(authorName.trim());
  }
  return typeof value.reason === "string" && ["exact", "alias", "confirmed_alias", "prefix", "contains", "pinyin", "fuzzy"].includes(value.reason);
}

function isRestorableSearchMatch(item: unknown, type: unknown): item is SearchCandidate {
  // Source bindings may change. A hit that only depends on one is ranked again
  // against the current source settings when the search is reopened.
  return isCandidate(item) && item.media.type === type && item.reason !== "confirmed_alias";
}

function parseSearchView(value: unknown): StoredSearchView | undefined {
  if (!isRecord(value) || typeof value.keyword !== "string" || !value.keyword.trim() || !isMediaType(value.type) ||
    !Array.isArray(value.candidates) || !isFresh(value.storedAt) ||
    (value.person !== undefined && (typeof value.person !== "string" || !/^\d+$/.test(value.person)))) return undefined;
  return {
    keyword: value.keyword,
    type: value.type,
    ...(value.person ? { person: value.person } : {}),
    candidates: value.candidates.filter((item): item is SearchCandidate => isRestorableSearchMatch(item, value.type)),
    storedAt: value.storedAt,
  };
}
