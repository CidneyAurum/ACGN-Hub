<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from "vue";
import { useComicDetails } from "@/application/comic-details";
import { useRouter } from "vue-router";
import type { ResourceItem } from "@/domain/resource";
import type { MangaChapterDescriptor } from "@/domain/manga";
import { chapterLabel, comicKey, comicLocation, comicSequence, imageFilters, type ComicPosition } from "@/domain/comic-reader";
import { useSourceConfigStore } from "@/stores/source-config";
import { useComicReader } from "@/stores/comic-reader";
import { comicConfig, comicPages, onlineImage, type ComicBook, type PageImage } from "@/infrastructure/manga/comic-pages";
import { comicError } from "@/infrastructure/manga/comic-catalogue";
import ComicNotes from "./ComicNotes.vue";
import ComicCompare from "./ComicCompare.vue";

const props = defineProps<{ initial: ComicBook; chapter: ResourceItem; start?: number; download?: (item: ResourceItem) => void }>();
const emit = defineEmits<{ close: [] }>();
const router = useRouter();
const openDetails = useComicDetails();
async function details(target: ComicBook) {
  try {
    await openDetails(target, () => compare.value || target === book.value);
    modal.value?.close();
  } catch (cause) { compare.value = false; error.value = comicError(cause); }
}
const store = useComicReader();
const sources = useSourceConfigStore();
const modal = ref<HTMLDialogElement>();
const stage = ref<HTMLElement>();
const book = shallowRef(props.initial);
const current = shallowRef(props.chapter);
const descriptor = shallowRef<MangaChapterDescriptor>();
const image = shallowRef<PageImage>();
const page = ref(props.start || 1);
const pageCount = computed(() => descriptor.value?.imageUrls.length || 0);
const error = ref(""), message = ref(""), busy = ref(false);
const compare = ref(false), notes = ref(false), fitWidth = ref(false), reverse = ref(false);
const favorite = computed(() => store.state.favorites.some((w) => comicKey(w) === comicKey(book.value.work)));
const position = computed<ComicPosition>(() => ({
  work: book.value.work, chapter: chapterLabel(current.value), resourceId: current.value.id, page: page.value,
}));
const sequence = computed(() => comicSequence(book.value.chapters, current.value));
const index = computed(() => sequence.value.findIndex((r) => r.id === current.value.id));
const isInitial = computed(() => comicKey(book.value.work) === comicKey(props.initial.work));
let controller = new AbortController();
let retry = () => {};
let touch: number | undefined;

function toggleFavorite() {
  const rest = store.state.favorites.filter((w) => comicKey(w) !== comicKey(book.value.work));
  store.save({ favorites: favorite.value ? rest : [book.value.work, ...rest] });
}
function configValid(target: ComicBook) {
  try { comicConfig(sources.enabledConfigs, target.work); return true; }
  catch { return false; }
}
watch(() => configValid(book.value), (valid) => {
  if (!valid) { controller.abort(); image.value?.release(); image.value = undefined; descriptor.value = undefined;
    busy.value = false; error.value = "来源已停用或更改，请重新选择。"; }
});

async function open(target: ComicBook, chapter: ResourceItem, requested: number, refresh = false) {
  compare.value = false;
  controller.abort();
  controller = new AbortController();
  const signal = controller.signal;
  error.value = ""; message.value = ""; busy.value = true;
  retry = () => { void open(target, chapter, requested, true); };
  try {
    const config = comicConfig(sources.enabledConfigs, target.work);
    const same = comicKey(book.value.work) === comicKey(target.work) && chapter.id === current.value.id;
    const pages = same && !refresh && descriptor.value ? descriptor.value : await comicPages(sources.enabledConfigs, target.work, chapter);
    if (signal.aborted) return;
    if (comicConfig(sources.enabledConfigs, target.work).connectionRevision !== config.connectionRevision) throw new Error("来源已变更，请重新打开。");
    const start = Math.min(Math.max(1, Math.floor(requested || 1)), pages.imageUrls.length);
    const loaded = await onlineImage(pages, start, signal);
    if (signal.aborted || !configValid(target)) { loaded.release(); return; }
    if (!same && favorite.value && comicKey(book.value.work) !== comicKey(target.work)) {
      const rest = store.state.favorites.filter((w) => ![comicKey(book.value.work), comicKey(target.work)].includes(comicKey(w)));
      store.save({ favorites: [target.work, ...rest] });
    }
    image.value?.release();
    book.value = target; current.value = chapter; descriptor.value = pages; page.value = start; image.value = loaded;
    stage.value?.scrollTo(0, 0);
    if (start !== requested) message.value = "此版本只有 " + pages.imageUrls.length + " 页，已调整到第 " + start + " 页。";
    store.remember(position.value);
  } catch (cause) {
    if (!signal.aborted) error.value = comicError(cause);
  } finally { if (!signal.aborted) busy.value = false; }
}
function select(event: Event) {
  const select = event.target as HTMLSelectElement;
  const target = book.value.chapters.find((r) => r.id === select.value);
  select.value = current.value.id;
  if (target) void open(book.value, target, 1);
}
function change(delta: number) {
  if (busy.value || notes.value || compare.value) return;
  const next = page.value + delta;
  if (next > pageCount.value && delta > 0) return adjacent(1);
  if (next >= 1 && next <= pageCount.value) void open(book.value, current.value, next);
}
function adjacent(delta: number) {
  const item = sequence.value[index.value + delta];
  if (item) void open(book.value, item, 1);
}
function keydown(event: KeyboardEvent) {
  if (event.target instanceof HTMLInputElement || event.target instanceof HTMLSelectElement || event.altKey || event.ctrlKey || event.metaKey) return;
  if (["ArrowRight","ArrowLeft","PageDown","PageUp"].includes(event.key)) {
    event.preventDefault();
    change(event.key.startsWith("Arrow") ? (event.key === "ArrowRight" !== reverse.value ? 1 : -1) : event.key === "PageDown" ? 1 : -1);
  }
}
function swipe(event: TouchEvent) {
  if (touch === undefined) return;
  const dx = event.changedTouches[0].clientX - touch;
  if (Math.abs(dx) > 64) change(dx < 0 !== reverse.value ? 1 : -1);
  touch = undefined;
}
function local(id: string) {
  modal.value?.close();
  void router.push("/viewer/local/" + encodeURIComponent(id));
}
onMounted(() => {
  modal.value?.showModal();
  const last = store.state.history.find((h) => comicKey(h.work) === comicKey(props.initial.work) && h.resourceId === props.chapter.id);
  void open(props.initial, props.chapter, props.start ?? last?.page ?? 1);
});
onBeforeUnmount(() => { controller.abort(); image.value?.release(); });
</script>
<template>
  <dialog ref="modal" class="online-comic" aria-label="在线漫画阅读器" @close="emit('close')" @keydown="keydown">
    <header>
      <button @click="modal?.close()">← 返回</button>
      <strong>{{ book.work.title }} <small>{{ book.work.source }}</small></strong>
      <button :aria-pressed="favorite" @click="toggleFavorite">{{ favorite ? "已收藏" : "收藏此版" }}</button>
      <button :disabled="busy" @click="compare = true">画质对比 / 换源</button>
      <button @click="notes = true">私人笔记</button>
      <button v-if="!download || !isInitial" @click="details(book)">详情与下载</button>
      <button v-if="download && isInitial" :disabled="busy" @click="download(current); modal?.close()">下载本话</button>
    </header>
    <main ref="stage" :aria-busy="busy" @touchstart.passive="touch = $event.touches.length === 1 ? $event.touches[0].clientX : undefined" @touchend.passive="swipe">
      <img v-if="image" :style="{ filter: store.filter }" :class="{ wide: fitWidth }" :src="image.url" :alt="chapterLabel(current) + ' 第 ' + page + ' 页'" draggable="false" />
      <div v-if="busy" class="status" role="status">正在读取漫画…</div>
      <div v-else-if="error" class="status" role="alert">{{ error }} <button @click="retry()">重试</button></div>
      <div v-else-if="store.error || message" class="status" role="status">{{ store.error || message }}</div>
    </main>
    <footer>
      <button :disabled="busy || index <= 0" @click="adjacent(-1)">上一章</button>
      <select aria-label="在线章节" :value="current.id" :disabled="busy" @change="select"><option v-for="c in book.chapters" :key="c.id" :value="c.id">{{ chapterLabel(c) }}</option></select>
      <button :disabled="busy || index >= sequence.length - 1" @click="adjacent(1)">下一章</button>
      <div class="paging"><button :disabled="busy || page <= 1" @click="change(-1)">上一页</button>
        <input aria-label="在线页码" :value="page" min="1" :max="pageCount || 1" type="number" :disabled="busy || !pageCount" @change="open(book, current, Number(($event.target as HTMLInputElement).value))" />
        <span>/ {{ pageCount || '…' }}</span>
        <button :disabled="busy || !image || page === pageCount && index === sequence.length - 1" @click="change(1)">{{ image && page === pageCount && index < sequence.length - 1 ? "接读下一章" : "下一页" }}</button>
      </div>
      <select aria-label="画面增强" :value="store.state.filter" @change="store.save({ filter: ($event.target as HTMLSelectElement).value as keyof typeof imageFilters })">
        <option v-for="(_, name) in imageFilters" :key="name">{{ name }}</option>
      </select>
      <button @click="fitWidth = !fitWidth">{{ fitWidth ? "适合高度" : "适合宽度" }}</button>
      <button :aria-pressed="reverse" @click="reverse = !reverse">{{ reverse ? '右翻左' : '左翻右' }}</button>
    </footer>
    <ComicCompare v-if="compare" :book="book" :current="current" :page="page" @close="compare = false" @switch="open" @local="local" @details="details" />
    <ComicNotes v-if="notes" :location="comicLocation(position)" @close="notes = false" />
  </dialog>
</template>
<style scoped>
.online-comic { position:fixed; inset:0; width:100%; height:100%; max-width:none; max-height:none; margin:0; padding:0; border:0; background:var(--surface); color:var(--text); overflow:hidden }
.online-comic[open] { display:flex; flex-direction:column }
header,footer,.paging { display:flex; gap:7px; flex-wrap:wrap; align-items:center }
header,footer { padding:10px 16px }
strong { margin-right:auto; max-width:48vw; text-overflow:ellipsis; white-space:nowrap; overflow:hidden }
small { color:var(--text-muted) }
main { background:#16151c; overflow:auto; flex:1; min-height:0; display:flex; flex-direction:column; align-items:center; position:relative; overscroll-behavior:contain }
main img { display:block; max-width:100%; height:100%; object-fit:contain; flex:none }
main img.wide { width:min(100%,1280px); height:auto }
.status { position:fixed; top:40%; padding:14px 20px; border-radius:14px; max-width:min(95vw,470px); background:var(--surface); box-shadow:0 4px 24px #0004 }
footer { justify-content:center }
.paging { margin:0 auto }
input,select { max-width:185px; border-radius:9px; padding:8px; font:inherit; color:var(--text); background:var(--surface-2); border:1px solid var(--border) }
input { width:66px }
select { width:auto }
button[aria-pressed=true] { color:var(--accent-deep); background:var(--accent-soft) }
@media (max-width:700px) {
  header,footer { padding:6px; gap:4px }
  header button,footer button,select { padding:6px; font-size:.78rem; min-height:34px }
  strong { max-width:68vw; flex:1 1 65% }
  .paging { width:100%; order:-1; justify-content:center }
  select { max-width:36vw }
}
</style>
