<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, shallowReactive } from "vue";
import type { ResourceItem } from "@/domain/resource";
import { chapterKey, chapterLabel, comicKey, recommend, uniqueChapter, type ComicWork } from "@/domain/comic-reader";
import { useSourceConfigStore } from "@/stores/source-config";
import { useLocalDownloadStore } from "@/stores/local-download";
import { useComicReader } from "@/stores/comic-reader";
import { comicError, comicSources, findComics, singleMatch } from "@/infrastructure/manga/comic-catalogue";
import { comicPages, loadComic, localImage, onlineImage, type ComicBook, type PageImage } from "@/infrastructure/manga/comic-pages";
import { normalizeSourceTitle } from "@/infrastructure/sources/source-matching";

const props = defineProps<{ book: ComicBook; current: ResourceItem; page: number }>();
const emit = defineEmits<{ close: []; switch: [book: ComicBook, chapter: ResourceItem, page: number]; details: [book: ComicBook]; local: [id: string] }>();
const store = useComicReader();
const sources = useSourceConfigStore();
const downloads = useLocalDownloadStore();
interface Row {
  name: string; id: string; matches: ComicWork[]; book?: ComicBook; chapter?: ResourceItem;
  sample?: PageImage; message?: string; loading?: boolean; taskId?: string;
}
const modal = ref<HTMLDialogElement>();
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
const second = computed(() => sampleRows.value.find((s) => s.row.id === right.value) ?? sampleRows.value.find((s) => s !== first.value));
const zoom = ref(1), split = ref(50);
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
let localRequest = new AbortController();
let controller = new AbortController();
const query = ref(props.book.work.title);

function dispose() {
  localRequest.abort();
  controller.abort();
  for (const row of rows.value) row.sample?.release();
  offline.splice(0); online.splice(0);
  candidate.value = undefined;
}
function localSamples() {
  dispose();
  controller = new AbortController();
  samplePage.value = Math.max(1, Math.min(2000, Math.round(testPage.value || 1)));
  testPage.value = samplePage.value;
  localRequest = new AbortController();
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
  row.sample?.release(); row.sample = undefined;
  try {
    if (!work) {
      const config = sources.enabledConfigs.find((c) => c.id === row.id);
      if (!config) throw new Error("来源已停用");
      row.matches = await findComics(config, query.value.trim(), signal);
      work = singleMatch(row.matches, query.value);
      if (!work) { row.message = row.matches.length ? "请选择准确作品" : "没有匹配作品"; return; }
    }
    if (signal.aborted) return;
    if (!row.book || comicKey(work) !== comicKey(row.book.work)) {
      row.chapter = undefined;
      row.book = undefined;
      row.book = comicKey(work) === comicKey(props.book.work) ? props.book : await loadComic(sources.enabledConfigs, work, signal);
    }
    if (signal.aborted) return;
    row.chapter = chapter ?? uniqueChapter(chapterLabel(target.value), row.book.chapters);
    if (!row.chapter) { row.message = "未能唯一匹配，请手选章节"; return; }
    const descriptor = await comicPages(sources.enabledConfigs, work, row.chapter);
    const sample = await onlineImage(descriptor, samplePage.value, signal);
    if (signal.aborted) sample.release(); else row.sample = sample;
  } catch (cause) { row.message = comicError(cause); }
  finally { row.loading = false; }
}
function compare() {
  if (samplePage.value !== testPage.value) localSamples();
  else {
    controller.abort(); controller = new AbortController();
    for (const row of online) row.sample?.release();
    online.splice(0);
  }
  for (const config of comicSources(sources.enabledConfigs)) {
    const active = config.id === props.book.work.configId;
    if (!active && config.type === "mangadex" && !store.state.includeDex) continue;
    const row = shallowReactive<Row>({ id: config.id, name: config.name, matches: active ? [props.book.work] : [] });
    online.push(row);
    void run(row, active ? props.book.work : undefined, active ? target.value : undefined);
  }
}
function choose(row: Row) {
  if (row.taskId) { emit("local", row.taskId); return; }
  if (!row.book) return;
  const original = uniqueChapter(chapterLabel(props.current), row.book.chapters);
  candidate.value = { ...row, chapter: original ?? row.chapter };
  start.value = props.page;
}
function confirm() {
  const row = candidate.value;
  if (row?.book && row.chapter) emit("switch", row.book, row.chapter, Math.max(1, Math.floor(start.value || 1)));
}
function selectChapter(row: Row, event: Event) {
  const chapter = row.book?.chapters.find((r) => r.id === (event.target as HTMLSelectElement).value);
  if (chapter) void run(row, row.book?.work, chapter);
}
onMounted(() => { modal.value?.showModal(); downloads.initialize(); localSamples(); });
onBeforeUnmount(dispose);
</script>

<template>
  <dialog ref="modal" class="compare" aria-label="画质对比与换源" @close="emit('close')" @keydown.stop>
    <header><h2>画质对比与换源</h2><button @click="modal?.close()">关闭对比</button></header>
    <template v-if="candidate?.book && candidate.chapter">
      <h3>{{ candidate.name }} · {{ candidate.book.work.title }}</h3>
      <p>原进度为 {{ chapterLabel(current) }} 第 {{ page }} 页。版本可能有插页或缺页，请核对后再切换。原版笔记和下载保留。</p>
      <div class="line">
        <select v-model="candidate.chapter" aria-label="换源目标章节"><option v-for="c in candidate.book.chapters" :key="c.id" :value="c">{{ chapterLabel(c) }}</option></select>
        <label>起始页 <input v-model.number="start" type="number" min="1" max="2000" /></label>
        <button class="primary-button" @click="confirm">确认换源</button>
        <button @click="emit('details', candidate.book)">只看详情</button><button @click="candidate = undefined">取消</button>
      </div>
    </template>
    <template v-else>
      <div class="line">
        <input v-model="query" aria-label="换源搜索词" type="search" />
        <select v-model="targetId" aria-label="对比章节" @change="localSamples"><option v-for="c in book.chapters" :key="c.id" :value="c.id">{{ chapterLabel(c) }}</option></select>
        <label>第 <input v-model.number="testPage" aria-label="对比页" min="1" max="2000" type="number" /> 页</label>
        <button @click="localSamples">本地比较</button><button class="primary-button" :disabled="!query.trim()" @click="compare">联网比较并测速</button>
      </div>
      <div class="line">
        <select :value="store.state.mode" aria-label="推荐偏好" @change="store.save({ mode: ($event.target as HTMLSelectElement).value as typeof store.state.mode })">
          <option value="balanced">综合推荐</option><option value="quality">画质优先</option><option value="speed">速度优先</option>
        </select>
        <label><input type="checkbox" :checked="store.state.includeDex" @change="store.save({ includeDex: !store.state.includeDex })" /> 包含 MangaDex</label>
        <small>综合按像素 60%、单页速度 40% 计算。测速不含目录和解码，比较不改变阅读进度。</small>
      </div>
      <p v-if="!rows.length">没有匹配的本地下载。可联网比较已启用的漫画来源。</p>
      <article v-for="row in rows" :key="row.id">
        <b>{{ row.name }} <small v-if="row.taskId">本地</small></b>
        <select v-if="row.matches.length" :aria-label="row.name + ' 作品'" :disabled="row.loading" :value="row.book?.work.itemId ?? ''" @change="run(row, row.matches.find((w) => w.itemId === ($event.target as HTMLSelectElement).value))">
          <option disabled value="">选择作品</option><option v-for="work in row.matches" :key="work.itemId" :value="work.itemId">{{ work.title }} #{{ work.itemId }}</option>
        </select>
        <select v-if="row.book" :value="row.chapter?.id ?? ''" :aria-label="row.name + ' 章节'" :disabled="row.loading" @change="selectChapter(row, $event)">
          <option disabled value="">选择章节</option><option v-for="c in row.book.chapters" :key="c.id" :value="c.id">{{ chapterLabel(c) }}</option>
        </select>
        <span v-if="row.loading">正在检查…</span><small v-if="row.message">{{ row.message }}</small>
        <template v-if="row.sample">
          <span>{{ row.sample.width }} × {{ row.sample.height }} <template v-if="row.sample.speed"> · {{ (row.sample.speed / 1048576).toFixed(2) }} MiB/s</template></span>
          <strong v-if="best === row && sampleRows.length > 1">推荐</strong>
        </template>
        <button v-if="row.chapter || row.taskId && row.sample" :disabled="row.loading" @click="choose(row)">{{ row.taskId ? "打开本地版" : "选用此源" }}</button>
      </article>
      <template v-if="first">
        <div class="line">
          <select v-for="side in ['左','右']" :key="side" :value="side === '左' ? first.row.id : second?.row.id" :aria-label="side + '侧来源'"
            @change="side === '左' ? left = ($event.target as HTMLSelectElement).value : right = ($event.target as HTMLSelectElement).value">
            <option v-for="s in sampleRows" :key="s.row.id" :value="s.row.id">{{ s.row.name }}{{ s.row.taskId ? " · 本地" : "" }}</option>
          </select>
          <label>放大 <input v-model.number="zoom" type="range" min="1" max="4" step=".1" /></label>
          <label v-if="second">分界 <input v-model.number="split" type="range" min="0" max="100" /></label>
        </div>
        <div class="zoom" @pointerdown="panStart" @pointermove="panMove" @lostpointercapture="drag = undefined" @dragstart.prevent @wheel.ctrl.prevent="zoom = Math.max(1, Math.min(4, zoom - $event.deltaY / 500))">
          <div :style="{ width: zoom * 100 + '%' }">
            <img :src="first.url" :alt="first.row.name" />
            <img v-if="second" class="overlay" :src="second.url" :alt="second.row.name" :style="{ clipPath: 'inset(0 0 0 ' + split + '%)' }" />
            <i v-if="second" :style="{ left: split + '%' }"></i>
          </div>
        </div>
      </template>
    </template>
  </dialog>
</template>
<style scoped>
.compare { margin:auto; width:min(1060px,96vw); max-height:94dvh; padding:20px; overflow:auto; background:var(--surface); color:var(--text); border:1px solid var(--border); border-radius:18px }
.compare::backdrop { background:#18131ee6 }
header,.line,article,label { display:flex; flex-wrap:wrap; align-items:center; gap:9px }
header { justify-content:space-between }
h2 { margin:0; font-size:1.2rem }
.line,p { margin:14px 0 }
article { border-top:1px solid var(--border); padding:10px 0 }
b { min-width:95px }
strong { color:var(--green) }
select,input:not([type=range],[type=checkbox]) { background:var(--surface-2); color:inherit; padding:7px; border:1px solid var(--border); border-radius:9px; max-width:min(195px,100%) }
input[type=number] { width:70px }
input[type=checkbox] { width:16px; margin:0 }
select { width:auto }
input[type=range] { width:115px }
.zoom { cursor:grab; overflow:auto; height:52dvh; background:#18151d; overscroll-behavior:contain }
.zoom div { position:relative; width:100% }
img { display:block; width:100% }
.overlay,i { position:absolute; top:0; left:0 }
i { height:100%; width:2px; background:var(--accent); pointer-events:none }
</style>
