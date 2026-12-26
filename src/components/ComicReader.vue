<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from "vue";
import { useComicRequests } from "@/application/comic-requests";
import { useComicDetails } from "@/application/comic-details";
import { useRouter } from "vue-router";
import { onBackButtonPress } from "@tauri-apps/api/app";
import { isAndroidRuntime } from "@/shared/runtime";
import type { ResourceItem } from "@/domain/resource";
import type { MangaReaderChapter } from "@/domain/manga";
import { chapterLabel, chapterLanguage, compactChapter, isChineseChapter, comicKey, comicLocation, comicSequence, imageFilters, type ComicPosition } from "@/domain/comic-reader";
import { useSourceConfigStore } from "@/stores/source-config";
import { useComicReader } from "@/stores/comic-reader";
import { comicConfig, type ComicBook, type PageImage } from "@/infrastructure/manga/comic-pages";
import { comicError } from "@/infrastructure/manga/comic-catalogue";
import AppIcon from "./AppIcon.vue";
import ComicStrip from "./ComicStrip.vue";
import ComicNotes from "./ComicNotes.vue";
import ComicCompare from "./ComicCompare.vue";

const props = defineProps<{ initial: ComicBook; chapter: ResourceItem; start?: number; download?: (item: ResourceItem) => void }>();
const emit = defineEmits<{ close: []; switched: [book: ComicBook] }>();
const router = useRouter();
const openDetails = useComicDetails();
const requests = useComicRequests();
async function details(target: ComicBook) {
  try {
    await openDetails(target, () => compare.value || target === book.value);
    modal.value?.close();
  } catch (cause) { compare.value = false; retry.value = () => { void details(target); }; error.value = comicError(cause); }
}
const store = useComicReader();
const sources = useSourceConfigStore();
const modal = ref<HTMLDialogElement>();
const stage = ref<HTMLElement>();
const strip = ref<InstanceType<typeof ComicStrip>>();
const chapterGeneration = ref(0);
const continuous = computed(() => store.state.readingMode !== "single");
const book = shallowRef(props.initial);
const current = shallowRef(props.chapter);
const descriptor = shallowRef<MangaReaderChapter>();
const image = shallowRef<PageImage>();
const page = ref(props.start || 1);
const pageCount = computed(() => descriptor.value?.pageCount || 0);
const error = ref(""), message = ref(""), busy = ref(false);
const compare = ref(false), notes = ref(false), chineseOnly = ref(false);
const language = computed(() => chapterLanguage(current.value));
const foreign = computed(() => !!language.value && !isChineseChapter(current.value));
function showCompare(chinese = false) {
  options.value = false;
  chineseOnly.value = chinese;
  compare.value = true;
}
const fitWidth = computed({ get: () => store.state.fitWidth ?? false, set: (value: boolean) => { store.save({ fitWidth: value }); } });
const reverse = computed({ get: () => store.state.reverse ?? false, set: (value: boolean) => { store.save({ reverse: value }); } });
const favorite = computed(() => store.state.favorites.some((w) => comicKey(w) === comicKey(book.value.work)));
const position = computed<ComicPosition>(() => ({
  work: book.value.work, chapter: chapterLabel(current.value), resourceId: current.value.id, page: page.value,
}));
const sequence = computed(() => comicSequence(book.value.chapters, current.value));
const index = computed(() => sequence.value.findIndex((r) => r.id === current.value.id));
const isInitial = computed(() => comicKey(book.value.work) === comicKey(props.initial.work));
let controller = new AbortController();
const retry = shallowRef<() => void>();
let messageTimer: ReturnType<typeof setTimeout> | undefined;
let touch: { x: number; y: number } | undefined;
const focus = ref(false);
const options = ref(false);
const previewPage = ref<number>();
// An unloaded (or broken) placeholder may be under the reading line. Show
// its number in the controls, but never attach progress or notes to it.
const stripPage = ref<number>();
const currentNumber = computed(() => stripPage.value ?? page.value);
const displayPage = computed(() => previewPage.value ?? currentNumber.value);
const readable = computed(() => !busy.value && !!image.value && currentNumber.value === page.value);
const pagePercent = computed(() => pageCount.value > 1 ? (displayPage.value - 1) / (pageCount.value - 1) * 100 : 0);
const lastPage = computed(() => currentNumber.value >= pageCount.value && index.value === sequence.value.length - 1);

watch(continuous, () => {
  stripPage.value = undefined;
  previewPage.value = undefined;
  stage.value?.scrollTo(0, 0);
});
function setMode(mode: "continuous" | "single") {
  if (busy.value) return;
  store.save({ readingMode: mode });
  options.value = false;
  stage.value?.focus({ preventScroll: true });
}
function onStripView(number: number, loaded?: PageImage) {
  stripPage.value = number;
  if (!loaded || loaded === image.value) return;
  // The strip owns neighbouring images and transfers the visible one back to this reader.
  image.value = loaded;
  page.value = number;
  store.remember(position.value);
}
function goToPage(number: number) {
  if (strip.value) {
    dismissError();
    strip.value.goTo(number);
  } else if (number !== page.value) void open(book.value, current.value, number);
}

function toggleFocus() {
  options.value = false;
  focus.value = !focus.value;
  stage.value?.focus({ preventScroll: true });
}
function escape(event: Event) {
  if (!options.value && !focus.value) return;
  event.preventDefault();
  if (options.value) options.value = false;
  else toggleFocus();
}
function tap(event: MouseEvent) {
  if (options.value) { options.value = false; return; }
  if (!image.value || busy.value || !stage.value) return;
  const x = event.clientX / stage.value.clientWidth;
  if (x < .25 || x > .75) change((x < .25) !== reverse.value ? -1 : 1);
  else toggleFocus();
}
function notify(messageText: string) {
  clearTimeout(messageTimer);
  message.value = messageText;
  messageTimer = setTimeout(() => { message.value = ""; }, 3200);
}
function jump(event: Event) {
  const field = event.target as HTMLInputElement;
  const number = field.valueAsNumber;
  field.value = String(currentNumber.value);
  previewPage.value = undefined;
  if (!Number.isInteger(number) || number < 1 || number > pageCount.value) {
    notify("请输入 1 到 " + pageCount.value + " 之间的整数页码");
    return;
  }
  goToPage(number);
}
function toggleFavorite() {
  store.setFavorite(book.value.work, !favorite.value);
}
function cancelLoading() {
  controller.abort();
  busy.value = false;
  if (image.value) notify("已取消加载，保留当前页");
  else error.value = "已取消加载";
}
function dismissError() {
  error.value = "";
  retry.value = undefined;
  stage.value?.focus({ preventScroll: true });
}
function closeReader() {
  controller.abort();
  emit("close");
}
function configValid(target: ComicBook) {
  try { comicConfig(sources.enabledConfigs, target.work); return true; }
  catch { return false; }
}
watch(() => configValid(book.value), (valid) => {
  if (!valid) { controller.abort(); stripPage.value = undefined; image.value?.release(); image.value = undefined; descriptor.value = undefined;
    busy.value = false; retry.value = undefined; compare.value = false; error.value = "漫画来源配置已更改，请重新选择。"; }
});

async function open(target: ComicBook, chapter: ResourceItem, requested: number, refresh = false) {
  compare.value = false;
  options.value = false; previewPage.value = undefined;
  controller.abort();
  controller = new AbortController();
  const signal = controller.signal;
  error.value = ""; message.value = ""; busy.value = true;
  retry.value = () => { void open(target, chapter, requested, true); };
  try {
    const config = comicConfig(sources.enabledConfigs, target.work);
    const same = comicKey(book.value.work) === comicKey(target.work) && chapter.id === current.value.id;
    const pages = same && !refresh && descriptor.value ? descriptor.value : await requests.chapter(target.work, chapter, signal);
    if (signal.aborted) return;
    if (comicConfig(sources.enabledConfigs, target.work).connectionRevision !== config.connectionRevision) throw new Error("来源已变更，请重新打开。");
    const start = Math.min(Math.max(1, Math.floor(requested || 1)), pages.pageCount);
    const loaded = await requests.image(target.work, pages, start, signal);
    if (signal.aborted) { loaded.release(); return; }
    if (!configValid(target) || comicConfig(sources.enabledConfigs, target.work).connectionRevision !== config.connectionRevision) {
      loaded.release();
      throw new Error("目标来源已变更，未切换版本。");
    }
    const previous = book.value.work;
    image.value?.release();
    chapterGeneration.value++;
    stripPage.value = undefined;
    book.value = target; current.value = chapter; descriptor.value = pages; page.value = start; image.value = loaded;
    stage.value?.scrollTo(0, 0);
    if (start !== requested) notify("此版本只有 " + pages.pageCount + " 页，已调整到第 " + start + " 页。");
    store.remember(position.value, previous);
    if (comicKey(previous) !== comicKey(target.work)) emit("switched", target);
    retry.value = undefined;
  } catch (cause) {
    if (!signal.aborted) error.value = comicError(cause);
  } finally { if (!signal.aborted) busy.value = false; }
}
function select(event: Event) {
  const select = event.target as HTMLSelectElement;
  const target = book.value.chapters.find((r) => r.id === select.value);
  select.value = current.value.id;
  if (target && target.id !== current.value.id) void open(book.value, target, 1);
}
function change(delta: number) {
  if (busy.value || notes.value || compare.value || !image.value) return;
  const next = currentNumber.value + delta;
  if (next > pageCount.value && delta > 0) return adjacent(1);
  if (next >= 1 && next <= pageCount.value) goToPage(next);
}
function adjacent(delta: number) {
  const item = sequence.value[index.value + delta];
  if (item) void open(book.value, item, 1);
}
function keydown(event: KeyboardEvent) {
  // Some WebViews send a non-cancelable dialog cancel event on a second Escape.
  if (event.key === "Escape" && (options.value || focus.value)) {
    escape(event);
    return;
  }
  if (event.target instanceof HTMLInputElement || event.target instanceof HTMLSelectElement || event.altKey || event.ctrlKey || event.metaKey) return;
  if (strip.value && !busy.value && stage.value) {
    if (event.key === "Home" || event.key === "End") {
      event.preventDefault();
      goToPage(event.key === "Home" ? 1 : pageCount.value);
      return;
    }
    if (["ArrowUp", "ArrowDown", "PageUp", "PageDown"].includes(event.key)) {
      event.preventDefault();
      const delta = event.key.startsWith("Page") ? stage.value.clientHeight * .85 : 70;
      stage.value.scrollBy(0, event.key.endsWith("Up") ? -delta : delta);
      return;
    }
  }
  if (["ArrowRight","ArrowLeft","PageDown","PageUp"].includes(event.key)) {
    event.preventDefault();
    change(event.key.startsWith("Arrow") ? (event.key === "ArrowRight" !== reverse.value ? 1 : -1) : event.key === "PageDown" ? 1 : -1);
  }
}
function swipe(event: TouchEvent) {
  if (continuous.value || touch === undefined || event.touches.length || event.changedTouches.length !== 1) return;
  const dx = event.changedTouches[0].clientX - touch.x;
  const dy = event.changedTouches[0].clientY - touch.y;
  if (Math.abs(dx) > 64 && Math.abs(dx) > Math.abs(dy) * 1.4) change(dx < 0 !== reverse.value ? 1 : -1);
  touch = undefined;
}
function local(id: string) {
  modal.value?.close();
  void router.push("/viewer/local/" + encodeURIComponent(id));
}
let backListener: Awaited<ReturnType<typeof onBackButtonPress>> | undefined;
onMounted(() => {
  modal.value?.showModal();
  if (isAndroidRuntime()) {
    void onBackButtonPress(() => {
      const dialog = modal.value?.querySelector<HTMLDialogElement>("dialog[open]") ?? modal.value;
      if (dialog?.open && dialog.dispatchEvent(new Event("cancel", { cancelable: true }))) dialog.close();
    }).then((listener) => {
      if (modal.value?.open) backListener = listener;
      else void listener.unregister();
    }).catch(() => { /* The toolbar back button stays available. */ });
  }
  const last = store.state.history.find((h) => comicKey(h.work) === comicKey(props.initial.work) && h.resourceId === props.chapter.id);
  void open(props.initial, props.chapter, props.start ?? last?.page ?? 1);
});
onBeforeUnmount(() => { void backListener?.unregister(); clearTimeout(messageTimer); controller.abort(); image.value?.release(); });
</script>
<template>
  <dialog ref="modal" class="online-comic" :class="{ focused: focus }" aria-label="在线漫画阅读器"
    @close="closeReader" @cancel="escape" @keydown="keydown">
    <header v-show="!focus" class="reader-top">
      <button aria-label="返回" title="返回" class="reader-back" @click="modal?.close()"><AppIcon name="back" /></button>
      <div class="reader-title">
        <strong :title="book.work.title">{{ book.work.title }}</strong>
        <small :title="chapterLabel(current)">{{ language ? language + " · " : "" }}{{ compactChapter(current) }} · {{ book.work.source }}</small>
      </div>
      <nav aria-label="漫画工具" @click="options = false">
        <button v-if="foreign" class="find-chinese" :disabled="busy" title="查找中文版" aria-label="查找中文版" @click="showCompare(true)">找中文</button>
        <button class="reader-mode" :disabled="busy" :aria-label="continuous ? '切换到单页翻页' : '切换到连续滚动'"
          :title="continuous ? '切换到单页翻页' : '切换到连续滚动'" @click="setMode(continuous ? 'single' : 'continuous')">
          <AppIcon :name="continuous ? 'list' : 'manga'" :size="17" />
          <span>{{ continuous ? "连续滚动" : "单页翻页" }}</span>
        </button>
        <button :aria-pressed="favorite" :title="favorite ? '取消收藏' : '收藏此版'" :aria-label="favorite ? '已收藏' : '收藏此版'" @click="toggleFavorite">
          <AppIcon name="bookmark" :size="18" /><span>{{ favorite ? "已收藏" : "收藏此版" }}</span>
        </button>
        <button title="画质对比 / 换源" aria-label="画质对比 / 换源" :disabled="busy || (!!image && !readable)" @click="showCompare()"><AppIcon name="split" :size="19" /><span>画质对比 / 换源</span></button>
        <button :disabled="!readable" title="私人笔记" aria-label="私人笔记" @click="notes = true"><AppIcon name="note" :size="18" /><span>私人笔记</span></button>
        <button v-if="!download || !isInitial" class="reader-download" aria-label="详情与下载" title="详情与下载" @click="details(book)"><AppIcon name="download" :size="18" /><span>详情与下载</span></button>
        <button v-else class="reader-download" aria-label="下载本话" title="下载本话" :disabled="busy" @click="download(current); modal?.close()"><AppIcon name="download" :size="18" /><span>下载本话</span></button>
      </nav>
    </header>
    <main ref="stage" class="comic-canvas" :class="{ scrolling: continuous }" tabindex="-1" :aria-busy="busy" aria-label="漫画画面" @click="tap"
      @touchstart.passive="touch = $event.touches.length === 1 ? { x: $event.touches[0].clientX, y: $event.touches[0].clientY } : undefined"
      @touchend.passive="swipe" @touchcancel="touch = undefined">
      <ComicStrip v-if="continuous && image && descriptor" :key="chapterGeneration" ref="strip"
        :work="book.work" :chapter="descriptor" :label="chapterLabel(current)" :start="page" :initial="image"
        :filter="store.filter" :paused="busy || compare || notes" :has-next="!!sequence[index + 1]"
        @view="onStripView" @retry="open(book, current, $event, true)" @next="adjacent(1)" />
      <img v-else-if="image" :style="{ filter: store.filter }" :class="{ wide: fitWidth }" :src="image.url" :alt="chapterLabel(current) + ' 第 ' + page + ' 页'" draggable="false" />
      <div v-if="busy" class="read-status" role="status" @click.stop>
        正在读取漫画… <button @click="cancelLoading">取消加载</button>
      </div>
      <div v-else-if="error" class="read-status" role="alert" @click.stop>
        <span>{{ error }}</span>
        <button v-if="retry" @click="retry()">重试</button>
        <button v-if="image" @click="dismissError">留在此页</button>
        <button v-else @click="focus = false; showCompare()">换源</button>
      </div>
      <div v-else-if="store.error || message" class="read-status read-hint" role="status" @click.stop>{{ store.error || message }}</div>
    </main>
    <button v-if="focus" class="exit-focus" title="显示工具栏" aria-label="显示工具栏" @click="toggleFocus">
      <AppIcon name="focus" :size="16" />{{ currentNumber }} / {{ pageCount }}
    </button>
    <footer v-show="!focus" class="reader-bottom">
      <div class="chapter-switch">
        <button aria-label="上一章" title="上一章" :disabled="busy || index <= 0" @click="adjacent(-1)"><AppIcon name="left" :size="17" /></button>
        <select aria-label="在线章节" :title="chapterLabel(current)" :value="current.id" :disabled="busy" @change="select">
          <option v-for="c in book.chapters" :key="c.id" :value="c.id">{{ c.sourceId.startsWith("mangadex:") ? chapterLanguage(c) + " · " + compactChapter(c) + " · " : "" }}{{ chapterLabel(c) }}</option>
        </select>
        <button aria-label="下一章" title="下一章" :disabled="busy || index >= sequence.length - 1" @click="adjacent(1)"><AppIcon name="right" :size="17" /></button>
      </div>
      <div class="paging">
        <button :disabled="busy || currentNumber <= 1" title="上一页" aria-label="上一页" @click="change(-1)">
          <AppIcon name="left" :size="18" /><span>上一页</span>
        </button>
        <div class="page-number">
          <input aria-label="在线页码" :value="displayPage" min="1" :max="pageCount || 1" type="number" inputmode="numeric" :disabled="busy || !pageCount" @change="jump" @keydown.enter="($event.target as HTMLInputElement).blur()" />
          <span>/ {{ pageCount || '…' }}</span>
        </div>
        <button :disabled="busy || !image || lastPage" :aria-label="image && currentNumber === pageCount && !lastPage ? '接读下一章' : '下一页'" @click="change(1)">
          <span>{{ image && currentNumber === pageCount && !lastPage ? "接读下一章" : "下一页" }}</span><AppIcon name="right" :size="18" />
        </button>
      </div>
      <div class="reader-settings">
        <select class="enhance" aria-label="画面增强" :value="store.state.filter" @change="store.save({ filter: ($event.target as HTMLSelectElement).value as keyof typeof imageFilters })">
          <option v-for="(_, name) in imageFilters" :key="name">{{ name }}</option>
        </select>
        <button aria-label="阅读设置" title="阅读设置" :aria-expanded="options" @click="options = !options"><AppIcon name="sliders" :size="19" /></button>
        <button title="隐藏工具栏" aria-label="隐藏工具栏" @click="toggleFocus"><AppIcon name="focus" :size="19" /></button>
        <section v-if="options" aria-label="漫画阅读设置" class="preferences">
          <strong>阅读设置</strong>
          <div class="mode-choice" role="group" aria-label="阅读模式">
            <button :disabled="busy" :aria-pressed="continuous" @click="setMode('continuous')">连续滚动</button>
            <button :disabled="busy" :aria-pressed="!continuous" @click="setMode('single')">单页翻页</button>
          </div>
          <label v-if="!continuous">画面大小<select v-model="fitWidth"><option :value="false">适合高度</option><option :value="true">适合宽度</option></select></label>
          <label>翻页方向<select v-model="reverse"><option :value="false">从左到右</option><option :value="true">从右到左</option></select></label>
          <small>{{ continuous ? "滚动鼠标或上下滑动，连续阅读本章。" : "点击画面两侧或左右滑动翻页。" }}点击中间隐藏或显示工具栏。</small>
        </section>
      </div>
      <input type="range" class="page-progress" aria-label="漫画阅读进度" :aria-valuetext="'第 ' + displayPage + ' 页'"
        min="1" :max="pageCount || 1" :value="displayPage" :disabled="busy || pageCount < 2"
        :style="{ '--position': pagePercent + '%' }" @input="previewPage = Number(($event.target as HTMLInputElement).value)"
        @change="jump" @pointercancel="previewPage = undefined" />
    </footer>
    <ComicCompare v-if="compare" :chinese-only="chineseOnly" :book="book" :current="current" :page="page" @close="compare = false" @switch="open" @local="local" @details="details" />
    <ComicNotes v-if="notes" :location="comicLocation(position)" @close="notes = false" />
  </dialog>
</template>

<style scoped>
.online-comic { position:fixed; inset:0; width:100%; height:100%; max-width:none; max-height:none; margin:0; padding:0; border:0; background:var(--surface); color:var(--text); overflow:hidden; --edge:clamp(14px,1.7vw,32px) }
.online-comic[open] { display:flex; flex-direction:column }
.reader-top,.reader-top nav,.reader-bottom,.chapter-switch,.paging,.page-number,.reader-settings { display:flex; align-items:center; gap:8px }
.reader-top,.reader-bottom { flex:none; padding:10px var(--edge); background:var(--surface); gap:16px }
.reader-top { padding-top:calc(10px + env(safe-area-inset-top, 0px)); min-height:60px }
.reader-top nav { gap:5px; flex:none }
.reader-title { min-width:0; flex:1; display:grid; gap:3px; font-size:15px }
.reader-title strong,.reader-title small { overflow:hidden; text-overflow:ellipsis; white-space:nowrap }
.reader-title strong { color:var(--text-strong) }
.reader-title small { font-size:12px; color:var(--text-muted) }
.reader-top button,.reader-bottom button { min-height:36px; padding:8px 10px; border:0; background:none; flex:none }
.reader-top button.find-chinese { color:var(--accent-deep); font-size:12px; font-weight:600; white-space:nowrap; background:var(--accent-soft); padding-inline:7px; margin-right:3px }
.reader-top button.reader-download,.reader-top button[aria-pressed=true],.reader-bottom button[aria-expanded=true] { background:var(--accent-soft); color:var(--accent-deep) }
.reader-top button[aria-pressed=true] svg { fill:currentColor }
.reader-top .reader-back { width:38px; height:38px; border-radius:12px; background:var(--surface-raised); color:var(--accent-deep) }
.comic-canvas { background:#17171e; overflow:auto; flex:1; min-height:0; display:flex; flex-direction:column; align-items:center; overscroll-behavior:contain; outline:none; user-select:none; cursor:pointer; touch-action:pan-y pinch-zoom }
.comic-canvas.scrolling { overflow-anchor:none; scrollbar-gutter:stable both-edges; cursor:auto; scrollbar-color:#79768a #17171e }
.reader-top button.reader-mode { color:var(--accent-deep); background:var(--surface-raised) }
.mode-choice { display:flex; border-radius:10px; background:var(--surface-raised); padding:3px }
.mode-choice button { flex:1; min-height:36px; font-size:13px }
.mode-choice button[aria-pressed=true] { background:var(--surface); color:var(--accent-deep); box-shadow:var(--shadow-card); font-weight:700 }
@media (max-width:620px) { .reader-top .reader-mode { display:none } }
.comic-canvas img { display:block; width:100%; height:100%; object-fit:contain; flex:none }
.comic-canvas img.wide { width:min(100%,1280px); height:auto; margin-block:auto }
.read-status,.exit-focus { position:fixed; color:white; background:#25252eeb; border:1px solid #ffffff25; border-radius:12px; font-size:14px }
.read-status { top:50%; transform:translateY(-50%); align-self:center; padding:14px 20px; max-width:min(92vw,450px); text-align:center; overflow-wrap:anywhere }
.read-status { display:flex; flex-wrap:wrap; gap:8px; align-items:center; justify-content:center }
.read-status span { line-height:1.65; width:100% }
.read-status.read-hint { top:auto; bottom:120px; transform:none; padding:8px 14px; pointer-events:none }
.exit-focus { right:14px; bottom:14px; opacity:.8; padding:7px 12px; font-size:12px; font-variant-numeric:tabular-nums }
.reader-bottom { position:relative; display:grid; grid-template-columns:1fr auto 1fr; padding-top:14px; padding-bottom:calc(11px + env(safe-area-inset-bottom,0px)); gap:8px }
.reader-bottom select,.page-number input { font-size:13px; padding:7px; width:auto; max-width:100%; min-width:0; height:36px; border:1px solid var(--border); background:var(--surface-2); border-radius:9px; text-overflow:ellipsis }
.chapter-switch { gap:2px; min-width:0 }
.chapter-switch select { max-width:180px; width:auto; min-width:0 }
.reader-settings { justify-content:end }
.page-number { font-size:13px; color:var(--text-muted); font-variant-numeric:tabular-nums; white-space:nowrap }
.page-number input { appearance:textfield; width:54px; text-align:center; font-weight:650 }
.page-number input::-webkit-inner-spin-button,.page-number input::-webkit-outer-spin-button { appearance:none }
.paging button { color:var(--accent-deep); background:var(--accent-soft) }
.preferences { position:absolute; z-index:1; width:min(285px,92vw); right:var(--edge); bottom:calc(100% + 12px); max-height:calc(100dvh - 135px); overflow:auto; display:grid; gap:12px; padding:18px; border:1px solid var(--border); border-radius:15px; box-shadow:0 10px 40px #150f2c44; background:var(--surface); font-size:14px }
.preferences label { grid-template-columns:1fr 1.5fr; align-items:center }
.preferences small { font-size:12px; color:var(--text-muted); line-height:1.65 }
.page-progress { position:absolute; top:-9px; left:0; margin:0; border:0; border-radius:0; cursor:pointer; appearance:none; background:transparent; box-shadow:none; height:20px; padding:0 }
.page-progress::-webkit-slider-runnable-track { height:4px; background:linear-gradient(to right, var(--accent) var(--position),var(--border-strong) var(--position)) }
.page-progress::-webkit-slider-thumb { appearance:none; height:12px; width:12px; margin-top:-4px; border-radius:50%; background:var(--accent-strong); box-shadow:0 0 0 2px var(--surface) }
@media (max-width:900px), (max-height:500px) {
  .reader-top button span,.paging button span { display:none }
  .reader-top,.reader-bottom { gap:8px; padding:6px 12px }
  .reader-bottom { padding-top:9px }
  .reader-top { min-height:50px }
  .reader-top nav,.reader-settings { gap:3px }
  .reader-top button,.reader-bottom button { padding:6px; min-width:36px }
  .reader-title { font-size:14px }
  .chapter-switch select { max-width:122px }
}
@media(max-width:620px) {
  .reader-bottom { display:flex; flex-wrap:wrap; justify-content:space-between; gap:4px; padding:9px 7px calc(6px + env(safe-area-inset-bottom,0px)) }
  .reader-top { padding:calc(6px + env(safe-area-inset-top,0px)) 6px 6px; gap:5px }
  .reader-top nav { gap:0 }
  .reader-top .reader-back { width:33px; min-width:33px; height:36px }
  .paging { order:-1; justify-content:center; width:100%; gap:12px }
  .paging button { min-width:76px }
  .paging button span { display:inline }
  .chapter-switch { flex:1 1 110px; min-width:0 }
  .chapter-switch select { flex:1 }
  .reader-settings .enhance { width:84px }
  .preferences { max-height:calc(100dvh - 180px) }
}
@media(max-width:365px) {
  .reader-top button,.reader-bottom button { min-width:32px; padding:4px }
  .reader-settings .enhance { width:72px }
  .reader-settings { gap:1px }
  .paging { gap:5px }
}
</style>
