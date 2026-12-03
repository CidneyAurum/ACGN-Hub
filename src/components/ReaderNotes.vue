<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { invoke } from "@tauri-apps/api/core";
import {
  describeReadingLocation, parseReadingNotes, READING_NOTE_MAX_LENGTH, READING_NOTES_CHANGED, READING_NOTES_LIMIT,
  READING_NOTES_STORAGE_KEY, readingNotesMarkdown, sameReadingNoteFile, type ReadingLocation, type ReadingNote, type ReadingNoteIdentity,
} from "@/domain/reading-notes";
import { isAndroidRuntime, isTauriRuntime, newId } from "@/shared/runtime";

const props = defineProps<{
  identity: ReadingNoteIdentity;
  title: string;
  capture: () => Pick<ReadingNote, "location" | "chapter" | "excerpt"> | undefined;
}>();
const emit = defineEmits<{ jump: [location: ReadingLocation]; visibility: [open: boolean] }>();
const records = ref<ReadingNote[]>([]);
const draft = ref<ReadingNote>();
const editing = ref(false);
const editor = ref<HTMLTextAreaElement>();
const markdownPreview = ref("");
const exportArea = ref<HTMLTextAreaElement>();
const error = ref("");
const notice = ref("");
const busy = ref(false);
const confirmingDelete = ref("");
const current = computed(() => records.value.filter((note) => sameReadingNoteFile(note, props.identity)));

function refresh(): void {
  try { records.value = parseReadingNotes(localStorage.getItem(READING_NOTES_STORAGE_KEY)); }
  catch { error.value = "暂时无法读取书签。"; }
}

function storageChanged(event: StorageEvent): void {
  if (event.storageArea === localStorage && (event.key === null || event.key === READING_NOTES_STORAGE_KEY)) refresh();
}

function reportVisibility(event: Event): void {
  emit("visibility", (event.currentTarget as HTMLDetailsElement).open);
}

function reset(): void {
  draft.value = undefined; editing.value = false; markdownPreview.value = ""; error.value = ""; notice.value = ""; confirmingDelete.value = "";
}

watch(() => JSON.stringify(props.identity), reset);
onMounted(() => {
  refresh();
  window.addEventListener("storage", storageChanged);
  window.addEventListener(READING_NOTES_CHANGED, refresh);
});
onBeforeUnmount(() => {
  window.removeEventListener("storage", storageChanged);
  window.removeEventListener(READING_NOTES_CHANGED, refresh);
});

function edit(item: ReadingNote, existing = true): void {
  reset();
  draft.value = { ...item };
  editing.value = existing;
  void nextTick(() => editor.value?.focus());
}

function add(): void {
  const captured = props.capture();
  if (!captured) { error.value = "当前正文或页面尚不可用，请加载完成后再添加。"; return; }
  const now = Date.now();
  edit({ ...props.identity, ...captured, title: props.title.trim().slice(0, 300) || "未命名作品", noteId: newId(), note: "", createdAt: now, updatedAt: now }, false);
}

async function write(change: (stored: ReadingNote[]) => ReadingNote[], identity: ReadingNoteIdentity): Promise<boolean> {
  if (busy.value) return false;
  busy.value = true; error.value = "";
  try {
    const apply = () => {
      if (!sameReadingNoteFile(identity, props.identity)) return false;
      const stored = parseReadingNotes(localStorage.getItem(READING_NOTES_STORAGE_KEY));
      const next = change(stored);
      localStorage.setItem(READING_NOTES_STORAGE_KEY, JSON.stringify(next));
      window.dispatchEvent(new Event(READING_NOTES_CHANGED));
      return true;
    };
    return navigator.locks ? await navigator.locks.request(READING_NOTES_STORAGE_KEY, apply) : apply();
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : "书签暂时无法保存。";
    return false;
  } finally { busy.value = false; }
}

async function save(): Promise<void> {
  const item = draft.value;
  if (!item || !sameReadingNoteFile(item, props.identity)) return;
  const note = item.note.trim();
  const isEdit = editing.value;
  if (await write((stored) => {
    const previous = stored.find((existing) => existing.noteId === item.noteId);
    if (isEdit && (!previous || previous.updatedAt !== item.updatedAt)) throw new Error("这条书签已在其他窗口修改或删除，请重新打开后编辑。");
    if (!previous && stored.length >= READING_NOTES_LIMIT) throw new Error("书签已达 500 条，请导出并整理后再添加。");
    const updatedAt = Math.max(Date.now(), (previous?.updatedAt ?? item.createdAt) + 1);
    return [{ ...item, note, updatedAt }, ...stored.filter((existing) => existing.noteId !== item.noteId)];
  }, item)) reset();
}

async function remove(item: ReadingNote): Promise<void> {
  if (await write((stored) => stored.filter((entry) => entry.noteId !== item.noteId), item)) reset();
}

async function exportMarkdown(): Promise<void> {
  if (busy.value || !current.value.length) return;
  reset();
  const documentText = readingNotesMarkdown(current.value);
  markdownPreview.value = documentText;
  busy.value = true;
  try {
    if (isAndroidRuntime()) {
      await nextTick();
      exportArea.value?.focus();
      exportArea.value?.select();
      return;
    }
    if (isTauriRuntime()) {
      const saved = await invoke<boolean>("save_reading_notes_markdown", { content: documentText });
      notice.value = saved ? "已保存 Markdown。" : "可在下方复制 Markdown。";
      return;
    }
    const url = URL.createObjectURL(new Blob([documentText], { type: "text/markdown;charset=utf-8" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = "acgn-hub-reading-notes.md";
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  } catch (cause) { error.value = cause instanceof Error ? cause.message : String(cause); }
  finally { busy.value = false; }
}
</script>

<template>
  <details class="reader-notes" @toggle="reportVisibility" @pointerdown.stop @wheel.stop @keydown.stop @touchmove.stop>
    <summary aria-label="书签与批注">书签<span class="notes-label-extra">与批注</span><span v-if="current.length" class="notes-count">（{{ current.length }}）</span></summary>
    <div class="notes-panel" aria-label="当前版本的书签与批注">
      <div class="note-actions">
        <button type="button" :disabled="busy" @click="add">{{ identity.kind === 'comic' ? '标记当前页' : '标记当前段落' }}</button>
        <button type="button" :disabled="busy || !current.length" @click="exportMarkdown">导出 Markdown</button>
      </div>
      <p v-if="error" role="alert">{{ error }}</p>
      <p v-if="notice" role="status">{{ notice }}</p>
      <form v-if="draft" class="note-editor" @submit.prevent="save">
        <label>批注（可留空）<textarea ref="editor" v-model="draft.note" :maxlength="READING_NOTE_MAX_LENGTH" rows="3" /></label>
        <div class="note-actions"><button type="submit" :disabled="busy">保存书签</button><button type="button" :disabled="busy" @click="reset">取消</button></div>
      </form>
      <label v-if="markdownPreview">Markdown 文本<textarea ref="exportArea" :value="markdownPreview" readonly rows="4" /></label>
      <p v-if="!current.length && !draft" class="notes-empty">为当前段落或页面添加书签。</p>
      <ul v-else-if="current.length">
        <li v-for="item in current" :key="item.noteId">
          <button class="note-jump" type="button" @click="emit('jump', item.location)">{{ describeReadingLocation(item.location, item.chapter) }}</button>
          <p v-if="item.excerpt" class="note-excerpt">{{ item.excerpt }}</p>
          <p v-if="item.note">{{ item.note }}</p>
          <div class="note-actions">
            <button type="button" :disabled="busy" @click="edit(item)">编辑批注</button>
            <template v-if="confirmingDelete === item.noteId">
              <button type="button" :disabled="busy" @click="remove(item)">确认删除</button>
              <button type="button" @click="confirmingDelete = ''">取消删除</button>
            </template>
            <button v-else type="button" :disabled="busy" @click="confirmingDelete = item.noteId">删除书签</button>
          </div>
        </li>
      </ul>
    </div>
  </details>
</template>

<style scoped>
.reader-notes { position:relative; flex-shrink:0; color:#634b71; }
.reader-notes summary { display:flex; align-items:center; cursor:pointer; white-space:nowrap; font-size:11px; padding:7px 10px; border:1px solid #e3d8ec; border-radius:7px; background:#faf7fc; }
.notes-panel { position:absolute; top:calc(100% + 6px); right:0; z-index:12; width:min(350px, calc(100vw - 42px)); max-height:min(490px, 64vh); overflow:auto; padding:13px; border:1px solid #e3d8ec; border-radius:11px; background:#fffdfd; box-shadow:0 8px 24px #37214a30; font-size:12px; }
.notes-panel p { margin:0.4rem 0; overflow-wrap:anywhere; white-space:pre-wrap; }
.notes-panel [role="alert"] { color:#9d394b; }
.notes-panel textarea { display:block; margin:0.35rem 0; width:100%; min-height:55px; box-sizing:border-box; resize:vertical; border:1px solid #d5c4e2; border-radius:7px; padding:7px; font:inherit; }
.notes-panel ul { padding:0; margin:8px 0 0; list-style:none; }
.notes-panel li { border-top:1px solid #ebdff0; padding:9px 0; }
.note-excerpt, .notes-empty { color:#766581; }
.note-actions { display:flex; gap:6px; flex-wrap:wrap; }
.notes-panel button { color:inherit; background:#f6f0fa; border:1px solid #e3d8ec; border-radius:6px; padding:5px 8px; font:inherit; cursor:pointer; }
.notes-panel .note-jump { color:#69428a; font-weight:650; text-align:left; }
.notes-panel button:disabled { opacity:.48; cursor:default; }
.note-editor { margin-top:10px; }
@media (max-width: 560px) {
  .reader-notes summary { box-sizing:border-box; min-height:40px; padding:5px 8px; }
  .notes-label-extra,.notes-count { display:none; }
  .notes-panel { position:fixed; inset:110px 10px auto; width:auto; }
}
</style>
