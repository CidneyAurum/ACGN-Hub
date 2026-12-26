<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from "vue";
import { sourceEndpointRevision } from "@/domain/exact-source-work";
import { bookLabel, bookReadingMetadata } from "@/domain/local-book-library";
import { useRoute } from "vue-router";
import { encodeLocalViewerResumeExpectation } from "@/domain/local-viewer";
import { bookFingerprintLookup } from "@/domain/recent-reading";
import { useComicRequests } from "@/application/comic-requests";
import { useComicDetails } from "@/application/comic-details";
import { useComicSources } from "@/application/comic-sources";
import { invoke } from "@tauri-apps/api/core";
import ComicShelfArt from "@/components/ComicShelfArt.vue";
import ComicCover from "@/components/ComicCover.vue";
import ComicReader from "@/components/ComicReader.vue";
import ComicNotes from "@/components/ComicNotes.vue";
import AppIcon from "@/components/AppIcon.vue";
import { chapterKey, comicUnitKey, chapterLabel, chapterLanguage, compactChapter, isChineseChapter, comicKey, localComicLocation, matchesComicChapter, type ComicWork } from "@/domain/comic-reader";
import type { ResourceItem } from "@/domain/resource";
import { useComicReader, noteMarkdown, noteKey, noteLabel, type ComicNote } from "@/stores/comic-reader";
import { useSourceConfigStore } from "@/stores/source-config";
import { useLocalDownloadStore } from "@/stores/local-download";
import { comicError, comicTitleIncludes, type findComics } from "@/infrastructure/manga/comic-catalogue";
import type { ComicBook } from "@/infrastructure/manga/comic-pages";
import { normalizeSourceTitle } from "@/infrastructure/sources/source-matching";
import { isAndroidRuntime, isTauriRuntime } from "@/shared/runtime";

const requests = useComicRequests();
const openDetails = useComicDetails(), sources = useSourceConfigStore(), store = useComicReader();
const local = useLocalDownloadStore();
const { enabled, available, adding, enable, problem, chinese, suggestion } = useComicSources();
const selected = ref(""), keyword = ref(""), lookup = ref("");
const note = ref<ComicNote>(), noteFilter = ref(""), message = ref("");
const chapters = shallowRef<ComicBook>(), reader = shallowRef<{ book: ComicBook; chapter: ResourceItem; start?: number }>();
const loading = ref(""), error = ref("");
const retryBook = shallowRef<() => void>();
const removedFavorite = ref<ComicWork>();
const tabs = ["继续阅读", "我的收藏", "本地漫画", "私人笔记"] as const;
const route = useRoute();
const tab = ref<typeof tabs[number]>(route.query.tab === "notes" ? "私人笔记" : route.query.tab === "local" ? "本地漫画" : "继续阅读");
interface SourceResult {
  id: string; source: string; multilingual: boolean; works: Awaited<ReturnType<typeof findComics>>;
  loading: boolean; error?: string;
}
const results = ref<SourceResult[]>([]);
const libraryBooks = computed(() => local.tasks.filter((task) => task.kind === "manga" && task.stage === "completed" &&
  local.ownedOutputPath(task.id) === task.outputPath));
const shelfQuery = ref("");
const shelfFilter = computed(() => normalizeSourceTitle(shelfQuery.value || lookup.value));
const localResults = computed(() => {
  const term = normalizeSourceTitle(lookup.value);
  return term ? libraryBooks.value.filter((t) => comicTitleIncludes(t.title, term)) : libraryBooks.value;
});
const localBooks = computed(() => !shelfQuery.value ? localResults.value :
  libraryBooks.value.filter((t) => comicTitleIncludes(t.title, shelfFilter.value)));
const history = computed(() => !shelfFilter.value ? store.state.history :
  store.state.history.filter((h) => comicTitleIncludes(h.work.title, shelfFilter.value)));
const favorites = computed(() => !shelfFilter.value ? store.state.favorites :
  store.state.favorites.filter((w) => comicTitleIncludes(w.title, shelfFilter.value)));
const notes = computed(() => {
  const term = noteFilter.value.trim().toLowerCase();
  return term ? store.state.notes.filter((n) => [noteLabel(n), n.body, n.status, n.tags].join(" ").toLowerCase().includes(term)) : store.state.notes;
});
const limit = ref(36);
watch([tab, lookup, noteFilter, shelfQuery], () => { limit.value = 36; });
watch(tab, () => { shelfQuery.value = ""; });
// Link only from a known edition. A title match or a file path in an imported note is never sufficient.
const onlineWorks = computed(() => new Map([...store.state.favorites, ...store.state.history.map((h) => h.work)]
  .filter((work) => enabled.value.some((c) => c.id === work.configId && sourceEndpointRevision(c) === work.revision))
  .map((work) => [comicKey(work), work])));
const localChapters = computed(() => {
  const byChapter = new Map<string, { id: string; resume: string } | null>();
  let fingerprint: ReturnType<typeof bookFingerprintLookup>;
  try { fingerprint = bookFingerprintLookup(localStorage); }
  catch { return byChapter; }
  for (const task of libraryBooks.value) {
    const file = fingerprint(task);
    if (!file) continue;
    const location = localComicLocation(task.reading, file.contentSha256, task.title, 1);
    const id = JSON.stringify([location.edition, location.chapterId]);
    byChapter.set(id, byChapter.has(id) ? null : {
      id: task.id, resume: encodeLocalViewerResumeExpectation(task.outputPath, { ...file, kind: "comic" }),
    });
  }
  return byChapter;
});
function localNoteLink(n: ComicNote) {
  const saved = localChapters.value.get(JSON.stringify([n.edition, n.chapterId]));
  if (!saved) return;
  return { path: "/viewer/local/" + encodeURIComponent(saved.id), query: { from: "comic-notes", resume: saved.resume,
    at: JSON.stringify({ kind: "comic", page: Math.max(0, n.page - 1) }) } };
}
function openOnlineNote(n: ComicNote) {
  const work = onlineWorks.value.get(n.edition);
  if (work) void openBook(work, n.chapterId || undefined, n.page || 1);
}
let searchRequest = new AbortController(), bookRequest = new AbortController();
const android = isAndroidRuntime();
const desktop = isTauriRuntime() && !android;
const documentBusy = ref(false);
const importMessage = ref("");
const importedId = ref("");
const icons = ["clock", "bookmark", "folder", "note"];
const searchInput = ref<HTMLInputElement>();
const filter = ref(""), descending = ref(false);
const groups = ["全部", "分话", "单行本", "其他"] as const;
const group = ref<typeof groups[number]>("全部");
const catalogue = ref<HTMLElement>();
const chapterList = ref<HTMLElement>();
const matches = computed(() => results.value.flatMap((r) => r.works));
const covers = computed(() => new Map(matches.value.map((work) => [comicKey(work), work.cover])));
const counts = computed(() => [history.value.length, favorites.value.length, localBooks.value.length, notes.value.length]);
const activeCount = computed(() => counts.value[tabs.indexOf(tab.value)]);
const totalOnShelf = computed(() => [store.state.history.length, store.state.favorites.length, libraryBooks.value.length, store.state.notes.length][tabs.indexOf(tab.value)]);
const pending = computed(() => results.value.filter((r) => r.loading).length);
const chineseOnly = ref(false);
const requested = computed(() => chineseOnly.value ? chinese.value : enabled.value.filter((config) =>
  selected.value ? selected.value === config.id : config.type !== "mangadex" || store.state.includeDex));
const lastRead = computed(() => {
  const book = chapters.value;
  return book && store.state.history.find((h) => comicKey(h.work) === comicKey(book.work) && book.chapters.some((item) => item.id === h.resourceId));
});
const entries = computed(() => (chapters.value?.chapters ?? []).map((item) => {
  const label = chapterLabel(item);
  const key = chapterKey(label);
  return { item, label, key, language: chapterLanguage(item), category: key?.startsWith("chapter:") ? "分话" : key ? "单行本" : "其他" };
}));
const multilingual = computed(() => chapters.value?.chapters[0]?.sourceId.startsWith("mangadex:"));
const languages = computed(() => [...new Set(entries.value.map((e) => e.language).filter(Boolean))]);
const hasChinese = computed(() => entries.value.some((e) => isChineseChapter(e.item)));
const language = ref("");
const byLanguage = computed(() => entries.value.filter((e) => !language.value || e.language === language.value));
function changeLanguage(value: string) {
  language.value = value;
  group.value = "全部";
  filter.value = "";
}
async function searchChinese() {
  const title = chapters.value?.work.title;
  if (!title) return;
  if (!chinese.value.length && suggestion.value) {
    await enable(suggestion.value);
    await nextTick();
  }
  if (!chinese.value.length) return;
  keyword.value = title;
  selected.value = "";
  chineseOnly.value = enabled.value.some((c) => c.type === "mangadex");
  await search();
}
const sections = computed(() => groups.filter((g) => g === "全部" || byLanguage.value.some((e) => e.category === g)));
const shown = computed(() => {
  const items = byLanguage.value.filter(({ category, label }) =>
    (group.value === "全部" || group.value === category) && matchesComicChapter(label, filter.value));
  return descending.value ? items.reverse() : items;
});
// A filtered catalogue must never start or resume an invisible chapter.
const narrowed = computed(() => !!filter.value.trim() || group.value !== "全部");
const startChapter = computed(() => {
  const choices = narrowed.value ? shown.value : byLanguage.value;
  const resume = choices.find((e) => e.item.id === lastRead.value?.resourceId);
  if (resume || narrowed.value) return resume ?? choices[0];
  return choices.find((e) => e.category === "分话") ?? choices[0];
});
const startLabel = computed(() => {
  const first = startChapter.value;
  if (!first) return "无匹配章节";
  const resume = first.item.id === lastRead.value?.resourceId;
  if (narrowed.value) {
    const unit = (first.key ?? comicUnitKey(first.label))?.split(":");
    if (unit) return (resume ? "续读" : "阅读") + (multilingual.value ? first.language + " " : "")
      + "第" + unit[1] + (unit[0] === "volume" ? "卷" : "话");
  }
  if (multilingual.value && first.language) return (resume ? "续读" : "阅读") + first.language + "版";
  return resume ? "接着读" : "开始阅读";
});
watch(shown, () => { if (chapterList.value) chapterList.value.scrollTop = 0; });
function clearSearch() {
  keyword.value = ""; shelfQuery.value = "";
  reset();
  searchInput.value?.focus();
}
function showLocal() {
  shelfQuery.value = "";
  tab.value = "本地漫画";
  void nextTick(() => document.getElementById("comic-library")?.scrollIntoView({ block: "nearest" }));
}
function startReading(book: ComicBook) {
  const chapter = startChapter.value?.item;
  if (chapter) reader.value = { book, chapter };
}

function updateBook(book: ComicBook) {
  group.value = "全部"; filter.value = ""; descending.value = false;
  chapters.value = book;
  // The catalogue starts in Chinese. Resuming a specific history item still opens that exact translation.
  language.value = multilingual.value && languages.value.length > 1
    ? entries.value.find((e) => isChineseChapter(e.item))?.language ?? "" : "";
}
function locateProgress() {
  if (!lastRead.value) return;
  language.value = "";
  group.value = "全部"; filter.value = "";
  void nextTick(() => {
    const el = chapterList.value?.querySelector<HTMLButtonElement>("[aria-current=step]");
    el?.scrollIntoView({ block: "center" });
    el?.focus({ preventScroll: true });
  });
}
function removeFavorite(work: ComicWork) {
  if (store.setFavorite(work, false)) removedFavorite.value = work;
}
function undoFavorite() {
  if (removedFavorite.value && store.setFavorite(removedFavorite.value, true)) removedFavorite.value = undefined;
}
function cancelBook() {
  bookRequest.abort();
  loading.value = "";
  retryBook.value = undefined;
  error.value = "";
}
function reset() {
  searchRequest.abort();
  cancelBook();
  lookup.value = ""; results.value = []; chapters.value = undefined;
}
let initialized = false;
function sourceKey(source: typeof enabled.value[number]) {
  return JSON.stringify([source.id, source.connectionRevision, source.endpointRevision]);
}
watch(() => enabled.value.map(sourceKey).sort(), (keys, previous) => {
  if (!initialized || (keys.length === previous.length && keys.every((key, i) => key === previous[i]))) return;
  // Enabling another provider from the reader invalidates the search results,
  // but closing the picker should still return to the unchanged edition.
  const active = reader.value && chapters.value;
  const source = active && enabled.value.find((c) => c.id === active.work.configId);
  const preserve = source && previous.includes(sourceKey(source));
  if (selected.value && !enabled.value.some((config) => config.id === selected.value)) selected.value = "";
  if (!chinese.value.length || !enabled.value.some((c) => c.type === "mangadex")) chineseOnly.value = false;
  reset();
  if (preserve) chapters.value = active;
});
onMounted(async () => {
  local.initialize();
  await sources.initialize();
  await nextTick();
  initialized = true;
});
onBeforeUnmount(reset);

async function runSource(result: SourceResult) {
  const config = requested.value.find((c) => c.id === result.id);
  if (!config || result.loading) return;
  const signal = searchRequest.signal;
  result.loading = true;
  result.error = undefined;
  try {
    const works = await requests.search(config, lookup.value, signal);
    if (!signal.aborted) result.works = works;
  } catch (cause) { if (!signal.aborted) result.error = comicError(cause); }
  finally { if (!signal.aborted) result.loading = false; }
}
async function search() {
  shelfQuery.value = "";
  reset();
  const query = keyword.value.trim();
  if (!query) return;
  searchRequest = new AbortController();
  const signal = searchRequest.signal;
  await sources.initialize();
  await nextTick();
  if (signal.aborted || keyword.value.trim() !== query) return;
  lookup.value = query;
  results.value = requested.value.map((c) => ({ id: c.id, source: c.name, multilingual: c.type === "mangadex", works: [], loading: false }));
  results.value.forEach((result) => { void runSource(result); });
  if (!results.value.length) tab.value = "本地漫画";
}
function selectSource(event: Event) {
  const value = (event.target as HTMLSelectElement).value;
  chineseOnly.value = value === "chinese-only";
  selected.value = chineseOnly.value ? "" : value;
  reset();
}
function setDex(value: boolean) {
  chineseOnly.value = false;
  if (store.save({ includeDex: value }) && lookup.value && !selected.value && !chapters.value) void search();
}
async function openBook(work: ComicWork, resume?: string, start?: number) {
  cancelBook();
  bookRequest = new AbortController();
  const signal = bookRequest.signal;
  loading.value = work.title;
  chapters.value = undefined;
  try {
    // History can be visible before the native source list has finished loading.
    await sources.initialize();
    await nextTick();
    if (signal.aborted) return;
    const book = await requests.catalogue(work, signal);
    if (signal.aborted) return;
    updateBook(book);
    loading.value = "";
    await nextTick();
    if (signal.aborted) return;
    const chapter = resume && book.chapters.find((c) => c.id === resume);
    if (chapter) {
      reader.value = { book, chapter, start };
      return;
    }
    if (resume) error.value = "上次阅读的章节已不在目录，请重新选择。";
    const panel = catalogue.value;
    if (panel && (panel.getBoundingClientRect().top < 0 || panel.getBoundingClientRect().bottom > window.innerHeight)) {
      panel.scrollIntoView({ block: "start" });
    }
  } catch (cause) {
    if (!signal.aborted) {
      error.value = comicError(cause);
      retryBook.value = () => { void openBook(work, resume, start); };
    }
  } finally { if (!signal.aborted) loading.value = ""; }
}
async function details(book: ComicBook) {
  try { await openDetails(book, () => book === chapters.value, lookup.value, covers.value.get(comicKey(book.work))); }
  catch (cause) { error.value = comicError(cause); }
}
async function importComic() {
  if (!android || documentBusy.value) return;
  documentBusy.value = true;
  importMessage.value = "";
  importedId.value = "";
  try {
    const known = libraryBooks.value.flatMap((task) => task.contentFingerprint ? [task.contentFingerprint.contentSha256] : []);
    const file = await invoke<{ cancelled?: boolean; duplicate?: boolean; name: string; path: string; directory: string; pages: number; sha256: string }>(
      "comic_document", { action: "importComic", known });
    if (file.cancelled) return;
    if (file.duplicate || libraryBooks.value.some((task) => task.outputPath === file.path || task.contentFingerprint?.contentSha256 === file.sha256)) {
      importMessage.value = "书架里已有相同漫画，已跳过导入。";
      return;
    }
    const label = bookLabel(file.name);
    const reading = bookReadingMetadata({ ...label, path: file.path, title: label.title || "导入漫画", edition: "", mediaId: "" });
    const title = [reading.seriesTitle, reading.unitTitle].filter(Boolean).join(" · ");
    const id = local.create({ kind: "manga", title, reading, sourceName: "本地导入", directory: file.directory,
      outputPath: file.path, totalUnits: file.pages });
    if (await local.complete(id, "已复制到应用私有书架")) {
      importedId.value = id;
      importMessage.value = "已导入《" + title + "》，共 " + file.pages + " 页。";
      keyword.value = ""; shelfQuery.value = ""; reset();
      tab.value = "本地漫画";
    }
  } catch (cause) { importMessage.value = comicError(cause); }
  finally { documentBusy.value = false; }
}

async function mobileBackup(action: "writeNotes" | "writeBackup" | "readBackup", content?: string) {
  if (documentBusy.value) return;
  documentBusy.value = true;
  message.value = "";
  try {
    const result = await invoke<{ cancelled?: boolean; content?: string }>("comic_document", { action, content });
    if (result.cancelled) return;
    if (action === "readBackup") {
      if (store.merge((result.content ?? "").replace(/^\uFEFF/, ""))) message.value = "已补充缺失记录，原有笔记和进度已保留。";
    } else message.value = "已保存到所选位置。";
  } catch (cause) {
    message.value = cause instanceof SyntaxError || cause instanceof Error && cause.name === "ZodError"
      ? "请选择 ACGN 漫画记录 JSON，原有记录未改动。" : comicError(cause);
  } finally { documentBusy.value = false; }
}

async function download(markdown: boolean) {
  if (!store.refresh()) return;
  const text = markdown ? noteMarkdown(store.state.notes) : JSON.stringify(store.state, null, 2);
  if (android) return mobileBackup(markdown ? "writeNotes" : "writeBackup", text);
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
    if (store.merge(raw)) message.value = "已补充缺失记录，原有笔记和进度已保留。";
  } catch { message.value = "备份格式无效或大于 16 MB，未改动原有数据。"; }
}
</script>

<template>
  <div class="comic-hub">
    <header class="shelf-heading">
      <h1>漫画书架</h1>
      <nav aria-label="漫画工具">
        <RouterLink to="/sources?type=manga"><AppIcon name="sliders" :size="16" />管理来源</RouterLink>
        <RouterLink to="/resources?type=manga"><AppIcon name="download" :size="16" />批量下载</RouterLink>
        <RouterLink v-if="desktop || android" to="/manga"><AppIcon name="archive" :size="16" />打包 CBZ</RouterLink>
      </nav>
    </header>

    <section class="comic-search" aria-label="查找漫画">
      <ComicShelfArt />
      <div class="search-body">
        <h2>今天想读什么？</h2>
        <form @submit.prevent="search">
          <div class="query">
            <AppIcon name="search" :size="19" />
            <input ref="searchInput" v-model="keyword" type="search" aria-label="搜索漫画" maxlength="160"
              placeholder="输入漫画名或简称" @input="lookup && keyword.trim() !== lookup && reset()" />
            <button v-if="keyword" type="button" aria-label="清空搜索" @click="clearSearch"><AppIcon name="close" :size="16" /></button>
          </div>
          <select :value="chineseOnly ? 'chinese-only' : selected" aria-label="漫画来源" @change="selectSource">
            <option v-if="chinese.length && enabled.some((s) => s.type === 'mangadex')" value="chinese-only">仅中文源</option>
            <option value="">{{ enabled.some((s) => s.type !== "mangadex" || store.state.includeDex) ? "聚合搜索" : "本地漫画" }}</option>
            <option v-for="s in enabled" :key="s.id" :value="s.id">{{ s.name }}{{ s.type === "mangadex" ? " · 备用" : "" }}</option>
          </select>
          <button class="comic-primary" type="submit" :disabled="!keyword.trim()">搜索漫画</button>
        </form>
        <div v-if="!sources.loading" class="source-options">
          <span v-if="enabled.length" class="source-count">已启用 {{ enabled.length }} 个来源</span>
          <label v-if="!chineseOnly && enabled.some((c) => c.type === 'mangadex')" title="聚合搜索和换源时查询 MangaDex">
            <input type="checkbox" :checked="store.state.includeDex" @change="setDex(!store.state.includeDex)" /> 包含 MangaDex
          </label>
          <details v-if="available.length" class="quick-enable" :open="!enabled.length">
            <summary><AppIcon name="down" :size="15" />{{ enabled.length ? "添加来源" : "启用在线来源" }}</summary>
            <div class="quick-list">
              <button v-for="c in available" :key="c.id" :disabled="!!adding" :aria-label="'启用 ' + c.name" @click="enable(c)">
                <AppIcon name="plus" :size="14" />{{ adding === c.id ? "启用中…" : c.name }}
              </button>
            </div>
          </details>
        </div>
      </div>
    </section>

    <p v-if="error || problem || store.error || sources.error" class="comic-notice" role="alert">
      <AppIcon name="warning" :size="17" />{{ error || problem || store.error || sources.error }}
      <button v-if="retryBook" class="text-link" @click="retryBook()">重试目录</button>
      <RouterLink v-if="retryBook" to="/sources?type=manga">管理来源</RouterLink>
    </p>
    <section v-if="loading" role="status" class="catalogue loading">
      <span>正在读取《{{ loading }}》的目录…</span><button class="text-link" @click="cancelBook">取消读取</button>
    </section>
    <section v-else-if="chapters" ref="catalogue" class="catalogue">
      <header class="book-heading">
        <ComicCover :title="chapters.work.title" :src="covers.get(comicKey(chapters.work))" />
        <div class="book-name">
          <small>{{ chapters.work.source }} · {{ chapters.chapters.length }} 个章节</small>
          <h2>{{ chapters.work.title }}</h2>
          <button v-if="lastRead" class="text-link" title="定位到上次阅读的章节" @click="locateProgress">上次读到 {{ lastRead.chapter }} · <span class="page-label">第 {{ lastRead.page }} 页</span><AppIcon name="down" :size="14" /></button>
        </div>
        <button class="comic-close" :aria-label="lookup ? '返回搜索结果' : '收起目录'" :title="lookup ? '返回搜索结果' : '收起目录'" @click="chapters = undefined"><AppIcon name="close" /></button>
        <div class="book-actions">
          <button @click="details(chapters)">作品详情与下载</button>
          <button class="comic-primary" :disabled="!startChapter" @click="startReading(chapters)"><AppIcon name="manga" :size="16" />{{ startLabel }}</button>
        </div>
      </header>
      <div v-if="multilingual" class="chapter-languages">
        <div v-if="languages.length > 1" class="categories" role="group" aria-label="章节语言">
          <button :aria-pressed="!language" @click="changeLanguage('')">全部语言</button>
          <button v-for="lang in languages" :key="lang" :aria-pressed="language === lang" @click="changeLanguage(lang)">{{ lang }}</button>
        </div>
        <small v-else-if="hasChinese">{{ languages[0] }}版</small>
        <small v-if="!hasChinese">此版本暂无中文章节{{ languages.length ? "，仅有" + languages.join("、") : "" }}</small>
        <button v-if="(chinese.length || suggestion) && (!hasChinese || languages.length > 1)"
          class="text-link" :disabled="!!adding" @click="searchChinese">
          {{ chinese.length ? (hasChinese ? "查找其他中文源" : "查找中文版") : "启用 " + suggestion?.name + " 查找中文版" }}<AppIcon name="right" :size="14" />
        </button>
      </div>
      <div class="chapter-tools">
        <div v-if="sections.length > 2" class="categories" role="group" aria-label="章节分类">
          <button v-for="g in sections" :key="g" :aria-pressed="group === g" @click="group = g">{{ g }}</button>
        </div>
        <strong v-else>章节目录</strong>
        <small v-if="language || filter || group !== '全部'">{{ shown.length }} 个章节</small>
        <div class="chapter-options">
          <input v-model="filter" type="search" aria-label="筛选漫画章节" placeholder="筛选话数或标题" />
          <button :aria-pressed="descending" @click="descending = !descending"><AppIcon name="sort" :size="16" />{{ descending ? "倒序" : "正序" }}</button>
        </div>
      </div>
      <div ref="chapterList" class="chapter-list">
        <button v-for="{ item, label } in shown" :key="item.id" :title="label" :aria-current="item.id === lastRead?.resourceId ? 'step' : undefined"
          @click="reader = { book: chapters, chapter: item }">
          {{ compactChapter(item) }}
          <small v-if="multilingual">{{ chapterLanguage(item) }}{{ item.volume != null ? " · 卷" + item.volume : "" }}</small>
        </button>
        <p v-if="!shown.length">没有符合条件的章节。
          <button v-if="narrowed" class="text-link" @click="changeLanguage(language)">清除章节筛选</button>
        </p>
      </div>
    </section>
    <section v-else-if="lookup && results.length" class="catalogue search-results" aria-label="漫画搜索结果">
      <header>
        <h2>搜索结果 <small>{{ matches.length }} 个在线版本</small></h2>
        <span v-if="pending" role="status">还有 {{ pending }} 个来源正在搜索…</span>
        <button class="comic-close" aria-label="关闭搜索结果" @click="clearSearch"><AppIcon name="close" /></button>
      </header>
      <div v-for="r in results" :key="r.id" class="result">
        <strong>{{ r.source }} <small>{{ r.multilingual ? "多语言" : "中文源" }}</small></strong>
        <div v-if="r.works.length" class="result-list">
          <button v-for="work in r.works" :key="comicKey(work)" :title="work.title" @click="openBook(work)">
            <ComicCover :src="work.cover" :title="work.title" />
            <span><b>{{ work.title }}</b> <small>{{ work.detail || "#" + work.itemId }}</small></span>
            <AppIcon name="right" :size="17" />
          </button>
        </div>
        <div v-else-if="r.error" class="source-failure">
          <details class="result-failure"><summary>暂时无法读取 <AppIcon name="down" :size="14" /></summary>{{ r.error }}</details>
          <button class="text-link" :aria-label="'重试 ' + r.source" @click="runSource(r)"><AppIcon name="refresh" :size="14" />重试</button>
        </div>
        <small v-else>{{ r.loading ? "正在搜索…" : "没有匹配作品" }}</small>
      </div>
      <div class="result"><strong>本地漫画</strong>
        <button v-if="localResults.length" class="text-link" @click="showLocal">查看 {{ localResults.length }} 本 <AppIcon name="right" :size="15" /></button>
        <small v-else>没有匹配作品</small>
      </div>
    </section>

    <p v-if="lookup && !requested.length && enabled.length" class="note-hint">本次只查了本地漫画。选中 MangaDex 或勾选「包含 MangaDex」可联网搜索。</p>
    <section id="comic-library" aria-label="我的漫画">
      <nav class="shelf-tabs" aria-label="漫画书架分类">
        <button v-for="(name, i) in tabs" :key="name" :aria-pressed="tab === name" @click="tab = name">
          <AppIcon :name="icons[i]" :size="17" />{{ name }}<small v-if="counts[i]" aria-hidden="true">{{ counts[i] }}</small>
        </button>
      </nav>
      <div v-if="tab !== '私人笔记' && (totalOnShelf > 12 || shelfQuery)" class="filter-shelf">
        <input v-model="shelfQuery" type="search" :aria-label="'筛选' + tab" placeholder="在书架中筛选，不联网" />
        <span>{{ activeCount }} / {{ totalOnShelf }}</span>
      </div>
      <div v-if="tab === '我的收藏' && removedFavorite" class="removed-feedback" role="status">
        已取消收藏《{{ removedFavorite.title }}》
        <button class="text-link" @click="undoFavorite">撤销</button>
      </div>
      <div v-if="tab === '继续阅读'" class="shelf">
        <button v-for="h in history.slice(0, limit)" :key="comicKey(h.work)" class="tile" @click="openBook(h.work, h.resourceId)">
          <ComicCover :title="h.work.title" :src="covers.get(comicKey(h.work))" />
          <span><strong>{{ h.work.title }}</strong><small>{{ h.work.source }} · {{ h.chapter }} · <span class="page-label">第 {{ h.page }} 页</span></small></span>
          <AppIcon name="right" :size="18" />
        </button>
      </div>
      <div v-else-if="tab === '我的收藏'" class="shelf">
        <div v-for="w in favorites.slice(0, limit)" :key="comicKey(w)" class="favorite-entry">
          <button class="tile" @click="openBook(w)">
            <ComicCover :title="w.title" :src="covers.get(comicKey(w))" />
            <span><strong>{{ w.title }}</strong><small>{{ w.source }}</small></span>
          </button>
          <button class="unfavorite" :aria-label="'取消收藏 ' + w.title + ' · ' + w.source" title="取消收藏" @click="removeFavorite(w)">
            <AppIcon name="bookmark" :size="18" />
          </button>
        </div>
      </div>
      <template v-else-if="tab === '本地漫画'">
        <div v-if="android" class="local-actions android-import">
          <button class="comic-primary" :disabled="documentBusy" @click="importComic"><AppIcon name="plus" :size="17" />{{ documentBusy ? "正在导入…" : "导入 CBZ / ZIP" }}</button>
          <small>复制到应用内，原文件保留。卸载应用会删除副本。</small>
          <span v-if="importMessage" role="status">{{ importMessage }}</span>
          <RouterLink v-if="importedId" :to="{ path: '/viewer/local/' + encodeURIComponent(importedId), query: { from: 'comic-shelf' } }">立即阅读</RouterLink>
        </div>
        <div v-if="desktop && localBooks.length" class="local-actions"><RouterLink to="/library"><AppIcon name="plus" :size="16" />导入 CBZ / ZIP</RouterLink></div>
        <div class="shelf">
          <RouterLink v-for="t in localBooks.slice(0, limit)" :key="t.id" class="tile" :to="{ path: '/viewer/local/' + encodeURIComponent(t.id), query: { from: 'comic-shelf' } }">
            <ComicCover :title="t.title" /><span><strong>{{ t.title }}</strong><small>{{ t.sourceName }}</small></span><AppIcon name="right" :size="18" />
          </RouterLink>
        </div>
      </template>
      <template v-else>
        <div class="note-actions">
          <input v-model="noteFilter" type="search" aria-label="搜索笔记" placeholder="搜索书名、标签或感想" />
          <button :disabled="documentBusy || !store.state.notes.length" @click="download(true)"><AppIcon name="download" :size="16" />导出 Markdown</button>
          <button :disabled="documentBusy" @click="download(false)">备份漫画记录</button>
          <button v-if="android" :disabled="documentBusy" @click="mobileBackup('readBackup')">合并备份</button>
          <label v-else class="import-note">合并备份<input type="file" accept=".json" @change="restore" /></label>
        </div>
        <p class="note-hint">备份包含笔记、在线历史、收藏和偏好。合并只补充缺失的记录。</p>
        <p v-if="message" class="note-hint" role="status">{{ message }}</p>
        <div class="shelf">
          <article v-for="n in notes.slice(0, limit)" :key="noteKey(n)" class="tile note-card">
            <button class="note-content" @click="note = n">
              <small><time>{{ n.updated.slice(0, 10) }}</time><span v-if="n.rating"><AppIcon name="star" :size="14" />{{ n.rating }}/10</span></small>
              <strong>{{ noteLabel(n) }}</strong>
              <span v-if="n.body" class="excerpt">{{ n.body }}</span>
              <small v-if="n.status || n.tags">{{ [n.status, n.tags].filter(Boolean).join(" · ") }}</small>
            </button>
            <div class="note-links">
              <button class="text-link" @click="note = n"><AppIcon name="note" :size="15" />编辑</button>
              <RouterLink v-if="localNoteLink(n)" class="text-link" :to="localNoteLink(n)!">本地阅读</RouterLink>
              <button v-if="onlineWorks.has(n.edition)" class="text-link" @click="openOnlineNote(n)">
                {{ n.page ? "回到这一页" : n.chapterId ? "打开章节" : "打开目录" }}<AppIcon name="arrow" :size="15" />
              </button>
            </div>
          </article>
        </div>
      </template>
      <button v-if="activeCount > limit" class="load-more" @click="limit += 36">
        显示更多 · 还有 {{ activeCount - limit }} 条<AppIcon name="down" :size="16" />
      </button>
      <div v-if="!activeCount" class="empty-shelf">
        <div><AppIcon :name="icons[tabs.indexOf(tab)]" :size="29" /></div>
        <template v-if="tab === '私人笔记'">
          <h3>没有匹配的笔记。</h3><p>{{ noteFilter ? "试试其他关键词。" : "阅读时可以为作品、章节或某一页写下感想。" }}</p>
        </template>
        <template v-else-if="lookup || shelfQuery"><h3>「{{ tab }}」中没有匹配的漫画</h3><button class="text-link" @click="clearSearch">清除搜索条件</button></template>
        <template v-else-if="tab === '本地漫画'">
          <h3>还没有本地漫画</h3><p>下载的漫画会出现在这里。</p>
          <RouterLink v-if="desktop" to="/library">导入 CBZ / ZIP <AppIcon name="arrow" :size="16" /></RouterLink>
        </template>
        <template v-else>
          <h3>{{ tab === "我的收藏" ? "还没有收藏的版本" : "还没有阅读记录" }}</h3>
          <p>{{ tab === "我的收藏" ? "阅读时点「收藏此版」，下次就能从这里打开目录。" : "打开一本漫画后，就能从上次读到的那一页继续。" }}</p>
          <RouterLink to="/?type=manga">浏览漫画推荐 <AppIcon name="arrow" :size="16" /></RouterLink>
        </template>
      </div>
    </section>
    <ComicNotes v-if="note" :note="note" @close="note = undefined" />
    <ComicReader v-if="reader" :initial="reader.book" :chapter="reader.chapter" :start="reader.start" @switched="updateBook" @close="reader = undefined" />
  </div>
</template>

<style scoped src="./comic-shelf.css"></style>
