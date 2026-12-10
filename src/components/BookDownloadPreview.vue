<script setup lang="ts">
import { computed, ref, watch } from "vue";
import type { ResourceItem } from "@/domain/resource";
import { duplicateBookResourceLabels, hasMixedBookEditions } from "@/domain/book-download-selection";
import { getCompletedDownloadOutputs } from "@/domain/download-output";
import type { LocalFileMetadata } from "@/domain/local-viewer";
import { checkLocalMediaFiles } from "@/infrastructure/media/local-viewer-service";
import { useDownloadStore } from "@/stores/download";
import { useLocalDownloadStore } from "@/stores/local-download";
import { loadSettings } from "@/shared/settings";

type State = "missing" | "checking" | "saved" | "active" | "engine-existing" | "unverified";
const labels: Record<State, string> = {
  missing: "待下载", checking: "正在核对", saved: "已下载", active: "下载队列中", unverified: "有下载记录 · 文件待核对",
  "engine-existing": "已有任务 · 请查看下载中心",
};
const props = defineProps<{
  mediaId: string;
  resources: ResourceItem[];
  selected: string[];
  retryIds?: string[];
  sourceNames: Record<string, string>;
  busy: boolean;
}>();
const emit = defineEmits<{ submit: [ids: string[]] }>();
const downloads = useDownloadStore();
const local = useLocalDownloadStore();
const dialog = ref<HTMLDialogElement>();
const previewOpen = ref(false);
const states = ref(new Map<string, State>());
const chosen = ref(new Set<string>());
const checking = ref(false);
let generation = 0;
const engineTasks = computed(() => downloads.tasks.filter(({ mediaId }) => mediaId === props.mediaId));
const localTasks = computed(() => local.tasks.filter(({ reading }) => reading?.mediaId === props.mediaId));
const activeIds = computed(() => new Set([
  ...engineTasks.value.filter(({ state }) => ["queued", "downloading", "paused"].includes(state)).map(({ resourceId }) => resourceId),
  ...localTasks.value.filter(({ stage }) => ["preparing", "downloading", "packaging"].includes(stage)).map(({ reading }) => reading?.resourceId),
]));
const unretryableEngineIds = computed(() => new Set(engineTasks.value
  .filter(({ state }) => state === "failed" || state === "cancelled").map(({ resourceId }) => resourceId)));
const completedIds = computed(() => new Set([
  ...engineTasks.value.filter(({ state }) => state === "completed").map(({ resourceId }) => resourceId),
  ...localTasks.value.filter(({ stage }) => stage === "completed").map(({ reading }) => reading?.resourceId),
]));

function stateOf(id: string): State {
  if (activeIds.value.has(id)) return "active";
  const verified = states.value.get(id);
  if (verified === "saved") return verified;
  if (unretryableEngineIds.value.has(id)) return "engine-existing";
  if (verified) return verified;
  if (checking.value) return "checking";
  // A task can finish after this preview captured the paths it could verify.
  return completedIds.value.has(id) ? "unverified" : "missing";
}
const eligible = (id: string) => stateOf(id) === "missing";
const choiceIds = computed(() => props.resources.filter(({ id }) => chosen.value.has(id) && eligible(id)).map(({ id }) => id));
const missingCount = computed(() => props.resources.filter(({ id }) => eligible(id)).length);
const multipleEditions = computed(() => hasMixedBookEditions(props.resources));
const bookLabels = computed(() => duplicateBookResourceLabels(props.resources, props.sourceNames));

watch([() => props.resources, () => props.mediaId], () => {
  if (dialog.value?.open) dialog.value.close();
});

function close(): void {
  generation++;
  previewOpen.value = false;
  checking.value = false;
}

async function open(): Promise<void> {
  if (!dialog.value || props.busy || dialog.value.open || !props.mediaId) return;
  const current = ++generation;
  const resources = [...props.resources];
  const ids = new Set(resources.map(({ id }) => id));
  states.value = new Map();
  chosen.value = new Set();
  checking.value = true;
  previewOpen.value = true;
  dialog.value.showModal();
  try {
    local.initialize();
    await downloads.initialize();
    if (local.error || downloads.error) throw new Error("无法核对本机下载记录。");
    const targets: { id: string; path: string; allowedRoot: string; outputFingerprint?: LocalFileMetadata }[] = [];
    const recorded = new Set<string>();
    const working = new Map<string, State>();
    const settings = loadSettings();
    const roots = [settings.libraryDirectory, settings.incomingDirectory, settings.downloadDirectory].filter(Boolean);
    for (const task of engineTasks.value) {
      const id = task.resourceId;
      if (!id || !ids.has(id)) continue;
      if (task.state !== "completed") continue;
      recorded.add(id);
      for (const output of getCompletedDownloadOutputs(task, roots)) targets.push({ id, ...output });
    }
    for (const task of localTasks.value) {
      const id = task.reading?.resourceId;
      if (!id || !ids.has(id)) continue;
      if (task.stage !== "completed") continue;
      recorded.add(id);
      const path = local.ownedOutputPath(task.id);
      if (path) targets.push({ id, path, allowedRoot: task.directory, outputFingerprint: task.outputFingerprint });
    }
    const checked = targets.length ? await checkLocalMediaFiles(targets) : [];
    if (generation !== current || !dialog.value?.open) return;
    for (const id of recorded) working.set(id, "unverified");
    for (const [index, target] of targets.entries()) {
      const actual = checked?.[index];
      const expected = target.outputFingerprint;
      if (actual && (expected === undefined || expected?.sizeBytes === actual.sizeBytes && expected?.modifiedAt === actual.modifiedAt)) {
        working.set(target.id, "saved");
      }
    }
    // Older tasks for this work can have a title without a source resource ID.
    const legacyTitles = new Set(localTasks.value.filter((task) =>
      task.stage === "completed" && !task.reading?.resourceId && (task.kind === "novel" || task.kind === "manga")).map((task) => task.title));
    for (const item of resources) if (!working.has(item.id) && legacyTitles.has(item.title)) working.set(item.id, "unverified");
    states.value = working;
    checking.value = false;
    const prefill = props.retryIds ?? (multipleEditions.value ? [] : props.selected);
    chosen.value = new Set(prefill.filter((id) => ids.has(id) && eligible(id)));
  } catch {
    if (generation === current) states.value = new Map(resources.map(({ id }) => [id, "unverified"]));
  } finally {
    if (generation === current) checking.value = false;
  }
}

function toggle(id: string): void {
  if (!eligible(id)) return;
  const next = new Set(chosen.value);
  if (next.has(id)) next.delete(id); else next.add(id);
  chosen.value = next;
}

function submit(): void {
  if (props.busy || checking.value || !choiceIds.value.length) return;
  const ids = choiceIds.value;
  dialog.value?.close();
  emit("submit", ids);
}
</script>

<template>
  <button class="ghost-button" type="button" :disabled="busy" @click="open">下载前预览</button>
  <dialog ref="dialog" class="book-download-preview" aria-label="下载前预览" @close="close">
    <template v-if="previewOpen">
    <header><h2>下载前预览</h2><button class="ghost-button" type="button" @click="dialog?.close()">关闭</button></header>
    <p v-if="checking" role="status">正在核对本机下载记录…</p>
    <p v-else-if="multipleEditions" class="muted">已选 {{ choiceIds.length }} 项。当前有多个来源、版本或格式，请逐项勾选。</p>
    <p v-else class="muted">已选 {{ choiceIds.length }} 项。旧记录或无法核对的文件可在下载中心查看。</p>
    <div class="preview-rows">
      <label v-for="resource in resources" :key="resource.id">
        <input type="checkbox" :aria-label="'预览选择 ' + (bookLabels.get(resource.id) ?? resource.title)" :checked="chosen.has(resource.id) && eligible(resource.id)"
          :disabled="!eligible(resource.id)" @change="toggle(resource.id)" />
        <span><strong>{{ bookLabels.get(resource.id) ?? resource.title }}</strong><small>{{ sourceNames[resource.id] || resource.sourceId }} · {{ resource.language || '语言未注明' }} · {{ resource.format || '格式未注明' }}</small></span>
        <span>{{ labels[stateOf(resource.id)] }}</span>
      </label>
    </div>
    <footer>
      <button v-if="!multipleEditions" class="ghost-button" type="button" :disabled="checking || !missingCount"
        @click="chosen = new Set(resources.filter(({ id }) => eligible(id)).map(({ id }) => id))">选择未下载</button>
      <button class="primary-button" type="button" :disabled="checking || busy || !choiceIds.length"
        @click="submit">确认下载 {{ choiceIds.length }} 项</button>
    </footer>
    </template>
  </dialog>
</template>

<style scoped>
dialog{width:min(42rem,calc(100% - 1.5rem));border:1px solid var(--border-strong);border-radius:12px;padding:1rem;color:var(--text-strong);background:var(--surface-solid)}
dialog::backdrop{background:var(--scrim)}
header,footer{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:.5rem}
h2{margin:0;font-size:1.2rem}
p,small{font-size:.8rem;color:var(--text-muted)}
.preview-rows{max-height:55vh;overflow:auto;margin:.75rem 0}
.preview-rows label{display:grid;grid-template-columns:auto minmax(0,1fr) minmax(4rem,auto);align-items:center;gap:.55rem;padding:.6rem .15rem;border-top:1px solid var(--border);font-size:.8rem}
.preview-rows input{width:auto}
small{display:block;overflow-wrap:anywhere}
</style>
