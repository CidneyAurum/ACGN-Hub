<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from "vue";
import { RouterLink, useRoute, useRouter } from "vue-router";
import AnimeStreamPlayer from "@/components/AnimeStreamPlayer.vue";
import AppIcon from "@/components/AppIcon.vue";
import AnimeWatchMore from "@/components/AnimeWatchMore.vue";
import { animeSubjectId, type AnimeEpisode } from "@/domain/anime-episodes";
import { unassignedAnimeEpisode, type AnimeOnlineCatalogueLine, type AnimeOnlineSource, type AnimeOnlineSourceInput } from "@/domain/anime-online";
import { reachesAnimeWatchThreshold } from "@/domain/anime-playback";
import type { Media } from "@/domain/media";
import { loadAnimeEpisodes } from "@/infrastructure/metadata/anime-episode-catalogue";
import { BangumiProvider } from "@/infrastructure/metadata/bangumi-provider";
import { automaticAnimeProviderIds, lookupAutomaticAnimeLines, type AutomaticAnimeLine, type AutomaticAnimeProviderId,
  type AutomaticAnimeVideoLine, type AutomaticAnimeWebLine } from "@/infrastructure/video/automatic-anime-lines";
import { useAnimeOnlineStore } from "@/stores/anime-online";
import { useMediaLibraryStore } from "@/stores/media-library";
import { useMediaTitlesStore } from "@/stores/media-titles";
import { useSearchSessionStore } from "@/stores/search-session";
import { isEpisodeWatched, useTrackingStore } from "@/stores/tracking";

const route = useRoute();
const router = useRouter();
const library = useMediaLibraryStore();
const titles = useMediaTitlesStore();
const searchSession = useSearchSessionStore();
const trackingStore = useTrackingStore();
const online = useAnimeOnlineStore();
const catalogue = new BangumiProvider();

const work = shallowRef<Media>();
const episodes = shallowRef<AnimeEpisode[]>([]);
const episodeKey = ref(unassignedAnimeEpisode);
const loading = ref(true);
const loadError = ref("");
const catalogueError = ref("");
let workRequest = 0;
const lineButton = ref<HTMLButtonElement>();
const lineMenu = ref<HTMLElement>();
const moreOptions = ref<InstanceType<typeof AnimeWatchMore>>();
const lineOpen = ref(false);
const actionError = ref("");
const sourceBusy = ref(false);
const rate = ref(1);
const automaticLines = shallowRef<AutomaticAnimeLine[]>([]);
const lookupPending = ref(0);
let sourceMutation = 0;

interface SourceScope { mediaId: string; episodeId: string }
interface LineSearch {
  scope: SourceScope;
  controller: AbortController;
}
interface LineChoice { label: string; saved?: AnimeOnlineSource; automatic?: AutomaticAnimeVideoLine }
let lineSearch: LineSearch | undefined;
let carryPosition: (SourceScope & { seconds: number }) | undefined;

const pageSize = 24;
const episodePage = ref(0);
const episodeQuery = ref("");
const currentEpisode = computed(() => episodes.value.find((entry) => entry.id === episodeKey.value));
const currentIndex = computed(() => episodes.value.findIndex((entry) => entry.id === episodeKey.value));
const displayTitle = computed(() => work.value ? titles.displayTitle(work.value) : "在线观看");
const detailLocation = computed(() => work.value
  ? { path: "/media/" + encodeURIComponent(work.value.id), hash: animeSubjectId(work.value) ? "#subject-episodes" : "" }
  : { path: "/" });
const currentSources = computed(() => work.value ? online.sourcesFor(work.value.id, episodeKey.value) : []);
const selectedSource = computed(() => work.value ? online.selectedFor(work.value.id, episodeKey.value) : undefined);
const hasPreview = computed(() => !!work.value && online.sourcesFor(work.value.id, unassignedAnimeEpisode).length > 0);
const currentTracking = computed(() => work.value ? trackingStore.get(work.value) : undefined);
const currentTitle = computed(() => currentEpisode.value ? episodeLabel(currentEpisode.value) : "播放预览");
const alreadyWatched = computed(() => currentEpisode.value ? watched(currentEpisode.value) : false);
const lineChoices = computed<LineChoice[]>(() => {
  const choices: LineChoice[] = currentSources.value.map((source) => ({ label: shortLineLabel(source.label), saved: source }));
  for (const line of automaticLines.value) {
    if (line.kind === "page") continue;
    const saved = choices.find((option) => option.saved?.url === line.url || sameLine(option.saved?.catalogueLine, line));
    if (saved && !saved.automatic) { saved.automatic = line; saved.label = automaticLineLabel(line); }
    else if (!saved && !choices.some((option) => option.automatic?.url === line.url)) choices.push({ label: automaticLineLabel(line), automatic: line });
  }
  return choices;
});
const websiteLines = computed(() => {
  const playablePages = new Set(automaticLines.value.flatMap((line) => line.kind !== "page" && line.pageUrl ? [line.pageUrl] : []));
  const pages = new Map<string, AutomaticAnimeWebLine>();
  for (const line of automaticLines.value) {
    if (line.kind !== "page" || playablePages.has(line.url)) continue;
    const key = line.providerId === "7sefun" ? line.url : line.providerId;
    if (!pages.has(key)) pages.set(key, line);
  }
  return [...pages.values()];
});
const matchedProviderCount = computed(() => {
  const providers = new Set<AutomaticAnimeProviderId>(websiteLines.value.map((line) => line.providerId));
  for (const { automatic, saved } of lineChoices.value) {
    const provider = automatic?.providerId ?? saved?.catalogueLine?.providerId;
    if (provider) providers.add(provider);
  }
  return providers.size;
});
const activeLineLabel = computed(() => lineChoices.value.find(isActiveLine)?.label
  ?? (lookupPending.value ? "正在找线路…" : "选择线路"));
const filteredEpisodes = computed(() => {
  const query = episodeQuery.value.trim();
  return query ? episodes.value.filter((entry) => String(entry.number).includes(query) || entry.title.includes(query)) : episodes.value;
});
const episodePageCount = computed(() => Math.max(1, Math.ceil(filteredEpisodes.value.length / pageSize)));
const visibleEpisodes = computed(() => filteredEpisodes.value.slice(episodePage.value * pageSize, (episodePage.value + 1) * pageSize));

function watched(episode: AnimeEpisode): boolean {
  return !!currentTracking.value && isEpisodeWatched(currentTracking.value, episode);
}

function episodeLabel(episode: AnimeEpisode): string {
  return "第 " + episode.number + " 集" + (episode.title ? " · " + episode.title : "");
}

function episodeFromRoute(): AnimeEpisode | undefined {
  const id = route.query.episode;
  return typeof id === "string" ? episodes.value.find((episode) => episode.id === id) : undefined;
}

function setEpisode(episode?: AnimeEpisode): void {
  episodeKey.value = episode?.id ?? unassignedAnimeEpisode;
  episodeQuery.value = "";
  episodePage.value = episode ? Math.floor(episodes.value.indexOf(episode) / pageSize) : 0;
}

function isScheduled(episode: AnimeEpisode): boolean {
  const date = new Date();
  const today = [date.getFullYear(), String(date.getMonth() + 1).padStart(2, "0"), String(date.getDate()).padStart(2, "0")].join("-");
  return !!episode.airDate && episode.airDate > today;
}

function restoreEpisode(): void {
  if (route.query.episode === unassignedAnimeEpisode) {
    setEpisode();
    return;
  }
  const explicit = episodeFromRoute();
  const previous = episodes.value.find((entry) => entry.id === episodeKey.value);
  if (explicit || previous) {
    setEpisode(explicit ?? previous);
    return;
  }
  const remembered = work.value && lastPlayedEpisode(work.value.id);
  const resumeEpisode = episodes.value.find((entry) => entry.id === remembered);
  if (resumeEpisode || remembered === unassignedAnimeEpisode) {
    setEpisode(resumeEpisode);
    return;
  }
  const aired = episodes.value.filter((entry) => !isScheduled(entry));
  setEpisode(aired.find((entry) => !watched(entry)) ?? aired[0]);
}

async function loadWork(): Promise<void> {
  const request = ++workRequest;
  const id = typeof route.params.id === "string" ? route.params.id : "";
  work.value = undefined;
  episodes.value = [];
  setEpisode();
  loadError.value = "";
  catalogueError.value = "";
  loading.value = true;
  try {
    await library.initialize();
    if (request !== workRequest) return;
    let media = library.items.find((item) => item.id === id) ?? searchSession.find(id)?.media;
    if (!media && /^bangumi:[1-9]\d{0,15}$/.test(id)) media = await catalogue.getById(id);
    if (request !== workRequest) return;
    if (!media || media.id !== id || media.type !== "anime") {
      loadError.value = "未找到可以打开的动画条目。";
      return;
    }
    work.value = media;
    await readCatalogue(request, media);
  } catch {
    if (request === workRequest) loadError.value = "暂时无法打开这部动画。";
  } finally {
    if (request === workRequest) loading.value = false;
  }
}

async function readCatalogue(request: number, media: Media): Promise<void> {
  catalogueError.value = "";
  try {
    const entries = await loadAnimeEpisodes(media);
    if (request !== workRequest) return;
    episodes.value = entries;
    restoreEpisode();
  } catch {
    if (request === workRequest) catalogueError.value = "剧集目录暂时无法加载。";
  }
}

async function retryCatalogue(): Promise<void> {
  const media = work.value;
  if (!media || loading.value) return;
  const request = workRequest;
  loading.value = true;
  try { await readCatalogue(request, media); }
  finally { if (request === workRequest) loading.value = false; }
}

function chooseEpisode(episode?: AnimeEpisode): void {
  const id = episode?.id ?? unassignedAnimeEpisode;
  episodeKey.value = id;
  if (route.query.episode !== id) {
    void router.replace({ query: { ...route.query, episode: id } });
  }
}

function chooseNeighbour(delta: number): void {
  const episode = episodes.value[currentIndex.value + delta];
  if (!episode || currentIndex.value < 0) return;
  setEpisode(episode);
  chooseEpisode(episode);
}

watch(episodeQuery, () => { episodePage.value = 0; }, { flush: "sync" });
watch(episodePageCount, (count) => { episodePage.value = Math.min(episodePage.value, count - 1); });
watch(() => route.query.episode, () => {
  const selected = episodeFromRoute();
  if (selected && selected.id !== episodeKey.value) setEpisode(selected);
  else if (route.query.episode === unassignedAnimeEpisode && episodeKey.value !== unassignedAnimeEpisode) setEpisode();
});

function scope(): SourceScope | undefined {
  return work.value ? { mediaId: work.value.id, episodeId: episodeKey.value } : undefined;
}

function isCurrent(target: SourceScope): boolean {
  return work.value?.id === target.mediaId && episodeKey.value === target.episodeId;
}

function shortLineLabel(label: string): string {
  const legacy = /^girigiri 愛動漫 · (chs|cht)(?: · .+)?$/i.exec(label);
  if (legacy) return `girigiri · ${legacy[1].toLowerCase() === "chs" ? "简中" : "繁中"}`;
  return label.replace(/^七色动漫 · (?:七色)?(.+?) · 第?\s*\d+\s*集?$/, "七色 · $1");
}

const sourceNames: Record<AutomaticAnimeProviderId, string> = {
  girigiri: "girigiri",
  "7sefun": "七色",
  age: "AGE 动漫",
  xfdmnext: "稀饭动漫",
};

function automaticLineLabel(line: AutomaticAnimeLine): string {
  const provider = sourceNames[line.providerId];
  const name = line.providerId === "7sefun"
    ? line.label.replace(/^七色(?:[动動]漫)?\s*/u, "").replace(/^([a-z])\s*[线線]$/iu, (_, letter: string) => letter.toUpperCase() + "线")
    : line.label;
  return name ? `${provider} · ${name}` : provider;
}

function sameLine(saved: AnimeOnlineCatalogueLine | undefined, line: AutomaticAnimeVideoLine): boolean {
  return saved?.providerId === line.providerId && saved.lineKey === line.lineKey;
}

function lineInput(line: AutomaticAnimeVideoLine): AnimeOnlineSourceInput {
  return { url: line.url, label: automaticLineLabel(line), kind: line.kind, catalogueLine: { providerId: line.providerId, lineKey: line.lineKey } };
}

function cancelLookup(): void {
  lineSearch?.controller.abort();
  lineSearch = undefined;
  lookupPending.value = 0;
}

function currentLookup(search: LineSearch): boolean {
  return lineSearch === search && !search.controller.signal.aborted && isCurrent(search.scope);
}

async function findLines(): Promise<void> {
  cancelLookup();
  actionError.value = "";
  automaticLines.value = [];
  const target = scope();
  const media = work.value;
  const episode = currentEpisode.value;
  if (!target || !media || !episode || isScheduled(episode)) return;
  const search: LineSearch = { scope: target, controller: new AbortController() };
  lineSearch = search;
  const preferred = online.preferredLineFor(media.id) ?? selectedSource.value?.catalogueLine;
  const providers = preferred
    ? [preferred.providerId, ...automaticAnimeProviderIds.filter((provider) => provider !== preferred.providerId)]
    : automaticAnimeProviderIds;
  lookupPending.value = providers.length;
  const requests = providers.map((provider) =>
    lookupAutomaticAnimeLines(provider, media, episode.number, search.controller.signal).then((lines) => {
      if (currentLookup(search)) automaticLines.value = [...automaticLines.value, ...lines];
      return lines;
    }).catch((): AutomaticAnimeLine[] => []).finally(() => {
      if (currentLookup(search)) lookupPending.value--;
    }));

  for (const request of requests) {
    const lines = await request;
    if (!currentLookup(search) || selectedSource.value || sourceBusy.value) return;
    const playable = lines.filter((line) => line.kind !== "page");
    const first = playable.find((line) => sameLine(preferred, line)) ?? playable[0];
    if (!first) continue;
    await changeSource((scope) => online.saveSource(scope.mediaId, scope.episodeId, lineInput(first), { ifEmpty: true }));
    return;
  }
}

function closeLines(restore = false): void {
  lineOpen.value = false;
  if (restore) lineButton.value?.focus();
}

function openLines(): void {
  lineOpen.value = true;
}

function toggleLines(): void {
  if (lineOpen.value) closeLines();
  else openLines();
}

function closeOnOutside(event: PointerEvent): void {
  if (lineOpen.value && event.target instanceof Node && !lineMenu.value?.contains(event.target)) closeLines();
}

function openMore(mode?: "address"): void {
  closeLines();
  actionError.value = "";
  moreOptions.value?.open(mode);
}

async function changeSource(change: (target: SourceScope) => Promise<unknown>, keepPosition = false): Promise<boolean> {
  const target = scope();
  if (!target || sourceBusy.value) return false;
  const request = ++sourceMutation;
  sourceBusy.value = true;
  actionError.value = "";
  const seconds = latestPosition?.source.id === selectedSource.value?.id ? latestPosition?.seconds : undefined;
  if (keepPosition && seconds && seconds > 1) carryPosition = { ...target, seconds };
  try {
    await change(target);
    return request === sourceMutation && isCurrent(target);
  } catch (cause) {
    if (request === sourceMutation && isCurrent(target)) {
      actionError.value = cause instanceof Error ? cause.message : "无法更新播放线路。";
    }
    return false;
  } finally {
    if (request === sourceMutation) {
      carryPosition = undefined;
      sourceBusy.value = false;
    }
  }
}

function isActiveLine(choice: LineChoice): boolean {
  return !!choice.saved && choice.saved.id === selectedSource.value?.id;
}

async function chooseLine(choice: LineChoice): Promise<void> {
  const line = choice.automatic;
  const saved = choice.saved;
  if (line) {
    if (await changeSource((target) => online.saveSource(target.mediaId, target.episodeId, lineInput(line), { rememberLine: true }), true)) closeLines(true);
  } else if (isActiveLine(choice)) closeLines(true);
  else if (saved) {
    if (await changeSource((target) => online.selectSource(target.mediaId, target.episodeId, saved.id), saved.kind !== "embed")) closeLines(true);
  }
}

async function saveFromMore(input: AnimeOnlineSourceInput): Promise<void> {
  const same = selectedSource.value?.url === input.url;
  if (await changeSource((target) => online.saveSource(target.mediaId, target.episodeId, input), same)) moreOptions.value?.close();
}

function removeSource(source: AnimeOnlineSource): void {
  void changeSource((target) => online.removeSource(target.mediaId, target.episodeId, source.id));
}

watch([() => work.value?.id, episodeKey], () => {
  sourceMutation++;
  sourceBusy.value = false;
  carryPosition = undefined;
  closeLines();
  moreOptions.value?.close();
  void findLines();
});

const positionPrefix = "acgn-hub.anime-online-position.v1:";
const lastEpisodePrefix = "acgn-hub.anime-online-last-episode.v1:";
let latestPosition: { source: AnimeOnlineSource; seconds: number; remember: boolean } | undefined;
let savedAt = 0;
const resume = ref(0);
const marking = ref(false);
const trackingError = ref("");
let trackingMutation = 0;
let autoAttempted = false;

function lastPlayedEpisode(mediaId: string): string | undefined {
  try {
    const episodeId = window.localStorage.getItem(lastEpisodePrefix + mediaId);
    const selected = episodeId && online.selectedFor(mediaId, episodeId);
    if (selected && Number(window.localStorage.getItem(positionPrefix + selected.id)) > 1) return selected.episodeId;
  } catch { /* Start from the tracking list when storage is unavailable. */ }
}

function flushPosition(): void {
  if (!latestPosition) return;
  const { source, seconds, remember } = latestPosition;
  try {
    window.localStorage.setItem(positionPrefix + source.id, String(seconds));
    if (remember) window.localStorage.setItem(lastEpisodePrefix + source.mediaId, source.episodeId);
  } catch { /* Playback is still available. */ }
}

watch([() => selectedSource.value?.id, () => selectedSource.value?.playbackUrl], ([id]) => {
  flushPosition();
  latestPosition = undefined;
  savedAt = 0;
  autoAttempted = false;
  let seconds = 0;
  if (id) {
    try { seconds = Number(window.localStorage.getItem(positionPrefix + id)); } catch { /* Reading the position is optional. */ }
  }
  resume.value = carryPosition && isCurrent(carryPosition) ? carryPosition.seconds : Number.isFinite(seconds) && seconds > 0 ? seconds : 0;
}, { immediate: true, flush: "sync" });

watch([() => work.value?.id, episodeKey], () => {
  trackingMutation++;
  marking.value = false;
  trackingError.value = "";
}, { flush: "sync" });

async function writeWatched(value: boolean): Promise<void> {
  const media = work.value;
  const episode = currentEpisode.value;
  if (!media || !episode || marking.value) return;
  const request = ++trackingMutation;
  marking.value = true;
  trackingError.value = "";
  try { await trackingStore.setEpisodeWatched(media, episode, value); }
  catch { if (request === trackingMutation) trackingError.value = "剧集进度暂时无法保存。"; }
  finally { if (request === trackingMutation) marking.value = false; }
}

function onProgress(sourceId: string, seconds: number, duration: number, playing: boolean): void {
  const source = selectedSource.value;
  if (!source || source.id !== sourceId) return;
  if (Number.isFinite(duration) && duration > 0) {
    const position = duration - seconds < 2 ? 0 : Math.max(0, Math.min(seconds, duration));
    latestPosition = { source, seconds: position, remember: position > 1 && (playing || !!latestPosition?.remember) };
    if (!playing || Date.now() - savedAt >= 3000) {
      flushPosition();
      savedAt = Date.now();
    }
  }
  if (playing && source.verifiedEpisode && currentEpisode.value && !alreadyWatched.value && !marking.value &&
    !autoAttempted && reachesAnimeWatchThreshold(seconds, duration)) {
    autoAttempted = true;
    void writeWatched(true);
  }
}

watch(() => route.params.id, () => void loadWork(), { immediate: true });
onMounted(() => {
  window.addEventListener("pagehide", flushPosition);
  document.addEventListener("pointerdown", closeOnOutside);
});
onBeforeUnmount(() => {
  workRequest++;
  cancelLookup();
  flushPosition();
  document.removeEventListener("pointerdown", closeOnOutside);
  window.removeEventListener("pagehide", flushPosition);
});
</script>

<template>
  <section class="anime-watch">
    <header class="watch-header">
      <RouterLink class="watch-back" :to="detailLocation" :aria-label="work ? '作品详情' : '返回发现'" :title="work ? '作品详情' : '返回发现'">
        <AppIcon name="arrow" :size="19" />
      </RouterLink>
      <div class="watch-heading">
        <h1>{{ displayTitle }}</h1>
        <p v-if="work">{{ currentTitle }}</p>
      </div>
      <button v-if="currentEpisode" class="watch-button watch-status" type="button" :disabled="marking"
        :aria-pressed="alreadyWatched" :aria-label="alreadyWatched ? '已看' : '标为已看'" @click="writeWatched(!alreadyWatched)">
        <AppIcon name="check" :size="16" /> <span>{{ alreadyWatched ? '已看' : '标为已看' }}</span>
      </button>
    </header>
    <p v-if="trackingError" class="watch-error" role="alert">{{ trackingError }}</p>
    <div v-if="loadError" class="watch-empty" role="alert">{{ loadError }} <button class="watch-button" type="button" @click="loadWork">重新加载</button></div>
    <div v-else-if="!work" class="watch-empty" role="status">正在打开动画…</div>
    <div v-else class="watch-layout">
      <div class="watch-main">
        <AnimeStreamPlayer :source="selectedSource" :cover="work.coverUrl" :title="currentTitle" :resume="resume" :rate="rate" autoplay @progress="onProgress">
          <template #failure-actions>
            <button type="button" @click="openLines(); lineButton?.focus()">更换线路</button>
          </template>
          <div v-if="lookupPending || (loading && !currentEpisode)" class="watch-stage-message" role="status">
            <span class="watch-spinner" aria-hidden="true"></span>
            <strong>{{ currentEpisode ? '正在找线路…' : '正在读取剧集…' }}</strong>
          </div>
          <div v-else class="watch-stage-message">
            <AppIcon name="film" :size="25" />
            <strong v-if="websiteLines.length">本集可在原站播放</strong>
            <strong v-else>{{ currentEpisode && isScheduled(currentEpisode) ? '该集尚未放送' : currentEpisode ? '没有找到可播放线路' : '选择剧集即可播放' }}</strong>
            <div class="watch-actions">
              <button v-if="websiteLines.length" class="watch-button" type="button" @click="openLines(); lineButton?.focus()">查看片源</button>
              <button v-else-if="currentEpisode && !isScheduled(currentEpisode)" class="watch-button" type="button" @click="findLines">重新查找</button>
              <button class="watch-button" type="button" @click="openMore('address')">添加地址</button>
            </div>
          </div>
        </AnimeStreamPlayer>
        <div class="watch-player-tools">
          <div class="watch-actions" aria-label="切换剧集">
            <button class="watch-button" type="button" :disabled="currentIndex <= 0" @click="chooseNeighbour(-1)">上一集</button>
            <button class="watch-button" type="button" :disabled="currentIndex < 0 || currentIndex >= episodes.length - 1" @click="chooseNeighbour(1)">下一集</button>
          </div>
          <div v-if="selectedSource" class="watch-playback-action">
            <a v-if="selectedSource.kind === 'embed'" :href="selectedSource.url" target="_blank" rel="noopener noreferrer">在 B 站打开 ↗</a>
            <select v-else v-model.number="rate" aria-label="播放速度" title="播放速度">
              <option :value="0.75">0.75×</option><option :value="1">1×</option><option :value="1.25">1.25×</option>
              <option :value="1.5">1.5×</option><option :value="2">2×</option>
            </select>
          </div>
        </div>
      </div>

      <aside class="watch-sidebar" aria-labelledby="watch-episode-heading">
        <header class="watch-sidebar-head">
          <h2 id="watch-episode-heading">选集 <span v-if="episodes.length">{{ episodes.length }} 集</span></h2>
          <button class="watch-more-button" type="button" aria-label="更多播放选项" title="更多播放选项" @click="openMore()">⋯</button>
        </header>
        <div ref="lineMenu" class="watch-line-menu" @keydown.esc.stop="closeLines(true)">
          <button ref="lineButton" class="watch-line-trigger" type="button" aria-label="切换线路" aria-controls="watch-lines"
            :aria-expanded="lineOpen" :aria-describedby="matchedProviderCount > 1 ? 'watch-source-count' : undefined" @click="toggleLines">
            <span class="watch-line-caption">线路</span>
            <strong>{{ activeLineLabel }}</strong>
            <span class="watch-line-meta">
              <span v-if="matchedProviderCount > 1" id="watch-source-count">{{ matchedProviderCount }} 个源</span>
              <span class="watch-chevron" aria-hidden="true"></span>
            </span>
          </button>
          <div v-if="lineOpen" id="watch-lines" class="watch-lines" aria-label="本集播放线路">
            <ul v-if="lineChoices.length" class="watch-lines-list" aria-label="可用线路">
              <li v-for="choice in lineChoices" :key="choice.saved?.id ?? choice.automatic?.url">
                <button type="button" :aria-pressed="isActiveLine(choice)" :disabled="sourceBusy" @click="chooseLine(choice)">
                  <span>{{ choice.label }}</span>
                  <AppIcon v-if="isActiveLine(choice)" name="check" :size="16" />
                </button>
              </li>
            </ul>
            <ul v-if="websiteLines.length" class="watch-lines-list watch-website-lines" aria-label="网页播放">
              <li v-for="line in websiteLines" :key="line.url">
                <a :href="line.url" target="_blank" rel="noopener noreferrer">
                  <span>{{ line.providerId === '7sefun' ? automaticLineLabel(line) : sourceNames[line.providerId] }} · 网页播放</span><span aria-hidden="true">↗</span>
                </a>
              </li>
            </ul>
            <p v-if="lookupPending" role="status">正在查找其他片源…</p>
            <p v-else-if="!lineChoices.length && !websiteLines.length">当前没有可用线路。</p>
            <div class="watch-line-actions">
              <button v-if="currentEpisode && !isScheduled(currentEpisode)" type="button" :disabled="!!lookupPending" @click="findLines">重新查找</button>
              <button type="button" @click="openMore()">更多线路选项</button>
            </div>
          </div>
        </div>
        <p v-if="actionError || online.error" class="watch-error watch-source-error" role="alert">{{ actionError || online.error }}</p>
        <div class="watch-episode-pane">
          <p v-if="loading" class="watch-note" role="status">正在读取剧集…</p>
          <p v-else-if="catalogueError" class="watch-error" role="status">{{ catalogueError }}
            <button class="watch-button" type="button" @click="retryCatalogue">重试</button>
          </p>
          <p v-else-if="!episodes.length" class="watch-note">暂无正片目录。</p>
          <button v-if="hasPreview && episodes.length" class="watch-preview" type="button" :aria-pressed="episodeKey === unassignedAnimeEpisode" @click="chooseEpisode()">作品预览</button>
          <input v-if="episodes.length > pageSize" v-model="episodeQuery" class="watch-filter" type="search" aria-label="筛选剧集" placeholder="筛选剧集" />
          <ul v-if="visibleEpisodes.length" class="watch-episode-list" aria-label="正片剧集">
            <li v-for="episode in visibleEpisodes" :key="episode.id">
              <button class="watch-episode" type="button" :aria-label="episodeLabel(episode)" :aria-current="episode.id === episodeKey ? 'true' : undefined" @click="chooseEpisode(episode)">
                <span class="watch-episode-number">{{ episode.number }}</span>
                <span class="watch-episode-title">{{ episode.title || '第 ' + episode.number + ' 集' }}</span>
                <AppIcon v-if="episode.id === episodeKey" name="play" :size="15" />
                <AppIcon v-else-if="watched(episode)" name="check" :size="15" />
                <small v-else-if="isScheduled(episode)">待放送</small>
              </button>
            </li>
          </ul>
          <div v-if="episodePageCount > 1" class="watch-pages" aria-label="剧集分页">
            <button class="watch-button" type="button" :disabled="episodePage === 0" @click="episodePage--">上一页</button>
            <span>{{ episodePage + 1 }} / {{ episodePageCount }}</span>
            <button class="watch-button" type="button" :disabled="episodePage >= episodePageCount - 1" @click="episodePage++">下一页</button>
          </div>
        </div>
      </aside>
    </div>
    <AnimeWatchMore v-if="work" ref="moreOptions" :media-id="work.id" :title="displayTitle" :episode="currentEpisode?.number"
      :sources="currentSources" :selected="selectedSource" :busy="sourceBusy" :readable="online.readable" :error="actionError || online.error"
      @save="saveFromMore" @remove="removeSource" />
  </section>
</template>

<style scoped>
.anime-watch { max-width: 1630px; min-width: 0; margin-inline: auto; color: var(--text); }
.watch-header { display: flex; align-items: center; gap: 11px; margin: 0 0 13px; }
.watch-back, .watch-more-button { display: grid; flex: none; place-items: center; width: 38px; height: 38px; border: 0; border-radius: 8px; background: transparent; color: var(--text-muted); }
.watch-back svg { transform: rotate(180deg); }
.watch-heading { min-width: 0; flex: 1; }
.watch-heading h1 { margin: 0; color: var(--text-strong); font-size: clamp(20px, 2vw, 29px); line-height: 1.16; overflow-wrap: anywhere; }
.watch-heading p { margin: 4px 0 0; color: var(--text-muted); font-size: 13px; line-height: 1.4; overflow-wrap: anywhere; }
.watch-layout { display: grid; grid-template-columns: minmax(0, 1fr) clamp(235px, 24%, 340px); gap: 13px; align-items: start; }
.watch-main, .watch-sidebar { min-width: 0; }
.watch-player-tools, .watch-actions, .watch-sidebar-head, .watch-pages { display: flex; align-items: center; gap: 7px; }
.watch-actions { flex-wrap: wrap; }
.watch-player-tools { justify-content: space-between; padding: 8px 0 0; }
.watch-playback-action a { color: var(--accent-deep); font-size: 13px; }
.watch-playback-action select { min-width: 70px; min-height: 36px; padding: 4px 6px; border: 1px solid var(--border); border-radius: 7px; background: var(--surface); color: var(--text-strong); font-size: 13px; }
.watch-button { display: inline-flex; flex: none; align-items: center; justify-content: center; gap: 5px; min-height: 36px; padding: 4px 9px; border: 1px solid var(--border); border-radius: 8px; background: var(--surface); color: var(--text-strong); font: inherit; font-size: 13px; white-space: nowrap; }
.watch-button:disabled { opacity: .48; cursor: default; }
.watch-status[aria-pressed="true"] { color: var(--accent-deep); border-color: var(--border-strong); background: var(--accent-soft); }
.watch-button:hover:not(:disabled), .watch-back:hover, .watch-more-button:hover { background: var(--surface-hover); color: var(--text-strong); }
.watch-sidebar { padding: 8px; border: 1px solid var(--border); border-radius: 12px; background: var(--surface); }
.watch-sidebar-head { justify-content: space-between; padding-inline: 5px 1px; }
.watch-sidebar-head h2 { display: flex; align-items: baseline; gap: 7px; margin: 0; color: var(--text-strong); font-size: 16px; }
.watch-sidebar-head h2 span { color: var(--text-muted); font-size: 12px; font-weight: 400; }
.watch-more-button { font-size: 22px; line-height: 1; }
.watch-line-menu { position: relative; margin-bottom: 6px; }
.watch-line-trigger { display: grid; width: 100%; min-height: 42px; grid-template-columns: auto minmax(0, 1fr) auto; align-items: center; gap: 9px; padding: 5px 9px; border: 1px solid var(--border); border-radius: 7px; background: var(--surface-raised); color: var(--text-strong); text-align: start; }
.watch-line-trigger strong { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 13px; }
.watch-line-caption { color: var(--text-muted); font-size: 12px; }
.watch-line-meta { display: flex; align-items: center; gap: 7px; color: var(--text-muted); font-size: 11px; white-space: nowrap; }
.watch-chevron { width: 6px; height: 6px; border-right: 1.5px solid var(--text-muted); border-bottom: 1.5px solid var(--text-muted); transform: translateY(-2px) rotate(45deg); }
.watch-line-trigger[aria-expanded='true'] .watch-chevron { transform: translateY(2px) rotate(225deg); }
.watch-lines { position: absolute; z-index: 2; top: calc(100% + 5px); inset-inline: 0; display: grid; gap: 5px; padding: 5px; max-height: min(56vh, 340px); overflow-y: auto; border: 1px solid var(--border-strong); border-radius: 9px; background: var(--surface); box-shadow: var(--shadow-lift); }
.watch-lines-list, .watch-episode-list { display: grid; gap: 3px; margin: 0; padding: 0; list-style: none; }
.watch-lines-list :is(button, a), .watch-episode, .watch-preview { display: grid; width: 100%; align-items: center; border: 1px solid transparent; border-radius: 7px; background: transparent; color: var(--text); text-align: start; }
.watch-lines-list :is(button, a) { min-height: 39px; grid-template-columns: minmax(0, 1fr) 17px; gap: 6px; padding: 5px 7px; font-size: 13px; }
.watch-lines-list :is(button, a) span { overflow-wrap: anywhere; }
.watch-website-lines a { color: var(--accent-deep); text-decoration: none; }
.watch-lines-list + .watch-website-lines { border-top: 1px solid var(--border); padding-top: 4px; }
.watch-lines-list button[aria-pressed='true'], .watch-episode[aria-current='true'], .watch-preview[aria-pressed='true'] { border-color: var(--border-strong); background: var(--accent-soft); color: var(--accent-deep); font-weight: 650; }
.watch-lines-list :is(button, a):hover, .watch-episode:hover, .watch-preview:hover { background: var(--surface-hover); }
.watch-lines p, .watch-note { margin: 4px 6px; color: var(--text-muted); font-size: 13px; line-height: 1.5; }
.watch-line-actions { display: flex; flex-wrap: wrap; justify-content: space-between; gap: 3px; border-top: 1px solid var(--border); }
.watch-line-actions button { min-height: 35px; padding: 4px 6px; border: 0; background: transparent; color: var(--accent-deep); font-size: 12px; }
.watch-line-actions button:disabled { opacity: .5; cursor: default; }
.watch-episode-pane { max-height: min(72vh, 620px); overflow: auto; scrollbar-width: thin; overscroll-behavior: contain; }
.watch-episode { min-height: 41px; grid-template-columns: 30px minmax(0, 1fr) auto; gap: 6px; padding: 5px 6px; }
.watch-episode-number { color: var(--text-muted); font-size: 12px; font-variant-numeric: tabular-nums; text-align: center; }
.watch-episode-title { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 13px; line-height: 1.4; }
.watch-episode svg { color: var(--accent-deep); }
.watch-episode small { color: var(--text-muted); font-size: 11px; }
.watch-filter { width: 100%; min-height: 37px; padding: 4px 8px; margin-block: 4px; border: 1px solid var(--border); border-radius: 7px; background: var(--surface-2); color: var(--text-strong); font-size: 13px; }
.watch-preview { min-height: 39px; margin-bottom: 5px; padding: 5px 8px; font-size: 13px; }
.watch-pages { justify-content: center; margin-top: 4px; color: var(--text-muted); font-size: 12px; }
.watch-empty { display: flex; align-items: center; justify-content: center; gap: 9px; padding: 36px 8px; color: var(--text-muted); }
.watch-error { margin: 5px 0; color: var(--red); font-size: 13px; overflow-wrap: anywhere; }
.watch-source-error { padding-inline: 6px; }
.watch-stage-message { display: grid; justify-items: center; gap: 10px; }
.watch-spinner { width: 24px; height: 24px; border: 2px solid var(--border-strong); border-top-color: var(--accent-strong); border-radius: 50%; animation: watch-spin .8s linear infinite; }
@keyframes watch-spin { to { transform: rotate(360deg); } }
.anime-watch :is(button, a, select, input):focus-visible { outline: 2px solid var(--accent-deep); outline-offset: 1px; }
@media (max-width: 720px) {
  .watch-layout { grid-template-columns: minmax(0, 1fr); gap: 8px; }
  .watch-header { gap: 7px; margin-bottom: 9px; }
  .watch-back, .watch-more-button { width: 44px; height: 44px; }
  .watch-status { width: 44px; }
  .watch-status span { display: none; }
  .watch-heading p { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; overflow: hidden; }
  .watch-button, .watch-playback-action select, .watch-line-trigger, .watch-lines-list :is(button, a), .watch-episode, .watch-preview { min-height: 44px; }
  .watch-lines { position: relative; top: auto; margin-top: 5px; box-shadow: none; }
  .watch-episode-pane { max-height: none; overflow: visible; }
}
@media (min-width: 721px) and (max-height: 500px) {
  .watch-header { margin-bottom: 6px; }
  .watch-layout { gap: 8px; }
  .watch-main :deep(.stream-stage) { max-height: calc(100vh - 104px); max-height: calc(100dvh - 104px); }
  .watch-episode-pane { max-height: calc(100vh - 163px); max-height: calc(100dvh - 163px); }
}
@media (prefers-reduced-motion: reduce) { .watch-spinner { animation: none; } }
</style>
