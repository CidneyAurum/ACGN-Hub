import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createPinia, setActivePinia } from "pinia";
import { localViewerProgressKey, type LocalFileMetadata } from "@/domain/local-viewer";
import { bookDraft, bookProbeTarget, matchBookRepairs } from "@/domain/local-book-library";
import { rememberRecentReading, RECENT_READING_KEY } from "@/domain/recent-reading";
import { planPortableStorageRelocation } from "@/shared/portable-profile";
import { useLocalDownloadStore } from "@/stores/local-download";

const { invokeMock, checkFilesMock } = vi.hoisted(() => ({ invokeMock: vi.fn(), checkFilesMock: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: invokeMock }));
vi.mock("@/infrastructure/media/local-viewer-service", () => ({ checkLocalMediaFiles: checkFilesMock }));

function memoryStorage() {
  const values = new Map<string, string>();
  return {
    get length() { return values.size; }, key: (index: number) => [...values.keys()][index] ?? null,
    getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => { values.set(key, value); },
    removeItem: (key: string) => { values.delete(key); },
  };
}

const input = { kind: "manga" as const, title: "测试漫画", sourceName: "测试来源", directory: "C:\\Books", outputPath: "C:\\Books\\chapter.cbz" };
const fingerprint = { sizeBytes: 125, modifiedAt: "1796112000000000000" };
const readerFingerprint = { ...fingerprint, contentSha256: "ab".repeat(32) };
const importedPath = "E:\\藏书\\海岸 - 第 2 卷.txt";
const originalBook = { ...bookProbeTarget(importedPath)!, fingerprint: readerFingerprint };

function delayFingerprint() {
  let resolve!: (result: LocalFileMetadata[]) => void;
  const pending = new Promise<LocalFileMetadata[]>((done) => { resolve = done; });
  checkFilesMock.mockReturnValueOnce(pending);
  return async (value: LocalFileMetadata = fingerprint) => { resolve([value]); await pending; };
}

describe("local download ownership and cancellation", () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    vi.stubGlobal("localStorage", memoryStorage());
    vi.stubGlobal("window", { __TAURI_INTERNALS__: {} });
    invokeMock.mockReset().mockResolvedValue(undefined);
    checkFilesMock.mockReset().mockResolvedValue(undefined);
  });
  afterEach(() => vi.unstubAllGlobals());

  it("registers an imported book with reviewed edition and volume but never grants file deletion", async () => {
    const store = useLocalDownloadStore();
    const draft = { ...bookDraft(originalBook), edition: "重译", mediaId: "bangumi:7" };
    expect(draft).toMatchObject({ title: "海岸", unitNumber: 2 });
    checkFilesMock.mockResolvedValueOnce([readerFingerprint]);
    const [id] = await store.importBooks([draft]);
    expect(checkFilesMock).toHaveBeenCalledExactlyOnceWith([draft], true);
    expect(store.tasks[0]).toMatchObject({
      id, stage: "completed", title: "海岸 · 第 2 卷", libraryReference: "imported",
      reading: { mediaId: "bangumi:7", seriesTitle: "海岸", unitNumber: 2, bookEdition: expect.any(String) },
    });
    expect(store.tasks[0].cleanupPaths).toBeUndefined();
    const restored = useLocalDownloadStore(createPinia());
    restored.initialize();
    expect(restored.ownedOutputPath(id)).toBe(originalBook.path);
    await restored.remove(restored.tasks[0], true);
    expect(invokeMock).not.toHaveBeenCalled();
  });

  it("refuses changed or duplicate bytes at a new path without partially accepting a batch", async () => {
    const store = useLocalDownloadStore();
    const draft = bookDraft(originalBook);
    const duplicate = bookDraft({ ...bookProbeTarget("D:\\其它书架\\另一个名称.txt")!, fingerprint: readerFingerprint });
    checkFilesMock.mockResolvedValueOnce([readerFingerprint, { ...readerFingerprint, contentSha256: "cd".repeat(32) }]);
    await expect(store.importBooks([draft, duplicate])).rejects.toThrow("变更");
    expect(store.tasks).toEqual([]);
    checkFilesMock.mockResolvedValueOnce([readerFingerprint, readerFingerprint]);
    await expect(store.importBooks([draft, duplicate])).rejects.toThrow("重复");
    expect(store.tasks).toEqual([]);
  });

  it("relinks only after rechecking both paths and keeps the local task and its exact paragraph", async () => {
    const store = useLocalDownloadStore();
    checkFilesMock.mockResolvedValueOnce([readerFingerprint]);
    const [id] = await store.importBooks([bookDraft(originalBook)]);
    const owner = { collection: "local", id } as const;
    const old = { ...readerFingerprint, kind: "text" as const };
    const position = JSON.stringify({ position: 0.6, anchor: { block: 61, offset: 0.25 } });
    const key = localViewerProgressKey(originalBook.path, old, owner);
    localStorage.setItem(key, position);
    rememberRecentReading(localStorage, { ...owner, ...old, path: originalBook.path, readAt: 12345, chapter: "第二章" });

    const destination = { ...bookProbeTarget("F:\\搬迁\\重新命名.txt")!, fingerprint: { ...readerFingerprint, modifiedAt: "1856112000000000000" } };
    const proposal = { taskId: id, title: "海岸", path: originalBook.path, before: readerFingerprint, destination };
    const relocatedKey = localViewerProgressKey(destination.path, { ...old, ...destination.fingerprint }, owner);
    checkFilesMock.mockResolvedValueOnce([fingerprint]).mockResolvedValueOnce([destination.fingerprint]);
    await expect(store.relinkBooks([proposal])).rejects.toThrow("重新出现");
    checkFilesMock.mockResolvedValueOnce([null]).mockResolvedValueOnce([{ ...destination.fingerprint, contentSha256: "cd".repeat(32) }]);
    await expect(store.relinkBooks([proposal])).rejects.toThrow("内容变化");
    expect(store.ownedOutputPath(id)).toBe(originalBook.path);
    expect(localStorage.getItem(relocatedKey)).toBeNull();

    checkFilesMock.mockResolvedValueOnce([null]).mockResolvedValueOnce([destination.fingerprint]);
    await store.relinkBooks([proposal]);
    expect(store.ownedOutputPath(id)).toBe(destination.path);
    expect(localStorage.getItem(relocatedKey)).toBe(position);
    expect(localStorage.getItem(key)).toBe(position);
    expect(JSON.parse(localStorage.getItem(RECENT_READING_KEY)!)[0]).toMatchObject({ ...owner, path: destination.path, chapter: "第二章" });
  });

  it("finds no automatic relink when identical files or old claims make the match ambiguous", () => {
    const request = { taskId: "original", title: "海岸", path: originalBook.path, before: readerFingerprint };
    const first = { ...bookProbeTarget("F:\\目录\\第一份.txt")!, fingerprint: readerFingerprint };
    const second = { ...bookProbeTarget("F:\\目录\\第二份.txt")!, fingerprint: readerFingerprint };
    expect(matchBookRepairs([request], [first])).toEqual([{ ...request, destination: first }]);
    expect(matchBookRepairs([request], [first, second])).toEqual([]);
    expect(matchBookRepairs([request, { ...request, taskId: "another-claim" }], [first])).toEqual([]);
  });

  it("keeps imported references readable after portable profile relocation and leaves external paths alone", async () => {
    const store = useLocalDownloadStore();
    const oldRoot = "E:\\便携\\Data";
    const newRoot = "G:\\新位置\\Data";
    const inside = bookDraft({ ...bookProbeTarget(oldRoot + "\\Files\\Library\\山丘.epub")!, fingerprint: {
      ...readerFingerprint, contentSha256: "cd".repeat(32),
    } });
    const external = bookDraft(originalBook);
    checkFilesMock.mockResolvedValueOnce([inside.fingerprint, external.fingerprint]);
    const [insideId, externalId] = await store.importBooks([inside, external]);
    for (const change of planPortableStorageRelocation(localStorage, oldRoot, newRoot)) localStorage.setItem(change.key, change.next);

    const restored = useLocalDownloadStore(createPinia());
    restored.initialize();
    expect(restored.ownedOutputPath(insideId)).toBe(newRoot + "\\Files\\Library\\山丘.epub");
    expect(restored.ownedOutputPath(externalId)).toBe(external.path);
    expect(restored.tasks.find(({ id }) => id === insideId)).toMatchObject({
      libraryReference: "imported", contentFingerprint: inside.fingerprint,
    });
  });

  it("persists series identity with generated chapters and restores it without altering older history", async () => {
    const store = useLocalDownloadStore();
    const reading = { mediaId: "source:copy:edition-new", seriesTitle: "安達與島村", unitTitle: "第60話", unitNumber: 60 };
    const id = store.create({ ...input, reading });
    await store.complete(id);
    setActivePinia(createPinia());
    const restored = useLocalDownloadStore();
    restored.initialize();
    expect(restored.tasks.find((task) => task.id === id)?.reading).toEqual(reading);
    expect(restored.ownedOutputPath(id)).toBe(input.outputPath);
    expect(invokeMock).not.toHaveBeenCalled();
  });

  it("commits completed output before recording valid file verification metadata", async () => {
    const finishCheck = delayFingerprint();
    const store = useLocalDownloadStore();
    const task = store.create(input);
    await expect(store.complete(task)).resolves.toBe(true);
    expect(checkFilesMock).toHaveBeenCalledExactlyOnceWith([{ path: input.outputPath, allowedRoot: input.directory }], true);
    expect(store.tasks[0].stage).toBe("completed");
    expect(store.tasks[0].outputFingerprint).toBeUndefined();

    await finishCheck(readerFingerprint);
    expect(store.tasks[0].outputFingerprint).toEqual(fingerprint);
    expect(store.tasks[0].contentFingerprint).toEqual(readerFingerprint);
    const restored = useLocalDownloadStore(createPinia());
    restored.initialize();
    expect(restored.tasks[0]).toMatchObject({ stage: "completed", outputFingerprint: fingerprint });
  });

  it("only permits an explicitly confirmed single comic copy, never a batch or claimed path", async () => {
    const store = useLocalDownloadStore();
    checkFilesMock.mockImplementation(async (targets: unknown[]) => targets.map(() => readerFingerprint));
    const book = bookDraft({ ...bookProbeTarget(input.outputPath)!, fingerprint: readerFingerprint });
    const copy = bookDraft({ ...bookProbeTarget("D:\\Other\\renamed.zip")!, fingerprint: readerFingerprint });
    await store.importBooks([book]);
    await expect(store.importBooks([copy])).rejects.toThrow("重复");
    await expect(store.importBooks([{ ...book, allowDuplicateComic: true }])).rejects.toThrow("重复");
    await expect(store.importBooks([{ ...copy, allowDuplicateComic: true }, book])).rejects.toThrow("重复");
    await expect(store.importBooks([{ ...copy, allowDuplicateComic: true }])).resolves.toHaveLength(1);
    expect(store.tasks).toHaveLength(2);
  });

  it("ignores a result that arrives after a new writer reserves the same path", async () => {
    const finishOldCheck = delayFingerprint();
    const store = useLocalDownloadStore();
    const old = store.create(input);
    await store.complete(old);
    const newer = store.create({ ...input, outputPath: "c:/books/CHAPTER.cbz" });
    await store.fail(newer, "writer did not publish an output");
    expect(store.ownedOutputPath(old)).toBe(input.outputPath);

    await finishOldCheck();
    expect(store.tasks.every((task) => task.outputFingerprint === undefined)).toBe(true);
  });

  it("does not reintroduce a record removed in the background of file verification", async () => {
    const finishCheck = delayFingerprint();
    const store = useLocalDownloadStore();
    await store.complete(store.create({ ...input, kind: "novel", outputPath: "C:\\Books\\chapter.txt" }));
    const key = "acgn-hub.local-download-tasks.v1";
    localStorage.setItem(key, "[]");
    await finishCheck();
    expect(localStorage.getItem(key)).toBe("[]");
    expect(store.tasks[0].outputFingerprint).toBeUndefined();
  });

  it("keeps a completed task usable if only storing the optional fingerprint fails", async () => {
    const finishCheck = delayFingerprint();
    const store = useLocalDownloadStore();
    const task = store.create(input);
    await expect(store.complete(task)).resolves.toBe(true);
    vi.spyOn(localStorage, "setItem").mockImplementationOnce(() => { throw new Error("quota exceeded"); });
    await finishCheck();
    expect(store.tasks[0].stage).toBe("completed");
    expect(store.tasks[0].outputFingerprint).toBeUndefined();
    expect(store.ownedOutputPath(task)).toBe(input.outputPath);
    expect(store.persistencePending).toBe(false);
    expect(() => store.create({ ...input, outputPath: "C:\\Books\\next.cbz" })).not.toThrow();
  });

  it.each(["broken JSON", "{}", '[{"id":"bad","outputPath":"C:\\\\Books\\\\bad.cbz"}]'])
    ("preserves malformed storage and visibly blocks later writes: %s", (raw) => {
      localStorage.setItem("acgn-hub.local-download-tasks.v1", raw);
      const store = useLocalDownloadStore();
      expect(() => store.initialize()).not.toThrow();
      expect(store.error).toContain("原始文本已保留");
      expect(() => store.create(input)).toThrow("已停止写入");
      expect(localStorage.getItem("acgn-hub.local-download-tasks.v1")).toBe(raw);
      expect(store.tasks).toEqual([]);
    });

  it("keeps all valid history entries instead of truncating them to 100", async () => {
    const completed = Array.from({ length: 120 }, (_, index) => ({ ...input, id: `history-${index}`, stage: "completed", completedUnits: 1, totalUnits: 1, createdAt: "2026-01-01", updatedAt: "2026-01-01" }));
    localStorage.setItem("acgn-hub.local-download-tasks.v1", JSON.stringify(completed));
    const store = useLocalDownloadStore();
    const id = store.create(input);
    await store.complete(id);
    expect(JSON.parse(localStorage.getItem("acgn-hub.local-download-tasks.v1")!)).toHaveLength(121);
  });

  it("backs up the exact damaged text before rebuilding records without deleting files", () => {
    const raw = "{ damaged original text";
    localStorage.setItem("acgn-hub.local-download-tasks.v1", raw);
    const store = useLocalDownloadStore();
    store.initialize();
    const backupKey = store.backupAndRebuild();
    expect(JSON.parse(localStorage.getItem(backupKey)!).rawText).toBe(raw);
    expect(localStorage.getItem("acgn-hub.local-download-tasks.v1")).toBe("[]");
    expect(store.error).toBe("");
    expect(() => store.create(input)).not.toThrow();
    expect(invokeMock).not.toHaveBeenCalled();
  });

  it("does not clear original data when the backup cannot be written", () => {
    const raw = "damaged original";
    localStorage.setItem("acgn-hub.local-download-tasks.v1", raw);
    const store = useLocalDownloadStore();
    store.initialize();
    const originalWrite = localStorage.setItem.bind(localStorage);
    vi.spyOn(localStorage, "setItem").mockImplementation((key, value) => {
      if (key.includes(".backup.")) throw new Error("quota exceeded");
      originalWrite(key, value);
    });
    expect(() => store.backupAndRebuild()).toThrow("尚未清空原始记录");
    expect(localStorage.getItem("acgn-hub.local-download-tasks.v1")).toBe(raw);
    expect(store.error).toBeTruthy();
    expect(invokeMock).not.toHaveBeenCalled();
  });

  it("does not delete an existing destination after output creation fails", async () => {
    const store = useLocalDownloadStore();
    const id = store.create(input);
    await store.fail(id, "destination already exists");
    await store.remove(store.tasks[0], true);
    expect(invokeMock).not.toHaveBeenCalled();
  });

  it("waits for a cancelled worker before deleting its own newly created output", async () => {
    const store = useLocalDownloadStore();
    const id = store.create({ ...input, cleanupPaths: [{ path: "C:\\Incoming\\temp-1", allowedRoot: "C:\\Incoming" }] });
    await store.cancel(id);
    expect(invokeMock).not.toHaveBeenCalled();
    await expect(store.remove(store.tasks[0], true)).rejects.toThrow("当前步骤");
    await expect(store.complete(id)).resolves.toBe(false);
    expect(store.tasks[0].stage).toBe("cancelled");
    expect(checkFilesMock).not.toHaveBeenCalled();
    expect(invokeMock.mock.calls.map((call) => call[1].paths[0])).toEqual(["C:\\Incoming\\temp-1", input.outputPath]);
    expect(store.isRunning(id)).toBe(false);
  });

  it("grants final-file cleanup only after the writer reports success", async () => {
    const store = useLocalDownloadStore();
    const id = store.create(input);
    await expect(store.complete(id)).resolves.toBe(true);
    await store.remove(store.tasks[0], true);
    expect(invokeMock).toHaveBeenCalledWith("delete_download_files", { paths: [input.outputPath], allowedRoot: input.directory });
  });

  it("does not trust final-path cleanup registered by an older failed task", async () => {
    localStorage.setItem("acgn-hub.local-download-tasks.v1", JSON.stringify([{ ...input, id: "old", stage: "failed", completedUnits: 0, totalUnits: 0, createdAt: "2026-01-01", updatedAt: "2026-01-01", cleanupPaths: [{ path: input.outputPath, allowedRoot: input.directory }] }]));
    const store = useLocalDownloadStore();
    store.initialize();
    await store.remove(store.tasks[0], true);
    expect(invokeMock).not.toHaveBeenCalled();
  });

  it("keeps a successfully written output when completion-history storage fails and can persist that result later", async () => {
    const store = useLocalDownloadStore();
    const id = store.create({ ...input, totalUnits: 20 });
    const files = new Set([input.outputPath]); // The simulated native writer has confirmed this file.
    invokeMock.mockImplementation(async (_command, args: { paths: string[] }) => { for (const path of args.paths) files.delete(path); });
    const originalWrite = localStorage.setItem.bind(localStorage);
    const write = vi.spyOn(localStorage, "setItem").mockImplementation(() => { throw new Error("quota exceeded"); });

    await expect(store.complete(id, input.outputPath)).resolves.toBe(true);
    expect(store.tasks[0]).toMatchObject({ stage: "completed", completedUnits: 20, outputPath: input.outputPath });
    expect(store.persistencePending).toBe(true);
    expect(store.error).toContain("尚未保存");
    expect(JSON.parse(localStorage.getItem("acgn-hub.local-download-tasks.v1")!)[0].stage).toBe("preparing");
    await store.fail(id, "the page's later notification failed");
    expect(files.has(input.outputPath)).toBe(true);
    expect(invokeMock).not.toHaveBeenCalled();
    expect(store.tasks[0].stage).toBe("completed");
    expect(store.isRunning(id)).toBe(false);
    expect(() => store.backupAndRebuild()).toThrow("尚未保存的任务结果");
    expect(JSON.parse(store.exportRawRecords()).pendingTasks[0].stage).toBe("completed");
    expect(() => store.retryPersistence()).toThrow("尚未保存");
    expect(store.persistencePending).toBe(true);
    write.mockImplementation(originalWrite);
    store.retryPersistence();
    expect(store.persistencePending).toBe(false);
    expect(store.error).toBe("");
    expect(JSON.parse(localStorage.getItem("acgn-hub.local-download-tasks.v1")!)[0].stage).toBe("completed");
    expect(files.has(input.outputPath)).toBe(true);
  });

  it("keeps progress in memory after a quota fault and ignores late progress after native completion", async () => {
    const store = useLocalDownloadStore();
    const id = store.create({ ...input, totalUnits: 100 });
    vi.spyOn(localStorage, "setItem").mockImplementation(() => { throw new Error("quota exceeded"); });
    expect(() => store.update(id, { stage: "downloading", completedUnits: 40 })).not.toThrow();
    expect(store.tasks[0]).toMatchObject({ stage: "downloading", completedUnits: 40 });
    await expect(store.complete(id)).resolves.toBe(true);
    store.update(id, { stage: "downloading", completedUnits: 30 });
    expect(store.tasks[0]).toMatchObject({ stage: "completed", completedUnits: 100 });
    expect(store.persistencePending).toBe(true);
    expect(invokeMock).not.toHaveBeenCalled();
  });

  it("keeps failed cleanup from changing the success of an already completed output", async () => {
    const store = useLocalDownloadStore();
    const id = store.create(input);
    await store.complete(id);
    invokeMock.mockRejectedValue(new Error("file is open"));
    await expect(store.remove(store.tasks[0], true)).rejects.toThrow("file is open");
    expect(store.tasks[0].stage).toBe("completed");
    invokeMock.mockClear();
    await store.fail(id, "cleanup failed");
    expect(invokeMock).not.toHaveBeenCalled();
    expect(store.tasks[0].stage).toBe("completed");
  });

  it("cleans only the owned temporary directory after a real transfer failure during a storage fault", async () => {
    const store = useLocalDownloadStore();
    const temp = { path: "C:\\Incoming\\owned-temp", allowedRoot: "C:\\Incoming" };
    const id = store.create({ ...input, cleanupPaths: [temp] });
    const files = new Set([input.outputPath, temp.path]); // Existing destination belongs to somebody else.
    invokeMock.mockImplementation(async (_command, args: { paths: string[] }) => { for (const path of args.paths) files.delete(path); });
    vi.spyOn(localStorage, "setItem").mockImplementation(() => { throw new Error("quota exceeded"); });
    await store.fail(id, "native image fetch failed");
    expect(store.tasks[0].stage).toBe("failed");
    expect(files.has(temp.path)).toBe(false);
    expect(files.has(input.outputPath)).toBe(true);
    expect(invokeMock).toHaveBeenCalledExactlyOnceWith("delete_download_files", { paths: [temp.path], allowedRoot: temp.allowedRoot });
    expect(store.persistencePending).toBe(true);
  });

  it("warns after restart that an interrupted record may already have a finished output and never assumes ownership", () => {
    localStorage.setItem("acgn-hub.local-download-tasks.v1", JSON.stringify([{ ...input, id: "interrupted", stage: "packaging", completedUnits: 20, totalUnits: 20, createdAt: "2026-01-01", updatedAt: "2026-01-01" }]));
    const store = useLocalDownloadStore();
    store.initialize();
    expect(store.tasks[0]).toMatchObject({ stage: "failed", outputPath: input.outputPath });
    expect(store.tasks[0].error).toContain("文件可能已经生成");
    expect(store.tasks[0].cleanupPaths).toBeUndefined();
    expect(invokeMock).not.toHaveBeenCalled();
  });

  it("consumes cancelled output ownership once, preserving a later same-path download through late callbacks and old-record removal", async () => {
    const files = new Map<string, string>();
    invokeMock.mockImplementation(async (_command, args: { paths: string[] }) => { for (const path of args.paths) files.delete(path); });
    const store = useLocalDownloadStore();
    const a = store.create(input);
    await store.cancel(a);
    files.set(input.outputPath, "cancelled-A");
    await expect(store.complete(a)).resolves.toBe(false);
    const old = store.tasks.find((task) => task.id === a)!;
    expect(old.cleanupPaths).toEqual([]);
    const b = store.create(input);
    files.set(input.outputPath, "completed-B");
    await store.complete(b);
    await expect(store.complete(a)).resolves.toBe(false);
    await store.fail(a, "late callback");
    await store.remove(old, true);
    expect(files.get(input.outputPath)).toBe("completed-B");
    expect(store.ownedOutputPath(b)).toBe(input.outputPath);
    expect(invokeMock).toHaveBeenCalledTimes(1);
    await store.remove(store.tasks.find((task) => task.id === b)!, true);
    expect(files.has(input.outputPath)).toBe(false);
    expect(invokeMock).toHaveBeenCalledTimes(2);
  });

  it("transfers a reused completed path to the newest writer and ignores a stale UI snapshot's cleanup permissions", async () => {
    const files = new Map<string, string>();
    invokeMock.mockImplementation(async (_command, args: { paths: string[] }) => { for (const path of args.paths) files.delete(path); });
    const store = useLocalDownloadStore();
    const a = store.create(input); files.set(input.outputPath, "A"); await store.complete(a);
    const old = JSON.parse(JSON.stringify(store.tasks.find((task) => task.id === a)!));
    files.delete(input.outputPath); // User removed A outside the application.
    const b = store.create(input); files.set(input.outputPath, "B"); await store.complete(b);
    expect(store.ownedOutputPath(a)).toBeUndefined();
    expect(store.tasks.find((task) => task.id === a)?.detail).toContain("新的下载任务");
    await store.complete(a); await store.fail(a, "late error"); await store.remove(old, true);
    expect(files.get(input.outputPath)).toBe("B");
    expect(invokeMock).not.toHaveBeenCalled();
    await store.remove(store.tasks.find((task) => task.id === b)!, true);
    expect(files.has(input.outputPath)).toBe(false);
  });

  it("reserves a writer's output before native publication and blocks an old record from deleting it", async () => {
    const store = useLocalDownloadStore();
    const a = store.create(input); await store.complete(a);
    const old = store.tasks.find((task) => task.id === a)!;
    const b = store.create({ ...input, outputPath: "c:/books/CHAPTER.cbz" });
    expect(() => store.create(input)).toThrow("相同输出路径");
    await expect(store.remove(old, true)).rejects.toThrow("新的下载任务正在生成");
    expect(invokeMock).not.toHaveBeenCalled();
    await store.complete(b);
    await store.remove(old, true);
    expect(invokeMock).not.toHaveBeenCalled();
    expect(store.ownedOutputPath(b)).toBe("c:/books/CHAPTER.cbz");
  });

  it("blocks a new writer while deletion is in flight", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    invokeMock.mockImplementation(async () => gate);
    const store = useLocalDownloadStore();
    const a = store.create(input); await store.complete(a);
    const removal = store.remove(store.tasks[0], true);
    expect(() => store.create(input)).toThrow("正在生成或清理");
    expect(() => store.backupAndRebuild()).toThrow("文件清理操作");
    release(); await removal;
    expect(() => store.create(input)).not.toThrow();
  });

  it("blocks writes inside a parent temporary directory while that directory is being cleaned", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    invokeMock.mockImplementation(async () => gate);
    const store = useLocalDownloadStore();
    const temp = { path: "C:\\Incoming\\owned", allowedRoot: "C:\\Incoming" };
    const a = store.create({ ...input, cleanupPaths: [temp] });
    const failing = store.fail(a, "native failure");
    expect(() => store.create({ ...input, outputPath: "c:/incoming/OWNED/new.cbz" })).toThrow("正在生成或清理");
    release(); await failing;
    const b = store.create({ ...input, outputPath: "c:/incoming/OWNED/new.cbz" });
    await store.complete(b);
    await store.remove(store.tasks.find((task) => task.id === a)!, true);
    expect(invokeMock).toHaveBeenCalledTimes(1);
    expect(store.ownedOutputPath(b)).toBe("c:/incoming/OWNED/new.cbz");
  });

  it("consumes successful paths before a partial cleanup failure and retries only the still-owned remainder", async () => {
    const first = { path: "C:\\Incoming\\temp-first", allowedRoot: "C:\\Incoming" };
    const second = { path: "C:\\Incoming\\temp-second", allowedRoot: "C:\\Incoming" };
    const files = new Map([[first.path, "A-temp"], [second.path, "A-temp"], [input.outputPath, "A-output"]]);
    let failSecond = true;
    invokeMock.mockImplementation(async (_command, args: { paths: string[] }) => {
      const path = args.paths[0];
      if (path === second.path && failSecond) throw new Error("second path is busy");
      files.delete(path);
    });
    const store = useLocalDownloadStore();
    const a = store.create({ ...input, cleanupPaths: [first, second] }); await store.cancel(a);
    await expect(store.complete(a)).rejects.toThrow("second path is busy");
    expect(store.tasks[0].cleanupPaths?.map((item) => item.path)).toEqual([second.path, input.outputPath]);
    files.set(first.path, "unrelated replacement after consumed cleanup");
    await expect(store.complete(a)).resolves.toBe(false); // Native result cannot grant ownership a second time.
    failSecond = false; await store.fail(a, "late failure while cancellation settles");
    expect(files.get(first.path)).toContain("unrelated replacement");
    expect(files.has(second.path)).toBe(false); expect(files.has(input.outputPath)).toBe(false);
    expect(invokeMock.mock.calls.map((call) => call[1].paths[0])).toEqual([first.path, second.path, second.path, input.outputPath]);
    await store.remove(store.tasks[0], true);
    expect(invokeMock).toHaveBeenCalledTimes(4);
  });

  it("retains same-path ownership revocation when its persistence fails, blocking deletion until the current snapshot is saved", async () => {
    const files = new Map<string, string>();
    invokeMock.mockImplementation(async (_command, args: { paths: string[] }) => { for (const path of args.paths) files.delete(path); });
    const store = useLocalDownloadStore();
    const a = store.create(input); files.set(input.outputPath, "A"); await store.complete(a);
    const old = JSON.parse(JSON.stringify(store.tasks[0])); files.delete(input.outputPath);
    const b = store.create(input); files.set(input.outputPath, "B");
    const original = localStorage.setItem.bind(localStorage);
    const write = vi.spyOn(localStorage, "setItem").mockImplementation(() => { throw new Error("quota exceeded"); });
    await store.complete(b);
    await expect(store.remove(old, true)).rejects.toThrow("尚未保存");
    expect(files.get(input.outputPath)).toBe("B");
    expect(store.ownedOutputPath(a)).toBeUndefined(); expect(store.persistencePending).toBe(true);
    write.mockImplementation(original); store.retryPersistence();
    await store.remove(old, true);
    expect(files.get(input.outputPath)).toBe("B"); expect(invokeMock).not.toHaveBeenCalled();
  });

  it("revokes ambiguous legacy deletion claims durably rather than guessing which duplicate completed record owns the file", async () => {
    const shared = { ...input, stage: "completed", completedUnits: 1, totalUnits: 1, createdAt: "2026-01-01", updatedAt: "2026-01-01", cleanupPaths: [{ path: input.outputPath, allowedRoot: input.directory }] };
    localStorage.setItem("acgn-hub.local-download-tasks.v1", JSON.stringify([{ ...shared, id: "old-A" }, { ...shared, id: "old-B", outputPath: "c:/books/CHAPTER.cbz", cleanupPaths: [{ path: "c:/books/CHAPTER.cbz", allowedRoot: "c:/books" }] }]));
    const store = useLocalDownloadStore(); store.initialize();
    expect(store.tasks.every((task) => !task.cleanupPaths?.length)).toBe(true);
    expect(JSON.parse(localStorage.getItem("acgn-hub.local-download-tasks.v1")!).every((task: { cleanupPaths?: unknown[] }) => !task.cleanupPaths?.length)).toBe(true);
    for (const task of [...store.tasks]) await store.remove(task, true);
    expect(invokeMock).not.toHaveBeenCalled();
  });
});
