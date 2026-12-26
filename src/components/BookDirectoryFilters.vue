<script setup lang="ts">
import { computed } from "vue";
import type { ResourceItem } from "@/domain/resource";
import { chapterLanguage, directoryCategory, hasIllustrations, newBookFilters, type BookFilters, type BookKind } from "@/domain/book-directory";
import AppIcon from "./AppIcon.vue";

const props = defineProps<{ kind: BookKind; entries: ResourceItem[]; filters: BookFilters }>();
const emit = defineEmits<{ change: [filters: BookFilters] }>();
const categories = computed(() => [...new Set(props.entries.map((item) => directoryCategory(item, props.kind)))]);
const languages = computed(() => [...new Set(props.entries.map(chapterLanguage).filter(Boolean))]);
const illustrated = computed(() => props.entries.some(hasIllustrations));
function patch(values: Partial<BookFilters>): void { emit("change", { ...props.filters, ...values }); }
</script>

<template>
  <div class="directory-options" role="group" :aria-label="kind === 'novel' ? '卷册格式' : '漫画章节筛选'">
    <template v-if="categories.length > 1 || filters.category">
      <button type="button" :aria-pressed="!filters.category && !filters.illustrated" @click="patch({ category: '', illustrated: false })">全部</button>
      <button v-for="category in categories" :key="category" type="button" :aria-pressed="filters.category === category"
        @click="patch({ category, illustrated: false })">{{ category }}</button>
    </template>
    <template v-if="kind === 'manga' && (languages.length > 1 || filters.language)">
      <select :value="filters.language" aria-label="选择章节语言" @change="patch({ language: ($event.target as HTMLSelectElement).value })">
        <option value="">全部语言</option>
        <option v-for="language in languages" :key="language" :value="language">{{ language }}</option>
      </select>
    </template>
    <button v-if="kind === 'novel' && (illustrated || filters.illustrated)" type="button"
      :aria-pressed="filters.illustrated" @click="patch({ illustrated: !filters.illustrated, category: '' })">带插图</button>
    <button class="reverse" :title="filters.reverse ? '恢复目录顺序' : '反转目录顺序'" type="button" :aria-pressed="filters.reverse" @click="patch({ reverse: !filters.reverse })">
      <AppIcon name="sort" :size="16" />{{ filters.reverse ? '倒序' : '正序' }}
    </button>
    <button v-if="filters.language || filters.category || filters.illustrated || filters.reverse"
      type="button" @click="emit('change', newBookFilters())">重置目录</button>
  </div>
</template>

<style scoped>
.directory-options { display: flex; flex-wrap: wrap; align-items: center; gap: 7px; margin: 0; }
button, select {
  width: auto; display: inline-flex; align-items: center; justify-content: center; gap: 5px;
  min-height: 38px; padding: 6px 12px; border-radius: 8px; font-size: 13px; font-weight: 550;
  border: 1px solid transparent; color: var(--text); background: var(--surface-raised); cursor: pointer;
}
button:hover, select:hover { border-color: var(--accent); }
button[aria-pressed="true"] { background: var(--accent-soft); color: var(--accent-deep); border-color: var(--accent); }
.reverse { margin-left: auto; }
@media (max-width: 700px) {
  .directory-options { gap: 6px; }
  button, select { min-height: 44px; padding: 7px 10px; }
  :global(#main-content .directory-options select) { font-size: 13px; }
}
</style>
