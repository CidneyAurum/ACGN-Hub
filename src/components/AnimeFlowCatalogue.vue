<script setup lang="ts">
import { onBeforeUnmount, ref, watch } from "vue";
import type { AnimeOnlineSourceInput } from "@/domain/anime-online";
import { giriLookupError, giriSearchTerm, searchAnimeFlow, listAnimeFlowEpisode } from "@/infrastructure/video/animeflow-catalogue";
import { parseAnimeOnlineUrl } from "@/infrastructure/video/anime-online-sources";
import { giriStageKeyword } from "@/infrastructure/video/automatic-anime-lines";
import { isEpisodeNumber, maxTrackedEpisodes } from "@/domain/anime-episodes";

type SourceWork = Awaited<ReturnType<typeof searchAnimeFlow>>[number];
interface VideoEntry {
  line: string;
  label: string;
  url: string;
  kind: "direct" | "hls";
}

const props = defineProps<{ title: string; episode?: number; seriesNumber?: number; saving?: boolean }>();
const emit = defineEmits<{ play: [source: AnimeOnlineSourceInput] }>();
const stageKeyword = giriStageKeyword(props.title);
const keyword = ref(stageKeyword || giriSearchTerm(props.title));
const requested = ref(stageKeyword && props.seriesNumber ? props.seriesNumber : props.episode);
const matches = ref<SourceWork[]>([]);
const selectedWork = ref<SourceWork>();
const entries = ref<VideoEntry[]>([]);
const searched = ref(false);
const loaded = ref(false);
const error = ref("");
const loading = ref("");
let request: AbortController | undefined;

function resetResults(keepMatches = false): void {
  request?.abort();
  request = undefined;
  if (!keepMatches) {
    matches.value = [];
    searched.value = false;
  }
  selectedWork.value = undefined;
  entries.value = [];
  loaded.value = false;
  error.value = "";
  loading.value = "";
}

watch(keyword, () => resetResults(), { flush: "sync" });
watch(requested, () => resetResults(true), { flush: "sync" });
onBeforeUnmount(() => request?.abort());

async function perform<T>(status: string, action: (signal: AbortSignal) => Promise<T>, show: (value: T) => void): Promise<void> {
  request?.abort();
  const operation = new AbortController();
  request = operation;
  loading.value = status;
  error.value = "";
  try {
    const result = await action(operation.signal);
    if (request === operation && !operation.signal.aborted) show(result);
  } catch (cause) {
    if (request === operation && !operation.signal.aborted) {
      error.value = giriLookupError(cause);
    }
  } finally {
    if (request === operation) {
      request = undefined;
      loading.value = "";
    }
  }
}

function search(): void {
  const query = keyword.value.trim().replace(/[!！?？。]+$/u, "").trim();
  if (!query || loading.value) return;
  resetResults();
  void perform("正在查询作品…", (signal) => searchAnimeFlow("girigiri", query, signal), (result) => {
    matches.value = result;
    searched.value = true;
  });
}

function loadEpisodes(work: SourceWork): void {
  const episode = requested.value;
  if (!isEpisodeNumber(episode) || loading.value) return;
  selectedWork.value = work;
  entries.value = [];
  loaded.value = false;
  void perform("正在读取本集视频…", (signal) => listAnimeFlowEpisode("girigiri", work, episode, signal), (result) => {
    entries.value = result.flatMap(({ kind, url, label, line }): VideoEntry[] => {
      if (kind !== "video") return [];
      const address = parseAnimeOnlineUrl(url);
      return address && address.kind !== "embed" ? [{ url: address.url, kind: address.kind, label, line }] : [];
    });
    loaded.value = true;
  });
}

function play(entry: VideoEntry): void {
  if (props.saving || loading.value) return;
  const label = ["girigiri 愛動漫", entry.line, entry.label].filter(Boolean).join(" · ");
  emit("play", { url: entry.url, kind: entry.kind, label });
}
</script>

<template>
  <section class="catalogue-panel" aria-labelledby="animeflow-catalogue-heading">
    <h3 id="animeflow-catalogue-heading">Giri 片源</h3>
    <p v-if="!episode">从选集列表选择一集，即可查找该集的线路。</p>
    <template v-else>
      <form class="catalogue-search" @submit.prevent="search">
        <input v-model="keyword" type="search" maxlength="160" aria-label="Giri 作品名称" placeholder="输入作品名称" />
        <button type="submit" :disabled="!!loading || !keyword.trim()">搜索作品</button>
      </form>
      <div class="catalogue-number">
        <label>片源集号 <input v-model.number="requested" type="number" inputmode="numeric" min="1" :max="maxTrackedEpisodes" /></label>
        <button type="button" :aria-pressed="requested === episode" @click="requested = episode">本季 {{ episode }}</button>
        <button v-if="seriesNumber" type="button" :aria-pressed="requested === seriesNumber" @click="requested = seriesNumber">总集号 {{ seriesNumber }}</button>
      </div>
      <p v-if="!isEpisodeNumber(requested)" class="catalogue-error">请填写有效集号。</p>
      <p v-else-if="requested !== episode">将片源第 {{ requested }} 集关联到本季第 {{ episode }} 集。</p>
      <p v-if="loading" role="status">{{ loading }}</p>
      <p v-if="error" class="catalogue-error" role="status">{{ error }}</p>
      <p v-if="searched && !matches.length">这个片源未找到匹配作品。</p>
      <ul v-if="matches.length" class="catalogue-list catalogue-matches" aria-label="片源搜索结果">
        <li v-for="work in matches" :key="work.id">
          <button type="button" :aria-pressed="selectedWork?.id === work.id" :disabled="!!loading || !isEpisodeNumber(requested)" @click="loadEpisodes(work)">{{ work.title }}</button>
        </li>
      </ul>
      <p v-if="loaded && !entries.length">没有找到第 {{ requested }} 集可播放的视频。</p>
      <ul v-if="entries.length" class="catalogue-list" :aria-label="'第 ' + requested + ' 集的内置线路'">
        <li v-for="entry in entries" :key="entry.line + ':' + entry.url">
          <button type="button" :disabled="!!loading || saving" @click="play(entry)">
            {{ entry.line }} · {{ entry.label }}<small>在应用内播放</small>
          </button>
        </li>
      </ul>
    </template>
  </section>
</template>

<style scoped>
.catalogue-panel { display: grid; gap: 8px; margin: 12px 0; padding: 12px; border: 1px solid var(--border-strong); border-radius: 9px; background: var(--surface-2); }
.catalogue-panel h3 { margin: 0; color: var(--text-strong); font-size: 14px; }
.catalogue-panel p { margin: 0; color: var(--text-muted); font-size: 12px; line-height: 1.55; }
.catalogue-panel .catalogue-error { color: var(--red); overflow-wrap: anywhere; }
.catalogue-search { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 6px; align-items: end; }
.catalogue-search input { width: 100%; min-width: 0; }
.catalogue-number, .catalogue-number label { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; font-size: 13px; }
.catalogue-number input { width: 74px; }
.catalogue-panel :is(input, button) { min-height: 39px; padding: 5px 8px; border: 1px solid var(--border-strong); border-radius: 7px; background: var(--surface); color: var(--text-strong); font: inherit; font-size: 13px; }
.catalogue-panel button:disabled { opacity: .6; }
.catalogue-panel :is(input, button):focus-visible { outline: 2px solid var(--accent-deep); outline-offset: 2px; }
.catalogue-list { display: grid; gap: 5px; padding: 0; margin: 0; list-style: none; }
.catalogue-matches { max-height: 200px; overflow-y: auto; }
.catalogue-list button { display: grid; gap: 2px; width: 100%; min-height: 39px; align-content: center; padding: 5px 8px; border: 1px solid var(--border-strong); border-radius: 7px; text-align: start; text-decoration: none; overflow-wrap: anywhere; }
.catalogue-panel button[aria-pressed='true'] { border-color: var(--accent-deep); background: var(--accent-soft); color: var(--accent-deep); }
.catalogue-list small { color: var(--text-muted); font-size: 11px; }
</style>
