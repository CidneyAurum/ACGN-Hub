<script setup lang="ts">
import WorkUpdateDigest from "@/components/WorkUpdateDigest.vue";
import { computed, onMounted, reactive, ref, watch } from "vue";
import { useRoute } from "vue-router";
import { foldUnambiguousHanTitle, isHanTitleVariant } from "@/domain/han-title-variants";
import { exactTitleKey, mediaTitleVariants } from "@/domain/media-titles";
import { useMediaTitlesStore } from "@/stores/media-titles";
import { useWorkUpdateCheckStore } from "@/stores/work-update-check";
import { useWorkUpdatesStore } from "@/stores/work-updates";

const filtersKey = "acgn-hub.work-update-filters.v1";
const route = useRoute();
const titles = useMediaTitlesStore();
const updates = useWorkUpdatesStore();
const scan = useWorkUpdateCheckStore();
const checking = computed(() => scan.status === "checking");
const workScoped = computed(() => route.query.work !== undefined);
const initialFilters = readFilters();
const onlyUnread = ref(initialFilters.onlyUnread === true);
const query = ref(typeof initialFilters.query === "string" ? initialFilters.query : "");
const queryKey = computed(() => exactTitleKey(query.value));
const checkDisabled = computed(() => checking.value || scan.initializing || !scan.canCheck);
const changingPause = reactive(new Set<string>());

const listings = computed(() => {
  const byId = new Map(scan.followed.map((entry) => [entry.media.id, entry]));
  for (const media of scan.pausedWorks) {
    if (!byId.has(media.id)) byId.set(media.id, { media, sources: [] });
  }
  return [...byId.values()].map(({ media, sources }, order) => {
    const display = titles.apply(media);
    const sourceListings = sources.map(({ key, config }) => ({ key, config, snapshot: updates.find(key) }));
    const unreadCount = sourceListings.reduce((count, { snapshot }) => count + (snapshot?.unread.length ?? 0), 0);
    const latestCheck = sourceListings.reduce((time, { snapshot }) => snapshot ? Math.max(time, Date.parse(snapshot.checkedAt)) : time, -Infinity);
    const searchable = [...mediaTitleVariants(display), ...sources.map(({ binding }) => binding.title)].map(exactTitleKey);
    return { media, title: display.title, searchable, sources: sourceListings, unreadCount, latestCheck, order, paused: scan.isPaused(media.id) };
  }).sort((left, right) => Number(right.unreadCount > 0) - Number(left.unreadCount > 0)
    || (left.latestCheck === right.latestCheck ? left.order - right.order : right.latestCheck - left.latestCheck));
});

const activeListings = computed(() => listings.value.filter(({ paused }) => !paused));
const pausedListings = computed(() => listings.value.filter(({ paused }) => paused));
const scopedListings = computed(() => workScoped.value ? listings.value.filter(({ media }) => media.id === route.query.work) : activeListings.value);
const checkingWork = computed(() => listings.value.find(({ media }) => media.id === scan.checkingWorkId));
const unreadKeys = computed(() => activeListings.value.flatMap((work) => work.sources
  .filter(({ snapshot }) => snapshot?.unread.length).map(({ key }) => key)));
const unreadCount = computed(() => scopedListings.value.reduce((count, work) => count + work.unreadCount, 0));
const titleMatches = computed(() => {
  const keyword = queryKey.value;
  if (workScoped.value || !keyword) return scopedListings.value;
  const folded = foldUnambiguousHanTitle(keyword);
  return scopedListings.value.filter(({ searchable }) => searchable.some((title) =>
    title.includes(keyword) || foldUnambiguousHanTitle(title).includes(folded) || isHanTitleVariant(keyword, title)));
});
const visibleListings = computed(() => !workScoped.value && onlyUnread.value ? titleMatches.value.filter((work) => work.unreadCount) : titleMatches.value);
const listingGroups = computed(() => [
  { id: "active", collapsed: false, items: visibleListings.value },
  { id: "paused", collapsed: true, items: workScoped.value ? [] : pausedListings.value },
]);
const hiddenUnread = computed(() => unreadCount.value > visibleListings.value.reduce((count, work) => count + work.unreadCount, 0));
const hiddenFailures = computed(() => {
  const visibleIds = new Set(visibleListings.value.map(({ media }) => media.id));
  return scopedListings.value.filter(({ media }) => !visibleIds.has(media.id))
    .flatMap(({ title, sources }) => sources.filter(({ key }) => scan.failures[key])
      .map(({ key, config }) => ({ key, title, config, message: scan.failures[key] })));
});

onMounted(() => { void scan.initialize(); });
watch([query, onlyUnread], ([query, onlyUnread]) => {
  try { window.sessionStorage.setItem(filtersKey, JSON.stringify({ query, onlyUnread })); }
  catch { /* The current page still works without session storage. */ }
});

function readFilters(): { query?: unknown; onlyUnread?: unknown } {
  try { return JSON.parse(window.sessionStorage.getItem(filtersKey) ?? "null") ?? {}; }
  catch { return {}; }
}

async function markRead(keys: string[]): Promise<void> {
  try { await updates.markRead(keys); }
  catch { /* The store reports the persistence error. */ }
}

async function markAllActiveRead(): Promise<void> {
  try { await scan.markActiveRead(unreadKeys.value); }
  catch { /* The store reports the persistence error. */ }
}

async function markItemRead(key: string, id: string): Promise<void> {
  try { await updates.markItemRead(key, id); }
  catch { /* The store reports the persistence error. */ }
}

async function setPaused(id: string, paused: boolean): Promise<void> {
  if (!scan.canCheck || changingPause.has(id)) return;
  changingPause.add(id);
  try { await scan.setWorkPaused(id, paused); }
  catch { /* The store reports the persistence error. */ }
  finally { changingPause.delete(id); }
}

function timeLabel(value: string): string {
  return new Date(value).toLocaleString("zh-CN", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });
}
</script>

<template>
  <section class="updates-page">
    <header class="updates-header">
      <div>
        <h1>追更中心</h1>
        <p>检查已收藏作品的绑定来源。首次检查记下当前目录，之后新增的卷或话会显示为未读。</p>
      </div>
      <div class="updates-actions">
        <RouterLink v-if="workScoped" class="ghost-button" to="/updates">查看全部追更</RouterLink>
        <button v-else class="primary-button" type="button" :disabled="checkDisabled || !scan.activeFollowed.length" @click="scan.check()">检查更新</button>
        <button v-if="checking" class="ghost-button" type="button" @click="scan.stop()">停止检查</button>
        <button v-if="!workScoped && scan.hasFailures" class="ghost-button" type="button" :disabled="checkDisabled" @click="scan.check(true)">只重试失败来源</button>
        <button v-if="!workScoped" class="ghost-button" type="button" :disabled="!scan.canCheck || !unreadKeys.length" @click="markAllActiveRead">全部标为已读</button>
      </div>
    </header>
    <p v-if="checking" role="status">正在检查 {{ scan.checked }} / {{ scan.total }} 个绑定来源…</p>
    <p v-else-if="scan.status === 'stopped'" role="status">已停止检查，已处理 {{ scan.checked }} / {{ scan.total }} 个绑定来源。</p>
    <p v-else-if="scan.status === 'finished'" role="status">检查结束，已处理 {{ scan.checked }} 个绑定来源。</p>
    <p v-if="checkingWork" class="updates-check-scope">本轮检查「{{ checkingWork.title }}」</p>
    <p v-if="scan.loadError" class="error-message" role="alert">{{ scan.loadError }}</p>
    <WorkUpdateDigest v-if="!workScoped" mode="panel" />
    <div v-if="scopedListings.length || (!workScoped && pausedListings.length)" class="updates-filters">
      <div v-if="!workScoped && activeListings.length" class="updates-search">
        <input v-model="query" type="search" aria-label="搜索追更作品" placeholder="搜索追更作品" />
        <button v-if="query.length" class="ghost-button" type="button" @click="query = ''">清除搜索</button>
      </div>
      <div class="updates-filter-status">
        <span role="status">共 {{ unreadCount }} 条未读</span>
        <button v-if="!workScoped && activeListings.length" class="ghost-button" type="button" :aria-pressed="onlyUnread" @click="onlyUnread = !onlyUnread">只看未读</button>
      </div>
      <p v-if="!workScoped && activeListings.length" class="updates-sort-note">未读作品优先，同组按最近检查排序</p>
      <p v-if="hiddenUnread" class="updates-mark-note">「全部标为已读」也会处理当前筛选隐藏的未读记录。</p>
    </div>
    <section v-if="!scan.initializing && workScoped && !scopedListings.length" class="card updates-empty">
      <h2>这部作品目前无法追更</h2>
      <p>收藏作品后，在详情里绑定并启用一个来源。</p>
    </section>
    <section v-else-if="!scan.initializing && !workScoped && !activeListings.length" class="card updates-empty">
      <template v-if="pausedListings.length">
        <h2>目前没有正在追更的作品</h2>
        <p>可以在「已暂停」中恢复追更。</p>
      </template>
      <template v-else>
        <h2>还没有可追更的作品</h2>
        <p>收藏作品后，在详情里绑定并启用一个来源。</p>
        <RouterLink to="/library">打开书架</RouterLink>
      </template>
    </section>
    <section v-else-if="!scan.initializing && !workScoped && queryKey && !visibleListings.length" class="card updates-empty">
      <h2>{{ titleMatches.length ? '匹配的作品暂时没有未读更新' : '没有匹配的追更作品' }}</h2>
      <p v-if="titleMatches.length">关闭「只看未读」即可查看匹配的作品。</p>
    </section>
    <section v-else-if="!scan.initializing && !workScoped && onlyUnread && !visibleListings.length" class="card updates-empty">
      <h2>没有未读更新</h2>
      <button class="ghost-button" type="button" @click="onlyUnread = false">查看全部作品</button>
    </section>
    <details v-if="hiddenFailures.length" class="card updates-failures">
      <summary>其他作品的检查失败（{{ hiddenFailures.length }} 个来源）</summary>
      <ul>
        <li v-for="{ key, title, config, message } in hiddenFailures" :key="key">
          <div class="updates-source-heading">
            <strong>{{ title }} · {{ config.name }}</strong>
            <p v-if="scan.failureTimes[key]">上次失败 <time :datetime="scan.failureTimes[key]">{{ timeLabel(scan.failureTimes[key]) }}</time></p>
          </div>
          <div class="updates-failure-row">
            <p class="error-message">{{ message }}</p>
            <button class="ghost-button" type="button" :aria-label="`重试 ${title} 的 ${config.name}`" :disabled="checkDisabled" @click="scan.retrySource(key)">重试此来源</button>
          </div>
        </li>
      </ul>
    </details>
    <template v-for="{ id, collapsed, items } in listingGroups" :key="id">
      <component v-if="items.length" :is="collapsed ? 'details' : 'div'" :class="{ 'card updates-paused': collapsed }">
        <summary v-if="collapsed">已暂停（{{ items.length }} 部作品）</summary>
        <div class="updates-list" :class="{ 'updates-list--paused': collapsed }">
          <article v-for="{ media, title, paused, sources: followedSources } in items" :key="media.id" class="card updates-work">
            <header class="updates-work-heading">
              <h2><RouterLink :to="{ path: '/media/' + encodeURIComponent(media.id), query: { resources: 'linked' } }">{{ title }}</RouterLink></h2>
              <div class="updates-actions">
                <span v-if="paused" class="updates-paused-label">已暂停</span>
                <button v-else class="ghost-button" type="button" :aria-label="`检查 ${title} 的更新`" :disabled="checkDisabled" @click="scan.checkWork(media.id)">检查此作品</button>
                <button class="ghost-button" type="button" :aria-label="`${paused ? '恢复' : '暂停'} ${title} 的追更`" :disabled="!scan.canCheck || changingPause.has(media.id)" @click="setPaused(media.id, !paused)">{{ paused ? '恢复追更' : '暂停追更' }}</button>
              </div>
            </header>
            <p v-if="!followedSources.length" class="updates-no-source">暂无可检查的来源。</p>
            <section v-for="{ key, config, snapshot } in followedSources" :key="key" class="updates-source">
              <div class="updates-source-heading">
                <h3>{{ config.name }}</h3>
                <template v-if="snapshot">
                  <p>{{ scan.failures[key] ? '上次检查成功' : '上次检查' }} {{ timeLabel(snapshot.checkedAt) }}</p>
                  <p v-if="snapshot.unread.length" class="updates-unread">未读 {{ snapshot.unread.length }} 条</p>
                  <p v-else-if="!scan.failures[key]">暂无新内容</p>
                </template>
                <p v-else>{{ scan.failures[key] ? '尚未成功检查' : '尚未检查' }}</p>
                <p v-if="scan.failures[key] && scan.failureTimes[key]">上次失败 <time :datetime="scan.failureTimes[key]">{{ timeLabel(scan.failureTimes[key]) }}</time></p>
                <button v-if="snapshot?.unread.length" class="ghost-button" type="button" @click="markRead([key])">标为已读</button>
              </div>
              <div v-if="scan.failures[key]" class="updates-failure-row">
                <p class="error-message" role="alert">{{ scan.failures[key] }}</p>
                <button v-if="!paused" class="ghost-button" type="button" :aria-label="`重试 ${title} 的 ${config.name}`" :disabled="checkDisabled" @click="scan.retrySource(key)">重试此来源</button>
              </div>
              <ul v-if="snapshot?.unread.length" class="updates-items">
                <li v-for="item in snapshot.unread" :key="item.id">
                  <RouterLink :to="{
                    path: '/media/' + encodeURIComponent(media.id),
                    query: { resources: 'linked', updateBinding: key, updateItem: item.id },
                  }">{{ item.title }}</RouterLink>
                  <button
                    class="ghost-button"
                    type="button"
                    :aria-label="`将 ${item.title} 标为已读`"
                    @click="markItemRead(key, item.id)"
                  >标为已读</button>
                </li>
              </ul>
            </section>
          </article>
        </div>
      </component>
    </template>
  </section>
</template>

<style scoped>
.updates-page { max-width: 960px; min-width: 0; margin: 0 auto; display: grid; grid-template-columns: minmax(0, 1fr); gap: 1rem; }
.updates-header, .updates-work-heading, .updates-source-heading, .updates-actions, .updates-filters, .updates-search, .updates-filter-status, .updates-failure-row { display: flex; flex-wrap: wrap; align-items: center; gap: .75rem; }
.updates-header, .updates-work-heading, .updates-filters { justify-content: space-between; }
.updates-header h1, .updates-work h2, .updates-source h3 { margin: 0; }
.updates-work-heading h2 { min-width: 0; flex: 1 1 12rem; overflow-wrap: anywhere; }
.updates-header p, .updates-source-heading p { margin: 0; color: var(--text-muted); }
.updates-search { flex: 1 1 17rem; min-width: 0; }
.updates-search input { flex: 1 1 8rem; min-width: 0; width: auto; }
.updates-sort-note, .updates-mark-note { flex-basis: 100%; margin: 0; font-size: .83rem; color: var(--text-muted); }
.updates-check-scope { margin: 0; overflow-wrap: anywhere; }
.updates-filters button[aria-pressed="true"] { background: var(--accent-soft); border-color: var(--accent); color: var(--accent-deep); }
.updates-empty, .updates-work, .updates-failures, .updates-paused { padding: 1.25rem; }
.updates-list { display: grid; grid-template-columns: minmax(0, 1fr); gap: 1rem; }
.updates-list > .updates-work { margin-top: 0; }
.updates-list--paused { margin-top: .75rem; }
.updates-paused > summary { cursor: pointer; font-weight: 650; }
.updates-paused-label, .updates-no-source { color: var(--text-muted); font-size: .83rem; }
.updates-no-source { margin: .75rem 0 0; }
.updates-work a, .updates-empty a { color: var(--accent-deep); }
.updates-source { border-top: 1px solid var(--border); padding-top: .75rem; margin-top: .75rem; }
.updates-source-heading h3, .updates-source .error-message, .updates-failures li { overflow-wrap: anywhere; }
.updates-failure-row { margin-top: .55rem; }
.updates-failure-row .error-message { flex: 1 1 12rem; min-width: 0; margin: 0; overflow-wrap: anywhere; }
.updates-unread { font-weight: 650; }
.updates-failures summary { cursor: pointer; }
.updates-items, .updates-failures ul { margin-bottom: 0; }
.updates-items li + li, .updates-failures li + li { margin-top: .25rem; }
.updates-items a { margin-inline-end: .75rem; overflow-wrap: anywhere; }
.updates-items button { min-height: 2rem; padding: .25rem .5rem; font-size: .875rem; }
</style>
