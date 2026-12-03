<script setup lang="ts">
import { computed, onBeforeUnmount, ref, shallowRef } from "vue";
import { RouterLink } from "vue-router";
import { bookResultRoute, bookSearchTerm, findBookText, matchesReadingNote, searchableBooks, type SearchableBook } from "@/domain/book-content-search";
import { parseEpubDocument, parseNovelText } from "@/domain/novel-reader";
import { describeReadingLocation, parseReadingNotes, READING_NOTES_STORAGE_KEY, sameReadingNoteFile, type ReadingNote } from "@/domain/reading-notes";
import { checkLocalMediaFiles, closeLocalViewer, prepareLocalViewer } from "@/infrastructure/media/local-viewer-service";
import { isTauriRuntime } from "@/shared/runtime";
import { loadSettings } from "@/shared/settings";
import { useDownloadStore } from "@/stores/download";
import { useLocalDownloadStore } from "@/stores/local-download";

type Scope = "all" | "text" | "notes";
type Hit = {
  key: string;
  book: SearchableBook;
  detail: string;
  excerpt: string;
  kind: "正文" | "批注";
  route: ReturnType<typeof bookResultRoute>;
};
const BATCH_SIZE = 25;
const RESULT_LIMIT = 150;
const localDownloads = useLocalDownloadStore();
const downloads = useDownloadStore();
const query = ref("");
const scope = ref<Scope>("all");
const loading = ref(false);
const started = ref(false);
const stopped = ref(false);
const error = ref("");
const unavailable = ref(0);
const cursor = ref(0);
const hits = shallowRef<Hit[]>([]);
const books = shallowRef<SearchableBook[]>([]);
const missingNotes = shallowRef<ReadingNote[]>([]);
const native = isTauriRuntime();
let notesByOwner = new Map<string, ReadingNote[]>();
let noteMatches: ReadingNote[] = [];
let foundNoteIds = new Set<string>();
let activeTerm = "";
let activeScope: Scope = "all";
let request = 0;
let scanAbort: AbortController | undefined;

const canContinue = computed(() => started.value && cursor.value < books.value.length && hits.value.length < RESULT_LIMIT);

function ownerKey(owner: Pick<SearchableBook, "collection" | "id" | "kind">): string {
  return JSON.stringify([owner.collection, owner.id, owner.kind]);
}

function cancel(): void {
  request++;
  scanAbort?.abort();
  loading.value = false;
  stopped.value = true;
}

onBeforeUnmount(() => { request++; scanAbort?.abort(); });

async function startSearch(): Promise<void> {
  const entered = bookSearchTerm(query.value);
  if (!entered || loading.value || !native) return;
  const token = ++request;
  const controller = new AbortController();
  scanAbort = controller;
  loading.value = true;
  started.value = true;
  stopped.value = false;
  error.value = "";
  unavailable.value = 0;
  cursor.value = 0;
  hits.value = [];
  books.value = [];
  missingNotes.value = [];
  foundNoteIds = new Set();
  activeTerm = entered;
  activeScope = scope.value;
  try {
    noteMatches = activeScope === "text" ? [] : parseReadingNotes(localStorage.getItem(READING_NOTES_STORAGE_KEY))
      .filter((note) => matchesReadingNote(note, entered));
    notesByOwner = new Map();
    for (const note of noteMatches) {
      const key = ownerKey(note);
      const ownerNotes = notesByOwner.get(key) ?? [];
      ownerNotes.push(note);
      notesByOwner.set(key, ownerNotes);
    }
    localDownloads.initialize();
    try { await downloads.initialize(); } catch { if (token === request) unavailable.value++; }
    if (token !== request) return;
    const settings = loadSettings();
    books.value = searchableBooks({ localTasks: localDownloads.tasks, engineTasks: downloads.tasks,
      ownedLocalOutput: localDownloads.ownedOutputPath,
      configuredRoots: [settings.libraryDirectory, settings.incomingDirectory, settings.downloadDirectory].filter(Boolean),
    }).filter((book) => (activeScope !== "notes" && book.kind === "text") || notesByOwner.has(ownerKey(book)));
    await scanBatch(token, controller.signal);
  } catch (cause) {
    if (token === request) error.value = cause instanceof Error ? cause.message : "无法读取书架。";
  } finally {
    if (scanAbort === controller) scanAbort = undefined;
    if (token === request) loading.value = false;
  }
}

async function nextBatch(): Promise<void> {
  if (loading.value || !canContinue.value) return;
  stopped.value = false;
  loading.value = true;
  const token = ++request;
  const controller = new AbortController();
  scanAbort = controller;
  try { await scanBatch(token, controller.signal); }
  finally {
    if (scanAbort === controller) scanAbort = undefined;
    if (token === request) loading.value = false;
  }
}

async function scanBatch(token: number, signal: AbortSignal): Promise<void> {
  const end = Math.min(cursor.value + BATCH_SIZE, books.value.length);
  while (cursor.value < end && hits.value.length < RESULT_LIMIT && token === request) {
    const book = books.value[cursor.value];
    try {
      const matches = await searchBook(book, activeTerm, activeScope, token, signal);
      if (token !== request) return;
      hits.value = [...hits.value, ...matches].slice(0, RESULT_LIMIT);
    } catch { if (token === request) unavailable.value++; }
    if (token !== request) return;
    cursor.value++;
  }
  if (cursor.value >= books.value.length && token === request) missingNotes.value = noteMatches.filter((note) => !foundNoteIds.has(note.noteId)).slice(0, 50);
}

async function searchBook(book: SearchableBook, term: string, selectedScope: Scope, token: number, signal: AbortSignal): Promise<Hit[]> {
  const includeText = selectedScope !== "notes" && book.kind === "text";
  // The reader owns every prepared handle. Release a single file before reading the next.
  const opened = includeText ? await prepareLocalViewer(book, { signal }) : undefined;
  try {
    const fingerprint = opened ?? (await checkLocalMediaFiles([book], true))?.[0];
    if (token !== request) return [];
    if (!fingerprint) throw new Error("文件不可用");
    const results: Hit[] = [];
    const key = JSON.stringify([book.collection, book.id, book.path]);
    for (const note of notesByOwner.get(ownerKey(book)) ?? []) {
      if (foundNoteIds.has(note.noteId) || !sameReadingNoteFile(note, { ...book, contentSha256: fingerprint.contentSha256 })) continue;
      foundNoteIds.add(note.noteId);
      results.push({ key: `${key}:note:${note.noteId}`, book, detail: describeReadingLocation(note.location, note.chapter),
        excerpt: note.note || note.excerpt || "书签", kind: "批注", route: bookResultRoute(book, fingerprint, note.location) });
    }
    if (opened) {
      const novel = opened.epub ? parseEpubDocument(opened.epub) : parseNovelText(opened.text ?? "");
      for (const match of findBookText(novel, term)) {
        results.push({ key: `${key}:text:${JSON.stringify(match.location)}`, book, detail: describeReadingLocation(match.location, match.chapter),
          excerpt: match.excerpt, kind: "正文", route: bookResultRoute(book, fingerprint, match.location) });
      }
    }
    return results;
  } finally { if (opened) await closeLocalViewer(opened.sessionId).catch(() => undefined); }
}
</script>

<template>
  <section class="book-search-page">
    <header><RouterLink to="/library">← 返回书架</RouterLink><h1>离线正文搜索</h1><p>搜索书架里已登记的 TXT、EPUB 正文和阅读批注。</p></header>
    <form class="search-form card" @submit.prevent="startSearch">
      <label class="search-term">关键词<input v-model="query" :disabled="loading || !native" type="search" maxlength="120" required placeholder="例如人物名、地点或一段对白" /></label>
      <label>搜索范围<select v-model="scope" :disabled="loading || !native"><option value="all">正文和批注</option><option value="text">仅正文</option><option value="notes">仅批注与书签</option></select></label>
      <button class="primary-button" type="submit" :disabled="loading || !query.trim() || !native">搜索</button>
      <button v-if="loading" class="ghost-button" type="button" @click="cancel">停止搜索</button>
    </form>
    <p v-if="!native" role="status">请在 ACGN Hub 应用中搜索本地书籍。</p>
    <p v-if="error" role="alert">{{ error }}</p>
    <p v-if="started && !error" class="search-status" role="status">
      <span v-if="loading">正在搜索</span><span v-else-if="stopped">搜索已停止</span><span v-else>本批已搜索</span>
      {{ cursor }} / {{ books.length }} 份文件，{{ hits.length }} 条结果<span v-if="unavailable">，{{ unavailable }} 份暂不可读</span>
    </p>
    <ol v-if="hits.length" class="search-results">
      <li v-for="hit in hits" :key="hit.key" class="card">
        <RouterLink :to="hit.route"><strong>{{ hit.book.title }}</strong><span v-if="hit.book.unit"> · {{ hit.book.unit }}</span><span> · {{ hit.detail }}</span></RouterLink>
        <p><span class="hit-kind">{{ hit.kind }}</span>{{ hit.excerpt }}</p>
      </li>
    </ol>
    <p v-else-if="started && !loading && !canContinue && !missingNotes.length && !error">这次没有找到匹配的段落或批注。</p>
    <button v-if="canContinue" class="ghost-button" type="button" :disabled="loading" @click="nextBatch">继续搜索剩余文件</button>
    <p v-if="hits.length >= RESULT_LIMIT" class="muted">已达到 150 条结果，请缩小搜索范围。</p>
    <section v-if="missingNotes.length" class="search-detached card" aria-label="原文件暂不可用的批注">
      <h2>原文件暂不可用的批注</h2>
      <ul><li v-for="note in missingNotes" :key="note.noteId"><strong>{{ note.title }} · {{ describeReadingLocation(note.location, note.chapter) }}</strong><p>{{ note.note || note.excerpt || '书签' }}</p></li></ul>
    </section>
  </section>
</template>

<style scoped>
.book-search-page { display:grid; gap:16px; max-width:1050px; margin-inline:auto; }
.book-search-page h1 { margin:.5em 0 .25em; }
.book-search-page header p,.search-status,.search-results p,.search-detached p { margin:.35em 0 0; }
.search-form { display:flex; align-items:end; flex-wrap:wrap; gap:12px; padding:15px; }
.search-form label { display:grid; gap:5px; font-size:.88rem; }
.search-term { flex:1 1 240px; }
.search-form input,.search-form select { height:2.45rem; border:1px solid var(--border,#e3d8ec); border-radius:7px; background:var(--surface,#fff); padding:0 .7rem; color:inherit; font:inherit; }
.search-status { color:var(--muted,#72637b); }
.search-results { display:grid; gap:8px; list-style:none; padding:0; margin:0; }
.search-results li,.search-detached { padding:12px 15px; }
.search-results p,.search-detached p { white-space:pre-wrap; overflow-wrap:anywhere; }
.hit-kind { display:inline-block; margin-right:8px; font-size:.75rem; color:var(--muted,#72637b); }
.search-detached ul { padding-inline-start:1.25em; }
.search-detached li + li { margin-top:.75rem; }
</style>
