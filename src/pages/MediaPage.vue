<script setup lang="ts">
import ComicReader from "@/components/ComicReader.vue";
import { useComicReader } from "@/stores/comic-reader";
import { comicKey, comicWork } from "@/domain/comic-reader";
import type { ComicBook } from "@/infrastructure/manga/comic-pages";
import { computed, shallowRef, nextTick, onMounted, onUnmounted, ref, watch } from "vue";
import { RouterLink, useRoute, useRouter, type RouteLocationRaw } from "vue-router";
import type { Media, MediaDetails } from "@/domain/media";
import { animeSubjectId, isEpisodeNumber } from "@/domain/anime-episodes";
import { unassignedAnimeEpisode } from "@/domain/anime-online";
import { downloadOutputPathKey, getCompletedDownloadOutputs } from "@/domain/download-output";
import { getLocalViewerKind } from "@/domain/local-viewer";
import { applyReviewedMediaTitle, exactTitleKey, mediaTitleVariants } from "@/domain/media-titles";
import { inferSourceDisplayTitle, sourceAuthorEvidence, sourceDisplayTitleEvidence, sourceDisplayTitleOptions } from "@/domain/source-title-evidence";
import { LocalMediaIndex } from "@/infrastructure/metadata/search-matcher";
import { BangumiProvider } from "@/infrastructure/metadata/bangumi-provider";
import { loadAnimeEpisodes } from "@/infrastructure/metadata/anime-episode-catalogue";
import { VndbProvider } from "@/infrastructure/metadata/vndb-provider";
import { useMediaLibraryStore } from "@/stores/media-library";
import { useMediaTitlesStore, type RejectedSourceCandidate } from "@/stores/media-titles";
import { useConfirmedSourceWorksStore } from "@/stores/confirmed-source-works";
import { displayNameCatalogueProviderId, sourceDisplayNameForMedia } from "@/domain/source-display-name";
import { sourceEndpointRevision } from "@/domain/exact-source-work";
import { bookDownloadOutput } from "@/domain/book-download-output";
import { useWorkReading, workBookLink, readingPosition } from "@/application/work-reading";
import { matchesBookResource, newBookFilters, chapterLabel } from "@/domain/book-directory";
import WorkBooks from "@/components/WorkBooks.vue";
import BookDirectoryFilters from "@/components/BookDirectoryFilters.vue";
import { buildBookEditionGroups } from "@/domain/book-edition-matrix";
import { resourceBookEdition } from "@/domain/book-reading-edition";
import { collectRecentReading } from "@/domain/recent-reading";
import { matchesConfirmedSourceWork, supportsConfirmedSourceWork, type ConfirmedSourceWork } from "@/domain/confirmed-source-work";
import { followedWorkSources } from "@/application/followed-work-sources";
import { useWorkUpdatePreferencesStore } from "@/stores/work-update-preferences";
import { workUpdateItemId, workUpdateKey } from "@/domain/work-updates";
import { useSourceConfigStore } from "@/stores/source-config";
import { useDownloadStore } from "@/stores/download";
import { DownloadTaskRegisteredError } from "@/application/download-manager";
import type { SourceProvider } from "@/application/source-ports";
import { createSourceProvider } from "@/infrastructure/sources/create-source-provider";
import { createResourceRepository } from "@/infrastructure/database/create-resource-repository";
import type { ResourceRepository } from "@/application/resource-ports";
import { resourceBookUnitNumber, resourceDedupeKey, type ResourceItem } from "@/domain/resource";
import { loadSettings } from "@/shared/settings";
import { newId } from "@/shared/runtime";
import { withRepositoryWriteLock } from "@/shared/repository-changes";
import { parseDownloadTarget } from "@/shared/validation";
import { createMangaChapterService } from "@/infrastructure/manga/tauri-manga-chapter-service";
import { joinWindowsPath, sanitizeFileName, sanitizeMobileFileName } from "@/domain/organization";
import type { SourceConfig } from "@/domain/source";
import { createSourceDiagnosticRepository } from "@/infrastructure/database/create-source-diagnostic-repository";
import type { SourceDiagnosticRepository } from "@/application/source-diagnostic-ports";
import { createSourceDiagnostic } from "@/domain/source-diagnostic";
import { useSearchSessionStore } from "@/stores/search-session";
import { useLocalDownloadStore } from "@/stores/local-download";
import { sourceDescription } from "@/infrastructure/sources/source-availability";
import { DEFAULT_RESOURCE_SOURCE_CONFIGS } from "@/infrastructure/sources/default-sources";
import { discoverResources, getResourceWarnings, loadSourceItemResources, type SourceCandidate } from "@/application/resource-discovery";
import { getSourceCapability, getSourcePriority, sourcePlatformUnavailableReason, sourceSupportsType } from "@/infrastructure/sources/source-catalog";
import RelatedMedia from "@/components/RelatedMedia.vue";
import SubjectHero from "@/components/SubjectHero.vue";
import SubjectResourcePanel from "@/components/SubjectResourcePanel.vue";
import AppIcon from "@/components/AppIcon.vue";
import BookEditionPanel from "@/components/BookEditionPanel.vue";
import AnimeEpisodePanel from "@/components/AnimeEpisodePanel.vue";
import { useAnimeOnlineStore } from "@/stores/anime-online";
import { useTrackingStore, type TrackingStatus } from "@/stores/tracking";
import { openUrl } from "@tauri-apps/plugin-opener";
import { animeOnlineCandidateFromResource } from "@/infrastructure/video/anime-online-sources";
import { downloadPublicVideo } from "@/infrastructure/video/tauri-public-video-service";
import { isAndroidRuntime, isTauriRuntime } from "@/shared/runtime";
import { compareGalgameResources, emptyGalgameResourceFilters, galgameDownloadDirectory, galgameDownloadFileName, matchesGalgameResource, resourceMatchesKeywords } from "@/domain/galgame-resource";

const route = useRoute();
const router = useRouter();
const updateScope = computed(() => {
  const { resources, updateBinding, updateItem } = route.query;
  if (resources !== "linked" || (updateBinding === undefined && updateItem === undefined)) return;
  return {
    bindingKey: typeof updateBinding === "string" ? updateBinding : "",
    itemId: typeof updateItem === "string" ? updateItem : "",
  };
});
const allResourcesLocation = computed(() => ({
  path: route.path,
  query: { ...route.query, updateBinding: undefined, updateItem: undefined },
}));
const library = useMediaLibraryStore();
const mediaTitles = useMediaTitlesStore();
const confirmedSourceWorks = useConfirmedSourceWorksStore();
const updatePreferences = useWorkUpdatePreferencesStore();
const sourceStore = useSourceConfigStore();
const downloadStore = useDownloadStore();
const localDownloadStore = useLocalDownloadStore();
const searchSession = useSearchSessionStore();
const trackingStore = useTrackingStore();
const saving = ref(false);
const resourcePanelOpen = ref(false);
const openingOnline = ref("");
const detailPage = ref<HTMLElement>();
const sourceNamesView = ref<Record<string, string>>({});
const resourceGroupTitles = ref<Record<string, string>>({});
const resourceWarnings = ref<Record<string, string[]>>({});
const providers = {
  bangumi: new BangumiProvider(),
  vndb: new VndbProvider(),
} as const;
const media = ref<Media>();
const displayMedia = computed(() => media.value ? mediaTitles.apply(media.value) : undefined);
const watchPath = computed(() => media.value?.type === "anime" && media.value.id === route.params.id ? "/watch/" + encodeURIComponent(media.value.id) : "");
const coverColors = ref<Record<string, string>>({});
const resumeNumber = ref<number>();
const hasAnimeEpisodes = computed(() => !!media.value && media.value.id === route.params.id && !!animeSubjectId(media.value));
const animeVideos = computed(() => {
  const work = media.value;
  if (!hasAnimeEpisodes.value || !work || !isTauriRuntime()) return [];
  const workId = work.id;
  const settings = loadSettings();
  const roots = [settings.libraryDirectory, settings.incomingDirectory, settings.downloadDirectory].filter(Boolean);
  const videos: { key: string; label: string; to: RouteLocationRaw }[] = [];
  const seen = new Set<string>();

  function addVideo(collection: "local" | "engine", id: string, path: string): void {
    const key = downloadOutputPathKey(path);
    if (!key || seen.has(key) || getLocalViewerKind(path) !== "video") return;
    seen.add(key);
    videos.push({
      key,
      label: path.split(/[\\/]/).pop() ?? path,
      to: {
        path: "/viewer/" + collection + "/" + encodeURIComponent(id),
        query: { fromAnime: workId, ...(collection === "engine" ? { file: path } : {}) },
      },
    });
  }

  for (const task of localDownloadStore.tasks) {
    if (task.reading?.mediaId !== workId || task.stage !== "completed") continue;
    const path = localDownloadStore.ownedOutputPath(task.id);
    if (path) addVideo("local", task.id, path);
  }
  for (const task of downloadStore.tasks) {
    if (task.mediaId !== workId || downloadStore.namingBusy.has(task.id)) continue;
    for (const { path } of getCompletedDownloadOutputs(task, roots)) addVideo("engine", task.id, path);
  }
  return videos;
});
const titleOptions = computed(() => {
  const target = displayMedia.value;
  if (!target) return [];
  const names = confirmedSourceWorks.titleAliases(target, sourceStore.configs);
  return mediaTitleVariants({ ...target, aliases: [...target.aliases, ...names] });
});
const editingTitle = ref(false);
const preferredTitle = ref("");
const titleError = ref("");
const titleSaving = ref(false);
const titleBasis = computed(() => media.value && mediaTitles.titleBasis(media.value));
const titleBasisLabels = { preferred: "你保存的显示名称", reviewed: "已核对的作品译名", suggested: "多个独立来源一致采用的译名", catalogue: "作品资料原有名称" };

function editTitle(): void {
  preferredTitle.value = displayMedia.value?.title ?? "";
  titleError.value = "";
  editingTitle.value = true;
  void nextTick(() => focusDetailSection("#preferred-work-title"));
}

function focusDetailSection(selector: string): void {
  const element = detailPage.value?.querySelector<HTMLElement>(selector);
  element?.focus({ preventScroll: true });
  element?.scrollIntoView({ block: "start" });
}

watch([() => route.hash, hasAnimeEpisodes], async ([hash, ready]) => {
  if (!ready || hash !== "#subject-episodes") return;
  await nextTick();
  if (route.hash === "#subject-episodes" && hasAnimeEpisodes.value) focusDetailSection("#subject-episodes-title");
}, { flush: "post" });

function openEditionSection(): void {
  const section = detailPage.value?.querySelector<HTMLDetailsElement>("#subject-editions > details");
  if (!section) return;
  section.open = true;
  focusDetailSection("#subject-editions summary");
}

async function writeDisplayTitle(reset: boolean): Promise<void> {
  const target = media.value;
  if (!target || titleSaving.value) return;
  const generation = loadGeneration;
  const current = () => generation === loadGeneration && route.params.id === target.id && media.value?.id === target.id;
  titleError.value = "";
  titleSaving.value = true;
  try {
    if (reset) await mediaTitles.resetPreferred(target);
    else {
      await mediaTitles.setPreferred(target, preferredTitle.value);
      new LocalMediaIndex().remember([target]);
    }
    if (current()) editingTitle.value = false;
  } catch (cause) {
    if (current()) titleError.value = cause instanceof Error ? cause.message : reset ? "无法恢复默认名称" : "无法保存显示名称";
  } finally { if (current()) titleSaving.value = false; }
}

async function changeIgnoredTitle(title: string, ignore: boolean): Promise<void> {
  const target = media.value;
  if (!target || titleSaving.value) return;
  const generation = loadGeneration;
  const isCurrent = () => loadGeneration === generation && media.value?.id === target.id;
  titleSaving.value = true;
  titleError.value = "";
  try {
    await mediaTitles.ignoreSourceTitle(target, title, ignore);
    if (isCurrent() && ignore && exactTitleKey(preferredTitle.value) === exactTitleKey(title)) preferredTitle.value = mediaTitles.displayTitle(target);
  } catch (cause) {
    if (isCurrent()) titleError.value = cause instanceof Error ? cause.message : "无法保存译名选择。";
  } finally { if (isCurrent()) titleSaving.value = false; }
}
const details = ref<MediaDetails>();
const detailsError = ref("");
const loading = ref(false);
const error = ref("");
const metadataNotice = ref("");
const saveError = ref("");
const resources = ref<ResourceItem[]>([]);
const onlineComic = shallowRef<{ book: ComicBook; chapter: ResourceItem }>();
watch(() => route.params.id, () => { onlineComic.value = undefined; });
function readComic(chapter: ResourceItem) {
  const config = resourceSourceConfigs.get(chapter.id) ?? findSourceConfig(chapter.sourceId);
  if (!config || !currentSource(config, resourceSourceVersions.get(chapter.id)) || !activeVersionResources.value.includes(chapter)) {
    resourceError.value = "漫画来源已停用或更改，请刷新目录。";
    return;
  }
  const work = comicWork(config, chapter.sourceItemId, metadataString(chapter, "seriesTitle") || media.value!.title);
  const chapters = resources.value.filter((r) => r.sourceItemId === chapter.sourceItemId && r.sourceId === chapter.sourceId &&
    r.metadata.downloadMode === "manga_cbz" && resourceSourceConfigs.get(r.id)?.id === config.id);
  onlineComic.value = { book: { work, chapters }, chapter };
}
const resourceLoading = ref(false);
const resourceSearchRequested = ref(false);
const resourceError = ref("");
const resourceNotice = ref("");
const reviewCandidates = ref<Array<RejectedSourceCandidate & { evidence: string }>>([]);
const reviewingSource = ref(false);
const sourceReviewFeedback = ref("");
const bookDownloadFeedback = ref("");
const bindingLookupFailures = ref(new Set<string>());
const removingBinding = ref("");
const focusedResourceId = ref("");
const completedLocalTaskId = ref("");
const addingResourceId = ref("");
const resourceQuery = ref("");
const galgameFilters = ref(emptyGalgameResourceFilters());
const sourceSearchKeyword = ref("");
watch(() => displayMedia.value?.title, (title, previous) => {
  if (title && sourceSearchKeyword.value === previous) sourceSearchKeyword.value = title;
});
const bookFilters = ref(newBookFilters());
const resourceProtocol = ref<"all" | ResourceItem["protocol"]>("all");
const resourceSourceFilter = ref("");
watch(resourceSourceFilter, () => { bookFilters.value = newBookFilters(); });
const resourceWorkFilter = ref("all");
const selectedResourceIds = ref<string[]>([]);
const bookRetryIds = ref<string[]>([]);
const batchAdding = ref(false);
const manualResourceUrl = ref("");
const manualResourceTitle = ref("");
const manualAdding = ref(false);
const resourceSourceNames = new Map<string, string>();
const resourceSourceConfigs = new Map<string, SourceConfig>();
const resourceProviders = new Map<string, SourceProvider>();
const resourceSourceVersions = new Map<string, number>();
const resourceBindingVersions = new Map<string, string | undefined>();
// Operational changes invalidate old adapters even after an off/on cycle.
// Names and health observations do not change a source's request identity.
const sourceVersions = new Map<string, number>();
const sourceIdentities = new Map<string, string>();
const pendingResourceSources = new Map<string, number>();
const exactSourceInvalidated = ref(false);
let resourceRepository: ResourceRepository | undefined;
let diagnosticRepository: SourceDiagnosticRepository | undefined;
let loadGeneration = 0;
let resourceSearchGeneration = 0;
function sourceIdentity(config: SourceConfig): string {
  return JSON.stringify([config.id, config.type, config.url, config.token ?? "", config.enabled, config.connectionRevision]);
}
function currentSource(config: SourceConfig, version: number | undefined): boolean {
  const current = sourceStore.configs.find((item) => item.id === config.id);
  return Boolean(current?.enabled && sourceIdentity(current) === sourceIdentity(config)
    && sourceVersions.get(config.id) === version);
}
// Saved links carry the final target. Only resources that need another
// provider request depend on the source still being enabled after a restart.
function isStandaloneLink(resource: ResourceItem): boolean {
  const mode = resource.metadata.downloadMode;
  return resource.metadata.needsFreshDownloadTarget !== true &&
    (mode === undefined || mode === "direct_file" || mode === "external_link" || resource.sourceId === "manual");
}
watch(() => JSON.stringify(sourceStore.configs.map(sourceIdentity).sort()), () => {
  const current = new Map(sourceStore.configs.map((config) => [config.id, sourceIdentity(config)]));
  const changed = new Set([...new Set([...sourceIdentities.keys(), ...current.keys()])]
    .filter((id) => sourceIdentities.get(id) !== current.get(id)));
  const selectedSourceId = media.value?.metadata.sourceConfigId;
  if (typeof selectedSourceId === "string" && changed.has(selectedSourceId) && sourceIdentities.has(selectedSourceId)) {
    const before = JSON.parse(sourceIdentities.get(selectedSourceId)!) as unknown[];
    const after = current.has(selectedSourceId) ? JSON.parse(current.get(selectedSourceId)!) as unknown[] : undefined;
    if (!after || before[1] !== after[1] || before[2] !== after[2]) exactSourceInvalidated.value = true;
  }
  sourceIdentities.clear();
  for (const [id, identity] of current) sourceIdentities.set(id, identity);
  invalidateResourceSources(changed, "来源配置已更改，相关旧资源已移除，请重新搜索。");
}, { flush: "sync", immediate: true });

function invalidateResourceSources(changed: ReadonlySet<string>, message: string): void {
  for (const id of changed) sourceVersions.set(id, (sourceVersions.get(id) ?? 0) + 1);
  const stale = resources.value.filter((resource) => {
    const config = resourceSourceConfigs.get(resource.id);
    return config && changed.has(config.id);
  });
  const staleIds = new Set(stale.map((resource) => resource.id));
  for (const id of staleIds) {
    resourceSourceConfigs.delete(id); resourceSourceVersions.delete(id); resourceBindingVersions.delete(id);
    resourceProviders.delete(id); resourceSourceNames.delete(id);
    delete sourceNamesView.value[id]; delete resourceGroupTitles.value[id]; delete resourceWarnings.value[id];
  }
  if (staleIds.size) {
    resources.value = resources.value.filter((resource) => !staleIds.has(resource.id));
    selectedResourceIds.value = selectedResourceIds.value.filter((id) => !staleIds.has(id));
    bookRetryIds.value = bookRetryIds.value.filter((id) => !staleIds.has(id));
  }
  const pendingChanged = [...pendingResourceSources.keys()].some((id) => changed.has(id));
  if (pendingChanged && [...pendingResourceSources].every(([id, version]) => sourceVersions.get(id) !== version)) {
    resourceSearchGeneration++; pendingResourceSources.clear(); resourceLoading.value = false;
  }
  if (staleIds.size || pendingChanged) {
    if (stale.some((resource) => resource.sourceId === resourceSourceFilter.value)) resourceSourceFilter.value = "all";
    resourceSearchRequested.value = false;
    resourceError.value = message;
  }
}
const saved = computed(() => Boolean(media.value && library.isSaved(media.value.id)));
const workUpdatesLocation = computed(() => {
  const target = media.value;
  if (!target || !saved.value) return;
  if (!updatePreferences.isPaused(target.id) && !followedWorkSources([target], sourceStore.configs, confirmedSourceWorks.list(target.id)).length) return;
  return { path: "/updates", query: { work: target.id } };
});
const tracking = computed(() => media.value ? trackingStore.get(media.value) : { status: "wish" as const, episode: 0 });
const exactSource = computed(() => media.value?.id.startsWith("source:") && typeof media.value.metadata.sourceConfigId === "string" && typeof media.value.metadata.sourceItemId === "string");
function matchesExactSourceConfig(target: Media, config: SourceConfig, providerId: string): boolean {
  const { sourceConfigId, sourceEndpointRevision: revision, sourceProviderId } = target.metadata;
  if (sourceDisplayNameForMedia(target)) return sourceProviderId === providerId && displayNameCatalogueProviderId(config) === providerId;
  return config.id === sourceConfigId && (typeof revision !== "string" || revision === sourceEndpointRevision(config)) &&
    (typeof sourceProviderId !== "string" || sourceProviderId === providerId);
}
const previousPage = computed(() => {
  const back = router.options.history.state.back;
  if (typeof back === "string" && back !== route.fullPath && !back.startsWith("/watch/")) return back;
});
const returnLabel = computed(() => {
  const path = previousPage.value?.split(/[?#]/)[0];
  if (!path || path === "/") return "返回发现";
  if (path === "/library") return "返回我的收藏";
  if (path === "/search") return "返回作品搜索";
  if (path === "/resources") return "返回资源搜索";
  return "返回上一页";
});
const searchReturnLocation = computed(() => {
  const current = media.value;
  if (!exactSource.value || !current) return "/search";
  const query = typeof current.metadata.sourceQuery === "string" ? current.metadata.sourceQuery.trim() : "";
  return { path: "/resources", query: {
    type: current.type,
    q: query || current.title,
    sourceId: resourceSourceOptions.value.find(({ config, providerId }) => matchesExactSourceConfig(current, config, providerId))?.config.id ??
      (typeof current.metadata.sourceConfigId === "string" ? current.metadata.sourceConfigId : undefined),
    provider: typeof current.metadata.sourceType === "string" ? current.metadata.sourceType : undefined,
  } };
});
const metadataEntries = computed(() =>
  Object.entries(media.value?.metadata ?? {}).filter(([key]) => key !== "raw"),
);
const resourceSourceOptions = computed(() => {
  const existingIds = new Set(sourceStore.configs.map((config) => config.id));
  const configs = [...sourceStore.configs, ...DEFAULT_RESOURCE_SOURCE_CONFIGS.filter((config) => !existingIds.has(config.id) &&
    !sourceStore.configs.some((saved) => saved.type === config.type && saved.url.replace(/\/+$/, "") === config.url.replace(/\/+$/, "")))];
  const target = media.value;
  const options = configs.filter((config) => sourceSupportsType(config, target?.type ?? "anime") && !sourcePlatformUnavailableReason(config))
    .sort((left, right) => getSourcePriority(left, media.value?.type) - getSourcePriority(right, media.value?.type))
    .flatMap((config) => {
      try { return [{ config, providerId: createSourceProvider(config).id, description: getSourceCapability(config).description }]; }
      catch { return []; }
    });
  if (!exactSource.value || !target) return options;
  const matching = options.filter(({ config, providerId }) => matchesExactSourceConfig(target, config, providerId));
  return matching.length ? matching : options.filter(({ config }) => config.id === target.metadata.sourceConfigId);
});
const bindingLocation = computed(() => {
  const target = media.value;
  if (!target || !resourceSourceOptions.value.some(({ config }) => supportsConfirmedSourceWork(target, config))) return;
  return { path: "/resources", query: { type: target.type, q: sourceSearchKeyword.value.trim() || target.title, forWork: target.id } };
});
const bindingRecords = computed(() => {
  if (!media.value) return [];
  return confirmedSourceWorks.list(media.value.id).map((binding) => {
    const config = sourceStore.configs.find((current) => current.id === binding.configId);
    const status = !config ? "来源配置已删除" : !matchesConfirmedSourceWork(binding, config) ? "来源地址已变更，请重新绑定"
      : !config.enabled ? "来源未启用" : bindingLookupFailures.value.has(binding.configId) ? "已绑定的来源条目读取失败，可重新核对" : "";
    return { binding, revision: confirmedSourceWorks.revisionFor(binding), name: config?.name ?? binding.configType, status,
      rebindLocation: bindingLocation.value && { ...bindingLocation.value, query: { ...bindingLocation.value.query, ...(config ? { sourceId: config.id } : {}), provider: binding.configType } } };
  });
});
const bindingIds = computed(() => new Map(bindingRecords.value.map(({ binding, revision }) => [
  binding.configId, JSON.stringify([binding.configType, binding.endpoint, binding.sourceItemId, revision]),
])));
watch(bindingIds, (next, previous) => {
  const changed = new Set([...new Set([...next.keys(), ...previous.keys()])].filter((id) => next.get(id) !== previous.get(id)));
  invalidateResourceSources(changed, "来源绑定已更改，请重新搜索。");
}, { flush: "sync" });
const bookKind = computed(() => media.value?.type === "novel" || media.value?.type === "manga" ? media.value.type : undefined);
const scopedResources = computed(() => {
  const isGalgame = media.value?.type === "visual_novel";
  return resources.value.filter((resource) => {
    if (!resourceIncluded(resource)) return false;
    if (resourceSourceFilter.value && resourceSourceFilter.value !== "all" && resource.sourceId !== resourceSourceFilter.value && resource.sourceId !== "manual") return false;
    if (resourceProtocol.value !== "all" && resource.protocol !== resourceProtocol.value) return false;
    if (isGalgame && !matchesGalgameResource(resource, galgameFilters.value)) return false;
    return true;
  }).sort((left, right) => {
    const focusedFirst = Number(right.id === focusedResourceId.value) - Number(left.id === focusedResourceId.value);
    return focusedFirst || (isGalgame ? compareGalgameResources(left, right) : resourceLanguageScore(right) - resourceLanguageScore(left));
  });
});
const visibleResources = computed(() => {
  const kind = bookKind.value;
  if (!kind || updateScope.value) return scopedResources.value.filter((item) => resourceMatchesKeywords(item, resourceQuery.value));
  const filtered = scopedResources.value.filter((item) => matchesBookResource(item, kind, bookFilters.value, resourceQuery.value));
  return bookFilters.value.reverse ? filtered.reverse() : filtered;
});
const playableResources = computed(() => {
  const found = new Map<string, NonNullable<ReturnType<typeof animeOnlineCandidateFromResource>>>();
  if (!watchPath.value) return found;
  for (const resource of visibleResources.value) {
    if (resource.mediaId && resource.mediaId !== media.value?.id) continue;
    const candidate = animeOnlineCandidateFromResource(resource);
    if (candidate) found.set(resource.id, candidate);
  }
  return found;
});
const bookEditions = computed(() => !media.value || !bookKind.value ? [] : buildBookEditionGroups({
  mediaId: media.value.id, kind: bookKind.value,
  resources: resources.value.filter(resourceIncluded).map((resource) => ({ resource, sourceName: sourceNamesView.value[resource.id] ?? resource.sourceId,
    config: resourceSourceConfigs.get(resource.id) ?? findSourceConfig(resource.sourceId) })),
  localTasks: localDownloadStore.tasks, engineTasks: downloadStore.tasks,
  ownedLocalOutput: localDownloadStore.ownedOutputPath, configuredRoots: bookConfiguredRoots(),
}));
const { offline, current: currentBook } = useWorkReading(bookEditions, bookReadingHistory);
const availableReviewCandidates = computed(() => {
  const ignored = new Set(media.value ? mediaTitles.ignoredSourceCandidates(media.value).map(({ key }) => key) : []);
  return reviewCandidates.value.filter(({ key }) => !ignored.has(key));
});

function bookConfiguredRoots(): string[] {
  const { libraryDirectory, incomingDirectory, downloadDirectory } = loadSettings();
  return [libraryDirectory, incomingDirectory, downloadDirectory].filter(Boolean);
}

function bookReadingHistory() {
  const id = media.value?.id;
  return collectRecentReading({ storage: localStorage,
    localTasks: localDownloadStore.tasks.filter((task) => task.reading?.mediaId === id),
    engineTasks: downloadStore.tasks.filter((task) => task.mediaId === id),
    ownedLocalOutput: localDownloadStore.ownedOutputPath, configuredRoots: bookConfiguredRoots() });
}

function sourceCandidateDecisionKey(config: SourceConfig, sourceItemId: string): string {
  return JSON.stringify([config.type, config.id, sourceEndpointRevision(config), sourceItemId]);
}

function catalogueCandidate(target: Media, { config, candidate, warnings }: SourceCandidate) {
  const author = sourceAuthorEvidence(target, candidate.raw);
  const evidence = warnings[0] || (author === "agree" ? "作者信息一致" : author === "conflict" ? "作者信息有差异" : "名称或别名匹配，需核对版本");
  return { key: sourceCandidateDecisionKey(config, candidate.sourceItemId),
    title: candidate.title.trim().replace(/[\u0000-\u001f\u007f]/g, " ").slice(0, 160),
    sourceName: config.name.trim().replace(/[\u0000-\u001f\u007f]/g, " ").slice(0, 160) || config.type,
    sourceItemId: candidate.sourceItemId, evidence };
}

function isIgnoredSourceCandidate(target: Media, config: SourceConfig, sourceItemId: string): boolean {
  const binding = confirmedSourceWorks.find(target.id, config);
  if (binding?.sourceItemId === sourceItemId) return false;
  const key = sourceCandidateDecisionKey(config, sourceItemId);
  return mediaTitles.ignoredSourceCandidates(target).some((item) => item.key === key);
}

function resourceIncluded(item: ResourceItem): boolean {
  const target = media.value;
  if (!target || exactSource.value || updateScope.value) return true;
  const config = resourceSourceConfigs.get(item.id) ?? findSourceConfig(item.sourceId);
  return !config || !isIgnoredSourceCandidate(target, config, item.sourceItemId);
}

async function changeIgnoredCandidate(candidate: RejectedSourceCandidate, ignore: boolean): Promise<void> {
  const target = media.value;
  if (!target || reviewingSource.value || resourceLoading.value || addingResourceId.value || batchAdding.value) return;
  const generation = loadGeneration;
  const isCurrent = () => loadGeneration === generation && media.value?.id === target.id;
  reviewingSource.value = true;
  sourceReviewFeedback.value = "";
  try {
    await mediaTitles.ignoreSourceCandidate(target, candidate, ignore);
    if (!isCurrent()) return;
    if (ignore) selectedResourceIds.value = selectedResourceIds.value.filter((id) => resources.value.some((item) => item.id === id && resourceIncluded(item)));
    sourceReviewFeedback.value = ignore ? "已忽略这个来源候选。" : "已恢复候选，可重新检索。";
  } catch (cause) {
    if (isCurrent()) sourceReviewFeedback.value = cause instanceof Error ? cause.message : "无法保存候选选择。";
  } finally { if (isCurrent()) reviewingSource.value = false; }
}
const activeVersionResources = computed(() => visibleResources.value.filter((resource) => resourceWorkFilter.value === "all" || `${resource.sourceId}:${resource.sourceItemId}` === resourceWorkFilter.value));
const comicReader = useComicReader();
const comicChoice = computed(() => {
  if (bookKind.value !== "manga" || updateScope.value || resourceLoading.value) return;
  const byId = new Map(activeVersionResources.value.filter((entry) =>
    entry.metadata.downloadMode === "manga_cbz" && resourceSourceConfigs.has(entry.id)
  ).map((entry) => [entry.id, entry]));
  for (const record of comicReader.state.history) {
    const item = byId.get(record.resourceId);
    const config = item && resourceSourceConfigs.get(item.id);
    if (item && config && comicKey(record.work) === comicKey(comicWork(config, item.sourceItemId, record.work.title))) {
      return { item, page: record.page };
    }
  }
  // Leave ambiguous adaptations for the user to choose in the directory.
  if (!exactSource.value && resourceWorkFilter.value === "all") {
    const works = new Set([...byId.values()].map((item) => JSON.stringify([item.sourceId, item.sourceItemId])));
    if (works.size !== 1) return;
  }
  const first = [...byId.values()].find((item) => !resourceWarnings.value[item.id]?.length);
  if (first) return { item: first, page: undefined };
});
const bookPrimary = computed(() => {
  if (!currentBook.value || updateScope.value) return;
  const filtered = bookFilters.value;
  if (resources.value.length && (resourceWorkFilter.value !== "all" || resourceQuery.value.trim() ||
    filtered.language || filtered.category || filtered.illustrated || (!exactSource.value && resourceSourceFilter.value !== "all"))) return;
  if (comicChoice.value?.page && !currentBook.value.progress) return;
  return currentBook.value;
});
const allVisibleSelected = computed(() =>
  activeVersionResources.value.some((resource) => resource.metadata.downloadMode !== "external_link") && activeVersionResources.value.filter((resource) => resource.metadata.downloadMode !== "external_link").every((resource) => selectedResourceIds.value.includes(resource.id)),
);
onMounted(() => void load());
watch([() => route.params.id, () => updateScope.value?.bindingKey, () => updateScope.value?.itemId], () => void load());
onUnmounted(() => { loadGeneration += 1; resourceSearchGeneration += 1; });

async function load(): Promise<void> {
  const id = String(route.params.id ?? "");
  const generation = ++loadGeneration;
  coverColors.value = {};
  resumeNumber.value = undefined;
  exactSourceInvalidated.value = false;
  resourceSearchGeneration += 1;
  media.value = undefined;
  details.value = undefined;
  detailsError.value = "";
  error.value = "";
  metadataNotice.value = "";
  saveError.value = "";
  resources.value = [];
  sourceSearchKeyword.value = "";
  editingTitle.value = false;
  titleError.value = "";
  titleSaving.value = false;
  addingResourceId.value = "";
  openingOnline.value = "";
  manualResourceUrl.value = "";
  manualResourceTitle.value = "";
  resourceQuery.value = "";
  bookFilters.value = newBookFilters();
  galgameFilters.value = emptyGalgameResourceFilters();
  resourceProtocol.value = "all";
  selectedResourceIds.value = [];
  bookRetryIds.value = [];
  resourceLoading.value = false;
  resourceSourceNames.clear();
  resourceSourceConfigs.clear();
  resourceProviders.clear();
  resourceSourceVersions.clear(); resourceBindingVersions.clear(); pendingResourceSources.clear();
  resourceSearchRequested.value = false;
  resourceError.value = "";
  resourceNotice.value = "";
  sourceReviewFeedback.value = "";
  reviewingSource.value = false;
  reviewCandidates.value = [];
  bookDownloadFeedback.value = "";
  bindingLookupFailures.value = new Set();
  removingBinding.value = "";
  focusedResourceId.value = "";
  completedLocalTaskId.value = "";
  resourceSourceFilter.value = "";
  resourceWorkFilter.value = "all";
  manualAdding.value = false;
  batchAdding.value = false;
  loading.value = true;
  resourcePanelOpen.value = false;
  sourceNamesView.value = {};
  resourceGroupTitles.value = {};
  resourceWarnings.value = {};
  const show = (value: Media): void => {
    media.value = value;
    sourceSearchKeyword.value = mediaTitles.apply(value).title;
    loading.value = false;
    void initializeDetailSections(value, generation);
    void loadDetails(value.id, generation);
  };
  const immediate = searchSession.find(id)?.media ?? library.items.find((item) => item.id === id);
  if (immediate) {
    show(immediate);
    void library.initialize();
    if (!id.startsWith("source:")) void refreshMetadata(immediate, generation);
    return;
  }
  // Local data is supplemental to online metadata, never a gate before the
  // already selected work can be displayed.
  const localLookup = library.initialize().then(() => {
    if (generation !== loadGeneration || media.value) return;
    const stored = library.items.find((item) => item.id === id);
    if (stored) show(stored);
  });
  try {
    if (id.startsWith("source:")) {
      await localLookup;
      if (generation !== loadGeneration) return;
      if (!media.value) throw new Error(library.error || "这个来源作品尚未保存在本机，请返回资源搜索重新选择。");
      return;
    }
    const remote = await fetchMetadata(id);
    if (generation !== loadGeneration) return;
    if (media.value) { media.value = remote; return; }
    show(remote);
  } catch (cause) {
    if (generation !== loadGeneration) return;
    if (media.value) { metadataNotice.value = "远端资料暂时无法更新，当前显示已保存内容。"; return; }
    error.value = cause instanceof Error ? cause.message : "作品详情读取失败";
    loading.value = false;
  }
}
async function fetchMetadata(id: string): Promise<Media> {
  const [providerId] = id.split(":");
  const provider = providers[providerId as keyof typeof providers];
  if (!provider) throw new Error("暂不支持该作品来源");
  return provider.getById(id);
}

async function loadDetails(targetId: string, generation: number): Promise<void> {
  const [providerId] = targetId.split(":");
  const provider = providers[providerId as keyof typeof providers];
  if (!provider?.getDetails) return;
  try {
    const result = await provider.getDetails(targetId);
    if (generation !== loadGeneration || media.value?.id !== targetId) return;
    details.value = result;
    detailsError.value = "";
  } catch {
    if (generation === loadGeneration && media.value?.id === targetId) {
      detailsError.value = "详细资料暂时无法获取，已显示基础信息。";
    }
  }
}

async function initializeDetailSections(targetMedia: Media, generation: number): Promise<void> {
  const searchGeneration = resourceSearchGeneration;
  if (targetMedia.type === "novel" || targetMedia.type === "manga" || (isTauriRuntime() && animeSubjectId(targetMedia))) {
    localDownloadStore.initialize();
    void downloadStore.initialize().catch(() => undefined);
  }
  await Promise.allSettled([
    sourceStore.initialize(),
    initializeResourceRepository(),
    initializeDiagnosticRepository(),
  ]);
  if (generation !== loadGeneration || media.value?.id !== targetMedia.id) return;
  if (updateScope.value) {
    openResources();
    return;
  }
  if (resourceRepository) {
    try {
      const stored = await resourceRepository.listForMedia(targetMedia.id);
      if (generation !== loadGeneration || searchGeneration !== resourceSearchGeneration) return;
      const restored: ResourceItem[] = [];
      const boundConfigIds = new Set(confirmedSourceWorks.list(targetMedia.id).map((binding) => binding.configId));
      const availableSources = resourceSourceOptions.value;
      for (const resource of stored) {
        if (exactSource.value && resource.sourceId !== "manual" && typeof targetMedia.metadata.sourceProviderId === "string" &&
          resource.sourceId !== targetMedia.metadata.sourceProviderId) continue;
        const recordedConfigId = resource.metadata.confirmedSourceConfigId;
        const matchingSources = availableSources.filter(({ providerId }) => providerId === resource.sourceId);
        const config = typeof recordedConfigId === "string"
          ? matchingSources.find((item) => item.config.id === recordedConfigId)?.config
          : findSourceConfig(resource.sourceId);
        if (typeof recordedConfigId === "string") {
          const binding = config && confirmedSourceWorks.find(targetMedia.id, config);
          if (!config?.enabled || !binding || binding.sourceItemId !== resource.sourceItemId ||
            binding.endpoint !== resource.metadata.confirmedSourceEndpoint) continue;
        } else if (matchingSources.some(({ config }) => boundConfigIds.has(config.id))) {
          // Legacy resources did not record the source configuration. Load a fresh
          // list by the confirmed ID instead of assigning those rows to a binding.
          continue;
        }
        if (typeof recordedConfigId === "string" || !isStandaloneLink(resource)) {
          if (!config?.enabled) continue;
          resourceSourceConfigs.set(resource.id, config);
          resourceSourceVersions.set(resource.id, sourceVersions.get(config.id)!);
          resourceBindingVersions.set(resource.id, bindingIds.value.get(config.id));
        }
        sourceNamesView.value[resource.id] = config?.name ?? (resource.sourceId === "manual" ? "手动链接" : resource.sourceId);
        restored.push(resource);
      }
      resources.value = restored;
    } catch {
      if (generation === loadGeneration) resourceError.value = "本地资源记录读取失败，可重新搜索来源资源。";
    }
  }
  if (!resourceSourceFilter.value) {
    const preferred = resourceSourceOptions.value.find(({ config }) => config.enabled);
    resourceSourceFilter.value = exactSource.value ? resourceSourceOptions.value[0]?.providerId ?? "all" : "all";
    if (exactSource.value) {
      resourcePanelOpen.value = true;
      if (preferred && !resourceSearchRequested.value) void requestResourceSearch();
    }
  }
  if (!exactSource.value && route.query.resources === "linked" && !resourceSearchRequested.value) openResources();
}

async function refreshMetadata(current: Media, generation: number): Promise<void> {
  if (current.id.startsWith("source:")) return;
  try {
    const refreshed = await fetchMetadata(current.id);
    if (generation !== loadGeneration || media.value?.id !== current.id) return;
    media.value = refreshed;
    searchSession.remember([{ media: refreshed, score: 100, reason: "exact" }]);
  } catch {
    if (generation === loadGeneration && media.value?.id === current.id) {
      metadataNotice.value = "远端元数据暂时不可用，当前显示缓存内容。";
    }
  }
}

async function initializeResourceRepository(): Promise<void> {
  if (resourceRepository) return;
  resourceRepository = await createResourceRepository();
}

async function initializeDiagnosticRepository(): Promise<void> {
  if (diagnosticRepository) return;
  try {
    diagnosticRepository = await createSourceDiagnosticRepository();
  } catch {
    diagnosticRepository = undefined;
  }
}

function replaceResourceResults(next: ResourceItem[]): void {
  resources.value = next;
  resourceSourceNames.clear(); resourceSourceConfigs.clear(); resourceProviders.clear(); resourceSourceVersions.clear();
  resourceBindingVersions.clear();
  resourceGroupTitles.value = {}; resourceWarnings.value = {}; sourceNamesView.value = {};
}

async function loadResources(targetMedia: Media): Promise<void> {
  const generation = ++resourceSearchGeneration;
  const current = () => generation === resourceSearchGeneration && route.params.id === targetMedia.id && media.value?.id === targetMedia.id;
  const scope = updateScope.value;
  selectedResourceIds.value = [];
  bookRetryIds.value = [];
  resourceError.value = "";
  resourceNotice.value = "";
  resourceLoading.value = true;
  if (scope) {
    focusedResourceId.value = "";
    replaceResourceResults([]);
  }
  try {
    await sourceStore.refresh();
    if (!current()) return;
    if (sourceStore.error) throw new Error(sourceStore.error);
    confirmedSourceWorks.refresh();
    if (exactSource.value) {
      const original = sourceStore.configs.find((config) => config.id === targetMedia.metadata.sourceConfigId);
      const unavailable = original && sourcePlatformUnavailableReason(original);
      const verifiedCatalogue = sourceDisplayNameForMedia(targetMedia);
      if ((!verifiedCatalogue && exactSourceInvalidated.value) ||
        !resourceSourceOptions.value.some(({ config, providerId }) => matchesExactSourceConfig(targetMedia, config, providerId))) {
        throw new Error(unavailable || "来源地址或类型已更改，请返回资源搜索重新选择准确作品。");
      }
    }
    const savedBindings = confirmedSourceWorks.list(targetMedia.id);
    const updateBinding = scope && savedBindings.find((binding) => workUpdateKey(binding) === scope.bindingKey);
    const updateConfig = updateBinding && sourceStore.configs.find((config) =>
      config.enabled && supportsConfirmedSourceWork(targetMedia, config) && matchesConfirmedSourceWork(updateBinding, config));
    if (scope && !scope.itemId) throw new Error("这条更新的链接不完整，请查看全部资源。");
    if (scope && !updateConfig) throw new Error("这条更新的来源绑定已失效，请查看全部资源。");
    const applicableConfigs = updateConfig ? [updateConfig] : resourceSourceOptions.value.filter((option) => option.config.enabled &&
      (resourceSourceFilter.value === "all" || option.providerId === resourceSourceFilter.value)).map((option) => option.config);
    const changedBindings = new Set(applicableConfigs.filter((config) => savedBindings.some((binding) =>
      binding.configId === config.id && !matchesConfirmedSourceWork(binding, config))).map((config) => config.id));
    const configs = applicableConfigs.filter((config) => !changedBindings.has(config.id));
    if (!configs.length) {
      resourceNotice.value = changedBindings.size ? "来源地址已变更，请重新绑定后再检索。"
        : "先选择下方适用来源，点击“启用并搜索”后即可在这里检索。";
      return;
    }
    pendingResourceSources.clear();
    const versions = new Map(configs.map((config) => [config.id, sourceVersions.get(config.id)!]));
    const bindingVersions = new Map(bindingIds.value);
    for (const [id, version] of versions) pendingResourceSources.set(id, version);
    let found: Array<{ resource: ResourceItem; config: SourceConfig; provider: SourceProvider; sourceItemTitle: string; warnings: string[] }> = [];
    const failures: Array<{ config: SourceConfig; message: string }> = [];
    if (scope && updateBinding && updateConfig) {
      const result = await loadSourceItemResources({
        config: updateConfig, sourceItemId: updateBinding.sourceItemId, title: updateBinding.title,
        mediaType: targetMedia.type, confirmed: true,
      });
      if (!current() || !currentSource(updateConfig, versions.get(updateConfig.id))) return;
      const target = result.resources.find((resource) => workUpdateItemId(updateBinding, resource) === scope.itemId);
      if (!target) throw new Error("这条更新的资源已无法从当前绑定来源找到。");
      focusedResourceId.value = target.id;
      // Keep the exact row even if an alternate listing entry shares its download URL.
      found = [target, ...result.resources.filter((resource) => resource !== target)].map((resource) => ({
        resource, config: updateConfig, provider: result.provider, sourceItemTitle: updateBinding.title,
        warnings: getResourceWarnings(resource, result.warnings),
      }));
    } else if (exactSource.value) {
      const config = configs.find((item) => matchesExactSourceConfig(targetMedia, item, createSourceProvider(item).id));
      if (!config) throw new Error("这个作品的来源未启用，请在下方启用原来源后重试。");
      const result = await loadSourceItemResources({ config, sourceItemId: String(targetMedia.metadata.sourceItemId), title: targetMedia.title, mediaType: targetMedia.type });
      found = result.resources.map((resource) => ({ resource, config, provider: result.provider, sourceItemTitle: targetMedia.title, warnings: getResourceWarnings(resource, result.warnings) }));
    } else {
      const displayed = mediaTitles.apply(targetMedia);
      const recognized = mediaTitles.recognized(targetMedia);
      const selectedSource = resourceSourceFilter.value;
      const input = sourceSearchKeyword.value.trim() || displayed.title;
      const inputKey = exactTitleKey(input);
      const standardLookup = inputKey === exactTitleKey(displayed.title);
      const names = mediaTitleVariants(recognized);
      const keyword = standardLookup && !names.some((name) => exactTitleKey(name) === inputKey) ? recognized.title : input;
      const confirmed = configs.flatMap((config) => {
        const binding = confirmedSourceWorks.find(targetMedia.id, config);
        return binding ? [binding] : [];
      });
      const result = await discoverResources({ media: { ...targetMedia, aliases: names }, keyword,
        aliases: standardLookup ? names : [],
        mediaType: targetMedia.type, sources: configs, confirmedSourceWorks: confirmed,
        ignoreCandidate: ({ config, candidate }) => isIgnoredSourceCandidate(targetMedia, config, candidate.sourceItemId) });
      if (current()) {
        const eligible = result.candidates.filter(({ config, candidate }) => currentSource(config, versions.get(config.id))
          && /^[\p{L}\p{N}._-]{1,160}$/u.test(candidate.sourceItemId)).map((candidate) => catalogueCandidate(targetMedia, candidate));
        reviewCandidates.value = [...new Map(eligible.filter(({ key, title }) => key.length <= 2_048 && title).map((item) => [item.key, item])).values()];
      }
      if (current() && standardLookup) {
        const sourceIsCurrent = (config: SourceConfig) => currentSource(config, versions.get(config.id));
        const comparedSources = configs.filter(sourceIsCurrent);
        const related = result.candidates.filter(({ config, candidate }) => sourceIsCurrent(config) && !isIgnoredSourceCandidate(targetMedia, config, candidate.sourceItemId));
        const known = applyReviewedMediaTitle(targetMedia);
        const sourceTitles = sourceDisplayTitleOptions(known, related);
        const suggested = result.skippedAmbiguous ? undefined : inferSourceDisplayTitle(known, related);
        const completeComparison = !confirmed.length && selectedSource === "all" && !result.searchFailures.length &&
          comparedSources.length === configs.length &&
          new Set(configs.map((config) => config.type)).size >= 2;
        const evidenceIsCurrent = () => current() && resourceSourceFilter.value === selectedSource && comparedSources.every(sourceIsCurrent)
          && related.every(({ config, candidate }) => !isIgnoredSourceCandidate(targetMedia, config, candidate.sourceItemId));
        const evidence = suggested ? sourceDisplayTitleEvidence(known, related, suggested) : [];
        void mediaTitles.rememberSources(targetMedia.id, sourceTitles, suggested, completeComparison, evidenceIsCurrent, evidence).then(() => {
          if (evidenceIsCurrent() && sourceTitles.some((name) => name !== known.title)) new LocalMediaIndex().remember([targetMedia]);
        }).catch(() => { /* A storage failure must not discard the resource results. */ });
      }
      found = result.items;
      failures.push(...result.failures);
      if (current() && result.skippedAmbiguous) resourceNotice.value = "发现无法区分的同名作品。可点「直接在来源中选作品」核对作者和版本。";
      else if (current() && result.skippedUnverified) resourceNotice.value = "部分结果无法确认属于这部作品。可点「直接在来源中选作品」单独确认。";
    }
    if (!current()) return;
    const retained = scope ? [] : resources.value.filter((resource) => resource.sourceId === "manual");
    replaceResourceResults(retained);
    const seen = new Set(retained.map(resourceDedupeKey));
    for (const item of found) {
      if (!currentSource(item.config, versions.get(item.config.id))) continue;
      if (!scope && !exactSource.value && isIgnoredSourceCandidate(targetMedia, item.config, item.resource.sourceItemId)) continue;
      if (seen.has(resourceDedupeKey(item.resource))) continue;
      seen.add(resourceDedupeKey(item.resource));
      resources.value.push(item.resource);
      resourceSourceNames.set(item.resource.id, item.config.name);
      resourceSourceConfigs.set(item.resource.id, item.config);
      resourceSourceVersions.set(item.resource.id, versions.get(item.config.id)!);
      resourceBindingVersions.set(item.resource.id, bindingVersions.get(item.config.id));
      resourceProviders.set(item.resource.id, item.provider);
      sourceNamesView.value[item.resource.id] = item.config.name;
      resourceGroupTitles.value[item.resource.id] = item.sourceItemTitle;
      resourceWarnings.value[item.resource.id] = getResourceWarnings(item.resource, item.warnings);
    }
    const currentFailures = failures.filter((failure) => currentSource(failure.config, versions.get(failure.config.id)));
    const refreshedBindings = new Set(configs.map(({ id }) => id));
    bindingLookupFailures.value = new Set([
      ...[...bindingLookupFailures.value].filter((id) => !refreshedBindings.has(id)),
      ...currentFailures.filter(({ config }) => confirmedSourceWorks.find(targetMedia.id, config)).map(({ config }) => config.id),
    ]);
    const changedSources = configs.some((config) => !currentSource(config, versions.get(config.id)));
    resourceError.value = [changedSources ? "部分来源配置已更改，相关旧资源已移除，请重新搜索。" : "",
      ...currentFailures.map((failure) => `${failure.config.name}：${failure.message}`)].filter(Boolean).join("\n");
    for (const failure of currentFailures) void recordSourceDiagnostic(failure.config, "search", failure.message, { mediaId: targetMedia.id });
    if (!found.length && !failures.length && !resourceNotice.value) resourceNotice.value = "来源已返回，但没有匹配到这个作品。可修改检索词，或直接在来源中选择准确作品。";
  } catch (cause) {
    if (current()) resourceError.value = cause instanceof Error ? cause.message : "资源检索失败，请重试";
  } finally { if (current()) { resourceLoading.value = false; pendingResourceSources.clear(); } }
}

async function requestResourceSearch(): Promise<void> {
  if (!media.value || resourceLoading.value) return;
  resourcePanelOpen.value = true;
  resourceSearchRequested.value = true;
  await loadResources(media.value);
}

function rememberBindingTarget(): void {
  if (media.value) searchSession.remember([{ media: media.value, score: 100, reason: "exact" }]);
}

async function playResource(resource: ResourceItem): Promise<void> {
  const target = media.value;
  const path = watchPath.value;
  const candidate = playableResources.value.get(resource.id);
  if (!target || !path || !candidate || openingOnline.value) return;
  const generation = loadGeneration;
  const current = () => loadGeneration === generation && route.params.id === target.id;
  openingOnline.value = resource.id;
  resourceError.value = "";
  try {
    const entries = isEpisodeNumber(resource.episode) ? await loadAnimeEpisodes(target).catch(() => []) : [];
    if (!current() || !playableResources.value.has(resource.id)) return;
    const episode = entries.find(({ number }) => number === resource.episode)?.id ?? unassignedAnimeEpisode;
    await useAnimeOnlineStore().saveSource(target.id, episode, candidate);
    if (!current()) return;
    rememberBindingTarget();
    await router.push({ path, query: { episode } });
  } catch (cause) {
    if (current()) resourceError.value = cause instanceof Error ? cause.message : "暂时无法打开这条播放线路。";
  } finally {
    if (current()) openingOnline.value = "";
  }
}

async function removeSourceBinding(binding: ConfirmedSourceWork, revision: string): Promise<void> {
  if (media.value?.id !== binding.mediaId || resourceLoading.value || removingBinding.value) return;
  const generation = loadGeneration;
  const current = () => generation === loadGeneration && route.params.id === binding.mediaId;
  removingBinding.value = binding.configId;
  resourceError.value = "";
  try {
    await confirmedSourceWorks.remove(binding, revision);
    if (current()) await requestResourceSearch();
  } catch (cause) {
    if (current()) resourceError.value = cause instanceof Error ? cause.message : "无法解除来源绑定";
  } finally {
    if (current()) removingBinding.value = "";
  }
}

async function enableSourceAndSearch(config: SourceConfig): Promise<void> {
  const target = media.value;
  if (!target || resourceLoading.value) return;
  const generation = loadGeneration;
  const current = () => generation === loadGeneration && route.params.id === target.id && media.value?.id === target.id;
  const sourceWasSaved = sourceStore.configs.some(({ id }) => id === config.id);
  resourceError.value = "";
  resourceLoading.value = true;
  try {
    const unavailable = sourcePlatformUnavailableReason(config);
    if (unavailable) throw new Error(unavailable);
    if (exactSource.value && !matchesExactSourceConfig(target, config, createSourceProvider(config).id)) {
      throw new Error("来源配置已更改，请重新选择来源后搜索。");
    }
    const enabled = sourceWasSaved
      ? await sourceStore.patch(config, { enabled: true })
      : await sourceStore.save({ ...config, enabled: true, updatedAt: new Date().toISOString() });
    if (!current()) return;
    const option = resourceSourceOptions.value.find(({ config: latest }) => sourceIdentity(latest) === sourceIdentity(enabled));
    if (!option || (exactSourceInvalidated.value && !sourceDisplayNameForMedia(target))) throw new Error("来源配置已更改，请重新选择来源后搜索。");
    resourceSourceFilter.value = option.providerId;
  } catch (cause) {
    if (current()) resourceError.value = cause instanceof Error ? cause.message : "来源启用失败，配置未改动";
    return;
  } finally { if (current()) resourceLoading.value = false; }
  await requestResourceSearch();
}

function openResources(focus = false): void {
  const generation = loadGeneration;
  resourcePanelOpen.value = true;
  if (!resourceSourceFilter.value) resourceSourceFilter.value = "all";
  void nextTick(() => {
    if (generation !== loadGeneration) return;
    if (focus) focusDetailSection("#subject-resources-title");
    else detailPage.value?.querySelector("#subject-resources")?.scrollIntoView({ block: "start" });
  });
  if (!resourceSearchRequested.value && (updateScope.value || resourceSourceOptions.value.some((option) => option.config.enabled))) void requestResourceSearch();
}

function searchBookEditions(): void {
  if (resourceLoading.value || !media.value) return;
  if (!exactSource.value) resourceSourceFilter.value = "all";
  openResources(true);
  if (!resourceLoading.value && resourceSourceOptions.value.some(({ config }) => config.enabled)) void requestResourceSearch();
}

async function downloadEditionVolume(resource: ResourceItem): Promise<void> {
  const generation = loadGeneration;
  bookDownloadFeedback.value = "";
  const result = await addResource(resource);
  if (loadGeneration === generation) bookDownloadFeedback.value = result.status === "accepted" ? "已加入下载，可在下载中心查看。" : result.message;
}
type ResourceDownloadResult = { status: "accepted" } | { status: "failed" | "cancelled" | "registered"; message: string };

class ResourceSourceChangedError extends Error {
  constructor() { super("作品或来源配置已更改，请重新搜索资源后再下载。"); }
}

async function addResource(resource: ResourceItem, batch = false): Promise<ResourceDownloadResult> {
  if (!media.value || addingResourceId.value) return { status: "failed", message: "当前资源不可下载，请重新选择。" };
  const targetMedia = media.value;
  const generation = loadGeneration;
  const sourceConfig = resourceSourceConfigs.get(resource.id) ?? findSourceConfig(resource.sourceId);
  const sourceVersion = resourceSourceVersions.get(resource.id);
  const bindingVersion = resourceBindingVersions.get(resource.id);
  const dependsOnSource = resourceSourceConfigs.has(resource.id) || !isStandaloneLink(resource);
  const assertCurrentResource = () => {
    if (generation !== loadGeneration || media.value?.id !== targetMedia.id || !resources.value.some((item) => item === resource) || !resourceIncluded(resource)
      || dependsOnSource && (!sourceConfig || !currentSource(sourceConfig, sourceVersion))) {
      throw new ResourceSourceChangedError();
    }
  };
  async function withAuthorizedResource<T>(action: () => T): Promise<Awaited<T>> {
    assertCurrentResource();
    if (!dependsOnSource) return await action();
    // Binding edits take these locks in the same order.
    const checksBinding = sourceConfig && supportsConfirmedSourceWork(targetMedia, sourceConfig);
    const authorize = () => sourceStore.withCurrentConfigs((configs) => {
      if (checksBinding) confirmedSourceWorks.refresh();
      assertCurrentResource();
      const current = configs.find(({ id }) => id === sourceConfig?.id);
      if (!current?.enabled || !sourceConfig || sourceIdentity(current) !== sourceIdentity(sourceConfig) ||
        checksBinding && (confirmedSourceWorks.error || bindingIds.value.get(current.id) !== bindingVersion)) {
        throw new ResourceSourceChangedError();
      }
      return action();
    });
    return await (checksBinding ? withRepositoryWriteLock("confirmed-source-works", authorize) : authorize());
  }
  async function startCurrentResource<T>(start: () => T): Promise<Awaited<T>> {
    const { result } = await withAuthorizedResource(() => {
      const result = Promise.resolve(start());
      // Network and native downloads may be lengthy. Release the write locks
      // after the authorized start, before waiting for the operation to finish.
      void result.catch(() => undefined);
      return { result };
    });
    return await result;
  }
  addingResourceId.value = resource.id;
  if (!batch) resourceError.value = "";
  let localTaskId: string | undefined;
  async function completeLocal(path: string, notice: string): Promise<ResourceDownloadResult> {
    const id = localTaskId;
    if (!id) throw new Error("任务状态无法确认，请在下载中心检查。");
    if (await localDownloadStore.complete(id, path)) {
      if (generation === loadGeneration) { resourceNotice.value = notice; completedLocalTaskId.value = id; }
      return { status: "accepted" };
    }
    if (localDownloadStore.isCancelled(id)) {
      if (!batch && generation === loadGeneration) resourceNotice.value = "下载已取消。";
      return { status: "cancelled", message: "已取消，可重新选择。" };
    }
    throw new Error("任务状态无法确认，请在下载中心检查。");
  }
  try {
    assertCurrentResource();
    if (isAndroidRuntime() && (resource.protocol !== "http" || ["public_video", "jmcomic_cbz"].includes(String(resource.metadata.downloadMode)))) throw new Error("这个下载方式需要电脑版；安卓可使用文件直链、漫画 CBZ 与轻小说 TXT 来源");
    if (resource.metadata.downloadMode === "external_link") {
      const target = new URL(resource.targetUrl);
      if (!["https:", "http:"].includes(target.protocol)) throw new Error("来源链接不是有效的网页地址");
      await startCurrentResource(() => {
        if (isTauriRuntime()) return openUrl(target.toString());
        window.open(target.toString(), "_blank", "noopener,noreferrer");
      });
      if (generation === loadGeneration) resourceNotice.value = "已打开来源分享页面；它是网页入口，下载文件需在来源中确认。";
      return { status: "accepted" };
    }
    const provider = resourceProviders.get(resource.id) ??
      ((isNovelResource(resource) || isMangaResource(resource)) && sourceConfig ? createSourceProvider(sourceConfig, [resource]) : undefined);
    if ((isNovelResource(resource) || isMangaResource(resource)) && !provider) {
      throw new Error("该章节的来源配置已移除，请先恢复来源；不会把章节网页当作文件下载");
    }
    const binding = sourceConfig && confirmedSourceWorks.find(targetMedia.id, sourceConfig);
    const sourceDisplayName = sourceDisplayNameForMedia(targetMedia);
    const format = resource.format?.toLowerCase();
    const bookEdition = targetMedia.type === "novel" || targetMedia.type === "manga" ? resourceBookEdition(resource, sourceConfig) : undefined;
    const associatedResource = {
      ...resource,
      mediaId: targetMedia.id,
      metadata: { ...resource.metadata, ...(sourceDisplayName ? { sourceDisplayName } : {}),
        ...(bookEdition ? { bookEdition } : {}),
        ...(binding?.sourceItemId === resource.sourceItemId ? { confirmedSourceConfigId: binding.configId, confirmedSourceEndpoint: binding.endpoint } : {}) },
    };
    if (!resourceRepository) await initializeResourceRepository();
    if (!resourceRepository) throw new Error("资源记录存储尚未就绪");
    // A rejected duplicate must not replace the original work's association.
    const isNovelFile = targetMedia.type === "novel" && (format === "epub" || format === "txt" && resource.metadata.downloadMode === "direct_file");
    const deferFileAssociation = targetMedia.type === "visual_novel" || format === "epub" || isNovelFile;
    if (!deferFileAssociation) await withAuthorizedResource(() => resourceRepository!.upsert(associatedResource));
    assertCurrentResource();
    const settings = loadSettings();
    if (resource.metadata.downloadMode === "public_video") {
      const outputRoot = settings.libraryDirectory;
      if (!isAbsoluteWindowsPath(outputRoot)) throw new Error("请先在设置中选择有效的作品库目录");
      const title = sanitizeFileName(resource.title || targetMedia.title).slice(0, 150);
      const quality = resource.resolution?.match(/^\d{3,4}p$/i)?.[0];
      const outputPath = joinWindowsPath(outputRoot, "Anime", sanitizeFileName(targetMedia.title).slice(0, 120), title + (quality ? ` - ${quality}` : "") + ".mp4");
      await startCurrentResource(() => {
        localTaskId = localDownloadStore.create({ kind: "video", title: resource.title + (quality ? ` · ${quality}` : ""), sourceName: sourceConfig?.name ?? "公开投稿", directory: outputRoot, outputPath, totalUnits: 100,
          reading: { mediaId: targetMedia.id, seriesTitle: targetMedia.title, unitTitle: resource.title, ...(resource.episode !== undefined ? { unitNumber: resource.episode } : {}) } });
        return downloadPublicVideo({
          url: resource.targetUrl, outputRoot, outputPath, operationId: localTaskId,
          isCancelled: () => localDownloadStore.isCancelled(localTaskId!),
          onProgress: (progress) => localDownloadStore.update(localTaskId!, {
            stage: progress.stage === "merging" ? "packaging" : progress.stage === "preparing" ? "preparing" : "downloading",
            completedUnits: Math.round(progress.percent), totalUnits: 100,
            detail: progress.detail || (progress.stage === "merging" ? "正在合并为可播放的 MP4" : progress.stage === "preparing" ? "正在读取公开视频信息" : `下载进度 ${Math.round(progress.percent)}%`),
          }),
        });
      });
      return await completeLocal(outputPath, `视频已下载：${outputPath}`);
    }
    if (provider?.downloadNovel && isNovelResource(resource)) {
      const descriptor = provider.prepareNovelDownload
        ? await startCurrentResource(() => provider.prepareNovelDownload!(resource.id))
        : {
            title: metadataString(resource, "seriesTitle") || targetMedia.title,
            volume: metadataString(resource, "volumeTitle") || resource.title,
            chapterCount: 0,
          };
      assertCurrentResource();
      if (!isAbsoluteWindowsPath(settings.obsidianEbookDirectory)) {
        throw new Error("请先在设置中填写有效的电子书输出目录（绝对路径）");
      }
      const { path: outputPath } = await bookDownloadOutput({ root: settings.obsidianEbookDirectory, title: descriptor.title,
        filename: `${descriptor.title} - ${descriptor.volume}.txt`, media: targetMedia, resource, config: sourceConfig });
      await startCurrentResource(() => {
        localTaskId = localDownloadStore.create({
          kind: "novel",
          title: `${descriptor.title} · ${descriptor.volume}`,
          sourceName: sourceConfig?.name ?? provider.name,
          directory: settings.obsidianEbookDirectory,
          outputPath,
          totalUnits: descriptor.chapterCount,
          reading: { mediaId: targetMedia.id, resourceId: resource.id, sourceDisplayName, bookEdition, seriesTitle: descriptor.title, unitTitle: descriptor.volume, unitNumber: resourceBookUnitNumber(resource) },
        });
        return provider.downloadNovel!(resource.id, {
          incomingRoot: settings.incomingDirectory,
          outputRoot: settings.obsidianEbookDirectory,
          outputPath,
          isCancelled: () => localDownloadStore.isCancelled(localTaskId!),
          onProgress: (progress) => localDownloadStore.update(localTaskId!, {
            stage: progress.stage,
            completedUnits: progress.completed,
            totalUnits: progress.total,
            detail: progress.detail,
          }),
        });
      });
      return await completeLocal(outputPath, `已生成 TXT：${outputPath}（${descriptor.chapterCount} 章）`);
    }
    if ((provider?.prepareMangaDownload || provider?.downloadMangaChapter) && isMangaResource(resource)) {
      const descriptor = provider.prepareMangaDownload
        ? await startCurrentResource(() => provider.prepareMangaDownload!(resource.id))
        : {
            imageUrls: [],
            title: metadataString(resource, "seriesTitle") || targetMedia.title,
            chapter: metadataString(resource, "chapterName") || resource.title,
          };
      assertCurrentResource();
      if (!isAbsoluteWindowsPath(settings.obsidianEbookDirectory) || !isAbsoluteWindowsPath(settings.incomingDirectory)) {
        throw new Error("请先在设置中填写有效的 Obsidian 电子书和 Incoming 绝对路径");
      }
      const stamp = `${Date.now()}-${newId()}`;
      const outputRoot = settings.obsidianEbookDirectory;
      const tempDirectory = joinWindowsPath(settings.incomingDirectory, "MangaTemp", stamp);
      const edition = metadataString(resource, "editionLabel");
      const editionKey = `${sourceConfig?.id ?? resource.sourceId}-${resource.sourceItemId}`;
      const { path: outputPath } = await bookDownloadOutput({ root: outputRoot, title: descriptor.title,
        filename: `${descriptor.title} - ${descriptor.chapter}.cbz`, media: targetMedia, resource, config: sourceConfig });
      await startCurrentResource(() => {
        localTaskId = localDownloadStore.create({
          kind: "manga",
          title: `${descriptor.title} · ${descriptor.chapter}`,
          sourceName: sourceConfig?.name ?? provider.name,
          directory: outputRoot,
          outputPath,
          cleanupPaths: [
            { path: tempDirectory, allowedRoot: settings.incomingDirectory },
          ],
          totalUnits: descriptor.imageUrls.length,
          reading: { mediaId: targetMedia.id, resourceId: resource.id, sourceDisplayName, bookEdition, editionId: editionKey,
            comicEdition: sourceConfig ? comicKey(comicWork(sourceConfig, resource.sourceItemId, descriptor.title)) : undefined,
            seriesTitle: descriptor.title + (edition ? ` · ${edition}` : ""), unitTitle: descriptor.chapter, ...(resource.chapter !== undefined ? { unitNumber: resource.chapter } : {}) },
        });
        const input = {
          imageUrls: descriptor.imageUrls,
          incomingRoot: settings.incomingDirectory,
          tempDirectory,
          outputRoot,
          outputPath,
          isCancelled: () => localDownloadStore.isCancelled(localTaskId!),
          onProgress: (progress: { stage: "downloading" | "packaging"; completed: number; total: number; detail?: string }) => localDownloadStore.update(localTaskId!, {
            stage: progress.stage,
            completedUnits: progress.completed,
            totalUnits: progress.total,
            detail: progress.detail,
          }),
          ...(descriptor.referer ? { referer: descriptor.referer } : {}),
          ...(descriptor.cookie ? { cookie: descriptor.cookie } : {}),
        };
        return provider.downloadMangaChapter ? provider.downloadMangaChapter(resource.id, input) : createMangaChapterService().downloadAndPackage(input);
      });
      return await completeLocal(outputPath, `已生成 CBZ：${outputPath}`);
    }
    const target = resource.metadata.needsFreshDownloadTarget === true ? parseDownloadTarget(resource.targetUrl)
      : provider ? await startCurrentResource(() => provider.resolve(resource.id)) : parseDownloadTarget(resource.targetUrl);
    const configuredDirectory = isNovelFile ? settings.obsidianEbookDirectory : settings.downloadDirectory || settings.incomingDirectory;
    const friendlyName = sanitizeFileName(resource.title, "未命名资源");
    const extension = target.filename?.match(/\.[a-z0-9]{2,8}$/i)?.[0] ?? "";
    const bookName = metadataString(resource, "downloadFileName") || target.filename || `${friendlyName}.${format}`;
    if (isNovelFile && !isAbsoluteWindowsPath(configuredDirectory)) throw new Error("请先在设置中填写有效的电子书输出目录（绝对路径）");
    const bookOutput = isNovelFile ? await bookDownloadOutput({ root: configuredDirectory,
      title: metadataString(resource, "seriesTitle") || targetMedia.title, filename: bookName, media: targetMedia, resource, config: sourceConfig }) : undefined;
    const directory = targetMedia.type === "visual_novel" ? await galgameDownloadDirectory(configuredDirectory, resource, targetMedia.title) : bookOutput?.directory ?? configuredDirectory;
    assertCurrentResource();
    const filename = targetMedia.type === "visual_novel" && target.protocol === "http"
      ? galgameDownloadFileName(resource, target.filename) : bookOutput ? bookOutput.filename
        : isAndroidRuntime() ? sanitizeMobileFileName(resource.title + extension, "未命名资源") : `${friendlyName}${extension}`;
    const persistBeforeStart = resource.metadata.needsFreshDownloadTarget === true;
    await downloadStore.add(target.url, directory, { mediaId: targetMedia.id, resourceId: resource.id, sourceName: sourceConfig?.name, filename },
      undefined, (insert) => withAuthorizedResource(async () => {
        if (persistBeforeStart) await resourceRepository!.upsert(associatedResource);
        assertCurrentResource();
        await insert();
      }));
    let associationWarning = "";
    if (deferFileAssociation && !persistBeforeStart) {
      try { await resourceRepository.upsert(associatedResource); }
      catch { associationWarning = "下载已加入，但作品资源关联未能保存。请到下载中心查看任务，避免重复添加。"; }
    }
    if (generation === loadGeneration) resourceNotice.value = associationWarning || `已加入下载中心：${resource.title}`;
    return { status: "accepted" };
  } catch (cause) {
    let failure = cause;
    if (dependsOnSource && !localTaskId && !(cause instanceof ResourceSourceChangedError || cause instanceof DownloadTaskRegisteredError)) {
      try { await withAuthorizedResource(() => undefined); }
      catch (verification) { if (verification instanceof ResourceSourceChangedError) failure = verification; }
    }
    const message = failure instanceof Error ? failure.message : typeof failure === "string" ? failure : "加入下载失败";
    let cleanupWarning = "";
    if (localTaskId) {
      try { await localDownloadStore.fail(localTaskId, message); }
      catch { cleanupWarning = "临时文件清理失败，请在下载中心查看输出位置。"; }
      if (localDownloadStore.isCancelled(localTaskId)) {
        if (!batch && generation === loadGeneration) {
          resourceNotice.value = "下载已取消。";
          if (cleanupWarning) resourceError.value = cleanupWarning;
        }
        return { status: "cancelled", message: `已取消。${cleanupWarning}` };
      }
    }
    const registered = failure instanceof DownloadTaskRegisteredError;
    const details = [message, cleanupWarning, registered && !message.includes("下载中心") ? "请到下载中心处理已有任务。" : ""].filter(Boolean).join(" ");
    if (!batch && generation === loadGeneration) resourceError.value = details;
    if (sourceConfig && !(failure instanceof ResourceSourceChangedError)) await recordSourceDiagnostic(sourceConfig, "resolve", message, { mediaId: targetMedia.id, resourceId: resource.id });
    return { status: registered ? "registered" : "failed", message: details };
  } finally {
    if (generation === loadGeneration) addingResourceId.value = "";
  }
}

function findSourceConfig(sourceId: string): SourceConfig | undefined {
  const target = media.value;
  if (target && exactSource.value) {
    const matching = resourceSourceOptions.value.filter(({ config, providerId }) => providerId === sourceId &&
      sourceStore.configs.some((saved) => saved.id === config.id) && matchesExactSourceConfig(target, config, providerId));
    return (matching.find(({ config }) => config.enabled) ?? matching[0])?.config;
  }
  for (const config of sourceStore.configs) {
    try {
      if (createSourceProvider(config).id === sourceId) return config;
    } catch {
      // Invalid disabled configurations cannot resolve a stored resource.
    }
  }
  return undefined;
}

async function addManualResource(): Promise<void> {
  if (!media.value) return;
  const targetMedia = media.value;
  const generation = loadGeneration;
  manualAdding.value = true;
  resourceError.value = "";
  try {
    const target = parseDownloadTarget(manualResourceUrl.value);
    if (!resourceRepository) await initializeResourceRepository();
    if (!resourceRepository) throw new Error("资源记录存储尚未就绪");
    const resource: ResourceItem = {
      id: `manual:${newId()}`,
      sourceId: "manual",
      sourceItemId: targetMedia.id,
      mediaId: targetMedia.id,
      title: manualResourceTitle.value.trim() || target.filename || target.url,
      protocol: target.protocol,
      targetUrl: target.url,
      metadata: { manual: true, filename: target.filename ?? null },
      createdAt: new Date().toISOString(),
    };
    await resourceRepository.upsert(resource);
    if (generation === loadGeneration) {
      resources.value = [resource, ...resources.value.filter((item) => resourceDedupeKey(item) !== resourceDedupeKey(resource))];
      resourceSourceNames.set(resource.id, "手动链接");
    }
    const settings = loadSettings();
    const configuredDirectory = settings.downloadDirectory || settings.incomingDirectory;
    const directory = targetMedia.type === "visual_novel" ? await galgameDownloadDirectory(configuredDirectory, resource, targetMedia.title) : configuredDirectory;
    await downloadStore.add(target.url, directory, { mediaId: targetMedia.id, resourceId: resource.id, sourceName: "手动链接" });
    if (generation === loadGeneration) {
      manualResourceUrl.value = "";
      manualResourceTitle.value = "";
      resourceNotice.value = "手动链接已关联当前作品并加入下载中心。";
    }
  } catch (cause) {
    if (generation === loadGeneration) resourceError.value = cause instanceof Error ? cause.message : "手动资源添加失败";
  } finally {
    if (generation === loadGeneration) manualAdding.value = false;
  }
}

function toggleResource(resourceId: string): void {
  const resource = activeVersionResources.value.find((resource) => resource.id === resourceId);
  if (!resource || resource.metadata.downloadMode === "external_link") return;
  selectedResourceIds.value = selectedResourceIds.value.includes(resourceId)
    ? selectedResourceIds.value.filter((id) => id !== resourceId)
    : [...selectedResourceIds.value, resourceId];
}

function toggleAllVisible(): void {
  const visibleIds = activeVersionResources.value.filter((resource) => resource.metadata.downloadMode !== "external_link").map((resource) => resource.id);
  selectedResourceIds.value = allVisibleSelected.value
    ? selectedResourceIds.value.filter((id) => !visibleIds.includes(id))
    : [...new Set([...selectedResourceIds.value, ...visibleIds])];
}

async function addSelectedResources(confirmedIds?: string[]): Promise<void> {
  if (addingResourceId.value || batchAdding.value) return;
  const generation = loadGeneration;
  const ids = new Set(confirmedIds ?? selectedResourceIds.value);
  const selected = activeVersionResources.value.filter((resource) => resource.metadata.downloadMode !== "external_link" && ids.has(resource.id));
  if (!selected.length) return;
  batchAdding.value = true;
  resourceError.value = "";
  resourceNotice.value = "";
  const remaining: string[] = [];
  const failures: string[] = [];
  let accepted = 0;
  try {
    for (const resource of selected) {
      if (generation !== loadGeneration) break;
      const result = await addResource(resource, true);
      if (result.status === "accepted") {
        accepted += 1;
        continue;
      }
      failures.push(`${resource.title}：${result.message}`);
      if (result.status === "failed" || result.status === "cancelled") remaining.push(resource.id);
    }
    if (generation === loadGeneration) {
      const currentIds = new Set(resources.value.map(({ id }) => id));
      const retry = remaining.filter((id) => currentIds.has(id));
      const attempted = new Set(selected.map(({ id }) => id));
      selectedResourceIds.value = [...selectedResourceIds.value.filter((id) => !attempted.has(id)), ...retry];
      if (confirmedIds) bookRetryIds.value = retry;
      if (!accepted) resourceNotice.value = "";
      if (failures.length) resourceError.value = [`本批次下载有 ${failures.length} 项未完成。`, ...failures].join("\n");
    }
  } finally {
    if (generation === loadGeneration) batchAdding.value = false;
  }
}

async function recordSourceDiagnostic(config: SourceConfig, stage: "search" | "resolve", message: string, snapshot: Record<string, unknown>): Promise<void> {
  if (!diagnosticRepository) return;
  try {
    await diagnosticRepository.record(createSourceDiagnostic({
      sourceId: config.id,
      sourceName: config.name,
      stage,
      message,
      snapshot: { sourceType: config.type, sourceUrl: config.url, ...snapshot },
    }));
  } catch {
    // 诊断记录失败不能影响资源读取或下载操作。
  }
}

async function toggleSaved(): Promise<void> {
  if (!media.value) return;
  saveError.value = "";
  saving.value = true;
  try {
    if (saved.value) await library.remove(media.value.id);
    else await library.save(media.value);
  } catch (cause) {
    saveError.value = cause instanceof Error ? cause.message : "作品保存失败";
  } finally { saving.value = false; }
}

async function setTrackingStatus(status: TrackingStatus): Promise<void> {
  if (!media.value || saving.value) return;
  saving.value = true; saveError.value = "";
  try { await trackingStore.update(media.value, { status, ...(details.value?.episodes ? { total: details.value.episodes } : {}) }); }
  catch (cause) { saveError.value = cause instanceof Error ? cause.message : "追番状态保存失败"; }
  finally { saving.value = false; }
}

async function advanceTracking(): Promise<void> {
  if (!media.value || saving.value) return;
  saving.value = true; saveError.value = "";
  try {
    await trackingStore.advance(media.value, tracking.value.total ?? details.value?.episodes);
  } catch (cause) { saveError.value = cause instanceof Error ? cause.message : "进度保存失败"; }
  finally { saving.value = false; }
}

function typeLabel(type: Media["type"]): string {
  return { anime: "动画", manga: "漫画", novel: "小说", visual_novel: "视觉小说" }[type];
}

function formatDuration(minutes: number): string {
  if (minutes < 60) return `${minutes} 分钟`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest ? `${hours} 小时 ${rest} 分钟` : `${hours} 小时`;
}

function metadataText(value: unknown): string {
  if (Array.isArray(value)) return value.join("、");
  if (value && typeof value === "object") return JSON.stringify(value);
  return String(value ?? "—");
}

function resourceLanguageScore(resource: ResourceItem): number {
  const searchable = `${resource.language ?? ""} ${resource.title}`.toLocaleLowerCase();
  if (/(简中|简体|chs|gb|zh(?:[-_ ]?hans)?(?:[-_ ]?cn)?)/i.test(searchable)) return 3;
  if (/(双语|中英|bilingual|简繁)/i.test(searchable)) return 2;
  if (/(繁中|繁体|cht|big5|zh[-_ ]?hant)/i.test(searchable)) return 1;
  return 0;
}

function isMangaResource(resource: ResourceItem): boolean {
  return resource.metadata.downloadMode === "manga_cbz" || resource.metadata.downloadMode === "jmcomic_cbz";
}

function isNovelResource(resource: ResourceItem): boolean {
  return resource.metadata.downloadMode === "novel_txt";
}

function metadataString(resource: ResourceItem, key: string): string {
  const value = resource.metadata[key];
  return typeof value === "string" ? value.trim() : "";
}

function isAbsoluteWindowsPath(value: string): boolean {
  if (isAndroidRuntime()) return value.startsWith("/") && !value.startsWith("//") && !value.includes("\\") && !value.split("/").some((part) => part === ".." || part === ".");
  return /^(?:[A-Za-z]:[\\/]|\\\\)/.test(value.trim());
}
</script>

<template>
  <div ref="detailPage" class="subject-detail-page" :data-kind="media?.type" :style="coverColors" :class="{ 'anime-detail-page': watchPath }">
    <Teleport to="#subject-back">
      <nav class="subject-breadcrumb" aria-label="返回搜索">
        <button v-if="!exactSource && previousPage" type="button" aria-label="返回上一页" :title="returnLabel" @click="router.back()">
          <AppIcon name="back" :size="22" />
        </button>
        <RouterLink v-else-if="!exactSource && watchPath" to="/" replace aria-label="返回发现" title="返回发现"><AppIcon name="back" :size="22" /></RouterLink>
        <RouterLink v-else :to="searchReturnLocation" :aria-label="exactSource ? '← 返回资源搜索' : '← 返回作品搜索'"
          :title="exactSource ? '返回资源搜索' : '返回作品搜索'"><AppIcon name="back" :size="22" /></RouterLink>
      </nav>
    </Teleport>
    <div v-if="loading && !media" class="subject-loading-shell" role="status"><div></div><section><i></i><i></i><i></i><p>正在打开作品资料…</p></section></div>
    <section v-if="error && !media" class="subject-load-failed" role="alert"><h1>这次没能打开作品</h1><p>{{ error }}</p><div><button type="button" @click="load">重新加载</button><RouterLink to="/resources">从来源查找作品 →</RouterLink></div></section>
    <template v-if="media && displayMedia">
      <SubjectHero :key="media.id" @colors="coverColors = $event" :media="displayMedia"
        :has-reading="!!bookPrimary || !!comicChoice" :has-directory="!!resources.length" :details="details" :saved="saved" :tracking="tracking" :busy="saving" @save="toggleSaved" @resources="openResources(true)" @status="setTrackingStatus" @advance="advanceTracking">
        <template #watch>
          <RouterLink v-if="bookPrimary" class="subject-watch-link" :to="workBookLink(bookPrimary.book, bookPrimary.progress)">
            <AppIcon name="manga" :size="18" />{{ bookPrimary.progress ? '继续阅读' : '离线阅读' }}
          </RouterLink>
          <button v-else-if="comicChoice" type="button" class="subject-watch-link" @click="readComic(comicChoice.item)">
            <AppIcon name="manga" :size="18" />{{ comicChoice.page ? '继续阅读' : '开始阅读' }}
          </button>
          <RouterLink v-if="watchPath" class="subject-watch-link" :to="watchPath" @click="rememberBindingTarget">
            <AppIcon name="play" :size="17" />{{ resumeNumber ? '继续观看 第 ' + String(resumeNumber).padStart(2, '0') + ' 集' : '在线观看' }}
          </RouterLink>
        </template>
        <template #reading>
          <span v-if="bookPrimary">{{ bookPrimary.book.title }} · {{ bookPrimary.progress ? readingPosition(bookPrimary.progress) : bookPrimary.book.edition }}</span>
          <span v-else-if="comicChoice">{{ chapterLabel(comicChoice.item) }}<template v-if="comicChoice.page"> · 第 {{ comicChoice.page }} 页</template> · {{ sourceNamesView[comicChoice.item.id] }}</span>
        </template>
        <template #primary>
          <RouterLink v-if="completedLocalTaskId && completedLocalTaskId !== bookPrimary?.book.file.id && localDownloadStore.ownedOutputPath(completedLocalTaskId)" class="subject-offline-link"
            :to="'/viewer/local/' + encodeURIComponent(completedLocalTaskId)">{{ media.type === 'anime' ? '播放本地文件' : '立即阅读' }}</RouterLink>
        </template>
        <template #actions>
          <nav class="subject-sections" aria-label="作品分区">
            <button type="button" @click="focusDetailSection('#subject-overview-title')">简介</button>
            <button v-if="hasAnimeEpisodes" type="button" @click="focusDetailSection('#subject-episodes-title')">剧集</button>
            <button v-if="bookKind && !updateScope" type="button" @click="openEditionSection">卷章与版本</button>
            <RouterLink v-if="media.type === 'manga'" to="/comics">漫画书架</RouterLink>
          </nav>
          <div class="subject-extra-actions">
            <button class="subject-title-button" type="button" title="选择显示名称" aria-label="选择显示名称" :aria-expanded="editingTitle" :disabled="titleSaving" @click="editingTitle ? editingTitle = false : editTitle()"><AppIcon name="note" :size="16" /><span>选择显示名称</span></button>
            <RouterLink v-if="workUpdatesLocation" class="subject-updates-link" :to="workUpdatesLocation">查看本作品追更</RouterLink>
          </div>
        </template>
      </SubjectHero>
      <form v-if="editingTitle" class="card display-title-form" aria-label="选择显示名称" :aria-busy="titleSaving" @submit.prevent="writeDisplayTitle(false)">
        <p v-if="titleBasis" class="title-evidence">当前依据：{{ titleBasisLabels[titleBasis.kind] }}<template v-if="titleBasis.sources.length">（{{ titleBasis.sources.join('、') }}）</template></p>
        <label for="preferred-work-title">偏好的名称</label>
        <input id="preferred-work-title" v-model="preferredTitle" maxlength="160" :disabled="titleSaving" required />
        <div v-if="titleOptions.length > 1" class="form-footer" aria-label="已知名称">
          <button v-for="option in titleOptions" :key="option" type="button" class="ghost-button" :aria-pressed="preferredTitle === option" :disabled="titleSaving" @click="preferredTitle = option">{{ option }}</button>
        </div>
        <details v-if="mediaTitles.sourceTitleOptions(media).length || mediaTitles.ignoredSourceTitles(media).length" class="title-corrections">
          <summary>纠正来源译名</summary>
          <ul>
            <li v-for="option in mediaTitles.sourceTitleOptions(media)" :key="'off:' + option"><span>{{ option }}</span><button type="button" class="ghost-button" :disabled="titleSaving" @click="changeIgnoredTitle(option, true)">忽略译名</button></li>
            <li v-for="option in mediaTitles.ignoredSourceTitles(media)" :key="'on:' + option"><span>{{ option }}（已忽略）</span><button type="button" class="ghost-button" :disabled="titleSaving" @click="changeIgnoredTitle(option, false)">恢复候选译名</button></li>
          </ul>
        </details>
        <div class="form-footer">
          <button type="submit" class="primary-button" :disabled="titleSaving">保存显示名称</button>
          <button v-if="mediaTitles.hasPreferred(media)" type="button" class="ghost-button" :disabled="titleSaving" @click="writeDisplayTitle(true)">使用默认名称</button>
        </div>
        <p v-if="titleError" class="error-message" role="alert">{{ titleError }}</p>
      </form>
      <p v-if="saveError || library.error || media.metadata.sourceSaveError" class="subject-inline-error" role="alert">{{ saveError || library.error || media.metadata.sourceSaveError }}；这不会影响当前作品的资料浏览。</p>
      <p v-if="metadataNotice" class="subject-inline-note">{{ metadataNotice }}</p>
      <AnimeEpisodePanel v-if="hasAnimeEpisodes" :key="media.id" :media="media" :total="details?.episodes" :local-videos="animeVideos"
        :watch-path="watchPath" @resume="resumeNumber = $event" @watch="rememberBindingTarget" @resources="openResources(true)">
        <template #back><button type="button" class="subject-return-top" aria-label="从剧集返回作品页首" @click="focusDetailSection('#subject-title')">返回作品页首</button></template>
      </AnimeEpisodePanel>
      <RelatedMedia v-if="watchPath && !exactSource" :media="media" />
      <WorkBooks v-if="bookKind && !updateScope && currentBook" :books="offline" :kind="bookKind" :current="currentBook.book"
        :progress="currentBook.progress" @editions="openEditionSection" />
      <section v-if="bookKind && !exactSource && !updateScope && !resourcePanelOpen && !resources.length" class="book-start">
        <div>
          <h2>{{ bookKind === 'manga' ? '章节目录' : '卷册目录' }}</h2>
          <p>{{ bookKind === 'manga' ? '选择来源后，可按话数和语言找章节。' : '从已启用的来源查找卷册，按格式和插图筛选。' }}</p>
        </div>
        <form @submit.prevent="openResources(true)">
          <select v-if="resourceSourceOptions.some(({ config }) => config.enabled)" v-model="resourceSourceFilter"
            :aria-label="bookKind === 'manga' ? '章节来源' : '卷册来源'">
            <option value="all">所有已启用来源</option>
            <option v-for="option in resourceSourceOptions.filter(({ config }) => config.enabled)" :key="option.config.id"
              :value="option.providerId">{{ option.config.name }}</option>
          </select>
          <button type="submit" class="ghost-button">{{ resourceSourceOptions.some(({ config }) => config.enabled) ? '加载目录' : '选择来源' }} <AppIcon name="right" :size="15" /></button>
        </form>
      </section>
      <SubjectResourcePanel :key="media.id" :media-id="media.id" :resume-resource-id="comicChoice?.page ? comicChoice.item.id : undefined" :media-type="media.type" v-if="resourcePanelOpen || resources.length" v-model:source="resourceSourceFilter" v-model:work="resourceWorkFilter" v-model:keyword="sourceSearchKeyword" v-model:filter="resourceQuery" v-model:protocol="resourceProtocol" v-model:galgame-filters="galgameFilters" v-model:manual-url="manualResourceUrl" v-model:manual-title="manualResourceTitle" :options="resourceSourceOptions" :directory-items="bookKind && !updateScope ? scopedResources : undefined" :resources="visibleResources" :total-count="resources.length" :selected="selectedResourceIds" :book-retry-ids="bookRetryIds.length ? bookRetryIds : undefined" :loading="resourceLoading" :queried="resourceSearchRequested" :error="resourceError" :notice="resourceNotice" :adding="addingResourceId" :batch-adding="batchAdding" :source-names="sourceNamesView" :group-titles="resourceGroupTitles" :warnings="resourceWarnings" :manual-adding="manualAdding" :exact="!!exactSource" :update-scope="!!updateScope" :focused-resource-id="focusedResourceId"
        @read="readComic" :playable-resource-ids="playableResources" :opening-online="openingOnline" @play="playResource"
        @search="requestResourceSearch" @enable="enableSourceAndSearch" @add="addResource" @batch="addSelectedResources" @confirm-book-download="addSelectedResources" @toggle="toggleResource" @toggle-all="toggleAllVisible" @manual="addManualResource">
        <template #directory>
          <BookDirectoryFilters v-if="bookKind && !updateScope && (scopedResources.length || bookFilters.category || bookFilters.language || bookFilters.illustrated || bookFilters.reverse)"
            :kind="bookKind" :entries="scopedResources" :filters="bookFilters" @change="bookFilters = $event" />
        </template>
        <template #update-scope><RouterLink :to="allResourcesLocation">查看全部资源</RouterLink></template>
        <template #back><button type="button" class="subject-return-top" @click="focusDetailSection('#subject-title')">返回作品页首</button></template>
        <template #confirmed-sources>
          <div v-if="bindingLocation || bindingRecords.length" class="subject-source-bindings">
            <RouterLink v-if="bindingLocation" :to="bindingLocation" @click="rememberBindingTarget">绑定来源作品</RouterLink>
            <div v-for="{ binding, revision, name, status, rebindLocation } in bindingRecords" :key="binding.configId">
              <span>已绑定：{{ name }} · {{ binding.title }}</span>
              <small v-if="status">{{ status }}</small>
              <RouterLink v-if="status && rebindLocation" :to="rebindLocation" @click="rememberBindingTarget">重新绑定 {{ name }}</RouterLink>
              <button type="button" class="ghost-button" :disabled="resourceLoading || !!removingBinding" @click="removeSourceBinding(binding, revision)">{{ removingBinding === binding.configId ? '正在解除…' : '解除绑定' }}</button>
            </div>
            <small v-if="bindingRecords.some(({ status }) => !status)">已绑定来源按作品 ID 查询，可重新绑定以更改所选条目。</small>
            <p v-if="confirmedSourceWorks.error" class="error-message" role="status">{{ confirmedSourceWorks.error }}</p>
          </div>
          <details v-if="!exactSource && (availableReviewCandidates.length || mediaTitles.ignoredSourceCandidates(media).length)" class="subject-source-review">
            <summary>核对来源候选</summary>
            <ul aria-label="当前候选作品">
              <li v-for="candidate in availableReviewCandidates" :key="candidate.key">
                <span>{{ candidate.sourceName }} · {{ candidate.title }}</span>
                <small>{{ candidate.sourceItemId ? `作品 ID ${candidate.sourceItemId} · ` : '' }}{{ candidate.evidence }}</small>
                <button type="button" class="ghost-button" :aria-label="'忽略来源候选 ' + candidate.sourceName + ' ' + candidate.title" :disabled="reviewingSource || resourceLoading || !!addingResourceId || batchAdding" @click="changeIgnoredCandidate(candidate, true)">这个候选不属于此作品</button>
              </li>
              <li v-for="candidate in mediaTitles.ignoredSourceCandidates(media)" :key="candidate.key">
                <span>{{ candidate.sourceName }} · {{ candidate.title }}（已忽略）</span><small v-if="candidate.sourceItemId">作品 ID {{ candidate.sourceItemId }}</small>
                <button type="button" class="ghost-button" :disabled="reviewingSource || resourceLoading || !!addingResourceId || batchAdding" @click="changeIgnoredCandidate(candidate, false)">恢复候选</button>
              </li>
            </ul>
            <p v-if="sourceReviewFeedback" role="status">{{ sourceReviewFeedback }}</p>
          </details>
        </template>
      </SubjectResourcePanel>
      <div v-if="bookKind && !updateScope" id="subject-editions">
        <BookEditionPanel :key="media.id" :groups="bookEditions" :kind="bookKind" :busy="resourceLoading || !!addingResourceId || batchAdding"
          :readings="bookReadingHistory" :feedback="bookDownloadFeedback" @search="searchBookEditions" @download="downloadEditionVolume" />
      </div>
      <ComicReader v-if="onlineComic" :initial="onlineComic.book" :chapter="onlineComic.chapter" :download="addResource" @close="onlineComic = undefined" />
      <div class="subject-information-grid">
        <section class="subject-story" aria-labelledby="subject-overview-title">
          <header><h2 id="subject-overview-title" tabindex="-1">关于这部作品</h2><button type="button" class="subject-return-top" @click="focusDetailSection('#subject-title')">返回作品页首</button></header>
          <p v-if="details?.airDate || media.releaseYear" class="subject-date">{{ details?.airDate || media.releaseYear + ' 年' }}</p>
          <p class="subject-summary">{{ details?.summary || media.description || '暂时没有简介。' }}</p>
          <div v-if="details?.tags.length" class="subject-topic-tags"><span v-for="tag in details.tags.slice(0, 12)" :key="tag">{{ tag }}</span></div>
          <p v-if="detailsError" class="subject-inline-note">{{ detailsError }}</p>
        </section>
        <aside class="subject-facts"><h2>作品信息</h2><dl><template v-if="details?.episodes"><dt>{{ watchPath ? '集数' : '话数' }}</dt><dd>{{ details.episodes }} {{ watchPath ? '集' : '话' }}</dd></template><template v-if="details?.studios.length"><dt>制作</dt><dd>{{ details.studios.join(' / ') }}</dd></template><template v-if="details?.developers.length"><dt>开发</dt><dd>{{ details.developers.join(' / ') }}</dd></template><template v-if="details?.platforms.length"><dt>平台</dt><dd>{{ details.platforms.join(' / ') }}</dd></template><template v-if="details?.durationMinutes"><dt>时长</dt><dd>{{ formatDuration(details.durationMinutes) }}</dd></template><dt>类型</dt><dd>{{ typeLabel(media.type) }}</dd><template v-if="media.aliases.length"><dt>别名</dt><dd>{{ media.aliases.slice(0, 4).join(' / ') }}</dd></template></dl></aside>
      </div>
      <section v-if="details?.characters.length" class="subject-characters"><header><h2>登场角色</h2><span>{{ details.characters.length }} 位角色</span></header><div><article v-for="character in details.characters.slice(0, 12)" :key="character.name"><strong>{{ character.name }}</strong><small v-if="character.role">{{ character.role }}</small><p v-if="character.actors.length">CV {{ character.actors.map(actor => actor.name).join(' / ') }}</p></article></div></section>
      <details v-if="details?.staff.length || media.externalIds.length || metadataEntries.length" class="subject-extra"><summary>制作人员与更多资料</summary><div v-if="details?.staff.length" class="subject-staff"><article v-for="member in details.staff.slice(0, 24)" :key="member.name + member.role"><span>{{ member.role || '制作' }}</span><strong>{{ member.name }}</strong></article></div><div class="subject-raw-info"><p v-for="externalId in media.externalIds" :key="externalId.provider + externalId.value"><span>{{ externalId.provider }}</span><code>{{ externalId.value }}</code></p><details v-if="metadataEntries.length"><summary>本机补充记录</summary><p v-for="[key, value] in metadataEntries" :key="key"><span>{{ key }}</span><code>{{ metadataText(value) }}</code></p></details></div></details>
    </template>
  </div>
</template>

<style scoped>
.subject-source-bindings{display:grid;gap:.5rem;margin:0 0 1rem;font-size:.8rem}
.subject-source-bindings>a{width:fit-content}
.subject-source-bindings a{color:var(--accent-deep)}
.subject-source-bindings>div{display:flex;flex-wrap:wrap;gap:.5rem;align-items:center}
.subject-source-bindings small{color:var(--text-muted)}
.title-evidence{font-size:.85rem;margin:0;color:var(--text-muted)}
.title-corrections,.subject-source-review{font-size:.85rem}
.subject-source-review{margin-bottom:1rem}
.title-corrections>summary,.subject-source-review>summary{cursor:pointer}
.title-corrections ul,.subject-source-review ul{list-style:none;display:grid;gap:.35rem;padding:0;margin:.55rem 0}
.title-corrections li,.subject-source-review li{display:flex;align-items:center;flex-wrap:wrap;gap:.5rem .75rem}
.subject-source-review small{color:var(--text-muted)}
.subject-extra-actions, .subject-sections { display: flex; align-items: center; flex-wrap: wrap; gap: 4px 12px; }
.subject-title-button, .subject-updates-link, .subject-sections button, .subject-sections a {
  padding: 4px 0; border: 0; background: none; color: var(--text); text-decoration: none;
  font-size: 13px; min-height: 34px; cursor: pointer;
}
.subject-title-button { display: inline-flex; gap: 5px; align-items: center; }
@media (max-width: 700px) {
  .subject-title-button { justify-content: center; min-width: 36px; }
  .subject-title-button span { display: none; }
}
.subject-title-button:hover, .subject-updates-link:hover, .subject-sections button:hover { color: var(--accent-deep); text-decoration: underline; }
.display-title-form{margin-bottom:24px;display:grid;gap:10px}
.display-title-form input{max-width:35rem;width:100%}
.display-title-form .form-footer{display:flex;flex-wrap:wrap;gap:8px;justify-content:start}
.display-title-form [aria-pressed="true"]{border-color:var(--accent-deep);background:var(--accent-soft);color:var(--accent-deep);font-weight:600}
.subject-detail-page { min-width: 0; color: var(--text); --work-accent: var(--cover-dark, var(--accent-strong)); }
:global([data-theme="dark"] .subject-detail-page) { --work-accent: var(--cover-light, var(--accent-strong)); }
.subject-breadcrumb > :is(a,button) {
  display: grid; place-items: center; width: 42px; height: 42px; padding: 0; border-radius: 50%;
  color: var(--text-strong); background: rgba(var(--surface-rgb), .82); border: none;
}
.subject-breadcrumb > :is(a,button):hover { color: var(--accent-deep); background: var(--surface-hover); }
.subject-return-top, .subject-offline-link {
  display: inline-flex; align-items: center; justify-content: center;
  padding: 5px 10px; min-height: 38px; border: 1px solid var(--border-strong); border-radius: 8px;
  background: var(--surface); color: var(--accent-deep); font-size: 13px; white-space: nowrap; text-decoration: none; cursor: pointer;
}
.subject-return-top:hover,.subject-offline-link:hover { background: var(--surface-hover); }
.subject-offline-link { min-height: 42px; border-color: var(--success-border); background: var(--success-bg); color: var(--green); font-weight: 700; }
.subject-detail-page :is(#preferred-work-title,#subject-overview-title) { scroll-margin-top: 84px; }
#subject-editions :deep(summary) { scroll-margin-top: 84px; }
.subject-inline-error,.subject-inline-note { line-height: 1.6; font-size: 13px; margin: 8px 0 14px; overflow-wrap: anywhere; }
.subject-inline-error { color: var(--red); }
.subject-inline-note { color: var(--text-muted); }
.subject-information-grid {
  display: grid; align-items: start; grid-template-columns: minmax(0, 2fr) minmax(220px, 1fr);
  gap: 14px; margin: 16px 0;
}
.subject-story,.subject-facts,.subject-characters,.subject-extra {
  min-width: 0; padding: 16px; border: 1px solid var(--border); border-radius: 12px; background: var(--surface); color: var(--text);
}
.subject-story header,.subject-characters header { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 8px; margin-bottom: 8px; }
.subject-story h2,.subject-facts h2,.subject-characters h2 { margin: 0; color: var(--text-strong); font-size: 18px; font-weight: 700; }
.subject-characters header > span,.subject-date { color: var(--text-muted); font-size: 12px; }
.subject-date { margin: 3px 0 8px; }
.subject-summary { margin: 0; line-height: 1.8; white-space: pre-wrap; overflow-wrap: anywhere; font-size: 14px; }
.subject-topic-tags { display: flex; flex-wrap: wrap; gap: 5px; margin-top: 12px; }
.subject-topic-tags span { padding: 4px 7px; border: 1px solid var(--border); border-radius: 6px; background: var(--surface-raised); color: var(--accent-deep); font-size: 12px; }
.subject-facts dl { display: grid; grid-template-columns: max-content minmax(0,1fr); gap: 9px 11px; margin: 12px 0 0; font-size: 13px; }
.subject-facts dt { font-weight: 650; }
.subject-facts dd { margin: 0; line-height: 1.5; overflow-wrap: anywhere; }
.subject-characters,.subject-extra { margin-top: 14px; }
.subject-characters > div { display: grid; grid-template-columns: repeat(auto-fit,minmax(min(145px,100%),1fr)); gap: 8px; }
.subject-characters article { padding: 9px; border: 1px solid var(--border); border-radius: 8px; background: var(--surface-2); overflow-wrap: anywhere; font-size: 13px; }
.subject-characters article small { display: block; margin-top: 3px; color: var(--text-muted); }
.subject-characters article p { margin: 6px 0 0; }
.subject-extra > summary,.subject-raw-info summary { cursor: pointer; color: var(--accent-deep); }
.subject-staff { display: grid; grid-template-columns: repeat(auto-fit,minmax(min(190px,100%),1fr)); gap: 8px; margin: 12px 0; }
.subject-staff article,.subject-raw-info p { display: flex; flex-wrap: wrap; gap: 7px; margin: 6px 0; }
.subject-staff,.subject-raw-info { font-size: 13px; overflow-wrap: anywhere; }
.subject-loading-shell { display: grid; grid-template-columns: 125px minmax(0,1fr); gap: 15px; padding: 20px; border-radius: 14px; background: var(--surface-2); }
.subject-loading-shell > div { aspect-ratio: 2 / 2.92; border-radius: 9px; background: var(--surface-raised); }
.subject-loading-shell section { display: grid; align-content: center; gap: 7px; color: var(--text-muted); }
.subject-loading-shell i { height: 12px; width: 70%; border-radius: 5px; background: var(--surface-raised); }
.subject-loading-shell i:first-child { height: 24px; width: 85%; }
.subject-load-failed { padding: 30px 15px; color: var(--text-muted); text-align: center; }
.subject-load-failed h1,.subject-load-failed a { color: var(--accent-deep); }
.subject-load-failed > div { display: flex; justify-content: center; align-items: center; flex-wrap: wrap; gap: 10px; }
.subject-load-failed button { padding: 7px 11px; min-height: 38px; border: 0; border-radius: 8px; background: var(--accent-strong); color: var(--accent-contrast); }
.subject-watch-link {
  display: inline-flex; align-items: center; justify-content: center; gap: 7px; min-height: 44px;
  padding: 7px 20px; border-radius: 9px; background: var(--work-accent); color: var(--accent-contrast);
  font-size: 15px; font-weight: 700; text-decoration: none; border: none;
}
.subject-watch-link svg { flex: none; }
.anime-detail-page .subject-watch-link svg { fill: currentColor; }
.subject-watch-link:hover, .subject-load-failed button:hover { background: var(--accent-hover); }
.book-start { display: flex; align-items: center; justify-content: space-between; gap: 14px; flex-wrap: wrap; margin: 18px 0; }
.book-start h2 { font-size: 20px; color: var(--text-strong); }
.book-start p { margin-top: 6px; font-size: 13px; line-height: 1.65; color: var(--text-muted); }
.book-start form { display: flex; gap: 8px; align-items: center; min-width: 0; max-width: 100%; }
.book-start select { flex: 1; min-width: 0; font-size: 14px; max-width: 275px; }
.book-start .ghost-button { flex: none; }
.book-start + #subject-editions { margin-top: 0; }
#subject-editions { margin-top: 15px; }
@media (max-width: 700px) {
  .book-start form { width: 100%; }
  .book-start h2 { font-size: 18px; }
  .book-start select { min-height: 44px; padding-inline: 8px; }
}
.subject-detail-page :is(button, a, [tabindex='-1']):focus-visible { outline: 2px solid var(--accent-deep); outline-offset: 2px; }
@media (max-width: 750px) {
  .subject-information-grid { grid-template-columns: minmax(0,1fr); }
}
@media (max-width: 700px), (max-width:1000px) and (max-height:500px) {
  :global(body:has(.subject-detail-page)) { min-width: 0; }
  .subject-return-top, .subject-offline-link { min-height: 44px; }
  .subject-watch-link { padding: 6px 8px; gap: 4px; font-size: 13px; flex: 1.7 0 auto; }
  .subject-title-button, .subject-updates-link, .subject-sections button { font-size: 12px; min-height: 40px; }
  .subject-extra-actions, .subject-sections { gap: 0 10px; }
  .subject-loading-shell { grid-template-columns: minmax(60px,85px) minmax(0,1fr); padding: 13px; }
}
@media (max-width: 365px) {
  .subject-watch-link { padding-inline: 5px; font-size: 12px; gap: 2px; }
  .subject-watch-link svg { width: 14px; }
}
</style>
