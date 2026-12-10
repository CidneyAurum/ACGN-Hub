<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import MediaPoster from "@/components/MediaPoster.vue";
import SourceGuide from "@/components/SourceGuide.vue";
import { searchSourceCandidates, type SourceCandidate, type SourceFailure, type SourceSearchProgress } from "@/application/resource-discovery";
import { filterSourcesForPlatform, getSourcePriority, sourcePlatformUnavailableReason, sourceSupportsType } from "@/infrastructure/sources/source-catalog";
import { useSourceConfigStore } from "@/stores/source-config";
import { useMediaLibraryStore } from "@/stores/media-library";
import { useSearchSessionStore } from "@/stores/search-session";
import type { Media, MediaType } from "@/domain/media";
import type { SourceConfig } from "@/domain/source";
import type { SourceProvider } from "@/application/source-ports";
import { createSourceProvider } from "@/infrastructure/sources/create-source-provider";
import { isAndroidRuntime, isTauriRuntime } from "@/shared/runtime";
import { openUrl } from "@tauri-apps/plugin-opener";
import { DEFAULT_RESOURCE_SOURCE_CONFIGS } from "@/infrastructure/sources/default-sources";
import { isNovelWorkCatalogue } from "@/domain/source-title-evidence";
import { normalizeSourceTitle } from "@/infrastructure/sources/source-matching";
import { identifySourceWorkLink, sourceMatchesWorkLink } from "@/infrastructure/sources/source-work-links";
import { sourceWorkResourceSearchLocation } from "@/router/source-work-link";
import { canConfirmSourceCandidate, matchesConfirmedSourceWork, supportsConfirmedSourceWork } from "@/domain/confirmed-source-work";
import { useConfirmedSourceWorksStore } from "@/stores/confirmed-source-works";
import { useMediaTitlesStore } from "@/stores/media-titles";
import { sourceDisplayNameIdentity } from "@/domain/source-display-name";
import { exactSourceMediaId, sourceEndpointRevision } from "@/domain/exact-source-work";

const route = useRoute();
const router = useRouter();
const sources = useSourceConfigStore();
const library = useMediaLibraryStore();
const session = useSearchSessionStore();
const confirmedSourceWorks = useConfirmedSourceWorksStore();
const mediaTitles = useMediaTitlesStore();
const type = ref<MediaType>("anime");
const keyword = ref("");
const selectedSourceId = ref("");
const loading = ref(false);
const selecting = ref("");
const searched = ref(false);
const error = ref("");
const candidates = ref<SourceCandidate[]>([]);
const homonymousNovels = computed(() => {
  const seen = new Set<string>();
  const repeated = new Set<string>();
  if (type.value !== "novel") return repeated;
  for (const choice of candidates.value) {
    if (!isNovelWorkCatalogue(choice.config.type)) continue;
    const title = normalizeSourceTitle(choice.candidate.title);
    if (seen.has(title)) repeated.add(title);
    seen.add(title);
  }
  return repeated;
});
const failures = ref<SourceFailure[]>([]);
const nextPages = ref(new Map<string, { config: SourceConfig; page: number; error?: string }>());
const loadingPageSourceId = ref("");
const searchedSourceNames = ref<string[]>([]);
const completedSourceCount = ref(0);
const searchCancelled = ref(false);
let requestGeneration = 0;
let selectionToken = 0;
let sourceInitializationFinished = false;
let disposed = false;
let activeRequests = new Map<string, AbortController>();
function trackRequests(configs: SourceConfig[]): (config: SourceConfig) => AbortSignal | undefined {
  const requests = new Map(configs.map((config) => [config.id, new AbortController()]));
  activeRequests = requests;
  return (config) => requests.get(config.id)?.signal;
}
function abortRequests(): void {
  for (const controller of activeRequests.values()) controller.abort();
  activeRequests.clear();
}
// Keep per-query adapter observations (such as upstream page size) across
// "load more" and same-page retry; a new query gets fresh adapter instances.
const searchProviders = new Map<string, { identity: string; provider: SourceProvider }>();
// Operational fields identify a query. Renaming a source or recording health
// must not discard its results, while disable/edit/re-enable cannot revive an
// in-flight response from the previous configuration.
const querySources = new Map<string, string>();
let queryBindings: ReadonlyMap<string, string> | undefined;
function sourceIdentity(config: SourceConfig): string {
  return JSON.stringify([config.id, config.type, config.url, config.token ?? "", config.enabled, config.connectionRevision]);
}
function searchProvider(config: SourceConfig): SourceProvider {
  const identity = sourceIdentity(config);
  let cached = searchProviders.get(config.id);
  if (!cached || cached.identity !== identity) {
    cached = { identity, provider: createSourceProvider(config) };
    searchProviders.set(config.id, cached);
  }
  return cached.provider;
}
function currentQuerySource(config: SourceConfig): boolean {
  const identity = sourceIdentity(config);
  return querySources.get(config.id) === identity && enabledSources.value.some((source) => source.id === config.id && sourceIdentity(source) === identity);
}
interface SearchContext { type: MediaType; keyword: string; sourceId: string; forWork: string }
const resultContext = ref<SearchContext>();
const types: Array<{ value: MediaType; label: string }> = [
  { value: "anime", label: "动画" }, { value: "manga", label: "漫画" },
  { value: "novel", label: "小说" }, { value: "visual_novel", label: "Galgame" },
];
const bindingId = computed(() => typeof route.query.forWork === "string" && /^bangumi:[1-9]\d{0,15}$/.test(route.query.forWork) ? route.query.forWork : "");
const bindingMedia = computed(() => {
  if (!bindingId.value) return;
  const media = session.find(bindingId.value)?.media ?? library.items.find((item) => item.id === bindingId.value);
  return media?.type === type.value ? media : undefined;
});
const bindingTitle = computed(() => bindingMedia.value ? mediaTitles.displayTitle(bindingMedia.value) : "");
const linkedWork = computed(() => identifySourceWorkLink(keyword.value));
const categorySources = computed(() => [...sources.configs, ...DEFAULT_RESOURCE_SOURCE_CONFIGS.filter((preset) =>
  (preset.type === "vndb_release" || sourceSupportsType(preset, "visual_novel") && preset.type !== "rss"
    || ["lnovel", "wenku8_epub", "author_novel"].includes(preset.type) || preset.type === linkedWork.value?.provider
    || (bindingMedia.value && supportsConfirmedSourceWork(bindingMedia.value, preset))) &&
  !sources.configs.some((config) => config.id === preset.id || config.type === preset.type && config.url.replace(/\/+$/, "") === preset.url.replace(/\/+$/, "")))].filter((config) =>
  sourceSupportsType(config, type.value) && (!bindingId.value || (bindingMedia.value && supportsConfirmedSourceWork(bindingMedia.value, config))))
  .sort((left, right) => Number(right.enabled) - Number(left.enabled) || getSourcePriority(left, type.value) - getSourcePriority(right, type.value)));
const compatibleSources = computed(() => filterSourcesForPlatform(categorySources.value));
const unavailableSources = computed(() => categorySources.value.filter((source) => sourcePlatformUnavailableReason(source)));
const selectedSource = computed(() => compatibleSources.value.find((source) => source.id === selectedSourceId.value));
const enabledSources = computed(() => compatibleSources.value.filter((source) => source.enabled));
const searchingAll = computed(() => selectedSourceId.value === "all");
const currentBindings = computed(() => {
  if (!bindingMedia.value) return [];
  const scope = searchingAll.value ? compatibleSources.value : selectedSource.value ? [selectedSource.value] : [];
  return confirmedSourceWorks.list(bindingMedia.value.id).flatMap((binding) => {
    const config = scope.find((config) => matchesConfirmedSourceWork(binding, config));
    return config ? [{ binding, sourceName: config.name }] : [];
  });
});
const linkedWorkDestination = computed(() => {
  const work = linkedWork.value;
  if (!work || (type.value === work.type && selectedSource.value && sourceMatchesWorkLink(selectedSource.value, work))) return;
  return sourceWorkResourceSearchLocation(work.url);
});
function canBind(choice: SourceCandidate): boolean {
  return !!bindingMedia.value && canConfirmSourceCandidate(bindingMedia.value, choice.config, choice.candidate);
}
const publicSearchUrl = computed(() => `https://search.bilibili.com/all?keyword=${encodeURIComponent(keyword.value.trim())}`);

async function openPublicSearch(): Promise<void> {
  try {
    if (isTauriRuntime()) await openUrl(publicSearchUrl.value);
    else window.open(publicSearchUrl.value, "_blank", "noopener,noreferrer");
  } catch (cause) { error.value = cause instanceof Error ? cause.message : "无法打开B站搜索页面"; }
}

async function openSourceWebsite(): Promise<void> {
  const source = selectedSource.value;
  if (!source) return;
  try {
    const target = new URL(source.url);
    if (!["https:", "http:"].includes(target.protocol) || target.username || target.password) throw new Error("来源网站地址无效");
    if (isTauriRuntime()) await openUrl(target.toString());
    else window.open(target.toString(), "_blank", "noopener,noreferrer");
  } catch (cause) { error.value = cause instanceof Error ? cause.message : "无法打开来源网站"; }
}

onMounted(async () => {
  applyRoute();
  await Promise.all([sources.initialize(), bindingId.value ? library.initialize() : Promise.resolve()]);
  if (disposed) return;
  sourceInitializationFinished = true;
  chooseDefaultSource();
  void runLinkedWorkSearch();
});
onUnmounted(() => { disposed = true; requestGeneration += 1; abortRequests(); searchProviders.clear(); querySources.clear(); queryBindings = undefined; });
function invalidateSearch(): void {
  selectionToken += 1;
  requestGeneration += 1; loading.value = false; searched.value = false;
  abortRequests();
  candidates.value = []; failures.value = []; error.value = ""; selecting.value = ""; searchedSourceNames.value = [];
  completedSourceCount.value = 0; searchCancelled.value = false;
  nextPages.value.clear(); loadingPageSourceId.value = "";
  searchProviders.clear();
  querySources.clear();
  queryBindings = undefined;
  resultContext.value = undefined;
}
function cancelSearch(): void {
  requestGeneration += 1;
  abortRequests();
  loading.value = false;
  loadingPageSourceId.value = "";
  searchCancelled.value = true;
}
watch(type, () => { invalidateSearch(); chooseDefaultSource(); });
watch(selectedSourceId, invalidateSearch);
watch(keyword, invalidateSearch, { flush: "sync" });
watch(bindingId, () => {
  invalidateSearch();
  if (bindingId.value && !bindingMedia.value) void library.initialize().then(() => { if (!disposed) chooseDefaultSource(); });
  else if (sourceInitializationFinished) chooseDefaultSource();
});
watch(() => [route.query.q, route.query.type, route.query.provider, route.query.sourceId, route.query.lookup], () => {
  applyRoute();
  void runLinkedWorkSearch();
});
function applyRoute(): void {
  const requestedType = types.find((item) => item.value === route.query.type)?.value ?? "anime";
  const requestedKeyword = typeof route.query.q === "string" ? route.query.q : "";
  if (type.value !== requestedType || keyword.value !== requestedKeyword) invalidateSearch();
  type.value = requestedType;
  keyword.value = requestedKeyword;
  if (sourceInitializationFinished) chooseDefaultSource();
}
function chooseType(value: MediaType): void {
  if (value === type.value || bindingId.value) return;
  type.value = value;
  void router.replace({ query: { ...route.query, type: value, q: keyword.value.trim() || undefined, provider: undefined, sourceId: undefined } });
}

function candidateDetails(choice: SourceCandidate): string[] {
  const raw = choice.candidate.raw;
  const authors = Array.isArray(raw?.authors) ? raw.authors.filter((value): value is string => typeof value === "string") : [];
  const identify = isNovelWorkCatalogue(choice.config.type) && homonymousNovels.value.has(normalizeSourceTitle(choice.candidate.title));
  const { sourceItemId } = choice.candidate;
  return [authors.length ? `作者：${authors.join(' / ')}` : undefined,
    (bindingId.value || identify) && /^[\p{L}\p{N}_.:-]{1,60}$/u.test(sourceItemId) ? `来源作品 ID：${sourceItemId}` : undefined,
    typeof raw?.editionLabel === "string" ? raw.editionLabel : undefined,
    typeof raw?.status === "string" ? raw.status : undefined,
    typeof raw?.latestChapter === "string" ? `最新：${raw.latestChapter}` : undefined,
    typeof raw?.chapterCount === "number" ? `${raw.chapterCount} 条章节` : undefined]
    .filter((value): value is string => Boolean(value));
}
async function rememberRoute(): Promise<void> {
  const provider = selectedSource.value?.type;
  const sourceId = searchingAll.value ? "all" : selectedSource.value?.id;
  await router.replace({ query: { ...route.query, type: type.value, q: keyword.value.trim(), provider, sourceId } });
}
watch(() => JSON.stringify(sources.configs.map(sourceIdentity).sort()), () => {
  if (!sourceInitializationFinished) return;
  reconcileQuerySources();
  chooseDefaultSource();
}, { flush: "sync" });
function reconcileQuerySources(): void {
  const stale = new Set([...querySources.keys()].filter((id) => {
    const current = enabledSources.value.find((source) => source.id === id);
    return !current || sourceIdentity(current) !== querySources.get(id);
  }));
  if (!stale.size) return;
  if (!searchingAll.value || stale.size === querySources.size) {
    invalidateSearch(); error.value = "来源配置已更改，请重新搜索。"; return;
  }
  const selected = candidates.value.find((choice) => candidateKey(choice) === selecting.value);
  if (selected && stale.has(selected.config.id)) { selectionToken++; selecting.value = ""; }
  for (const id of stale) {
    activeRequests.get(id)?.abort();
    querySources.delete(id); searchProviders.delete(id); nextPages.value.delete(id);
  }
  candidates.value = candidates.value.filter((choice) => !stale.has(choice.config.id));
  failures.value = failures.value.filter((failure) => !stale.has(failure.config.id));
  if (stale.has(loadingPageSourceId.value)) loadingPageSourceId.value = "";
  error.value = "部分来源配置已更改，相关旧结果已移除；可重新搜索读取最新配置。";
}
function chooseDefaultSource(): void {
  const requestedSourceId = typeof route.query.sourceId === "string" ? route.query.sourceId : undefined;
  if (requestedSourceId === "all") { selectedSourceId.value = "all"; return; }
  const exactSource = requestedSourceId ? compatibleSources.value.find((source) => source.id === requestedSourceId) : undefined;
  if (exactSource) { selectedSourceId.value = exactSource.id; return; }
  // Older URLs identify only the adapter type. Exact IDs take precedence, while
  // removed/incompatible IDs fall back solely within the active media category.
  const requestedProvider = typeof route.query.provider === "string" ? route.query.provider : undefined;
  const work = linkedWork.value;
  if (work && requestedProvider === work.provider) {
    selectedSourceId.value = compatibleSources.value.find((source) => sourceMatchesWorkLink(source, work))?.id ?? "";
    return;
  }
  const requestedSource = requestedProvider ? compatibleSources.value.find((source) => source.type === requestedProvider) : undefined;
  if (requestedSource) { selectedSourceId.value = requestedSource.id; return; }
  if (route.query.sourceId !== undefined || route.query.provider !== undefined || !compatibleSources.value.some((source) => source.id === selectedSourceId.value)) selectedSourceId.value = type.value === "visual_novel" ? "all" : compatibleSources.value[0]?.id ?? "";
}

async function runLinkedWorkSearch(): Promise<void> {
  const work = linkedWork.value;
  if (!sourceInitializationFinished || disposed || route.path !== "/resources" || !work || route.query.lookup !== work.provider
    || route.query.provider !== work.provider || type.value !== work.type || route.query.q !== work.url) return;
  const source = selectedSource.value;
  const initialIdentity = source?.enabled && sourceMatchesWorkLink(source, work) ? sourceIdentity(source) : undefined;
  const destination = router.resolve({ path: route.path, query: { ...route.query, lookup: undefined } });
  await router.replace(destination);
  await nextTick();
  // This navigation can query an enabled source once, but must never enable
  // a disabled source or run a superseded route.
  if (disposed || route.fullPath !== destination.fullPath || keyword.value !== work.url) return;
  if (!compatibleSources.value.some((entry) => sourceMatchesWorkLink(entry, work))) {
    error.value = `当前没有可用的 ${work.name} 官方来源，请在来源管理中添加。`;
    return;
  }
  if (!initialIdentity || !selectedSource.value || sourceIdentity(selectedSource.value) !== initialIdentity) return;
  await search();
}

async function search(): Promise<void> {
  if (loading.value || loadingPageSourceId.value || selecting.value) return;
  error.value = "";
  if (!keyword.value.trim()) { error.value = "输入作品名称，也可以输入此来源支持的作品 ID 或链接。"; return; }
  const work = linkedWork.value;
  const linkLocation = linkedWorkDestination.value;
  if (bindingId.value && (!bindingMedia.value || (work && work.type !== type.value))) {
    error.value = bindingMedia.value ? "这个来源链接的作品分类与要绑定的作品不同。" : "请从要绑定的作品详情重新打开此页。";
    return;
  }
  if (linkLocation) {
    if (work && route.query.provider === work.provider && type.value === work.type &&
      !compatibleSources.value.some((source) => sourceMatchesWorkLink(source, work))) {
      error.value = `当前没有可用的 ${work.name} 官方来源，请在来源管理中添加。`;
      return;
    }
    await router.push({ ...linkLocation, query: { ...linkLocation.query, forWork: bindingId.value || undefined } });
    return;
  }
  if (work) keyword.value = work.url;
  const source = selectedSource.value;
  const selectedId = selectedSourceId.value;
  const sourceWasSaved = source && sources.configs.some(({ id }) => id === source.id);
  const submitted: SearchContext = { type: type.value, keyword: keyword.value.trim(), sourceId: selectedId, forWork: bindingId.value };
  const allSources = searchingAll.value;
  if (!allSources && !source) { error.value = "先选择一个适用来源，或到来源管理添加来源。"; return; }
  if (allSources && !enabledSources.value.length) { error.value = "还没有已启用的适用来源。请先选择一个来源，点击“启用此来源并搜索”。"; return; }
  if (isAndroidRuntime() && document.activeElement instanceof HTMLElement) document.activeElement.blur();
  // Persist the selection before capturing the generation: navigation can reuse
  // this component and must not let a previous provider populate the new view.
  await rememberRoute();
  if (disposed || route.path !== "/resources" || loading.value || loadingPageSourceId.value || selecting.value || !matchesSearchContext(submitted)) return;
  const requestedType = submitted.type;
  const requestedKeyword = submitted.keyword;
  const generation = ++requestGeneration;
  let resultsLocated = false;
  loading.value = true; searched.value = true; candidates.value = []; failures.value = [];
  nextPages.value.clear();
  searchProviders.clear();
  querySources.clear();
  queryBindings = undefined;
  resultContext.value = submitted;
  completedSourceCount.value = 0; searchCancelled.value = false;
  try {
    let searchSources = [...enabledSources.value];
    if (!allSources && source) {
      let enabled = selectedSource.value;
      if (!source.enabled) {
        enabled = sourceWasSaved
          ? await sources.patch(source, { enabled: true })
          : await sources.save({ ...source, enabled: true, updatedAt: new Date().toISOString() });
      }
      if (generation !== requestGeneration || !matchesSearchContext(submitted)) return;
      if (!enabled?.enabled || enabled.type !== source.type || !enabledSources.value.some((item) => sourceIdentity(item) === sourceIdentity(enabled)) ||
        (work && !sourceMatchesWorkLink(enabled, work))) {
        throw new Error("来源配置已更改，请重新选择来源后搜索。");
      }
      searchSources = [enabled];
    }
    if (generation !== requestGeneration) return;
    if (submitted.forWork) queryBindings = confirmedSourceWorks.bindingSearchSnapshot(submitted.forWork);
    for (const config of searchSources) querySources.set(config.id, sourceIdentity(config));
    searchedSourceNames.value = searchSources.map((config) => config.name);
    const result = await searchSourceCandidates({ keyword: requestedKeyword, mediaType: requestedType, sources: searchSources,
      signalForSource: trackRequests(searchSources),
      onSourceResult: (progress) => {
        if (generation !== requestGeneration) return;
        completedSourceCount.value = progress.completed;
        if (!currentQuerySource(progress.config)) return;
        candidates.value = [...candidates.value, ...progress.candidates].sort((left, right) => right.score - left.score);
        if (progress.failure) failures.value = [...failures.value, progress.failure];
        updateNextPage(progress);
        if (isAndroidRuntime() && candidates.value.length && !resultsLocated) {
          resultsLocated = true;
          void nextTick(() => {
            if (generation === requestGeneration) document.querySelector<HTMLElement>(".resource-result-heading")?.scrollIntoView({ block: "start", behavior: "smooth" });
          });
        }
      },
    }, searchProvider);
    if (generation !== requestGeneration) return;
    candidates.value = result.candidates.filter((choice) => currentQuerySource(choice.config)).sort((left, right) => right.score - left.score);
    failures.value = result.failures.filter((failure) => currentQuerySource(failure.config));
  } catch (cause) { if (generation === requestGeneration) error.value = cause instanceof Error ? cause.message : "来源暂时不可用，请换一个来源重试"; }
  finally { if (generation === requestGeneration) { loading.value = false; activeRequests.clear(); } }
}

function updateNextPage(progress: SourceSearchProgress): void {
  const id = progress.config.id;
  if (progress.failure) nextPages.value.set(id, { config: progress.config, page: progress.page, error: progress.failure.message });
  else if (progress.hasMore) nextPages.value.set(id, { config: progress.config, page: progress.page + 1 });
  else nextPages.value.delete(id);
}

async function loadMore(config: SourceConfig): Promise<void> {
  const context = resultContext.value;
  const next = nextPages.value.get(config.id);
  if (!context || !matchesSearchContext(context) || !next || loadingPageSourceId.value || loading.value || selecting.value) return;
  const currentSource = enabledSources.value.find((item) => item.id === config.id && sourceIdentity(item) === sourceIdentity(config));
  if (!currentSource || !currentQuerySource(config)) { nextPages.value.delete(config.id); error.value = "来源配置已更改，请重新搜索。"; return; }
  const generation = requestGeneration;
  loadingPageSourceId.value = config.id;
  searchCancelled.value = false;
  nextPages.value.set(config.id, { config, page: next.page });
  try {
    await searchSourceCandidates({ keyword: context.keyword, mediaType: context.type, sources: [currentSource], page: next.page,
      signalForSource: trackRequests([currentSource]),
      onSourceResult(progress) {
        if (generation !== requestGeneration || !matchesSearchContext(context)) return;
        if (!currentQuerySource(config)) {
          nextPages.value.delete(config.id); error.value = "来源配置已更改，请重新搜索。"; return;
        }
        updateNextPage(progress);
        if (!progress.failure) failures.value = failures.value.filter((failure) => failure.config.id !== config.id);
        else failures.value = failures.value.map((failure) => failure.config.id === config.id ? progress.failure! : failure);
        const keys = new Set(candidates.value.map(candidateKey));
        const additions = progress.candidates.filter((choice) => {
          const key = candidateKey(choice);
          if (keys.has(key)) return false;
          keys.add(key); return true;
        });
        candidates.value = [...candidates.value, ...additions];
      },
    }, searchProvider);
  } catch (cause) {
    if (generation === requestGeneration && currentQuerySource(config)) nextPages.value.set(config.id, { config, page: next.page,
      error: cause instanceof Error ? cause.message : "暂时无法读取此页" });
  } finally {
    if (generation === requestGeneration && loadingPageSourceId.value === config.id) {
      loadingPageSourceId.value = "";
      activeRequests.clear();
    }
  }
}

async function selectWork(choice: SourceCandidate): Promise<void> {
  const context = resultContext.value;
  if (selecting.value || !context || !matchesSearchContext(context) || !candidates.value.some((current) => current === choice)) return;
  const { candidate, config, provider } = choice;
  if (!currentQuerySource(config)) { error.value = "此来源的配置已更改，原结果已失效，请重新搜索。"; return; }
  const generation = requestGeneration;
  const selectedType = context.type;
  const selectedKeyword = context.keyword;
  const ownedSelection = ++selectionToken;
  const selectedKey = candidateKey(choice);
  const selectionIsCurrent = () => !disposed && route.path === "/resources" && ownedSelection === selectionToken &&
    generation === requestGeneration && matchesSearchContext(context);
  selecting.value = selectedKey;
  try {
    if (bindingId.value) {
      const target = bindingMedia.value;
      if (!target || !queryBindings || !canBind(choice)) { error.value = "这个来源不能绑定到当前作品。"; return; }
      const bindingIsCurrent = () => selectionIsCurrent() && bindingMedia.value?.id === target.id &&
        bindingMedia.value.type === target.type && currentQuerySource(config) &&
        candidates.value.some((item) => candidateKey(item) === selectedKey && item.candidate.title === candidate.title);
      try { await confirmedSourceWorks.confirm(target, config, candidate, bindingIsCurrent, queryBindings.get(config.id) ?? null); }
      catch (cause) {
        if (selectionIsCurrent()) error.value = cause instanceof Error ? cause.message : "无法保存来源绑定";
        return;
      }
      if (!bindingIsCurrent()) return;
      await router.push({ path: "/media/" + encodeURIComponent(target.id), query: { resources: "linked" } });
      return;
    }
    const sourceDisplayName = await sourceDisplayNameIdentity(config, candidate.sourceId, candidate.sourceItemId).catch(() => undefined);
    if (!selectionIsCurrent() || !currentQuerySource(config)) return;
    const rawDescription = candidate.raw?.description;
    const media: Media = {
      id: exactSourceMediaId(config, candidate.sourceItemId, sourceDisplayName), type: selectedType, title: candidate.title,
      aliases: [...new Set([candidate.title, ...(candidate.aliases ?? [])].filter(Boolean))],
      externalIds: [], metadata: { sourceConfigId: config.id, sourceItemId: candidate.sourceItemId,
        sourceEndpointRevision: sourceEndpointRevision(config),
        ...(sourceDisplayName ? { sourceDisplayName } : {}),
        ...(candidate.raw?.authors ? { sourceAuthors: candidate.raw.authors } : {}),
        ...(candidate.raw?.editionLabel ? { sourceEdition: candidate.raw.editionLabel } : {}),
        ...(candidate.raw?.chapterCount ? { sourceChapterCount: candidate.raw.chapterCount } : {}),
        sourceProviderId: provider.id, sourceType: config.type, sourceTitle: candidate.title, sourceQuery: selectedKeyword, sourceMatchWarnings: choice.warnings },
      ...(candidate.coverUrl ? { coverUrl: candidate.coverUrl } : {}),
      ...(candidate.releaseYear ? { releaseYear: candidate.releaseYear } : {}),
      ...(typeof rawDescription === "string" ? { description: rawDescription } : {}),
    };
    let selected: Media | undefined;
    try {
      selected = await sources.withCurrentConfigs(async (configs) => {
        const latest = configs.find(({ id }) => id === config.id);
        if (!selectionIsCurrent() || !latest?.enabled || sourceIdentity(latest) !== sourceIdentity(config)) return;
        try { return await library.saveSourceSelection(media); }
        catch (cause) {
          return { ...media, metadata: { ...media.metadata,
            sourceSaveError: cause instanceof Error ? cause.message : "作品尚未保存，当前会话仍可查看来源章节" } };
        }
      });
    }
    catch (cause) {
      if (selectionIsCurrent()) error.value = cause instanceof Error ? cause.message : "无法核对当前来源配置";
      return;
    }
    if (!selectionIsCurrent() || !currentQuerySource(config)) return;
    if (!selected) { error.value = "来源配置已更改，请重新搜索。"; return; }
    session.remember([{ media: selected, score: choice.score, reason: "exact" }]);
    await router.push("/media/" + encodeURIComponent(selected.id));
  } finally {
    if (ownedSelection === selectionToken) selecting.value = "";
  }
}
function matchesSearchContext(context: SearchContext): boolean {
  return context.type === type.value && context.keyword === keyword.value.trim() &&
    context.sourceId === selectedSourceId.value && context.forWork === bindingId.value;
}
function candidateKey(choice: SourceCandidate): string { return `${choice.config.id}:${choice.candidate.sourceItemId}`; }
</script>

<template>
  <section class="resource-page-intro">
    <div><p class="resource-kicker">直接去来源找作品</p><h1>找资源，先选对作品。</h1><p>输入熟悉的名字，在来源里确认原作，再查看章节、分卷或下载链接。</p></div>
    <RouterLink class="ghost-button" to="/sources">管理我的来源</RouterLink>
  </section>
  <section class="resource-search-panel">
    <p v-if="bindingTitle" class="resource-source-note">为《{{ bindingTitle }}》选择来源作品。确认后，此来源会按所选作品的 ID 查找资源。</p>
    <p v-else-if="bindingId" class="error-message" role="status">请从要绑定的作品详情重新打开此页。</p>
    <p v-for="{ binding, sourceName } in currentBindings" :key="binding.configId" class="resource-source-note">
      当前绑定为 {{ sourceName }} · {{ binding.title }}（来源作品 ID {{ binding.sourceItemId }}）
    </p>
    <div class="resource-type-tabs" aria-label="资源类型"><button v-for="item in types" :key="item.value" :class="{ active: type === item.value }" :disabled="!!bindingId && type !== item.value" type="button" @click="chooseType(item.value)">{{ item.label }}</button></div>
    <form @submit.prevent="search">
      <label class="resource-keyword"><span>作品名称 / 来源作品 ID</span><input v-model="keyword" type="search" placeholder="例如：葬送的芙莉莲、我想成为影之强者" autocomplete="off" /></label>
      <label class="resource-source"><span>检索来源</span><select v-model="selectedSourceId"><option value="all">全部已启用来源（{{ enabledSources.length }}）</option><option v-if="!compatibleSources.length" value="">暂无适用来源</option><option v-for="source in compatibleSources" :key="source.id" :value="source.id">{{ source.name }}{{ source.enabled ? '' : ' · 未启用' }}</option></select></label>
      <button class="primary-button" :disabled="loading || !!loadingPageSourceId || sources.loading" type="submit">{{ loading ? '正在检索…' : linkedWorkDestination && linkedWork ? `转到 ${linkedWork.name}` : selectedSource && !selectedSource.enabled ? '启用此来源并搜索' : '搜索来源' }}</button>
      <button v-if="loading || loadingPageSourceId" class="ghost-button" type="button" @click="cancelSearch">停止等待</button>
    </form>
    <SourceGuide v-if="selectedSource" :config="selectedSource" compact />
    <p v-for="source in unavailableSources" :key="source.id" class="resource-source-note">{{ sourcePlatformUnavailableReason(source) }}</p>
    <p v-if="searchingAll && !searched" class="resource-source-note">{{ enabledSources.length ? `将同时查询：${enabledSources.map((source) => source.name).join('、')}。各来源的作品与版本分别保留。` : '当前没有已启用来源。可以在上方选择一个来源，明确启用后检索。' }}</p>
    <p v-if="searchedSourceNames.length" class="resource-search-sources" role="status">{{ loading ? '正在查询' : '本次检索' }}：{{ searchedSourceNames.join('、') }}<span v-if="loading"> · 已返回 {{ completedSourceCount }} / {{ searchedSourceNames.length }}，可先查看已有结果</span><span v-else-if="searchCancelled"> · 已停止等待，保留已返回结果</span><span v-else-if="searchingAll"> · 各来源结果分别确认</span></p>
    <p v-if="selectedSource?.type === 'kungal'" class="resource-source-note">公开检索无需账号。资源条目会打开原站分享页，外链的访问权限与获取方式请在原站确认。<a :href="selectedSource.url" target="_blank" rel="noopener noreferrer" @click.prevent="openSourceWebsite">打开来源网站 ↗</a></p>
    <p v-if="selectedSource?.type === 'public_video'" class="resource-source-note">如遇搜索验证，可在官网找到投稿后复制 BV 号或链接回到此处。<a :href="publicSearchUrl" target="_blank" rel="noopener noreferrer" @click.prevent="openPublicSearch">B站官方搜索 ↗</a></p>
    <p v-if="error || sources.error" class="error-message" role="alert">{{ error || sources.error }}</p>
    <p v-for="failure in failures" :key="failure.config.id" class="error-message" role="alert">{{ failure.config.name }}：{{ failure.message }}</p>
  </section>
  <section v-if="loading && !candidates.length" class="resource-state" role="status"><span class="loading-spinner"></span><h2>正在读取来源目录</h2><p>只查询作品列表；确认作品后才会加载章节。</p></section>
  <section v-else-if="searched && !searchCancelled && !candidates.length && !nextPages.size && !failures.length && !error" class="resource-state"><h2>{{ searchingAll ? '已启用来源中没有找到对应作品' : '这个来源没有找到对应作品' }}</h2><p>试试中文系列名、原名或更短的关键词，也可以换一个来源。</p></section>
  <section v-else-if="!searched" class="resource-state"><span class="resource-state-symbol">✦</span><h2>不必先找到元数据条目</h2><p>小说、漫画和动画都可以直接查来源。选择原作，避免把同人、番外或另一季当成目标作品。</p></section>
  <section v-if="candidates.length" aria-label="来源作品候选">
    <div class="resource-result-heading"><h2>确认你要的作品</h2><span>{{ candidates.length }} 个候选 · {{ bindingId ? '绑定到当前作品' : '选择后加入作品库并查看资源' }}</span></div>
    <div class="resource-work-grid">
      <article v-for="choice in candidates" :key="candidateKey(choice)" class="resource-work-card">
        <div class="resource-work-cover" :role="bindingId ? undefined : 'button'" :tabindex="bindingId ? undefined : 0" :aria-label="bindingId ? undefined : '选择 ' + choice.candidate.title + ' 并查看资源'" @click="!bindingId && !selecting && selectWork(choice)" @keydown.enter.prevent="!bindingId && !selecting && selectWork(choice)" @keydown.space.prevent="!bindingId && !selecting && selectWork(choice)"><MediaPoster :src="choice.candidate.coverUrl" :alt="choice.candidate.title + ' 封面'" /></div>
        <div class="resource-work-content"><span class="resource-work-source">{{ choice.config.name }}</span><h3><span v-if="bindingId">{{ choice.candidate.title }}</span><button v-else class="resource-title-button" type="button" :disabled="!!selecting" @click="selectWork(choice)">{{ choice.candidate.title }}</button></h3><p v-for="detail in candidateDetails(choice)" :key="detail" class="resource-work-year">{{ detail }}</p><p v-if="choice.candidate.raw?.durationLabel || choice.candidate.raw?.uploader" class="resource-work-year">{{ choice.candidate.raw?.durationLabel }}<span v-if="choice.candidate.raw?.uploader"> · {{ choice.candidate.raw.uploader }}</span></p><p v-if="choice.candidate.releaseYear" class="resource-work-year">{{ choice.candidate.releaseYear }}</p><p v-for="warning in choice.warnings" :key="warning" class="resource-match-warning">{{ warning }}</p><button class="small-button" :disabled="!!selecting || (!!bindingId && !canBind(choice))" type="button" @click="selectWork(choice)">{{ selecting === candidateKey(choice) ? '正在打开…' : bindingId ? '绑定并查看资源' : '选择作品并查看资源' }}</button></div>
      </article>
    </div>
  </section>
  <div v-if="nextPages.size" class="resource-more-actions">
    <div v-for="[, next] in nextPages" :key="next.config.id">
      <button class="ghost-button" type="button" :disabled="loading || !!loadingPageSourceId || !!selecting" @click="loadMore(next.config)">
        {{ next.config.name }} · {{ loadingPageSourceId === next.config.id ? '正在加载…' : next.error ? `重试第 ${next.page} 页` : '加载更多作品' }}
      </button>
      <p v-if="next.error && !failures.some((failure) => failure.config.id === next.config.id)" class="error-message" role="alert">{{ next.error }}</p>
    </div>
  </div>
</template>

<style scoped>
.resource-result-heading{scroll-margin-top:110px}
.resource-more-actions{display:flex;flex-wrap:wrap;justify-content:center;gap:12px;margin:22px 0}.resource-more-actions button{min-height:40px}
.resource-search-sources{font-size:11px;line-height:1.9;color:var(--accent-deep);margin:17px 0 0}.resource-search-sources>span{color:var(--text-muted)}
.resource-page-intro{display:flex;align-items:center;justify-content:space-between;gap:24px;margin-bottom:28px}.resource-kicker{font-size:11px;letter-spacing:1.8px;color:var(--accent-deep);margin:0 0 10px}.resource-page-intro h1{font-size:29px;color:var(--text-strong);margin:0 0 9px;letter-spacing:-.7px}.resource-page-intro p:last-child{color:var(--text-muted);font-size:13px;margin:0}.resource-search-panel{border:1px solid var(--border);border-radius:16px;background:var(--surface);padding:23px 25px;margin-bottom:25px}.resource-type-tabs{display:flex;gap:9px;margin-bottom:22px}.resource-type-tabs button{border:1px solid transparent;background:transparent;border-radius:7px;padding:8px 19px;color:var(--text-muted);cursor:pointer}.resource-type-tabs button.active{background:var(--accent-soft);color:var(--accent-deep);border-color:var(--border-strong)}.resource-search-panel form{display:flex;align-items:flex-end;gap:13px}.resource-search-panel label{display:flex;flex-direction:column;gap:9px}.resource-search-panel label>span{font-size:11px;color:var(--text-muted)}.resource-keyword{flex:1;min-width:0}.resource-source{width:230px}.resource-search-panel input,.resource-search-panel select{width:100%;box-sizing:border-box;background:var(--surface-2);border:1px solid var(--border-strong);border-radius:8px;padding:12px;font-size:13px;color:var(--text-strong)}.resource-search-panel .primary-button{white-space:nowrap;min-height:42px}.resource-source-note{font-size:11px;line-height:1.8;color:var(--text-muted);margin:16px 0 0}.resource-state{padding:60px 20px;text-align:center;color:var(--text-muted)}.resource-state h2{font-size:17px;font-weight:500;margin-top:16px;color:var(--text-strong)}.resource-state p{font-size:12px;line-height:1.8}.resource-state-symbol{font-size:38px;color:var(--accent)}.resource-result-heading{display:flex;align-items:center;justify-content:space-between;margin:28px 0 17px}.resource-result-heading h2{font-size:17px;color:var(--text-strong)}.resource-result-heading span{font-size:11px;color:var(--text-muted)}.resource-work-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(320px,1fr));gap:17px}.resource-work-card{display:flex;gap:17px;padding:16px;background:var(--surface);border:1px solid var(--border);border-radius:13px}.resource-work-cover{width:95px;height:135px;flex-shrink:0;border-radius:7px;overflow:hidden;background:var(--surface-2)}.resource-work-cover :deep(img){width:100%;height:100%;object-fit:cover}.resource-work-content{min-width:0;display:flex;flex-direction:column;align-items:flex-start;flex:1}.resource-work-source{font-size:9px;color:var(--accent-deep)}.resource-work-content h3{font-size:14px;line-height:1.6;font-weight:600;color:var(--text-strong);margin:8px 0 5px;overflow-wrap:anywhere}.resource-work-year{font-size:11px;color:var(--text-muted);margin:0 0 8px}.resource-match-warning{font-size:10px;line-height:1.6;color:var(--amber);margin:0 0 8px}.resource-work-content button{margin-top:auto;font-size:11px}.resource-work-content .small-button{border-color:var(--border-strong);color:var(--accent-deep);background:var(--surface-2)}@media(max-width:900px){.resource-search-panel form{flex-wrap:wrap}.resource-keyword{flex-basis:100%}.resource-source{flex:1}.resource-result-heading{align-items:flex-start;gap:10px;flex-direction:column}.resource-work-grid{grid-template-columns:1fr}}@media(max-width:600px){.resource-page-intro{align-items:flex-start;flex-direction:column}.resource-page-intro h1{font-size:24px}.resource-search-panel{padding:18px}.resource-type-tabs button{padding:8px 13px}.resource-work-grid{grid-template-columns:1fr}.resource-work-cover{width:76px;height:112px}}
</style>

<style scoped>
.resource-work-cover{cursor:pointer}.resource-work-cover:focus-visible{outline:3px solid var(--accent);outline-offset:3px}.resource-title-button{padding:0;border:0!important;background:none!important;box-shadow:none!important;color:inherit!important;font:inherit!important;text-align:left;cursor:pointer}.resource-title-button:hover{text-decoration:underline}.resource-title-button:focus-visible{outline:2px solid var(--accent);outline-offset:3px}
</style>
