<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from "vue";
import { bookEditionFileKey, bookEditionRows, type BookEditionFile, type BookEditionGroup, type BookEditionRow } from "@/domain/book-edition-matrix";
import { collectRecentReading, verifiedRecentReading } from "@/domain/recent-reading";
import { checkLocalMediaFiles } from "@/infrastructure/media/local-viewer-service";
import type { ResourceItem } from "@/domain/resource";

const props = defineProps<{
  groups: BookEditionGroup[];
  kind: "novel" | "manga";
  busy: boolean;
  feedback: string;
  readings: () => ReturnType<typeof collectRecentReading>;
}>();
const emit = defineEmits<{ search: []; download: [resource: ResourceItem] }>();
const pageSize = 16;
const opened = ref(false);
const selected = ref("");
const page = ref(1);
const onlyMissing = ref(false);
const pending = ref<{ rowKey: string; alternative: BookEditionRow["alternatives"][number] }>();
const verification = ref<Record<string, { available: boolean; read: boolean }>>({});
let inspection = 0;

const groupKey = computed(() => props.groups.some(({ key }) => key === selected.value) ? selected.value : props.groups[0]?.key ?? "");
const rows = computed(() => bookEditionRows(props.kind, props.groups, groupKey.value));
const filteredRows = computed(() => onlyMissing.value ? rows.value.filter(({ files }) => !files.some(({ status }) => status === "completed")) : rows.value);
const pageCount = computed(() => Math.max(1, Math.ceil(filteredRows.value.length / pageSize)));
const visible = computed(() => filteredRows.value.slice((page.value - 1) * pageSize, page.value * pageSize));
const fileSignature = computed(() => JSON.stringify(visible.value.flatMap(({ files }) => files.map((file) => [bookEditionFileKey(file), file.allowedRoot, file.status]))));

watch([groupKey, onlyMissing], () => { page.value = 1; pending.value = undefined; });
watch(pageCount, (count) => { page.value = Math.min(page.value, count); });
watch([opened, fileSignature], () => void verifyVisibleFiles());
watch(() => props.groups, () => { if (!currentAlternative()) pending.value = undefined; });
onMounted(() => window.addEventListener("focus", verifyVisibleFiles));
onUnmounted(() => { inspection++; window.removeEventListener("focus", verifyVisibleFiles); });

async function verifyVisibleFiles(): Promise<void> {
  const request = ++inspection;
  verification.value = {};
  if (!opened.value) return;
  const files = visible.value.flatMap(({ files }) => files.filter(({ status }) => status === "completed"));
  if (!files.length) return;
  const metadata = await checkLocalMediaFiles(files);
  if (inspection !== request || !metadata) return;
  const statuses = Object.fromEntries(files.map((file, index) => [bookEditionFileKey(file), { available: !!metadata[index], read: false }]));
  verification.value = statuses;
  const candidates = props.readings().filter((candidate) => {
    const index = files.findIndex((file) => bookEditionFileKey(file) === bookEditionFileKey({ ...candidate, status: "completed" }));
    const stamp = metadata[index];
    return stamp && candidate.positions.some(({ sizeBytes, modifiedAt }) => sizeBytes === stamp.sizeBytes && modifiedAt === stamp.modifiedAt);
  });
  if (!candidates.length) return;
  const exact = await checkLocalMediaFiles(candidates, true);
  if (inspection !== request || !exact) return;
  const read = new Set(verifiedRecentReading(candidates, exact, candidates.length).map((file) => bookEditionFileKey({ ...file, status: "completed" })));
  verification.value = Object.fromEntries(Object.entries(statuses).map(([key, status]) => [key, { ...status, read: read.has(key) }]));
}

function currentAlternative() {
  const choice = pending.value;
  return choice && rows.value.find(({ key }) => key === choice.rowKey)?.alternatives.find(({ resource }) => resource === choice.alternative.resource);
}

function confirmAlternative(): void {
  const alternative = currentAlternative();
  pending.value = undefined;
  if (alternative && !props.busy) emit("download", alternative.resource);
}

function readerLocation(file: BookEditionFile) {
  return { path: `/viewer/${file.collection}/${encodeURIComponent(file.id)}`, ...(file.collection === "engine" ? { query: { file: file.path } } : {}) };
}

function fileLabel(file: BookEditionFile): string {
  if (file.status === "active") return "下载中";
  if (file.status === "paused") return "下载已暂停";
  const state = verification.value[bookEditionFileKey(file)];
  return !state ? "已登记成品" : !state.available ? "文件缺失或不可访问" : state.read ? "有阅读进度" : "可离线阅读";
}
</script>

<template>
  <details class="card book-editions" @toggle="opened = ($event.currentTarget as HTMLDetailsElement).open">
    <summary>{{ kind === "novel" ? "缺卷与版本" : "缺话与版本" }}<span v-if="groups.length">{{ groups.length }} 个版本</span></summary>
    <template v-if="opened">
      <div class="edition-controls">
        <label v-if="groups.length">查看版本
          <select :value="groupKey" aria-label="查看下载版本" @change="selected = ($event.target as HTMLSelectElement).value">
            <option v-for="group in groups" :key="group.key" :value="group.key">{{ group.label }} · {{ group.completed }} 项已登记</option>
          </select>
        </label>
        <label v-if="groups.length" class="missing-toggle"><input v-model="onlyMissing" type="checkbox" /> 只看未登记成品</label>
        <button class="ghost-button" type="button" :disabled="busy" @click="emit('search')">检查作品来源</button>
      </div>
      <p v-if="feedback" class="edition-feedback" role="status">{{ feedback }}</p>
      <p v-if="!groups.length" class="muted">检查来源后可比较卷章与版本。这里也会显示本作品已登记的离线成品。</p>
      <p v-else-if="!visible.length" class="muted">当前范围没有尚未下载的卷章。</p>
      <ul v-else class="edition-units" aria-label="版本卷章">
        <li v-for="row in visible" :key="row.key" class="edition-unit">
          <div class="edition-unit-title"><strong>{{ row.title }}</strong><small v-if="!row.files.length">{{ row.resources.length ? '待下载' : '本版本缺档' }}</small></div>
          <div class="edition-unit-actions">
            <template v-for="file in row.files" :key="bookEditionFileKey(file)">
              <RouterLink v-if="file.status === 'completed' && verification[bookEditionFileKey(file)]?.available !== false" :to="readerLocation(file)" :title="file.path">{{ fileLabel(file) }} ↗</RouterLink>
              <small v-else>{{ fileLabel(file) }}</small>
            </template>
            <template v-if="!row.files.length || row.files.every((file) => verification[bookEditionFileKey(file)]?.available === false)">
              <button v-for="source in row.resources" :key="source.resource.id" type="button" class="ghost-button" :disabled="busy" @click="emit('download', source.resource)">{{ row.resources.length > 1 ? source.resource.title : '下载本版本' }}</button>
              <details v-if="row.alternatives.length">
                <summary>其他版本（{{ row.alternatives.length }}）</summary>
                <div class="edition-alternatives">
                  <button v-for="alternative in row.alternatives" :key="alternative.edition + alternative.resource.id" type="button" class="ghost-button" :disabled="busy" @click="pending = { rowKey: row.key, alternative }">{{ alternative.edition }} · {{ alternative.resource.title }}</button>
                </div>
              </details>
            </template>
          </div>
          <div v-if="pending?.rowKey === row.key" class="edition-confirm" role="group" aria-label="确认下载不同版本">
            <p>将下载「{{ pending.alternative.resource.title }}」的 {{ pending.alternative.edition }} 版本。它会单独保存。</p>
            <button type="button" class="primary-button" :disabled="busy" @click="confirmAlternative">确认下载不同版本</button>
            <button type="button" class="ghost-button" @click="pending = undefined">取消</button>
          </div>
        </li>
      </ul>
      <div v-if="pageCount > 1" class="edition-pagination" aria-label="版本分页">
        <button type="button" class="ghost-button" :disabled="page === 1" @click="page--; pending = undefined">上一页</button>
        <span>{{ page }} / {{ pageCount }}</span>
        <button type="button" class="ghost-button" :disabled="page === pageCount" @click="page++; pending = undefined">下一页</button>
      </div>
    </template>
  </details>
</template>

<style scoped>
.book-editions{margin:0 0 1.25rem;padding:1rem 1.25rem;color:var(--text,#42364e)}
.book-editions>summary{cursor:pointer;font-weight:650}.book-editions>summary span{margin-inline-start:.7rem;color:var(--text-muted);font-size:.8rem;font-weight:400}
.edition-controls,.edition-unit-actions,.edition-pagination,.edition-confirm{display:flex;flex-wrap:wrap;align-items:center;gap:.5rem .7rem}.edition-controls{margin-top:1rem}.edition-controls>label:first-child{display:flex;flex-wrap:wrap;gap:.5rem;align-items:center;min-width:0}.edition-controls select{max-width:100%;min-width:0}.missing-toggle{white-space:nowrap}
.edition-units{list-style:none;margin:1rem 0 0;padding:0}.edition-unit{padding:.65rem 0;border-top:1px solid var(--border,#eae3ef);display:grid;grid-template-columns:minmax(7rem,1fr) minmax(0,3fr);gap:.5rem 1rem}.edition-unit-title{display:grid;align-content:start;gap:.2rem}.edition-unit small{color:var(--text-muted)}.edition-unit-actions a{color:var(--accent,#674b83);text-underline-offset:3px}.edition-unit-actions summary{cursor:pointer;font-size:.85rem}.edition-alternatives{display:flex;flex-wrap:wrap;gap:.35rem;margin-top:.5rem}.edition-alternatives button{overflow-wrap:anywhere;text-align:left}
.edition-confirm{grid-column:1/-1;background:var(--accent-soft);border-radius:.5rem;padding:.65rem .8rem}.edition-confirm p{flex-basis:100%;margin:0}.edition-pagination{justify-content:center;margin-top:.75rem}
.edition-feedback{color:var(--text-muted);margin:.65rem 0 0}
@media(max-width:640px){.edition-unit{grid-template-columns:1fr}.edition-controls select{width:100%}}
.edition-controls, .edition-unit, .edition-unit-actions { min-width: 0; overflow-wrap: anywhere; }
.edition-controls > label:first-child { flex: 1 1 240px; }
.edition-controls .missing-toggle { display: flex; align-items: center; gap: 7px; min-height: 42px; }
.missing-toggle input { width: 16px; height: 16px; }
.edition-unit-actions > button, .edition-alternatives > button { white-space: normal; min-width: 0; max-width: 100%; }
@media (max-width: 700px) {
  .book-editions > summary { font-size: 14px; }
  .edition-unit-actions :is(summary,a) { display: inline-flex; align-items: center; min-height: 40px; }
}
</style>
