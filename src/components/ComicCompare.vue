<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowReactive, watch } from "vue";
import AppIcon from "./AppIcon.vue";
import type { ResourceItem } from "@/domain/resource";
import { chapterKey, chapterLabel, isChineseChapter, chapterLanguage, comicKey, recommend, uniqueChapter, type ComicWork } from "@/domain/comic-reader";
import { useSourceConfigStore } from "@/stores/source-config";
import { useLocalDownloadStore } from "@/stores/local-download";
import { useComicReader } from "@/stores/comic-reader";
import { useComicRequests } from "@/application/comic-requests";
import { useComicSources } from "@/application/comic-sources";
import { comicError, singleMatch } from "@/infrastructure/manga/comic-catalogue";
import { localImage, type ComicBook, type PageImage } from "@/infrastructure/manga/comic-pages";
import { normalizeSourceTitle } from "@/infrastructure/sources/source-matching";

const props = defineProps<{ book: ComicBook; current: ResourceItem; page: number; chineseOnly?: boolean }>();
const emit = defineEmits<{ close: []; switch: [book: ComicBook, chapter: ResourceItem, page: number]; details: [book: ComicBook]; local: [id: string] }>();
const store = useComicReader();
const requests = useComicRequests();
const sources = useSourceConfigStore();
const { enabled, chinese, suggestion, enable, adding, problem } = useComicSources();
const sameSourceChinese = computed(() => props.book.chapters.filter(isChineseChapter));
const needSource = computed(() => props.chineseOnly && !chinese.value.length && !sameSourceChinese.value.length);
const downloads = useLocalDownloadStore();
interface Row {
  name: string; id: string; matches: ComicWork[]; book?: ComicBook; chapter?: ResourceItem;
  measured?: { id: string; count: number }; suggested?: ResourceItem;
  sample?: PageImage; message?: string; loading?: boolean; taskId?: string; manual?: boolean; failed?: boolean;
}
const modal = ref<HTMLDialogElement>();
const preview = ref<HTMLElement>();
const online = shallowReactive<Row[]>([]);
const offline = shallowReactive<Row[]>([]);
const rows = computed(() => [...offline, ...online]);
const testPage = ref(props.page);
const samplePage = ref(props.page);
const targetId = ref(props.current.id);
const target = computed(() => props.book.chapters.find((r) => r.id === targetId.value)!);
const sampleRows = computed(() => rows.value.flatMap((row) => row.sample ? [{ ...row.sample, row }] : []));
const best = computed(() => recommend(sampleRows.value, store.state.mode)?.row);
const left = ref(""), right = ref("");
const first = computed(() => sampleRows.value.find((s) => s.row.id === left.value) ?? sampleRows.value[0]);
const second = computed(() => sampleRows.value.find((s) => s.row.id === right.value && s !== first.value) ?? sampleRows.value.find((s) => s !== first.value));
function chooseSide(side: string, id: string) {
  const a = first.value?.row.id ?? "", b = second.value?.row.id ?? "";
  if (side === "左") { left.value = id; right.value = id === b ? a : b; }
  else { right.value = id; left.value = id === a ? b : a; }
}
const zoom = ref(1), split = ref(50);
function moveSplit(event: PointerEvent) {
  const handle = event.currentTarget as HTMLElement;
  if (!handle.hasPointerCapture(event.pointerId)) return;
  const rect = handle.parentElement!.getBoundingClientRect();
  split.value = Math.min(100, Math.max(0, Math.round(100 * (event.clientX - rect.left) / rect.width)));
}
let drag: { x: number; y: number; left: number; top: number } | undefined;
function panStart(event: PointerEvent) {
  if (event.pointerType !== "mouse" || event.button !== 0) return;
  const area = event.currentTarget as HTMLElement;
  area.setPointerCapture(event.pointerId);
  drag = { x: event.clientX, y: event.clientY, left: area.scrollLeft, top: area.scrollTop };
}
function panMove(event: PointerEvent) {
  if (drag) (event.currentTarget as HTMLElement).scrollTo(drag.left + drag.x - event.clientX, drag.top + drag.y - event.clientY);
}
const candidate = ref<Row>();
const start = ref(props.page);
const startLimit = computed(() => {
  const row = candidate.value;
  if (!row?.chapter) return 2000;
  // A preview from a different chapter says nothing about this one's page count.
  const pages = row.measured?.id === row.chapter.id ? row.measured.count : Number(row.chapter.metadata.pages);
  return Number.isSafeInteger(pages) && pages > 0 ? Math.min(pages, 2000) : 2000;
});
const validStart = computed(() => Number.isSafeInteger(start.value) && start.value >= 1 && start.value <= startLimit.value);
const stale = ref(false);
const switchedChapter = computed(() => {
  const item = candidate.value?.chapter;
  if (!item || item.id === props.current.id) return false;
  const key = chapterKey(chapterLabel(item));
  return !key || key !== chapterKey(chapterLabel(props.current));
});
let localRequest = new AbortController();
let controller = new AbortController();
const query = ref(props.book.work.title);

function clearOnline() {
  controller.abort();
  for (const row of online) row.sample?.release();
  online.splice(0);
  candidate.value = undefined;
}
function dispose() {
  localRequest.abort();
  clearOnline();
  for (const row of offline) row.sample?.release();
  offline.splice(0);
  candidate.value = undefined;
  left.value = ""; right.value = ""; zoom.value = 1; split.value = 50;
}
// An old preview must never appear under new page, work, or source inputs.
watch(testPage, () => {
  if (testPage.value === samplePage.value && !stale.value) return;
  dispose();
  stale.value = true;
}, { flush: "sync" });
watch([query, () => store.state.includeDex, () => JSON.stringify(sources.enabledConfigs.map(
  (c) => [c.id, c.connectionRevision, c.endpointRevision]).sort())], () => {
  if (online.length) clearOnline();
});
function localSamples() {
  dispose();
  controller = new AbortController();
  samplePage.value = Math.max(1, Math.min(2000, Math.round(testPage.value || 1)));
  testPage.value = samplePage.value;
  stale.value = false;
  localRequest = new AbortController();
  if (props.chineseOnly) return;
  const signal = localRequest.signal;
  const key = chapterKey(chapterLabel(target.value));
  for (const task of downloads.tasks) {
    const reading = task.reading;
    if (task.kind !== "manga" || task.stage !== "completed" || !reading) continue;
    const sameWork = normalizeSourceTitle(reading.seriesTitle.split(" · ")[0]) === normalizeSourceTitle(props.book.work.title);
    if (reading.resourceId !== target.value.id && !(sameWork && key && chapterKey(reading.unitTitle ?? "") === key)) continue;
    const row = shallowReactive<Row>({ name: task.sourceName, id: "local:" + task.id, matches: [], taskId: task.id, loading: true });
    offline.push(row);
    void localImage(task, downloads.ownedOutputPath(task.id), samplePage.value, signal)
      .then((sample) => { if (signal.aborted) sample.release(); else row.sample = sample; })
      .catch((cause) => { row.message = comicError(cause); }).finally(() => { row.loading = false; });
    if (offline.length === 6) break;
  }
}
async function run(row: Row, work?: ComicWork, chapter?: ResourceItem) {
  const signal = controller.signal;
  row.loading = true;
  row.message = "";
  row.failed = false;
  row.measured = undefined;
  row.suggested = undefined;
  row.sample?.release(); row.sample = undefined;
  try {
    if (!work) {
      const config = sources.enabledConfigs.find((c) => c.id === row.id);
      if (!config) throw new Error("来源已停用");
      row.matches = await requests.search(config, query.value.trim(), signal);
      work = singleMatch(row.matches, query.value);
      if (!work) { row.message = row.matches.length ? "请选择准确作品" : "没有匹配作品"; return; }
    }
    if (signal.aborted) return;
    if (!row.book || comicKey(work) !== comicKey(row.book.work)) {
      row.chapter = undefined;
      row.book = undefined;
      row.book = comicKey(work) === comicKey(props.book.work) ? props.book : await requests.catalogue(work, signal);
    }
    if (signal.aborted) return;
    row.chapter = chapter ?? uniqueChapter(chapterLabel(target.value), row.book.chapters);
    if (!row.chapter) {
      const key = chapterKey(chapterLabel(target.value));
      const sameNumber = key && row.book.chapters.some((c) => chapterKey(chapterLabel(c)) === key);
      if (sameNumber) row.message = "有多个同号版本，请手选章节";
      else if (key?.startsWith("chapter:")) {
        row.message = "没有第 " + key.split(":")[1] + " 话，请手选章节";
        if (props.chineseOnly) row.suggested = uniqueChapter("1", row.book.chapters);
      } else row.message = "未能唯一匹配，请手选章节";
      return;
    }
    const descriptor = await requests.chapter(work, row.chapter, signal);
    if (signal.aborted) return;
    if (descriptor.pageCount < 1) throw new Error("该章节暂无可读图片");
    row.measured = { id: row.chapter.id, count: descriptor.pageCount };
    if (samplePage.value > descriptor.pageCount) {
      row.message = "此章共 " + descriptor.pageCount + " 页，没有第 " + samplePage.value + " 页";
      return;
    }
    const sample = await requests.image(work, descriptor, samplePage.value, signal);
    if (signal.aborted) sample.release(); else row.sample = sample;
  } catch (cause) { if (!signal.aborted) { row.failed = true; row.message = comicError(cause); } }
  finally { row.loading = false; }
}
function compare() {
  if (!query.value.trim()) return;
  if (stale.value || samplePage.value !== testPage.value) localSamples();
  else { clearOnline(); controller = new AbortController(); }
  for (const config of enabled.value) {
    const active = config.id === props.book.work.configId;
    if (props.chineseOnly && config.type === "mangadex" && (!active || !sameSourceChinese.value.length)) continue;
    if (!active && config.type === "mangadex" && !store.state.includeDex) continue;
    const row = shallowReactive<Row>({ id: config.id, name: config.name, matches: active ? [props.book.work] : [] });
    if (active && props.chineseOnly) row.book = { work: props.book.work, chapters: sameSourceChinese.value };
    online.push(row);
    void run(row, active ? props.book.work : undefined, active && !props.chineseOnly ? target.value : undefined);
  }
}
async function findChinese(addSource = false) {
  if ((needSource.value || addSource) && suggestion.value) {
    await enable(suggestion.value);
    await nextTick();
  }
  if (modal.value?.open && !needSource.value) compare();
}
function retryRow(row: Row) {
  if (!row.loading) void run(row, row.book?.work, row.chapter);
}
function selectWork(row: Row, event: Event) {
  row.manual = false;
  void run(row, row.matches.find((work) => work.itemId === (event.target as HTMLSelectElement).value));
}
function choose(row: Row) {
  if (row.taskId) { emit("local", row.taskId); return; }
  if (!row.book) return;
  const original = uniqueChapter(chapterLabel(props.current), row.book.chapters);
  candidate.value = { ...row, chapter: row.manual ? row.chapter : original ?? row.chapter };
  start.value = switchedChapter.value || props.page > startLimit.value ? 1 : props.page;
}
function confirm() {
  const row = candidate.value;
  if (row?.book && row.chapter && validStart.value) {
    const book = comicKey(row.book.work) === comicKey(props.book.work) ? props.book : row.book;
    emit("switch", book, row.chapter, start.value);
  }
}
function previewChapter(row: Row, id: string) {
  const chapter = row.book?.chapters.find((r) => r.id === id);
  if (chapter && !row.loading) { row.manual = true; void run(row, row.book?.work, chapter); }
}
onMounted(() => {
  modal.value?.showModal();
  downloads.initialize();
  localSamples();
  if (props.chineseOnly && !needSource.value) compare();
});
onBeforeUnmount(dispose);
</script>

<template>
  <dialog ref="modal" class="compare" :class="{ confirming: candidate?.chapter }" :aria-label="chineseOnly ? '查找中文版' : '画质对比与换源'"
    @close="emit('close')" @keydown.stop @keydown.esc="candidate && ($event.preventDefault(), candidate = undefined)"
    @cancel="candidate && ($event.preventDefault(), candidate = undefined)">
    <header>
      <AppIcon name="split" :size="22" /><h2>{{ candidate?.chapter ? "确认阅读位置" : chineseOnly ? "查找中文版" : "画质对比与换源" }}</h2>
      <button v-if="first && !candidate" class="see-sample" @click="preview?.scrollIntoView({ block: 'start' })">看样图</button>
      <button class="comic-close" aria-label="关闭对比" @click="modal?.close()"><AppIcon name="close" /></button>
    </header>
    <div v-if="candidate?.book && candidate.chapter" class="confirm">
      <h3>{{ candidate.book.work.title }}</h3>
      <p>当前读到 {{ book.work.source }} · {{ chapterLabel(current) }} · 第 {{ page }} 页</p>
      <div class="destination">
        <label>切换至 {{ candidate.name }}
          <select v-model="candidate.chapter" aria-label="换源目标章节" @change="start = 1">
            <option v-for="c in candidate.book.chapters" :key="c.id" :value="c">{{ chapterLabel(c) }}</option>
          </select>
        </label>
        <label>起始页<input v-model.number="start" inputmode="numeric" enterkeyhint="done" type="number" min="1" :max="startLimit" /></label>
      </div>
      <p v-if="!validStart" class="failure" role="alert">请输入 1 到 {{ startLimit }} 之间的整数页码。</p>
      <p v-else-if="page > startLimit" class="failure" role="status">目标章节只有 {{ startLimit }} 页，请确认起始页。</p>
      <p v-if="switchedChapter" class="failure" role="status">目标章节与当前进度无法自动对应，请核对起始位置。</p>
      <p>不同版本可能有插页或缺页，请核对章节和页码。笔记和下载会留在原版本。</p>
      <footer>
        <button @click="candidate = undefined">取消</button>
        <button @click="emit('details', candidate.book)">只看详情</button>
        <button class="primary-button" :disabled="!validStart" @click="confirm">确认换源</button>
      </footer>
    </div>
    <template v-else>
      <form class="sample-picker" @submit.prevent="chineseOnly ? findChinese() : compare()">
        <label>作品名<input v-model="query" aria-label="换源搜索词" type="search" /></label>
        <label>对比章节<select v-model="targetId" aria-label="对比章节" @change="localSamples">
          <option v-for="c in book.chapters" :key="c.id" :value="c.id">{{ chapterLabel(c) }}</option>
        </select></label>
        <label>页码<input v-model.number="testPage" aria-label="对比页" inputmode="numeric" enterkeyhint="search" required min="1" max="2000" type="number" /></label>
        <div class="run">
          <button v-if="chineseOnly" type="submit" class="primary-button" :disabled="!!adding || !query.trim() || (needSource && !suggestion)">
            {{ needSource && suggestion ? "启用 " + suggestion.name + " 并搜索" : "搜索中文版" }}
          </button>
          <button v-if="!chineseOnly" type="button" @click="localSamples">本地比较</button>
          <button v-if="!chineseOnly" type="submit" class="primary-button" :disabled="!query.trim()">联网比较并测速</button>
        </div>
      </form>
      <div v-if="!chineseOnly" class="criteria">
        <select :value="store.state.mode" aria-label="推荐偏好" @change="store.save({ mode: ($event.target as HTMLSelectElement).value as typeof store.state.mode })">
          <option value="balanced">综合推荐</option><option value="quality">画质优先</option><option value="speed">速度优先</option>
        </select>
        <label><input type="checkbox" :checked="store.state.includeDex" @change="store.save({ includeDex: !store.state.includeDex })" /> 包含 MangaDex</label>
        <small>{{ store.state.mode === "balanced" ? "像素 60% · 单页速度 40%" : store.state.mode === "quality" ? "按图片像素推荐" : "按单页速度推荐" }}，对比不改变阅读进度。</small>
      </div>
      <div v-else-if="!chinese.length && suggestion && sameSourceChinese.length" class="criteria more-chinese">
        <small>本站可能只收录了部分中文章节。</small>
        <button type="button" :disabled="!!adding || !query.trim()" @click="findChinese(true)">启用 {{ suggestion.name }} 并搜索</button>
      </div>
      <div class="comparison" :class="{ populated: first }">
        <section class="versions" aria-label="各来源结果">
          <p v-if="problem" class="failure" role="alert">{{ problem }}</p>
          <p v-else-if="needSource" class="no-samples">还没有启用中文源。可在漫画书架添加来源。</p>
          <p v-else-if="chineseOnly && !rows.length" class="no-samples">点击搜索中文版，查找对应章节。</p>
          <p v-else-if="stale" class="no-samples" role="status">页码已更改，请重新选择本地或联网比较。</p>
          <p v-else-if="!rows.length" class="no-samples">没有匹配的本地下载。可联网比较已启用的来源。</p>
          <article v-for="row in rows" :key="row.id" :class="{ preferred: best === row && sampleRows.length > 1 }">
            <div class="row-heading">
              <b>{{ row.name }}</b><small v-if="row.chapter && chapterLanguage(row.chapter)">{{ chapterLanguage(row.chapter) }}</small>
              <small v-if="row.taskId">本地</small>
              <small v-else-if="row.id === book.work.configId">当前来源</small>
              <strong v-if="best === row && sampleRows.length > 1"><AppIcon name="check" :size="14" />推荐</strong>
            </div>
            <div v-if="row.matches.length || row.book" class="selectors">
              <select v-if="row.matches.length" :aria-label="row.name + ' 作品'" :disabled="row.loading" :value="row.book?.work.itemId ?? ''"
                @change="selectWork(row, $event)">
                <option disabled value="">选择作品</option>
                <option v-for="work in row.matches" :key="work.itemId" :value="work.itemId">{{ work.title }} #{{ work.itemId }}</option>
              </select>
              <select v-if="row.book" :value="row.chapter?.id ?? ''" :aria-label="row.name + ' 章节'" :disabled="row.loading" @change="previewChapter(row, ($event.target as HTMLSelectElement).value)">
                <option disabled value="">选择章节</option><option v-for="c in row.book.chapters" :key="c.id" :value="c.id">{{ chapterLabel(c) }}</option>
              </select>
            </div>
            <div class="measurements">
              <small v-if="row.loading" role="status">正在检查…</small>
              <small v-else-if="row.message" class="failure">{{ row.message }}</small>
              <span v-else-if="row.sample">{{ row.sample.width }} × {{ row.sample.height }} <template v-if="row.sample.speed"> · {{ (row.sample.speed / 1048576).toFixed(2) }} MiB/s</template></span>
              <button v-if="row.failed" :aria-label="'重试 ' + row.name" @click="retryRow(row)"><AppIcon name="refresh" :size="14" />重试</button>
              <button v-else-if="row.suggested" @click="previewChapter(row, row.suggested.id)">预览首话</button>
              <button v-else-if="row.measured && samplePage > row.measured.count && !row.loading" @click="choose(row)">选择起始页</button>
              <button v-else-if="row.sample && (row.chapter || row.taskId)" :disabled="row.loading" @click="choose(row)">{{ row.taskId ? "打开本地版" : "选用此源" }}</button>
            </div>
          </article>
        </section>
        <section v-if="first" ref="preview" class="sample-preview" aria-label="同页预览">
          <div class="sources">
            <template v-for="side in ['左','右']" :key="side">
              <label v-if="side === '左' || second">{{ second ? side : "来源" }}
                <select :aria-label="side + '侧来源'" :value="side === '左' ? first.row.id : second?.row.id"
                  @change="chooseSide(side, ($event.target as HTMLSelectElement).value)">
                  <option v-for="s in sampleRows" :key="s.row.id" :value="s.row.id">{{ s.row.name }}{{ s.row.taskId ? " · 本地" : "" }}</option>
                </select>
              </label>
            </template>
          </div>
          <div class="zoom" @pointerdown="panStart" @pointermove="panMove" @lostpointercapture="drag = undefined" @dragstart.prevent
            @wheel.ctrl.prevent="zoom = Math.max(1, Math.min(4, zoom - $event.deltaY / 500))">
            <div class="sheet" :style="{ width: zoom * 100 + '%', '--ratio': first.width / first.height, '--zoom': zoom }">
              <img :src="first.url" :alt="first.row.name" />
              <img v-if="second" class="overlay" :src="second.url" :alt="second.row.name" :style="{ clipPath: 'inset(0 0 0 ' + split + '%)' }" />
              <i v-if="second" :style="{ left: split + '%' }" aria-hidden="true" @pointerdown.stop="($event.currentTarget as HTMLElement).setPointerCapture($event.pointerId)" @pointermove.stop="moveSplit">
                <AppIcon name="split" :size="16" />
              </i>
            </div>
          </div>
          <div class="sliders">
            <label>放大<input v-model.number="zoom" type="range" min="1" max="4" step=".1" /><output>{{ Math.round(zoom * 100) }}%</output></label>
            <label v-if="second">分界<input v-model.number="split" type="range" min="0" max="100" /></label>
          </div>
        </section>
      </div>
    </template>
  </dialog>
</template>

<style scoped>
.compare { width:min(1090px,96vw); margin:auto; max-height:94vh; max-height:94dvh; overflow:auto; padding:0; background:var(--surface); color:var(--text); border:1px solid var(--border); border-radius:20px; font-size:14px; text-align:left; overscroll-behavior:contain; --pad:22px }
.compare::backdrop { background:#100e18be }
header,footer,.run,.criteria,.row-heading,.measurements,.sources,.sliders { display:flex; align-items:center; gap:9px }
header { position:sticky; top:0; z-index:3; background:var(--surface); padding:13px var(--pad); border-bottom:1px solid var(--border); color:var(--accent-strong) }
h2,h3,p { margin:0 }
h2,h3 { font-size:18px; color:var(--text-strong); overflow-wrap:anywhere }
small,p { color:var(--text-muted); font-size:12px; line-height:1.65 }
.sample-picker { display:grid; grid-template-columns:minmax(0,2fr) minmax(0,1fr) 92px auto; align-items:end; gap:12px; padding:17px var(--pad) 12px }
label { font-size:12px; gap:6px; color:var(--text-muted) }
input:not([type=range],[type=checkbox]),select { width:100%; min-width:0; height:38px; padding:6px 10px; background:var(--surface-2); color:var(--text-strong); font-size:14px; border-radius:9px; text-overflow:ellipsis }
.run button,footer button { white-space:nowrap; min-height:38px; font-size:13px; padding:8px 13px }
.criteria { flex-wrap:wrap; padding:0 var(--pad) 15px; gap:9px 16px; border-bottom:1px solid var(--border) }
.criteria label,.sources label,.sliders label { display:flex; align-items:center; gap:8px }
.criteria select { width:auto; font-size:13px; height:34px }
input[type=checkbox] { width:15px; height:15px; margin:0 }
.criteria small { margin-left:auto }
.more-chinese small { margin-left:0 }
.more-chinese button { min-height:34px; color:var(--accent-deep); background:var(--accent-soft); border:none; padding:6px 10px; font-size:13px }
.comparison { display:grid; padding:var(--pad); gap:18px; background:var(--surface-2); grid-template-columns:minmax(0,1fr) }
.comparison.populated { grid-template-columns:minmax(312px,37%) minmax(0,1fr) }
.versions { display:grid; gap:10px; align-content:start }
.no-samples { text-align:center; padding:28px 0; font-size:14px }
article { display:grid; gap:10px; background:var(--surface); padding:14px; border-radius:13px; border:1px solid var(--border); min-width:0 }
.preferred { border-color:var(--accent) }
.row-heading b { color:var(--text-strong); overflow-wrap:anywhere }
.row-heading strong { display:inline-flex; gap:3px; align-items:center; font-size:12px; color:var(--green); background:var(--success-bg); padding:3px 8px; border-radius:6px; margin-left:auto; flex:none }
.selectors { display:grid; grid-template-columns:minmax(0,1fr) minmax(103px,34%); gap:8px }
.selectors select:only-child { grid-column:1/-1 }
.selectors select,.sources select { font-size:13px; height:34px; padding:4px 6px }
.measurements { font-variant-numeric:tabular-nums; font-size:12px; color:var(--text-muted); flex-wrap:wrap; overflow-wrap:anywhere }
.measurements button { background:var(--accent-soft); color:var(--accent-deep); border:none; margin-left:auto; font-size:12px; min-height:32px; white-space:nowrap; padding:7px 11px }
.failure { color:var(--amber) }
.see-sample { display:none }
.sample-preview { scroll-margin-top:65px; display:grid; gap:10px; align-content:start; min-width:0 }
.sources label,.sliders label { flex:1; white-space:nowrap; min-width:0 }
.sources select { flex:1; background:var(--surface) }
.zoom { --height:clamp(280px,94vh - 342px,650px); cursor:grab; overflow:auto; height:var(--height); background:#1c1c25; border-radius:12px; overscroll-behavior:contain; user-select:none }
.sheet { position:relative; margin:auto; width:100%; max-width:calc(var(--height) * var(--ratio) * var(--zoom,1)) }
img { display:block; width:100% }
.overlay { position:absolute; top:0; left:0 }
.sheet i { position:absolute; top:0; height:100%; width:24px; transform:translateX(-50%); cursor:ew-resize; touch-action:none; display:grid; place-items:center; background:linear-gradient(90deg,transparent 11px,var(--accent) 11px 13px,transparent 13px) }
.sheet i svg { box-sizing:content-box; padding:6px; color:var(--accent-contrast); background:var(--accent-strong); border-radius:50%; box-shadow:var(--shadow-lift); pointer-events:none }
.sliders { gap:15px; min-height:34px }
.sliders input { accent-color:var(--accent-strong); min-width:0; margin:0; padding:0; background:none; border:none; flex:1 }
.sliders output { color:var(--text-strong); width:34px; font-variant-numeric:tabular-nums }
.confirming { width:min(485px,94vw) }
.confirm { display:grid; gap:13px; padding:var(--pad) }
.confirm p { font-size:13px }
.destination { display:grid; grid-template-columns:minmax(0,1fr) 90px; gap:12px; background:var(--surface-2); padding:14px; border-radius:12px }
.destination :is(input,select) { background:var(--surface) }
footer { justify-content:end; flex-wrap:wrap }
@media(min-width:801px) {
  .populated .versions { max-height:clamp(370px,94vh - 255px,740px); overflow:auto; padding-right:4px }
}
@media(max-width:800px) {
  .compare { --pad:14px }
  .comparison.populated { grid-template-columns:minmax(0,1fr) }
  .see-sample { display:inline-flex; margin-left:auto; padding:6px 9px; font-size:12px; color:var(--accent-deep); background:var(--accent-soft); border:none }
  .see-sample + .comic-close { margin-left:0 }
  .sample-picker { grid-template-columns:minmax(0,1fr) 86px; gap:9px; padding-top:12px }
  .sample-picker label:first-child,.run { grid-column:1/-1 }
  .run button { flex:1 1 auto }
  .criteria small { width:100%; font-size:11px }
  .criteria { gap:8px }
  .zoom { --height:55vh }
  .sliders label { gap:5px }
  header { padding-block:9px }
}
@media(max-width:500px) {
  .compare { width:100%; height:100%; max-width:none; max-height:none; border-radius:0; border:0 }
  .compare.confirming { width:94vw; height:fit-content; max-height:92%; max-height:92dvh; border-radius:17px }
  .selectors { grid-template-columns:minmax(0,1fr) 103px }
  .selectors select,.measurements button,.more-chinese button,footer button { min-height:42px }
  .measurements .failure { flex:1 1 140px }
  .destination { gap:8px; padding:10px; grid-template-columns:minmax(0,1fr) 78px }
  .destination label { min-width:0 }
  footer button { padding:7px 10px }
  .confirm { gap:10px }
}
</style>
