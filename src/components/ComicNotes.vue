<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { onBeforeRouteLeave, onBeforeRouteUpdate } from "vue-router";
import AppIcon from "./AppIcon.vue";
import type { ComicLocation } from "@/domain/comic-reader";
import { noteAt, noteKey, noteLabel, useComicReader, type ComicNote, type NoteScope } from "@/stores/comic-reader";

const props = defineProps<{ location?: ComicLocation; note?: ComicNote }>();
const emit = defineEmits<{ close: [] }>();
const store = useComicReader();
const modal = ref<HTMLDialogElement>();
const scope = ref<NoteScope>("当前页");
const scopes: NoteScope[] = props.note ? ["当前页"] : ["作品", "章节", "当前页"];
const body = ref<HTMLTextAreaElement>();
const discard = ref(false);
const confirm = ref(false);
const notice = ref("");
function entry(tab: NoteScope) {
  const blank = props.note ?? noteAt(props.location!, tab);
  const original = props.note ?? store.state.notes.find((v) => noteKey(v) === noteKey(blank));
  const initial = { ...(original ?? blank) };
  return { original, initial, draft: { ...initial } };
}
const entries = ref({ 作品: entry("作品"), 章节: entry("章节"), 当前页: entry("当前页") });
const draft = computed(() => entries.value[scope.value].draft);
const exists = computed(() => !!entries.value[scope.value].original);
const dirty = computed(() => scopes.filter((tab) => {
  const { initial, draft } = entries.value[tab];
  return initial.body !== draft.body || initial.tags !== draft.tags || initial.rating !== draft.rating || initial.status !== draft.status;
}));
const hasContent = computed(() => !!(draft.value.body.trim() || draft.value.tags.trim() || draft.value.rating || draft.value.status));

function select(tab: NoteScope) {
  scope.value = tab;
  confirm.value = false;
  notice.value = "";
}
function save(remove = false) {
  const tab = scope.value;
  if (!store.updateNote(draft.value, entries.value[tab].original, remove)) return;
  const other = dirty.value.find((name) => name !== tab);
  entries.value[tab] = entry(tab);
  if (!other) { modal.value?.close(); return; }
  select(other);
  notice.value = tab + (remove ? "笔记已删除" : "笔记已保存") + "，还有未保存的草稿。";
  void nextTick(() => body.value?.focus());
}
function requestClose() {
  if (!dirty.value.length) { modal.value?.close(); return; }
  discard.value = true;
  confirm.value = false;
}
function resume() {
  discard.value = false;
  if (!dirty.value.includes(scope.value) && dirty.value.length) select(dirty.value[0]);
  void nextTick(() => body.value?.focus());
}
function escape(event: Event) {
  event.preventDefault();
  if (discard.value) resume();
  else if (confirm.value) confirm.value = false;
  else requestClose();
}
function guardRoute() {
  if (!dirty.value.length || !modal.value?.open) return true;
  requestClose();
  return false;
}
function guardReload(event: BeforeUnloadEvent) {
  event.preventDefault();
  event.returnValue = true;
}
watch(() => dirty.value.length > 0, (value) => {
  if (value) window.addEventListener("beforeunload", guardReload);
  else window.removeEventListener("beforeunload", guardReload);
});
onBeforeRouteLeave(guardRoute);
onBeforeRouteUpdate(guardRoute);
onBeforeUnmount(() => window.removeEventListener("beforeunload", guardReload));
onMounted(() => modal.value?.showModal());
</script>
<template>
  <dialog ref="modal" class="comic-notes" aria-label="私人笔记" @close="emit('close')" @keydown.stop @keydown.esc="escape" @cancel="escape">
    <header>
      <AppIcon name="note" :size="21" /><strong>私人笔记</strong>
      <button class="comic-close" aria-label="关闭" type="button" @click="discard ? resume() : requestClose()"><AppIcon name="close" /></button>
    </header>
    <template v-if="discard">
      <p class="unsaved" role="alert">{{ note ? "这条笔记" : dirty.join("、") }}还有未保存的内容，确定放弃吗？</p>
      <footer>
        <button class="remove" type="button" @click="modal?.close()">放弃草稿</button>
        <button type="button" class="primary-button" @click="resume">继续编辑</button>
      </footer>
    </template>
    <template v-else>
      <nav v-if="!note" aria-label="笔记范围">
        <button v-for="tab in scopes" :key="tab" type="button" :aria-pressed="scope === tab" @click="select(tab)">
          {{ tab }}<i v-if="dirty.includes(tab)" title="未保存" aria-hidden="true" />
        </button>
      </nav>
      <p class="location">{{ noteLabel(draft) }}</p>
      <p v-if="notice" role="status">{{ notice }}</p>
      <label>感想<textarea ref="body" v-model="draft.body" rows="6" maxlength="12000" placeholder="写下读到这里的想法…" /></label>
      <label>标签<input v-model="draft.tags" maxlength="256" placeholder="用空格或逗号分隔" /></label>
      <div><label>状态<select v-model="draft.status"><option value="">未设置</option><option v-for="s in ['想读','在读','读完','搁置']" :key="s">{{ s }}</option></select></label>
        <label>评分<select v-model.number="draft.rating"><option :value="0">未评分</option><option v-for="i in 10" :key="i" :value="i">{{ i }} / 10</option></select></label></div>
      <small>笔记以明文保存在本机。<template v-if="!note">仅保存当前范围，圆点表示草稿。</template></small>
      <p v-if="store.error" role="alert">{{ store.error }}</p>
      <footer>
        <button v-if="exists" class="remove" type="button" @click="confirm ? save(true) : confirm = true">{{ confirm ? '确认删除这条笔记' : '删除' }}</button>
        <button v-if="confirm" type="button" @click="confirm = false">取消</button>
        <button v-else type="button" class="primary-button" :disabled="!hasContent" @click="save()">保存笔记</button>
      </footer>
    </template>
  </dialog>
</template>
<style scoped>
.comic-notes { margin:auto; width:min(500px,94vw); max-height:94vh; max-height:94dvh; padding:20px 24px; background:var(--surface); color:var(--text); border:1px solid var(--border); border-radius:18px; overflow:auto; overscroll-behavior:contain; text-align:left }
.comic-notes::backdrop { background:#16111ca8 }
header,footer,nav,div { display:flex; align-items:center; gap:9px }
header { color:var(--accent-deep); margin-bottom:16px }
header strong { font-size:18px; color:var(--text-strong) }
nav { background:var(--surface-raised); border-radius:11px; padding:4px; gap:5px }
nav button { flex:1; color:var(--text-muted); border:none; background:none; font-weight:600 }
nav i { width:6px; height:6px; background:var(--accent-strong); border-radius:50% }
p[role=status] { color:var(--green) }
p.unsaved { font-size:15px; color:var(--text-strong) }
nav button[aria-pressed=true] { background:var(--surface); box-shadow:0 2px 7px #301f440e; color:var(--accent-deep) }
label { display:grid; gap:6px; flex:1; margin-bottom:14px; font-size:13px }
textarea,input,select { width:100%; color:var(--text); background:var(--surface-2); border:1px solid var(--border-strong); border-radius:10px; padding:10px 12px; font-size:14px; font-weight:400 }
textarea { line-height:1.75; min-height:105px; height:clamp(120px,19vh,200px) }
p { overflow-wrap:anywhere; margin:12px 0 17px; color:var(--red); font-size:13px; line-height:1.6 }
.location { color:var(--accent-deep) }
small { display:block; color:var(--text-muted); font-size:12px; line-height:1.6 }
footer { justify-content:flex-end; margin-top:16px; border-top:1px solid var(--border); padding-top:16px }
footer .remove { color:var(--red); border:none; margin-right:auto }
@media(max-width:520px) {
  .comic-notes { padding:14px 16px }
  nav button { padding-inline:6px }
  label { margin-bottom:10px }
}
</style>
