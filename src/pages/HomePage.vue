<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from "vue";
import { RouterLink, useRoute, useRouter } from "vue-router";
import MediaCard from "@/components/MediaCard.vue";
import { useMediaTitlesStore } from "@/stores/media-titles";
import MediaPoster from "@/components/MediaPoster.vue";
import AppIcon from "@/components/AppIcon.vue";
import BookDiscovery from "@/components/BookDiscovery.vue";
import GalgameDiscovery from "@/components/GalgameDiscovery.vue";
import GalgameResourceGuide from "@/components/GalgameResourceGuide.vue";
import ContinueReading from "@/components/ContinueReading.vue";
import { getDiscoveryCalendar, type DiscoveryResult } from "@/infrastructure/metadata/discovery-provider";
import { useMediaLibraryStore } from "@/stores/media-library";
import { useSearchSessionStore } from "@/stores/search-session";
import { readTracking, useTrackingStore } from "@/stores/tracking";
import type { Media } from "@/domain/media";
import { getMediaRating } from "@/domain/media-rating";
import { animeSubjectId } from "@/domain/anime-episodes";
import { getCurrentAnimeSeason, getAnimeSeasonLabel, listAnimeSeasons, type AnimeSeason } from "@/domain/anime-season";
import { getSeasonDiscovery, type SeasonDiscoveryResult } from "@/infrastructure/metadata/season-discovery-provider";

const library = useMediaLibraryStore();
const route = useRoute();
const router = useRouter();
const session = useSearchSessionStore();
const tracking = useTrackingStore();
const calendar = ref<DiscoveryResult>();
const loading = ref(true);
const error = ref("");
const saveError = ref("");
const saving = reactive(new Set<string>());
const clock = ref(new Date());
const today = computed(() => clock.value.getDay() || 7);
const day = ref(today.value);
const currentSeason = computed(() => getCurrentAnimeSeason(clock.value));
function seasonFromQuery(value: unknown): AnimeSeason | undefined {
  const match = typeof value === "string" ? value.match(/^(\d{4})-Q([1-4])$/) : undefined;
  if (!match || Number(match[1]) < 1900 || Number(match[1]) > 9998) return;
  return { year: Number(match[1]), quarter: Number(match[2]) as AnimeSeason["quarter"] };
}
const requestedSeason = seasonFromQuery(route.query.season);
const selectedSeason = ref<AnimeSeason>(requestedSeason ?? getCurrentAnimeSeason());
const followCurrentSeason = ref(!requestedSeason);
const seasonResult = ref<SeasonDiscoveryResult>();
const seasonItems = ref<Media[]>([]);
const seasonLoading = ref(true);
const seasonError = ref("");
const seasonKey = (season: AnimeSeason) => `${season.year}-Q${season.quarter}`;
const seasonOptions = computed(() => {
  const options = listAnimeSeasons(clock.value, 12);
  return options.some((item) => seasonKey(item) === seasonKey(selectedSeason.value)) ? options : [...options, selectedSeason.value];
});
const seasonLabel = computed(() => getAnimeSeasonLabel(selectedSeason.value));
let seasonGeneration = 0;
let seasonController: AbortController | undefined;
let clockTimer: ReturnType<typeof setInterval> | undefined;
let lastSeasonRequestAt = 0;
let lastCalendarRequestAt = 0;
let disposed = false;
const picked = ref(0);
type DiscoveryMode = "anime" | "manga" | "novel" | "visual_novel";
const mode = computed<DiscoveryMode>(() => route.query.type === "manga" || route.query.type === "novel" || route.query.type === "visual_novel" ? route.query.type : "anime");
const bookSort = computed(() => route.query.bookSort === "score" || route.query.bookSort === "recent" ? route.query.bookSort : "heat");
const galSort = computed(() => route.query.galSort === "recent" ? "recent" : "rating");
const weekdays = ["一", "二", "三", "四", "五", "六", "日"];
const allMedia = computed(() => [...new Map([...(calendar.value?.days.flatMap((value) => value.items) ?? []), ...seasonItems.value].map((item) => [item.id, item])).values()]);
const spotlight = computed(() => seasonItems.value.slice(0, 5));
const mediaTitles = useMediaTitlesStore();
const featured = computed(() => spotlight.value[picked.value % Math.max(1, spotlight.value.length)]);
const dailyMedia = computed(() => calendar.value?.days.find((value) => value.id === day.value)?.items ?? []);
const animeContent = ref<HTMLElement>();
const following = computed(() => library.items.flatMap((media) => {
  if (media.type !== "anime") return [];
  const progress = readTracking(media);
  return progress.status === "watching" ? [{ media, progress, hasEpisodeDirectory: Boolean(animeSubjectId(media)) }] : [];
}).slice(0, 4));
const savedByType = computed(() => library.items.filter((item) => item.type === mode.value));
const typeNames = { anime: "动画", manga: "漫画", novel: "轻小说", visual_novel: "Galgame" };
onMounted(() => {
  void library.initialize().catch((cause: unknown) => { saveError.value = cause instanceof Error ? cause.message : "书架暂时未能加载，请稍后重试。"; });
  if (mode.value === "anime") { void load(); void loadSeason(); }
  clockTimer = setInterval(syncClock, 60_000);
  window.addEventListener("focus", syncClock);
  document.addEventListener("visibilitychange", onVisibilityChange);
});
watch(mode, (next) => {
  saveError.value = "";
  if (next === "anime") {
    if (!calendar.value) void load();
    if (!seasonResult.value || seasonKey(seasonResult.value.season) !== seasonKey(selectedSeason.value)) void loadSeason();
  } else {
    seasonGeneration++; seasonController?.abort(); seasonLoading.value = false;
  }
});
watch(() => route.query.season, (value) => {
  const requested = seasonFromQuery(value);
  const next = requested ?? currentSeason.value;
  const changed = seasonKey(next) !== seasonKey(selectedSeason.value);
  selectedSeason.value = next; followCurrentSeason.value = !requested;
  if (changed && mode.value === "anime") void loadSeason();
});
onBeforeUnmount(() => {
  disposed = true;
  if (clockTimer) clearInterval(clockTimer);
  seasonGeneration++; seasonController?.abort();
  window.removeEventListener("focus", syncClock);
  document.removeEventListener("visibilitychange", onVisibilityChange);
});

function onVisibilityChange(): void { if (!document.hidden) syncClock(); }
function syncClock(): void {
  const previousToday = today.value;
  clock.value = new Date();
  if (day.value === previousToday) day.value = today.value;
  const movedSeason = seasonKey(currentSeason.value) !== seasonKey(selectedSeason.value);
  if (followCurrentSeason.value && movedSeason) {
    selectedSeason.value = currentSeason.value;
    if (mode.value === "anime") void loadSeason(true);
  } else if (mode.value === "anime" && !seasonLoading.value && Date.now() - lastSeasonRequestAt >= 30 * 60_000) void loadSeason(true);
  if (mode.value === "anime" && !loading.value && Date.now() - lastCalendarRequestAt >= 30 * 60_000) void load(true);
}
function chooseMode(next: DiscoveryMode): void {
  if (next === mode.value) return;
  void router.push({ query: { ...route.query, type: next === "anime" ? undefined : next } }).catch(() => undefined);
}
function chooseBookSort(sort: "heat" | "score" | "recent"): void {
  void router.push({ query: { ...route.query, bookSort: sort === "heat" ? undefined : sort } }).catch(() => undefined);
}
function chooseGalSort(sort: "rating" | "recent"): void {
  void router.push({ query: { ...route.query, galSort: sort === "rating" ? undefined : sort } }).catch(() => undefined);
}
function chooseSeason(event: Event): void {
  const key = (event.target as HTMLSelectElement).value;
  const season = seasonOptions.value.find((item) => seasonKey(item) === key);
  if (!season) return;
  void router.push({ query: { ...route.query, season: key === seasonKey(currentSeason.value) ? undefined : key } }).catch(() => undefined);
}
function returnToCurrentSeason(): void {
  clock.value = new Date();
  if (route.query.season) void router.push({ query: { ...route.query, season: undefined } }).catch(() => undefined);
  else { selectedSeason.value = currentSeason.value; followCurrentSeason.value = true; void loadSeason(true); }
}
async function loadSeason(refresh = false, append = false): Promise<void> {
  if (append && (seasonLoading.value || !seasonResult.value?.hasMore)) return;
  const generation = ++seasonGeneration;
  seasonController?.abort(); seasonController = new AbortController();
  const season = { ...selectedSeason.value };
  const page = append ? (seasonResult.value?.page ?? 0) + 1 : 1;
  if (!append && (!seasonResult.value || seasonKey(seasonResult.value.season) !== seasonKey(season))) {
    seasonItems.value = []; seasonResult.value = undefined; picked.value = 0;
  }
  seasonLoading.value = true; seasonError.value = ""; lastSeasonRequestAt = Date.now();
  try {
    const result = await getSeasonDiscovery(season, { page, refresh, signal: seasonController.signal });
    if (generation !== seasonGeneration || seasonKey(season) !== seasonKey(selectedSeason.value)) return;
    seasonItems.value = [...new Map([...(append ? seasonItems.value : []), ...result.items].map((item) => [item.id, item])).values()];
    seasonResult.value = result;
    session.remember(result.items.map((media) => ({ media, score: 100, reason: "exact" as const })));
  } catch (cause) {
    if (generation === seasonGeneration) seasonError.value = cause instanceof Error ? cause.message : "季度新番暂时无法更新，请重试。";
  } finally { if (generation === seasonGeneration) seasonLoading.value = false; }
}
async function load(refresh = false): Promise<void> {
  loading.value = true; error.value = ""; lastCalendarRequestAt = Date.now();
  try {
    const result = await getDiscoveryCalendar({ refresh });
    if (disposed) return;
    calendar.value = result;
    session.remember(allMedia.value.map((media) => ({ media, score: 100, reason: "exact" as const })));
  } catch (cause) { if (!disposed) error.value = cause instanceof Error ? cause.message : "放送表未能加载，请检查网络后重试。"; }
  finally { if (!disposed) loading.value = false; }
}
async function toggleSaved(media: Media): Promise<void> {
  if (saving.has(media.id)) return;
  saving.add(media.id);
  saveError.value = "";
  try { if (library.isSaved(media.id)) await library.remove(media.id); else await tracking.setStatus(media, "wish"); }
  catch (cause) { saveError.value = cause instanceof Error ? cause.message : "收藏没有保存，请重试。"; }
  finally { saving.delete(media.id); }
}
async function nextEpisode(media: Media): Promise<void> {
  try { await tracking.advance(media); } catch (cause) { saveError.value = String(cause); }
}
function score(media: Media): string | undefined {
  const rating = getMediaRating(media);
  return rating !== undefined && rating > 0 ? rating.toFixed(1) : undefined;
}
function summary(media: Media): string { return media.description?.replace(/\s+/g, " ").trim() ?? ""; }
function mediaLocation(media: Media): string { return "/media/" + encodeURIComponent(media.id); }
function watchLocation(media: Media): string { return "/watch/" + encodeURIComponent(media.id); }
function goToAnimeSection(id: string): void {
  const heading = animeContent.value?.querySelector<HTMLElement>(id);
  heading?.focus({ preventScroll: true });
  heading?.scrollIntoView({ block: "start" });
}
function remember(media: Media): void { session.remember([{ media, score: 100, reason: "exact" }]); }
</script>

<template>
  <div class="discovery-page" :class="{ 'anime-discovery': mode === 'anime' }">
    <header class="discover-heading">
      <div>
        <p v-if="mode !== 'anime'">DISCOVER YOUR NEXT STORY</p>
        <h1>发现好故事<span v-if="mode !== 'anime'">✧</span></h1>
      </div>
      <nav class="discover-kind-switch" aria-label="发现作品分类">
        <button v-for="(label, key) in typeNames" :key="key" type="button" :class="{ active: mode === key }"
          :aria-pressed="mode === key" @click="chooseMode(key)">{{ label }}</button>
      </nav>
    </header>
    <p v-if="saveError" class="error-message" role="alert">{{ saveError }}</p>
    <ContinueReading v-if="mode !== 'anime'" />

    <div v-if="mode === 'anime'" ref="animeContent" class="anime-workspace">
      <nav class="anime-section-nav" aria-label="动画首页分区">
        <button type="button" @click="goToAnimeSection('#anime-spotlight-title')">推荐</button>
        <button type="button" @click="goToAnimeSection('#anime-schedule-title')">放送表</button>
        <button v-if="following.length" type="button" @click="goToAnimeSection('#anime-following-title')">继续追番</button>
        <button type="button" @click="goToAnimeSection('#anime-season-title')">季度索引</button>
      </nav>

      <div class="anime-dashboard-grid">
        <section v-if="featured" class="anime-spotlight" aria-label="热门番剧">
          <div v-if="featured.coverUrl" class="spotlight-backdrop" aria-hidden="true">
            <MediaPoster :src="featured.coverUrl" alt="" loading="eager" />
          </div>
          <div class="spotlight-layout">
            <div class="spotlight-copy">
              <p class="spotlight-topic">{{ seasonLabel }} · 推荐番剧</p>
              <h2 id="anime-spotlight-title" tabindex="-1">{{ mediaTitles.displayTitle(featured) }}</h2>
              <p v-if="featured.originalTitle && featured.originalTitle !== mediaTitles.displayTitle(featured)" class="spotlight-original">
                {{ featured.originalTitle }}
              </p>
              <p v-if="featured.releaseYear || score(featured)" class="spotlight-meta">
                <strong v-if="score(featured)">★ {{ score(featured) }}</strong>
                <span v-if="featured.releaseYear">{{ featured.releaseYear }}</span>
              </p>
              <p v-if="summary(featured)" class="spotlight-description">{{ summary(featured) }}</p>
            </div>
            <RouterLink class="spotlight-poster" :to="mediaLocation(featured)" :aria-label="'查看' + mediaTitles.displayTitle(featured)"
              @click="remember(featured)">
              <MediaPoster :src="featured.coverUrl" :alt="mediaTitles.displayTitle(featured) + '封面'" loading="eager" />
            </RouterLink>
            <div class="spotlight-actions">
              <RouterLink v-if="animeSubjectId(featured)" class="anime-action anime-action-primary" :to="watchLocation(featured)" @click="remember(featured)">
                <span class="anime-play-icon" aria-hidden="true"></span> 在线观看
              </RouterLink>
              <RouterLink class="anime-action" :to="mediaLocation(featured)" @click="remember(featured)">作品详情</RouterLink>
              <button type="button" class="anime-action spotlight-wish" :disabled="saving.has(featured.id)" :aria-pressed="library.isSaved(featured.id)"
                @click="toggleSaved(featured)">{{ saving.has(featured.id) ? '保存中…' : library.isSaved(featured.id) ? '已想看' : '加入想看' }}</button>
            </div>
          </div>
          <div v-if="spotlight.length > 1" class="spotlight-select" aria-label="切换推荐番剧">
            <button v-for="(item, index) in spotlight" :key="item.id" type="button"
              :aria-label="'切换到' + mediaTitles.displayTitle(item)" :aria-pressed="picked === index" @click="picked = index">
              <span aria-hidden="true"></span>
            </button>
          </div>
        </section>
        <section v-else-if="seasonLoading" class="anime-spotlight anime-feed-state" role="status">
          <p id="anime-spotlight-title" tabindex="-1">正在载入季度新番…</p>
        </section>
        <section v-else class="anime-spotlight anime-feed-state" aria-labelledby="anime-spotlight-title">
          <AppIcon name="warning" :size="24" />
          <h2 id="anime-spotlight-title" tabindex="-1">{{ seasonError ? '季度新番暂时未能加载' : '这个季度暂时没有收录作品' }}</h2>
          <p v-if="seasonError">{{ seasonError }}</p>
          <div class="spotlight-actions">
            <button type="button" class="anime-action" @click="loadSeason(true)">重新加载</button>
            <RouterLink class="anime-action" to="/search">搜索作品</RouterLink>
          </div>
        </section>

        <section class="anime-schedule" id="schedule" aria-labelledby="anime-schedule-title">
          <header class="anime-section-heading">
            <h2 id="anime-schedule-title" tabindex="-1">每周放送</h2>
            <button type="button" class="anime-text-action" :disabled="loading" @click="load(true)">
              <AppIcon name="refresh" :size="16" /> {{ loading ? '刷新中' : '刷新' }}
            </button>
          </header>
          <div class="schedule-days" aria-label="选择放送日">
            <button v-for="(label, index) in weekdays" :key="label" type="button" :aria-pressed="day === index + 1"
              :aria-current="today === index + 1 ? 'date' : undefined" @click="day = index + 1">周{{ label }}</button>
          </div>
          <p class="anime-schedule-caption">{{ today === day ? '今日放送' : '周' + weekdays[day - 1] + '放送' }}<template v-if="calendar && !error"> · {{ dailyMedia.length }} 部</template></p>
          <p v-if="calendar?.cached" class="discovery-cache-note" role="status">正在显示 {{ new Date(calendar.updatedAt).toLocaleDateString() }} 缓存的放送表。</p>
          <div v-if="loading && !calendar" class="anime-schedule-list" aria-label="正在加载放送列表">
            <div v-for="number in 3" :key="number" class="anime-schedule-skeleton"></div>
          </div>
          <ul v-else-if="dailyMedia.length" class="anime-schedule-list">
            <li v-for="media in dailyMedia.slice(0, 12)" :key="media.id">
              <RouterLink class="anime-airing" :to="mediaLocation(media)" @click="remember(media)">
                <MediaPoster :src="media.coverUrl" alt="" />
                <span class="anime-airing-copy">
                  <strong>{{ mediaTitles.displayTitle(media) }}</strong>
                  <small v-if="score(media)">★ {{ score(media) }}</small>
                  <small v-else-if="media.releaseYear">{{ media.releaseYear }}</small>
                </span>
                <AppIcon name="arrow" :size="15" />
              </RouterLink>
            </li>
          </ul>
          <p v-else class="anime-schedule-empty">{{ error || '这一天暂无放送计划。' }}</p>
        </section>
      </div>

      <section v-if="following.length" class="continue-section" aria-labelledby="anime-following-title">
        <header class="anime-section-heading">
          <h2 id="anime-following-title" tabindex="-1">继续追番</h2>
          <RouterLink class="anime-text-action" to="/library?status=watching">全部在看 <AppIcon name="arrow" :size="15" /></RouterLink>
        </header>
        <div class="continue-row">
          <article v-for="{ media, progress, hasEpisodeDirectory } in following" :key="media.id" class="continue-card">
            <RouterLink class="continue-preview" :to="hasEpisodeDirectory ? watchLocation(media) : mediaLocation(media)"
              :aria-label="(hasEpisodeDirectory ? '继续看 ' : '查看 ') + mediaTitles.displayTitle(media)" @click="remember(media)">
              <MediaPoster :src="media.coverUrl" alt="" />
              <span class="continue-preview-caption">
                <strong>{{ mediaTitles.displayTitle(media) }}</strong>
                <span v-if="hasEpisodeDirectory" class="continue-play"><span class="anime-play-icon" aria-hidden="true"></span></span>
              </span>
            </RouterLink>
            <progress v-if="progress.total" :value="progress.episode" :max="progress.total" :aria-label="mediaTitles.displayTitle(media) + '观看进度'"></progress>
            <div class="continue-card-detail">
              <p>已看 {{ progress.episode }}<template v-if="progress.total"> / {{ progress.total }}</template> 集</p>
              <RouterLink class="anime-text-action" :to="{ path: mediaLocation(media), hash: hasEpisodeDirectory ? '#subject-episodes' : '' }">
                {{ hasEpisodeDirectory ? '查看剧集' : '作品详情' }}
              </RouterLink>
              <button type="button" class="continue-step" :aria-label="mediaTitles.displayTitle(media) + '进度加一集'" @click="nextEpisode(media)">＋1 集</button>
            </div>
          </article>
        </div>
      </section>

      <ContinueReading />

      <section class="season-catalog" aria-label="季度新番">
        <header class="anime-section-heading season-heading">
          <div>
            <h2 id="anime-season-title" tabindex="-1">季度新番</h2>
            <p>{{ seasonLabel }}<template v-if="seasonResult"> · {{ seasonItems.length }} / {{ seasonResult.total }} 部</template></p>
          </div>
          <div class="season-controls" aria-label="季度新番设置">
            <select aria-label="番剧季度" :value="seasonKey(selectedSeason)" @change="chooseSeason">
              <option v-for="season in seasonOptions" :key="seasonKey(season)" :value="seasonKey(season)">{{ getAnimeSeasonLabel(season) }}</option>
            </select>
            <button v-if="!followCurrentSeason" class="anime-action" type="button" @click="returnToCurrentSeason">回到本季</button>
            <button class="anime-action" type="button" :disabled="seasonLoading" @click="loadSeason(true)">{{ seasonLoading ? '更新中…' : '刷新季度' }}</button>
          </div>
        </header>
        <p v-if="seasonResult?.cached" class="discovery-cache-note" role="status"><template v-if="seasonResult.stale">网络暂不可用，正在显示 {{ seasonLabel }}的已保存目录。</template>更新于 {{ new Date(seasonResult.updatedAt).toLocaleString() }}。</p>
        <p v-if="seasonError && featured" class="error-message" role="alert">{{ seasonError }}</p>
        <div v-if="seasonLoading && !seasonItems.length" class="poster-wall" aria-label="正在加载新番列表">
          <div v-for="number in 6" :key="number" class="poster-skeleton"></div>
        </div>
        <div v-else-if="seasonItems.length" class="poster-wall">
          <MediaCard v-for="media in seasonItems" :key="media.id" :media="media" :saved="library.isSaved(media.id)" @toggle-save="toggleSaved" />
        </div>
        <div v-if="seasonResult?.hasMore" class="season-more">
          <button class="anime-action" type="button" :disabled="seasonLoading" @click="loadSeason(false, true)">{{ seasonLoading ? '正在加载…' : '加载更多新番' }}</button>
        </div>
      </section>
    </div>
    <BookDiscovery v-else-if="mode === 'manga' || mode === 'novel'" :type="mode" :sort="bookSort" :saved="savedByType" :saving="saving" :is-saved="library.isSaved" @toggle-save="toggleSaved" @change-sort="chooseBookSort" />
    <GalgameDiscovery v-else :sort="galSort" :saved="savedByType" :saving="saving" :is-saved="library.isSaved" @toggle-save="toggleSaved" @change-sort="chooseGalSort"><template #resources><GalgameResourceGuide /></template></GalgameDiscovery>
  </div>
</template>
<style scoped>
.discovery-page { max-width: 1280px; margin: 0 auto; }
.discover-heading { display: flex; align-items: center; justify-content: space-between; margin-bottom: 24px; gap: 15px; }
.discover-heading p { font-size: 9px; letter-spacing: 1.8px; color: var(--text-muted); margin: 0 0 8px; font-weight: 600; }
.discover-heading h1 { font-size: 27px; font-weight: 700; letter-spacing: -1px; color: var(--text-strong); margin: 0; }
.discover-heading h1 > span { font-size: 24px; color: var(--accent-deep); margin-left: 10px; font-weight: 400; }
.discover-kind-switch { display: flex; gap: 4px; border-radius: 10px; background: var(--surface-raised); padding: 4px; }
.discover-kind-switch button {
  border: 0; border-radius: 7px; background: transparent; color: var(--text-muted);
  font-size: 13px; min-height: 38px; padding: 9px 16px; cursor: pointer;
}
.discover-kind-switch button.active { background: var(--surface); color: var(--accent-deep); box-shadow: 0 2px 5px #44315d0c; font-weight: 650; }
.discover-kind-switch button:focus-visible { outline: 2px solid var(--accent-deep); outline-offset: 3px; }
@media (max-width: 800px) {
  .discover-heading h1 { font-size: 23px; }
  .discover-kind-switch button { font-size: 12px; padding: 8px 11px; }
}
@media (max-width: 600px) {
  .discover-heading { align-items: flex-start; flex-direction: column; gap: 14px; }
  .discover-heading p { font-size: 8px; }
  .discover-kind-switch { width: 100%; justify-content: space-around; }
  .discover-kind-switch button { padding: 8px 10px; }
}
</style>
<style scoped src="./anime-discovery.css"></style>
