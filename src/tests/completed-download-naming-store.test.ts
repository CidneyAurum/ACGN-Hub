import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import { createPinia, setActivePinia } from "pinia";
import { useDownloadStore } from "@/stores/download";
import type { DownloadTask } from "@/domain/download";
import { LEGACY_VIEWER_PROGRESS_PREFIX, localViewerProgressKey } from "@/domain/local-viewer";
import { RECENT_READING_KEY } from "@/domain/recent-reading";

const readingOwner = { collection: "engine", id: "t" } as const;
const contentSha256 = "a".repeat(64);

const fixture = vi.hoisted(() => ({ rows: [] as DownloadTask[], renameFails: false, pendingRecovery: false,
  invoke: vi.fn(), engine: { id: "aria2", add: vi.fn(), pause: vi.fn(), resume: vi.fn(), cancel: vi.fn(), status: vi.fn() } }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: fixture.invoke }));
vi.mock("@/infrastructure/download/create-download-engine", () => ({ createDownloadEngine: () => fixture.engine }));
vi.mock("@/infrastructure/database/create-task-repository", () => ({ createTaskRepository: async () => ({
  list: async () => structuredClone(fixture.rows),
  findById: async (id: string) => structuredClone(fixture.rows.find((row) => row.id === id)),
  update: async (task: DownloadTask) => { fixture.rows = fixture.rows.map((row) => row.id === task.id ? structuredClone(task) : row); },
  insert: async (task: DownloadTask) => { fixture.rows.push(structuredClone(task)); }, remove: vi.fn(),
}) }));
vi.mock("@/infrastructure/library/create-media-library-repository", () => ({ createMediaLibraryRepository: async () => ({
  list: async () => [{ id: "m", type: "anime", title: "测试中文番剧", aliases: [], externalIds: [], metadata: {} }],
}) }));
vi.mock("@/infrastructure/database/create-resource-repository", () => ({ createResourceRepository: async () => ({
  findById: async () => undefined,
}) }));
vi.mock("@/application/download-events", () => ({ emitDownloadCompleted: vi.fn() }));

function task(state: DownloadTask["state"] = "completed"): DownloadTask {
  return { id: "t", engineId: "aria2", engineTaskId: "0123456789abcdef", engineEndpoint: "http://127.0.0.1:16800/jsonrpc", sourceUrl: "https://example.org/episode.torrent",
    protocol: "torrent", directory: "D:\\Incoming", filename: "[Group] English Title [01].mp4", mediaId: "m",
    state, totalBytes: 100, completedBytes: state === "completed" ? 100 : 50, speedBytesPerSecond: 0,
    files: ["D:\\Incoming\\[Group] English Title [01].mp4"], dedupeKey: "torrent:one", createdAt: "2026-01-01", updatedAt: "2026-01-01" };
}

beforeEach(() => {
  setActivePinia(createPinia());
  const values = new Map<string, string>();
  vi.stubGlobal("localStorage", { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => values.set(key, value) });
  vi.stubGlobal("window", { __TAURI_INTERNALS__: {} });
  fixture.rows = [task()]; fixture.renameFails = false; fixture.pendingRecovery = false;
  fixture.invoke.mockReset().mockImplementation(async (command: string, input: { taskId?: string; sourcePath?: string; newFileName?: string }) => {
    if (command === "recover_completed_download_renames") return { recovered: 0, pending: fixture.pendingRecovery ? 1 : 0, messages: fixture.pendingRecovery ? ["请恢复原文件位置"] : [] };
    if (command === "recover_organized_downloads") return { recovered: [], pending: 0, messages: [] };
    if (command === "list_organized_reading_handoffs") return [];
    if (command === "ack_organized_reading_handoff") return;
    if (command !== "rename_completed_download") throw new Error("Unexpected native command: " + command);
    if (fixture.renameFails) throw new Error("目标文件已存在，未覆盖");
    fixture.rows = fixture.rows.map((row) => row.id !== input.taskId ? row : ({ ...row, filename: input.newFileName,
      files: ["D:\\Incoming\\" + input.newFileName], naming: { status: "renamed", originalFileName: row.filename, originalPath: input.sourcePath,
        currentFileName: input.newFileName, renamedAt: "2026-01-02" } }));
    return { status: "renamed" };
  });
  fixture.engine.status.mockReset();
});
afterEach(() => vi.unstubAllGlobals());

describe("completed download naming integration", () => {
  it("names older completed files once during initialization and reloads native-updated paths", async () => {
    const store = useDownloadStore(); await store.initialize();
    await vi.waitFor(() => expect(store.tasks[0].naming?.status).toBe("renamed"));
    expect(store.tasks[0]).toMatchObject({ state: "completed", filename: "测试中文番剧 - 第01话.mp4", files: ["D:\\Incoming\\测试中文番剧 - 第01话.mp4"] });
    expect(fixture.invoke.mock.calls.filter(([command]) => command === "rename_completed_download")).toHaveLength(1);
    await store.initialize();
    expect(fixture.invoke.mock.calls.filter(([command]) => command === "rename_completed_download")).toHaveLength(1);
  });
  it("waits for the engine's completion before renaming a new file", async () => {
    fixture.rows = [task("downloading")];
    const store = useDownloadStore(); await store.initialize();
    expect(fixture.invoke.mock.calls.some(([command]) => command === "rename_completed_download")).toBe(false);
    fixture.engine.status.mockResolvedValue({ state: "completed", totalBytes: 100, completedBytes: 100, speedBytesPerSecond: 0, files: task().files });
    await store.refreshAll();
    await vi.waitFor(() => expect(store.tasks[0].naming?.status).toBe("renamed"));
    expect(store.tasks[0].completedBytes).toBe(100);
  });
  it("preserves original files and completed state when naming conflicts", async () => {
    fixture.renameFails = true;
    const original = task();
    const store = useDownloadStore(); await store.initialize();
    await vi.waitFor(() => expect(store.tasks[0].naming?.status).toBe("failed"));
    expect(store.tasks[0]).toMatchObject({ state: "completed", files: original.files, filename: original.filename, naming: { message: "目标文件已存在，未覆盖" } });
  });
  it("respects a disabled automatic setting while still allowing explicit naming", async () => {
    localStorage.setItem("acgn-hub.settings.v1", JSON.stringify({ autoRenameDownloads: false }));
    const store = useDownloadStore(); await store.initialize();
    expect(fixture.invoke.mock.calls.some(([command]) => command === "rename_completed_download")).toBe(false);
    const preview = await store.previewName(store.tasks[0]);
    await store.renameCompleted(store.tasks[0], preview.newFileName!, preview.filePath);
    expect(store.tasks[0].naming?.status).toBe("renamed");
  });
  it("rebinds the reading position before publishing the renamed book to the download store", async () => {
    localStorage.setItem("acgn-hub.settings.v1", JSON.stringify({ autoRenameDownloads: false }));
    const source = "D:\\Incoming\\old.cbz";
    const destination = "D:\\Incoming\\新名称.cbz";
    const before = { sizeBytes: 320, modifiedAt: "1750000000000000000", contentSha256 };
    const after = { ...before, modifiedAt: "1750000001000000000" };
    const positionKey = localViewerProgressKey(source, { kind: "comic", ...before }, readingOwner);
    localStorage.setItem(positionKey, "2");
    const entry = { collection: "engine", id: "t", path: source, kind: "comic", readAt: 5, ...before };
    localStorage.setItem(RECENT_READING_KEY, JSON.stringify([entry]));
    fixture.rows = [{ ...task(), files: [source] }];
    const native = fixture.invoke.getMockImplementation()!;
    fixture.invoke.mockImplementation(async (command, input) => {
      const result = await native(command, input);
      return command === "rename_completed_download" ? {
        status: "renamed", destinationPath: destination, readingFingerprint: { before, after },
      } : result;
    });

    const store = useDownloadStore();
    await store.initialize();
    await store.renameCompleted(store.tasks[0], "新名称.cbz", source);
    expect(store.tasks[0].files).toEqual([destination]);
    expect(localStorage.getItem(positionKey)).toBe("2");
    expect(localStorage.getItem(localViewerProgressKey(destination, { kind: "comic", ...after }, readingOwner))).toBe("2");
    expect(JSON.parse(localStorage.getItem(RECENT_READING_KEY)!)).toEqual([{ ...entry, path: destination, ...after }, entry]);
  });

  it("restores a journaled organized file and its reading position before the first task list", async () => {
    localStorage.setItem("acgn-hub.settings.v1", JSON.stringify({ autoRenameDownloads: false }));
    const sourcePath = "D:\\Incoming\\old.cbz";
    const destinationPath = "D:\\Library\\Manga\\old.cbz";
    const readingFingerprint = { before: { sizeBytes: 456, modifiedAt: "1750000000000000000", contentSha256 }, after: { sizeBytes: 456, modifiedAt: "1750000001000000000", contentSha256 } };
    const destinationKey = localViewerProgressKey(destinationPath, { kind: "comic", ...readingFingerprint.after }, readingOwner);
    localStorage.setItem(localViewerProgressKey(sourcePath, { kind: "comic", ...readingFingerprint.before }, readingOwner), "1");
    fixture.rows = [{ ...task(), files: [sourcePath] }];
    const native = fixture.invoke.getMockImplementation()!;
    const receipt = { id: "ab".repeat(16), taskId: "t", sourcePath, destinationPath, readingFingerprint };
    fixture.invoke.mockImplementation(async (command, input) => {
      if (command === "list_organized_reading_handoffs") return [receipt];
      if (command === "ack_organized_reading_handoff") {
        expect(input).toEqual({ handoffId: receipt.id });
        expect(localStorage.getItem(destinationKey)).toBe("1");
        return;
      }
      if (command !== "recover_organized_downloads") return native(command, input);
      fixture.rows[0].organizedOutputs = [{ sourcePath, destinationPath }];
      return { pending: 0, messages: [], recovered: [{ taskId: "t", sourcePath, destinationPath, readingFingerprint }] };
    });
    const store = useDownloadStore();
    await store.initialize();
    expect(store.tasks[0].organizedOutputs).toEqual([{ sourcePath, destinationPath }]);
    expect(localStorage.getItem(destinationKey)).toBe("1");
  });

  it("replays an already registered organized book across initialization and acknowledges only after a successful local write", async () => {
    localStorage.setItem("acgn-hub.settings.v1", JSON.stringify({ autoRenameDownloads: false }));
    const sourcePath = "D:\\Incoming\\old.cbz";
    const destinationPath = "D:\\Library\\Manga\\old.cbz";
    const before = { sizeBytes: 456, modifiedAt: "1750000000000000000", contentSha256 };
    const after = { ...before, modifiedAt: "1750000001000000000" };
    const targetKey = localViewerProgressKey(destinationPath, { kind: "comic", ...after }, readingOwner);
    localStorage.setItem(localViewerProgressKey(sourcePath, { kind: "comic", ...before }, readingOwner), "1");
    const originalStorage = localStorage;
    let writeBlocked = true;
    vi.stubGlobal("localStorage", { ...originalStorage, setItem(key: string, value: string) {
      if (key === targetKey && writeBlocked) throw new Error("Progress storage unavailable");
      originalStorage.setItem(key, value);
    } });
    fixture.rows = [{ ...task(), files: [sourcePath], organizedOutputs: [{ sourcePath, destinationPath }] }];
    const receipt = { id: "cd".repeat(16), taskId: "t", sourcePath, destinationPath, readingFingerprint: { before, after } };
    const native = fixture.invoke.getMockImplementation()!;
    let outstanding = true;
    fixture.invoke.mockImplementation(async (command, input) => {
      if (command === "list_organized_reading_handoffs") return outstanding ? [receipt] : [];
      if (command === "ack_organized_reading_handoff") {
        expect(input).toEqual({ handoffId: receipt.id });
        expect(localStorage.getItem(targetKey)).toBe("1");
        outstanding = false;
        return;
      }
      return native(command, input);
    });
    const failed = useDownloadStore();
    await failed.initialize();
    expect(failed.organizedReadingPending).toBe(true);
    expect(localStorage.getItem(targetKey)).toBeNull();
    expect(outstanding).toBe(true);
    writeBlocked = false;
    setActivePinia(createPinia());
    const reopened = useDownloadStore();
    await reopened.initialize();
    expect(reopened.organizedReadingPending).toBe(false);
    expect(reopened.tasks[0].organizedOutputs).toEqual([{ sourcePath, destinationPath }]);
    expect(localStorage.getItem(targetKey)).toBe("1");
    await reopened.recoverOrganizedDownloads();
    expect(fixture.invoke.mock.calls.filter(([command]) => command === "ack_organized_reading_handoff")).toHaveLength(1);
  });

  it.each(["changed content", "no content hash"])("acknowledges a recovered move with %s without carrying reading progress", async (testCase) => {
    localStorage.setItem("acgn-hub.settings.v1", JSON.stringify({ autoRenameDownloads: false }));
    const sourcePath = "D:\\Incoming\\old.cbz";
    const destinationPath = "D:\\Library\\Manga\\old.cbz";
    const metadata = { sizeBytes: 456, modifiedAt: "1750000000000000000" };
    const before = { ...metadata, contentSha256 };
    const after = { ...metadata, contentSha256: "b".repeat(64) };
    const originalKey = localViewerProgressKey(sourcePath, { kind: "comic", ...before }, readingOwner);
    const legacyKey = LEGACY_VIEWER_PROGRESS_PREFIX + JSON.stringify([sourcePath, "comic", metadata.sizeBytes, metadata.modifiedAt, readingOwner.collection, readingOwner.id]);
    localStorage.setItem(originalKey, "1");
    localStorage.setItem(legacyKey, "2");
    fixture.rows = [{ ...task(), files: [sourcePath], organizedOutputs: [{ sourcePath, destinationPath }] }];
    const receipt = { id: "ef".repeat(16), taskId: "t", sourcePath, destinationPath,
      readingFingerprint: testCase === "changed content" ? { before, after } : { before: metadata, after: metadata } };
    const native = fixture.invoke.getMockImplementation()!;
    fixture.invoke.mockImplementation(async (command, input) => {
      if (command === "list_organized_reading_handoffs") return [receipt];
      return native(command, input);
    });

    const store = useDownloadStore();
    await store.initialize();
    expect(store.organizedReadingPending).toBe(false);
    expect(store.tasks[0].organizedOutputs).toEqual([{ sourcePath, destinationPath }]);
    expect(fixture.invoke).toHaveBeenCalledWith("ack_organized_reading_handoff", { handoffId: receipt.id });
    expect(localStorage.getItem(originalKey)).toBe("1");
    expect(localStorage.getItem(legacyKey)).toBe("2");
    for (const identity of [before, after]) {
      expect(localStorage.getItem(localViewerProgressKey(destinationPath, { kind: "comic", ...identity }, readingOwner))).toBeNull();
    }
  });

  it("refreshes the affected task on an explicit recovery retry", async () => {
    localStorage.setItem("acgn-hub.settings.v1", JSON.stringify({ autoRenameDownloads: false }));
    const sourcePath = "D:\\Incoming\\old.cbz";
    const destinationPath = "D:\\Library\\Manga\\old.cbz";
    fixture.rows = [{ ...task(), files: [sourcePath] }];
    const native = fixture.invoke.getMockImplementation()!;
    let pending = true;
    fixture.invoke.mockImplementation(async (command, input) => {
      if (command !== "recover_organized_downloads") return native(command, input);
      if (pending) return { pending: 1, messages: ["目标内容需要确认"], recovered: [] };
      fixture.rows[0].organizedOutputs = [{ sourcePath, destinationPath }];
      return { pending: 0, messages: [], recovered: [{ taskId: "t", sourcePath, destinationPath }] };
    });
    const store = useDownloadStore();
    await store.initialize();
    expect(store.organizationRecoveryMessage).toBe("目标内容需要确认");
    expect(store.tasks[0].organizedOutputs).toBeUndefined();
    pending = false;
    await store.recoverOrganizedDownloads();
    expect(store.organizationRecoveryMessage).toBe("");
    expect(store.tasks[0].organizedOutputs).toEqual([{ sourcePath, destinationPath }]);
  });
  it("does not start automatic or explicit renaming over an unresolved recovery", async () => {
    fixture.pendingRecovery = true;
    const store = useDownloadStore(); await store.initialize();
    expect(store.namingRecoveryMessage).toBe("请恢复原文件位置");
    await expect(store.renameCompleted(store.tasks[0], "测试中文番剧 - 第01话.mp4")).rejects.toThrow("请恢复");
    expect(fixture.invoke.mock.calls.some(([command]) => command === "rename_completed_download")).toBe(false);
  });
  it("does not invalidate the native recovery snapshot after a rollback cannot finish", async () => {
    fixture.renameFails = true;
    const implementation = fixture.invoke.getMockImplementation()!;
    fixture.invoke.mockImplementation(async (command, input) => {
      if (command === "rename_completed_download") fixture.pendingRecovery = true;
      return implementation(command, input);
    });
    const original = structuredClone(fixture.rows[0]);
    const store = useDownloadStore(); await store.initialize();
    await vi.waitFor(() => expect(store.namingRecoveryMessage).toBe("请恢复原文件位置"));
    expect(fixture.rows[0]).toEqual(original);
    expect(store.tasks[0].state).toBe("completed");
    expect(store.tasks[0].naming).toBeUndefined();
  });
});
