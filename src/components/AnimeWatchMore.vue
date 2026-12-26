<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from "vue";
import type { AnimeOnlineCandidate, AnimeOnlineSource, AnimeOnlineSourceInput, AnimeOnlineSourceKind } from "@/domain/anime-online";
import { parseAnimeOnlineUrl, savedAnimeOnlineCandidates, searchPublicAnimeVideos } from "@/infrastructure/video/anime-online-sources";
import AnimeFlowCatalogue from "./AnimeFlowCatalogue.vue";

const props = defineProps<{
  mediaId: string;
  title: string;
  episode?: number;
  seriesNumber?: number;
  sources: readonly AnimeOnlineSource[];
  selected?: AnimeOnlineSource;
  busy?: boolean;
  readable: boolean;
  error?: string;
}>();
const emit = defineEmits<{ save: [source: AnimeOnlineSourceInput]; remove: [source: AnimeOnlineSource] }>();
type Section = "address" | "catalogue" | "public" | "saved";
const dialog = ref<HTMLDialogElement>();
const addressField = ref<HTMLInputElement>();
const section = ref<Section>();
const disabled = computed(() => props.busy || !props.readable);
const formatNames = { direct: "直链视频", hls: "HLS", embed: "B 站公开投稿" } satisfies Record<AnimeOnlineSourceKind, string>;

const address = ref("");
const label = ref("");
const format = ref<"" | "direct" | "hls">("");
const verified = ref(false);
const addressError = ref("");
const parsedAddress = computed(() => parseAnimeOnlineUrl(address.value, format.value || undefined));
const canConfirmAddress = computed(() => props.episode !== undefined && !!parsedAddress.value && parsedAddress.value.kind !== "embed");
watch([address, format], () => { addressError.value = ""; });

const query = ref("");
const publicResults = ref<AnimeOnlineCandidate[]>([]);
const searching = ref(false);
const searched = ref(false);
const searchError = ref("");
let searchRequest: AbortController | undefined;
const linkedError = ref("");
const linkedResources = ref<AnimeOnlineCandidate[]>([]);
let linkedRequest: AbortController | undefined;
const availableResults = computed(() => {
  const saved = new Set(props.sources.map((source) => source.url));
  return publicResults.value.filter((candidate) => !saved.has(candidate.url));
});
const availableLinked = computed(() => linkedResources.value.filter(({ url }) => !props.sources.some((source) => source.url === url)));

function cancelSearch(): void {
  if (searchRequest) searched.value = false;
  searchRequest?.abort();
  searchRequest = undefined;
  searching.value = false;
}

function resetSession(): void {
  cancelSearch();
  linkedRequest?.abort();
  linkedResources.value = [];
  linkedError.value = "";
  section.value = undefined;
  address.value = "";
  label.value = "";
  format.value = "";
  verified.value = false;
  addressError.value = "";
  query.value = props.title;
  searched.value = false;
  searchError.value = "";
  publicResults.value = [];
}

function changeSection(next?: Section): void {
  if (section.value === "public" && next !== "public") cancelSearch();
  if (section.value === "saved" && next !== "saved") linkedRequest?.abort();
  section.value = next;
  if (next === "address") void nextTick(() => addressField.value?.focus());
  if (next === "saved") void readLinkedResources();
}

function toggleSection(next: Section): void {
  changeSection(section.value === next ? undefined : next);
}

function open(mode?: "address" | "catalogue"): void {
  const element = dialog.value;
  if (!element) return;
  if (!element.open) {
    resetSession();
    element.showModal();
  }
  if (mode) changeSection(mode);
}

function close(): void {
  if (dialog.value?.open) dialog.value.close();
  resetSession();
}

function onClose(): void {
  if (!dialog.value?.open) resetSession();
}

function saveAddress(): void {
  if (disabled.value) return;
  const parsed = parsedAddress.value;
  if (!parsed) {
    addressError.value = "请输入 HTTPS 视频地址、HLS 播放列表或 B 站 BV 号。没有文件扩展名时可以手动选择格式。";
    addressField.value?.focus();
    return;
  }
  emit("save", { url: parsed.url, label: label.value, kind: parsed.kind, verifiedEpisode: canConfirmAddress.value && verified.value });
}

async function searchPublic(): Promise<void> {
  const keyword = query.value.trim();
  if (!keyword) return;
  cancelSearch();
  const request = new AbortController();
  searchRequest = request;
  searched.value = true;
  searching.value = true;
  publicResults.value = [];
  searchError.value = "";
  try {
    const results = await searchPublicAnimeVideos(keyword, request.signal);
    if (searchRequest === request && !request.signal.aborted) publicResults.value = results;
  } catch {
    if (searchRequest === request && !request.signal.aborted) searchError.value = "公开投稿搜索暂时不可用。可在「添加地址」中粘贴 BV 号或投稿链接。";
  } finally {
    if (searchRequest === request) {
      searchRequest = undefined;
      searching.value = false;
    }
  }
}

function confirmSource(source: AnimeOnlineSource): void {
  emit("save", { url: source.url, label: source.label, kind: source.kind, verifiedEpisode: true });
}

async function readLinkedResources(): Promise<void> {
  linkedRequest?.abort();
  const request = new AbortController();
  linkedRequest = request;
  linkedError.value = "";
  try {
    const resources = await savedAnimeOnlineCandidates(props.mediaId, props.episode, request.signal);
    if (!request.signal.aborted) linkedResources.value = resources;
  } catch {
    if (!request.signal.aborted) linkedError.value = "暂时无法读取关联资源。";
  }
}

watch([() => props.mediaId, () => props.episode], close, { flush: "sync" });
onBeforeUnmount(() => { cancelSearch(); linkedRequest?.abort(); });
defineExpose({ open, close });
</script>

<template>
  <dialog ref="dialog" class="watch-more" aria-labelledby="watch-more-title" @close="onClose" @cancel="cancelSearch" @click.self="close">
    <header class="watch-more-heading">
      <h2 id="watch-more-title">更多播放选项</h2>
      <button class="ghost-button" type="button" @click="close">关闭</button>
    </header>
    <div class="watch-more-body">
      <p v-if="error" class="more-error" role="alert">{{ error }}</p>
      <p v-else-if="!readable" class="more-error" role="status">当前无法读取已保存的线路。</p>

      <details :open="section === 'address'">
        <summary @click.prevent="toggleSection('address')">添加地址</summary>
        <form v-if="section === 'address'" class="more-content more-form" @submit.prevent="saveAddress">
          <label>播放地址
            <input ref="addressField" v-model.trim="address" type="text" required maxlength="4096" placeholder="HTTPS 地址或 BV 号"
              :aria-invalid="addressError ? true : undefined" :aria-describedby="addressError ? 'watch-more-address-error' : undefined" />
          </label>
          <p v-if="addressError" id="watch-more-address-error" class="more-error" role="alert">{{ addressError }}</p>
          <div class="more-fields">
            <label>线路名称<input v-model.trim="label" maxlength="120" placeholder="可留空" /></label>
            <label>播放格式
              <select v-model="format"><option value="">自动识别</option><option value="direct">MP4 / WebM</option><option value="hls">HLS</option></select>
            </label>
          </div>
          <label v-if="canConfirmAddress" class="more-confirm">
            <input v-model="verified" type="checkbox" /> <span>确认为本集正片，播放到 90% 时标为已看</span>
          </label>
          <button class="primary-button more-submit" type="submit" :disabled="disabled || !address">保存并打开线路</button>
        </form>
      </details>

      <details :open="section === 'catalogue'">
        <summary @click.prevent="toggleSection('catalogue')">手动找源</summary>
        <div v-if="section === 'catalogue'" class="more-content more-catalogue">
          <AnimeFlowCatalogue :title="title" :episode="episode" :series-number="seriesNumber" :saving="disabled" @play="emit('save', $event)" />
        </div>
      </details>

      <details :open="section === 'public'">
        <summary @click.prevent="toggleSection('public')">B 站搜索</summary>
        <section v-if="section === 'public'" class="more-content more-form" aria-label="B 站搜索">
          <form class="more-search" @submit.prevent="searchPublic">
            <label>搜索 B 站公开投稿
              <input v-model.trim="query" type="search" maxlength="160" />
            </label>
            <button class="ghost-button" type="submit" :disabled="searching || !query">搜索</button>
          </form>
          <p v-if="searching" role="status">正在搜索公开投稿…</p>
          <p v-else-if="searchError" class="more-error" role="status">{{ searchError }}</p>
          <ul v-else-if="availableResults.length" class="more-list" aria-label="公开投稿结果">
            <li v-for="candidate in availableResults" :key="candidate.id">
              <button class="ghost-button more-result" type="button" :disabled="disabled" @click="emit('save', candidate)">
                <strong>{{ candidate.label }}</strong>
                <small>{{ [candidate.uploader, candidate.durationLabel].filter(Boolean).join(' · ') }}</small>
                <small v-if="candidate.warnings.length">{{ candidate.warnings.join(' ') }}</small>
              </button>
            </li>
          </ul>
          <p v-else-if="searched">没有新的可播放投稿。</p>
        </section>
      </details>

      <details :open="section === 'saved'">
        <summary @click.prevent="toggleSection('saved')">已保存线路 <small v-if="sources.length">{{ sources.length }}</small></summary>
        <div v-if="section === 'saved'" class="more-content">
          <p v-if="!sources.length">本集还没有已保存的线路。</p>
          <ul v-else class="more-list more-saved" aria-label="本集已保存的线路">
            <li v-for="source in sources" :key="source.id">
              <div>
                <strong>{{ source.label }}</strong>
                <small>{{ formatNames[source.kind] }}<template v-if="source.id === selected?.id"> · 当前</template><template v-if="source.verifiedEpisode"> · 已确认正片</template></small>
              </div>
              <div class="more-line-actions">
                <button v-if="episode !== undefined && source.id === selected?.id && source.kind !== 'embed' && !source.verifiedEpisode" class="ghost-button"
                  type="button" :disabled="disabled" @click="confirmSource(source)">确认为本集正片</button>
                <button class="ghost-button" type="button" :disabled="disabled" :aria-label="'移除线路 ' + source.label" @click="emit('remove', source)">移除</button>
              </div>
            </li>
          </ul>
          <p v-if="linkedError" class="more-error" role="status">{{ linkedError }}</p>
          <ul v-if="availableLinked.length" class="more-list" aria-label="作品关联资源">
            <li v-for="candidate in availableLinked" :key="candidate.id">
              <button class="ghost-button more-result" type="button" :disabled="disabled" @click="emit('save', candidate)">
                <strong>{{ candidate.label }}</strong>
                <small>{{ candidate.warnings.join(' ') || '作品关联资源' }}</small>
              </button>
            </li>
          </ul>
        </div>
      </details>
    </div>
  </dialog>
</template>

<style scoped>
.watch-more {
  width: min(510px, calc(100% - 20px));
  max-height: 88vh;
  max-height: min(670px, calc(100dvh - 22px));
  padding: 0;
  border: 1px solid var(--border-strong);
  border-radius: 13px;
  background: var(--surface);
  color: var(--text);
  box-shadow: var(--shadow-lift);
  overscroll-behavior: contain;
}
.watch-more::backdrop { background: var(--scrim); }
.watch-more-heading { position: sticky; top: 0; z-index: 1; display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 9px 12px; border-bottom: 1px solid var(--border); background: var(--surface); }
.watch-more-heading h2 { margin: 0; color: var(--text-strong); font-size: 17px; }
.watch-more-body, .more-list { display: grid; gap: 7px; padding: 10px 12px 12px; }
.watch-more details { border: 1px solid var(--border); border-radius: 8px; background: var(--surface-2); }
.watch-more summary { display: flex; align-items: center; gap: 6px; min-height: 44px; padding: 6px 10px; cursor: pointer; color: var(--text-strong); font-size: 14px; font-weight: 650; list-style: none; }
.watch-more summary::-webkit-details-marker { display: none; }
.watch-more summary::after { content: ""; border: solid currentColor; border-width: 0 1px 1px 0; width: 6px; height: 6px; margin: 0 2px 3px auto; transform: rotate(45deg); }
.watch-more details[open] > summary::after { margin-bottom: 0; transform: rotate(225deg); }
.watch-more summary small { color: var(--text-muted); font-variant-numeric: tabular-nums; }
.watch-more :is(button, summary):focus-visible { outline-offset: 1px; }
.watch-more button { min-height: 44px; padding: 5px 8px; white-space: nowrap; }
.more-content { padding: 9px 10px 10px; border-top: 1px solid var(--border); }
.more-form { display: grid; gap: 8px; }
.more-fields { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); gap: 7px; }
.more-form input:not([type="checkbox"]), .more-form select { min-height: 44px; min-width: 0; padding: 5px 7px; background: var(--surface); }
.more-form label, .more-content p, .more-list small { color: var(--text-muted); font-size: 13px; }
.more-content p { margin: 0; line-height: 1.5; }
.more-content .more-error, .watch-more-body > .more-error { color: var(--red); overflow-wrap: anywhere; }
.more-confirm { display: flex; align-items: flex-start; gap: 6px; }
.more-confirm input { width: auto; margin-inline: 0; accent-color: var(--accent-strong); }
.more-submit { justify-self: start; }
.more-search { display: grid; grid-template-columns: minmax(0, 1fr) auto; align-items: end; gap: 7px; }
.more-catalogue :deep(.catalogue-panel) { border: 0; margin: 0; padding: 0; background: transparent; }
.more-list { margin: 0; padding: 0; list-style: none; }
.more-list :is(strong, small) { display: block; overflow-wrap: anywhere; }
.more-list .more-result { display: grid; gap: 2px; width: 100%; white-space: normal; text-align: start; }
.more-saved li { display: grid; gap: 4px; padding: 7px; border: 1px solid var(--border); border-radius: 7px; background: var(--surface); font-size: 13px; }
.more-line-actions { display: flex; flex-wrap: wrap; gap: 6px; }
</style>
