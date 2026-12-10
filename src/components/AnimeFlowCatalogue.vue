<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from "vue";
import type { AnimeOnlineSourceInput } from "@/domain/anime-online";
import { animeFlowSources, searchAnimeFlow, listAnimeFlowEpisode, resolveAnimeFlowLink } from "@/infrastructure/video/animeflow-catalogue";
import { parseAnimeOnlineUrl } from "@/infrastructure/video/anime-online-sources";
import { automaticAnimeProviderIds, type AutomaticAnimeProviderId } from "@/infrastructure/video/automatic-anime-lines";
import { isAnimeSourceTimeout } from "@/infrastructure/video/builtin-anime-transport";

type SourceWork = Awaited<ReturnType<typeof searchAnimeFlow>>[number];
interface VideoEntry {
  line: string;
  label: string;
  url: string;
  kind: "direct" | "hls";
}

const catalogueSources = animeFlowSources.filter(({ id }) => automaticAnimeProviderIds.some((provider) => provider === id));

const props = defineProps<{ title: string; episode?: number; saving?: boolean }>();
const emit = defineEmits<{ play: [source: AnimeOnlineSourceInput] }>();
const sourceId = ref<AutomaticAnimeProviderId>("girigiri");
const selectedSource = computed(() => catalogueSources.find(({ id }) => id === sourceId.value));
const keyword = ref(props.title);
const matches = ref<SourceWork[]>([]);
const selectedWork = ref<SourceWork>();
const entries = ref<VideoEntry[]>([]);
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
      error.value = isAnimeSourceTimeout(cause) ? "片源查询超时，请重试。"
        : cause instanceof Error ? cause.message : typeof cause === "string" ? cause : "片源暂时无法连接。";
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
  const provider = sourceId.value;
  void perform("正在读取本集视频…", async (signal) => {
    const candidates = await listAnimeFlowEpisode(provider, work, episode, signal);
    const results = await Promise.allSettled(candidates.map((entry) => resolveAnimeFlowLink(provider, entry, signal)));
    const videos = results.flatMap((result): VideoEntry[] => {
      if (result.status !== "fulfilled" || result.value?.kind !== "video") return [];
      const { url, label, line } = result.value;
      const address = parseAnimeOnlineUrl(url);
      return address && address.kind !== "embed" ? [{ url: address.url, kind: address.kind, label, line }] : [];
    });
    const failure = results.find((result) => result.status === "rejected");
    if (!videos.length && failure) throw failure.reason;
    return videos;
  }, (result) => {
    entries.value = result;
    loaded.value = true;
  });
}

function play(entry: VideoEntry): void {
  if (props.saving || loading.value) return;
  const label = [selectedSource.value?.name, entry.line, entry.label].filter(Boolean).join(" · ");
  emit("play", { url: entry.url, kind: entry.kind, label });
}
</script>

<template>
  <section class="catalogue-panel" aria-labelledby="animeflow-catalogue-heading">
    <h3 id="animeflow-catalogue-heading">AnimeFlow 内置片源</h3>
    <p v-if="!episode">从选集列表选择一集，即可查找该集的线路。</p>
    <template v-else>
      <label class="catalogue-source">片源
        <select v-model="sourceId" aria-label="AnimeFlow 片源">
          <option v-for="source in catalogueSources" :key="source.id" :value="source.id">{{ source.name }}</option>
        </select>
      </label>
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
      <p v-if="loaded && !entries.length">没有找到第 {{ episode }} 集可播放的视频。</p>
      <ul v-if="entries.length" class="catalogue-list" :aria-label="'第 ' + episode + ' 集的内置线路'">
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
.catalogue-source { display: grid; gap: 4px; color: var(--text-muted); font-size: 12px; }
.catalogue-source select, .catalogue-search input { width: 100%; min-width: 0; }
.catalogue-panel :is(select, input, button) { min-height: 39px; padding: 5px 8px; border: 1px solid var(--border-strong); border-radius: 7px; background: var(--surface); color: var(--text-strong); font: inherit; font-size: 13px; }
.catalogue-panel button:disabled { opacity: .6; }
.catalogue-panel :is(select, input, button):focus-visible { outline: 2px solid var(--accent-deep); outline-offset: 2px; }
.catalogue-list { display: grid; gap: 5px; padding: 0; margin: 0; list-style: none; }
.catalogue-matches { max-height: 200px; overflow-y: auto; }
.catalogue-list button { display: grid; gap: 2px; width: 100%; min-height: 39px; align-content: center; padding: 5px 8px; border: 1px solid var(--border-strong); border-radius: 7px; text-align: start; text-decoration: none; overflow-wrap: anywhere; }
.catalogue-list button[aria-pressed='true'] { border-color: var(--accent-deep); background: var(--accent-soft); color: var(--accent-deep); }
.catalogue-list small { color: var(--text-muted); font-size: 11px; }
</style>
