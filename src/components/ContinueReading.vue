<script setup lang="ts">
import { onMounted, onUnmounted, ref, watch } from "vue";
import { RouterLink } from "vue-router";
import { encodeLocalViewerResumeExpectation, LOCAL_VIEWER_PROGRESS_PREFIX, type LocalFileFingerprint } from "@/domain/local-viewer";
import { collectRecentReading, RECENT_READING_KEY, RECENT_READING_LIMIT, verifiedRecentReading, type RecentReadingItem } from "@/domain/recent-reading";
import { checkLocalMediaFiles } from "@/infrastructure/media/local-viewer-service";
import { loadSettings, SETTINGS_CHANGED_EVENT } from "@/shared/settings";
import { useDownloadStore } from "@/stores/download";
import { useLocalDownloadStore } from "@/stores/local-download";
import { useMediaLibraryStore } from "@/stores/media-library";
import { useMediaTitlesStore } from "@/stores/media-titles";

const downloads = useDownloadStore();
const localDownloads = useLocalDownloadStore();
const library = useMediaLibraryStore();
const titles = useMediaTitlesStore();
const items = ref<RecentReadingItem[]>([]);
let refreshId = 0;

async function refresh(): Promise<void> {
  const request = ++refreshId;
  try {
    const settings = loadSettings();
    const candidates = collectRecentReading({
      storage: localStorage,
      localTasks: localDownloads.tasks,
      engineTasks: downloads.tasks,
      ownedLocalOutput: localDownloads.ownedOutputPath,
      configuredRoots: [settings.libraryDirectory, settings.incomingDirectory, settings.downloadDirectory].filter(Boolean),
    });
    if (!candidates.length) { items.value = []; return; }
    const metadata = await checkLocalMediaFiles(candidates);
    if (request !== refreshId) return;
    const plausible = candidates.filter((candidate, index) => {
      const file = metadata?.[index];
      return file && candidate.positions.some((position) => position.sizeBytes === file.sizeBytes && position.modifiedAt === file.modifiedAt);
    });
    const fingerprints: Array<LocalFileFingerprint | null> = [];
    let verified: RecentReadingItem[] = [];
    // Avoid hashing the entire history on every visit to Home. A resume click
    // checks the selected file's content again in its newly opened session.
    for (let index = 0; index < plausible.length && verified.length < RECENT_READING_LIMIT; index += RECENT_READING_LIMIT) {
      const batch = plausible.slice(index, index + RECENT_READING_LIMIT);
      const checked = await checkLocalMediaFiles(batch, true);
      if (request !== refreshId) return;
      fingerprints.push(...(checked ?? batch.map(() => null)));
      verified = verifiedRecentReading(plausible.slice(0, fingerprints.length), fingerprints);
    }
    items.value = verified;
  } catch {
    if (request === refreshId) items.value = [];
  }
}

function onStorage(event: StorageEvent): void {
  if (event.storageArea !== localStorage) return;
  const positionAddedOrRemoved = event.key?.startsWith(LOCAL_VIEWER_PROGRESS_PREFIX) && (event.oldValue === null || event.newValue === null);
  if (positionAddedOrRemoved || event.key === RECENT_READING_KEY || event.key === null) void refresh();
}

onMounted(() => {
  localDownloads.initialize();
  void refresh();
  window.addEventListener("focus", refresh);
  window.addEventListener("storage", onStorage);
  window.addEventListener(SETTINGS_CHANGED_EVENT, refresh);
});
onUnmounted(() => {
  refreshId++;
  window.removeEventListener("focus", refresh);
  window.removeEventListener("storage", onStorage);
  window.removeEventListener(SETTINGS_CHANGED_EVENT, refresh);
});

watch(() => JSON.stringify([
  downloads.organizedReadingRevision,
  localDownloads.tasks.filter(({ stage }) => stage === "completed")
    .map(({ id, outputPath, directory, reading, title }) => [id, localDownloads.ownedOutputPath(id), outputPath, directory, reading, title]),
  downloads.tasks.filter(({ state }) => state === "completed")
    .map(({ id, directory, files, finalPath, organizedOutputs, mediaId }) => [id, directory, files, finalPath, organizedOutputs, mediaId]),
]), refresh);

function displayName(item: RecentReadingItem): string {
  if (item.sourceDisplayName || item.mediaId?.startsWith("source:")) {
    return titles.displayTitleForId(item.mediaId, item.title, item.sourceDisplayName);
  }
  const media = library.items.find(({ id }) => id === item.mediaId);
  return media ? titles.displayTitle(media) : titles.displayTitleForId(item.mediaId, item.title);
}

function detail(item: RecentReadingItem): string {
  const position = item.kind === "comic" ? `第 ${Math.floor(item.position) + 1} 页` : item.chapter || `已读 ${Math.round(item.position * 100)}%`;
  return [item.unitTitle, position].filter(Boolean).join(" · ");
}

function location(item: RecentReadingItem) {
  return {
    path: `/viewer/${item.collection}/${encodeURIComponent(item.id)}`,
    query: {
      ...(item.collection === "engine" ? { file: item.path } : {}),
      resume: encodeLocalViewerResumeExpectation(item.path, item),
    },
  };
}
</script>

<template>
  <section v-if="items.length" class="continue-reading card" aria-labelledby="continue-reading-title">
    <header>
      <h2 id="continue-reading-title">继续阅读</h2>
      <RouterLink to="/downloads">查看下载</RouterLink>
    </header>
    <ul>
      <li v-for="item in items" :key="item.path">
        <RouterLink class="reading-link" :to="location(item)" :aria-label="`继续阅读 ${displayName(item)}，${detail(item)}`">
          <span class="reading-format">{{ item.kind === 'comic' ? '漫画' : '小说' }}</span>
          <span class="reading-details"><strong>{{ displayName(item) }}</strong><small>{{ detail(item) }}</small></span>
          <span aria-hidden="true">→</span>
        </RouterLink>
      </li>
    </ul>
  </section>
</template>

<style scoped>
.continue-reading { padding: 18px; margin-bottom: 24px; }
.continue-reading header { display: flex; align-items: center; justify-content: space-between; gap: 12px; margin-bottom: 14px; }
.continue-reading h2 { margin: 0; font-size: 1.15rem; }
.continue-reading header > a { font-size: .82rem; color: var(--accent, #674b83); white-space: nowrap; }
.continue-reading ul { padding: 0; margin: 0; list-style: none; display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 245px), 1fr)); gap: 8px; }
.reading-link { min-width: 0; min-height: 60px; height: 100%; display: flex; align-items: center; gap: 10px; padding: 10px 12px; border: 1px solid var(--border, #e9e2ee); border-radius: 9px; color: inherit; text-decoration: none; }
.reading-link:is(:hover, :focus-visible) { border-color: var(--accent, #674b83); }
.reading-format { color: var(--accent, #674b83); font-size: .8rem; white-space: nowrap; }
.reading-details { flex: 1; min-width: 0; display: grid; gap: 4px; }
.reading-details > * { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.reading-details small { color: var(--muted, #675b75); }
</style>
