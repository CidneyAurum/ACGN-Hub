import { computed, onMounted, onUnmounted, shallowRef, watch, type Ref } from "vue";
import { bookEditionFileKey, type BookEditionFile, type BookEditionGroup } from "@/domain/book-edition-matrix";
import { encodeLocalViewerResumeExpectation, LOCAL_VIEWER_PROGRESS_PREFIX } from "@/domain/local-viewer";
import { RECENT_READING_KEY, verifiedRecentReading, type collectRecentReading, type RecentReadingItem } from "@/domain/recent-reading";
import { useLocalDownloadStore } from "@/stores/local-download";
import { checkLocalMediaFiles } from "@/infrastructure/media/local-viewer-service";

export interface WorkBook {
  file: BookEditionFile;
  title: string;
  edition: string;
}

function readingKey(item: RecentReadingItem): string {
  return bookEditionFileKey({ ...item, status: "completed" });
}

export function workBookLink(book: WorkBook, resume?: RecentReadingItem) {
  const { collection, id, path } = book.file;
  return {
    path: "/viewer/" + collection + "/" + encodeURIComponent(id),
    query: {
      ...(collection === "engine" ? { file: path } : {}),
      ...(resume && readingKey(resume) === bookEditionFileKey(book.file)
        ? { resume: encodeLocalViewerResumeExpectation(path, resume) } : {}),
    },
  };
}

export function readingPosition(item: RecentReadingItem): string {
  if (item.kind === "comic") return "第 " + (Math.floor(item.position) + 1) + " 页";
  return [item.chapter, "已读 " + Math.round(item.position * 100) + "%"].filter(Boolean).join(" · ");
}

/** Only offer files owned by this work. A matching filename is insufficient for resuming. */
export function useWorkReading(
  groups: Readonly<Ref<BookEditionGroup[]>>,
  readings: (files: readonly BookEditionFile[]) => ReturnType<typeof collectRecentReading>,
) {
  const downloads = useLocalDownloadStore();
  const expectedFiles = computed(() => new Map(downloads.tasks.filter((task) => task.stage === "completed")
    .map((task) => [task.id, task.outputFingerprint])));
  const books = computed(() => groups.value.flatMap((group) => group.units.flatMap((unit) =>
    unit.files.filter((file) => file.status === "completed").map((file) => ({
      file, title: unit.title, edition: group.label,
    })))));
  const signature = computed(() => JSON.stringify(books.value.map(({ file }) =>
    [bookEditionFileKey(file), file.allowedRoot, file.collection === "local" ? expectedFiles.value.get(file.id) : undefined])));
  const available = shallowRef(new Set<string>());
  const recent = shallowRef<RecentReadingItem>();
  const offline = computed(() => books.value.filter(({ file }) => available.value.has(bookEditionFileKey(file))));
  const current = computed(() => {
    const position = recent.value;
    const match = position && offline.value.find(({ file }) => bookEditionFileKey(file) === readingKey(position));
    if (match) return { book: match, progress: position };
    if (offline.value.length) return { book: offline.value[0], progress: undefined };
  });

  let generation = 0;
  async function inspect(): Promise<void> {
    const request = ++generation;
    if (!books.value.length) {
      recent.value = undefined;
      available.value = new Set();
      return;
    }
    const files = books.value.map(({ file }) => file);
    const stamps = await checkLocalMediaFiles(files);
    if (generation !== request) return;
    const metadata = new Map(files.flatMap((file, i) => {
      const stamp = stamps?.[i];
      const expected = file.collection === "local" && expectedFiles.value.get(file.id);
      if (!stamp || (expected && (expected.sizeBytes !== stamp.sizeBytes || expected.modifiedAt !== stamp.modifiedAt))) return [];
      return [[bookEditionFileKey(file), stamp] as const];
    }));
    available.value = new Set(metadata.keys());
    recent.value = undefined;
    if (!metadata.size) return;
    try {
      const candidates = readings(files).filter((item) => {
        const stamp = metadata.get(bookEditionFileKey({ ...item, status: "completed" }));
        return stamp && item.positions.some((position) => position.sizeBytes === stamp.sizeBytes);
      });
      // Check the most recent entries first and never hash the entire shelf.
      for (let offset = 0; offset < candidates.length; offset += 3) {
        const batch = candidates.slice(offset, offset + 3);
        const hashes = await checkLocalMediaFiles(batch, true);
        if (generation !== request || !hashes) return;
        const [verified] = verifiedRecentReading(batch, hashes, 1);
        if (verified) { recent.value = verified; return; }
      }
    } catch { /* Offline books can be opened normally if history is unreadable. */ }
  }

  function onStorage(event: StorageEvent): void {
    if (!event.key || event.key === RECENT_READING_KEY || event.key.startsWith(LOCAL_VIEWER_PROGRESS_PREFIX)) void inspect();
  }
  watch(signature, () => {
    available.value = new Set();
    recent.value = undefined;
    void inspect();
  }, { immediate: true });
  onMounted(() => {
    window.addEventListener("focus", inspect);
    window.addEventListener("storage", onStorage);
  });
  onUnmounted(() => {
    generation++;
    window.removeEventListener("focus", inspect);
    window.removeEventListener("storage", onStorage);
  });
  return { offline, current };
}
