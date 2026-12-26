<script setup lang="ts">
import { computed, nextTick, onMounted, ref, watch } from "vue";
import { RouterLink, type RouteLocationRaw } from "vue-router";
import type { AnimeEpisode } from "@/domain/anime-episodes";
import type { Media } from "@/domain/media";
import { loadAnimeEpisodes } from "@/infrastructure/metadata/anime-episode-catalogue";
import { isEpisodeWatched, useTrackingStore } from "@/stores/tracking";
import { useAnimeOnlineStore } from "@/stores/anime-online";
import { defaultEpisode, isScheduled as scheduled, lastPlayedEpisode } from "@/shared/anime-resume";
import AppIcon from "./AppIcon.vue";

const props = defineProps<{
  media: Media;
  total?: number;
  localVideos: readonly { key: string; label: string; to: RouteLocationRaw }[];
  watchPath: string;
}>();
const emit = defineEmits<{ resources: []; watch: []; resume: [number?: number] }>();
const trackingStore = useTrackingStore();
const tracking = computed(() => trackingStore.get(props.media));
const online = useAnimeOnlineStore();
const expanded = ref(false);
const episodes = ref<AnimeEpisode[]>([]);
const loading = ref(true);
const catalogError = ref("");
const saveError = ref("");
const saving = ref("");
const selectedVideo = ref("");
const video = computed(() => props.localVideos.length === 1 ? props.localVideos[0]
  : props.localVideos.find(({ key }) => key === selectedVideo.value));

const filters = [
  { key: "all", label: "全部" },
  { key: "unwatched", label: "待看" },
  { key: "watched", label: "已看" },
] as const;
const filter = ref<(typeof filters)[number]["key"]>("all");
const page = ref(1);
const search = ref("");
const pageSize = 12;
const watched = (episode: AnimeEpisode) => isEpisodeWatched(tracking.value, episode);
const visibleEpisodes = computed(() => {
  const keyword = search.value.normalize("NFKC").trim().toLowerCase();
  const number = keyword.match(/^(?:第\s*)?(\d+)\s*集?$/);
  return episodes.value.filter((episode) => {
    if (filter.value !== "all" && watched(episode) !== (filter.value === "watched")) return false;
    return !keyword || (number ? episode.number === Number(number[1]) : episode.title.toLowerCase().includes(keyword));
  });
});
const pageCount = computed(() => Math.max(1, Math.ceil(visibleEpisodes.value.length / pageSize)));
const rows = computed(() => visibleEpisodes.value.slice((page.value - 1) * pageSize, page.value * pageSize));
const total = computed(() => props.total ?? tracking.value.total);

const remembered = computed(() => lastPlayedEpisode(props.media.id, online));
const selected = computed(() => defaultEpisode(episodes.value, remembered.value, watched));
watch(() => selected.value?.id === remembered.value || tracking.value.status === "watching"
  ? selected.value?.number : undefined, (number) => emit("resume", number), { immediate: true });
const nextEpisode = computed(() => episodes.value.find((episode) => !watched(episode) && !scheduled(episode)));
const futureEpisode = computed(() => episodes.value.find((episode) => !watched(episode) && scheduled(episode)));

watch(expanded, (open) => {
  if (!open) {
    filter.value = "all";
    search.value = "";
    if (selected.value) page.value = Math.floor(episodes.value.indexOf(selected.value) / pageSize) + 1;
  }
});
watch(pageCount, (count) => { page.value = Math.min(page.value, count); }, { flush: "sync" });
watch([filter, search], () => { page.value = 1; }, { flush: "sync" });

async function load(): Promise<void> {
  loading.value = true;
  catalogError.value = "";
  try {
    episodes.value = await loadAnimeEpisodes(props.media);
    if (selected.value) page.value = Math.floor(episodes.value.indexOf(selected.value) / pageSize) + 1;
  } catch {
    catalogError.value = "剧集目录暂时无法获取。";
  } finally {
    loading.value = false;
  }
}

async function toggle(episode: AnimeEpisode): Promise<void> {
  if (saving.value) return;
  saveError.value = "";
  saving.value = episode.id;
  try {
    await trackingStore.setEpisodeWatched(props.media, episode, !watched(episode), total.value);
  } catch (cause) {
    saveError.value = cause instanceof Error ? cause.message : "无法保存剧集进度。";
  } finally {
    saving.value = "";
  }
}

async function showNext(episode: AnimeEpisode): Promise<void> {
  filter.value = "all";
  search.value = "";
  const index = episodes.value.indexOf(episode);
  page.value = Math.floor(index / pageSize) + 1;
  await nextTick();
  document.getElementById("subject-episode-" + episode.id)?.focus();
}

onMounted(() => void load());
</script>

<template>
  <section id="subject-episodes" class="subject-episodes" aria-labelledby="subject-episodes-title">
    <header class="episode-section-heading">
      <div class="episode-caption">
        <h2 id="subject-episodes-title" tabindex="-1">选集</h2>
        <p class="episode-count" aria-live="polite">已看 {{ tracking.episode }}<template v-if="total"> / {{ total }}</template> 集</p>
      </div>
      <button v-if="episodes.length" type="button" class="episode-view"
        :aria-expanded="expanded" aria-controls="episode-management" @click="expanded = !expanded">
        <AppIcon :name="expanded ? 'grid' : 'list'" :size="17" />{{ expanded ? '收起列表' : '剧集与进度' }}
      </button>
    </header>
    <p v-if="loading" class="episode-message" role="status">正在读取 Bangumi 剧集目录…</p>
    <p v-else-if="catalogError" class="episode-message" role="status">
      {{ catalogError }} <button class="episode-action" type="button" @click="load">重试目录</button>
    </p>
    <p v-else-if="!episodes.length" class="episode-message">Bangumi 暂无这部作品的正片目录。</p>
    <nav v-else-if="!expanded" class="episode-grid" aria-label="快速选集">
      <template v-for="episode in rows" :key="episode.id">
        <RouterLink v-if="watchPath && !scheduled(episode)" class="episode-tile"
          :class="{ current: selected?.id === episode.id, watched: watched(episode) }"
          :aria-current="selected?.id === episode.id ? 'step' : undefined"
          :aria-label="'播放第 ' + episode.number + ' 集' + (watched(episode) ? '，已看' : '')"
          :title="episode.title || '第 ' + episode.number + ' 集'" :to="{ path: watchPath, query: { episode: episode.id } }"
          @click="emit('watch')">
          {{ String(episode.number).padStart(2, '0') }}<AppIcon v-if="watched(episode)" name="check" :size="12" />
        </RouterLink>
        <button v-else class="episode-tile" type="button" disabled :title="episode.airDate"
          :aria-label="'第 ' + episode.number + ' 集待放送 ' + (episode.airDate || '')">
          {{ String(episode.number).padStart(2, '0') }}
        </button>
      </template>
    </nav>
    <p v-if="!expanded && futureEpisode && !nextEpisode" class="episode-message">
      第 {{ futureEpisode.number }} 集预计 {{ futureEpisode.airDate }} 放送
    </p>
    <div v-show="expanded || localVideos.length" id="episode-management">
      <div class="episode-control-row" :class="{ 'has-video': expanded && localVideos.length > 0 }">
        <div v-if="expanded" class="episode-tools">
          <div class="episode-next">
            <button v-if="nextEpisode" class="episode-next-link" type="button" @click="showNext(nextEpisode)">
              下一集待看 · 第 {{ nextEpisode.number }} 集
            </button>
            <span v-else-if="futureEpisode">第 {{ futureEpisode.number }} 集预计 {{ futureEpisode.airDate }} 放送</span>
            <span v-else-if="episodes.length">目录中的剧集已看完</span>
          </div>
          <button class="episode-action" type="button" @click="emit('resources')">找本作资源</button>
        </div>

        <div v-if="localVideos.length" class="episode-local">
          <label v-if="localVideos.length > 1">
            <select v-model="selectedVideo" aria-label="已下载视频">
              <option value="" disabled>选择已下载视频</option>
              <option v-for="item in localVideos" :key="item.key" :value="item.key">{{ item.label }}</option>
            </select>
          </label>
          <span v-else-if="video" class="episode-file" :title="video.label">{{ video.label }}</span>
          <RouterLink v-if="video" class="episode-action" :to="video.to">打开本地视频</RouterLink>
          <button v-else class="episode-action" type="button" disabled>打开本地视频</button>
        </div>
      </div>

      <template v-if="expanded && episodes.length">
        <div class="episode-filters" role="group" aria-label="筛选剧集">
          <button v-for="choice in filters" :key="choice.key" type="button" :aria-pressed="filter === choice.key" @click="filter = choice.key">{{ choice.label }}</button>
          <input v-if="episodes.length > pageSize" v-model="search" type="search" placeholder="集数或标题" aria-label="搜索集数或标题" />
        </div>
        <p v-if="saveError" class="error-message" role="alert">{{ saveError }}</p>
        <ul v-if="rows.length" class="episode-list" aria-label="正片剧集">
          <li v-for="episode in rows" :id="'subject-episode-' + episode.id" :key="episode.id" tabindex="-1">
            <span class="episode-number">第 {{ episode.number }} 集</span>
            <div class="episode-title">
              <strong>{{ episode.title || '第 ' + episode.number + ' 集' }}</strong>
              <small v-if="episode.airDate">{{ episode.airDate }}<template v-if="scheduled(episode)"> · 待放送</template></small>
            </div>
            <div class="episode-row-actions">
              <RouterLink v-if="watchPath && !scheduled(episode)" class="episode-action episode-play" :to="{ path: watchPath, query: { episode: episode.id } }"
                :aria-label="'播放第 ' + episode.number + ' 集'" @click="emit('watch')"><AppIcon name="play" :size="15" />播放</RouterLink>
              <button class="episode-action" type="button" :aria-label="'第 ' + episode.number + ' 集已看'" :aria-pressed="watched(episode)"
                :disabled="!!saving" @click="toggle(episode)">
                {{ saving === episode.id ? '保存中…' : watched(episode) ? '已看' : '标为已看' }}
              </button>
            </div>
          </li>
        </ul>
        <p v-else-if="search" class="episode-message">没有匹配的剧集。<button type="button" class="episode-action" @click="search = ''">清除搜索</button></p>
        <p v-else class="episode-message">{{ filter === 'watched' ? '暂无已看剧集。' : '暂无待看剧集。' }}</p>
      </template>
    </div>
    <nav v-if="pageCount > 1" class="episode-pages" aria-label="剧集分页">
      <button class="episode-action" type="button" :disabled="page <= 1" @click="page--">上一页</button>
      <span aria-live="polite">{{ page }} / {{ pageCount }}</span>
      <button class="episode-action" type="button" :disabled="page >= pageCount" @click="page++">下一页</button>
    </nav>
    <footer v-if="expanded"><slot name="back" /></footer>
  </section>
</template>

<style scoped>
.subject-episodes { min-width: 0; margin: 6px 0 24px; color: var(--text); }
.episode-caption, .episode-view { display: flex; align-items: center; gap: 12px; }
.episode-section-heading { margin-bottom: 10px; }
.episode-view { gap: 6px; background: none; color: var(--text-muted); font-size: 13px; min-height: 40px; padding: 5px 0 5px 8px; border: 0; }
.episode-view:hover { color: var(--accent-deep); }
.episode-grid { display: grid; gap: 12px; grid-template-columns: repeat(12, minmax(0,1fr)); }
.episode-tile {
  position: relative; display: flex; align-items: center; justify-content: center; padding: 0;
  min-height: 46px; border-radius: 9px; border: 1px solid var(--border); background: var(--surface-raised);
  font-size: 16px; font-variant-numeric: tabular-nums; color: var(--text-strong); text-decoration: none;
}
.episode-tile.watched { color: var(--text-muted); }
.episode-tile svg { position: absolute; bottom: 3px; right: 4px; }
.episode-tile.current { color: var(--accent-contrast); border-color: transparent; background: var(--work-accent); font-weight: 700; }
.episode-tile:disabled { opacity: .52; cursor: default; }
.episode-tile[href]:hover { border-color: var(--work-accent); transform: translateY(-1px); }
footer { text-align: right; margin-top: 12px; }
@media (max-width: 1040px) { .episode-grid { grid-template-columns: repeat(6, minmax(0,1fr)); gap: 8px; } }
@media (max-width: 700px) {
  .episode-tile { font-size: 14px; min-height: 44px; }
  .episode-section-heading h2#subject-episodes-title { font-size: 18px; }
  .episode-grid { gap: 7px; }
  .episode-caption { gap: 8px; }
  .episode-section-heading { margin-bottom: 6px; }
  .subject-episodes { margin: 5px 0 19px; }
  .episode-view { min-height: 44px; }
}
@media (max-width: 350px) { .episode-grid { gap: 5px; } }
.episode-section-heading, .episode-tools, .episode-local, .episode-pages { display: flex; align-items: center; flex-wrap: wrap; justify-content: space-between; gap: 8px 12px; }
.episode-section-heading h2 { margin: 0; font-size: 21px; color: var(--text-strong); scroll-margin-top: calc(84px + env(safe-area-inset-top, 0px)); }
.episode-count, .episode-message { margin: 5px 0; font-size: 13px; color: var(--text-muted); }
.episode-control-row { display: grid; grid-template-columns: minmax(0, 1fr); gap: 8px; margin-top: 10px; }
.episode-tools { padding: 6px 10px; border: 1px solid var(--border); border-radius: 9px; background: var(--surface-raised); }
.episode-next { font-size: 13px; color: var(--accent-deep); }
.episode-next:empty { display: none; }
.episode-next-link { border: 0; padding: 5px 0; min-height: 38px; background: transparent; color: inherit; font: inherit; font-weight: 700; text-decoration: underline; text-underline-offset: 3px; cursor: pointer; }
.episode-local { padding: 5px 10px; border: 1px solid var(--border); border-radius: 8px; }
.episode-local label { flex: 1 1 130px; min-width: 0; font-size: 13px; }
.episode-local select { width: 100%; min-width: 0; min-height: 38px; padding-inline: 6px; background: var(--surface-2); border-color: var(--border-strong); color: var(--text); }
.episode-file { flex: 1 1 110px; min-width: 0; overflow-wrap: anywhere; font-size: 13px; }
.episode-action, .episode-filters button { display: inline-flex; align-items: center; justify-content: center; gap: 4px; min-height: 38px; padding: 5px 9px; border: 1px solid var(--border-strong); border-radius: 8px; background: var(--surface); color: var(--text); font: inherit; font-size: 13px; white-space: nowrap; cursor: pointer; text-decoration: none; }
.episode-action:hover:not(:disabled), .episode-filters button:hover { border-color: var(--accent-deep); }
.episode-action[aria-pressed="true"], .episode-filters button[aria-pressed="true"] { background: var(--accent-soft); border-color: var(--accent); color: var(--accent-deep); }
.episode-action:disabled { cursor: default; opacity: .57; }
.episode-filters { display: flex; flex-wrap: wrap; gap: 6px; margin: 11px 0 7px; }
.episode-filters button[aria-pressed="true"] { font-weight: 700; }
.episode-filters input { width: min(100%, 230px); min-height: 40px; margin-left: auto; font-size: 14px; padding: 6px 12px; }
@media (max-width: 540px) { .episode-filters input { width: 100%; } }
.episode-list { list-style: none; display: grid; grid-template-columns: repeat(auto-fit, minmax(min(340px, 100%), 1fr)); gap: 6px; margin: 0; padding: 0; }
.episode-list li { display: grid; grid-template-columns: max-content minmax(0, 1fr) auto; align-items: center; gap: 9px; padding: 7px 8px; border: 1px solid var(--border); border-radius: 8px; background: var(--surface-2); scroll-margin-top: calc(84px + env(safe-area-inset-top, 0px)); }
.episode-number { padding: 6px; border-radius: 6px; background: var(--accent-soft); font-size: 12px; font-weight: 700; color: var(--accent-deep); white-space: nowrap; }
.episode-title { display: grid; gap: 3px; overflow-wrap: anywhere; font-size: 14px; }
.episode-title small { color: var(--text-muted); font-size: 12px; }
.episode-row-actions { display: flex; justify-content: end; gap: 5px; }
.episode-play { color: var(--accent-deep); }
.episode-play svg { fill: currentColor; }
.subject-episodes :is(button, a, select, [tabindex='-1']):focus-visible { outline: 2px solid var(--accent-deep); outline-offset: 2px; }
.episode-pages { justify-content: center; margin-top: 10px; font-size: 13px; }
@media (min-width: 740px) {
  .episode-control-row.has-video { grid-template-columns: minmax(0, 1fr) minmax(0, 1.2fr); }
}
@media (max-width: 420px) {
  .episode-list li { grid-template-columns: max-content minmax(0, 1fr); gap: 5px 8px; }
  .episode-row-actions { grid-column: 1 / -1; }
  .episode-list .episode-action { padding-inline: 8px; }
  .episode-next-link, .episode-section-heading :slotted(button), .episode-action, .episode-filters button, .episode-local select { min-height: 44px; }
}
</style>
