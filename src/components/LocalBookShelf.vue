<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import { open } from "@tauri-apps/plugin-dialog";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { RouterLink } from "vue-router";
import type { Media } from "@/domain/media";
import { downloadOutputPathKey, getCompletedDownloadOutputs } from "@/domain/download-output";
import type { LocalDownloadTask } from "@/domain/local-download";
import {
  BOOK_EXTENSIONS, FILE_REVIEW_LIMIT, bookContentKey, bookDraft, bookExtension, bookProbeTarget, isBookFile,
  matchBookRepairs, referencedBookContentKeys, type BookImportDraft, type BookProbeTarget, type BookRepairMatch, type BookRepairRequest,
} from "@/domain/local-book-library";
import { registeredBookFingerprint } from "@/domain/recent-reading";
import { checkLocalMediaFiles } from "@/infrastructure/media/local-viewer-service";
import { createLibraryFileScanner } from "@/infrastructure/organizer/local-file-scanner";
import { isAndroidRuntime, isTauriRuntime } from "@/shared/runtime";
import { loadSettings } from "@/shared/settings";
import { useDownloadStore } from "@/stores/download";
import { useLocalDownloadStore } from "@/stores/local-download";

defineProps<{ catalogue: readonly Media[] }>();

const local = useLocalDownloadStore();
const downloads = useDownloadStore();
const desktop = isTauriRuntime() && !isAndroidRuntime();
const rows = ref<BookImportDraft[]>([]);
const duplicateComic = ref<BookImportDraft>();
const repairs = ref<Array<BookRepairMatch & { selected: boolean }>>([]);
const dropZone = ref<HTMLElement>();
const hovering = ref(false);
const busy = ref(false);
const message = ref("");
const error = ref("");
const search = ref("");
const limit = ref(40);
const registered = computed(() => local.tasks.filter((task) => task.stage === "completed" && task.libraryReference));
const visible = computed(() => {
  const query = search.value.trim().toLowerCase();
  return registered.value.filter((task) => !query || [task.title, task.outputPath].some((part) => part.toLowerCase().includes(query)));
});
let unlisten: (() => void) | undefined;
let disposed = false;

onMounted(() => {
  local.initialize();
  if (!desktop) return;
  void getCurrentWebview().onDragDropEvent(({ payload }) => {
    if (payload.type === "leave") { hovering.value = false; return; }
    const boundary = dropZone.value?.getBoundingClientRect();
    const x = payload.position.x / window.devicePixelRatio;
    const y = payload.position.y / window.devicePixelRatio;
    const inside = Boolean(boundary && x >= boundary.left && x <= boundary.right && y >= boundary.top && y <= boundary.bottom);
    hovering.value = inside && payload.type !== "drop";
    if (inside && payload.type === "drop") {
      void perform(async () => previewImport(payload.paths, "drop"));
    }
  }).then((stop) => { if (disposed) stop(); else unlisten = stop; }).catch(() => { /* File and folder selectors remain available. */ });
});
onBeforeUnmount(() => { disposed = true; unlisten?.(); });

async function perform(action: () => Promise<void>): Promise<void> {
  if (busy.value) return;
  busy.value = true;
  message.value = "";
  error.value = "";
  try { await action(); }
  catch (cause) { error.value = cause instanceof Error ? cause.message : String(cause); }
  finally { busy.value = false; }
}

async function chooseImport(mode: "files" | "folder"): Promise<void> {
  await perform(async () => {
    const picked = mode === "folder"
      ? await open({ directory: true, multiple: false, title: "选择要导入的书籍目录" })
      : await open({ multiple: true, title: "选择要导入的书籍", filters: [{ name: "本地书籍", extensions: BOOK_EXTENSIONS }] });
    if (picked) await previewImport(Array.isArray(picked) ? picked : [picked], mode);
  });
}

function claimedPaths(): Set<string> {
  const settings = loadSettings();
  const roots = [settings.libraryDirectory, settings.incomingDirectory, settings.downloadDirectory].filter(Boolean);
  return new Set([
    ...local.tasks.flatMap((task) => local.ownedOutputPath(task.id) || local.isRunning(task.id) ? [task.outputPath] : []),
    ...downloads.tasks.flatMap((task) => getCompletedDownloadOutputs(task, roots).map(({ path }) => path)),
  ].map((path) => downloadOutputPathKey(path) ?? path));
}

async function previewImport(paths: readonly string[], mode: "files" | "folder" | "drop"): Promise<void> {
  if (paths.length > FILE_REVIEW_LIMIT) throw new Error("一次最多复核 100 个文件或目录。");
  rows.value = [];
  duplicateComic.value = undefined;
  repairs.value = [];
  await downloads.initialize();
  const collected: string[] = [];
  let skipped = 0;
  for (const path of paths) {
    if (mode === "files" || mode === "drop" && isBookFile(path)) { collected.push(path); continue; }
    try {
      const scanned = await createLibraryFileScanner().scan(path, false);
      collected.push(...scanned.filter((file) => isBookFile(file.path)).map((file) => file.path));
    } catch (cause) {
      if (mode !== "drop") throw cause;
      skipped++;
    }
  }
  const known = claimedPaths();
  const targets: BookProbeTarget[] = [];
  for (const path of collected) {
    const target = bookProbeTarget(path);
    const key = downloadOutputPathKey(path) ?? path;
    if (!target || known.has(key) || targets.length >= FILE_REVIEW_LIMIT) { skipped++; continue; }
    known.add(key);
    targets.push(target);
  }
  const checked = targets.length ? await checkLocalMediaFiles(targets, true) : [];
  if (!checked) throw new Error("无法核对所选文件。");
  const content = referencedBookContentKeys(local.tasks);
  rows.value = targets.flatMap((target, index) => {
    const fingerprint = checked[index];
    const key = fingerprint && bookContentKey(target.path, fingerprint);
    if (!fingerprint || !key) { skipped++; return []; }
    if (content.has(key)) {
      if (mode !== "folder" && paths.length === 1 && collected.length === 1 && bookExtension(target.path) === "cbz") {
        duplicateComic.value = { ...bookDraft({ ...target, fingerprint }), allowDuplicateComic: true };
      }
      skipped++; return [];
    }
    content.add(key);
    return [bookDraft({ ...target, fingerprint })];
  });
  if (duplicateComic.value) message.value = "书架已有大小和 SHA-256 相同的漫画。";
  else if (!rows.value.length) message.value = "没有可以登记的新书。旧书移动了位置时，请使用“找回移动的文件”。";
  else if (skipped) message.value = "已跳过 " + skipped + " 项重复、不可读取或本批上限之外的文件。可缩小范围分批导入。";
}

function confirmImport(): void {
  void perform(async () => {
    const selected = rows.value.filter((book) => book.selected);
    const known = claimedPaths();
    if (selected.some(({ path }) => known.has(downloadOutputPathKey(path) ?? path))) throw new Error("已有任务使用同一文件，请重新预览。");
    const ids = await local.importBooks(selected);
    rows.value = [];
    message.value = "已登记 " + ids.length + " 个可阅读文件。";
  });
}

function chooseRepair(): void {
  void perform(async () => {
    const folder = await open({ directory: true, multiple: false, title: "选择书籍移动后的目录" });
    if (!folder || Array.isArray(folder)) return;
    rows.value = [];
    repairs.value = [];
    await downloads.initialize();
    const books = local.tasks.filter((task) => task.stage === "completed" && isBookFile(task.outputPath) && local.ownedOutputPath(task.id) === task.outputPath);
    const knownBooks = books.flatMap((book) => {
      const before = registeredBookFingerprint(localStorage, book);
      return before ? [{ book, before }] : [];
    });
    const oldStatus = await checkLocalMediaFiles(knownBooks.map(({ book }) => ({ path: book.outputPath, allowedRoot: book.directory })));
    if (!oldStatus) throw new Error("无法核对原文件位置。");
    const missing: BookRepairRequest[] = knownBooks.flatMap(({ book, before }, index) => oldStatus[index] === null
      ? [{ taskId: book.id, title: book.title, path: book.outputPath, before }] : []);
    if (!missing.length) { message.value = "目前没有可凭内容指纹找回的本地书籍。"; return; }
    const scanned = await createLibraryFileScanner().scan(folder, false);
    const known = claimedPaths();
    const missingSizes = new Set(missing.map((item) => bookExtension(item.path) + ":" + item.before.sizeBytes));
    const targets = scanned.flatMap((file) => {
      const key = downloadOutputPathKey(file.path) ?? file.path;
      if (known.has(key) || !missingSizes.has(bookExtension(file.path) + ":" + file.sizeBytes)) return [];
      known.add(key);
      const target = bookProbeTarget(file.path);
      return target ? [target] : [];
    });
    if (targets.length > FILE_REVIEW_LIMIT) throw new Error("待校验文件超过 100 个。请选择更具体的目录。");
    const checked = await checkLocalMediaFiles(targets, true);
    if (!checked) throw new Error("无法核对新目录里的文件。");
    const found = matchBookRepairs(missing, targets.flatMap((item, index) => {
      const fingerprint = checked[index];
      return fingerprint ? [{ ...item, fingerprint }] : [];
    }));
    repairs.value = found.map((match) => ({ ...match, selected: true }));
    if (!found.length) message.value = "未找到唯一的同内容文件。请检查目录或移除重复副本后重试。";
    else if (missing.length > found.length) message.value = "还有 " + (missing.length - found.length) + " 个原位置无法匹配到唯一文件。";
  });
}

function confirmRepair(): void {
  void perform(async () => {
    const selected = repairs.value.filter((item) => item.selected);
    const known = claimedPaths();
    if (selected.some(({ destination }) => known.has(downloadOutputPathKey(destination.path) ?? destination.path))) {
      throw new Error("已有任务使用新的文件位置，请重新预览。");
    }
    await local.relinkBooks(selected);
    repairs.value = [];
    message.value = "已更新 " + selected.length + " 个阅读入口。";
  });
}

function removeBook(task: LocalDownloadTask): void {
  if (window.confirm("移除这条书架登记？文件仍保留在原位置。")) {
    void perform(async () => local.remove(task, false));
  }
}
</script>

<template>
  <section class="local-book-shelf card" aria-labelledby="local-book-shelf-title">
    <header class="local-book-header">
      <h2 id="local-book-shelf-title">本地书架</h2>
      <RouterLink to="/library/search" class="ghost-button">搜索书库正文</RouterLink>
    </header>
    <div v-if="desktop" ref="dropZone" class="book-drop" :class="{ 'book-drop-active': hovering }">
      <p>将 TXT、EPUB、CBZ 或漫画 ZIP 文件或目录拖到这里。文件留在原位置。</p>
      <div class="book-actions">
        <button :disabled="busy" type="button" class="ghost-button" @click="chooseImport('files')">选择文件</button>
        <button :disabled="busy" type="button" class="ghost-button" @click="chooseImport('folder')">选择目录</button>
        <button :disabled="busy" type="button" class="ghost-button" @click="chooseRepair">找回移动的文件</button>
      </div>
    </div>
    <p v-else-if="isAndroidRuntime()" class="muted">到 <RouterLink to="/comics?tab=local">本地漫画</RouterLink> 导入 CBZ 或 ZIP 漫画。</p>
    <p v-else class="muted">在 Windows 桌面端可导入文件或找回移动的书籍。</p>
    <p v-if="busy" class="muted" role="status">正在核对文件…</p>
    <p v-if="message" role="status">{{ message }}</p>
    <p v-if="error || local.error" class="error-message" role="alert">{{ error || local.error }}</p>

    <div v-if="duplicateComic" class="book-actions">
      <button type="button" @click="duplicateComic = undefined; message = '已跳过重复漫画。'">跳过</button>
      <button type="button" @click="rows = [duplicateComic]; duplicateComic = undefined; message = '请确认这个副本的版本标签。'">仍然导入</button>
    </div>
    <form v-if="rows.length" class="book-review" @submit.prevent="confirmImport">
      <h3>导入预览</h3>
      <fieldset v-for="book in rows" :key="book.path" :disabled="busy" class="book-preview-item">
        <legend>{{ book.path.split(/[\\/]/).pop() }}</legend>
        <label class="book-checkbox"><input v-model="book.selected" type="checkbox" /> 导入此文件</label>
        <label>作品名<input v-model.trim="book.title" :required="book.selected" maxlength="150" /></label>
        <label>卷章编号<input v-model.number="book.unitNumber" type="number" min="0" max="100000" step="any" placeholder="可留空" /></label>
        <label>版本标签<input v-model.trim="book.edition" maxlength="80" placeholder="如重译版" /></label>
        <label>关联收藏作品
          <select v-model="book.mediaId">
            <option value="">独立登记</option>
            <option v-for="item in catalogue.filter(({ type }) => type === (bookExtension(book.path) === 'cbz' ? 'manga' : 'novel'))" :key="item.id" :value="item.id">{{ item.title }}</option>
          </select>
        </label>
      </fieldset>
      <div class="book-actions">
        <button class="primary-button" type="submit" :disabled="busy || !rows.some(({ selected }) => selected)">确认导入</button>
        <button class="ghost-button" type="button" :disabled="busy" @click="rows = []">取消</button>
      </div>
    </form>

    <form v-if="repairs.length" class="book-review" @submit.prevent="confirmRepair">
      <h3>同内容文件匹配</h3>
      <label v-for="repair in repairs" :key="repair.taskId" class="book-repair-row">
        <input v-model="repair.selected" :disabled="busy" type="checkbox" />
        <span><strong>{{ repair.title }}</strong><small>原位置 {{ repair.path }}</small><small>新位置 {{ repair.destination.path }}</small></span>
      </label>
      <div class="book-actions">
        <button class="primary-button" type="submit" :disabled="busy || !repairs.some(({ selected }) => selected)">确认更新阅读入口</button>
        <button class="ghost-button" type="button" :disabled="busy" @click="repairs = []">取消</button>
      </div>
    </form>

    <div v-if="registered.length" class="registered-books">
      <label>筛选本地书籍<input v-model="search" type="search" placeholder="作品名或文件路径" @input="limit = 40" /></label>
      <div v-for="book in visible.slice(0, limit)" :key="book.id" class="book-file-row">
        <div><strong>{{ book.title }}</strong><small>{{ book.outputPath }}</small></div>
        <div class="book-actions">
          <RouterLink v-if="local.ownedOutputPath(book.id)" :to="'/viewer/local/' + encodeURIComponent(book.id)" class="small-button">阅读</RouterLink>
          <button v-if="desktop" type="button" class="small-button" :disabled="busy" @click="removeBook(book)">移除登记</button>
        </div>
      </div>
      <p v-if="!visible.length" class="muted">没有匹配的书籍。</p>
      <button v-if="visible.length > limit" type="button" class="ghost-button" @click="limit += 40">显示更多书籍</button>
    </div>
  </section>
</template>

<style scoped>
.local-book-shelf{margin:1.25rem 0;padding:1rem 1.1rem;display:grid;gap:.75rem}
.local-book-header,.book-actions,.book-file-row{display:flex;align-items:center;gap:.6rem;flex-wrap:wrap}
.local-book-header,.book-file-row{justify-content:space-between}
.local-book-header h2,.book-review h3,.local-book-shelf p{margin:0}
.local-book-header h2{font-size:1rem}
.book-drop{display:grid;justify-items:start;gap:.6rem;padding:.8rem 1rem;border:1px dashed var(--border,#d9cbe5);border-radius:10px}
.book-drop-active{background:var(--accent-soft,#f2e9f7);border-color:var(--accent,#795c95)}
.book-review,.registered-books{display:grid;gap:.65rem}
.book-preview-item{display:flex;align-items:end;flex-wrap:wrap;gap:.55rem;padding:.65rem;border:1px solid var(--border,#e9e1ee);border-radius:8px;margin:0}
.book-preview-item legend,.book-file-row small,.book-repair-row small{overflow-wrap:anywhere}
.book-preview-item label,.registered-books label{display:grid;gap:.25rem}
.book-preview-item .book-checkbox{display:flex;align-items:center;align-self:center;gap:.3rem}
.book-preview-item input[type=number]{width:7.5rem}
.book-repair-row{display:flex;gap:.5rem;align-items:start}
.book-file-row{border-top:1px solid var(--border,#e9e1ee);padding:.5rem 0}
.book-file-row div:first-child{min-width:0}
.book-file-row small,.book-repair-row small{display:block;color:var(--muted,#715e7b)}
</style>
