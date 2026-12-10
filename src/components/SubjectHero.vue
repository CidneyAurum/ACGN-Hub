<script setup lang="ts">
import { computed } from "vue";
import type { Media, MediaDetails } from "@/domain/media";
import type { Tracking, TrackingStatus } from "@/stores/tracking";
import { trackingLabels } from "@/stores/tracking";
import MediaPoster from "./MediaPoster.vue";

const props = defineProps<{ media: Media; details?: MediaDetails; saved: boolean; tracking: Tracking; busy?: boolean }>();
defineEmits<{ save: []; resources: []; status: [status: TrackingStatus]; advance: [] }>();
const anime = computed(() => props.media.type === "anime");
const labels = { anime: "动画", manga: "漫画", novel: "轻小说", visual_novel: "Galgame" };
const score = computed(() => {
  const raw = props.media.metadata.raw as { rating?: { score?: number } } | undefined;
  return props.details?.rating?.score ?? (typeof props.media.metadata.rating === "number" ? props.media.metadata.rating : raw?.rating?.score);
});
const episodeLabel = computed(() => ({ anime: "集", manga: "话", novel: "章", visual_novel: "进度" })[props.media.type]);
</script>

<template>
  <section class="subject-hero" :class="{ 'subject-hero--anime': anime }" aria-labelledby="subject-title">
    <div v-if="media.coverUrl" class="subject-backdrop" aria-hidden="true"><MediaPoster :src="media.coverUrl" alt="" loading="eager" /></div><div class="subject-backdrop-wash"></div>
    <div class="subject-hero-body">
      <div class="subject-large-poster"><MediaPoster :src="media.coverUrl" :alt="media.title + ' 封面'" loading="eager" /></div>
      <div class="subject-hero-copy">
        <div class="subject-meta-line"><span>{{ labels[media.type] }}</span><span v-if="media.releaseYear">{{ media.releaseYear }}</span><span v-if="details?.episodes && media.type !== 'visual_novel'">全 {{ details.episodes }} {{ episodeLabel }}</span><span v-if="media.id.startsWith('source:')">来源作品</span></div>
        <h1 id="subject-title" tabindex="-1">{{ media.title }}</h1>
        <p v-if="media.originalTitle && media.originalTitle !== media.title" class="subject-native-title">{{ media.originalTitle }}</p>
        <div v-if="score" class="subject-hero-rating">
          <strong>{{ score.toFixed(1) }}</strong><span>★ {{ details?.rating?.count ? details.rating.count.toLocaleString() + ' 人评分' : '作品评分' }}</span>
        </div>
        <div class="subject-hero-actions">
          <slot name="watch" />
          <button class="subject-find-button" type="button" @click="$emit('resources')">查找资源 <span aria-hidden="true">↓</span></button>
          <button class="subject-save-button" :class="{ saved }" :aria-pressed="saved" :disabled="busy" type="button" @click="$emit('save')">{{ saved ? '♥ 已收藏' : '♡ 收藏作品' }}</button>
          <select :value="saved ? tracking.status : ''" :disabled="busy" aria-label="追番状态" @change="$emit('status', ($event.target as HTMLSelectElement).value as TrackingStatus)">
            <option v-if="!saved" value="" disabled>加入追番…</option>
            <option v-for="(label, value) in trackingLabels" :key="value" :value="value">{{ label }}</option>
          </select>
          <slot name="primary" />
        </div>
        <div v-if="$slots.actions" class="subject-optional-actions"><slot name="actions" /></div>
        <div v-if="saved" class="subject-tracking"><span>已{{ media.type === 'novel' || media.type === 'manga' ? '读' : '看' }} {{ tracking.episode }}{{ tracking.total || details?.episodes ? ' / ' + (tracking.total || details?.episodes) : '' }} {{ episodeLabel }}</span><button :disabled="busy || (!!tracking.total && tracking.episode >= tracking.total)" type="button" @click="$emit('advance')">标记下一{{ episodeLabel }} <span>＋</span></button></div>
      </div>
    </div>
  </section>
</template>

<style scoped>
.subject-hero {
  position: relative;
  isolation: isolate;
  overflow: hidden;
  margin: 0 0 14px;
  border: 1px solid var(--border);
  border-radius: 16px;
  background: var(--surface);
}
.subject-backdrop {
  position: absolute;
  inset: -75px -35px -80px 20%;
  z-index: -2;
  transform: scale(1.12);
  filter: blur(34px);
  opacity: .32;
}
.subject-backdrop :deep(.media-poster) { height: 100%; aspect-ratio: auto; }
.subject-backdrop-wash {
  position: absolute;
  inset: 0;
  z-index: -1;
  background: linear-gradient(90deg, var(--surface) 10%, rgba(var(--surface-rgb), .93) 51%, rgba(var(--surface-rgb), .68));
}
.subject-hero-body {
  display: grid;
  grid-template-columns: clamp(108px, 14vw, 178px) minmax(0, 1fr);
  align-items: start;
  gap: 22px;
  padding: clamp(18px, 3vw, 33px);
}
.subject-hero-copy { min-width: 0; align-self: center; }
.subject-large-poster {
  overflow: hidden;
  border-radius: 10px;
  aspect-ratio: 2 / 2.92;
  box-shadow: var(--shadow-lift);
}
.subject-large-poster :deep(.media-poster) { height: 100%; }
.subject-hero h1 { margin: 6px 0; color: var(--text-strong); font-size: clamp(24px, 3vw, 37px); line-height: 1.27; font-weight: 740; overflow-wrap: anywhere; scroll-margin-top: 84px; }
.subject-meta-line { display: flex; align-items: center; flex-wrap: wrap; gap: 4px 9px; color: var(--text-muted); font-size: 13px; }
.subject-meta-line > span + span::before { content: '·'; margin-right: 8px; color: var(--text-dim); }
.subject-native-title { margin: 0 0 6px; color: var(--text-muted); font-size: 13px; line-height: 1.5; overflow-wrap: anywhere; }
.subject-hero-rating { display: flex; align-items: baseline; gap: 7px; color: var(--rating); font-size: 12px; }
.subject-hero-rating strong { font-size: 20px; font-variant-numeric: tabular-nums; }
.subject-hero-actions, .subject-tracking { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; }
.subject-hero-actions { margin-top: 13px; }
.subject-hero-actions :is(button,select) {
  min-width: 0; min-height: 42px; padding: 6px 12px; border: 1px solid var(--border-strong); border-radius: 9px;
  background: var(--surface-2); color: var(--text); font-size: 13px; cursor: pointer; white-space: nowrap;
}
.subject-hero-actions select { width: auto; max-width: 100%; }
.subject-hero-actions .subject-find-button { background: var(--accent-strong); border-color: var(--accent-strong); color: var(--accent-contrast); font-weight: 700; }
.subject-hero-actions .subject-find-button:hover { background: var(--accent-hover); border-color: var(--accent-hover); }
.subject-find-button span { margin-left: 8px; }
.subject-hero-actions .subject-save-button.saved { background: var(--accent-soft); color: var(--accent-deep); border-color: var(--border-strong); }
.subject-optional-actions { margin-top: 7px; }
.subject-tracking { margin-top: 10px; color: var(--text-muted); font-size: 13px; }
.subject-tracking button { min-height: 36px; border: 1px solid var(--border-strong); border-radius: 8px; padding: 5px 9px; background: var(--surface-2); color: var(--accent-deep); }
.subject-hero :is(button, select, a):focus-visible { outline: 2px solid var(--accent-deep); outline-offset: 2px; }
button:disabled,select:disabled { opacity: .52; cursor: not-allowed; }
.subject-hero--anime .subject-backdrop { inset: -26% -2% -50% 24%; filter: blur(15px); opacity: .62; }
.subject-hero--anime .subject-backdrop :deep(img) { object-position: center 30%; }
.subject-hero--anime .subject-backdrop :deep(.poster-fallback) { display: none; }
.subject-hero--anime .subject-backdrop-wash {
  background: linear-gradient(96deg, var(--surface) 3%, rgba(var(--surface-rgb), .88) 40%, rgba(var(--surface-rgb), .34)),
    linear-gradient(0deg, rgba(var(--surface-rgb), .92), rgba(var(--surface-rgb), .14) 80%);
}
.subject-hero--anime .subject-hero-body { grid-template-columns: clamp(124px, 16vw, 196px) minmax(0, 1fr); gap: clamp(17px, 3.3vw, 44px); padding: clamp(18px, 3.8vw, 52px); }
.subject-hero--anime .subject-large-poster { border: 1px solid var(--border-strong); }
.subject-hero--anime h1 { font-size: clamp(26px, 4vw, 50px); line-height: 1.16; margin-block: 9px; }
.subject-hero--anime .subject-meta-line > span:first-child { color: var(--accent-deep); font-weight: 700; }
.subject-hero--anime .subject-hero-actions { margin-top: 19px; }
.subject-hero--anime .subject-hero-actions .subject-find-button { background: var(--surface-2); border-color: var(--border-strong); color: var(--text); }
.subject-hero--anime .subject-hero-actions .subject-find-button:hover { background: var(--surface-hover); border-color: var(--accent-deep); }
@media (max-width: 580px) {
  .subject-hero-body { grid-template-columns: clamp(64px,19vw,86px) minmax(0,1fr); gap: 8px 11px; padding: 12px; }
  .subject-hero-copy { display: contents; }
  .subject-large-poster { grid-column: 1; grid-row: 1 / span 4; }
  .subject-meta-line, .subject-hero h1, .subject-native-title, .subject-hero-rating { grid-column: 2; }
  .subject-hero h1 { margin: 0; font-size: clamp(19px,5vw,24px); line-height: 1.25; }
  .subject-hero-rating, .subject-meta-line, .subject-native-title { font-size: 12px; }
  .subject-native-title { margin: 0; }
  .subject-hero-actions, .subject-tracking, .subject-optional-actions { grid-column: 1 / -1; margin: 0; }
  .subject-hero-actions { gap: 6px; padding-top: 2px; }
  .subject-hero-actions :is(button,select) { min-height: 44px; padding-inline: 7px; }
  .subject-hero-actions select { flex: 1 1 90px; }
  .subject-backdrop { left: 0; }
  .subject-hero--anime .subject-hero-body { grid-template-columns: clamp(65px, 22vw, 112px) minmax(0, 1fr); gap: 8px 11px; padding: 12px; }
  .subject-hero--anime .subject-backdrop { left: 2%; }
  .subject-hero--anime h1 { margin: 0; font-size: clamp(21px, 5.8vw, 32px); }
  .subject-hero--anime .subject-hero-actions { margin-top: 3px; }
}
@media (min-width: 581px) and (max-height: 500px) {
  .subject-hero-body { grid-template-columns: 84px minmax(0,1fr); gap: 15px; padding: 14px; }
  .subject-hero h1 { font-size: 23px; }
  .subject-hero-actions { margin-top: 8px; }
  .subject-hero-actions :is(button,select) { min-height: 44px; }
  .subject-hero--anime .subject-hero-body { grid-template-columns: 94px minmax(0, 1fr); gap: 15px; padding: 15px; }
  .subject-hero--anime h1 { font-size: 28px; }
  .subject-hero--anime .subject-hero-actions { margin-top: 8px; }
}
</style>
