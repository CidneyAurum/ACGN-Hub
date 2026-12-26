<script setup lang="ts">
import { computed } from "vue";
import type { Media } from "@/domain/media";
import { useSearchSessionStore } from "@/stores/search-session";
import MediaCard from "./MediaCard.vue";
const props = defineProps<{ media: Media }>();
const session = useSearchSessionStore();
const related = computed(() => session.relatedTo(props.media));
</script>

<template>
  <section v-if="related.length" class="related-media" aria-labelledby="related-title">
    <h2 id="related-title">相关推荐</h2>
    <div class="poster-grid">
      <MediaCard v-for="item in related" :key="item.id" :media="item" :show-save="false" compact />
    </div>
  </section>
</template>

<style scoped>
.related-media { margin: 0 0 30px; }
h2 { font-size: 21px; color: var(--text-strong); margin-bottom: 14px; }
@media (max-width: 760px) {
  h2 { font-size: 18px; margin-bottom: 10px; }
  .poster-grid > :nth-child(n+4) { display: none; }
}
</style>
