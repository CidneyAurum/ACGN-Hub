<script setup lang="ts">
import { computed, ref } from "vue";
import type { Media } from "@/domain/media";
import { exactTitleKey, mediaTitleVariants } from "@/domain/media-titles";
import { isCatalogueCollectionWork, useCollectionGroupsStore } from "@/stores/collection-groups";
import { useMediaTitlesStore } from "@/stores/media-titles";
import { readTracking, trackingLabels } from "@/stores/tracking";

const props = defineProps<{ items: readonly Media[] }>();
const groups = useCollectionGroupsStore();
const titles = useMediaTitlesStore();
const primaryId = ref("");
const sourceId = ref("");
const error = ref("");
const status = ref("");
const byId = computed(() => new Map(props.items.map((item) => [item.id, item])));
const active = computed(() => groups.activeLinks(props.items).map((link) => ({
  primary: byId.value.get(link.primaryId)!, source: byId.value.get(link.sourceId)!,
})));
const groupedSources = computed(() => new Set(active.value.map(({ source }) => source.id)));
const sourceWorks = computed(() => props.items.filter((item) => item.id.startsWith("source:") && !groupedSources.value.has(item.id)));
const catalogue = computed(() => props.items.filter((item) => isCatalogueCollectionWork(item) &&
  sourceWorks.value.some((entry) => entry.type === item.type)));
const namesFor = (item: Media) => mediaTitleVariants(titles.apply(item)).map(exactTitleKey).filter(Boolean);
const suggestedCount = computed(() => {
  const catalogueNames = new Set(catalogue.value.flatMap((item) => namesFor(item).map((name) => `${item.type}:${name}`)));
  return sourceWorks.value.filter((item) => namesFor(item).some((name) => catalogueNames.has(`${item.type}:${name}`))).length;
});
const primary = computed(() => byId.value.get(primaryId.value));
const selections = computed(() => {
  const selected = primary.value;
  if (!selected) return [];
  const names = new Set(namesFor(selected));
  return sourceWorks.value.filter((item) => item.type === selected.type)
    .map((item) => ({ item, similar: namesFor(item).some((name) => names.has(name)) }))
    .sort((left, right) => Number(right.similar) - Number(left.similar));
});
const source = computed(() => selections.value.find(({ item }) => item.id === sourceId.value)?.item);

function progress(item: Media): string {
  const record = readTracking(item);
  const unit = item.type === "novel" ? "卷" : item.type === "manga" ? "话" : "集";
  return trackingLabels[record.status] + (record.episode ? ` · 第 ${record.episode} ${unit}` : "");
}

function merge(): void {
  const first = primary.value;
  const second = source.value;
  if (!first || !second) return;
  error.value = "";
  try {
    groups.merge(first, second, props.items);
    sourceId.value = "";
    status.value = "已归并为一个书架条目。";
  } catch (cause) { error.value = cause instanceof Error ? cause.message : "无法归并收藏"; }
}

function split(first: Media, second: Media): void {
  error.value = "";
  try {
    groups.split(first.id, second.id);
    status.value = "已恢复为两条独立收藏。";
  } catch (cause) { error.value = cause instanceof Error ? cause.message : "无法解除归并"; }
}
</script>

<template>
  <details v-if="catalogue.length || active.length || groups.error" class="card collection-grouping">
    <summary><span>重复收藏归并</span><small v-if="suggestedCount" class="grouping-hint"> · {{ suggestedCount }} 条标题相符，待核对</small></summary>
    <p class="muted">核对同一部作品的目录资料和来源收藏。归并后书架只显示一张卡，两边的资源入口和进度仍可分别打开。</p>
    <div v-if="catalogue.length" class="grouping-form">
      <label>主收藏
        <select v-model="primaryId" aria-label="主收藏" @change="sourceId = ''; status = ''; error = ''">
          <option value="">选择 Bangumi 或 VNDB 收藏</option>
          <option v-for="item in catalogue" :key="item.id" :value="item.id">{{ titles.displayTitle(item) }} · {{ item.id }}</option>
        </select>
      </label>
      <label>来源收藏
        <select v-model="sourceId" aria-label="来源收藏" :disabled="!selections.length" @change="status = ''; error = ''">
          <option value="">选择同一作品的来源条目</option>
          <option v-for="{ item, similar } in selections" :key="item.id" :value="item.id">{{ titles.displayTitle(item) }}{{ similar ? ' · 标题相符' : '' }} · {{ item.metadata.sourceItemId || item.id }}</option>
        </select>
      </label>
      <div v-if="primary && source" class="grouping-preview" role="group" aria-label="归并预览">
        <div><strong>{{ titles.displayTitle(primary) }}</strong><small>{{ primary.id }} · {{ progress(primary) }}</small></div>
        <div><strong>{{ titles.displayTitle(source) }}</strong><small>{{ source.id }} · {{ progress(source) }}</small></div>
        <button class="primary-button" type="button" @click="merge">确认归并</button>
      </div>
    </div>
    <ul v-if="active.length" class="grouping-pairs" aria-label="已归并收藏">
      <li v-for="{ primary: first, source: second } in active" :key="second.id">
        <div><RouterLink :to="'/media/' + encodeURIComponent(first.id)">{{ titles.displayTitle(first) }}</RouterLink><small>{{ progress(first) }}</small></div>
        <div><RouterLink :to="'/media/' + encodeURIComponent(second.id) + '?resources=linked'">{{ titles.displayTitle(second) }} · 来源资源</RouterLink><small>{{ progress(second) }}</small></div>
        <button class="ghost-button" type="button" @click="split(first, second)">解除归并</button>
      </li>
    </ul>
    <p v-if="error || groups.error" role="alert" class="error-message">{{ error || groups.error }}</p>
    <p v-if="status" role="status" class="success-message">{{ status }}</p>
  </details>
</template>

<style scoped>
.collection-grouping{margin-bottom:1.3rem;min-width:0}
summary{cursor:pointer;color:var(--accent-deep)}
.collection-grouping p{margin:.7rem 0;font-size:.8rem}
.grouping-form,.grouping-preview,.grouping-pairs li{display:flex;align-items:end;flex-wrap:wrap;gap:.7rem}
.grouping-form label{flex:1 1 15rem;min-width:0;display:grid;gap:.25rem}
.grouping-preview{flex-basis:100%;padding:.7rem;background:var(--surface-2);border-radius:.5rem}
.grouping-preview div,.grouping-pairs li div{flex:1 1 12rem;min-width:0;overflow-wrap:anywhere}
.grouping-preview small,.grouping-pairs small{display:block;color:var(--text-muted)}
.grouping-pairs{list-style:none;padding:0;margin:.8rem 0}
.grouping-pairs li{padding:.6rem 0;border-top:1px solid var(--border)}
</style>
