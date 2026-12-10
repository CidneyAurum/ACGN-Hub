<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from "vue";
import type { AnimeOnlineSourceInput } from "@/domain/anime-online";
import { animeFlowSources, searchAnimeFlow, listAnimeFlowEpisode, resolveAnimeFlowLink, type AnimeFlowSourceId } from "@/infrastructure/video/animeflow-catalogue";
import { parseAnimeOnlineUrl } from "@/infrastructure/video/anime-online-sources";

type SourceWork = Awaited<ReturnType<typeof searchAnimeFlow>>[number];
type SourceEntry = Awaited<ReturnType<typeof listAnimeFlowEpisode>>[number];

const props = defineProps<{ title: string; episode?: number; saving?: boolean }>();
const emit = defineEmits<{ play: [source: AnimeOnlineSourceInput] }>();
const sourceId = ref<AnimeFlowSourceId>("girigiri");
const selectedSource = computed(() => animeFlowSources.find(({ id }) => id === sourceId.value));
const keyword = ref(props.title);
const matches = ref<SourceWork[]>([]);
const selectedWork = ref<SourceWork>();
const entries = ref<SourceEntry[]>([]);
const searched = ref(false);
const loaded = ref(false);
const error = ref("");
const loading = ref("");
let request: AbortController | undefined;

function resetResults(): void {
  request?.abort();
  request = undefined;
  matches.value = [];
  selectedWork.value = undefined;
  entries.value = [];
  searched.value = false;
  loaded.value = false;
  error.value = "";
  loading.value = "";
}

watch(sourceId, resetResults, { flush: "sync" });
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
      error.value = cause instanceof Error ? cause.message : typeof cause === "string" ? cause : "片源暂时无法连接。";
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
  void perform("正在查询作品…", (signal) => searchAnimeFlow(sourceId.value, query, signal), (result) => {
    matches.value = result;
    searched.value = true;
  });
}

function loadEpisodes(work: SourceWork): void {
  const episode = props.episode;
  if (!episode || loading.value) return;
  selectedWork.value = work;
  entries.value = [];
  loaded.value = false;
  void perform("正在读取本集线路…", (signal) => listAnimeFlowEpisode(sourceId.value, work, episode, signal), (result) => {
    entries.value = result;
    loaded.value = true;
  });
}

function playOrResolve(entry: SourceEntry, index: number): void {
  if (props.saving || loading.value) return;
  void perform("正在打开本集线路…", (signal) => resolveAnimeFlowLink(sourceId.value, entry, signal), (result) => {
    if (!result) { error.value = "这条线路没有返回可识别的播放地址。"; return; }
    if (result.kind === "page") {
      entries.value = entries.value.map((item, itemIndex) => itemIndex === index ? result : item);
      return;
    }
    const address = parseAnimeOnlineUrl(result.url);
    if (!address || address.kind === "embed") { error.value = "这条线路没有返回受支持的媒体格式。"; return; }
    const label = [selectedSource.value?.name, result.line, result.label].filter(Boolean).join(" · ");
    emit("play", { url: address.url, kind: address.kind, label });
  });
}
</script>

<template>
  <section class="catalogue-panel" aria-labelledby="animeflow-catalogue-heading">
    <h3 id="animeflow-catalogue-heading">AnimeFlow 内置片源</h3>
    <p v-if="!episode">从选集列表选择一集，即可查找该集的线路。</p>
    <template v-else>
      <div class="catalogue-source">
        <label>片源
          <select v-model="sourceId" aria-label="AnimeFlow 片源">
            <option v-for="source in animeFlowSources" :key="source.id" :value="source.id">{{ source.name }}</option>
          </select>
        </label>
        <a v-if="selectedSource" :href="selectedSource.homepage" target="_blank" rel="noopener noreferrer">来源网站 ↗</a>
      </div>
      <form class="catalogue-search" @submit.prevent="search">
        <input v-model="keyword" type="search" maxlength="160" aria-label="AnimeFlow 作品名称" placeholder="输入作品名称" />
        <button type="submit" :disabled="!!loading || !keyword.trim()">搜索作品</button>
      </form>
      <p v-if="loading" role="status">{{ loading }}</p>
      <p v-if="error" class="catalogue-error" role="status">{{ error }}</p>
      <p v-if="searched && !matches.length">这个片源未找到匹配作品。</p>
      <ul v-if="matches.length" class="catalogue-list catalogue-matches" aria-label="片源搜索结果">
        <li v-for="work in matches" :key="work.id">
          <button type="button" :aria-pressed="selectedWork?.id === work.id" :disabled="!!loading" @click="loadEpisodes(work)">{{ work.title }}</button>
        </li>
      </ul>
      <p v-if="loaded && !entries.length">这个片源没有第 {{ episode }} 集的明确线路。</p>
      <ul v-if="entries.length" class="catalogue-list" :aria-label="'第 ' + episode + ' 集的内置线路'">
        <li v-for="(entry, index) in entries" :key="entry.line + ':' + entry.url">
          <a v-if="entry.kind === 'page' && !entry.needsResolve" :href="entry.url" target="_blank" rel="noopener noreferrer">
            {{ entry.line }} · {{ entry.label }}<small>到来源网站播放 ↗</small>
          </a>
          <button v-else type="button" :disabled="!!loading || saving" @click="playOrResolve(entry, index)">
            {{ entry.line }} · {{ entry.label }}<small>{{ entry.needsResolve ? '读取播放地址' : '在应用内播放' }}</small>
          </button>
          <a v-if="entry.kind === 'page' && entry.needsResolve" class="catalogue-original" :href="entry.url"
            :aria-label="'打开原站 · ' + entry.line" target="_blank" rel="noopener noreferrer">原站 ↗</a>
        </li>
      </ul>
    </template>
    <details class="catalogue-other">
      <summary>AniCh 片源状态</summary>
      <p>AniCh 的服务端拒绝匿名请求。</p>
      <a href="https://github.com/Sle2p/AniCh/releases/latest" target="_blank" rel="noopener noreferrer">AniCh 官方发布 ↗</a>
    </details>
  </section>
</template>

<style scoped>
.catalogue-panel { display: grid; gap: 8px; margin: 12px 0; padding: 12px; border: 1px solid var(--border-strong); border-radius: 9px; background: var(--surface-2); }
.catalogue-panel h3 { margin: 0; color: var(--text-strong); font-size: 14px; }
.catalogue-panel p { margin: 0; color: var(--text-muted); font-size: 12px; line-height: 1.55; }
.catalogue-panel .catalogue-error { color: var(--red); overflow-wrap: anywhere; }
.catalogue-source, .catalogue-search { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 6px; align-items: end; }
.catalogue-source label { display: grid; gap: 4px; color: var(--text-muted); font-size: 12px; }
.catalogue-source select, .catalogue-search input { width: 100%; min-width: 0; }
.catalogue-panel :is(select, input, button) { min-height: 39px; padding: 5px 8px; border: 1px solid var(--border-strong); border-radius: 7px; background: var(--surface); color: var(--text-strong); font: inherit; font-size: 13px; }
.catalogue-source a { display: inline-flex; align-items: center; min-height: 39px; white-space: nowrap; }
.catalogue-panel a, .catalogue-other summary { color: var(--accent-deep); font-size: 12px; }
.catalogue-panel button:disabled { opacity: .6; }
.catalogue-panel :is(a, select, input, button, summary):focus-visible { outline: 2px solid var(--accent-deep); outline-offset: 2px; }
.catalogue-list { display: grid; gap: 5px; padding: 0; margin: 0; list-style: none; }
.catalogue-matches { max-height: 200px; overflow-y: auto; }
.catalogue-list :is(button, a) { display: grid; gap: 2px; width: 100%; min-height: 39px; align-content: center; padding: 5px 8px; border: 1px solid var(--border-strong); border-radius: 7px; text-align: start; text-decoration: none; overflow-wrap: anywhere; }
.catalogue-list li:has(.catalogue-original) { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 5px; }
.catalogue-original { white-space: nowrap; }
.catalogue-list button[aria-pressed='true'] { border-color: var(--accent-deep); background: var(--accent-soft); color: var(--accent-deep); }
.catalogue-list small { color: var(--text-muted); font-size: 11px; }
.catalogue-other { padding-top: 5px; border-top: 1px solid var(--border); }
.catalogue-other summary { padding-block: 4px; cursor: pointer; }
</style>
