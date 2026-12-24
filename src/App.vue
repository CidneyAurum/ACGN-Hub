<script setup lang="ts">
import { version as appVersion } from "../package.json";
import { computed, onErrorCaptured, onMounted, onUnmounted, provide, ref, watch } from "vue";
import { RouterLink, RouterView, useRoute, useRouter } from "vue-router";
import AppIcon from "@/components/AppIcon.vue";
import BrandMark from "@/components/BrandMark.vue";
import LegacyImportNotice from "@/components/LegacyImportNotice.vue";
import WorkUpdateDigest from "@/components/WorkUpdateDigest.vue";
import { searchLinkLocation } from "@/router/search-link-location";
import { useDownloadStore } from "@/stores/download";
import { useRuntimeStore } from "@/stores/runtime";
import { APP_SETTINGS_KEY, loadSettings, SETTINGS_CHANGED_EVENT } from "@/shared/settings";
import { appThemeKey, resolveAppTheme, type AppTheme } from "@/shared/theme";
import { needsBackgroundDownloadRefresh } from "@/shared/download-refresh";
import { isAndroidRuntime } from "@/shared/runtime";

const route = useRoute();
const router = useRouter();
const downloads = useDownloadStore();
const runtime = useRuntimeStore();
const globalKeyword = ref("");
const pageError = ref("");
const mainContent = ref<HTMLElement>();
const desktopSidebar = ref<HTMLElement>();
const mobileMenu = ref<HTMLDialogElement>();
let mobileLayout: MediaQueryList | undefined;
const isViewer = computed(() => route.path.startsWith("/viewer/"));
const systemTheme = window.matchMedia("(prefers-color-scheme: dark)");
const systemDark = ref(systemTheme.matches);
let initialTheme: AppTheme = "system";
try { initialTheme = loadSettings().theme; } catch { /* The runtime recovery screen handles unreadable settings. */ }
const appTheme = computed(() => resolveAppTheme(runtime.settings?.theme ?? initialTheme, systemDark.value));
provide(appThemeKey, appTheme);
watch(appTheme, (value) => { document.documentElement.dataset.theme = value; }, { immediate: true, flush: "sync" });
function onSystemThemeChange(event: MediaQueryListEvent): void { systemDark.value = event.matches; }
const android = computed(() => { runtime.phase; return isAndroidRuntime(); });
function isDesktopTool(path: string): boolean { return android.value && ["/organizer", "/manga", "/games"].includes(path); }
const mainNav = [
  { path: "/", label: "发现", icon: "home" },
  { path: "/library", label: "我的收藏", icon: "library" },
  { path: "/resources", label: "找资源", icon: "search" },
  { path: "/downloads", label: "下载", icon: "download" },
];
const toolNav = [
  { path: "/updates", label: "追更中心", icon: "feed" },
  { path: "/sources", label: "来源管理", icon: "source" },
  { path: "/feeds", label: "RSS 订阅", icon: "feed" },
  { path: "/organizer", label: "整理文件", icon: "organizer" },
  { path: "/comics", label: "漫画阅读", icon: "manga" },
  { path: "/manga", label: "漫画打包", icon: "manga" },
  { path: "/games", label: "Galgame 工具", icon: "games" },
];
const activeCount = computed(() => downloads.tasks.filter((task) => ["queued", "downloading"].includes(task.state)).length);
const pageTitle = computed(() => {
  if (route.path.startsWith("/viewer/")) return "本地阅读与播放";
  if (route.path.startsWith("/watch/")) return "在线观看";
  if (route.path.startsWith("/media/")) return "作品详情";
  if (route.path === "/library/search") return "离线正文搜索";
  if (route.path === "/search") return "搜索";
  if (route.path === "/settings") return "设置";
  return [...mainNav, ...toolNav].find((item) => item.path === route.path)?.label ?? "发现";
});
const navPath = computed(() => {
  if (route.path.startsWith("/viewer/")) return route.query.at !== undefined ? "/library" : "/downloads";
  if (route.path.startsWith("/library/")) return "/library";
  if (route.path === "/search" || route.path.startsWith("/media/") || route.path.startsWith("/watch/")) return "/";
  return route.path;
});
const toolsOpen = ref(false);
watch(() => route.fullPath, () => {
  pageError.value = "";
  mobileMenu.value?.close();
  if (toolNav.some((item) => item.path === route.path)) toolsOpen.value = true;
}, { immediate: true });
function navCurrent(path: string): "page" | "location" | undefined {
  return route.path === path ? "page" : navPath.value === path ? "location" : undefined;
}
function skipToContent(): void { mainContent.value?.focus(); }
function openMobileMenu(): void { if (!mobileMenu.value?.open) mobileMenu.value?.showModal(); }
function closeMobileMenu(event: MouseEvent): void { if (event.target === event.currentTarget) mobileMenu.value?.close(); }
function onMobileToolClick(event: MouseEvent): void {
  if (!event.ctrlKey && !event.metaKey && !event.shiftKey && !event.altKey) mobileMenu.value?.close();
}
function onLayoutChange(event: MediaQueryListEvent): void {
  if (event.matches || !mobileMenu.value?.open) return;
  mobileMenu.value.close();
  const active = desktopSidebar.value?.querySelector<HTMLElement>('[aria-current="page"], [aria-current="location"]');
  (active ?? mainContent.value)?.focus({ preventScroll: true });
}
onErrorCaptured((error) => { pageError.value = error instanceof Error ? error.message : "页面没有正确加载，请重试"; return false; });
let timer: ReturnType<typeof setTimeout> | undefined;
let stopped = false;
let pollGeneration = 0;
async function poll(generation: number): Promise<void> {
  if (stopped || generation !== pollGeneration || runtime.phase !== "ready") return;
  try { if (downloads.tasks.some(needsBackgroundDownloadRefresh)) await downloads.refreshAll({ background: true }); }
  catch { /* The download page exposes the operation's error. */ }
  finally { if (!stopped && generation === pollGeneration && runtime.phase === "ready") timer = setTimeout(() => { void poll(generation); }, runtime.settings?.pollIntervalMs ?? 2500); }
}
function updatePolling(): void { pollGeneration += 1; if (timer) clearTimeout(timer); if (!stopped && runtime.phase === "ready") void poll(pollGeneration); }
watch(() => runtime.phase, updatePolling);
function onSettingsChanged(): void { runtime.reloadSettings(); updatePolling(); }
function onStoredSettingsChanged(event: StorageEvent): void {
  if (event.storageArea === window.localStorage && (event.key === APP_SETTINGS_KEY || event.key === null)) onSettingsChanged();
}
function search(): void {
  const keyword = globalKeyword.value.trim();
  if (!keyword) return;
  const location = searchLinkLocation(keyword);
  if (location) {
    void router.push(location);
    return;
  }
  const contextType = typeof route.query.type === "string" && ["anime", "manga", "novel", "visual_novel"].includes(route.query.type) ? route.query.type : undefined;
  void router.push({ path: "/search", query: { q: keyword, ...(contextType ? { type: contextType } : {}) } });
}
function exportSettings(): void {
  const raw = localStorage.getItem(APP_SETTINGS_KEY) ?? "";
  const link = document.createElement("a"); const url = URL.createObjectURL(new Blob([raw], { type: "application/json;charset=utf-8" }));
  link.href = url; link.download = "acgn-hub-settings-backup.json"; link.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
}
function rebuildSettings(): void {
  if (!window.confirm("重建设置会恢复默认目录和连接配置，不会删除作品、任务或本地文件。建议先导出当前设置。继续吗？")) return;
  const raw = localStorage.getItem(APP_SETTINGS_KEY);
  if (raw !== null) localStorage.setItem("acgn-hub.settings.backup." + Date.now(), raw);
  localStorage.removeItem(APP_SETTINGS_KEY); void runtime.initialize();
}
onMounted(() => {
  mobileLayout = window.matchMedia("(max-width: 700px), (max-width: 1000px) and (max-height: 500px)");
  mobileLayout.addEventListener("change", onLayoutChange);
  systemTheme.addEventListener("change", onSystemThemeChange);
  window.addEventListener(SETTINGS_CHANGED_EVENT, onSettingsChanged);
  window.addEventListener("storage", onStoredSettingsChanged);
  void runtime.initialize();
});
onUnmounted(() => {
  stopped = true;
  if (timer) clearTimeout(timer);
  mobileLayout?.removeEventListener("change", onLayoutChange);
  systemTheme.removeEventListener("change", onSystemThemeChange);
  window.removeEventListener(SETTINGS_CHANGED_EVENT, onSettingsChanged);
  window.removeEventListener("storage", onStoredSettingsChanged);
});
</script>
<template>
  <div class="anime-shell workspace-shell">
    <a class="skip-content" href="#main-content" @click.prevent="skipToContent">跳到正文</a>
    <aside ref="desktopSidebar" class="anime-sidebar">
      <RouterLink class="anime-brand" to="/" aria-label="ACGN Hub 发现">
        <BrandMark :size="32" /><span>ACGN <b>Hub</b></span>
      </RouterLink>
      <div class="anime-sidebar-scroll">
        <nav class="anime-main-nav" aria-label="主导航">
          <RouterLink v-for="item in mainNav" :key="item.path" :to="item.path" :aria-current="navCurrent(item.path)"
            :aria-description="item.path === '/downloads' && activeCount ? activeCount + ' 个活动任务' : undefined" :class="{ active: navPath === item.path }">
            <AppIcon :name="item.icon" :size="19" /><span>{{ item.label }}</span>
            <small v-if="item.path === '/downloads' && activeCount" class="nav-count" :title="activeCount + ' 个活动任务'" aria-hidden="true">{{ activeCount > 99 ? '99+' : activeCount }}</small>
          </RouterLink>
        </nav>
        <button type="button" class="anime-tools-toggle" :aria-expanded="toolsOpen" aria-controls="desktop-tools" @click="toolsOpen = !toolsOpen">
          <span>更多工具</span><span aria-hidden="true" class="tool-chevron"></span>
        </button>
        <nav v-show="toolsOpen" id="desktop-tools" class="anime-tool-nav" aria-label="更多工具">
          <template v-for="item in toolNav" :key="item.path">
            <span v-if="isDesktopTool(item.path)" class="unavailable-tool" role="link" aria-disabled="true"><AppIcon :name="item.icon" :size="17" /><span>{{ item.label }}</span><small>电脑端</small></span>
            <RouterLink v-else :to="item.path" :class="{ active: route.path === item.path }"><AppIcon :name="item.icon" :size="17" /><span>{{ item.label }}</span></RouterLink>
          </template>
        </nav>
      </div>
      <div class="anime-sidebar-bottom">
        <RouterLink to="/settings" class="anime-settings-link" :class="{ active: route.path === '/settings' }">
          <AppIcon name="settings" :size="18" /><span>设置</span><small aria-hidden="true">v{{ appVersion }}</small>
        </RouterLink>
      </div>
    </aside>
    <div class="anime-main">
      <header class="anime-topbar">
        <RouterLink class="mobile-brand" to="/" aria-label="ACGN Hub 发现"><BrandMark :size="30" /></RouterLink>
        <div class="anime-topbar-context">{{ pageTitle }}</div>
        <form class="anime-global-search" role="search" aria-label="全局作品搜索" @submit.prevent="search">
          <input v-model="globalKeyword" aria-label="全局搜索作品" placeholder="作品名或链接" enterkeyhint="search" />
          <button type="submit" aria-label="搜索作品"><AppIcon name="search" :size="17" /><span>搜索</span></button>
        </form>
      </header>
      <main id="main-content" ref="mainContent" class="anime-content workspace-content" tabindex="-1">
        <div v-if="runtime.phase === 'starting'" class="app-loading" role="status"><div class="app-loading-ring"></div><p>正在打开你的收藏空间…</p></div>
        <section v-else-if="runtime.phase === 'failed'" class="app-recovery" role="alert"><AppIcon name="warning" :size="32" /><h1>本地配置没有正确加载</h1><p>{{ runtime.startupError }}</p><div><button class="primary-button" @click="runtime.initialize()">重试</button><button class="ghost-button" @click="exportSettings">导出当前设置</button><button class="ghost-button" @click="rebuildSettings">重建设置</button></div></section>
        <template v-else>
          <div v-if="runtime.startupError" class="app-data-notice"><AppIcon name="warning" :size="16" /><span>{{ runtime.startupError }}</span><button @click="runtime.initialize()">重试读取</button></div>
          <LegacyImportNotice />
          <WorkUpdateDigest mode="notice" />
          <section v-if="pageError" class="app-recovery" role="alert"><h1>这个页面暂时没能打开</h1><p>{{ pageError }}</p><div><button class="primary-button" @click="pageError = ''">重新加载页面</button><RouterLink class="ghost-button" to="/">返回发现</RouterLink></div></section>
          <RouterView v-else />
        </template>
      </main>
      <footer class="anime-footer">作品资料来自 Bangumi / VNDB</footer>
    </div>
    <nav class="mobile-bottom-nav" :class="{ 'reading-nav': isViewer }" aria-label="手机主导航">
      <RouterLink v-for="item in mainNav" :key="item.path" :to="item.path" :class="{ active: navPath === item.path }" :aria-current="navCurrent(item.path)"
        :aria-description="item.path === '/downloads' && activeCount ? activeCount + ' 个活动任务' : undefined">
        <span class="mobile-nav-icon"><AppIcon :name="item.icon" :size="20" /><small v-if="item.path === '/downloads' && activeCount" aria-hidden="true">{{ activeCount > 99 ? '99+' : activeCount }}</small></span>
        <span>{{ item.path === '/library' ? '收藏' : item.label }}</span>
      </RouterLink>
      <button type="button" aria-haspopup="dialog" aria-controls="mobile-tools" :class="{ active: route.path === '/settings' || toolNav.some(item => item.path === route.path) }" @click="openMobileMenu"><AppIcon name="settings" :size="20" /><span>更多</span></button>
    </nav>
    <dialog id="mobile-tools" ref="mobileMenu" class="mobile-tools-dialog" aria-labelledby="mobile-tools-title" @click="closeMobileMenu">
      <header><h2 id="mobile-tools-title">我的工具</h2><button type="button" aria-label="关闭工具菜单" @click="mobileMenu?.close()">×</button></header>
      <nav aria-label="手机工具导航">
        <template v-for="item in toolNav" :key="item.path">
          <span v-if="isDesktopTool(item.path)" class="unavailable-tool" role="link" aria-disabled="true"><AppIcon :name="item.icon" :size="20" /><span>{{ item.label }}</span><small>电脑端</small></span>
          <RouterLink v-else :to="item.path" @click="onMobileToolClick"><AppIcon :name="item.icon" :size="20" /><span>{{ item.label }}</span><span aria-hidden="true">›</span></RouterLink>
        </template>
        <RouterLink to="/settings" @click="onMobileToolClick"><AppIcon name="settings" :size="20" /><span>设置与数据迁移</span><span aria-hidden="true">›</span></RouterLink>
      </nav>
    </dialog>
  </div>
</template>
<style scoped>
.anime-shell {
  --sidebar-width: 200px;
  --shell-gutter: clamp(22px, 2.6vw, 42px);
  --nav-text: var(--text-muted);
  --nav-selected: var(--accent-deep);
  --nav-accent: var(--accent-strong);
  --nav-selected-bg: var(--accent-soft);
  display: flex;
  min-height: 100vh;
  background: var(--bg);
  color: var(--text);
}

.skip-content {
  position: fixed;
  z-index: 60;
  top: 10px;
  left: 12px;
  transform: translateY(calc(-100% - 16px));
  padding: 10px 18px;
  border-radius: 8px;
  color: var(--accent-contrast);
  background: var(--accent-strong);
  text-decoration: none;
}
.skip-content:focus { transform: none; }

.anime-sidebar {
  position: fixed;
  inset: 0 auto 0 0;
  z-index: 30;
  display: flex;
  flex-direction: column;
  width: var(--sidebar-width);
  border-right: 1px solid var(--border);
  background: var(--surface);
}
.anime-brand {
  display: flex;
  flex: none;
  align-items: center;
  gap: 9px;
  min-height: 76px;
  margin: 0 14px;
  padding: 14px 8px;
  color: var(--text-strong);
  text-decoration: none;
  white-space: nowrap;
  font-size: 19px;
  font-weight: 750;
  letter-spacing: -.045em;
}
.anime-brand b { color: var(--nav-accent); font-weight: 700; }
.anime-sidebar-scroll {
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  overscroll-behavior: contain;
  scrollbar-width: thin;
  padding: 4px 13px 12px;
}
.anime-main-nav, .anime-tool-nav { display: grid; gap: 4px; }
.anime-main-nav > a, .anime-tool-nav > a, .anime-tool-nav > .unavailable-tool, .anime-settings-link {
  display: flex;
  position: relative;
  align-items: center;
  gap: 10px;
  min-width: 0;
  min-height: 42px;
  border-radius: 9px;
  padding: 8px 11px;
  color: var(--nav-text);
  text-decoration: none;
  font-size: 14px;
  font-weight: 550;
  line-height: 1.35;
}
.anime-main-nav > a:hover, .anime-tool-nav > a:hover, .anime-settings-link:hover, .anime-tools-toggle:hover {
  color: var(--nav-selected);
  background: var(--surface-hover);
}
.anime-main-nav > a.active, .anime-tool-nav > a.active, .anime-settings-link.active {
  color: var(--nav-selected);
  background: var(--nav-selected-bg);
  font-weight: 700;
}
.anime-sidebar a.active::before {
  content: "";
  position: absolute;
  inset: 9px auto 9px 0;
  width: 3px;
  border-radius: 3px;
  background: var(--nav-accent);
}
.anime-main-nav svg, .anime-tool-nav svg, .anime-settings-link svg { flex: none; }
.nav-count {
  margin-left: auto;
  padding: 2px 6px;
  border-radius: 999px;
  background: var(--accent-soft);
  color: var(--accent-deep);
  font-size: 11px;
  font-variant-numeric: tabular-nums;
}
.anime-tools-toggle {
  width: 100%;
  display: flex;
  align-items: center;
  justify-content: space-between;
  min-height: 42px;
  margin: 16px 0 4px;
  padding: 8px 11px;
  background: transparent;
  border: 0;
  border-top: 1px solid var(--border);
  border-radius: 0 0 9px 9px;
  color: var(--nav-text);
  text-align: left;
  font-size: 13px;
  font-weight: 650;
}
.tool-chevron {
  flex: none;
  width: 7px;
  height: 7px;
  margin: 0 4px 4px 0;
  border-right: 1.5px solid currentColor;
  border-bottom: 1.5px solid currentColor;
  transform: rotate(45deg);
}
.anime-tools-toggle[aria-expanded="true"] .tool-chevron { transform: translateY(3px) rotate(225deg); }
.anime-tool-nav > a, .anime-tool-nav > .unavailable-tool { min-height: 38px; font-size: 13px; }
.anime-sidebar-bottom { flex: none; border-top: 1px solid var(--border); padding: 8px 13px 12px; }
.anime-settings-link small {
  margin-left: auto;
  color: var(--text-dim);
  font-size: 11px;
  font-weight: 500;
}
.unavailable-tool { color: var(--text-dim); background: var(--surface-2); }
.unavailable-tool > small { margin-left: auto; white-space: nowrap; font-size: 11px; }

.anime-main {
  display: flex;
  flex-direction: column;
  margin-left: var(--sidebar-width);
  width: calc(100% - var(--sidebar-width));
  min-height: 100vh;
  min-width: 0;
}
.anime-topbar {
  display: flex;
  align-items: center;
  gap: 18px;
  min-height: 66px;
  padding: 9px var(--shell-gutter);
  border-bottom: 1px solid var(--border);
  background: rgba(var(--surface-rgb), .95);
}
.anime-topbar-context { color: var(--text-strong); white-space: nowrap; font-size: 14px; font-weight: 650; }
.anime-global-search {
  display: flex;
  flex: 1 1 320px;
  max-width: 440px;
  min-width: 0;
  margin-left: auto;
  min-height: 44px;
  border: 1px solid var(--border-strong);
  border-radius: 10px;
  background: var(--surface-2);
}
.anime-global-search:focus-within {
  border-color: var(--nav-accent);
  box-shadow: 0 0 0 2px var(--accent-soft);
}
.anime-global-search input {
  width: 100%;
  border: 0;
  min-width: 0;
  padding: 0 12px;
  background: transparent;
  color: var(--text);
  font-size: 14px;
}
.anime-global-search input::placeholder { color: var(--text-dim); }
.anime-global-search button {
  display: inline-flex;
  flex: none;
  align-items: center;
  justify-content: center;
  gap: 6px;
  min-width: 74px;
  min-height: 42px;
  padding: 7px 11px;
  border: 0;
  border-left: 1px solid var(--border-strong);
  border-radius: 0 9px 9px 0;
  background: var(--nav-selected-bg);
  color: var(--nav-selected);
  font-size: 13px;
  font-weight: 700;
}
.anime-global-search button:hover { background: var(--surface-hover); }
.anime-shell :is(a, button):focus-visible {
  outline: 2px solid var(--nav-accent);
  outline-offset: 2px;
}
.anime-global-search input:focus { outline: none; }
.anime-content {
  flex: 1;
  width: 100%;
  max-width: 1450px;
  min-width: 0;
  padding: 28px var(--shell-gutter) 34px;
  margin: 0 auto;
}
.anime-content:focus-visible { outline: 2px solid var(--nav-accent); outline-offset: -3px; }
.anime-footer { padding: 0 var(--shell-gutter) 18px; color: var(--text-dim); font-size: 11px; }

.app-loading { display: grid; place-content: center; justify-items: center; min-height: 65vh; color: var(--nav-text); gap: 12px; }
.app-loading-ring { width: 27px; height: 27px; border: 2px solid var(--border-strong); border-top-color: var(--nav-accent); border-radius: 50%; animation: spin 1s linear infinite; }
.app-recovery { display: flex; flex-direction: column; align-items: center; justify-content: center; min-height: 60vh; padding: 44px 18px; color: var(--nav-text); text-align: center; }
.app-recovery h1 { font-size: 22px; color: var(--nav-selected); }
.app-recovery p { max-width: 570px; line-height: 1.75; }
.app-recovery > div { display: flex; flex-wrap: wrap; justify-content: center; gap: 10px; margin-top: 16px; }
.app-recovery a { text-decoration: none; }
.app-data-notice { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; margin-bottom: 18px; padding: 12px; border: 1px solid var(--warning-border); border-radius: 8px; font-size: 13px; color: var(--warning-text); background: var(--warning-bg); }
.app-data-notice > span { flex: 1; min-width: 160px; }
.app-data-notice > button { margin-left: auto; border: 0; background: transparent; color: inherit; text-decoration: underline; }
@keyframes spin { to { transform: rotate(360deg); } }

.mobile-brand, .mobile-bottom-nav { display: none; }
.mobile-tools-dialog {
  width: min(420px, calc(100% - 24px));
  max-height: calc(100dvh - 28px);
  overflow-y: auto;
  padding: 18px;
  border: 1px solid var(--border-strong);
  border-radius: 18px;
  color: var(--text-strong);
  background: var(--surface);
  box-shadow: var(--shadow-lift);
}
.mobile-tools-dialog::backdrop { background: var(--scrim); }
.mobile-tools-dialog > header { display: flex; align-items: center; justify-content: space-between; gap: 12px; margin-bottom: 12px; }
.mobile-tools-dialog h2 { margin: 0; font-size: 20px; }
.mobile-tools-dialog > header button {
  display: grid;
  place-items: center;
  min-width: 44px;
  min-height: 44px;
  padding: 0;
  border: 1px solid var(--border);
  border-radius: 9px;
  background: var(--surface-2);
  color: var(--nav-selected);
  font-size: 25px;
}
.mobile-tools-dialog nav { display: grid; gap: 3px; }
.mobile-tools-dialog nav > a, .mobile-tools-dialog nav > .unavailable-tool {
  display: flex;
  align-items: center;
  gap: 12px;
  min-height: 45px;
  padding: 8px 10px;
  border-radius: 9px;
  color: var(--nav-text);
  text-decoration: none;
  font-size: 14px;
}
.mobile-tools-dialog nav > a:hover, .mobile-tools-dialog nav > a.router-link-exact-active { background: var(--nav-selected-bg); color: var(--nav-selected); }
.mobile-tools-dialog nav > a > span:last-child { margin-left: auto; color: var(--nav-accent); font-size: 20px; }

@media (max-width: 1050px) {
  .anime-shell { --sidebar-width: 152px; --shell-gutter: 20px; }
  .anime-brand { gap: 7px; min-height: 66px; margin: 0 10px; padding: 11px 4px; font-size: 16px; }
  .anime-brand :deep(img) { width: 29px; height: 29px; }
  .anime-sidebar-scroll, .anime-sidebar-bottom { padding-inline: 9px; }
  .anime-main-nav > a, .anime-tool-nav > a, .anime-settings-link, .anime-tools-toggle, .anime-tool-nav > .unavailable-tool { padding-inline: 9px; }
  .anime-main-nav > a, .anime-settings-link { gap: 8px; font-size: 13px; }
  .anime-tool-nav > a { gap: 7px; }
  .anime-topbar { min-height: 60px; }
  .anime-content { padding-block-start: 23px; }
}
@media (max-width: 700px), (max-width: 1000px) and (max-height: 500px) {
  .anime-shell, .anime-main { min-height: 100dvh; }
  .anime-sidebar, .anime-topbar-context, .anime-footer { display: none; }
  .anime-main { width: 100%; margin-left: 0; }
  .anime-topbar {
    position: sticky;
    top: 0;
    z-index: 25;
    min-height: 65px;
    gap: 10px;
    padding: calc(9px + env(safe-area-inset-top, 0px)) max(15px, env(safe-area-inset-right, 0px))
      9px max(15px, env(safe-area-inset-left, 0px));
    background: rgba(var(--surface-rgb), .97);
  }
  .mobile-brand { display: grid; place-items: center; flex: 0 0 36px; min-height: 44px; }
  .anime-global-search { max-width: none; }
  .anime-global-search input { padding-inline: 10px; }
  .anime-content {
    padding: 21px max(16px, env(safe-area-inset-right, 0px)) calc(90px + env(safe-area-inset-bottom, 0px))
      max(16px, env(safe-area-inset-left, 0px));
    scroll-margin-top: 65px;
  }
  .mobile-bottom-nav {
    position: fixed;
    inset: auto 0 0;
    z-index: 40;
    display: grid;
    grid-template-columns: repeat(5, minmax(0, 1fr));
    padding: 7px max(7px, env(safe-area-inset-right, 0px)) calc(7px + env(safe-area-inset-bottom, 0px))
      max(7px, env(safe-area-inset-left, 0px));
    border-top: 1px solid var(--border-strong);
    background: rgba(var(--surface-rgb), .96);
    backdrop-filter: blur(12px);
    box-shadow: var(--shadow-card);
  }
  .mobile-bottom-nav > a, .mobile-bottom-nav > button {
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 4px;
    min-width: 0;
    min-height: 51px;
    padding: 5px 3px;
    border: 0;
    border-radius: 10px;
    background: none;
    color: var(--nav-text);
    text-decoration: none;
    font-size: 12px;
    line-height: 1.2;
  }
  .mobile-bottom-nav .active { color: var(--nav-selected); background: var(--nav-selected-bg); font-weight: 700; }
  .mobile-nav-icon { position: relative; display: flex; }
  .mobile-nav-icon small {
    position: absolute;
    inset: -7px auto auto 13px;
    min-width: 16px;
    padding: 1px 3px;
    border: 1px solid var(--surface);
    border-radius: 20px;
    background: var(--accent-strong);
    color: var(--accent-contrast);
    text-align: center;
    font-size: 9px;
  }
  .app-recovery { min-height: 55dvh; padding: 35px 12px; }
  .mobile-tools-dialog { margin: auto auto max(12px, env(safe-area-inset-bottom, 0px)); }
}
@media (prefers-reduced-motion: reduce) {
  .app-loading-ring { animation: none; }
}

.anime-shell:has(.anime-watch) { --sidebar-width: 0px; }
.anime-shell:has(.anime-watch) :is(.anime-sidebar, .anime-topbar, .mobile-bottom-nav, .anime-footer) { display: none; }
.anime-shell:has(.anime-watch) .anime-content { max-width: 1690px; padding-block: max(12px, env(safe-area-inset-top, 0px)) max(15px, env(safe-area-inset-bottom, 0px)); }
@media (min-width: 721px) and (max-height: 500px) {
  .anime-shell:has(.anime-detail-page) .anime-content { padding-block-start: 8px; }
  .anime-shell:has(.anime-watch) .anime-content { padding: 7px 9px 12px; }
}
</style>
