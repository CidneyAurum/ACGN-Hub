<script setup lang="ts">
import { computed, onUnmounted, ref, shallowRef, watch } from "vue";
import { RouterLink, useRouter } from "vue-router";
import {
  confirmedSourceMediaType, confirmedSourceWorkKey, matchesConfirmedSourceWork,
  supportsConfirmedSourceWork, type ConfirmedSourceWork,
} from "@/domain/confirmed-source-work";
import { exactTitleKey } from "@/domain/media-titles";
import { getSourceCapability, sourcePlatformUnavailableReason } from "@/infrastructure/sources/source-catalog";
import { useConfirmedSourceWorksStore } from "@/stores/confirmed-source-works";
import { useMediaLibraryStore } from "@/stores/media-library";
import { useMediaTitlesStore } from "@/stores/media-titles";
import { useSearchSessionStore } from "@/stores/search-session";
import { useSourceConfigStore } from "@/stores/source-config";

const bindings = useConfirmedSourceWorksStore();
const sources = useSourceConfigStore();
const library = useMediaLibraryStore();
const titles = useMediaTitlesStore();
const session = useSearchSessionStore();
const router = useRouter();
const loaded = ref(false);
const opened = ref(false);
const pendingRemoval = shallowRef<{ binding: ConfirmedSourceWork; revision: string }>();
const removing = ref(false);
const loadingWork = ref("");
const message = ref("");
const error = ref("");
const query = ref("");
let navigation = 0;
onUnmounted(() => { navigation++; });

const labels = {
  current: "有效",
  disabled: "来源已停用",
  changed: "来源地址或类型已更改",
  missing: "缺少来源配置",
} as const;
type BindingStatus = keyof typeof labels;
const filter = ref<BindingStatus | "all">("all");
const page = ref(1);
const pageSize = 24;

const rows = computed(() => {
  const sourceById = new Map(sources.configs.map((config) => [config.id, config]));
  const workById = new Map(library.items.map((work) => [work.id, work]));
  return bindings.listAll().map((binding) => {
    const config = sourceById.get(binding.configId);
    const media = workById.get(binding.mediaId) ?? session.find(binding.mediaId)?.media;
    const status: BindingStatus = !config ? "missing" : !matchesConfirmedSourceWork(binding, config) ? "changed"
      : !config.enabled ? "disabled" : "current";
    return {
      key: confirmedSourceWorkKey(binding), binding, revision: bindings.revisionFor(binding), status,
      title: media ? titles.displayTitle(media) : binding.title,
      sourceName: config?.name ?? getSourceCapability(binding.configType).label,
    };
  }).sort((left, right) => left.title.localeCompare(right.title, "zh-CN") || left.sourceName.localeCompare(right.sourceName, "zh-CN"));
});
const filtered = computed(() => {
  const key = exactTitleKey(query.value);
  return rows.value.filter(({ binding, sourceName, status, title }) => {
    if (filter.value !== "all" && filter.value !== status) return false;
    return !key || [title, sourceName, binding.title, binding.mediaId, binding.sourceItemId, binding.endpoint]
      .some((value) => exactTitleKey(value).includes(key));
  });
});
const pageCount = computed(() => Math.max(1, Math.ceil(filtered.value.length / pageSize)));
const shown = computed(() => filtered.value.slice((page.value - 1) * pageSize, page.value * pageSize));
watch([query, filter], () => { page.value = 1; pendingRemoval.value = undefined; });
watch(pageCount, (count) => { page.value = Math.min(page.value, count); });

async function load(): Promise<void> {
  await Promise.all([sources.initialize(), library.initialize()]);
  loaded.value = true;
}

function toggle(event: Event): void {
  const details = event.currentTarget as HTMLDetailsElement;
  opened.value = details.open;
  if (details.open) void load();
  else {
    pendingRemoval.value = undefined;
    loadingWork.value = "";
    navigation++;
  }
}

function detailPath(id: string): string {
  return "/media/" + encodeURIComponent(id);
}

async function rebind(binding: ConfirmedSourceWork, revision: string): Promise<void> {
  if (loadingWork.value || removing.value) return;
  const key = confirmedSourceWorkKey(binding);
  const type = confirmedSourceMediaType(binding);
  const request = ++navigation;
  loadingWork.value = key;
  pendingRemoval.value = undefined;
  error.value = "";
  message.value = "";
  try {
    const existing = session.find(binding.mediaId)?.media ?? library.items.find((item) => item.id === binding.mediaId);
    const media = existing?.type === type ? existing
      : await new (await import("@/infrastructure/metadata/bangumi-provider")).BangumiProvider().getById(binding.mediaId);
    if (request !== navigation) return;
    if (media.id !== binding.mediaId || media.type !== type) throw new Error("当前作品资料与绑定类型不一致。");
    await bindings.verifySelection(binding, revision);
    if (request !== navigation) return;

    session.remember([{ media, score: 100, reason: "exact" }]);
    const config = sources.configs.find((item) => item.id === binding.configId);
    const preferred = config && supportsConfirmedSourceWork(media, config) && !sourcePlatformUnavailableReason(config) ? config : undefined;
    await router.push({
      path: "/resources",
      query: { type, forWork: media.id, q: titles.displayTitle(media), sourceId: preferred?.id, provider: preferred?.type ?? binding.configType },
    });
  } catch (cause) {
    if (request === navigation) error.value = cause instanceof Error ? cause.message : "无法打开重新绑定页面。";
  } finally {
    if (request === navigation) loadingWork.value = "";
  }
}

function askToRemove(binding: ConfirmedSourceWork, revision: string): void {
  if (loadingWork.value || removing.value) return;
  pendingRemoval.value = { binding, revision };
  error.value = "";
  message.value = "";
}

async function removeBinding(): Promise<void> {
  const target = pendingRemoval.value;
  if (!target || removing.value) return;
  const request = navigation;
  const current = () => request === navigation && pendingRemoval.value === target;
  removing.value = true;
  try {
    await bindings.remove(target.binding, target.revision);
    if (current()) message.value = `已解除「${target.binding.title}」的来源绑定。`;
  } catch (cause) {
    if (current()) error.value = cause instanceof Error ? cause.message : "无法解除来源绑定。";
  } finally {
    if (current()) pendingRemoval.value = undefined;
    removing.value = false;
  }
}
</script>

<template>
  <details id="source-binding-management" class="card binding-manager" @toggle="toggle">
    <summary>来源绑定管理</summary>
    <div v-if="opened" class="binding-manager-content">
      <p v-if="bindings.error" class="error-message" role="alert">{{ bindings.error }}</p>
      <p v-else-if="!loaded || sources.loading" role="status">正在读取本机来源绑定…</p>
      <div v-else-if="sources.error" class="binding-actions">
        <p class="error-message" role="alert">{{ sources.error }}</p>
        <button type="button" class="ghost-button" @click="load">重试读取来源</button>
      </div>
      <p v-else-if="!rows.length" class="muted">还没有来源绑定。可以从漫画或小说的作品详情页添加。</p>
      <template v-else>
        <div class="binding-toolbar">
          <label>搜索绑定<input v-model="query" type="search" placeholder="作品名、来源或 ID" /></label>
          <label>绑定状态
            <select v-model="filter" aria-label="绑定状态">
              <option value="all">全部状态</option>
              <option v-for="(label, status) in labels" :key="status" :value="status">{{ label }}</option>
            </select>
          </label>
          <RouterLink to="/sources">管理来源配置</RouterLink>
        </div>
        <p v-if="!shown.length" class="muted">没有符合条件的绑定。</p>
        <ul v-else class="binding-list" aria-label="已确认来源绑定">
          <li v-for="row in shown" :key="row.key" class="binding-row">
            <div class="binding-description">
              <h3>{{ row.title }}</h3>
              <p class="muted">{{ row.sourceName }} · {{ row.binding.title }}</p>
              <p class="binding-identities"><span>{{ row.binding.mediaId }}</span><span>来源作品 ID {{ row.binding.sourceItemId }}</span></p>
              <p class="muted binding-address">{{ row.binding.endpoint }}</p>
            </div>
            <span class="binding-status" :class="{ 'binding-status-muted': row.status !== 'current' }">{{ labels[row.status] }}</span>
            <div class="binding-actions">
              <RouterLink :to="detailPath(row.binding.mediaId)">查看作品</RouterLink>
              <button type="button" class="ghost-button" :disabled="!!loadingWork || removing" @click="rebind(row.binding, row.revision)">
                {{ loadingWork === row.key ? "正在读取…" : "重新绑定" }}
              </button>
              <button type="button" class="ghost-button" :disabled="!!loadingWork || removing" @click="askToRemove(row.binding, row.revision)">解除绑定</button>
            </div>
            <div v-if="pendingRemoval && confirmedSourceWorkKey(pendingRemoval.binding) === row.key" class="binding-confirm">
              <p>解除此来源绑定后，该来源将恢复按作品名检索。</p>
              <button type="button" class="primary-button" :disabled="removing" @click="removeBinding">{{ removing ? '正在解除…' : '确认解除' }}</button>
              <button type="button" class="ghost-button" :disabled="removing" @click="pendingRemoval = undefined">取消</button>
            </div>
          </li>
        </ul>
        <div v-if="pageCount > 1" class="binding-actions" aria-label="绑定分页">
          <button type="button" class="ghost-button" :disabled="page <= 1" @click="page--; pendingRemoval = undefined">上一页</button>
          <span>{{ page }} / {{ pageCount }}</span>
          <button type="button" class="ghost-button" :disabled="page >= pageCount" @click="page++; pendingRemoval = undefined">下一页</button>
        </div>
      </template>
      <p v-if="message" class="success-message" role="status">{{ message }}</p>
      <p v-if="error" class="error-message" role="alert">{{ error }}</p>
    </div>
  </details>
</template>

<style scoped>
summary { cursor: pointer; color: var(--ink-soft, var(--accent-deep)); }
.binding-manager-content, .binding-list { display: grid; gap: .75rem; margin-top: .75rem; }
.binding-list { margin-bottom: 0; padding: 0; list-style: none; }
.binding-toolbar, .binding-actions { display: flex; flex-wrap: wrap; gap: .5rem .75rem; align-items: center; }
.binding-toolbar { align-items: end; }
.binding-toolbar label { display: grid; gap: .3rem; min-width: 0; }
.binding-row { display: grid; grid-template-columns: 1fr auto; align-items: start; gap: .5rem .75rem; border-top: 1px solid var(--line-soft, var(--border)); padding: .75rem 0 0; }
.binding-description { min-width: 0; display: grid; gap: .2rem; }
.binding-description h3, .binding-description p, .binding-confirm p { margin: 0; }
.binding-description h3 { font-size: 1rem; }
.binding-identities { display: flex; flex-wrap: wrap; gap: .25rem .75rem; font-size: .83rem; overflow-wrap: anywhere; }
.binding-address { font-size: .83rem; overflow-wrap: anywhere; }
.binding-status { color: var(--green); font-size: .85rem; }
.binding-status-muted { color: var(--warning-text); }
.binding-row .binding-actions, .binding-confirm { grid-column: 1 / -1; }
.binding-confirm { display: flex; flex-wrap: wrap; gap: .5rem; align-items: center; }
.binding-actions a, .binding-toolbar a { color: var(--ink-soft, var(--accent-deep)); }
</style>
