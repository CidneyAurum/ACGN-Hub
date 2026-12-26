<script setup lang="ts">
import { computed } from "vue";
import { getMediaRating } from "@/domain/media-rating";
import type { Media, MediaDetails } from "@/domain/media";
import type { Tracking, TrackingStatus } from "@/stores/tracking";
import { trackingLabels } from "@/stores/tracking";
import BookJacket from "./BookJacket.vue";
import CoverScene from "./CoverScene.vue";
import AppIcon from "./AppIcon.vue";
import MediaPoster from "./MediaPoster.vue";

const props = defineProps<{ media: Media; details?: MediaDetails; saved: boolean; tracking: Tracking; busy?: boolean; hasReading?: boolean; hasDirectory?: boolean }>();
defineEmits<{ save: []; resources: []; status: [status: TrackingStatus]; advance: []; colors: [colors: Record<string, string>] }>();
const anime = computed(() => props.media.type === "anime");
const labels = { anime: "动画", manga: "漫画", novel: "轻小说", visual_novel: "Galgame" };
const book = computed(() => props.media.type === "novel" || props.media.type === "manga");
const statuses = computed<Record<TrackingStatus, string>>(() => book.value
  ? { wish: "想读", watching: "在读", completed: "读完", on_hold: "搁置", dropped: "弃读" }
  : props.media.type === "visual_novel"
    ? { wish: "想玩", watching: "在玩", completed: "通关", on_hold: "搁置", dropped: "弃玩" }
    : trackingLabels);
const action = computed(() => {
  if (!book.value) return "找资源";
  if (props.media.type === "novel") return props.hasDirectory ? "查看卷册" : "查找卷册";
  return props.hasDirectory ? "选择章节" : "查找章节";
});
const credit = computed(() => {
  if (!book.value) return;
  const authors = props.media.metadata.sourceAuthors;
  if (Array.isArray(authors)) {
    const names = authors.filter((value): value is string => typeof value === "string" && !!value.trim());
    if (names.length) return "作者 · " + names.join(" / ");
  }
  const raw = props.media.metadata.raw as { infobox?: { key: string; value?: unknown }[] } | undefined;
  if (Array.isArray(raw?.infobox)) {
    const person = raw.infobox.find((entry) => ["作者", "原作", "漫画", "作画"].includes(entry?.key) && typeof entry?.value === "string");
    if (person) return person.key + " · " + person.value;
  }
  const author = props.details?.staff.find(({ role }) => role && ["作者", "原作", "作画"].includes(role));
  if (author) return author.role + " · " + author.name;
  if (typeof props.media.metadata.authorName === "string") return props.media.metadata.authorName;
});
const genre = computed(() => props.details?.tags.find((tag) =>
  tag !== props.media.title && tag !== props.media.originalTitle && tag !== labels[props.media.type] && !/^\d{4}(?:年\d{1,2}月?)?$/.test(tag) && tag.length <= 10));
const score = computed(() => props.details?.rating?.score ?? getMediaRating(props.media));
const synopsis = computed(() => {
  const text = (props.details?.summary || props.media.description || "").replace(/\s+/g, " ").split("[简介原文]")[0].trim();
  return text.length > 82 ? text.slice(0, 82) + "…" : text;
});
const episodeLabel = computed(() => ({ anime: "集", manga: "话", novel: "章", visual_novel: "进度" })[props.media.type]);
</script>

<template>
  <section class="subject-hero" :class="[media.type, { 'has-art': media.coverUrl || book, book }]" aria-labelledby="subject-title">
    <CoverScene v-if="media.coverUrl" :src="media.coverUrl" detail @colors="$emit('colors', $event)" />
    <div class="subject-hero-body">
      <div v-if="media.coverUrl || book" class="subject-large-poster">
        <MediaPoster v-if="media.coverUrl" :src="media.coverUrl" :alt="media.title + ' 封面'" loading="eager" />
        <BookJacket v-else :title="media.title" :manga="media.type === 'manga'" />
      </div>
      <div class="subject-hero-copy">
        <h1 id="subject-title" tabindex="-1">{{ media.title }}</h1>
        <p v-if="media.originalTitle && media.originalTitle !== media.title" class="subject-native-title">{{ media.originalTitle }}</p>
        <p v-if="credit" class="book-credit">{{ credit }}</p>
        <div class="subject-meta-line">
          <span v-if="media.releaseYear">{{ media.releaseYear }}</span>
          <span>{{ labels[media.type] }}</span>
          <span v-if="details?.episodes && media.type !== 'visual_novel'">全 {{ details.episodes }} {{ episodeLabel }}</span>
          <span v-if="media.id.startsWith('source:')">来源作品</span>
          <span v-else-if="genre">{{ genre }}</span>
        </div>
        <div v-if="score" class="subject-hero-rating">
          <AppIcon name="star" :size="19" /><strong>{{ score.toFixed(1) }}</strong>
          <span v-if="details?.rating?.count">{{ details.rating.count.toLocaleString() }} 人评分</span>
        </div>
        <p v-if="synopsis" class="subject-synopsis">{{ synopsis }}</p>
        <div v-if="hasReading" class="book-position"><AppIcon name="bookmark" :size="15" /><slot name="reading" /></div>
        <div class="subject-hero-actions" :class="{ 'find-first': !anime && !hasReading }">
          <slot name="watch" />
          <button class="subject-save-button" :class="{ saved }" :aria-pressed="saved" :disabled="busy"
            :aria-label="saved ? '♥ 已收藏' : '♡ 收藏作品'" type="button" @click="$emit('save')">
            <AppIcon name="heart" :size="17" />{{ saved ? '已收藏' : '收藏' }}
          </button>
          <button class="subject-find-button" type="button" :aria-label="book ? '查找资源 · ' + action : '查找资源'" @click="$emit('resources')">
            <AppIcon :name="book ? (hasDirectory ? 'list' : 'manga') : 'search'" :size="17" />{{ action }}
          </button>
          <slot name="primary" />
        </div>
        <div class="subject-meta-tools">
          <select :value="saved ? tracking.status : ''" :disabled="busy" aria-label="追番状态" :title="book ? '阅读状态' : anime ? '追番状态' : '游戏状态'"
            @change="$emit('status', ($event.target as HTMLSelectElement).value as TrackingStatus)">
            <option v-if="!saved" value="" disabled>{{ anime ? '加入追番' : book ? '阅读状态' : '游戏状态' }}</option>
            <option v-for="(label, value) in statuses" :key="value" :value="value">{{ label }}</option>
          </select>
          <div v-if="saved" class="subject-tracking">
            <span>已{{ media.type === 'novel' || media.type === 'manga' ? '读' : '看' }} {{ tracking.episode }}{{ tracking.total || details?.episodes ? ' / ' + (tracking.total || details?.episodes) : '' }} {{ episodeLabel }}</span>
            <button :disabled="busy || (!!tracking.total && tracking.episode >= tracking.total)" type="button"
              @click="$emit('advance')">标记下一{{ episodeLabel }} <AppIcon name="plus" :size="14" /></button>
          </div>
          <slot name="actions" />
        </div>
      </div>
    </div>
  </section>
</template>

<style scoped>
.subject-hero { position: relative; isolation: isolate; min-width: 0; }
.subject-hero .cover-scene {
  z-index: -1; inset: -68px calc(-1 * var(--shell-gutter)) -45px;
}
.subject-hero-body {
  display: flex; align-items: center; gap: clamp(20px, 2vw, 36px);
  min-height: clamp(316px, 27vw, 430px); padding-block: 36px 20px;
}
.subject-hero:not(.has-art) .subject-hero-body { min-height: 0; }
.subject-large-poster {
  overflow: hidden; border-radius: 11px; width: clamp(146px, 13vw, 212px); flex: none;
  aspect-ratio: 2 / 2.86; box-shadow: 0 7px 27px #0c0a203d;
}
.subject-hero-copy { min-width: 0; max-width: min(660px, 64%); }
.subject-hero h1 {
  margin: 0; color: var(--text-strong); font-size: clamp(30px, 3.3vw, 54px);
  line-height: 1.2; font-weight: 750; letter-spacing: -.02em; overflow-wrap: anywhere; scroll-margin-top: 84px;
}
.subject-meta-line, .subject-native-title { margin: 8px 0 0; font-size: 14px; color: var(--text); line-height: 1.5; overflow-wrap: anywhere; }
.subject-meta-line { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 10px; }
.subject-meta-line > span + span::before { content: "·"; margin-right: 10px; }
.subject-native-title { overflow: hidden; white-space: nowrap; text-overflow: ellipsis; opacity: .85; }
.subject-hero-rating { margin-top: 9px; display: flex; gap: 7px; color: var(--rating); align-items: center; }
.subject-hero-rating strong { font-size: 20px; font-variant-numeric: tabular-nums; }
.subject-hero-rating svg, .subject-save-button.saved svg { fill: currentColor; }
.subject-hero-rating span { font-size: 12px; color: var(--text); }
.subject-synopsis {
  display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; overflow: hidden;
  overflow-wrap: anywhere; line-height: 1.7; max-width: 35em; margin-top: 12px; font-size: 15px;
}
.subject-hero-actions, .subject-meta-tools, .subject-tracking { display: flex; align-items: center; flex-wrap: wrap; }
.subject-hero-actions { gap: 10px; margin-top: 18px; }
.subject-hero-actions > :is(.subject-find-button, .subject-save-button) {
  display: inline-flex; align-items: center; justify-content: center; gap: 7px;
  min-height: 44px; padding: 6px 17px; border: 1px solid var(--border-strong); border-radius: 9px;
  background: rgba(var(--surface-rgb), .83); color: var(--text-strong); font-size: 14px; font-weight: 600;
}
.subject-hero-actions > :is(.subject-find-button,.subject-save-button):hover, .subject-hero-actions button.saved { color: var(--accent-deep); background: var(--accent-soft); }
.subject-meta-tools { gap: 2px 14px; margin-top: 10px; color: var(--text-muted); font-size: 13px; }
.subject-meta-tools select { width: auto; padding: 5px 7px; min-height: 34px; font-size: 13px; background: rgba(var(--surface-rgb), .8); cursor: pointer; }
.subject-tracking { gap: 4px 10px; }
.subject-tracking button { display: inline-flex; align-items: center; gap: 2px; border: 0; min-height: 34px; padding: 0; color: var(--accent-deep); background: none; }
button:disabled, select:disabled { opacity: .52; cursor: default; }
@media (max-width: 1060px) {
  .subject-hero-copy { max-width: none; }
  .subject-hero-actions { gap: 7px; }
  .subject-hero-actions button { padding-inline: 10px; }
  .subject-hero-body { padding-block: 22px 14px; }
}
@media (max-width: 700px) {
  .subject-hero .cover-scene {
    inset: calc(-58px - env(safe-area-inset-top, 0px)) calc(-1 * var(--shell-gutter)) auto;
    height: calc(clamp(130px, 43vw, 244px) + 140px + env(safe-area-inset-top, 0px));
  }
  .subject-hero-body { display: block; min-height: 0; padding: 12px 0 0; }
  .has-art .subject-hero-body { padding-top: clamp(130px, 43vw, 244px); }
  .subject-large-poster { display: none; }
  .subject-hero h1 { font-size: clamp(23px, 6.6vw, 34px); }
  .subject-native-title { display: none; }
  .subject-meta-line { font-size: 13px; margin-top: 6px; }
  .subject-hero-rating { margin-top: 4px; }
  .subject-hero-rating strong { font-size: 17px; }
  .subject-synopsis { margin-top: 6px; font-size: 14px; line-height: 1.5; }
  .subject-hero-actions { margin-top: 13px; gap: 7px; }
  .subject-meta-tools { align-items: center; }
  .subject-hero-actions > :is(.subject-find-button, .subject-save-button) { flex: 1 0 auto; padding-inline: 7px; gap: 4px; font-size: 13px; }
  .subject-meta-tools { gap: 0 9px; margin-top: 5px; font-size: 12px; }
  .subject-meta-tools select, .subject-tracking button { min-height: 40px; }
  :global(#main-content .subject-meta-tools select) { font-size: 12px; }
}
@media (max-width: 365px) {
  .subject-hero-actions { gap: 5px; }
  .subject-hero-actions button { padding-inline: 6px; }
  .subject-hero-actions > :is(.subject-find-button, .subject-save-button) { font-size: 12px; padding-inline: 5px; }
  .subject-hero-actions button svg { width: 14px; }
}
@media (max-height: 500px) {
  .subject-hero-body, .has-art .subject-hero-body { min-height: 0; padding: 6px 0; }
  .subject-large-poster { width: 105px; }
  .subject-native-title, .subject-synopsis { display: none; }
  .subject-hero h1 { font-size: 22px; }
  .subject-meta-line, .subject-hero-actions, .subject-meta-tools, .subject-hero-rating { margin-top: 5px; }
  .subject-hero .cover-scene { opacity: .48; }
}
/* Books keep the cover readable while leaving the first screen for the directory. */
.book .cover-scene { opacity: .45; }
.book.novel .cover-scene { opacity: .24; filter: saturate(.8); }
.book .subject-large-poster { width: clamp(134px, 12vw, 182px); border-radius: 5px 11px 11px 5px; }
.book .subject-hero-body { min-height: 0; padding-block: 15px 22px; }
.book .subject-hero-copy { max-width: min(75%, 800px); }
.book h1 { font-size: clamp(26px, 2.45vw, 40px); }
.book.novel h1 { font-family: "Noto Serif CJK SC", "Source Han Serif SC", "Songti SC", "SimSun", serif; font-weight: 700; }
.book-credit { margin-top: 8px; font-size: 14px; color: var(--text); overflow-wrap: anywhere; }
.book-position { display: flex; align-items: center; gap: 6px; margin-top: 12px; font-size: 13px; color: var(--accent-deep); font-weight: 600; }
.book-position svg { flex: none; }
.book-position :slotted(span) { overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
.subject-hero-actions.find-first .subject-find-button { order: -1; background: var(--work-accent); color: var(--accent-contrast); border-color: transparent; }
.subject-hero-actions.find-first .subject-find-button:hover { background: var(--accent-hover); }
@media (max-width: 700px) {
  .book.has-art .subject-hero-body {
    display: grid; grid-template-columns: clamp(84px, 26vw, 132px) minmax(0, 1fr);
    column-gap: 15px; row-gap: 4px; padding-block: 12px 6px;
  }
  .book .cover-scene { height: 220px; opacity: .25; }
  .book .subject-large-poster { display: block; grid-column: 1; grid-row: 1 / span 5; align-self: start; width: 100%; }
  .book .subject-hero-copy { max-width: none; }
  .book.has-art .subject-hero-copy { display: contents; }
  .book .subject-hero-copy > * { grid-column: 2; margin: 0; }
  .book h1 { font-size: clamp(20px, 5.6vw, 28px); }
  .book .subject-hero-copy > :is(.subject-hero-actions,.subject-meta-tools,.subject-synopsis,.book-position) { grid-column: 1 / -1; margin-top: 7px; }
  .book .subject-hero-copy > .subject-meta-tools { margin-top: 1px; }
  .book .subject-hero-copy > .book-credit { align-self: start; }
  .book .subject-native-title { display: block; font-size: 12px; }
  .book .subject-meta-line, .book-credit { font-size: 12px; }
  .book .subject-synopsis { font-size: 13px; }
}
</style>
