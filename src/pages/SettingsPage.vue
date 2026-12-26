<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { RouterLink } from "vue-router";
import { invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import { loadSettings, loadSessionSecret, saveSessionSecret, saveSettings, saveThemePreference, loadSessionQbittorrentCredentials, saveSessionQbittorrentCredentials } from "@/shared/settings";
import type { AppTheme } from "@/shared/theme";
import { probeDownloadEngine } from "@/infrastructure/download/create-download-engine";
import { isAndroidRuntime, isTauriRuntime } from "@/shared/runtime";
import { assertDownloadDirectory, assertLocalEndpoint } from "@/shared/validation";
import thirdPartyNotices from "../../THIRD_PARTY_NOTICES.md?raw";
import androidComponentLicense from "../../third_party/android/Apache-2.0.txt?raw";
import LocalBackupPanel from "@/components/LocalBackupPanel.vue";
import SourceBindingManager from "@/components/SourceBindingManager.vue";
import { displayNameBackupMaxBytes } from "@/domain/display-name-backup";
import { confirmedSourceBackupMaxBytes } from "@/domain/confirmed-source-work-backup";
import { matchesConfirmedSourceWork } from "@/domain/confirmed-source-work";
import { workUpdateBackupMaxBytes } from "@/domain/work-update-backup";
import { useMediaTitlesStore } from "@/stores/media-titles";
import { useConfirmedSourceWorksStore } from "@/stores/confirmed-source-works";
import { useSourceConfigStore } from "@/stores/source-config";
import { useWorkUpdatesStore } from "@/stores/work-updates";
import { useRuntimeStore } from "@/stores/runtime";
import { profileBackupMaxBytes } from "@/domain/profile-backup";
import { useProfileBackupStore } from "@/stores/profile-backup";

const settings = ref(loadSettings());
const themeChoices: readonly { value: AppTheme; label: string }[] = [
  { value: "system", label: "跟随系统" },
  { value: "light", label: "浅色" },
  { value: "dark", label: "深色" },
];
const savedTheme = ref(settings.value.theme);
const themeDraft = ref(savedTheme.value);
const themeNotice = ref("");
const themeError = ref("");
const runtime = useRuntimeStore();
const mediaTitles = useMediaTitlesStore();
const confirmedWorks = useConfirmedSourceWorksStore();
const sources = useSourceConfigStore();
const workUpdates = useWorkUpdatesStore();
const profileBackup = useProfileBackupStore();
const android = isAndroidRuntime();
const licenseText = thirdPartyNotices + "\n\nAndroid components: Apache License 2.0\n" + androidComponentLicense;
const secret = ref(loadSessionSecret());
const qbitCredentials = ref(loadSessionQbittorrentCredentials());
const speedLimitKib = ref(Math.round(settings.value.speedLimitBytesPerSecond / 1024));
const saved = ref("");
const error = ref("");
const testing = ref("");
const connectionMessages = ref<Record<string, { ok: boolean; message: string }>>({});
const portableDirectory = ref("");
const portableError = ref("");
const workspace = ref<HTMLElement>();
const sectionNav = ref<HTMLElement>();
const sections = [
  { id: "appearance", label: "外观" },
  { id: "locations", label: "保存位置" },
  { id: "engines", label: "下载引擎" },
  { id: "scheduling", label: "下载调度" },
  { id: "data", label: "本地资料" },
] as const;
type SectionId = typeof sections[number]["id"];
const activeSection = ref<SectionId>(sections[0].id);
const invalidField = ref("");
const draftSignature = computed(() => {
  const { theme: _theme, ...downloadSettings } = settings.value;
  return JSON.stringify([downloadSettings, speedLimitKib.value, ...(android ? [] : [secret.value, qbitCredentials.value])]);
});
const savedSignature = ref(draftSignature.value);
const dirty = computed(() => draftSignature.value !== savedSignature.value);
const connectionInputs = computed(() => ({
  aria2: JSON.stringify([settings.value.aria2Endpoint, settings.value.incomingDirectory, secret.value]),
  qbittorrent: JSON.stringify([settings.value.qbittorrentEndpoint, qbitCredentials.value]),
}));
watch(draftSignature, () => { saved.value = ""; error.value = ""; invalidField.value = ""; }, { flush: "sync" });
watch(themeDraft, () => { themeNotice.value = ""; themeError.value = ""; });
watch(() => runtime.settings?.theme, (theme) => {
  if (!theme || theme === savedTheme.value) return;
  if (themeDraft.value === savedTheme.value) themeDraft.value = theme;
  savedTheme.value = theme;
});
watch(connectionInputs, (value, previous) => {
  for (const engine of ["aria2", "qbittorrent"] as const) {
    if (value[engine] !== previous[engine]) delete connectionMessages.value[engine];
  }
}, { flush: "sync" });

let sectionFrame = 0;
function updateActiveSection(): void {
  if (sectionFrame) return;
  sectionFrame = requestAnimationFrame(() => {
    sectionFrame = 0;
    const line = (sectionNav.value?.getBoundingClientRect().bottom ?? 0) + 30;
    let current: SectionId = sections[0].id;
    for (const { id } of sections) {
      const heading = workspace.value?.querySelector(`#settings-section-${id}`);
      if (heading && heading.getBoundingClientRect().top <= line) current = id;
    }
    activeSection.value = current;
  });
}

function jumpToSection(id: SectionId): void {
  const heading = workspace.value?.querySelector<HTMLElement>(`#settings-section-${id}`);
  if (!heading) return;
  activeSection.value = id;
  heading.focus({ preventScroll: true });
  heading.scrollIntoView({ block: "start" });
}

async function backupSources() {
  await sources.refresh();
  if (sources.error) throw new Error(sources.error);
  return sources.configs;
}

async function previewConfirmedWorks(text: string) {
  return confirmedWorks.previewBackup(text, await backupSources());
}

async function workUpdateBackupBindings() {
  await sources.refresh();
  confirmedWorks.refresh();
  if (sources.error || confirmedWorks.error) throw new Error(sources.error || confirmedWorks.error);
  const byId = new Map(sources.configs.map((config) => [config.id, config]));
  return confirmedWorks.listAll().filter((binding) => {
    const config = byId.get(binding.configId);
    return config && matchesConfirmedSourceWork(binding, config);
  });
}

async function exportWorkUpdates() {
  return workUpdates.exportBackup(await workUpdateBackupBindings());
}

async function previewWorkUpdates(text: string) {
  return workUpdates.previewBackup(text, await workUpdateBackupBindings());
}

function importWorkUpdates(text: string) {
  return workUpdates.importBackup(text, workUpdateBackupBindings);
}

onMounted(async () => {
  window.addEventListener("scroll", updateActiveSection, { passive: true });
  window.addEventListener("resize", updateActiveSection);
  updateActiveSection();
  if (!isTauriRuntime()) return;
  try { portableDirectory.value = (await invoke<{ dataDirectory: string } | null>("get_portable_profile"))?.dataDirectory ?? ""; }
  catch (cause) { portableError.value = cause instanceof Error ? cause.message : "无法读取便携资料目录"; }
});
onBeforeUnmount(() => {
  window.removeEventListener("scroll", updateActiveSection);
  window.removeEventListener("resize", updateActiveSection);
  if (sectionFrame) cancelAnimationFrame(sectionFrame);
});
type DirectoryKey = "incomingDirectory" | "libraryDirectory" | "obsidianEbookDirectory" | "backupDirectory" | "downloadDirectory";
const directories: Array<{ key: DirectoryKey; title: string; description: string }> = [
  { key: "incomingDirectory", title: "待整理目录", description: "下载的中转位置；整理只会从这个目录内移动文件。" },
  { key: "libraryDirectory", title: "作品库目录", description: "按作品与类型归档，文件索引从这里扫描。" },
  { key: "obsidianEbookDirectory", title: "电子书输出目录", description: "漫画 CBZ 和小说 TXT、EPUB 按作品保存到这里，也可选 Obsidian 阅读目录。" },
  { key: "backupDirectory", title: "游戏存档备份目录", description: "每次备份创建独立目录，保留已有备份。" },
  { key: "downloadDirectory", title: "自定义下载目录（可选）", description: "留空使用待整理目录；放在待整理目录之外的文件需要手动管理。" },
];

function storeSessionCredentials(): void {
  saveSessionSecret(secret.value.trim());
  saveSessionQbittorrentCredentials(qbitCredentials.value);
}

function saveAppearance(): boolean {
  themeError.value = "";
  try {
    saveThemePreference(themeDraft.value);
    savedTheme.value = themeDraft.value;
    themeNotice.value = "外观已保存。";
    return true;
  } catch (cause) {
    themeError.value = cause instanceof Error ? cause.message : "外观保存失败。";
    return false;
  }
}

function submit(): void {
  saved.value = "";
  error.value = "";
  invalidField.value = "";
  const appearanceChanged = themeDraft.value !== savedTheme.value;
  if (appearanceChanged && !dirty.value) {
    if (saveAppearance()) saved.value = "设置已保存。";
    else error.value = themeError.value;
    return;
  }
  let field = "";
  try {
    const next = { ...settings.value, theme: appearanceChanged ? themeDraft.value : loadSettings().theme };
    for (const directory of directories) {
      field = directory.key;
      if (directory.key === "downloadDirectory" && !next[directory.key].trim()) {
        next[directory.key] = "";
        continue;
      }
      next[directory.key] = assertDownloadDirectory(next[directory.key]);
    }
    field = "libraryDirectory";
    if (next.incomingDirectory.replace(/[\\/]+$/, "").toLowerCase() === next.libraryDirectory.replace(/[\\/]+$/, "").toLowerCase()) {
      throw new Error("待整理目录和作品库目录需要分别设置，以免重复扫描和整理。");
    }
    if (!android) {
      field = "aria2Endpoint";
      validateEndpoint(next.aria2Endpoint, "aria2");
      field = "qbittorrentEndpoint";
      validateEndpoint(next.qbittorrentEndpoint, "qBittorrent");
    }
    field = "maxConcurrentDownloads";
    validateNumber(next.maxConcurrentDownloads, 1, android ? 3 : 20, "最大并发任务数");
    if (!android) {
      field = "httpConnectionsPerServer";
      validateNumber(next.httpConnectionsPerServer, 1, 8, "每文件 HTTP 连接数");
    }
    field = "speedLimitKib";
    validateNumber(speedLimitKib.value, 0, 1048576, "单任务限速");
    next.speedLimitBytesPerSecond = speedLimitKib.value * 1024;
    field = "pollIntervalMs";
    validateNumber(next.pollIntervalMs, 1000, 60000, "状态刷新间隔");
    field = "";
    if (!android) storeSessionCredentials();
    saveSettings(next);
    settings.value = next;
    savedTheme.value = next.theme;
    themeDraft.value = next.theme;
    savedSignature.value = draftSignature.value;
    saved.value = "设置已保存。";
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : "设置保存失败";
    invalidField.value = field;
    if (field) void nextTick(() => {
      if (invalidField.value !== field) return;
      const input = workspace.value?.querySelector<HTMLElement>(`#settings-${field}`);
      input?.focus({ preventScroll: true });
      input?.scrollIntoView({ block: "center" });
    });
  }
}

async function chooseDirectory(key: DirectoryKey): Promise<void> {
  error.value = "";
  if (!isTauriRuntime()) { error.value = "目录选择器需要桌面端；浏览器中可以直接填写路径。"; return; }
  try {
    const selected = await open({ directory: true, multiple: false, title: "选择保存目录", ...(settings.value[key] ? { defaultPath: settings.value[key] } : {}) });
    if (typeof selected === "string") settings.value[key] = selected;
  } catch (cause) { error.value = cause instanceof Error ? cause.message : "目录选择失败"; }
}

async function testConnection(engine: "aria2" | "qbittorrent"): Promise<void> {
  testing.value = engine;
  delete connectionMessages.value[engine];
  const signature = connectionInputs.value[engine];
  const draft = { ...settings.value };
  try {
    validateEndpoint(engine === "aria2" ? draft.aria2Endpoint : draft.qbittorrentEndpoint, engine);
    storeSessionCredentials();
    const message = await probeDownloadEngine(draft, engine);
    if (connectionInputs.value[engine] !== signature) return;
    connectionMessages.value[engine] = { ok: true, message: `${engine} ${message} 已连接；这仅确认本地服务可达，具体资源和节点需要在任务中检查。` };
  } catch (cause) {
    if (connectionInputs.value[engine] === signature) {
      connectionMessages.value[engine] = { ok: false, message: cause instanceof Error ? cause.message : typeof cause === "string" ? cause : "连接失败，请检查服务地址和登录凭据" };
    }
  } finally { testing.value = ""; }
}

function validateEndpoint(value: string, label: string): void {
  let url: URL;
  try { url = new URL(assertLocalEndpoint(value, label)); }
  catch (cause) {
    if (cause instanceof TypeError) throw new Error(`请填写有效的 ${label} 本机 HTTP 地址。`);
    throw cause;
  }
  if (label === "aria2" && url.pathname !== "/jsonrpc") throw new Error("aria2 地址路径应为 /jsonrpc，例如 http://127.0.0.1:16800/jsonrpc");
  if (label !== "aria2" && url.pathname !== "/") throw new Error("qBittorrent 填写 Web UI 根地址，例如 http://127.0.0.1:8080，不需要 /api 路径。");
}

function validateNumber(value: unknown, minimum: number, maximum: number, label: string): void {
  if (typeof value !== "number" || !Number.isInteger(value) || value < minimum || value > maximum) {
    throw new Error(`${label}请输入 ${minimum} 到 ${maximum} 之间的整数。`);
  }
}

function restoreSaved(): void {
  settings.value = loadSettings();
  savedTheme.value = settings.value.theme;
  themeDraft.value = savedTheme.value;
  speedLimitKib.value = Math.round(settings.value.speedLimitBytesPerSecond / 1024);
  secret.value = loadSessionSecret();
  qbitCredentials.value = loadSessionQbittorrentCredentials();
  savedSignature.value = draftSignature.value;
  invalidField.value = "";
  error.value = "";
  saved.value = "已恢复已保存的设置。";
}
</script>

<template>
  <div ref="workspace" class="settings-page">
    <header class="settings-heading">
      <h1>设置</h1>
      <p>管理外观、文件位置、下载和本地资料。</p>
    </header>
    <nav ref="sectionNav" class="settings-section-nav" aria-label="设置分区">
      <button v-for="section in sections" :key="section.id" type="button" :aria-controls="'settings-section-' + section.id"
        :aria-current="activeSection === section.id ? 'location' : undefined" @click="jumpToSection(section.id)">
        {{ section.label }}
      </button>
    </nav>
    <form class="card settings-section settings-appearance" aria-labelledby="settings-section-appearance" @submit.prevent="saveAppearance">
      <div class="card-heading"><h3 id="settings-section-appearance" tabindex="-1">外观</h3></div>
      <fieldset>
        <legend>主题模式</legend>
        <div class="appearance-options">
          <label v-for="choice in themeChoices" :key="choice.value">
            <input v-model="themeDraft" type="radio" name="app-theme" :value="choice.value" />
            <span class="theme-sample" :class="choice.value" aria-hidden="true"><i></i><i></i><i></i></span>
            <span>{{ choice.label }}</span>
          </label>
        </div>
      </fieldset>
      <div class="appearance-actions">
        <button class="primary-button" type="submit" :disabled="themeDraft === savedTheme">保存外观</button>
        <p v-if="themeError" class="error-message" role="alert">{{ themeError }}</p>
        <p v-else-if="themeNotice" class="success-message" role="status">{{ themeNotice }}</p>
      </div>
    </form>
    <form id="settings-form" class="settings-workspace" novalidate @submit.prevent="submit">
    <section class="card settings-section">
      <div class="card-heading"><div><h3 id="settings-section-locations" tabindex="-1">保存位置</h3><p class="muted">新任务会使用这里的路径。已有文件仍保留在原位置。</p></div></div>
      <p v-if="android" class="hint">安卓文件保存在应用存储中，漫画和小说下载后可在本应用阅读。当前使用自动管理的保存位置；卸载应用会移除应用数据。</p>
      <div v-if="portableDirectory" class="portable-mode-note" role="status"><strong>便携模式</strong><p>资料保存在 {{ portableDirectory }}。关闭应用后，将完整程序文件夹连同 Data 一起移动；内部文件路径会在下次启动时更新。自定义外部目录需要另外携带。</p></div>
      <p v-if="portableError" class="error-message" role="alert">{{ portableError }}</p>
      <div v-if="!android" class="directory-settings">
        <div v-for="directory in directories" :key="directory.key" class="directory-field">
          <label :for="'settings-' + directory.key">{{ directory.title }}</label>
          <div class="path-picker">
            <input :id="'settings-' + directory.key" v-model="settings[directory.key]" :required="directory.key !== 'downloadDirectory'"
              :aria-invalid="invalidField === directory.key ? 'true' : undefined"
              :aria-describedby="(invalidField === directory.key ? 'settings-field-error ' : '') + 'hint-' + directory.key"
              :placeholder="directory.key === 'downloadDirectory' ? '默认使用待整理目录' : '输入绝对路径'" />
            <button class="ghost-button" type="button" :aria-describedby="'hint-' + directory.key" @click="chooseDirectory(directory.key)">选择目录</button>
          </div>
          <p v-if="invalidField === directory.key" id="settings-field-error" class="error-message field-error" role="alert">{{ error }}</p>
          <small :id="'hint-' + directory.key" class="muted">{{ directory.description }}</small>
        </div>
      </div>
    </section>

    <section class="settings-section">
    <div class="settings-section-heading"><h3 id="settings-section-engines" tabindex="-1">下载引擎</h3><RouterLink class="small-link" to="/sources">来源管理 →</RouterLink></div>
    <section v-if="android" class="card"><h4>原生 HTTP 下载</h4><p class="muted">支持 HTTP/HTTPS 文件，以及漫画 CBZ、轻小说 TXT 下载与内读。请在下载期间保持应用在前台；重新打开后可恢复已暂停的直链任务。</p><p class="hint">限速设置用于新建的 HTTP 任务，已有任务保留创建时的限速。磁力、Torrent、公开投稿的 Python 下载、JMComic 本地桥接和 Windows 游戏运行属于桌面端功能。安卓可检索游戏版本和下载归档，运行 Windows 游戏需使用电脑。</p></section>
    <div v-else class="engine-settings-grid">
      <section class="card engine-card">
        <div class="card-heading"><div><h4>内置下载 · aria2</h4><p class="muted">随应用提供，支持直链、磁力和种子。</p></div></div>
        <label>JSON-RPC 地址<input id="settings-aria2Endpoint" v-model="settings.aria2Endpoint" type="url" required :aria-invalid="invalidField === 'aria2Endpoint' ? 'true' : undefined" :aria-describedby="invalidField === 'aria2Endpoint' ? 'settings-field-error' : undefined" /></label>
        <p v-if="invalidField === 'aria2Endpoint'" id="settings-field-error" class="error-message field-error" role="alert">{{ error }}</p>
        <label>RPC Secret（会话内使用）<input v-model="secret" type="password" autocomplete="off" placeholder="没有设置则留空" /></label>
        <button class="ghost-button" :disabled="!!testing" type="button" @click="testConnection('aria2')">{{ testing === 'aria2' ? '正在连接…' : '测试 aria2 连接' }}</button>
        <p v-if="connectionMessages.aria2" :class="connectionMessages.aria2.ok ? 'success-message' : 'error-message'" role="status">{{ connectionMessages.aria2.message }}</p>
      </section>
      <section class="card engine-card">
        <div class="card-heading"><div><h4>磁力与种子下载方式</h4><p class="muted">默认使用内置 aria2，也可连接已有的 qBittorrent Web UI。</p></div></div>
        <label>BitTorrent 下载引擎<select v-model="settings.btDownloadEngine"><option value="aria2">内置 aria2（默认，无需额外配置）</option><option value="qbittorrent">qBittorrent（需启用其 Web UI）</option></select></label>
        <p class="hint">切换引擎仅用于之后新建的磁力和种子任务。已有任务及其重试继续使用原引擎，避免重复下载；连接检查成功也不代表资源有在线节点。</p>
        <label>Web UI 地址<input id="settings-qbittorrentEndpoint" v-model="settings.qbittorrentEndpoint" type="url" required :aria-invalid="invalidField === 'qbittorrentEndpoint' ? 'true' : undefined" :aria-describedby="invalidField === 'qbittorrentEndpoint' ? 'settings-field-error' : undefined" /></label>
        <p v-if="invalidField === 'qbittorrentEndpoint'" id="settings-field-error" class="error-message field-error" role="alert">{{ error }}</p>
        <div class="credentials-grid"><label>用户名<input v-model="qbitCredentials.username" autocomplete="username" /></label><label>密码（会话内使用）<input v-model="qbitCredentials.password" type="password" autocomplete="current-password" /></label></div>
        <button class="ghost-button" :disabled="!!testing" type="button" @click="testConnection('qbittorrent')">{{ testing === 'qbittorrent' ? '正在连接…' : '测试 qBittorrent 连接' }}</button>
        <p v-if="connectionMessages.qbittorrent" :class="connectionMessages.qbittorrent.ok ? 'success-message' : 'error-message'" role="status">{{ connectionMessages.qbittorrent.message }}</p>
      </section>
    </div>
    </section>

    <section class="card settings-section">
      <div class="card-heading"><div><h3 id="settings-section-scheduling" tabindex="-1">下载调度</h3><p class="muted">{{ android ? '最多同时下载 3 个直链文件，限速用于新建任务，0 为不限速。请保持应用在前台；系统结束应用后可重新打开并继续。' : '内置 aria2 的并发和单任务限速会在任务刷新时同步。qBittorrent 已有任务的限速请在其客户端调整。' }}</p></div></div>
      <div class="scheduling-settings" :class="{ 'desktop-http-settings': !android }">
        <div>
          <label>最大并发任务数<input id="settings-maxConcurrentDownloads" v-model.number="settings.maxConcurrentDownloads" type="number" min="1" :max="android ? 3 : 20" required :aria-invalid="invalidField === 'maxConcurrentDownloads' ? 'true' : undefined" :aria-describedby="invalidField === 'maxConcurrentDownloads' ? 'settings-field-error' : undefined" /></label>
          <p v-if="invalidField === 'maxConcurrentDownloads'" id="settings-field-error" class="error-message field-error" role="alert">{{ error }}</p>
        </div>
        <div v-if="!android">
          <label>每文件 HTTP 连接数<input id="settings-httpConnectionsPerServer" v-model.number="settings.httpConnectionsPerServer" type="number" min="1" max="8" required :aria-invalid="invalidField === 'httpConnectionsPerServer' ? 'true' : undefined" :aria-describedby="invalidField === 'httpConnectionsPerServer' ? 'settings-field-error' : undefined" /></label>
          <p v-if="invalidField === 'httpConnectionsPerServer'" id="settings-field-error" class="error-message field-error" role="alert">{{ error }}</p>
        </div>
        <div>
          <label>单任务限速（KiB/s，0 为不限速）<input id="settings-speedLimitKib" v-model.number="speedLimitKib" type="number" min="0" max="1048576" required :aria-invalid="invalidField === 'speedLimitKib' ? 'true' : undefined" :aria-describedby="invalidField === 'speedLimitKib' ? 'settings-field-error' : undefined" /></label>
          <p v-if="invalidField === 'speedLimitKib'" id="settings-field-error" class="error-message field-error" role="alert">{{ error }}</p>
        </div>
        <div>
          <label>状态刷新间隔（毫秒）<input id="settings-pollIntervalMs" v-model.number="settings.pollIntervalMs" type="number" min="1000" max="60000" required :aria-invalid="invalidField === 'pollIntervalMs' ? 'true' : undefined" :aria-describedby="invalidField === 'pollIntervalMs' ? 'settings-field-error' : undefined" /></label>
          <p v-if="invalidField === 'pollIntervalMs'" id="settings-field-error" class="error-message field-error" role="alert">{{ error }}</p>
        </div>
      </div>
      <p v-if="!android" class="hint">HTTP 连接数用于之后开始或重新添加的直链任务；已有任务不会为此重新启动。实际连接数取决于文件大小和服务器的 Range 支持。连接限速可能受益于多连接，若出现限流或变慢，可降低此值。</p>
      <label v-if="!android" class="auto-rename-option"><input v-model="settings.autoRenameDownloads" type="checkbox" /><span>下载完成后自动命名</span></label>
      <p v-if="!android" class="hint">aria2 单文件完成后，按关联作品、可靠集数和原扩展名在当前目录改名；重名不覆盖。多文件请在下载中心逐项预览；qBittorrent 请在其客户端改名以保留做种。</p>
    </section>
    </form>
    <section class="settings-data settings-section" aria-labelledby="settings-section-data">
    <div class="settings-section-heading"><h3 id="settings-section-data" tabindex="-1">本地资料</h3></div>
    <SourceBindingManager />
    <LocalBackupPanel
      name="完整资料" qualify-text-labels merge-existing
      description="一次导出收藏和进度、显示名称、来源绑定、追更记录、可校验的阅读位置以及书签笔记。恢复预览按项目显示新增、保留和冲突。阅读位置按已登记文件的内容校验恢复。媒体文件、来源凭据和下载任务需单独保管。"
      file-name="acgn-hub-profile-backup.json" :max-bytes="profileBackupMaxBytes"
      :export-backup="profileBackup.exportBackup" :preview-backup="profileBackup.previewBackup" :import-backup="profileBackup.importBackup"
    />
    <LocalBackupPanel
      name="显示名称"
      description="迁移手动设置的名称。来源作品需在目标设备配置同一目录，备份只记录目录指纹和作品编号。导入时保留本机已有的选择。"
      file-name="acgn-hub-display-names.json" :max-bytes="displayNameBackupMaxBytes"
      :export-backup="mediaTitles.exportBackup" :preview-backup="mediaTitles.previewBackup" :import-backup="mediaTitles.importBackup"
    />
    <LocalBackupPanel
      name="来源绑定" qualify-text-labels
      description="迁移手动确认的来源作品。目标设备需配置同一目录地址，导入时保留本机已有绑定。备份包含目录地址和作品 ID。"
      file-name="acgn-hub-confirmed-source-works.json" :max-bytes="confirmedSourceBackupMaxBytes"
      :export-backup="confirmedWorks.exportBackup" :preview-backup="previewConfirmedWorks" :import-backup="confirmedWorks.importBackup"
    />
    <LocalBackupPanel
      name="追更记录" qualify-text-labels merge-existing
      description="恢复已检查的章节、分卷和未读状态。请先在目标设备配置同一来源并恢复作品绑定。导入时保留本机已有的已读和未读状态。"
      file-name="acgn-hub-work-updates.json" :max-bytes="workUpdateBackupMaxBytes"
      :export-backup="exportWorkUpdates" :preview-backup="previewWorkUpdates" :import-backup="importWorkUpdates"
    />
    <details class="card legal-notices"><summary>关于与第三方组件声明</summary><pre>{{ licenseText }}</pre></details>
    </section>
    <div class="settings-savebar">
      <p v-if="error && !invalidField" class="error-message" role="alert">{{ error }}</p>
      <p v-else-if="saved" class="success-message" role="status">{{ saved }}</p>
      <p v-else-if="dirty" class="settings-dirty" role="status"><span aria-hidden="true"></span>有未保存的修改</p>
      <div class="settings-save-actions">
        <button class="ghost-button" type="button" @click="restoreSaved">恢复已保存</button>
        <button class="primary-button" type="submit" form="settings-form">保存设置</button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.settings-page {
  --settings-nav-top: 0px;
  --settings-scroll-margin: calc(var(--settings-nav-top) + 62px);
  --settings-muted: var(--text-muted);
  --settings-accent: var(--accent-deep);
  max-width: 1100px;
  margin-inline: auto;
}
.settings-heading { margin-bottom: 18px; }
.settings-heading h1 { margin: 0 0 5px; font-size: clamp(25px, 3vw, 34px); }
.settings-heading p { margin: 0; color: var(--settings-muted); }
.settings-section-nav {
  position: sticky;
  z-index: 4;
  top: var(--settings-nav-top);
  display: grid;
  grid-template-columns: repeat(5, minmax(0, 1fr));
  gap: 3px;
  width: min(100%, 480px);
  margin-bottom: 18px;
  padding: 4px;
  border: 1px solid var(--border-strong);
  border-radius: 12px;
  background: var(--surface-solid);
  box-shadow: var(--shadow-card);
}
.settings-section-nav button {
  min-width: 0;
  min-height: 38px;
  padding: 5px;
  border: 0;
  border-radius: 8px;
  background: transparent;
  color: var(--settings-muted);
  white-space: nowrap;
  font-size: 14px;
}
.settings-section-nav button:hover { background: var(--surface-hover); }
.settings-section-nav button[aria-current="location"] { color: var(--accent-deep); background: var(--accent-soft); font-weight: 700; }
.settings-workspace, .settings-data { display: grid; gap: 20px; }
.settings-workspace { margin-bottom: 25px; }
.settings-page .card { margin: 0; min-width: 0; }
.settings-page :is(.muted, .hint) { color: var(--settings-muted); }
.settings-page .settings-appearance { margin-bottom: 20px; }
.settings-appearance fieldset { border: 0; padding: 0; margin: 0; min-width: 0; }
.settings-appearance legend { color: var(--settings-muted); font-size: 14px; margin-bottom: 8px; padding: 0; }
.appearance-options, .appearance-actions { display: flex; align-items: center; flex-wrap: wrap; gap: 7px; }
.appearance-options { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); max-width: 600px; gap: 12px; }
.appearance-options label {
  display: grid; grid-template-columns: auto 1fr; align-items: center; justify-items: start; gap: 8px; min-height: 44px;
  padding: 11px; border: 1px solid var(--border-strong); border-radius: 11px; background: var(--surface-2); cursor: pointer;
}
.theme-sample {
  grid-column: 1 / -1; grid-row: 1; width: 100%; overflow: hidden; height: 65px;
  position: relative; display: flex; gap: 4%; align-items: flex-end; padding: 8px 7% 7px 24%;
  background: linear-gradient(90deg, #ecebf6 17%, #faf9ff 17%); border-radius: 6px;
  border: 1px solid #86859e38;
}
.theme-sample.dark { background: linear-gradient(90deg, #242333 17%, #101016 17%); }
.theme-sample.system { background: linear-gradient(115deg, #ecebf6 15%, #faf9ff 15% 50%, #101016 50%); }
.theme-sample::before { content: ""; position: absolute; inset: 10% 7% 52% 24%; background: linear-gradient(95deg, #583d84, #bd96e4 63%, #f2b695); border-radius: 4px; }
.theme-sample i { flex: 1; height: 42%; border-radius: 3px; background: #a0a5dc; }
.theme-sample i:nth-child(2) { background: #e3a196; }
.theme-sample i:nth-child(3) { background: #8db7d9; }
@media (max-width: 560px) {
  .appearance-options { gap: 5px; }
  .appearance-options label { gap: 5px 3px; padding: 6px; font-size: 12px; }
  .theme-sample { height: 47px; }
}
@media (max-width: 365px) {
  .appearance-options label { display: flex; flex-direction: column; justify-content: center; }
  .theme-sample { order: -1; }
}
.appearance-options label:has(input:checked) { border-color: var(--accent); background: var(--accent-soft); color: var(--accent-deep); }
.appearance-options input { width: auto; padding: 0; margin: 0; accent-color: var(--accent-strong); }
.appearance-actions { margin-top: 12px; }
.appearance-actions p { margin: 0; }
.settings-section :is(h3[tabindex], input, select) { scroll-margin-top: var(--settings-scroll-margin); }
.settings-section h3[tabindex]:focus-visible { outline-color: var(--settings-accent); }
.settings-section-heading { display: flex; align-items: baseline; justify-content: space-between; gap: 12px; margin: 0 2px 10px; }
.settings-section-heading h3 { font-size: 18px; margin: 0; }
.settings-section-heading a { white-space: nowrap; color: var(--settings-accent); }
.settings-data { gap: 8px; }
.settings-data .settings-section-heading { margin-bottom: 2px; }
.directory-settings { gap: 13px; }
.directory-field { display: grid; gap: 6px; }
.directory-field + .directory-field { padding-top: 12px; border-top: 1px solid var(--border); }
.directory-field label { font-weight: 650; }
.directory-field small { font-size: 12px; }
.field-error { margin: 0; font-size: 13px; }
.path-picker { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 8px; }
.settings-page .path-picker button { padding-inline: 10px; white-space: nowrap; }
.settings-workspace input[aria-invalid="true"] { border-color: var(--red); background: var(--error-bg); }
.engine-settings-grid { gap: 12px; grid-template-columns: repeat(2, minmax(0, 1fr)); }
.engine-card h4 { font-size: 17px; margin: 0; }
.portable-mode-note {
  border: 1px solid var(--border-strong);
  background: var(--surface-2);
  border-radius: 10px;
  padding: 12px;
  margin-bottom: 14px;
  color: var(--settings-accent);
  overflow-wrap: anywhere;
  font-size: 13px;
}
.portable-mode-note p { margin: 4px 0 0; line-height: 1.6; }
.auto-rename-option { display: flex; align-items: center; gap: 8px; margin-top: 16px; font-size: 14px; }
.auto-rename-option input { width: auto; accent-color: var(--settings-accent); }

.settings-savebar {
  position: sticky;
  bottom: 12px;
  z-index: 3;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: flex-end;
  gap: 6px 14px;
  margin-top: 14px;
  padding: 8px 10px;
  border: 1px solid var(--border-strong);
  border-radius: 12px;
  background: var(--surface-solid);
  box-shadow: var(--shadow-lift);
}
.settings-savebar p { flex: 1 1 11rem; min-width: 0; margin: 0; line-height: 1.4; font-size: 13px; }
.settings-dirty { color: var(--warning-text); }
.settings-dirty span { display: inline-block; width: 7px; height: 7px; margin-inline: 3px 6px; border-radius: 50%; background: var(--amber); vertical-align: 1px; }
.settings-save-actions { display: grid; grid-template-columns: repeat(2, max-content); gap: 7px; }
.settings-save-actions > button { min-height: 42px; padding: 6px 12px; white-space: nowrap; overflow-wrap: normal; }
.legal-notices summary { cursor: pointer; color: var(--settings-accent); font-size: 14px; }
.legal-notices pre { max-height: 320px; overflow: auto; white-space: pre-wrap; overflow-wrap: anywhere; line-height: 1.65; font-size: 12px; color: var(--settings-muted); user-select: text; }

@media (min-width: 1100px) {
  .scheduling-settings.desktop-http-settings { grid-template-columns: repeat(4, minmax(0, 1fr)); }
}
@media (max-width: 980px) {
  .engine-settings-grid { grid-template-columns: minmax(0, 1fr); }
}
@media (max-width: 700px), (max-width: 1000px) and (max-height: 500px) {
  .settings-page { --settings-nav-top: calc(65px + env(safe-area-inset-top, 0px)); }
  .settings-section-nav button { font-size: 13px; }
  .settings-savebar { bottom: calc(73px + env(safe-area-inset-bottom, 0px)); }
}
@media (max-width: 500px) {
  .settings-section-nav button { font-size: 12px; padding-inline: 2px; }
  .appearance-options label { padding-inline: 7px; }
  .settings-savebar p { flex-basis: 100%; }
  .settings-save-actions { flex: 1; grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .settings-savebar .settings-save-actions > button { min-width: 0; min-height: 44px; white-space: nowrap; padding-inline: 6px; font-size: 13px; }
}
@media (max-width: 1000px) and (max-height: 500px) {
  .settings-savebar { position: static; }
}
</style>
