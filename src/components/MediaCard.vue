<script setup lang="ts">
import { computed } from "vue";
import { RouterLink } from "vue-router";
import type { Media } from "@/domain/media";
import { getMediaRating } from "@/domain/media-rating";
import AppIcon from "./AppIcon.vue";
import MediaPoster from "./MediaPoster.vue";
import { useSearchSessionStore } from "@/stores/search-session";
import { useMediaTitlesStore } from "@/stores/media-titles";
const props = withDefaults(defineProps<{ media: Media; saved?: boolean; showSave?: boolean; compact?: boolean }>(), { saved: false, showSave: true });
defineEmits<{ "toggle-save": [media: Media] }>();
const session = useSearchSessionStore();
const titles = useMediaTitlesStore();
const display = computed(() => titles.apply(props.media));
const destination = computed(() => "/media/" + encodeURIComponent(props.media.id));
const rating = computed(() => getMediaRating(props.media));
const typeLabels = { anime: "动画", manga: "漫画", novel: "轻小说", visual_novel: "Galgame" };
function remember(): void { session.remember([{ media: props.media, score: 100, reason: "exact" }]); }
</script>
<template>
  <article class="subject-card media-card" :class="{ compact }">
    <RouterLink class="subject-cover-link media-cover" :to="destination" :aria-label="'查看' + display.title" @click="remember">
      <MediaPoster :src="media.coverUrl" :alt="display.title + ' 封面'" />
      <span v-if="rating && rating > 0" class="subject-score">★ {{ rating.toFixed(1) }}</span>
      <span v-if="!compact" class="subject-type">{{ typeLabels[media.type] }}</span>
      <span class="subject-hover-action">查看作品 <AppIcon name="arrow" :size="15" /></span>
    </RouterLink>
    <button v-if="showSave" class="subject-save" :class="{ saved }" :aria-label="(saved ? '取消收藏' : '收藏') + display.title" type="button" :aria-pressed="saved" @click="$emit('toggle-save', media)">
      <AppIcon name="bookmark" :size="17" />
    </button>
    <RouterLink class="subject-name" :to="destination" @click="remember">{{ display.title }}</RouterLink>
    <div v-if="!compact || $slots.footer" class="subject-caption"><slot name="footer"><span>{{ media.releaseYear || '年份未定' }}</span><span>{{ media.originalTitle && media.originalTitle !== display.title ? media.originalTitle : typeLabels[media.type] }}</span></slot></div>
  </article>
</template>
<style scoped>
.subject-card { position: relative; min-width: 0; }
.subject-cover-link {
  display: block; position: relative; width: 100%; aspect-ratio: 2 / 2.86;
  border-radius: 10px; overflow: hidden; text-decoration: none;
  background: var(--surface-raised); box-shadow: var(--shadow-card);
  transition: box-shadow var(--transition);
}
.subject-cover-link :deep(img) { transition: transform .3s ease, opacity .25s; }
.subject-score, .subject-type, .subject-save {
  position: absolute; display: flex; align-items: center; justify-content: center;
  background: #10101ac4; color: white; backdrop-filter: blur(9px); border-radius: 6px;
}
.subject-score, .subject-type { left: 8px; font-size: 11px; padding: 3px 6px; }
.subject-score { top: 8px; color: #ffe198; font-weight: 650; }
.subject-type { bottom: 8px; }
.subject-hover-action {
  position: absolute; inset: auto 0 0; display: flex; justify-content: space-between;
  padding: 36px 12px 12px; font-size: 13px; color: white; background: linear-gradient(transparent,#11111bd6);
  opacity: 0; transition: opacity var(--transition);
}
.subject-save {
  top: 7px; right: 7px; width: 32px; height: 32px; border-radius: 50%;
  padding: 0; border: 0; transition: opacity var(--transition), background var(--transition);
}
.subject-save.saved { color: #241436; background: #d3b8ff; }
.subject-save.saved svg { fill: currentColor; }
.subject-save:hover { background: var(--accent-strong); color: var(--accent-contrast); }
.subject-name {
  display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden;
  margin-top: 8px; font-size: 15px; line-height: 1.45; font-weight: 600;
  text-decoration: none; color: var(--text-strong); overflow-wrap: anywhere;
}
.subject-name:hover { color: var(--accent-deep); }
.subject-caption { display: flex; gap: 6px; margin-top: 4px; font-size: 12px; color: var(--text-muted); overflow: hidden; white-space: nowrap; }
.subject-caption > span + span { overflow: hidden; text-overflow: ellipsis; }
.subject-caption > span + span::before { content: "·"; margin-right: 6px; }
@media (hover:hover) and (pointer:fine) {
  .subject-save:not(.saved), .compact .subject-score { opacity: 0; }
  .subject-card:is(:hover,:focus-within) :is(.subject-save,.subject-score) { opacity: 1; }
  .subject-cover-link:hover { box-shadow: var(--shadow-lift); }
  .subject-cover-link:hover :deep(img) { transform: scale(1.045); }
  .subject-cover-link:hover .subject-hover-action { opacity: 1; }
  .subject-cover-link:hover .subject-type { opacity: 0; }
}
@media (max-width: 700px) {
  .subject-cover-link { border-radius: 8px; }
  .subject-name { font-size: 13px; margin-top: 6px; }
  .subject-caption { font-size: 11px; }
  .subject-save { width: 34px; height: 34px; top: 4px; right: 4px; }
  .subject-save::before { content: ""; position: absolute; inset: -5px; }
  .subject-score { top: 7px; left: 5px; padding: 3px 4px; font-size: 10px; }
  .compact .subject-score { display: none; }
}
</style>
