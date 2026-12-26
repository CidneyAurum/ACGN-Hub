<script setup lang="ts">
import { computed } from "vue";
import { RouterLink } from "vue-router";
import { workBookLink, readingPosition, type WorkBook } from "@/application/work-reading";
import type { RecentReadingItem } from "@/domain/recent-reading";
import { bookEditionFileKey } from "@/domain/book-edition-matrix";
import AppIcon from "./AppIcon.vue";

const props = defineProps<{
  books: WorkBook[];
  current: WorkBook;
  progress?: RecentReadingItem;
  kind: "novel" | "manga";
}>();
defineEmits<{ editions: [] }>();
const visible = computed(() => [props.current, ...props.books.filter((item) => item !== props.current)].slice(0, 4));
</script>

<template>
  <section class="offline-books" aria-labelledby="offline-title">
    <header>
      <h2 id="offline-title" tabindex="-1">{{ kind === 'novel' ? '离线卷册' : '离线漫画' }} <small>{{ books.length }}</small></h2>
      <button type="button" @click="$emit('editions')">全部版本 <AppIcon name="right" :size="15" /></button>
    </header>
    <div class="offline-grid">
      <RouterLink v-for="book in visible" :key="bookEditionFileKey(book.file)" :to="workBookLink(book, progress)"
        :class="{ reading: book === current && progress }" :title="book.file.path">
        <AppIcon :name="book === current && progress ? 'bookmark' : 'manga'" :size="21" />
        <div>
          <strong>{{ book.title }}</strong>
          <small>{{ book.edition }}</small>
          <span v-if="book === current && progress">{{ readingPosition(progress) }}</span>
        </div>
        <progress v-if="book === current && progress?.kind === 'text'" :value="progress.position" max="1" aria-label="阅读进度" />
      </RouterLink>
    </div>
  </section>
</template>

<style scoped>
.offline-books { margin: 12px 0 18px; }
header, button, a { display: flex; align-items: center; gap: 8px; }
header { justify-content: space-between; margin-bottom: 8px; }
h2 { color: var(--text-strong); font-size: 20px; scroll-margin-top: 70px; }
small { color: var(--text-muted); font-weight: 400; font-size: 12px; }
button { min-height: 40px; background: none; border: none; color: var(--accent-deep); font-size: 13px; }
.offline-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(218px, 100%), 1fr)); gap: 10px; }
a {
  position: relative; align-items: flex-start; gap: 12px; color: var(--text); background: var(--surface);
  border: 1px solid var(--border); border-radius: 10px; padding: 15px; overflow: hidden;
  font-size: 14px; text-decoration: none;
}
a > svg { flex: none; color: var(--accent-deep); }
a.reading, a:hover { background: var(--accent-soft); }
a > div { display: grid; min-width: 0; gap: 4px; }
a :is(strong, small) { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
a span { font-size: 13px; color: var(--accent-deep); overflow-wrap: anywhere; }
progress { position: absolute; inset: auto 0 0; width: 100%; height: 4px; appearance: none; }
progress::-webkit-progress-bar { background: var(--border); }
progress::-webkit-progress-value { background: var(--work-accent); }
@media (max-width: 700px) {
  h2 { font-size: 18px; }
  .offline-grid { grid-auto-flow: column; grid-template-columns: none; grid-auto-columns: min(82%, 270px); overflow-x: auto; scroll-snap-type: x proximity; padding-block: 3px; }
  .offline-grid a { scroll-snap-align: start; }
}
</style>
