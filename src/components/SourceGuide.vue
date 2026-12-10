<script setup lang="ts">
import { computed } from "vue";
import type { SourceConfig } from "@/domain/source";
import { getSourceUsage } from "@/infrastructure/sources/source-catalog";

const props = defineProps<{ config: SourceConfig; compact?: boolean }>();
const usage = computed(() => getSourceUsage(props.config));
</script>

<template>
  <div class="source-guide" :class="{ compact }">
    <div class="source-guide-tags"><span :class="'usage-' + usage.tier">{{ usage.label }}</span><span>{{ usage.format }}</span><span>{{ usage.language }}</span></div>
    <p>{{ usage.description }}</p>
    <span v-if="usage.requirements.length" class="source-guide-requirements">使用条件：{{ usage.requirements.join('；') }}</span>
  </div>
</template>

<style scoped>
.source-guide{margin-top:10px;max-width:760px}.source-guide-tags{display:flex;flex-wrap:wrap;gap:6px}.source-guide-tags>span{padding:4px 7px;border-radius:5px;background:var(--surface-raised);color:var(--accent-deep);font-size:10px;line-height:1.4}.source-guide-tags>span:first-child{background:var(--accent-soft);color:var(--accent-deep)}.source-guide-tags>.usage-backup,.source-guide-tags>.usage-optional{background:var(--surface-2);color:var(--text-muted)}.source-guide-tags>.usage-index{background:var(--warning-bg);color:var(--warning-text)}.source-guide>p{font-size:12px;color:var(--text-muted);line-height:1.8;margin:9px 0 6px}.source-guide-requirements{display:block;font-size:11px;color:var(--text-muted);line-height:1.8}.source-guide.compact>p{font-size:11px}.source-guide.compact .source-guide-requirements{font-size:10px}
</style>
