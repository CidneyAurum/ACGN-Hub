<script setup lang="ts">
import { computed, onMounted, ref, watch } from "vue";
import { useRoute } from "vue-router";
import { useMediaLibraryStore } from "@/stores/media-library";
import { createLibraryFileScanner } from "@/infrastructure/organizer/local-file-scanner";
import { createLocalFileRepository } from "@/infrastructure/database/create-local-file-repository";
import { isTauriRuntime } from "@/shared/runtime";
import { loadSettings } from "@/shared/settings";
import type { LocalFile } from "@/domain/local-file";
import type { Media } from "@/domain/media";
import type { LocalFileRepository } from "@/application/local-file-ports";
import { openPath, revealItemInDir } from "@tauri-apps/plugin-opener";
import MediaCard from "@/components/MediaCard.vue";
import { useMediaTitlesStore } from "@/stores/media-titles";
import { mediaTitleVariants } from "@/domain/media-titles";
import { useTrackingStore, trackingLabels, type TrackingStatus } from "@/stores/tracking";
import { useCollectionGroupsStore } from "@/stores/collection-groups";
import CollectionGrouping from "@/components/CollectionGrouping.vue";
import LocalBookShelf from "@/components/LocalBookShelf.vue";
import { followedWorkSources } from "@/application/followed-work-sources";
import { useConfirmedSourceWorksStore } from "@/stores/confirmed-source-works";
import { useSourceConfigStore } from "@/stores/source-config";
import { useWorkUpdatePreferencesStore } from "@/stores/work-update-preferences";
import { useWorkUpdatesStore } from "@/stores/work-updates";

const library = useMediaLibraryStore();
const mediaTitles = useMediaTitlesStore();
const route = useRoute();
const tracking = useTrackingStore();
const collectionGroups = useCollectionGroupsStore();
const bindings = useConfirmedSourceWorksStore();
const sources = useSourceConfigStore();
const updatePreferences = useWorkUpdatePreferencesStore();
const updates = useWorkUpdatesStore();
const unreadUpdates = computed(() => {
  if (sources.error || library.error || bindings.error || !updatePreferences.readable || updates.error) return 0;
  const followed = followedWorkSources(library.items.filter(({ id }) => !updatePreferences.isPaused(id)), sources.configs, bindings.listAll());
  return followed.reduce((count, work) => count + work.sources.reduce((sum, { key }) =>
    sum + (updates.find(key)?.unread.length ?? 0), 0), 0);
});
const statusFilter = ref<"all" | TrackingStatus>("all");
const statusFilters: Array<{ id: "all" | TrackingStatus; title: string }> = [{ id: "all", title: "全部收藏" }, ...Object.entries(trackingLabels).map(([id, title]) => ({ id: id as TrackingStatus, title }))];
const files = ref<LocalFile[]>([]);
const scanning = ref(false);
const scanError = ref("");
const fileActionError = ref("");
const hashScan = ref(false);
const mediaTypeFilter = ref<"all" | Media["type"]>("all");
const mediaFilters: Array<{ id: "all" | Media["type"]; title: string }> = [
  { id: "all", title: "全部" }, { id: "anime", title: "动画" }, { id: "manga", title: "漫画" },
  { id: "novel", title: "小说" }, { id: "visual_novel", title: "Galgame" },
];
const mediaQuery = ref("");
const fileQuery = ref("");
const fileLimit = ref(100);
const fileStatus = ref("all");
const shelfItems = computed(() => {
  const links = collectionGroups.activeLinks(library.items);
  const hidden = new Set(links.map(({ sourceId }) => sourceId));
  const byId = new Map(library.items.map((item) => [item.id, item]));
  const sourcesByPrimary = new Map<string, Media[]>();
  for (const { primaryId, sourceId } of links) {
    const sources = sourcesByPrimary.get(primaryId) ?? [];
    sources.push(byId.get(sourceId)!);
    sourcesByPrimary.set(primaryId, sources);
  }
  return library.items.filter((item) => !hidden.has(item.id)).map((item) => {
    const sources = sourcesByPrimary.get(item.id) ?? [];
    const members = [item, ...sources];
    const progress = tracking.get(item);
    return { item, sources, members, progress };
  });
});
const visibleMediaItems = computed(() => shelfItems.value.filter(({ item, members }) => {
  if (statusFilter.value !== "all" && !members.some((entry) => tracking.get(entry).status === statusFilter.value)) return false;
  if (mediaTypeFilter.value !== "all" && item.type !== mediaTypeFilter.value) return false;
  const query = mediaQuery.value.trim().toLocaleLowerCase();
  return !query || members.some((entry) => mediaTitleVariants(mediaTitles.apply(entry)).some((title) => title.toLocaleLowerCase().includes(query)));
}));
const filteredFiles = computed(() => files.value.filter((file) => {
  if (fileStatus.value !== "all" && file.status !== fileStatus.value) return false;
  return !fileQuery.value.trim() || file.path.toLocaleLowerCase().includes(fileQuery.value.trim().toLocaleLowerCase());
}));
const visibleFiles = computed(() => filteredFiles.value.slice(0, fileLimit.value));
const presentFiles = computed(() => files.value.filter((file) => file.status !== "missing").length);
const missingFiles = computed(() => files.value.filter((file) => file.status === "missing").length);
const duplicateFiles = computed(() => files.value.filter((file) => file.status === "duplicate").length);
let fileRepository: LocalFileRepository | undefined;

onMounted(async () => {
  restoreFiltersFromRoute();
  try {
    await library.initialize();
    fileRepository = await createLocalFileRepository();
    files.value = await fileRepository.list();
  } catch (cause) { scanError.value = cause instanceof Error ? cause.message : "本地文件索引读取失败"; }
});
watch(() => bindings.listAll().length > 0, (hasBindings) => {
  if (hasBindings) void sources.initialize();
}, { immediate: true });
watch(() => [route.query.type, route.query.status], restoreFiltersFromRoute);

function restoreFiltersFromRoute(): void {
  const status = String(route.query.status ?? "all");
  const type = String(route.query.type ?? "all");
  statusFilter.value = statusFilters.some((filter) => filter.id === status) ? status as typeof statusFilter.value : "all";
  mediaTypeFilter.value = mediaFilters.some((filter) => filter.id === type) ? type as typeof mediaTypeFilter.value : "all";
}

async function scanFiles(): Promise<void> {
  scanning.value = true;
  scanError.value = "";
  try {
    fileRepository ??= await createLocalFileRepository();
    const repository = fileRepository;
    if (!isTauriRuntime()) {
      files.value = await repository.list();
      return;
    }
    const entries = await createLibraryFileScanner().scan(loadSettings().libraryDirectory, hashScan.value);
    await repository.replaceScan(entries);
    files.value = await repository.list();
  } catch (cause) {
    scanError.value = cause instanceof Error ? cause.message : "本地文件扫描失败";
  } finally {
    scanning.value = false;
  }
}

function formatBytes(value: number): string {
  if (!value) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  const index = Math.min(Math.floor(Math.log(value) / Math.log(1024)), units.length - 1);
  return `${(value / 1024 ** index).toFixed(index ? 1 : 0)} ${units[index]}`;
}

function typeLabel(type: string): string {
  return { anime: "动画", manga: "漫画", novel: "小说", visual_novel: "视觉小说" }[type] ?? type;
}

async function remove(mediaId: string): Promise<void> {
  fileActionError.value = "";
  try { await library.remove(mediaId); }
  catch (cause) { fileActionError.value = cause instanceof Error ? cause.message : "移除收藏失败"; }
}

function mediaTitle(mediaId?: string): string {
  const item = library.items.find((entry) => entry.id === mediaId);
  return item ? mediaTitles.displayTitle(item) : "未匹配作品";
}

function updateFileMedia(fileId: string, event: Event): void {
  const mediaId = (event.target as HTMLSelectElement).value || undefined;
  fileActionError.value = "";
  void (async () => {
    if (!fileRepository) fileRepository = await createLocalFileRepository();
    await fileRepository.assignMedia(fileId, mediaId);
    files.value = await fileRepository.list();
  })().catch((cause) => {
    fileActionError.value = cause instanceof Error ? cause.message : "本地文件匹配失败";
  });
}

function openFile(file: LocalFile): void {
  if (!isTauriRuntime()) {
    fileActionError.value = "打开本地文件只在桌面端可用";
    return;
  }
  fileActionError.value = "";
  void openPath(file.path).catch((cause) => {
    fileActionError.value = cause instanceof Error ? cause.message : "打开文件失败";
  });
}

function revealFile(file: LocalFile): void {
  if (!isTauriRuntime()) {
    fileActionError.value = "打开文件位置只在桌面端可用";
    return;
  }
  fileActionError.value = "";
  void revealItemInDir(file.path).catch((cause) => {
    fileActionError.value = cause instanceof Error ? cause.message : "打开文件位置失败";
  });
}
function focusShelf(): void {
  const target = document.getElementById("local-book-shelf-title");
  if (!target) return;
  target.tabIndex = -1;
  target.focus({ preventScroll: true });
  target.scrollIntoView({ block: "start" });
}
</script>

<template>
  <div class="collection-page">
    <header class="collection-heading">
      <h1>我的收藏 <small>{{ shelfItems.length }}</small></h1>
      <div class="collection-heading-actions">
        <button type="button" @click="focusShelf">本地书架</button>
        <RouterLink to="/updates">追更中心<span v-if="unreadUpdates" class="collection-updates-count">未读 {{ unreadUpdates }} 条</span></RouterLink>
        <RouterLink to="/search">发现作品 <span>＋</span></RouterLink>
      </div>
    </header>
    <nav class="collection-status-tabs" aria-label="追番状态"><button :aria-pressed="statusFilter === filter.id" v-for="filter in statusFilters" :key="filter.id" :class="{ active: statusFilter === filter.id }" type="button" @click="statusFilter = filter.id">{{ filter.title }}<small>{{ filter.id === 'all' ? shelfItems.length : shelfItems.filter(({ members }) => members.some((item) => tracking.get(item).status === filter.id)).length }}</small></button></nav>
    <div class="collection-toolbar"><div class="collection-types" aria-label="内容类型"><button :aria-pressed="mediaTypeFilter === filter.id" v-for="filter in mediaFilters" :key="filter.id" :class="{ active: mediaTypeFilter === filter.id }" type="button" @click="mediaTypeFilter = filter.id">{{ filter.title }}</button></div><input v-model="mediaQuery" aria-label="搜索收藏作品" type="search" placeholder="在我的收藏中搜索…" /></div>
    <div v-if="library.error || fileActionError" class="collection-warning" role="alert">{{ library.error || fileActionError }}<button v-if="library.error" type="button" @click="library.initialize">重试</button></div>
    <section v-if="library.loading && !library.items.length" class="collection-empty" role="status"><h2>正在打开收藏…</h2></section>
    <section v-else-if="!library.items.length" class="collection-empty"><h2>还没有收藏作品</h2><p>收藏一部动画、漫画、小说或 Galgame，为它记下自己的进度。</p><RouterLink class="primary-button" to="/search">去发现第一部作品</RouterLink></section>
    <section v-else-if="visibleMediaItems.length" class="collection-grid poster-grid" aria-label="收藏作品">
      <div v-for="{ item, sources, progress } in visibleMediaItems" :key="item.id" class="collection-card">
        <MediaCard :media="item" :saved="true" @toggle-save="remove(item.id)">
          <template #footer><span>{{ trackingLabels[progress.status] }}</span><span v-if="progress.episode">{{ progress.episode }}{{ progress.total ? ' / ' + progress.total : '' }} {{ item.type === 'novel' ? '卷' : item.type === 'manga' ? '话' : '集' }}</span><span v-else>{{ item.releaseYear || typeLabel(item.type) }}</span></template>
        </MediaCard>
        <progress v-if="progress.total && progress.episode" class="work-progress" :aria-label="item.title + '进度'"
          :value="progress.episode" :max="progress.total" />
        <details v-if="sources.length" class="collection-card-sources">
          <summary>{{ sources.length }} 个来源收藏</summary>
          <RouterLink v-for="source in sources" :key="source.id" :to="'/media/' + encodeURIComponent(source.id)">{{ mediaTitles.displayTitle(source) }}</RouterLink>
        </details>
      </div>
    </section>
    <section v-else class="collection-empty"><h2>这个分组还没有作品</h2><p>切换筛选，或在作品详情中更新追番状态。</p><button class="ghost-button" type="button" @click="statusFilter = 'all'; mediaTypeFilter = 'all'; mediaQuery = ''">查看全部收藏</button></section>
    <CollectionGrouping :items="library.items" />
    <LocalBookShelf :catalogue="library.items" />
    <details class="library-files-panel"><summary>本地文件 <span>索引与扫描 · {{ presentFiles }} 个文件</span></summary>
    <div class="card-heading">
      <div><h3>本地文件索引</h3><p class="muted">扫描范围：{{ loadSettings().libraryDirectory || "未设置" }} · 存在 {{ presentFiles }} · 缺失 {{ missingFiles }} · 重复 {{ duplicateFiles }}</p></div>
      <label class="scan-option"><input v-model="hashScan" type="checkbox" /><span>计算 SHA-256（较慢）</span></label>
      <button class="ghost-button" :disabled="scanning" type="button" @click="scanFiles">{{ scanning ? "扫描中…" : "扫描 Library" }}</button>
    </div>
    <p v-if="scanError" class="error-message">{{ scanError }}</p>
    <p v-if="fileActionError" class="error-message">{{ fileActionError }}</p>
    <div class="list-toolbar"><input v-model="fileQuery" aria-label="筛选本地文件" type="search" placeholder="搜索本地文件路径" /><select v-model="fileStatus" aria-label="本地文件状态"><option value="all">全部状态</option><option value="present">存在</option><option value="missing">缺失</option><option value="duplicate">重复</option></select></div>
    <div v-if="!files.length && !scanError" class="empty-state"><span>{{ isTauriRuntime() ? "尚无扫描记录。点击“扫描 Library”建立本地文件索引。" : "浏览器开发模式不会访问本地文件系统。" }}</span></div>
    <div v-else-if="files.length && !filteredFiles.length" class="empty-state"><span>没有符合当前筛选的文件。</span></div>
    <div v-else class="file-index-list">
      <div v-for="file in visibleFiles" :key="file.id" class="file-index-row">
        <div class="file-index-main">
          <span :title="file.path">{{ file.path }}</span>
          <code>{{ file.status === 'missing' ? '缺失' : file.status === 'duplicate' ? '重复' : '存在' }} · {{ formatBytes(file.sizeBytes) }} · {{ mediaTitle(file.mediaId) }}</code>
        </div>
        <div class="file-index-actions">
          <select :value="file.mediaId ?? ''" aria-label="手动匹配作品" @change="updateFileMedia(file.id, $event)">
            <option value="">未匹配</option>
            <option v-for="media in library.items" :key="media.id" :value="media.id">{{ mediaTitles.displayTitle(media) }}</option>
          </select>
          <button class="small-button" :disabled="file.status === 'missing'" type="button" @click="openFile(file)">打开文件</button>
          <button class="small-button" :disabled="file.status === 'missing'" type="button" @click="revealFile(file)">文件位置</button>
        </div>
      </div>
    </div>
    <div v-if="filteredFiles.length > visibleFiles.length" class="form-footer"><button class="ghost-button" type="button" @click="fileLimit += 100">再显示 100 个</button><span class="muted">已显示 {{ visibleFiles.length }} / {{ filteredFiles.length }}</span></div>
  </details>
  </div>
</template>

<style scoped>
.collection-heading, .collection-heading-actions, .collection-toolbar, .collection-types, .collection-status-tabs {
  display: flex; align-items: center; flex-wrap: wrap; gap: 9px;
}
.collection-heading, .collection-toolbar { justify-content: space-between; gap: 15px; margin-bottom: 21px; }
.collection-heading h1 { margin: 0; font-size: 28px; letter-spacing: -.02em; color: var(--text-strong); }
.collection-heading h1 small { color: var(--text-muted); font-weight: 500; font-size: 16px; }
.collection-heading-actions :is(a,button), .collection-types button {
  display: inline-flex; align-items: center; gap: 6px; min-height: 38px; font-size: 14px; border: 0;
  padding: 7px 13px; border-radius: 9px; background: var(--surface-raised); color: var(--text); text-decoration: none;
}
.collection-heading-actions a:last-child { color: var(--accent-contrast); background: var(--accent-strong); font-weight: 650; }
.collection-updates-count { color: var(--accent-deep); font-size: 12px; white-space: nowrap; }
.collection-status-tabs { flex-wrap: nowrap; overflow-x: auto; gap: clamp(18px, 2.1vw, 33px); border-bottom: 1px solid var(--border); scrollbar-width: thin; }
.collection-status-tabs button {
  flex: none; min-height: 44px; padding: 7px 0 10px; border: 0; border-bottom: 3px solid transparent;
  color: var(--text-muted); font-size: 15px; background: transparent;
}
.collection-status-tabs button.active { color: var(--accent-deep); border-color: var(--accent); font-weight: 700; }
.collection-status-tabs small { margin-left: 6px; font-size: 12px; }
.collection-toolbar { margin-top: 15px; }
.collection-toolbar input { max-width: 290px; font-size: 14px; padding: 10px 13px; }
.collection-types button { background: none; color: var(--text-muted); }
.collection-types button.active, .collection-types button:hover, .collection-heading-actions :is(a,button):hover {
  background: var(--accent-soft); color: var(--accent-deep);
}
.collection-card { min-width: 0; }
.work-progress { width: 100%; display: block; margin-top: 7px; height: 4px; appearance: none; border-radius: 8px; overflow: hidden; }
.work-progress::-webkit-progress-bar { background: var(--surface-raised); }
.work-progress::-webkit-progress-value { background: var(--accent); }
.collection-card-sources { color: var(--text-muted); font-size: 13px; margin-top: 7px; }
.collection-card-sources a { color: var(--accent-deep); display: block; margin-block: 7px; overflow-wrap: anywhere; }
summary { cursor: pointer; }
.collection-empty { text-align: center; padding: clamp(30px, 5vw, 80px) 12px; color: var(--text-muted); }
.collection-empty h2 { font-size: 20px; color: var(--text-strong); margin-bottom: 10px; }
.collection-empty p { margin-bottom: 26px; font-size: 14px; line-height: 1.65; }
.collection-empty a { display: inline-flex; text-decoration: none; font-size: 14px; }
.collection-warning { padding-block: 14px; color: var(--red); }
.collection-warning button { background: var(--error-bg); color: var(--red); border: none; padding: 7px; }
.library-files-panel { margin-top: 28px; border-top: 1px solid var(--border); padding-top: 22px; }
.library-files-panel > summary { color: var(--text); font-size: 15px; }
.library-files-panel > summary span { color: var(--text-muted); margin-left: 10px; font-size: 13px; }
.library-files-panel[open] > summary { margin-bottom: 17px; }
.library-files-panel .card-heading { flex-wrap: wrap; }
.library-files-panel .list-toolbar { margin-block: 17px; }
:deep(#local-book-shelf-title) { scroll-margin-top: 90px; }
@media (max-width: 820px) {
  .collection-heading h1 { font-size: 24px; }
  .collection-toolbar input { max-width: none; }
  .collection-heading-actions, .collection-types { gap: 4px; }
  .collection-heading-actions :is(a,button), .collection-types button { padding: 6px 10px; min-height: 42px; font-size: 13px; }
  .collection-types { width: 100%; justify-content: space-between; }
  .collection-types button { padding-inline: 7px; }
  .collection-status-tabs button { font-size: 14px; }
  .collection-toolbar, .collection-heading { margin-bottom: 15px; gap: 8px; }
  .collection-toolbar { margin-top: 9px; }
}
</style>
