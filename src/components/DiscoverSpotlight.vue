<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { RouterLink } from "vue-router";
import { animeSubjectId } from "@/domain/anime-episodes";
import type { Media } from "@/domain/media";
import { getMediaRating } from "@/domain/media-rating";
import { useMediaTitlesStore } from "@/stores/media-titles";
import { useSearchSessionStore } from "@/stores/search-session";
import { useTrackingStore } from "@/stores/tracking";
import CoverScene from "./CoverScene.vue";
import AppIcon from "./AppIcon.vue";

const props = defineProps<{
  items: Media[];
  topic: string;
  label: string;
  saving: Set<string>;
  isSaved: (id: string) => boolean;
}>();
defineEmits<{ "toggle-save": [media: Media] }>();
const titles = useMediaTitlesStore();
const session = useSearchSessionStore();
const tracking = useTrackingStore();
const highlights = computed(() => props.items.slice(0, 5));
const picked = ref(0);
watch(() => highlights.value[0]?.id, () => { picked.value = 0; });
const featured = computed(() => highlights.value[picked.value] ?? highlights.value[0]);
const title = computed(() => titles.displayTitle(featured.value));
const details = computed(() => "/media/" + encodeURIComponent(featured.value.id));
const watchable = computed(() => !!animeSubjectId(featured.value));
const rating = computed(() => getMediaRating(featured.value));
const saved = computed(() => props.isSaved(featured.value.id));
const watching = computed(() => saved.value && tracking.get(featured.value).status === "watching");
const saveLabel = computed(() => saved.value ? "取消收藏" : watchable.value ? "加入想看" : "加入收藏");
const subtitle = computed(() => featured.value.description?.replace(/\s+/g, " ").trim()
  || (featured.value.originalTitle !== title.value ? featured.value.originalTitle : ""));
function remember(): void {
  session.remember([{ media: featured.value, score: 100, reason: "exact" }]);
}

let start: { x: number; y: number } | undefined;
function startSwipe(event: TouchEvent): void {
  const point = event.touches[0];
  start = event.touches.length === 1 ? { x: point.clientX, y: point.clientY } : undefined;
}
function finishSwipe(event: TouchEvent): void {
  if (!start) return;
  const dx = event.changedTouches[0].clientX - start.x;
  const dy = event.changedTouches[0].clientY - start.y;
  start = undefined;
  if (Math.abs(dx) > 45 && Math.abs(dx) > 2 * Math.abs(dy)) {
    const count = highlights.value.length;
    picked.value = (picked.value + count + (dx < 0 ? 1 : -1)) % count;
  }
}
</script>

<template>
  <section v-if="featured" class="anime-spotlight" :aria-label="label"
    @touchstart.passive="startSwipe" @touchend.passive="finishSwipe" @touchcancel="start = undefined">
    <RouterLink class="spotlight-poster" :to="details" :title="title" :aria-label="'查看精选' + title" @click="remember">
      <CoverScene :key="featured.id" :src="featured.coverUrl" />
    </RouterLink>
    <div class="spotlight-copy">
      <div class="spotlight-topic">
        <span>{{ topic }}</span><span v-if="rating && rating > 0" class="spotlight-score">★ {{ rating.toFixed(1) }}</span>
      </div>
      <h2 id="anime-spotlight-title" aria-live="polite">{{ title }}</h2>
      <p v-if="subtitle" class="spotlight-description">{{ subtitle }}</p>
      <div class="spotlight-actions">
        <RouterLink v-if="watchable" class="spotlight-primary" :to="'/watch/' + encodeURIComponent(featured.id)" @click="remember">
          <AppIcon name="play" :size="18" />{{ watching ? '继续观看' : '在线观看' }}
        </RouterLink>
        <RouterLink v-else class="spotlight-primary" :to="details" @click="remember">
          探索这部作品 <AppIcon name="arrow" :size="17" />
        </RouterLink>
        <button type="button" class="spotlight-wish" :disabled="saving.has(featured.id)" :aria-pressed="saved"
          :title="saveLabel" :aria-label="saveLabel + title" @click="$emit('toggle-save', featured)">
          <AppIcon name="bookmark" :size="20" />
        </button>
      </div>
    </div>
    <div v-if="highlights.length > 1" class="spotlight-select" role="group" aria-label="切换推荐">
      <button v-for="(item, index) in highlights" :key="item.id" type="button"
        :aria-label="'切换到' + titles.displayTitle(item)" :aria-pressed="featured.id === item.id" @click="picked = index">
        <span></span>
      </button>
    </div>
  </section>
</template>

<style scoped>
.anime-spotlight {
  position: relative; isolation: isolate; overflow: hidden; display: flex; align-items: center;
  min-height: clamp(260px, 21vw, 365px); padding: 30px clamp(26px, 3.1vw, 56px) 38px;
  color: white; border-radius: 15px; background: #191728;
}
.spotlight-poster { position: absolute; inset: 0; border-radius: inherit; }
.spotlight-poster:focus-visible { outline-offset: -4px; }
.spotlight-copy { position: relative; pointer-events: none; width: 49%; min-width: 0; text-shadow: 0 2px 10px #0b081b72; }
.spotlight-copy :is(a, button) { pointer-events: auto; }
.spotlight-topic { display: flex; gap: 14px; align-items: center; font-size: 14px; font-weight: 600; color: #f5f0ff; }
.spotlight-score { color: #ffdb8c; font-variant-numeric: tabular-nums; }
.spotlight-copy h2 { margin: 9px 0 0; font-size: clamp(31px, 3.15vw, 54px); font-weight: 750; line-height: 1.22; letter-spacing: -.025em; }
.spotlight-copy h2, .spotlight-description {
  display: -webkit-box; -webkit-box-orient: vertical; overflow: hidden; -webkit-line-clamp: 2;
  color: inherit; text-decoration: none; overflow-wrap: anywhere;
}
.spotlight-description { margin-top: 12px; color: #f2eff9; font-size: 14px; line-height: 1.65; max-width: 34em; }
.spotlight-actions { display: flex; gap: 12px; margin-top: 21px; text-shadow: none; }
.spotlight-primary, .spotlight-wish {
  display: inline-flex; justify-content: center; align-items: center; gap: 9px;
  border-radius: 10px; height: 44px; text-decoration: none;
  transition: background var(--transition), transform var(--transition);
}
.spotlight-primary { padding: 0 23px; color: #211431; background: #c4a4ff; font-weight: 700; font-size: 15px; }
.spotlight-primary:hover { background: #ddcaff; transform: translateY(-1px); }
.spotlight-primary svg:first-child, .spotlight-wish[aria-pressed="true"] svg { fill: currentColor; }
.spotlight-wish { width: 44px; background: #100e2466; color: #fff; border: 1px solid #ffffff6b; backdrop-filter: blur(7px); }
.spotlight-wish[aria-pressed="true"], .spotlight-wish:hover { color: #decbff; background: #30214dcc; }
.spotlight-select { position: absolute; bottom: 1px; left: 50%; transform: translateX(-50%); display: flex; }
.spotlight-select button { border: 0; padding: 0; display: grid; place-items: center; width: 26px; height: 34px; background: none; }
.spotlight-select span { border-radius: 50%; width: 8px; height: 8px; background: #ffffff8a; box-shadow: 0 1px 4px #14112555; }
.spotlight-select [aria-pressed=true] span { background: #d2b0ff; transform: scale(1.25); }
@media (max-width: 1000px) {
  .spotlight-copy { width: 58%; }
  .spotlight-copy h2 { font-size: 29px; }
  .spotlight-description { font-size: 13px; }
}
@media (max-width: 700px), (max-width: 1000px) and (max-height: 500px) {
  .anime-spotlight { padding: 22px 16px 34px; min-height: clamp(185px, 47vw, 255px); border-radius: 12px; }
  .spotlight-copy { width: 65%; }
  .spotlight-copy h2 { font-size: clamp(22px, 6.4vw, 32px); line-height: 1.25; }
  .spotlight-topic { font-size: 12px; gap: 8px; }
  .spotlight-description { display: none; }
  .spotlight-actions { margin-top: 16px; gap: 8px; }
  .spotlight-primary { padding-inline: 14px; font-size: 13px; gap: 5px; }
  .spotlight-select button { height: 32px; width: 25px; }
  .spotlight-select span { width: 6px; height: 6px; }
}
@media (max-width: 365px) {
  .spotlight-copy { width: 73%; }
  .spotlight-primary { padding-inline: 10px; }
}
@media (max-height: 500px) { .anime-spotlight { min-height: 180px; } }
</style>
