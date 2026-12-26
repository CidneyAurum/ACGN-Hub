<script lang="ts">
import { VndbProvider } from "@/infrastructure/metadata/vndb-provider";
const discoveryProvider = new VndbProvider();
</script>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { RouterLink } from "vue-router";
import AppIcon from "@/components/AppIcon.vue";
import MediaCard from "@/components/MediaCard.vue";
import DiscoverSpotlight from "./DiscoverSpotlight.vue";
import type { Media } from "@/domain/media";
import type { VndbDiscoveryResult, VndbDiscoverySort } from "@/infrastructure/metadata/vndb-provider";
import { useSearchSessionStore } from "@/stores/search-session";

const props = defineProps<{
  sort: VndbDiscoverySort;
  saved: Media[];
  saving: Set<string>;
  isSaved: (id: string) => boolean;
}>();
const emit = defineEmits<{ "toggle-save": [media: Media]; "change-sort": [sort: VndbDiscoverySort] }>();
const session = useSearchSessionStore();
const items = ref<Media[]>([]);
const result = ref<VndbDiscoveryResult>();
const loading = ref(false);
const error = ref("");
const stale = ref(false);
const retryAppend = ref(false);
const sortName = computed(() => props.sort === "recent" ? "近两年新作" : "中文可用佳作");
let generation = 0;
let disposed = false;
let timer: ReturnType<typeof setInterval> | undefined;
let lastAttemptAt = 0;
let lastDate = localDate();

watch(() => props.sort, () => {
  items.value = []; result.value = undefined; stale.value = false;
  void load();
}, { immediate: true });
onMounted(() => {
  timer = setInterval(refreshIfDue, 60_000);
  window.addEventListener("focus", refreshIfDue);
  window.addEventListener("online", onOnline);
  document.addEventListener("visibilitychange", onVisibilityChange);
});
onBeforeUnmount(() => {
  disposed = true; generation++;
  if (timer) clearInterval(timer);
  window.removeEventListener("focus", refreshIfDue);
  window.removeEventListener("online", onOnline);
  document.removeEventListener("visibilitychange", onVisibilityChange);
});
function localDate(): string { const date = new Date(); return `${date.getFullYear()}-${date.getMonth() + 1}-${date.getDate()}`; }
function onVisibilityChange(): void { if (!document.hidden) refreshIfDue(); }
function onOnline(): void {
  if (!loading.value && (!result.value || stale.value)) void load(true);
  else refreshIfDue();
}
function refreshIfDue(): void {
  if (disposed || loading.value || document.hidden || Date.now() - lastAttemptAt < 60_000) return;
  if (localDate() !== lastDate || !result.value || Date.now() - Date.parse(result.value.updatedAt) >= 30 * 60_000) void load(true);
}
async function load(refresh = false, append = false): Promise<void> {
  if (append && (loading.value || !result.value?.hasMore)) return;
  const request = ++generation;
  const sort = props.sort;
  const page = append ? (result.value?.page ?? 0) + 1 : 1;
  lastAttemptAt = Date.now(); lastDate = localDate();
  loading.value = true; error.value = ""; retryAppend.value = append;
  try {
    const next = await discoveryProvider.discover({ sort, page, refresh });
    if (disposed || request !== generation || sort !== props.sort) return;
    items.value = [...new Map([...(append ? items.value : []), ...next.items].map((media) => [media.id, media])).values()];
    result.value = next; stale.value = false;
    session.remember(next.items.map((media) => ({ media, score: 100, reason: "exact" as const })));
  } catch (cause) {
    if (!disposed && request === generation) {
      error.value = cause instanceof Error ? cause.message : "Galgame 推荐暂时未能加载，请稍后重试。";
      stale.value = items.value.length > 0;
    }
  } finally { if (!disposed && request === generation) loading.value = false; }
}
function changeSort(event: Event): void {
  const value = (event.target as HTMLSelectElement).value;
  if (value === "rating" || value === "recent") emit("change-sort", value);
}
</script>

<template>
  <div class="gal-discovery" aria-label="Galgame 发现">
    <DiscoverSpotlight v-if="items.length" :items="items" :is-saved="isSaved" :saving="saving"
      label="Galgame 精选" :topic="sortName + ' · VNDB'" @toggle-save="emit('toggle-save', $event)" />
    <div v-else-if="loading" class="catalog-loading" role="status">正在加载 Galgame 推荐…</div>
    <nav class="catalog-links" aria-label="游戏工具">
      <RouterLink :to="{ path: '/search', query: { type: 'visual_novel' } }"><AppIcon name="search" :size="16" />搜索作品</RouterLink>
      <RouterLink :to="{ path: '/resources', query: { type: 'visual_novel' } }"><AppIcon name="games" :size="18" />寻找资源</RouterLink>
    </nav>
    <slot name="resources" />
    <section class="gal-catalog" aria-label="Galgame 推荐封面墙">
      <header class="gal-section-heading"><div><h2>{{ sortName }}</h2></div><div class="gal-catalog-actions"><label><span class="visually-hidden">Galgame 推荐排序</span><select aria-label="Galgame 推荐排序" :value="sort" @change="changeSort"><option value="rating">中文可用佳作</option><option value="recent">近两年新作</option></select></label><button type="button" class="gal-refresh" :disabled="loading" aria-label="刷新 Galgame 推荐" @click="load(true)"><AppIcon name="refresh" :size="15" />{{ loading ? '更新中' : '刷新' }}</button></div></header>
      <p class="gal-catalog-note">{{ sort === 'recent' ? '按原作近两年发售日期排序，至少 5 人评分。' : '按 VNDB 评分排序，至少 50 人评分。' }}中文可用包含官方与民间翻译，版本、语言和获取条件请在资源入口核对。</p>
      <p v-if="stale && result" class="gal-notice" role="status">更新未完成，保留上次加载的目录。更新于 {{ new Date(result.updatedAt).toLocaleString() }}。</p>
      <p v-if="error && items.length" class="gal-error" role="alert">{{ error }}<button type="button" :disabled="loading" @click="load(false, retryAppend)">重试</button></p>
      <div v-if="loading && !items.length" class="gal-wall poster-grid" role="status" aria-label="正在加载 Galgame 推荐"><div v-for="number in 12" :key="number" class="gal-poster-skeleton"></div></div>
      <div v-else-if="items.length" class="gal-wall poster-grid"><MediaCard compact v-for="media in items" :key="media.id" :media="media" :saved="isSaved(media.id)" @toggle-save="emit('toggle-save', $event)" /></div>
      <div v-else class="gal-empty"><AppIcon :name="error ? 'warning' : 'games'" :size="30" /><h3>{{ error ? 'Galgame 推荐暂时未能加载' : '这个分类暂时没有作品' }}</h3><p>{{ error || '可以切换排序，也可以搜索喜欢的作品。' }}</p><div><button type="button" class="gal-primary" @click="load(true)">重新加载</button><RouterLink :to="{ path: '/search', query: { type: 'visual_novel' } }">搜索 Galgame →</RouterLink></div></div>
      <footer v-if="result && items.length" class="gal-catalog-footer"><p>VNDB 官方作品资料<span>已显示 {{ items.length }} 部</span><time :datetime="result.updatedAt">更新于 {{ new Date(result.updatedAt).toLocaleString() }}{{ result.cached ? ' · 缓存' : '' }}</time></p><button v-if="result.hasMore" type="button" class="gal-secondary" :disabled="loading" @click="load(false, true)">{{ loading ? '正在加载…' : '加载更多 Galgame' }}<AppIcon name="arrow" :size="15" /></button><span v-else class="gal-end">已显示全部作品</span></footer>
    </section>
    <section v-if="saved.length" class="gal-shelf" aria-label="已收藏的 Galgame"><header class="gal-section-heading"><div><h2>收藏的 Galgame</h2></div><RouterLink :to="{ path: '/library', query: { type: 'visual_novel' } }">查看收藏 <AppIcon name="arrow" :size="15" /></RouterLink></header><div class="gal-wall poster-grid"><MediaCard compact v-for="media in saved.slice(0, 6)" :key="media.id" :media="media" :saved="true" @toggle-save="emit('toggle-save', $event)" /></div></section>
  </div>
</template>

<style scoped src="./discovery-catalog.css"></style>
