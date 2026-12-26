<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import AppIcon from "./AppIcon.vue";
import type { ComicLocation } from "@/domain/comic-reader";
import { noteAt, noteKey, noteLabel, useComicReader, type ComicNote, type NoteScope } from "@/stores/comic-reader";

const props = defineProps<{ location?: ComicLocation; note?: ComicNote }>();
const emit = defineEmits<{ close: [] }>();
const store = useComicReader();
const modal = ref<HTMLDialogElement>();
const scope = ref<NoteScope>("当前页");
function draftFor(tab: NoteScope): ComicNote {
  if (props.note) return { ...props.note };
  const blank = noteAt(props.location!, tab);
  return { ...(store.state.notes.find((n) => noteKey(n) === noteKey(blank)) ?? blank) };
}
const drafts = ref({ 作品: draftFor("作品"), 章节: draftFor("章节"), 当前页: draftFor("当前页") });
const draft = computed(() => drafts.value[scope.value]);
const exists = computed(() => store.state.notes.some((n) => noteKey(n) === noteKey(draft.value)));
const confirm = ref(false);
function save(remove = false) {
  if (store.updateNote(draft.value, remove)) modal.value?.close();
}
onMounted(() => modal.value?.showModal());
</script>
<template>
  <dialog ref="modal" class="comic-notes" aria-label="私人笔记" @close="emit('close')" @keydown.stop>
    <header>
      <AppIcon name="note" :size="21" /><strong>私人笔记</strong>
      <button class="comic-close" aria-label="关闭" type="button" @click="modal?.close()"><AppIcon name="close" /></button>
    </header>
    <nav v-if="!note"><button v-for="(_, tab) in drafts" :key="tab" type="button" :aria-pressed="scope === tab" @click="scope = tab; confirm = false">{{ tab }}</button></nav>
    <p class="location">{{ noteLabel(draft) }}</p>
    <label>感想<textarea v-model="draft.body" rows="6" maxlength="12000" placeholder="写下读到这里的想法…" /></label>
    <label>标签<input v-model="draft.tags" maxlength="256" placeholder="用空格或逗号分隔" /></label>
    <div><label>状态<select v-model="draft.status"><option value="">未设置</option><option v-for="s in ['想读','在读','读完','搁置']" :key="s">{{ s }}</option></select></label>
      <label>评分<select v-model.number="draft.rating"><option :value="0">未评分</option><option v-for="i in 10" :key="i" :value="i">{{ i }} / 10</option></select></label></div>
    <small>笔记以明文保存在本机。<template v-if="!note">仅保存当前选中的范围。</template></small>
    <p v-if="store.error" role="alert">{{ store.error }}</p>
    <footer><button v-if="exists" class="remove" type="button" @click="confirm ? save(true) : confirm = true">{{ confirm ? '确认删除这条笔记' : '删除' }}</button>
      <button type="button" class="primary-button" :disabled="!draft.body.trim() && !draft.tags.trim() && !draft.status && !draft.rating" @click="save()">保存笔记</button></footer>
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
