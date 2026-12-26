<script setup lang="ts">
import { computed, nextTick, ref, watch } from "vue";
import type { ResourceItem } from "@/domain/resource";
import type { MediaType } from "@/domain/media";
import type { SourceConfig } from "@/domain/source";
import { duplicateBookResourceLabels } from "@/domain/book-download-selection";
import { emptyGalgameResourceFilters, type GalgameResourceFilters } from "@/domain/galgame-resource";
import { isAndroidRuntime } from "@/shared/runtime";
import AppIcon from "./AppIcon.vue";
import BookDownloadPreview from "@/components/BookDownloadPreview.vue";
const android = isAndroidRuntime();
interface SourceOption { config: SourceConfig; providerId: string; description: string }
const props = defineProps<{
  options: SourceOption[]; source: string; keyword: string; resources: ResourceItem[];
  selected: string[]; loading: boolean; queried: boolean; error: string; notice: string;
  adding: string; batchAdding: boolean; filter: string; protocol: string;
  sourceNames: Record<string, string>; groupTitles: Record<string, string>; warnings: Record<string, string[]>;
  manualUrl: string; manualTitle: string; manualAdding: boolean; exact?: boolean;
  updateScope?: boolean; focusedResourceId?: string;
  playableResourceIds?: ReadonlyMap<string, unknown>;
  openingOnline?: string;
  resumeResourceId?: string;
  directoryItems?: ResourceItem[];
  bookRetryIds?: string[];
  mediaId: string;
  mediaType?: MediaType;
  galgameFilters?: GalgameResourceFilters;
  totalCount?: number;
  work?: string;
}>();
const emit = defineEmits<{
  read: [resource: ResourceItem]; search: []; enable: [config: SourceConfig]; add: [resource: ResourceItem]; play: [resource: ResourceItem]; batch: []; toggle: [id: string]; toggleAll: [];
  "update:source": [value: string]; "update:keyword": [value: string]; "update:filter": [value: string]; "update:protocol": [value: string];
  "update:manualUrl": [value: string]; "update:manualTitle": [value: string]; manual: [];
  "update:galgameFilters": [value: GalgameResourceFilters];
  "update:work": [value: string];
  "confirm-book-download": [ids: string[]];
}>();
const effectiveGalgameFilters = computed(() => props.galgameFilters ?? emptyGalgameResourceFilters());
const hasGalgameFilters = computed(() => props.mediaType === "visual_novel" && (effectiveGalgameFilters.value.chinese || effectiveGalgameFilters.value.windows || effectiveGalgameFilters.value.game || effectiveGalgameFilters.value.excludeMachine || effectiveGalgameFilters.value.acquisition !== "all"));
function updateGalgameFilter<K extends keyof GalgameResourceFilters>(key: K, value: GalgameResourceFilters[K]): void {
  emit("update:galgameFilters", { ...effectiveGalgameFilters.value, [key]: value });
}
function clearFilters(): void {
  emit("update:filter", ""); emit("update:protocol", "all"); emit("update:galgameFilters", emptyGalgameResourceFilters());
}
const enabledOptions = computed(() => props.options.filter((option) => option.config.enabled));
const disabledOptions = computed(() => props.options.filter((option) => !option.config.enabled));
const resultPage = ref(1);
const directoryTop = ref<HTMLElement>();
const sourceTop = ref<HTMLElement>();
function showSection(section?: HTMLElement): void {
  section?.focus({ preventScroll: true });
  section?.scrollIntoView({ block: "start" });
}
function setPage(page: number): void {
  resultPage.value = page;
  void nextTick(() => showSection(directoryTop.value));
}
function refreshSource(): void {
  emit("search");
  if (hasEntries.value) void nextTick(() => showSection(directoryTop.value));
}
const selectedWork = computed({ get: () => props.work ?? "all", set: (value: string) => emit("update:work", value) });
const pageSize = 40;
const workOptions = computed(() => {
  const workMap = new Map<string, { key: string; label: string; count: number }>();
  for (const item of props.directoryItems ?? props.resources) {
    const key = `${item.sourceId}:${item.sourceItemId}`;
    const edition = props.mediaType !== "visual_novel" && typeof item.metadata.editionLabel === "string" ? item.metadata.editionLabel : "";
    const title = props.groupTitles[item.id] || String(item.metadata.seriesTitle || item.title);
    const current = workMap.get(key) ?? { key, label: title + (edition ? ` · ${edition}` : ` · ${item.sourceItemId}`), count: 0 };
    current.count++; workMap.set(key, current);
  }
  return [...workMap.values()];
});
const selectedResources = computed(() => selectedWork.value === "all" ? props.resources : props.resources.filter((item) => `${item.sourceId}:${item.sourceItemId}` === selectedWork.value));
function androidUnsupported(resource: ResourceItem): boolean {
  return isAndroidRuntime() && (resource.protocol !== "http" || ["public_video", "jmcomic_cbz"].includes(String(resource.metadata.downloadMode)));
}
const downloadableResources = computed(() => selectedResources.value.filter((resource) => resource.metadata.downloadMode !== "external_link" && !androidUnsupported(resource)));
const bookKind = computed(() => !props.updateScope && (props.mediaType === "novel" || props.mediaType === "manga") ? props.mediaType : undefined);
const hasEntries = computed(() => !!bookKind.value && !!props.totalCount);
const displayError = computed(() => props.error.replace(/signal timed out/gi, "请求超时，请稍后重试或切换来源"));
const directoryTitle = computed(() => {
  if (props.updateScope) return "关注更新的资源";
  if (bookKind.value) return bookKind.value === "manga" ? "章节目录" : "卷册目录";
  return props.exact ? "这部作品的资源" : "查找资源";
});
const directoryNote = computed(() => {
  if (props.updateScope) return "正在查看这条更新所绑定的来源。";
  if (props.mediaType === "visual_novel") return "中文 Windows 本体优先。文件直链使用内置下载器，官网、商店和分享页在浏览器打开。";
  if (bookKind.value === "manga") return props.exact ? "已锁定当前来源，可直接选话阅读或下载。" : "先核对译本和语言，再选话阅读或下载。";
  if (bookKind.value === "novel") return "下载后可离线阅读。插图数量与收录范围以各卷标注为准。";
  return props.exact ? "已选择来源中的准确作品。" : "选择来源检索，先核对作品、季数与语言，再加入下载。";
});
const searchHint = computed(() => {
  if (props.mediaType === "visual_novel") return "搜索版本、网盘… 空格可组合多个词";
  if (bookKind.value === "manga") return "输入话数或标题，如 12.5";
  if (bookKind.value === "novel") return "搜索卷名、格式或语言";
  return "筛选集数、字幕、清晰度";
});
const previewsBooks = computed(() => props.mediaType === "novel" || props.mediaType === "manga");
const bookLabels = computed(() => duplicateBookResourceLabels(previewsBooks.value ? selectedResources.value : [], props.sourceNames));
// The group heading already names the series. Keep it accessible in the
// full resource name while showing the chapter or volume only once.
function titleParts(item: ResourceItem, series: string): [string, string] {
  const title = bookLabels.value.get(item.id) ?? item.title;
  const prefix = series + " · ";
  return title.startsWith(prefix) && title.length > prefix.length ? [prefix, title.slice(prefix.length)] : ["", title];
}
const pageCount = computed(() => Math.max(1, Math.ceil(selectedResources.value.length / pageSize)));
watch(() => [props.source, props.filter, props.protocol, props.resources, props.galgameFilters, props.focusedResourceId], () => { resultPage.value = 1; });
watch(selectedWork, () => { resultPage.value = 1; });
watch(workOptions, () => { if (!workOptions.value.some((item) => item.key === selectedWork.value)) selectedWork.value = "all"; });
const groups = computed(() => {
  const grouped = new Map<string, { title: string; sourceName: string; resources: ResourceItem[]; warnings: string[] }>();
  for (const resource of selectedResources.value.slice((resultPage.value - 1) * pageSize, resultPage.value * pageSize)) {
    const edition = props.mediaType !== "visual_novel" && typeof resource.metadata.editionLabel === "string" ? resource.metadata.editionLabel : "";
    const baseTitle = props.groupTitles[resource.id] || String(resource.metadata.seriesTitle || "");
    const title = baseTitle + (edition ? ` · ${edition}` : "");
    const sourceName = props.sourceNames[resource.id] || resource.sourceId;
    const key = `${resource.sourceId}:${resource.sourceItemId}`;
    const group = grouped.get(key) ?? { title: title || sourceName, sourceName, resources: [], warnings: [] };
    group.resources.push(resource);
    group.warnings = [...new Set([...group.warnings, ...(props.warnings[resource.id] ?? [])])];
    grouped.set(key, group);
  }
  return [...grouped.entries()].map(([key, group]) => ({ ...group, key }));
});
const selectedCount = computed(() => downloadableResources.value.filter((resource) => props.selected.includes(resource.id)).length);
const allSelected = computed(() => downloadableResources.value.length > 0 && selectedCount.value === downloadableResources.value.length);
function actionLabel(resource: ResourceItem): string {
  if (androidUnsupported(resource)) return "需电脑版";
  if (resource.metadata.downloadMode === "external_link") return typeof resource.metadata.actionLabel === "string" ? resource.metadata.actionLabel : "打开来源";
  if (resource.metadata.downloadMode === "public_video") return "下载视频";
  if (resource.metadata.downloadMode === "novel_txt") return resource.metadata.contentScope === "free-chapters-only" ? "下载免费章节" : "下载本卷";
  if (resource.format?.toLowerCase() === "epub") return "下载 EPUB";
  if (props.mediaType === "novel" && resource.format?.toLowerCase() === "txt") return "下载 TXT";
  if (["manga_cbz", "jmcomic_cbz"].includes(String(resource.metadata.downloadMode))) return "下载章节";
  return resource.protocol === "magnet" ? "磁力下载" : resource.protocol === "torrent" ? "种子下载" : "直接下载";
}
function resourceChips(resource: ResourceItem): string[] {
  const language = ({ zh: "中文", "zh-hk": "繁体中文", "zh-tw": "繁体中文", "zh-Hant": "繁体中文", en: "英文", ja: "日文" } as Record<string, string>)[resource.language ?? ""] || resource.language;
  const pages = resource.metadata.pages;
  const label = typeof resource.metadata.resourceLabel === "string" ? resource.metadata.resourceLabel.trim() : undefined;
  const text = (key: string) => typeof resource.metadata[key] === "string" ? String(resource.metadata[key]).trim() : undefined;
  const list = (key: string) => Array.isArray(resource.metadata[key]) ? resource.metadata[key].filter((value): value is string => typeof value === "string").join(" / ") : undefined;
  return [...new Set([label, text("resourceTypeLabel"), ...(props.mediaType === "visual_novel" ? [text("editionLabel"), text("translationLabel"), text("formLabel")] : []), resource.resolution, list("languageLabels") || language, list("platformLabels") || text("platform"), list("runtimeLabels"), resource.format, typeof pages === "number" && pages > 0 ? `${pages} 页` : undefined, resource.sizeBytes ? formatBytes(resource.sizeBytes) : text("size"),
    list("providerNames"),
    props.mediaType === "novel" && ["txt", "epub"].includes(resource.format?.toLowerCase() ?? "") && typeof resource.metadata.chapterCount === "number" ? `${resource.metadata.chapterCount} 章正文` : undefined,
    resource.format?.toLowerCase() === "epub" && typeof resource.metadata.imageCount === "number" ? `${resource.metadata.imageCount} 张插图` : undefined,
    resource.metadata.downloadMode === "novel_txt" && typeof resource.metadata.restrictedChapterCount === "number" && resource.metadata.restrictedChapterCount > 0 ? `${resource.metadata.restrictedChapterCount} 章受限，不包含` : undefined,
    props.mediaType === "novel" && resource.format?.toLowerCase() === "txt" ? text("contentNote") : undefined,
    resource.protocol === "magnet" ? "Magnet" : resource.protocol === "torrent" ? "Torrent" : undefined].filter((item): item is string => Boolean(item)))];
}
function formatBytes(bytes: number): string {
  const units = ["B", "KB", "MB", "GB", "TB"];
  const unit = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  return `${(bytes / 1024 ** unit).toFixed(unit > 1 ? 1 : 0)} ${units[unit]}`;
}
function sourceFiles(resource: ResourceItem): Array<{ name: string; sha256?: string }> {
  if (props.mediaType !== "visual_novel" || !Array.isArray(resource.metadata.files)) return [];
  return resource.metadata.files.slice(0, 100).flatMap((value) => {
    if (!value || typeof value !== "object" || Array.isArray(value)) return [];
    const file = value as Record<string, unknown>;
    if (typeof file.fileName !== "string" || !file.fileName.trim()) return [];
    return [{ name: file.fileName.trim(), ...(typeof file.sha256 === "string" && /^[a-f\d]{64}$/i.test(file.sha256) ? { sha256: file.sha256.toLowerCase() } : {}) }];
  });
}
function archiveEntries(resource: ResourceItem): string[] {
  if (props.mediaType !== "visual_novel" || !Array.isArray(resource.metadata.archiveEntries)) return [];
  return resource.metadata.archiveEntries.filter((value): value is string => typeof value === "string" && Boolean(value.trim())).slice(0, 100);
}
</script>

<template>
  <section id="subject-resources" class="subject-resources-panel" :class="{ 'anime-resources': mediaType === 'anime', 'book-directory': bookKind, populated: hasEntries }" :data-book="bookKind" aria-label="作品资源" :data-total="resources.length">
    <header>
      <div>
        <h2 ref="directoryTop" id="subject-resources-title" tabindex="-1">{{ directoryTitle }}</h2>
        <p v-if="!hasEntries">{{ directoryNote }}</p>
      </div>
      <div class="resource-header-actions">
        <slot v-if="updateScope" name="update-scope" />
        <button v-else-if="hasEntries" class="directory-jump" type="button" @click="showSection(sourceTop)">
          <AppIcon name="sliders" :size="16" />来源与检索
        </button>
        <RouterLink v-else :to="{ path: '/resources', query: { type: mediaType, q: keyword.trim() || undefined } }">{{ exact && mediaType === 'visual_novel' ? '跨来源寻找这个作品 ↗' : '直接在来源中选作品 ↗' }}</RouterLink>
        <slot name="back" />
      </div>
    </header>
    <div v-if="error || notice || loading" class="directory-status">
      <p v-if="error" class="resource-panel-error" role="alert">{{ displayError }}</p>
      <p v-if="notice" class="resource-panel-note" role="status">{{ notice }}</p>
      <div v-if="loading" class="resource-search-progress" role="status">
        <span></span>
        <div><strong>正在读取来源…</strong><small>你可以先浏览已加载的内容。</small></div>
      </div>
    </div>
    <p v-if="exact && mediaType === 'visual_novel'" class="resource-exact-note">准确来源作品 · {{ options[0]?.config.name || '当前来源' }}<span>其他来源需重新确认作品和版本。</span></p>
    <button v-if="updateScope" class="resource-update-retry" :disabled="loading || batchAdding || !!adding" type="button" @click="$emit('search')">重新读取绑定来源</button>
    <div v-else class="source-setup">
      <header v-if="hasEntries" class="source-setup-heading">
        <h3 ref="sourceTop" tabindex="-1">来源与检索</h3>
        <button type="button" class="directory-jump" @click="showSection(directoryTop)">返回目录 <AppIcon name="arrow" :size="16" /></button>
      </header>
      <slot name="confirmed-sources" />
      <form v-if="enabledOptions.length" class="resource-search-bar" @submit.prevent="refreshSource"><input :value="keyword" :disabled="loading || exact" aria-label="资源检索词" placeholder="作品名、原名或别名" @input="$emit('update:keyword', ($event.target as HTMLInputElement).value)" /><select :value="source" :disabled="loading || exact" aria-label="资源来源" @change="$emit('update:source', ($event.target as HTMLSelectElement).value)"><option value="all">全部已启用来源</option><option v-for="option in enabledOptions" :key="option.config.id" :value="option.providerId">{{ option.config.name }}</option></select><button :disabled="loading" type="submit">{{ loading ? '检索中…' : queried ? '重新检索' : '搜索资源' }}</button></form>
      <div v-if="disabledOptions.length && (!enabledOptions.length || !totalCount)" class="source-suggestions"><h3>{{ enabledOptions.length ? '也可以试试这些来源' : '选择一个来源开始' }}</h3><p>点击会启用所选来源并查询当前作品。</p><div class="source-suggestion-grid"><article v-for="option in disabledOptions" :key="option.config.id"><div><strong>{{ option.config.name }}</strong><small>{{ option.description }}</small></div><button :disabled="loading" type="button" @click="$emit('enable', option.config)">启用并搜索 →</button></article></div></div>
      <p v-if="!options.length" class="resource-panel-note">暂没有适用于当前类型的来源配置。可以使用手动链接，或到 <RouterLink to="/sources">来源管理</RouterLink> 添加自己的 RSS。</p>
      <RouterLink v-if="hasEntries" class="other-sources" :to="{ path: '/resources', query: { type: mediaType, q: keyword.trim() || undefined } }">
        直接在来源中选作品 ↗
      </RouterLink>
    </div>
    <div class="directory-list">
      <div v-if="mediaType === 'visual_novel' && (queried || resources.length || totalCount)" class="galgame-resource-filters" aria-label="Galgame 资源条件">
        <div class="galgame-filter-switches"><button type="button" :aria-pressed="effectiveGalgameFilters.chinese" @click="updateGalgameFilter('chinese', !effectiveGalgameFilters.chinese)">中文</button><button type="button" :aria-pressed="effectiveGalgameFilters.windows" @click="updateGalgameFilter('windows', !effectiveGalgameFilters.windows)">Windows</button><button type="button" :aria-pressed="effectiveGalgameFilters.game" @click="updateGalgameFilter('game', !effectiveGalgameFilters.game)">游戏本体</button><button type="button" :aria-pressed="!!effectiveGalgameFilters.excludeMachine" @click="updateGalgameFilter('excludeMachine', !effectiveGalgameFilters.excludeMachine)">排除机翻</button></div>
        <label><span>获取方式</span><select :value="effectiveGalgameFilters.acquisition" aria-label="Galgame 获取方式" @change="updateGalgameFilter('acquisition', ($event.target as HTMLSelectElement).value as GalgameResourceFilters['acquisition'])"><option value="all">全部获取方式</option><option value="direct">文件直链</option><option value="external">站外页面</option></select></label>
        <small>按来源标明的语言、平台和版本筛选；未注明翻译方式的资源仍会保留。</small>
      </div>
      <div class="directory-toolbar">
        <slot name="directory" />
        <div v-if="hasEntries || resources.length || filter || protocol !== 'all' || hasGalgameFilters" class="resource-result-tools"><input :value="filter" type="search" aria-label="筛选资源" :placeholder="searchHint" @input="$emit('update:filter', ($event.target as HTMLInputElement).value)" /><select v-if="!bookKind || protocol !== 'all' || resources.some(item => item.protocol !== 'http')" :value="protocol" aria-label="资源协议" @change="$emit('update:protocol', ($event.target as HTMLSelectElement).value)"><option value="all">全部格式</option><option value="http">HTTP / 章节 / 来源入口</option><option value="magnet">Magnet</option><option value="torrent">Torrent</option></select><button v-if="filter || protocol !== 'all' || hasGalgameFilters" class="resource-clear-filters" type="button" @click="clearFilters">清除筛选</button><label v-if="downloadableResources.length"><input type="checkbox" :checked="allSelected" @change="$emit('toggleAll')" />全选</label><BookDownloadPreview v-if="previewsBooks && downloadableResources.length" :media-id="mediaId" :resources="downloadableResources" :selected="selected" :retry-ids="bookRetryIds" :source-names="sourceNames" :busy="!!adding || batchAdding || loading" @submit="$emit('confirm-book-download', $event)" /><button v-else-if="downloadableResources.length" :disabled="!!adding || batchAdding || !selectedCount" type="button" @click="$emit('batch')">{{ batchAdding ? '正在添加…' : `下载所选 ${selectedCount || ''}` }}</button></div>
      </div>
      <label v-if="workOptions.length > 1" class="resource-edition-choice"><span>{{ bookKind === 'manga' ? '作品与译本' : bookKind === 'novel' ? '作品与版本' : '作品 / 改编版本' }}</span><select v-model="selectedWork" :disabled="batchAdding || !!adding" aria-label="作品改编版本"><option value="all">查看全部 {{ workOptions.length }} 个版本 / 作品</option><option v-for="work in workOptions" :key="work.key" :value="work.key">{{ work.label }} · {{ work.count }} 条资源</option></select></label>
      <div v-if="selectedResources.length" class="resource-pagination">
        <span>共 {{ selectedResources.length }} 条<template v-if="totalCount !== undefined && totalCount > resources.length"> · {{ bookKind ? '总计' : '已筛选，总计' }} {{ totalCount }} 条</template><template v-if="pageCount > 1"> · 第 {{ resultPage }} / {{ pageCount }} 页</template></span><div v-if="pageCount > 1"><button :disabled="resultPage <= 1" @click="setPage(resultPage - 1)">上一页</button><button :disabled="resultPage >= pageCount" @click="setPage(resultPage + 1)">下一页</button></div></div>
      <section v-for="group in groups" :key="group.key" class="resource-title-group">
        <div class="resource-group-heading"><h3>{{ group.title }}</h3><span>{{ group.sourceName }}</span></div>
        <p v-for="warning in group.warnings" :key="warning" class="resource-match-warning">{{ warning }}</p>
        <div class="resource-entries">
          <article v-for="resource in group.resources" :key="resource.id" class="subject-resource-item" :class="{ 'subject-resource-item--update-target': resource.id === focusedResourceId, 'reading-here': resource.id === resumeResourceId }">
            <label v-if="resource.metadata.downloadMode !== 'external_link' && !androidUnsupported(resource)"><input type="checkbox" :checked="selected.includes(resource.id)" :aria-label="'选择 ' + (bookLabels.get(resource.id) ?? resource.title)" @change="$emit('toggle', resource.id)" /></label>
            <div class="entry-main">
              <div v-if="bookKind" class="unit-title">
                <AppIcon v-if="bookKind === 'novel'" name="manga" :size="17" />
                <strong :title="bookLabels.get(resource.id) ?? resource.title"><span class="visually-hidden">{{ titleParts(resource, group.title)[0] }}</span>{{ titleParts(resource, group.title)[1] }}</strong>
                <small v-if="resource.id === resumeResourceId">上次读到</small>
              </div>
              <strong v-else>{{ resource.title }}</strong><span v-if="resource.id === focusedResourceId" class="resource-update-label">本次更新</span>
              <div class="resource-meta-chips"><span v-for="chip in resourceChips(resource)" :key="chip">{{ chip }}</span></div>
              <details v-if="sourceFiles(resource).length" class="resource-source-files"><summary>原站文件与校验信息</summary><p>以下为来源记录，不代表已校验本地下载文件。</p><ul><li v-for="(file, index) in sourceFiles(resource)" :key="index"><span>{{ file.name }}</span><code v-if="file.sha256">SHA-256 {{ file.sha256 }}</code><small v-else>来源未提供 SHA-256</small></li></ul><small v-if="Number(resource.metadata.fileCount) > 100">仅展开前 100 项；完整文件目录请查看原站。</small></details>
              <details v-if="archiveEntries(resource).length" class="resource-source-files"><summary>查看压缩包内目录</summary><p>以下为原站提供的包内文件列表，可用来核对平台和版本；不是独立下载项。</p><ul><li v-for="(entry, index) in archiveEntries(resource)" :key="index"><span>{{ entry }}</span></li></ul><small v-if="resource.metadata.archiveListTruncated">仅显示部分目录，完整列表请查看原站。</small></details>
            </div>
            <button v-if="mediaType === 'manga' && resource.metadata.downloadMode === 'manga_cbz'" type="button" class="resource-play-button" @click="$emit('read', resource)">在线阅读</button>
            <button v-if="playableResourceIds?.has(resource.id)" class="resource-play-button" type="button" :disabled="!!openingOnline" @click="$emit('play', resource)">{{ openingOnline === resource.id ? '正在打开…' : '在线播放' }}</button>
            <button class="download-unit" :disabled="!!adding || batchAdding || androidUnsupported(resource)"
              :aria-label="bookLabels.has(resource.id) ? (adding === resource.id ? '处理中…' : actionLabel(resource)) + ' ' + bookLabels.get(resource.id) : undefined"
              :title="actionLabel(resource) + ' · ' + resource.title" type="button" @click="$emit('add', resource)">
              <span class="download-label">{{ adding === resource.id ? '处理中…' : actionLabel(resource) }}</span>
              <span v-if="resource.metadata.downloadMode === 'external_link'" aria-hidden="true"> ↗</span>
              <AppIcon v-else-if="!androidUnsupported(resource)" :name="adding === resource.id ? 'clock' : 'download'" :size="16" />
            </button>
          </article>
        </div>
      </section>
      <div v-if="pageCount > 1 && bookKind" class="directory-next">
        <button type="button" @click="showSection(directoryTop)">回到目录</button>
        <button type="button" :disabled="resultPage <= 1" @click="setPage(resultPage - 1)">上一页目录</button>
        <span>{{ resultPage }} / {{ pageCount }}</span>
        <button type="button" :disabled="resultPage >= pageCount" @click="setPage(resultPage + 1)">下一页目录</button>
      </div>
      <div v-if="(queried || totalCount) && !loading && !selectedResources.length && !error" class="resource-no-match"><strong>{{ hasEntries || filter || protocol !== 'all' || hasGalgameFilters ? '没有符合这些条件的资源' : '这次没有找到匹配资源' }}</strong><p v-if="bookKind && hasEntries">调整目录筛选，或选择其他版本。</p><p v-else-if="!updateScope">{{ filter || protocol !== 'all' || hasGalgameFilters ? '试试减少条件；未标明语言或平台的条目不会被认定为中文 Windows 版本。' : '可以缩短检索词或换个来源。先从来源里选择准确作品，再查看对应章节、文件或发行入口。' }}</p><RouterLink v-if="!updateScope && !hasEntries" :to="{ path: '/resources', query: { type: mediaType, q: keyword } }">去来源中选择作品 →</RouterLink></div>
    </div>
    <details v-if="!updateScope" class="resource-manual-entry"><summary>我有资源链接，手动添加</summary><p>{{ android ? '安卓端支持 HTTP/HTTPS 文件直链，应用会关联当前作品；磁力和种子请使用电脑版。' : '支持 HTTP 文件、Magnet 和 .torrent 链接，应用会关联当前作品。' }}</p><form @submit.prevent="$emit('manual')"><input :value="manualUrl" aria-label="手动资源链接" placeholder="粘贴资源链接" required @input="$emit('update:manualUrl', ($event.target as HTMLInputElement).value)" /><input :value="manualTitle" aria-label="手动资源名称" placeholder="资源名称（可选）" @input="$emit('update:manualTitle', ($event.target as HTMLInputElement).value)" /><button :disabled="manualAdding || !manualUrl.trim()" type="submit">{{ manualAdding ? '添加中…' : '加入下载' }}</button></form></details>
  </section>
</template>

<style scoped>
.subject-resources-panel {
  scroll-margin-top: 84px;
  min-width: 0;
  padding: clamp(13px, 2.3vw, 24px);
  border: 1px solid var(--border);
  border-radius: 15px;
  background: var(--surface);
  color: var(--text);
}
.subject-resources-panel > header {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  flex-wrap: wrap;
  gap: 10px;
  margin-bottom: 13px;
}
#subject-resources-title { scroll-margin-top: 84px; }
.subject-resources-panel h2 { margin: 0 0 4px; color: var(--text-strong); font-size: 20px; font-weight: 650; }
.subject-resources-panel > header p { margin: 0; color: var(--text-muted); font-size: 13px; line-height: 1.6; }
.resource-header-actions { display: flex; align-items: center; flex-wrap: wrap; gap: 6px; }
.resource-header-actions > a {
  display: inline-flex; align-items: center; min-height: 38px; padding: 5px 8px;
  color: var(--accent-deep); text-decoration: underline; text-underline-offset: 3px; font-size: 13px;
}
.resource-exact-note { display: flex; flex-wrap: wrap; gap: 10px; margin: 0 0 16px; color: var(--accent-deep); font-size: 11px; }
.resource-exact-note span { color: var(--text-muted); }
.resource-update-retry {
  border: 1px solid var(--border-strong);
  border-radius: 7px;
  padding: 8px 12px;
  background: var(--surface-2);
  color: var(--accent-deep);
  font-size: 11px;
}
.resource-search-bar { display: grid; grid-template-columns: minmax(0, 1.4fr) minmax(0, 1fr) auto; gap: 9px; }
.resource-search-bar :is(input, select), .resource-result-tools :is(input, select), .resource-manual-entry input {
  min-width: 0;
  padding: 11px 12px;
  border: 1px solid var(--border-strong);
  border-radius: 8px;
  background: var(--surface-2);
  color: var(--text);
  font-size: 13px;
}
.resource-search-bar button {
  padding: 10px 21px;
  border: 0;
  border-radius: 8px;
  background: var(--accent-strong);
  color: var(--accent-contrast);
  font-size: 13px;
  white-space: nowrap;
}
.resource-search-bar button:hover:not(:disabled) { background: var(--accent-hover); }
.source-suggestions { margin-top: 21px; }
.source-suggestions > h3 { margin-bottom: 6px; color: var(--text-strong); font-size: 13px; }
.source-suggestion-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(240px, 1fr));
  gap: 9px;
  margin-top: 12px;
}
.source-suggestion-grid article {
  display: flex;
  align-items: center;
  gap: 15px;
  min-width: 0;
  padding: 10px;
  border: 1px solid var(--border);
  border-radius: 10px;
  background: var(--surface-2);
  overflow-wrap: anywhere;
}
.source-suggestion-grid article > div { flex: 1; min-width: 0; }
.source-suggestion-grid strong { display: block; color: var(--text-strong); font-size: 14px; font-weight: 600; }
.source-suggestion-grid small { display: block; margin-top: 5px; line-height: 1.7; }
.source-suggestion-grid button, .resource-result-tools > button, .resource-manual-entry button {
  border: 0;
  border-radius: 7px;
  background: var(--accent-soft);
  color: var(--accent-deep);
  font-size: 13px;
  font-weight: 650;
}
.source-suggestion-grid button { padding: 8px; border-radius: 6px; white-space: nowrap; }
.resource-panel-note, .resource-panel-error { margin-top: 16px; font-size: 13px; line-height: 1.9; white-space: pre-wrap; }
.resource-panel-error { color: var(--red); }
.resource-panel-note a, .resource-no-match > a, .resource-source-files summary { color: var(--accent-deep); }
.resource-search-progress { display: flex; align-items: center; gap: 12px; padding: 24px 0; }
.resource-search-progress > span {
  width: 22px;
  height: 22px;
  border: 2px solid var(--border);
  border-top-color: var(--accent-strong);
  border-radius: 50%;
  animation: resource-spin .8s linear infinite;
}
.resource-search-progress strong { display: block; color: var(--text); font-size: 11px; font-weight: 550; }
.resource-search-progress small { display: block; margin-top: 5px; }
.galgame-resource-filters { display: flex; align-items: center; flex-wrap: wrap; gap: 12px; padding: 16px 0 0; }
.galgame-filter-switches { display: flex; flex-wrap: wrap; gap: 7px; }
.galgame-filter-switches button, .resource-pagination button {
  border: 1px solid var(--border-strong);
  background: var(--surface);
  color: var(--accent-deep);
}
.galgame-filter-switches button { border-radius: 7px; padding: 8px 13px; font-size: 11px; }
.galgame-filter-switches button[aria-pressed="true"] { border-color: var(--accent-deep); background: var(--accent-soft); }
.galgame-resource-filters > label { display: flex; align-items: center; gap: 8px; }
.galgame-resource-filters > label, .galgame-resource-filters > small { color: var(--text-muted); font-size: 10px; }
.galgame-resource-filters select, .resource-edition-choice select {
  border: 1px solid var(--border-strong);
  background: var(--surface-2);
  color: var(--text);
}
.galgame-resource-filters select { border-radius: 7px; padding: 8px; font-size: 11px; }
.resource-result-tools {
  display: flex;
  align-items: center;
  gap: 9px;
  flex-wrap: wrap;
  margin-top: 22px;
  padding-bottom: 13px;
  border-bottom: 1px solid var(--border);
}
.resource-result-tools > input { flex: 1; }
.resource-result-tools > select { width: auto; }
.resource-result-tools > label { display: flex; align-items: center; gap: 5px; margin: 0 3px; white-space: nowrap; }
.resource-result-tools > label input, .subject-resource-item > label input { width: auto; accent-color: var(--accent-strong); }
.resource-result-tools > button { padding: 10px 12px; }
.resource-result-tools > .resource-clear-filters { padding-inline: 5px; background: transparent; }
.resource-edition-choice { display: grid; gap: 7px; margin-top: 18px; color: var(--text-muted); font-size: 11px; }
.resource-edition-choice select { width: 100%; border-radius: 8px; padding: 11px; font-size: 12px; }
.resource-pagination { display: flex; align-items: center; justify-content: space-between; gap: 12px; margin-top: 17px; color: var(--text-muted); font-size: 11px; }
.resource-pagination > div { display: flex; gap: 7px; }
.resource-pagination button { border-radius: 6px; padding: 6px 10px; font-size: 10px; }
.resource-title-group { margin-top: 20px; }
.resource-group-heading { display: flex; align-items: center; justify-content: space-between; gap: 15px; margin-bottom: 7px; }
.resource-group-heading h3 { color: var(--text-strong); font-size: 14px; line-height: 1.6; }
.resource-group-heading > span { white-space: nowrap; }
.resource-match-warning {
  margin: 7px 0;
  padding: 7px 10px;
  border: 1px solid var(--warning-border);
  border-radius: 6px;
  background: var(--warning-bg);
  color: var(--warning-text);
  font-size: 10px;
  line-height: 1.8;
}
.subject-resource-item { display: flex; align-items: center; gap: 12px; padding: 14px 0; border-bottom: 1px solid var(--border); overflow-wrap: anywhere; }
.subject-resource-item > div { flex: 1; min-width: 0; }
.subject-resource-item strong { display: block; color: var(--text-strong); font-size: 12px; font-weight: 500; line-height: 1.75; }
.subject-resource-item > button {
  min-height: 38px;
  padding: 8px 7px;
  border: 1px solid var(--border-strong);
  border-radius: 7px;
  background: var(--surface-2);
  color: var(--accent-deep);
  font-size: 11px;
  font-weight: 650;
  white-space: nowrap;
}
.subject-resource-item .download-unit { display: inline-flex; align-items: center; justify-content: center; gap: 6px; }
.subject-resource-item > .resource-play-button { background: var(--accent-soft); }
.subject-resource-item--update-target { border-radius: 8px; background: var(--surface-raised); box-shadow: inset 3px 0 var(--accent); }
.resource-update-label { display: inline-block; margin-top: 4px; padding: 2px 6px; border-radius: 4px; background: var(--accent-soft); color: var(--accent-deep); font-size: 10px; }
.resource-meta-chips { display: flex; gap: 6px; flex-wrap: wrap; margin-top: 7px; }
.resource-meta-chips span { padding: 3px 6px; border-radius: 4px; background: var(--surface-raised); color: var(--text-muted); font-size: 11px; }
.resource-source-files { margin-top: 10px; color: var(--text-muted); font-size: 10px; }
.resource-source-files summary { cursor: pointer; }
.resource-source-files p { line-height: 1.8; }
.resource-source-files ul { padding-left: 16px; margin-bottom: 4px; }
.resource-source-files li { padding: 5px 0; overflow-wrap: anywhere; }
.resource-source-files code { display: block; margin-top: 5px; font-size: 9px; line-height: 1.7; user-select: text; }
.resource-source-files small { font-size: 9px; }
.resource-no-match { padding: 34px 15px; text-align: center; }
.resource-no-match strong { color: var(--text-strong); font-size: 13px; font-weight: 550; }
.resource-no-match p { max-width: 450px; margin: 10px auto; line-height: 1.9; }
.resource-no-match > a { display: inline-block; margin-top: 7px; font-size: 13px; text-decoration: none; }
.resource-manual-entry { margin-top: 25px; padding-top: 18px; border-top: 1px solid var(--border); }
.resource-manual-entry summary { color: var(--text); font-size: 13px; cursor: pointer; }
.resource-manual-entry p { margin: 13px 0 10px; line-height: 1.8; }
.resource-manual-entry form { display: grid; grid-template-columns: 1.7fr 1fr auto; gap: 8px; }
.resource-manual-entry button { padding: 10px 15px; }
.source-suggestions > p, .source-suggestion-grid small, .resource-group-heading > span,
.resource-result-tools > label, .resource-search-progress, .resource-search-progress small,
.resource-no-match p, .resource-manual-entry p { color: var(--text-muted); font-size: 12px; }
.resource-update-retry:hover:not(:disabled), .subject-resource-item > button:hover:not(:disabled),
.resource-pagination button:hover:not(:disabled), .galgame-filter-switches button:hover { border-color: var(--accent-deep); background: var(--surface-hover); }
.source-suggestion-grid button:hover:not(:disabled), .resource-result-tools > button:hover:not(:disabled),
.resource-manual-entry button:hover:not(:disabled) { background: var(--surface-hover); }
button:disabled { opacity: .45; cursor: not-allowed; }
@keyframes resource-spin { to { transform: rotate(360deg); } }
@media (max-width: 700px), (max-width: 1000px) and (max-height: 500px) {
  .resource-header-actions > a, .resource-search-bar button, .source-suggestion-grid button, .subject-resource-item > button { min-height: 44px; }
}
@media (max-width: 700px) {
  .subject-resources-panel > header { flex-direction: column; }
  .resource-search-bar { grid-template-columns: minmax(0, 1fr) auto; }
  .resource-search-bar > input { grid-column: 1 / -1; }
  .resource-manual-entry form, .source-suggestion-grid { grid-template-columns: 1fr; }
  .resource-group-heading { flex-wrap: wrap; gap: 4px; }
  .subject-resource-item { gap: 9px; }
  .subject-resource-item > button { padding: 8px; }

}
@media (max-width: 380px) {
  .source-suggestion-grid article { display: grid; gap: 7px; }
  .source-suggestion-grid article > button { justify-self: start; padding-inline: 10px; }
  .subject-resource-item { display: grid; grid-template-columns: minmax(0, 1fr) auto; column-gap: 6px; }
  .subject-resource-item > label { grid-column: 1 / -1; grid-row: 2; }
  .subject-resource-item > button { max-width: 8.5em; white-space: normal; }

  .subject-resource-item:has(.resource-play-button) > div { grid-column: 1 / -1; }
  .subject-resource-item:has(.resource-play-button) > label { grid-row: auto; }
  .subject-resource-item:has(.resource-play-button) > button { justify-self: start; }
}
@media (prefers-reduced-motion: reduce) {
  .resource-search-progress > span { animation: none; }
}
/* Reading and download actions live in the same directory and use one filtered selection. */
.book-directory { padding: 0; background: transparent; border: 0; border-radius: 0; margin: 18px 0 24px; }
.book-directory > header { align-items: center; }
.book-directory .resource-header-actions a { text-decoration: none; }
.book-directory.populated {
  display: grid; grid-template-columns: minmax(0, 1fr) clamp(255px, 22vw, 345px);
  grid-template-rows: auto auto 1fr;
  gap: 0 clamp(15px, 2vw, 32px); align-items: start;
}
.book-directory.populated > header { grid-column: 1; grid-row: 1; flex-direction: row; gap: 8px; margin: 0; }
.populated .source-setup {
  grid-column: 2; grid-row: 1 / span 3; padding: 17px;
  border: 1px solid var(--border); background: var(--surface); border-radius: 12px;
}
.source-setup, .directory-list, .resource-entries { min-width: 0; }
.source-setup-heading { display: flex; align-items: center; justify-content: space-between; margin-bottom: 14px; }
.source-setup-heading h3 { font-size: 16px; color: var(--text-strong); scroll-margin-top: 82px; }
.directory-jump, .other-sources {
  display: inline-flex; align-items: center; gap: 7px; border: none; padding: 5px 0; background: none;
  text-decoration: none; color: var(--accent-deep); font-size: 13px; min-height: 40px;
}
.directory-jump { display: none; }
.other-sources { margin-top: 7px; }
.populated .resource-search-bar { grid-template-columns: 1fr; gap: 9px; }
.populated .resource-search-bar > * { min-width: 0; width: 100%; }
.populated .source-suggestion-grid { grid-template-columns: 1fr; }
.populated .source-suggestion-grid article { display: grid; }
.populated .resource-manual-entry { grid-column: 1 / -1; grid-row: 4; margin-top: 12px; }
.populated .directory-list { grid-column: 1; grid-row: 3; }
.populated .directory-status { grid-column: 1; grid-row: 2; }
.directory-status { min-width: 0; margin-block: 0 12px; }
.directory-status > p { margin: 5px 0 0; }
.directory-status .resource-search-progress { padding: 10px 0; }
.directory-status .resource-search-progress small { display: block; margin-top: 3px; }
.populated .directory-toolbar { display: flex; align-items: center; flex-wrap: wrap; gap: 8px 10px; margin-top: 9px; }
.populated .directory-toolbar :slotted(.directory-options) { margin: 0; }
.populated .directory-toolbar .resource-result-tools { flex: 1 1 370px; margin: 0; }
.populated .resource-result-tools > input { min-width: 120px; }
@media (max-width: 1070px) {
  .book-directory.populated { grid-template-columns: minmax(0, 1fr); grid-template-rows: none; }
  .book-directory.populated .source-setup { grid-column: 1; grid-row: 4; }
  .populated .resource-manual-entry { grid-row: 5; }
  .book-directory.populated .resource-header-actions { width: auto; gap: 12px; }
  .directory-jump { display: inline-flex; }
  .populated .resource-search-bar { grid-template-columns: minmax(0, 1fr) minmax(0, 1fr) auto; }
  .populated .resource-search-bar input { grid-column: auto; }
}
@media (max-width: 700px) {
  .populated .resource-search-bar { grid-template-columns: minmax(0, 1fr) auto; }
  .populated .resource-search-bar input { grid-column: 1 / -1; }
  .populated .directory-toolbar { gap: 8px; }
  .populated .resource-header-actions :slotted(.subject-return-top) { display: none; }
  .populated .directory-toolbar :slotted(.directory-options) { width: 100%; }
}
.book-directory .resource-result-tools { margin-top: 10px; border: 0; padding-bottom: 0; }
.book-directory .resource-edition-choice { display: flex; align-items: center; gap: 14px; font-size: 13px; margin-top: 12px; }
.book-directory .resource-edition-choice > span { flex: none; }
.book-directory .resource-edition-choice select { min-width: 0; font-size: 13px; }
.book-directory .resource-pagination { font-size: 13px; margin-top: 12px; flex-wrap: wrap; }
.directory-next { display: flex; align-items: center; justify-content: center; flex-wrap: wrap; gap: 8px; font-size: 13px; color: var(--text-muted); margin: 12px 0; }
.directory-next button { background: var(--surface-raised); color: var(--text); border: 0; border-radius: 8px; padding: 8px; min-height: 44px; font-size: 13px; }
.directory-next button:hover:not(:disabled) { background: var(--accent-soft); color: var(--accent-deep); }
.book-directory .resource-pagination button { font-size: 13px; min-height: 36px; }
.book-directory .resource-title-group { margin: 10px 0 22px; }
.book-directory .resource-group-heading { margin-bottom: 12px; gap: 8px; flex-wrap: wrap; overflow-wrap: anywhere; }
.book-directory .resource-group-heading h3 { font-size: 16px; }
.book-directory .resource-group-heading > span { white-space: normal; }
.book-directory .resource-entries { display: grid; gap: 10px; }
.book-directory .subject-resource-item {
  padding: 13px; background: var(--surface); border: 1px solid var(--border); border-radius: 11px;
  gap: 10px; align-items: center; min-width: 0;
}
.book-directory .subject-resource-item:has(> label input:checked) { background: var(--accent-soft); border-color: var(--accent); }
.book-directory .subject-resource-item.reading-here { border-color: var(--work-accent); }
.book-directory .subject-resource-item > label { min-height: 38px; min-width: 26px; display: grid; place-items: center; cursor: pointer; }
.book-directory .subject-resource-item input { width: 16px; height: 16px; margin: 0; }
.book-directory .subject-resource-item > button { min-height: 38px; font-size: 13px; font-weight: 600; padding: 6px 10px; border: none; }

.book-directory .subject-resource-item > button:enabled:hover { background: var(--accent-strong); color: var(--accent-contrast); }
.unit-title { display: flex; align-items: center; gap: 7px; font-weight: 650; font-size: 15px; color: var(--text-strong); }
.unit-title svg { flex: none; color: var(--accent-deep); }
.unit-title small { flex: none; font-size: 11px; font-weight: 500; color: var(--accent-deep); }
.book-directory .unit-title strong { font: inherit; color: inherit; }
.book-directory .resource-meta-chips { margin-top: 6px; gap: 4px; }
.book-directory .resource-meta-chips span { font-size: 12px; border-radius: 5px; }
[data-book="manga"] .resource-entries { grid-template-columns: repeat(auto-fill, minmax(min(202px, 100%), 1fr)); }
[data-book="manga"] .subject-resource-item {
  display: grid; grid-template-columns: minmax(0, 1fr) 44px; align-content: space-between; gap: 10px 6px; position: relative;
}
[data-book="manga"] .subject-resource-item > label { position: absolute; top: 3px; right: 4px; min-width: 38px; }
[data-book="manga"] .entry-main { grid-column: 1 / -1; }
[data-book="manga"] .unit-title { padding-right: 25px; flex-wrap: wrap; }
[data-book="manga"] .subject-resource-item button { justify-self: stretch; max-width: none; }
[data-book="manga"] .entry-main + .download-unit { grid-column: 1 / -1; }
[data-book="manga"] .resource-play-button + .download-unit { border: 1px solid var(--border-strong); }
[data-book="manga"] .resource-play-button + .download-unit .download-label { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); }
[data-book="novel"] .resource-entries { grid-template-columns: repeat(auto-fit, minmax(min(410px, 100%), 1fr)); }
[data-book="novel"] .subject-resource-item { border-left: 3px solid var(--work-accent); }
[data-book="novel"] .download-unit { background: var(--accent-soft); }
@media (max-width: 700px) {
  .book-directory .resource-search-bar { gap: 7px; }
  .book-directory .resource-header-actions { width: 100%; justify-content: space-between; }
  .book-directory:not(.populated) > header { align-items: stretch; }
  .book-directory .resource-result-tools { display: grid; grid-template-columns: minmax(0, 1fr) auto auto; gap: 7px; }
  .book-directory .resource-result-tools > input { min-width: 0; }
  .book-directory .resource-result-tools > .resource-clear-filters { grid-row: 2; }
  .book-directory .resource-result-tools input[type="search"] { padding-inline: 9px; }
  .book-directory .resource-pagination { gap: 4px 9px; }
  .book-directory .resource-pagination > div { margin-left: auto; }
  .book-directory .resource-result-tools > select { width: 100%; grid-column: 1 / -1; }
  .book-directory .resource-result-tools > label { margin: 0; min-height: 40px; font-size: 12px; }
  .book-directory .subject-resource-item > button, .book-directory .resource-pagination button { min-height: 44px; }
  .book-directory .subject-resource-item { padding: 11px; }
  .book-directory .resource-pagination > span { font-size: 12px; }
  .book-directory .resource-edition-choice { display: grid; gap: 6px; }
  .book-directory .resource-edition-choice select { max-width: 100%; text-overflow: ellipsis; }
  .book-directory .resource-group-heading h3 { font-size: 15px; }
  [data-book="manga"] .resource-entries { grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; }
  [data-book="manga"] .subject-resource-item { padding: 10px; grid-template-columns: minmax(0, 1fr) 44px; align-items: stretch; gap: 8px 5px; }
  [data-book="manga"] .subject-resource-item button { width: 100%; padding-inline: 2px; }
  [data-book="manga"] .subject-resource-item:has(.resource-play-button) > button { justify-self: stretch; }
  [data-book="manga"] .subject-resource-item > label { grid-area: auto; }
  [data-book="manga"] .subject-resource-item > label { top: 0; right: 0; min-height: 42px; }
  [data-book="manga"] .unit-title { font-size: 14px; padding-right: 23px; }
  [data-book="manga"] .resource-meta-chips span { font-size: 11px; padding: 3px 5px; }
  [data-book="novel"] .subject-resource-item { display: grid; grid-template-columns: auto minmax(0, 1fr); align-items: start; gap: 6px; }
  [data-book="novel"] .subject-resource-item > label { grid-area: auto; }
  [data-book="novel"] .entry-main:only-child, [data-book="novel"] .entry-main:first-child { grid-column: 1 / -1; }
  [data-book="novel"] .subject-resource-item > button { grid-column: 1 / -1; max-width: none; }
}
</style>
