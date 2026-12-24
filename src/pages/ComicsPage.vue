<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from "vue";
import { useComicDetails } from "@/application/comic-details";
import { DEFAULT_RESOURCE_SOURCE_CONFIGS } from "@/infrastructure/sources/default-sources";
import type { SourceConfig } from "@/domain/source";
import { invoke } from "@tauri-apps/api/core";
import ComicReader from "@/components/ComicReader.vue";
import ComicNotes from "@/components/ComicNotes.vue";
import AppIcon from "@/components/AppIcon.vue";
import { chapterLabel, comicKey, type ComicWork } from "@/domain/comic-reader";
import type { ResourceItem } from "@/domain/resource";
import { useComicReader, noteMarkdown, noteKey, noteLabel, mergeComicData, type ComicNote } from "@/stores/comic-reader";
import { useSourceConfigStore } from "@/stores/source-config";
import { useLocalDownloadStore } from "@/stores/local-download";
import { comicSources, findComics, comicError } from "@/infrastructure/manga/comic-catalogue";
import { loadComic, type ComicBook } from "@/infrastructure/manga/comic-pages";
import { normalizeSourceTitle } from "@/infrastructure/sources/source-matching";
import { isAndroidRuntime, isTauriRuntime } from "@/shared/runtime";

const openDetails = useComicDetails(), sources = useSourceConfigStore(), store = useComicReader();
const local = useLocalDownloadStore();
const enabled = computed(() => comicSources(sources.enabledConfigs));
const adding = ref("");
const available = computed(() => DEFAULT_RESOURCE_SOURCE_CONFIGS.flatMap((preset) => {
  if (!["builtin:komiic", "builtin:manhuagui", "builtin:hot-manga", "builtin:mangadex"].includes(preset.id)) return [];
  const saved = sources.configs.find((c) => c.id === preset.id || c.url === preset.url);
  return saved?.enabled ? [] : [saved ?? preset];
}));
async function enable(config: SourceConfig) {
  if (adding.value) return;
  adding.value = config.id;
  try {
    if (sources.configs.some((c) => c.id === config.id)) await sources.patch(config, { enabled: true });
    else await sources.save({ ...config, enabled: true, updatedAt: new Date().toISOString() });
  } catch (cause) { error.value = comicError(cause); }
  finally { adding.value = ""; }
}
const selected = ref(""), keyword = ref(""), lookup = ref("");
const note = ref<ComicNote>(), noteFilter = ref(""), message = ref("");
const chapters = shallowRef<ComicBook>(), reader = shallowRef<{ book: ComicBook; chapter: ResourceItem }>();
const loading = ref(""), error = ref("");
const tabs = ["继续阅读", "我的收藏", "本地漫画", "私人笔记"] as const;
const tab = ref<typeof tabs[number]>("继续阅读");
const results = ref<{ id: string; source: string; works: (ComicWork & { detail: string })[]; status: string }[]>([]);
const localBooks = computed(() => local.tasks.filter((t) => t.stage === "completed" && t.kind === "manga" &&
  local.ownedOutputPath(t.id) && normalizeSourceTitle(t.title).includes(normalizeSourceTitle(lookup.value))));
const history = computed(() => store.state.history.filter((h) => normalizeSourceTitle(h.work.title).includes(normalizeSourceTitle(lookup.value))));
const favorites = computed(() => store.state.favorites.filter((w) => normalizeSourceTitle(w.title).includes(normalizeSourceTitle(lookup.value))));
const notes = computed(() => store.state.notes.filter((n) => [noteLabel(n), n.body, n.status, n.tags].join(" ").toLowerCase().includes(noteFilter.value.trim().toLowerCase())));
let searchRequest = new AbortController(), bookRequest = new AbortController();
const desktop = isTauriRuntime() && !isAndroidRuntime();

function reset() {
  searchRequest.abort(); bookRequest.abort(); loading.value = ""; error.value = "";
  lookup.value = ""; results.value = []; chapters.value = undefined;
}
watch(() => JSON.stringify(enabled.value.map((c) => [c.id, c.connectionRevision])), reset);
onMounted(() => { local.initialize(); void sources.initialize(); });
onBeforeUnmount(reset);
function search() {
  reset();
  lookup.value = keyword.value.trim();
  if (!lookup.value) return;
  searchRequest = new AbortController();
  const signal = searchRequest.signal;
  const requested = enabled.value.filter((config) => selected.value ? selected.value === config.id : config.type !== "mangadex" || store.state.includeDex);
  results.value = requested.map((c) => ({ id: c.id, source: c.name, works: [], status: "正在搜索…" }));
  requested.forEach(async (config, i) => {
    const result = results.value[i];
    try {
      const works = await findComics(config, lookup.value, signal);
      if (signal.aborted) return;
      result.works = works; result.status = works.length ? "" : "没有匹配作品";
    } catch (cause) { if (!signal.aborted) result.status = comicError(cause); }
  });
  if (!requested.length) tab.value = "本地漫画";
}
async function openBook(work: ComicWork, resume?: string) {
  // SQLite may still be reading the enabled catalogues when history first paints.
  await sources.initialize();
  await nextTick();
  bookRequest.abort(); bookRequest = new AbortController();
  const signal = bookRequest.signal;
  error.value = ""; loading.value = work.title; chapters.value = undefined;
  try {
    const book = await loadComic(sources.enabledConfigs, work, signal);
    if (signal.aborted) return;
    chapters.value = book;
    if (resume) {
      const chapter = book.chapters.find((c) => c.id === resume);
      if (chapter) reader.value = { book, chapter };
      else error.value = "上次阅读的章节已不在目录，请重新选择。";
    }
  } catch (cause) { if (!signal.aborted) error.value = comicError(cause); }
  finally { if (!signal.aborted) loading.value = ""; }
}
async function details(book: ComicBook) {
  try { await openDetails(book, () => book === chapters.value, lookup.value); }
  catch (cause) { error.value = comicError(cause); }
}
async function download(markdown: boolean) {
  const text = markdown ? noteMarkdown(store.state.notes) : JSON.stringify(store.state, null, 2);
  if (desktop) {
    try {
      const saved = await invoke<boolean>(markdown ? "save_reading_notes_markdown" : "save_comic_backup", { content: text });
      message.value = saved ? "已保存到所选位置。" : "已取消保存。";
    } catch (cause) { message.value = comicError(cause); }
    return;
  }
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob([text], { type: markdown ? "text/markdown;charset=utf-8" : "application/json" }));
  link.download = markdown ? "ACGN-漫画私人笔记.md" : "ACGN-漫画记录.json";
  link.click(); setTimeout(() => URL.revokeObjectURL(link.href), 30000);
}
async function restore(event: Event) {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = "";
  if (!file) return;
  try {
    if (file.size > 16 * 1024 * 1024) throw new Error();
    const raw = await file.text();
    const next = mergeComicData(store.state, raw);
    if (store.save(next)) message.value = "已补充缺失记录，原有笔记和进度已保留。";
  } catch { message.value = "备份格式无效或大于 16 MB，未改动原有数据。"; }
}
</script>

<template>
  <div class="comic-hub">
    <header><div><p class="eyebrow">漫画书架</p><h1>漫画阅读</h1></div>
      <div class="tools"><RouterLink to="/sources?type=manga">管理来源</RouterLink><RouterLink to="/resources?type=manga">批量下载</RouterLink><RouterLink v-if="desktop" to="/manga">打包 CBZ</RouterLink></div>
    </header>
    <section class="card search">
      <form @submit.prevent="search">
        <input v-model="keyword" aria-label="搜索漫画" type="search" placeholder="输入漫画名，搜索本地和在线版本" maxlength="160" @input="!keyword.trim() && reset()" />
        <select v-model="selected" aria-label="漫画来源"><option value="">聚合搜索</option><option v-for="s in enabled" :key="s.id" :value="s.id">{{ s.name }}{{ s.type === 'mangadex' ? ' · 备用' : '' }}</option></select>
        <button type="submit" class="primary-button" :disabled="!keyword.trim()">搜索漫画</button>
        <button v-if="lookup" type="button" @click="reset(); keyword = ''">清空</button>
      </form>
      <p v-if="!enabled.length && !sources.loading">可先读本地漫画，或在 <RouterLink to="/sources?type=manga">来源管理</RouterLink> 启用 Komiic、热辣漫画、漫画柜等来源。</p>
      <label v-else-if="enabled.some((c) => c.type === 'mangadex')"><input type="checkbox" :checked="store.state.includeDex" @change="store.save({ includeDex: !store.state.includeDex })" /> 聚合搜索和换源包含 MangaDex</label>
      <details v-if="available.length && !sources.loading" :open="!enabled.length" class="quick-enable">
        <summary>添加漫画来源</summary>
        <div class="tools"><button v-for="c in available" :key="c.id" :disabled="!!adding" :title="c.name" @click="enable(c)">启用 {{ c.name }}</button></div>
      </details>
      <div v-for="r in results" :key="r.id" class="result">
        <strong>{{ r.source }}</strong><small v-if="r.status">{{ r.status }}</small>
        <button v-for="work in r.works" :key="comicKey(work)" @click="openBook(work)">{{ work.title }} <small>{{ work.detail || '#' + work.itemId }}</small></button>
      </div>
      <div v-if="lookup" class="result"><strong>本地漫画</strong>
        <button v-if="localBooks.length" @click="tab = '本地漫画'">查看 {{ localBooks.length }} 本</button><small v-else>没有匹配作品</small>
      </div>
    </section>
    <p v-if="loading" role="status">正在读取《{{ loading }}》的目录…</p>
    <p v-if="error || store.error || sources.error" role="alert">{{ error || store.error || sources.error }}</p>
    <section v-if="chapters" class="card">
      <header><h2>{{ chapters.work.title }} <small>{{ chapters.work.source }} · {{ chapters.chapters.length }} 章</small></h2>
        <div class="tools"><button @click="details(chapters)">作品详情与下载</button><button @click="chapters = undefined">收起</button></div></header>
      <div class="chapter-list"><button v-for="chapter in chapters.chapters" :key="chapter.id" @click="reader = { book: chapters, chapter }">{{ chapterLabel(chapter) }}</button></div>
    </section>
    <nav><button v-for="name in tabs" :key="name" :aria-pressed="tab === name" @click="tab = name">{{ name }}</button></nav>
    <div v-if="tab === '继续阅读'" class="shelf">
      <button v-for="h in history" :key="comicKey(h.work)" class="tile" @click="openBook(h.work, h.resourceId)">
        <AppIcon name="manga" :size="24" /><strong>{{ h.work.title }}</strong><small>{{ h.work.source }} · {{ h.chapter }} · 第 {{ h.page }} 页</small>
      </button>
      <p v-if="!history.length" class="empty">在线阅读后，最近读到的章节和页码会出现在这里。</p>
    </div>
    <div v-if="tab === '我的收藏'" class="shelf">
      <button v-for="w in favorites" :key="comicKey(w)" class="tile" @click="openBook(w)"><strong>{{ w.title }}</strong><small>{{ w.source }}</small></button>
      <p v-if="!favorites.length" class="empty">在阅读器中选择「收藏此版」，下次可以直接打开这个来源的目录。</p>
    </div>
    <template v-if="tab === '本地漫画'">
      <div class="tools"><RouterLink to="/library">在书架导入 CBZ / ZIP →</RouterLink></div>
      <div class="shelf">
        <RouterLink v-for="t in localBooks" :key="t.id" class="tile" :to="'/viewer/local/' + encodeURIComponent(t.id)"><strong>{{ t.title }}</strong><small>{{ t.sourceName }}</small></RouterLink>
        <p v-if="!localBooks.length" class="empty">下载完成或从书架导入的漫画会出现在这里。</p>
      </div>
    </template>
    <template v-if="tab === '私人笔记'">
      <div class="tools"><input v-model="noteFilter" type="search" aria-label="搜索笔记" placeholder="按书名、标签或感想搜索" />
        <button :disabled="!store.state.notes.length" @click="download(true)">导出 Markdown</button>
        <button @click="download(false)">备份漫画记录</button>
        <label>合并备份<input type="file" accept=".json" @change="restore" /></label>
      </div>
      <p>备份包含漫画笔记、在线历史、收藏与偏好，不含漫画文件和登录信息。只合并缺失的记录。</p>
      <p v-if="message" role="status">{{ message }}</p>
      <div class="shelf">
        <button v-for="n in notes" :key="noteKey(n)" class="tile" @click="note = n"><strong>{{ noteLabel(n) }}</strong>
          <span>{{ n.body }}</span><small>{{ n.status }} {{ n.rating ? n.rating + '/10' : '' }} {{ n.tags }}</small></button>
        <p v-if="!notes.length" class="empty">没有匹配的笔记。</p>
      </div>
    </template>
    <ComicNotes v-if="note" :note="note" @close="note = undefined" />
    <ComicReader v-if="reader" :initial="reader.book" :chapter="reader.chapter" @close="reader = undefined" />
  </div>
</template>

<style scoped>
.comic-hub { display:grid; gap:20px; min-width:0; grid-template-columns:minmax(0,1fr); max-width:1250px; margin:auto }
header,.tools,form,nav,.result,.chapter-list { display:flex; align-items:center; gap:10px; flex-wrap:wrap }
header { justify-content:space-between }
h1,h2,p { margin:0 }
h1 { color:var(--text-strong); font-size:clamp(26px,3vw,38px) }
h2 { font-size:1.12rem; overflow-wrap:anywhere }
h2 small,small,p:not(.eyebrow) { color:var(--text-muted); font-weight:400; line-height:1.65 }
.tools a { color:var(--accent-deep); font-weight:600 }
.card { padding:20px }
.search { background:linear-gradient(130deg,var(--surface),var(--surface-raised)) }
.quick-enable { margin-top:14px; color:var(--text-muted); font-size:.88rem }
.quick-enable summary { cursor:pointer; width:fit-content; margin-bottom:8px }
.search p,.search label,.result,.chapter-list { margin-top:14px }
.result { border-top:1px solid var(--border); padding-top:10px }
.result button { height:auto; white-space:normal }
input:not([type=checkbox]),select { color:var(--text-strong); background:var(--surface); border:1px solid var(--border-strong); padding:11px; border-radius:11px; max-width:100%; min-width:0 }
form input { flex:1 1 230px }
form select { width:auto; max-width:100%; min-width:130px }
.search input[type=checkbox] { width:16px; height:16px; margin:0 }
.search input[type=search] { width:auto; min-height:44px }
.tools a { text-decoration:none; font-size:.9rem; padding:8px 12px; border-radius:9px; background:var(--accent-soft) }
.tools a:hover { background:var(--surface-hover) }
.result > strong { min-width:100px; font-size:.92rem }
.result button small { margin-left:6px }
.result button { text-align:left; overflow-wrap:anywhere }
.result small { font-size:.8rem }
.search { box-shadow:var(--shadow-card) }
.tools>input { width:auto }
@media(max-width:560px){ .search { padding:13px } form input { flex-basis:100% } form select { flex:1; min-width:90px } .result > strong { flex:1 1 100% } .tools { gap:6px } .tools a { font-size:.8rem; padding:7px } }
label { display:flex; align-items:center; gap:8px; color:var(--text-muted); font-size:.86rem; flex-wrap:wrap }
.chapter-list { max-height:290px; overflow:auto }
.chapter-list button { flex:1 0 auto; max-width:100%; overflow:hidden; text-overflow:ellipsis }
nav { gap:5px }
nav button { border:0; background:transparent }
nav button[aria-pressed=true] { color:var(--accent-deep); background:var(--accent-soft); font-weight:700 }
.shelf { display:grid; grid-template-columns:repeat(auto-fill,minmax(min(240px,100%),1fr)); gap:14px }
.tile,.empty { background:var(--surface); border:1px solid var(--border); border-radius:16px; display:grid; justify-items:start; text-align:left; height:auto; white-space:normal; gap:8px; padding:18px; overflow-wrap:anywhere; color:var(--text-strong) }
.tile:hover { border-color:var(--accent); box-shadow:var(--shadow-lift) }
.tile span { white-space:pre-line; max-height:6rem; overflow:hidden }
.empty { grid-column:1/-1; justify-items:center; padding:44px 16px }
</style>
