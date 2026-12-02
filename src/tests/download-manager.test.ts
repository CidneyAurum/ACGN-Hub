import { afterEach, describe, expect, it, vi } from "vitest";
import { DownloadManager, DownloadTaskRegisteredError, type DownloadManagerDependencies } from "@/application/download-manager";
import type { DownloadEngine, TaskRepository } from "@/application/ports";
import type { DownloadStatus, DownloadTask } from "@/domain/download";
import { getCompletedDownloadFiles, getCompletedDownloadOutputs } from "@/domain/download-output";
import { Aria2Client, type Aria2RpcRequest } from "@/infrastructure/aria2/aria2-client";
import { MobileHttpClient } from "@/infrastructure/download/mobile-http-client";

const { nativeInvoke } = vi.hoisted(() => ({ nativeInvoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: nativeInvoke }));

function task(overrides: Partial<DownloadTask> = {}): DownloadTask {
  return { id: "one", engineId: "aria2", sourceUrl: "https://example.org/one.zip", protocol: "http", directory: "C:\\Downloads", state: "queued", totalBytes: 0, completedBytes: 0, speedBytesPerSecond: 0, files: [], dedupeKey: "one", createdAt: "2026-10-01", updatedAt: "2026-10-01", ...overrides };
}
function fixture(initial: DownloadTask[] = [], slots = 1, overrides: Partial<Pick<DownloadManagerDependencies, "resolveTarget" | "requiresFreshTarget">> = {}) {
  let persisted = structuredClone(initial);
  let tasks: DownloadTask[] = [];
  const repository: TaskRepository = {
    initialize: vi.fn(async () => undefined), list: vi.fn(async () => structuredClone(persisted)),
    insert: vi.fn(async (next) => { persisted.push(structuredClone(next)); }),
    update: vi.fn(async (next) => { persisted = persisted.map((entry) => entry.id === next.id ? structuredClone(next) : entry); }),
    remove: vi.fn(async (id) => { persisted = persisted.filter((entry) => entry.id !== id); }),
    findById: vi.fn(async (id) => persisted.find((entry) => entry.id === id)),
  };
  const status: DownloadStatus = { state: "downloading", totalBytes: 100, completedBytes: 10, speedBytesPerSecond: 5, files: ["C:\\Downloads\\one.zip"] };
  const engine: DownloadEngine = { id: "aria2", add: vi.fn(async () => "remote-one"), pause: vi.fn(async () => undefined), resume: vi.fn(async () => undefined), cancel: vi.fn(async () => undefined), status: vi.fn(async () => status) };
  const resolve = vi.fn((_id: string, _endpoint?: string) => engine);
  const completed = vi.fn();
  const settings: { maxConcurrentDownloads: number; speedLimitBytesPerSecond: number; aria2Endpoint?: string; httpDownloadEngine?: "aria2" | "mobile_http" } = { maxConcurrentDownloads: slots, speedLimitBytesPerSecond: 0 };
  const manager = new DownloadManager({ repository, engine: resolve, settings: () => settings, onChange: (next) => { tasks = next; }, onComplete: completed, ...overrides });
  return { manager, engine, repository, resolve, completed, settings, tasks: () => tasks };
}

describe("download task lifecycle", () => {
  afterEach(() => vi.unstubAllGlobals());
  it("publishes source association after dedupe and before resolving without changing it on a duplicate", async () => {
    let owner = "";
    const resolveTarget = vi.fn(async () => {
      expect(owner).toBe("first-work");
      return { protocol: "http" as const, url: "https://cdn.example/file.zip?expires=now" };
    });
    const f = fixture([], 1, { resolveTarget });
    const stable = "https://official.example/game?acgn_upload=12";
    const before = vi.fn(async () => { owner = "first-work"; });
    await f.manager.add(stable, "C:\\Downloads", { mediaId: "first-work" }, before);
    const duplicate = vi.fn(async () => { owner = "second-work"; });
    await expect(f.manager.add(stable, "C:\\Downloads", { mediaId: "second-work" }, duplicate)).rejects.toThrow("已有下载任务");
    expect(before).toHaveBeenCalledTimes(1);
    expect(duplicate).not.toHaveBeenCalled();
    expect(owner).toBe("first-work");
    expect(resolveTarget).toHaveBeenCalledTimes(1);
  });
  it("does not insert or start a download if its source authorization rejects queue creation", async () => {
    const f = fixture();
    const url = "https://official.example/volume.epub";
    const failure = new Error("来源配置已更改");
    await expect(f.manager.add(url, "C:\\Downloads", {}, undefined, async () => { throw failure; })).rejects.toBe(failure);
    expect(f.repository.insert).not.toHaveBeenCalled();
    expect(f.engine.add).not.toHaveBeenCalled();

    await f.manager.add(url, "C:\\Downloads", {}, undefined, async (insert) => {
      expect(f.engine.add).not.toHaveBeenCalled();
      await insert();
      expect(f.repository.insert).toHaveBeenCalledOnce();
      expect(f.engine.add).not.toHaveBeenCalled();
    });
    expect(f.engine.add).toHaveBeenCalledOnce();
  });
  it("distinguishes a persisted download from an add that never saved a record", async () => {
    const f = fixture();
    const stable = "https://official.example/book.epub";
    vi.mocked(f.engine.add).mockRejectedValueOnce(new Error("下载引擎无法连接"));

    await expect(f.manager.add(stable, "C:\\Downloads", { resourceId: "book:1" })).rejects.toBeInstanceOf(DownloadTaskRegisteredError);
    expect(await f.repository.list()).toEqual([expect.objectContaining({ resourceId: "book:1", state: "failed" })]);
    await expect(f.manager.add(stable, "C:\\Downloads", { resourceId: "book:1" })).rejects.toBeInstanceOf(DownloadTaskRegisteredError);
    vi.mocked(f.repository.insert).mockRejectedValueOnce(new Error("无法保存记录"));
    await expect(f.manager.add("https://official.example/second.epub", "C:\\Downloads")).rejects.toEqual(new Error("无法保存记录"));
  });
  it("persists each organized file independently and refuses to move its old path again", async () => {
    const first = "C:\\Downloads\\first.cbz";
    const second = "C:\\Downloads\\second.cbz";
    const library = "C:\\Library";
    const plan = { taskId: "one", mediaId: "work", incomingRoot: "C:\\Downloads", libraryRoot: library,
      sourcePath: first, destinationPath: library + "\\first.cbz" };
    const f = fixture([task({ state: "completed", files: [first, second] })]);
    const moved = vi.fn(async () => ({ status: "moved" as const, sourcePath: first, destinationPath: plan.destinationPath }));
    const conflict = vi.fn(async () => ({ status: "conflict" as const, sourcePath: second, destinationPath: library + "\\second.cbz" }));

    await f.manager.organizeCompletedFile(plan, moved);
    await f.manager.organizeCompletedFile({ ...plan, sourcePath: second, destinationPath: library + "\\second.cbz" }, conflict);
    await expect(f.manager.organizeCompletedFile(plan, moved)).rejects.toThrow("已整理");
    expect(moved).toHaveBeenCalledTimes(1);
    const [saved] = await f.repository.list();
    expect(saved.files).toEqual([first, second]);
    expect(saved.organizedOutputs).toEqual([{ sourcePath: first, destinationPath: plan.destinationPath }]);
    expect(getCompletedDownloadOutputs(saved, [library]).map(({ path }) => path)).toEqual([second, plan.destinationPath]);
  });
  it("reads back the native organized mapping without rewriting the task snapshot", async () => {
    const sourcePath = "C:\\Downloads\\first.cbz";
    const destinationPath = "C:\\Library\\first.cbz";
    const initial = task({ state: "completed", files: [sourcePath] });
    const f = fixture([initial]);
    await f.manager.organizeCompletedFile({ taskId: "one", mediaId: "work", sourcePath, destinationPath,
      incomingRoot: "C:\\Downloads", libraryRoot: "C:\\Library" }, async () => {
      await f.repository.update({ ...initial, organizedOutputs: [{ sourcePath, destinationPath }], updatedAt: "native-committed" });
      return { status: "moved", sourcePath, destinationPath, registered: true };
    });
    expect(f.repository.update).toHaveBeenCalledTimes(1);
    expect(f.tasks()[0]).toMatchObject({ updatedAt: "native-committed", organizedOutputs: [{ sourcePath, destinationPath }] });
  });
  it("resolves temporary file links only when starting and retains the stable source identity through failed retry", async () => {
    const stable = "https://official.example/free-game?acgn_upload=12";
    const resolveTarget = vi.fn<NonNullable<DownloadManagerDependencies["resolveTarget"]>>()
      .mockResolvedValueOnce({ protocol: "http", url: "https://cdn.example/file.zip?expires=first" })
      .mockResolvedValueOnce({ protocol: "http", url: "https://cdn.example/file.zip?expires=second" });
    const f = fixture([task({ sourceUrl: stable, engineId: "mobile_http", resourceId: "itch_freeware:game:12" })], 1,
      { resolveTarget, requiresFreshTarget: () => true });
    f.settings.httpDownloadEngine = "mobile_http";
    await f.manager.refreshAll();
    expect(f.engine.add).toHaveBeenCalledWith(expect.objectContaining({ url: "https://cdn.example/file.zip?expires=first" }), expect.anything());
    expect(f.tasks()[0].sourceUrl).toBe(stable);
    vi.mocked(f.engine.status).mockResolvedValue({ state: "failed", totalBytes: 100, completedBytes: 10, speedBytesPerSecond: 0, files: [], error: "HTTP 403" });
    await f.manager.refreshAll();
    await f.manager.retry("one");
    expect(f.engine.cancel).toHaveBeenCalledWith("remote-one");
    expect(f.engine.add).toHaveBeenLastCalledWith(expect.objectContaining({ url: "https://cdn.example/file.zip?expires=second" }), expect.anything());
    expect((await f.repository.findById("one"))?.sourceUrl).toBe(stable);
    expect(resolveTarget).toHaveBeenCalledTimes(2);
  });

  it("does not send a landing page to the engine if refreshing the source-owned link fails", async () => {
    const f = fixture([task({ sourceUrl: "https://official.example/game", resourceId: "itch_freeware:game:12" })], 1,
      { resolveTarget: async () => { throw new Error("来源已撤下该文件"); } });
    await f.manager.refreshAll();
    expect(f.engine.add).not.toHaveBeenCalled();
    expect(f.tasks()[0]).toMatchObject({ state: "failed", error: "来源已撤下该文件" });
  });

  it("keeps an existing source download and its partial bytes when the replacement link cannot be resolved", async () => {
    const resolveTarget = vi.fn(async () => { throw new Error("来源暂时无法解析"); });
    const f = fixture([task({ state: "failed", engineTaskId: "keep-partial", completedBytes: 50 })], 1,
      { resolveTarget, requiresFreshTarget: () => true });
    vi.mocked(f.engine.status).mockResolvedValue({ state: "failed", totalBytes: 100, completedBytes: 50, speedBytesPerSecond: 0, files: [], error: "HTTP 403" });
    await expect(f.manager.retry("one")).rejects.toThrow("无法解析");
    expect(f.engine.cancel).not.toHaveBeenCalled();
    expect(f.engine.add).not.toHaveBeenCalled();
    expect(f.tasks()[0]).toMatchObject({ state: "failed", engineTaskId: "keep-partial", completedBytes: 50 });
  });

  it.each(["paused", "failed"] as const)("refreshes a source URL on an existing %s native task without cancelling its partial", async (state) => {
    const stable = "https://creator.itch.io/game?acgn_upload=12";
    const resolved = { protocol: "http" as const, url: "https://cdn.example/archive.zip?signature=new" };
    const resolveTarget = vi.fn(async () => resolved);
    const f = fixture([task({ state, engineId: "mobile_http", engineTaskId: "native-partial", sourceUrl: stable, completedBytes: 50 })], 1,
      { resolveTarget, requiresFreshTarget: () => true });
    f.settings.httpDownloadEngine = "mobile_http";
    f.engine.resumeWithTarget = vi.fn(async () => undefined);
    vi.mocked(f.engine.status).mockResolvedValue({ state, totalBytes: 100, completedBytes: 50, speedBytesPerSecond: 0, files: [] });
    if (state === "paused") await f.manager.resume("one"); else await f.manager.retry("one");
    expect(f.engine.resumeWithTarget).toHaveBeenCalledExactlyOnceWith("native-partial", resolved);
    expect(f.engine.cancel).not.toHaveBeenCalled(); expect(f.engine.add).not.toHaveBeenCalled(); expect(f.engine.resume).not.toHaveBeenCalled();
    expect(f.tasks()[0]).toMatchObject({ state: "downloading", engineTaskId: "native-partial", completedBytes: 50, sourceUrl: stable });
    expect(JSON.stringify(await f.repository.list())).not.toContain("signature=new");
  });

  it("preserves a native source partial if updating its URL fails after resolution", async () => {
    const f = fixture([task({ state: "paused", engineId: "mobile_http", engineTaskId: "native-partial", completedBytes: 50 })], 1,
      { resolveTarget: async () => ({ protocol: "http", url: "https://cdn.example/new.zip" }), requiresFreshTarget: () => true });
    f.settings.httpDownloadEngine = "mobile_http";
    f.engine.resumeWithTarget = vi.fn(async () => { throw new Error("下载记录保存失败"); });
    vi.mocked(f.engine.status).mockResolvedValue({ state: "paused", totalBytes: 100, completedBytes: 50, speedBytesPerSecond: 0, files: [] });
    await f.manager.resume("one");
    expect(f.tasks()[0]).toMatchObject({ state: "failed", engineTaskId: "native-partial", completedBytes: 50, error: "下载记录保存失败" });
    expect(f.engine.cancel).not.toHaveBeenCalled(); expect(f.engine.add).not.toHaveBeenCalled();
  });

  it("pauses a reused native source handle if saving the resumed local task fails", async () => {
    const f = fixture([task({ state: "paused", engineId: "mobile_http", engineTaskId: "native-partial", completedBytes: 50 })], 1,
      { resolveTarget: async () => ({ protocol: "http", url: "https://cdn.example/archive.zip?signature=new" }), requiresFreshTarget: () => true });
    f.settings.httpDownloadEngine = "mobile_http";
    f.engine.resumeWithTarget = vi.fn(async () => undefined);
    vi.mocked(f.engine.status).mockResolvedValue({ state: "paused", totalBytes: 100, completedBytes: 50, speedBytesPerSecond: 0, files: [] });
    const save = vi.mocked(f.repository.update).getMockImplementation()!;
    let writes = 0;
    vi.mocked(f.repository.update).mockImplementation(async (next) => {
      if (++writes === 2) throw new Error("disk full");
      return save(next);
    });
    await expect(f.manager.resume("one")).rejects.toThrow("记录保存失败");
    expect(f.engine.pause).toHaveBeenCalledExactlyOnceWith("native-partial");
    expect(f.engine.cancel).not.toHaveBeenCalled(); expect(f.engine.add).not.toHaveBeenCalled();
    expect(f.tasks()[0]).toMatchObject({ state: "paused", engineTaskId: "native-partial", completedBytes: 50 });
    expect(JSON.stringify(await f.repository.list())).not.toContain("signature=new");
  });

  it("recreates an exactly missing source task once instead of updating a nonexistent native record", async () => {
    const resolveTarget = vi.fn(async () => ({ protocol: "http" as const, url: "https://cdn.example/new.zip" }));
    const f = fixture([task({ state: "paused", engineId: "mobile_http", engineTaskId: "missing", completedBytes: 50 })], 1,
      { resolveTarget, requiresFreshTarget: () => true });
    f.settings.httpDownloadEngine = "mobile_http";
    f.engine.resumeWithTarget = vi.fn(async () => undefined);
    vi.mocked(f.engine.status).mockResolvedValue({ state: "failed", totalBytes: 0, completedBytes: 0, speedBytesPerSecond: 0, files: [], errorCode: "ENGINE_TASK_NOT_FOUND" });
    await f.manager.resume("one");
    expect(resolveTarget).toHaveBeenCalledTimes(1); expect(f.engine.add).toHaveBeenCalledTimes(1);
    expect(f.engine.resumeWithTarget).not.toHaveBeenCalled(); expect(f.engine.cancel).not.toHaveBeenCalled();
    expect(f.tasks()[0]).toMatchObject({ state: "downloading", engineTaskId: "remote-one", completedBytes: 0 });
  });

  it("does not refresh an engine task that is already actively transferring", async () => {
    const resolveTarget = vi.fn();
    const f = fixture([task({ state: "failed", engineId: "mobile_http", engineTaskId: "still-active", completedBytes: 50 })], 1,
      { resolveTarget, requiresFreshTarget: () => true });
    f.settings.httpDownloadEngine = "mobile_http";
    f.engine.resumeWithTarget = vi.fn(async () => undefined);
    vi.mocked(f.engine.status).mockResolvedValue({ state: "downloading", totalBytes: 100, completedBytes: 55, speedBytesPerSecond: 10, files: [] });
    vi.mocked(f.engine.resume).mockRejectedValue(new Error("上一个下载请求仍在停止，请稍后再继续"));
    await f.manager.retry("one");
    expect(resolveTarget).not.toHaveBeenCalled(); expect(f.engine.resumeWithTarget).not.toHaveBeenCalled();
    expect(f.engine.resume).not.toHaveBeenCalled();
    expect(f.engine.cancel).not.toHaveBeenCalled(); expect(f.engine.add).not.toHaveBeenCalled();
    expect(f.tasks()[0]).toMatchObject({ state: "downloading", engineTaskId: "still-active", completedBytes: 55, totalBytes: 100, speedBytesPerSecond: 10 });
  });

  it.each(["failed", "paused"] as const)("adopts an ordinary Android %s record whose native transfer is still active", async (state) => {
    const resolveTarget = vi.fn();
    const f = fixture([task({ state, engineId: "mobile_http", engineTaskId: "ordinary-partial", totalBytes: 100, completedBytes: 50 })], 1, { resolveTarget });
    f.settings.httpDownloadEngine = "mobile_http";
    f.engine.resumeWithTarget = vi.fn();
    vi.mocked(f.engine.status).mockResolvedValue({ state: "downloading", totalBytes: 100, completedBytes: 55, speedBytesPerSecond: 10, files: [] });
    vi.mocked(f.engine.resume).mockRejectedValue(new Error("上一个下载请求仍在停止，请稍后再继续"));
    if (state === "failed") await f.manager.retry("one"); else await f.manager.resume("one");
    expect(f.tasks()[0]).toMatchObject({ state: "downloading", engineTaskId: "ordinary-partial", completedBytes: 55, speedBytesPerSecond: 10 });
    expect(f.engine.status).toHaveBeenCalledExactlyOnceWith("ordinary-partial", { protocol: "http" });
    expect(f.engine.resume).not.toHaveBeenCalled(); expect(f.engine.resumeWithTarget).not.toHaveBeenCalled();
    expect(f.engine.cancel).not.toHaveBeenCalled(); expect(f.engine.add).not.toHaveBeenCalled(); expect(resolveTarget).not.toHaveBeenCalled();
  });

  it("recovers an ordinary Android completed file without restarting or losing its final path", async () => {
    const f = fixture([task({ state: "failed", engineId: "mobile_http", engineTaskId: "ordinary-finished", completedBytes: 50 })]);
    f.settings.httpDownloadEngine = "mobile_http";
    vi.mocked(f.engine.status).mockResolvedValue({ state: "completed", totalBytes: 100, completedBytes: 100, speedBytesPerSecond: 0,
      files: ["C:\\Downloads\\finished.zip"], filename: "finished.zip" });
    await f.manager.retry("one");
    expect(f.tasks()[0]).toMatchObject({ state: "completed", engineTaskId: "ordinary-finished", completedBytes: 100,
      files: ["C:\\Downloads\\finished.zip"], tempPath: "C:\\Downloads\\finished.zip" });
    expect(f.engine.resume).not.toHaveBeenCalled(); expect(f.engine.cancel).not.toHaveBeenCalled(); expect(f.engine.add).not.toHaveBeenCalled();
    expect(f.completed).toHaveBeenCalledTimes(1);
  });

  it.each(["failed", "paused"] as const)("resumes an ordinary Android %s partial through the same native handle without refreshing its URL", async (state) => {
    const resolveTarget = vi.fn();
    const f = fixture([task({ state, engineId: "mobile_http", engineTaskId: "ordinary-partial", totalBytes: 100, completedBytes: 50 })], 1, { resolveTarget });
    f.settings.httpDownloadEngine = "mobile_http";
    f.engine.resumeWithTarget = vi.fn();
    vi.mocked(f.engine.status).mockResolvedValue({ state, totalBytes: 100, completedBytes: 50, speedBytesPerSecond: 0, files: [] });
    if (state === "failed") await f.manager.retry("one"); else await f.manager.resume("one");
    expect(f.engine.status).toHaveBeenCalledExactlyOnceWith("ordinary-partial", { protocol: "http" });
    expect(f.engine.resume).toHaveBeenCalledExactlyOnceWith("ordinary-partial");
    expect(f.engine.resumeWithTarget).not.toHaveBeenCalled(); expect(resolveTarget).not.toHaveBeenCalled();
    expect(f.engine.cancel).not.toHaveBeenCalled(); expect(f.engine.add).not.toHaveBeenCalled();
    expect(f.tasks()[0]).toMatchObject({ state: "downloading", engineTaskId: "ordinary-partial", totalBytes: 100, completedBytes: 50 });
  });

  it.each([undefined, "ENGINE_TASK_NOT_FOUND"])("clears stale progress when an ordinary Android handle is confirmed missing (saved code=%s)", async (errorCode) => {
    const f = fixture([task({ state: "failed", engineId: "mobile_http", engineTaskId: "ordinary-missing", errorCode,
      totalBytes: 100, completedBytes: 50, files: ["C:\\Downloads\\old-partial.zip"], tempPath: "C:\\Downloads\\old-partial.zip" })]);
    f.settings.httpDownloadEngine = "mobile_http";
    vi.mocked(f.engine.status).mockResolvedValue({ state: "failed", totalBytes: 0, completedBytes: 0, speedBytesPerSecond: 0,
      files: [], errorCode: "ENGINE_TASK_NOT_FOUND" });
    vi.mocked(f.engine.resume).mockRejectedValue(new Error("没有找到安卓下载记录；请从资源页重新添加"));
    await f.manager.retry("one");
    expect(f.engine.add).toHaveBeenCalledTimes(1); expect(f.engine.cancel).not.toHaveBeenCalled();
    expect(f.tasks()[0]).toMatchObject({ state: "downloading", engineTaskId: "remote-one", totalBytes: 0, completedBytes: 0, files: [] });
    expect(f.tasks()[0].tempPath).toBeUndefined();
  });

  it("keeps an ordinary Android partial when native status cannot be checked, without blindly resuming or resubmitting", async () => {
    const resolveTarget = vi.fn();
    const f = fixture([task({ state: "failed", engineId: "mobile_http", engineTaskId: "ordinary-partial", totalBytes: 100, completedBytes: 50 })], 1, { resolveTarget });
    f.settings.httpDownloadEngine = "mobile_http";
    vi.mocked(f.engine.status).mockRejectedValue(new Error("下载记录读取失败"));
    await expect(f.manager.retry("one")).rejects.toThrow("下载记录读取失败");
    expect(f.tasks()[0]).toMatchObject({ state: "failed", engineTaskId: "ordinary-partial", totalBytes: 100, completedBytes: 50 });
    expect(f.engine.resume).not.toHaveBeenCalled(); expect(f.engine.add).not.toHaveBeenCalled();
    expect(f.engine.cancel).not.toHaveBeenCalled(); expect(resolveTarget).not.toHaveBeenCalled();
  });

  it("recovers an engine-completed source task without cancelling, revealing a link or redownloading", async () => {
    const resolveTarget = vi.fn(async () => { throw new Error("来源已撤下"); });
    const f = fixture([task({ state: "failed", engineTaskId: "finished-native", error: "上次状态读取失败" })], 1,
      { resolveTarget, requiresFreshTarget: () => true });
    vi.mocked(f.engine.status).mockResolvedValue({ state: "completed", totalBytes: 100, completedBytes: 100, speedBytesPerSecond: 0,
      files: ["C:\\Downloads\\finished.zip"], filename: "finished.zip" });
    await f.manager.retry("one");
    expect(f.tasks()[0]).toMatchObject({ state: "completed", files: ["C:\\Downloads\\finished.zip"], tempPath: "C:\\Downloads\\finished.zip" });
    expect(f.tasks()[0].error).toBeUndefined();
    expect(f.engine.cancel).not.toHaveBeenCalled(); expect(f.engine.add).not.toHaveBeenCalled(); expect(resolveTarget).not.toHaveBeenCalled();
    expect(f.completed).toHaveBeenCalledTimes(1);
    await f.manager.refreshAll();
    expect(f.completed).toHaveBeenCalledTimes(1);
  });

  it("waits for a queue slot then retries a failed aria2 source without reusing the old output", async () => {
    const resolveTarget = vi.fn(async () => ({ protocol: "http" as const, url: "https://cdn.example/current.zip" }));
    const f = fixture([task({ state: "failed", engineTaskId: "old-source", completedBytes: 50, filename: "书名.zip" }),
      task({ id: "busy", sourceUrl: "https://example.org/busy.zip", state: "downloading", engineTaskId: "active" })], 1,
      { resolveTarget, requiresFreshTarget: (item) => item.id === "one" });
    vi.mocked(f.engine.status).mockImplementation(async (id) => id === "old-source"
      ? { state: "failed", totalBytes: 100, completedBytes: 50, speedBytesPerSecond: 0, files: [], error: "HTTP 403" }
      : { state: "downloading", totalBytes: 100, completedBytes: 10, speedBytesPerSecond: 5, files: [] });
    await f.manager.retry("one");
    expect(f.tasks()[0]).toMatchObject({ state: "queued", engineTaskId: "old-source" });
    await f.manager.refreshAll();
    expect(f.tasks()[0]).toMatchObject({ state: "queued", engineTaskId: "old-source" });
    expect(resolveTarget).not.toHaveBeenCalled(); expect(f.engine.cancel).not.toHaveBeenCalled();
    await f.manager.pause("busy");
    expect(resolveTarget).toHaveBeenCalledTimes(1);
    expect(f.engine.cancel).not.toHaveBeenCalled();
    expect(f.engine.add).toHaveBeenCalledExactlyOnceWith({ protocol: "http", url: "https://cdn.example/current.zip" },
      expect.objectContaining({ filename: expect.stringMatching(/^书名 - 重试 .*\.zip$/) }));
    expect(f.tasks()[0]).toMatchObject({ state: "downloading", engineTaskId: "remote-one", completedBytes: 0 });
  });

  it("does not reveal or cancel a source task when the old engine status cannot be checked", async () => {
    const resolveTarget = vi.fn(async () => ({ protocol: "http" as const, url: "https://cdn.example/new.zip" }));
    const f = fixture([task({ state: "failed", engineTaskId: "old-native", completedBytes: 50 })], 1, { resolveTarget, requiresFreshTarget: () => true });
    vi.mocked(f.engine.status).mockRejectedValue(new Error("引擎连接失败"));
    await expect(f.manager.retry("one")).rejects.toThrow("引擎连接失败");
    expect(resolveTarget).not.toHaveBeenCalled(); expect(f.engine.cancel).not.toHaveBeenCalled(); expect(f.engine.add).not.toHaveBeenCalled();
    expect(f.tasks()[0]).toMatchObject({ state: "failed", engineTaskId: "old-native", completedBytes: 50 });
  });

  it("keeps a requested source retry queued while its existing paused handle waits for a slot", async () => {
    const resolveTarget = vi.fn();
    const f = fixture([task({ state: "failed", engineTaskId: "existing-paused", completedBytes: 50 }),
      task({ id: "busy", sourceUrl: "https://example.org/busy.zip", state: "downloading", engineTaskId: "active" })], 1,
      { resolveTarget, requiresFreshTarget: (item) => item.id === "one" });
    vi.mocked(f.engine.status).mockImplementation(async (id) => ({ state: id === "existing-paused" ? "paused" : "downloading",
      totalBytes: 100, completedBytes: 50, speedBytesPerSecond: 0, files: [] }));
    await f.manager.retry("one");
    await f.manager.refreshAll();
    expect(f.tasks()[0]).toMatchObject({ state: "queued", engineTaskId: "existing-paused" });
    await f.manager.pause("busy");
    expect(f.engine.resume).toHaveBeenCalledWith("existing-paused");
    expect(f.engine.cancel).not.toHaveBeenCalled(); expect(resolveTarget).not.toHaveBeenCalled();
    expect(f.tasks()[0]).toMatchObject({ state: "downloading", engineTaskId: "existing-paused", completedBytes: 50 });
  });

  it.each([
    { engineId: "aria2", protocol: "http", state: "paused" },
    { engineId: "mobile_http", protocol: "http", state: "failed" },
    { engineId: "qbittorrent", protocol: "torrent", state: "failed" },
  ] as const)("keeps an explicit $engineId $state recovery queued until a slot opens", async ({ engineId, protocol, state }) => {
    const f = fixture([task({ engineId, protocol, state, engineTaskId: "existing-partial", completedBytes: 50 }),
      task({ id: "busy", engineId: engineId === "mobile_http" ? engineId : "aria2", state: "downloading", engineTaskId: "active" })]);
    if (engineId === "mobile_http") f.settings.httpDownloadEngine = engineId;
    let busyFinished = false;
    let resumed = false;
    vi.mocked(f.engine.resume).mockImplementation(async () => { resumed = true; });
    vi.mocked(f.engine.status).mockImplementation(async (id) => ({
      state: id === "active" ? (busyFinished ? "completed" : "downloading") : (resumed ? "downloading" : state),
      totalBytes: 100, completedBytes: id === "active" && busyFinished ? 100 : 50, speedBytesPerSecond: 0, files: [],
    }));
    if (state === "paused") await f.manager.resume("one"); else await f.manager.retry("one");
    await f.manager.refreshAll();
    expect(f.tasks()[0]).toMatchObject({ state: "queued", engineTaskId: "existing-partial", completedBytes: 50 });
    expect(f.engine.resume).not.toHaveBeenCalled();
    busyFinished = true;
    await f.manager.refreshAll();
    expect(f.engine.resume).toHaveBeenCalledExactlyOnceWith("existing-partial");
    expect(f.engine.add).not.toHaveBeenCalled();
    expect(f.tasks()[0]).toMatchObject({ state: "downloading", engineTaskId: "existing-partial", completedBytes: 50 });
  });

  it("isolates a source retry after a lost aria2 handle even when the last saved progress was zero", async () => {
    const resolveTarget = vi.fn(async () => ({ protocol: "http" as const, url: "https://cdn.example/new.zip" }));
    const f = fixture([task({ state: "paused", engineTaskId: "lost", filename: "原文件.zip" })], 1,
      { resolveTarget, requiresFreshTarget: () => true });
    vi.mocked(f.engine.status).mockResolvedValue({ state: "failed", totalBytes: 0, completedBytes: 0, speedBytesPerSecond: 0,
      files: [], errorCode: "ENGINE_TASK_NOT_FOUND" });
    await f.manager.refreshAll();
    expect(await f.repository.findById("one")).toMatchObject({ state: "paused", engineTaskId: undefined, freshOutputRequired: true });
    expect(resolveTarget).not.toHaveBeenCalled();
    const manager = new DownloadManager({ repository: f.repository, engine: () => f.engine, settings: () => f.settings,
      onChange: () => undefined, resolveTarget, requiresFreshTarget: () => true });
    await manager.resume("one");
    expect(f.engine.add).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ url: "https://cdn.example/new.zip" }),
      expect.objectContaining({ filename: expect.stringMatching(/^原文件 - 重试 .*\.zip$/) }));
    expect(await f.repository.findById("one")).toMatchObject({ state: "downloading", engineTaskId: "remote-one", freshOutputRequired: undefined });
  });

  it("records a fresh output attempt before submitting it, then isolates the next attempt if its outcome is unknown", async () => {
    const f = fixture([task({ filename: "原文件.zip" })], 1, { requiresFreshTarget: () => true });
    vi.mocked(f.engine.add).mockImplementationOnce(async () => {
      expect(await f.repository.findById("one")).toMatchObject({ state: "queued", freshOutputRequired: true });
      throw new Error("RPC response timed out");
    });
    await f.manager.refreshAll();
    expect(f.tasks()[0]).toMatchObject({ state: "failed", freshOutputRequired: true });
    await f.manager.retry("one");
    expect(f.engine.add).toHaveBeenLastCalledWith(expect.anything(), expect.objectContaining({ filename: expect.stringMatching(/^原文件 - 重试 .*\.zip$/) }));
    expect(f.tasks()[0]).toMatchObject({ state: "downloading", engineTaskId: "remote-one", freshOutputRequired: undefined });
  });

  it("cancels the newly created handle if replacement startup succeeds but its local save fails", async () => {
    const f = fixture([task({ state: "failed", engineTaskId: "old-native", completedBytes: 50 })], 1,
      { resolveTarget: async () => ({ protocol: "http", url: "https://cdn.example/new.zip" }), requiresFreshTarget: () => true });
    vi.mocked(f.engine.status).mockResolvedValue({ state: "failed", totalBytes: 100, completedBytes: 50, speedBytesPerSecond: 0, files: [] });
    const save = vi.mocked(f.repository.update).getMockImplementation()!;
    let writes = 0;
    vi.mocked(f.repository.update).mockImplementation(async (next) => {
      if (++writes === 2) throw new Error("disk full");
      return save(next);
    });
    await expect(f.manager.retry("one")).rejects.toThrow("记录保存失败");
    expect(f.engine.cancel).toHaveBeenCalledExactlyOnceWith("remote-one");
    expect(f.engine.pause).not.toHaveBeenCalled();
    expect(f.tasks()[0]).toMatchObject({ state: "failed", engineTaskId: undefined });
  });
  it("persists the native canonical directory so Android completed files remain readable and exportable", async () => {
    const declared = "/data/user/0/local.acgnhub.mobile/files/Files/Incoming";
    const canonical = "/data/data/local.acgnhub.mobile/files/Files/Incoming";
    const file = canonical + "/第一卷.txt";
    const f = fixture([task({ directory: declared, state: "downloading", engineTaskId: "active" })]);
    vi.mocked(f.engine.status).mockResolvedValue({ state: "completed", directory: canonical, totalBytes: 10, completedBytes: 10, speedBytesPerSecond: 0, files: [file] });
    await f.manager.refreshAll();
    expect(f.tasks()[0].directory).toBe(canonical);
    expect((await f.repository.findById("one"))?.directory).toBe(canonical);
    expect(getCompletedDownloadOutputs(f.tasks()[0])).toEqual([{ path: file, allowedRoot: canonical, label: "第一卷.txt" }]);
    expect(getCompletedDownloadFiles(f.tasks()[0])).toHaveLength(1);
  });

  it("passes HTTP connection preference only when adding a desktop HTTP task, never changing an existing handle", async () => {
    const f = fixture([task()]);
    const preferences = { ...f.settings, httpConnectionsPerServer: 4 };
    const manager = new DownloadManager({ repository: f.repository, engine: () => f.engine, settings: () => preferences, onChange: () => undefined });
    await manager.refreshAll();
    expect(f.engine.add).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ httpConnectionsPerServer: 4 }));
    await manager.pause("one");
    preferences.httpConnectionsPerServer = 2;
    await manager.resume("one");
    expect(f.engine.add).toHaveBeenCalledTimes(1);
    expect(f.engine.resume).toHaveBeenCalledWith("remote-one");
  });

  it.each(["mobile_http", "torrent"])("does not pass desktop HTTP split settings to %s tasks", async (kind) => {
    const f = fixture([task({ engineId: kind === "mobile_http" ? kind : "aria2", protocol: kind === "torrent" ? "torrent" : "http" })]);
    if (kind === "mobile_http") f.settings.httpDownloadEngine = "mobile_http";
    await f.manager.refreshAll();
    expect(vi.mocked(f.engine.add).mock.calls[0][1].httpConnectionsPerServer).toBeUndefined();
  });
  it("pauses and cancels queued tasks without requiring a remote task id", async () => {
    const f = fixture([task()]);
    await f.manager.pause("one");
    expect(f.tasks()[0].state).toBe("paused");
    await f.manager.cancel("one");
    expect(f.tasks()[0].state).toBe("cancelled");
    expect(f.engine.pause).not.toHaveBeenCalled();
    expect(f.engine.cancel).not.toHaveBeenCalled();
  });

  it("starts the next waiting task when the active one is paused", async () => {
    const f = fixture([task({ state: "downloading", engineTaskId: "active" }), task({ id: "two", sourceUrl: "https://example.org/two.zip" })]);
    await f.manager.pause("one");
    expect(f.tasks().map((entry) => entry.state)).toEqual(["paused", "downloading"]);
    expect(f.engine.add).toHaveBeenCalledTimes(1);
  });

  it("serializes simultaneous additions so duplicate links never reach the engine", async () => {
    const f = fixture();
    const results = await Promise.allSettled([f.manager.add("https://example.org/file.zip", "C:\\Downloads"), f.manager.add("https://example.org/file.zip#preview", "C:\\Downloads")]);
    expect(results.filter((entry) => entry.status === "fulfilled")).toHaveLength(1);
    expect(f.tasks()).toHaveLength(1);
    expect(f.engine.add).toHaveBeenCalledTimes(1);
  });

  it("preserves a paused task across an aria2 session reset", async () => {
    const f = fixture([task({ state: "paused", engineTaskId: "old" })]);
    vi.mocked(f.engine.status).mockResolvedValue({ state: "failed", errorCode: "ENGINE_TASK_NOT_FOUND", totalBytes: 0, completedBytes: 0, speedBytesPerSecond: 0, files: [] });
    await f.manager.refreshAll();
    expect(f.tasks()[0]).toMatchObject({ state: "paused", engineTaskId: undefined });
    expect(f.engine.add).not.toHaveBeenCalled();
    await f.manager.resume("one");
    expect(f.tasks()[0].state).toBe("downloading");
    expect(f.engine.add).toHaveBeenCalledTimes(1);
  });

  it("keeps a cancellation after a delayed refresh finishes", async () => {
    const f = fixture([task({ state: "downloading", engineTaskId: "active" })]);
    let resolveStatus!: (status: DownloadStatus) => void;
    let notifyStarted!: () => void;
    const started = new Promise<void>((resolve) => { notifyStarted = resolve; });
    vi.mocked(f.engine.status).mockImplementation(() => { notifyStarted(); return new Promise((resolve) => { resolveStatus = resolve; }); });
    const refresh = f.manager.refreshAll();
    await started;
    const cancellation = f.manager.cancel("one");
    resolveStatus({ state: "downloading", totalBytes: 10, completedBytes: 5, speedBytesPerSecond: 1, files: [] });
    await Promise.all([refresh, cancellation]);
    expect(f.tasks()[0].state).toBe("cancelled");
    expect(f.engine.cancel).toHaveBeenCalledTimes(1);
  });

  it.each(["pause", "cancel"] as const)("preserves a completed aria2 payload when %s arrives after the final write", async (action) => {
    const f = fixture([task({ state: "downloading", engineTaskId: "0123456789abcdef" })]);
    const transport = { request: vi.fn(async (request: Aria2RpcRequest) => request.method === "aria2.tellStatus" ? { status: "complete", totalLength: "10", completedLength: "10", files: [{ path: "C:\\Downloads\\one.zip" }] } : "OK") };
    f.resolve.mockReturnValue(new Aria2Client(transport, "http://127.0.0.1:16800/jsonrpc"));
    await expect(f.manager[action]("one")).rejects.toThrow("已完成下载");
    expect(f.tasks()[0]).toMatchObject({ state: "downloading", engineTaskId: "0123456789abcdef" });
    await f.manager.refreshAll();
    expect(f.tasks()[0]).toMatchObject({ state: "completed", files: ["C:\\Downloads\\one.zip"] });
    expect(transport.request.mock.calls.every(([request]) => request.method !== "aria2.forceRemove")).toBe(true);
  });

  it("notifies completion once, then frees the next slot", async () => {
    const f = fixture([task({ state: "downloading", engineTaskId: "active" }), task({ id: "two", sourceUrl: "https://example.org/two.zip" })]);
    vi.mocked(f.engine.status).mockResolvedValue({ state: "completed", totalBytes: 10, completedBytes: 10, speedBytesPerSecond: 0, files: ["C:\\Downloads\\one.zip"] });
    await f.manager.refreshAll();
    expect(f.tasks().map((entry) => entry.state)).toEqual(["completed", "downloading"]);
    expect(f.completed).toHaveBeenCalledTimes(1);
    vi.mocked(f.engine.status).mockResolvedValue({ state: "downloading", totalBytes: 10, completedBytes: 5, speedBytesPerSecond: 1, files: [] });
    await f.manager.refreshAll();
    expect(f.completed).toHaveBeenCalledTimes(1);
  });

  it("uses the embedded engine for new BitTorrent work without requiring external setup", async () => {
    const f = fixture();
    await f.manager.add("magnet:?xt=urn:btih:" + "a".repeat(40), "C:\\Downloads");
    expect(f.tasks()[0].engineId).toBe("aria2");
    expect(f.resolve).toHaveBeenCalledWith("aria2", undefined);
  });

  it("reports a missing external torrent without silently re-adding it", async () => {
    const f = fixture([task({ engineId: "qbittorrent", protocol: "torrent", sourceUrl: "https://example.org/a.torrent", state: "downloading", engineTaskId: "hash" })]);
    vi.mocked(f.engine.status).mockResolvedValue({ state: "failed", errorCode: "ENGINE_TASK_NOT_FOUND", error: "removed", totalBytes: 0, completedBytes: 0, speedBytesPerSecond: 0, files: [] });
    await f.manager.refreshAll();
    expect(f.tasks()[0].state).toBe("failed");
    expect(f.engine.add).not.toHaveBeenCalled();
  });

  it("re-adds a missing external torrent only after the user explicitly retries", async () => {
    const f = fixture([task({ engineId: "qbittorrent", protocol: "torrent", sourceUrl: "https://example.org/a.torrent", state: "failed", engineTaskId: "removed", errorCode: "ENGINE_TASK_NOT_FOUND" })]);
    vi.mocked(f.engine.resume).mockRejectedValue(new Error("qBittorrent 中找不到此任务，请重试下载。"));
    await f.manager.retry("one");
    expect(f.engine.resume).not.toHaveBeenCalled();
    expect(f.engine.add).toHaveBeenCalledOnce();
    expect(f.tasks()[0]).toMatchObject({ state: "downloading", engineTaskId: "remote-one", errorCode: undefined });
  });

  it.each(["downloading", "paused"] as const)("recovers an exactly missing Android record while keeping %s intent and completed files", async (state) => {
    nativeInvoke.mockReset();
    nativeInvoke.mockImplementation(async (name: string) => {
      if (name === "mobile_http_status") throw "没有找到安卓下载记录；请从资源页重新添加";
      if (name === "mobile_http_start") return { engineTaskId: "recovered-native" };
      throw new Error("Unexpected native operation: " + name);
    });
    const completedFile = "/data/private/Incoming/keep.txt";
    const f = fixture([
      task({ engineId: "mobile_http", state, engineTaskId: "missing-native", directory: "/data/private/Incoming", completedBytes: 50 }),
      task({ id: "completed", engineId: "mobile_http", state: "completed", directory: "/data/private/Incoming", files: [completedFile] }),
    ]);
    f.settings.httpDownloadEngine = "mobile_http";
    f.resolve.mockReturnValue(new MobileHttpClient());
    await f.manager.refreshAll();
    expect(f.tasks()[0]).toMatchObject({ state: state === "paused" ? "paused" : "downloading", engineTaskId: state === "paused" ? undefined : "recovered-native", completedBytes: state === "paused" ? 50 : 0 });
    expect(f.tasks()[1]).toMatchObject({ state: "completed", files: [completedFile] });
    expect(nativeInvoke.mock.calls.filter(([name]) => name === "mobile_http_start")).toHaveLength(state === "paused" ? 0 : 1);
  });

  it("recreates a missing Android handle when resumed before its next status poll", async () => {
    nativeInvoke.mockReset();
    nativeInvoke.mockImplementation(async (name: string) => {
      if (name === "mobile_http_status") return { engineTaskId: "lost-native", state: "paused", totalBytes: 100, completedBytes: 30, speedBytesPerSecond: 0, files: [] };
      if (name === "mobile_http_resume") throw "没有找到安卓下载记录；请从资源页重新添加";
      if (name === "mobile_http_start") return { engineTaskId: "new-native" };
      throw new Error("Unexpected native operation: " + name);
    });
    const f = fixture([task({ engineId: "mobile_http", state: "paused", engineTaskId: "lost-native", completedBytes: 30 })]);
    f.settings.httpDownloadEngine = "mobile_http";
    f.resolve.mockReturnValue(new MobileHttpClient());
    await f.manager.resume("one");
    expect(f.tasks()[0]).toMatchObject({ state: "downloading", engineTaskId: "new-native", completedBytes: 0 });
    expect(nativeInvoke.mock.calls.filter(([name]) => name === "mobile_http_status")).toHaveLength(1);
    expect(nativeInvoke.mock.calls.filter(([name]) => name === "mobile_http_resume")).toHaveLength(1);
    expect(nativeInvoke.mock.calls.filter(([name]) => name === "mobile_http_start")).toHaveLength(1);
  });

  it.each(["pause", "cancel"] as const)("preserves the user's %s intent when the native Android record has vanished", async (action) => {
    nativeInvoke.mockReset().mockRejectedValue("没有找到安卓下载记录；请从资源页重新添加");
    const f = fixture([task({ engineId: "mobile_http", state: "downloading", engineTaskId: "lost-native" })]);
    f.settings.httpDownloadEngine = "mobile_http";
    f.resolve.mockReturnValue(new MobileHttpClient());
    await f.manager[action]("one");
    expect(f.tasks()[0]).toMatchObject({ state: action === "pause" ? "paused" : "cancelled", engineTaskId: undefined });
    expect(nativeInvoke.mock.calls.filter(([name]) => name === "mobile_http_start")).toHaveLength(0);
  });

  it.each(["安卓下载记录损坏", "读取安卓下载记录失败：Permission denied", "没有找到安卓下载记录；请从资源页重新添加 (permission)"])("does not treat a different Android control failure as a missing record: %s", async (message) => {
    for (const action of ["resume", "pause", "cancel"] as const) {
      nativeInvoke.mockReset().mockRejectedValue(new Error(message));
      const f = fixture([task({ engineId: "mobile_http", state: action === "resume" ? "paused" : "downloading", engineTaskId: "retain-native" })]);
      f.settings.httpDownloadEngine = "mobile_http";
      f.resolve.mockReturnValue(new MobileHttpClient());
      if (action === "resume") {
        await f.manager.resume("one");
        expect(f.tasks()[0]).toMatchObject({ state: "failed", engineTaskId: "retain-native", error: message });
      } else {
        await expect(f.manager[action]("one")).rejects.toThrow(message);
        expect(f.tasks()[0]).toMatchObject({ state: "downloading", engineTaskId: "retain-native" });
      }
      expect(nativeInvoke.mock.calls.filter(([name]) => name === "mobile_http_start")).toHaveLength(0);
    }
  });

  it.each(["安卓下载记录损坏", "读取下载记录失败：Permission denied", "连接下载来源失败", "没有找到安卓下载记录；请从资源页重新添加 (permission)"])("does not recreate an Android download for a different native failure: %s", async (message) => {
    nativeInvoke.mockReset();
    nativeInvoke.mockRejectedValueOnce(new Error(message));
    const f = fixture([task({ engineId: "mobile_http", state: "downloading", engineTaskId: "retain-native", completedBytes: 50 })]);
    f.settings.httpDownloadEngine = "mobile_http";
    f.resolve.mockReturnValue(new MobileHttpClient());
    await f.manager.refreshAll();
    expect(f.tasks()[0]).toMatchObject({ state: "downloading", engineTaskId: "retain-native", completedBytes: 50, error: message });
    expect(nativeInvoke).toHaveBeenCalledExactlyOnceWith("mobile_http_status", { taskId: "retain-native" });
  });

  it("stops a newly started remote job when its local record cannot be saved", async () => {
    const f = fixture([task()]);
    vi.mocked(f.repository.update).mockRejectedValueOnce(new Error("disk full"));
    await expect(f.manager.refreshAll()).rejects.toThrow("记录保存失败");
    expect(f.engine.cancel).toHaveBeenCalledWith("remote-one");
    expect(f.tasks()[0]).toMatchObject({ state: "failed", engineTaskId: undefined });
    await f.manager.refreshAll();
    expect(f.engine.add).toHaveBeenCalledTimes(1);
  });

  it("keeps an existing job bound to its saved endpoint after settings change", async () => {
    const f = fixture([task({ state: "downloading", engineTaskId: "active", engineEndpoint: "http://127.0.0.1:6800/jsonrpc" })]);
    f.settings.aria2Endpoint = "http://127.0.0.1:16800/jsonrpc";
    await f.manager.refreshAll();
    expect(f.resolve).toHaveBeenCalledWith("aria2", "http://127.0.0.1:6800/jsonrpc");
    expect(f.tasks()[0].engineEndpoint).toBe("http://127.0.0.1:6800/jsonrpc");
  });

  it("does not cancel a user-retried job on restart after a previous storage failure", async () => {
    const values = new Map<string, string>();
    vi.stubGlobal("localStorage", { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => values.set(key, value) });
    const f = fixture([task({ state: "downloading", engineTaskId: "old" })]);
    await f.manager.initialize();
    vi.mocked(f.repository.update).mockRejectedValueOnce(new Error("disk full"));
    await expect(f.manager.cancel("one")).rejects.toThrow("disk full");
    expect(f.tasks()[0].state).toBe("cancelled");
    await f.manager.retry("one");
    let restored: DownloadTask[] = [];
    const restarted = new DownloadManager({ repository: f.repository, engine: () => f.engine, settings: () => f.settings, onChange: (next) => { restored = next; } });
    await restarted.initialize();
    expect(restored[0]).toMatchObject({ state: "downloading", engineTaskId: "remote-one" });
  });

  it("persists the torrent content GID so future controls target the actual files", async () => {
    const f = fixture([task({ state: "downloading", engineTaskId: "metadata", protocol: "torrent", sourceUrl: "https://example.org/a.torrent" })]);
    vi.mocked(f.engine.status).mockResolvedValue({ state: "downloading", engineTaskId: "content", totalBytes: 1000, completedBytes: 1, speedBytesPerSecond: 2, files: ["C:\\Downloads\\one.mkv"] });
    await f.manager.refreshAll();
    expect(f.tasks()[0].engineTaskId).toBe("content");
    await f.manager.pause("one");
    expect(f.engine.pause).toHaveBeenCalledWith("content");
  });

  it("fails one invalid engine configuration without blocking the next valid job", async () => {
    const f = fixture([task({ engineEndpoint: "http://external.invalid/jsonrpc" }), task({ id: "two", sourceUrl: "https://example.org/two.zip", engineEndpoint: "http://127.0.0.1:16800/jsonrpc" })]);
    f.resolve.mockImplementation((_id, endpoint) => {
      if (endpoint?.includes("external.invalid")) throw new Error("本机地址无效");
      return f.engine;
    });
    await f.manager.refreshAll();
    expect(f.tasks().map((entry) => entry.state)).toEqual(["failed", "downloading"]);
  });

  it("passes the original protocol and persists detailed BT diagnostics on refresh", async () => {
    const f = fixture([task({ state: "downloading", engineTaskId: "metadata", protocol: "magnet", sourceUrl: "magnet:?xt=urn:btih:" + "a".repeat(40) })]);
    vi.mocked(f.engine.status).mockResolvedValue({ state: "downloading", stage: "fetching_metadata", totalBytes: 0, completedBytes: 0, speedBytesPerSecond: 0,
      connections: 2, peers: 2, seeders: 0, infoHash: "a".repeat(40), files: [] });
    await f.manager.refreshAll();
    expect(f.engine.status).toHaveBeenCalledWith("metadata", { protocol: "magnet" });
    expect(f.tasks()[0]).toMatchObject({ stage: "fetching_metadata", peers: 2, seeders: 0, infoHash: "a".repeat(40) });
    expect(f.repository.update).toHaveBeenLastCalledWith(expect.objectContaining({ stage: "fetching_metadata", peers: 2 }));
  });

  it("keeps downloaded bytes and files on an engine connection failure and clears the stale error after recovery", async () => {
    const f = fixture([task({ state: "downloading", stage: "downloading", engineTaskId: "active", totalBytes: 1000, completedBytes: 500, speedBytesPerSecond: 100, files: ["C:\\Downloads\\episode.mkv"] })]);
    vi.mocked(f.engine.status).mockRejectedValueOnce(new Error("connection refused"));
    await f.manager.refreshAll();
    expect(f.tasks()[0]).toMatchObject({ state: "downloading", stage: "downloading", totalBytes: 1000, completedBytes: 500, files: ["C:\\Downloads\\episode.mkv"], speedBytesPerSecond: 0, errorCode: "ENGINE_UNREACHABLE" });
    vi.mocked(f.engine.status).mockResolvedValue({ state: "downloading", stage: "connecting", totalBytes: 1000, completedBytes: 500, speedBytesPerSecond: 0, files: ["C:\\Downloads\\episode.mkv"] });
    await f.manager.refreshAll();
    expect(f.tasks()[0].errorCode).toBeUndefined();
    expect(f.tasks()[0].error).toBeUndefined();
    expect(f.tasks()[0].stage).toBe("connecting");
  });

  it("distinguishes invalid or unauthorized status responses from network disconnection", async () => {
    const f = fixture([task({ state: "downloading", engineTaskId: "active", completedBytes: 7 })]);
    vi.mocked(f.engine.status).mockRejectedValueOnce(new Error("Unauthorized"));
    await f.manager.refreshAll();
    expect(f.tasks()[0]).toMatchObject({ state: "downloading", completedBytes: 7, errorCode: "ENGINE_STATUS_UNAVAILABLE", error: "Unauthorized" });
    expect(f.engine.add).not.toHaveBeenCalled();
  });

  it("recovers old aria2 missing-GID failures on startup without reviving removed external torrents", async () => {
    const f = fixture([task({ state: "failed", engineTaskId: "old", errorCode: "ENGINE_TASK_NOT_FOUND", completedBytes: 50 }),
      task({ id: "external", engineId: "qbittorrent", protocol: "torrent", state: "failed", errorCode: "ENGINE_TASK_NOT_FOUND", sourceUrl: "https://example.org/external.torrent" })]);
    await f.manager.initialize();
    expect(f.tasks()[0]).toMatchObject({ state: "queued", engineTaskId: undefined, completedBytes: 50 });
    expect(f.tasks()[1].state).toBe("failed");
    await f.manager.refreshAll();
    expect(f.engine.add).toHaveBeenCalledOnce();
    expect(f.tasks()[0]).toMatchObject({ state: "downloading", engineTaskId: "remote-one" });
    expect(f.tasks()[1].state).toBe("failed");
  });

  it("recreates a missing aria2 handle when the user resumes, while preserving the original URL and directory", async () => {
    const f = fixture([task({ state: "paused", engineTaskId: "old", completedBytes: 50 })]);
    vi.mocked(f.engine.resume).mockRejectedValueOnce(new Error("GID old is not found"));
    await f.manager.resume("one");
    expect(f.engine.add).toHaveBeenCalledWith(expect.objectContaining({ url: "https://example.org/one.zip" }), expect.objectContaining({ directory: "C:\\Downloads" }));
    expect(f.tasks()[0]).toMatchObject({ state: "downloading", engineTaskId: "remote-one", completedBytes: 50 });
  });

  it("honors a user's pause after the metadata parent has generated an active content child", async () => {
    const f = fixture([task({ state: "paused", engineTaskId: "metadata", protocol: "torrent", sourceUrl: "https://example.org/episode.torrent" })]);
    vi.mocked(f.engine.status).mockResolvedValue({ state: "downloading", engineTaskId: "content", stage: "downloading", totalBytes: 1000, completedBytes: 20, speedBytesPerSecond: 100,
      files: ["C:\\Downloads\\episode.mkv"] });
    await f.manager.refreshAll();
    expect(f.engine.pause).toHaveBeenCalledWith("content");
    expect(f.tasks()[0]).toMatchObject({ state: "paused", engineTaskId: "content", completedBytes: 20, speedBytesPerSecond: 0, stage: undefined });
    expect(f.engine.resume).not.toHaveBeenCalled();
  });

  it("can retain a paused intent when the engine GID has already disappeared", async () => {
    const f = fixture([task({ state: "downloading", engineTaskId: "old" })]);
    vi.mocked(f.engine.pause).mockRejectedValueOnce(new Error("GID old not found"));
    await f.manager.pause("one");
    expect(f.tasks()[0]).toMatchObject({ state: "paused", engineTaskId: undefined, stage: undefined });
    expect(f.engine.add).not.toHaveBeenCalled();
  });

  it("synchronizes active job limits once per settings or handle change, including disabling a previous limit", async () => {
    const f = fixture([task({ state: "downloading", engineTaskId: "active" })]);
    f.engine.applySettings = vi.fn(async () => undefined);
    await f.manager.refreshAll();
    await f.manager.refreshAll();
    expect(f.engine.applySettings).toHaveBeenCalledTimes(1);
    f.settings.maxConcurrentDownloads = 8;
    f.settings.speedLimitBytesPerSecond = 2048;
    await f.manager.refreshAll();
    expect(f.engine.applySettings).toHaveBeenLastCalledWith({ maxConcurrentDownloads: 8, speedLimitBytesPerSecond: 2048 }, ["active"]);
    f.settings.speedLimitBytesPerSecond = 0;
    await f.manager.refreshAll();
    expect(f.engine.applySettings).toHaveBeenLastCalledWith({ maxConcurrentDownloads: 8, speedLimitBytesPerSecond: 0 }, ["active"]);
    await f.manager.add("https://example.org/two.zip", "C:\\Downloads");
    await f.manager.refreshAll();
    expect(f.engine.applySettings).toHaveBeenCalledTimes(4);
    expect(vi.mocked(f.engine.applySettings).mock.calls.at(-1)?.[1]).toEqual(expect.arrayContaining(["active", "remote-one"]));
  });

  it("continues progress polling when settings synchronization fails and retries that synchronization", async () => {
    const f = fixture([task({ state: "downloading", engineTaskId: "active" })]);
    f.engine.applySettings = vi.fn().mockRejectedValueOnce(new Error("RPC options temporarily unavailable")).mockResolvedValue(undefined);
    await expect(f.manager.refreshAll()).rejects.toThrow("设置未能同步");
    expect(f.tasks()[0]).toMatchObject({ completedBytes: 10, speedBytesPerSecond: 5, state: "downloading" });
    expect(f.engine.status).toHaveBeenCalledOnce();
    await f.manager.refreshAll();
    expect(f.engine.applySettings).toHaveBeenCalledTimes(2);
  });

  it("polls beyond a slow first group without exceeding six simultaneous status reads", async () => {
    const f = fixture(Array.from({ length: 8 }, (_, index) => task({ id: String(index), state: "downloading", engineTaskId: String(index), dedupeKey: String(index) })));
    let release!: () => void;
    const slow = new Promise<void>((resolve) => { release = resolve; });
    let inFlight = 0;
    let peak = 0;
    vi.mocked(f.engine.status).mockImplementation(async (id) => {
      peak = Math.max(peak, ++inFlight);
      try {
        if (id === "0") await slow;
        else await Promise.resolve();
        return { state: "downloading", totalBytes: 100, completedBytes: Number(id) + 10, speedBytesPerSecond: 1, files: [] };
      } finally { inFlight--; }
    });
    const refresh = f.manager.refreshAll();
    try {
      await vi.waitFor(() => expect(f.tasks().find((row) => row.id === "7")?.completedBytes).toBe(17));
      expect(f.tasks()[0].completedBytes).toBe(0);
      expect(peak).toBeLessThanOrEqual(6);
    } finally { release(); await refresh; }
    expect(f.engine.status).toHaveBeenCalledTimes(8);
  });

  it("shares six status slots between overlapping manual and background refreshes after new jobs are added", async () => {
    const f = fixture(Array.from({ length: 6 }, (_, index) => task({ id: `old-${index}`, state: "downloading",
      engineTaskId: `old-${index}`, sourceUrl: `https://example.org/old-${index}.zip`, dedupeKey: `old-${index}` })), 12);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    let inFlight = 0;
    let peak = 0;
    vi.mocked(f.engine.status).mockImplementation(async () => {
      peak = Math.max(peak, ++inFlight);
      try {
        await gate;
        return { state: "downloading", totalBytes: 100, completedBytes: 10, speedBytesPerSecond: 0, files: [] };
      } finally { inFlight--; }
    });
    vi.mocked(f.engine.add).mockImplementation(async (target) => target.url.split("/").pop()!);
    const manual = f.manager.refreshAll();
    let background: Promise<void> | undefined;
    try {
      await vi.waitFor(() => expect(f.engine.status).toHaveBeenCalledTimes(6));
      await Promise.all(Array.from({ length: 6 }, (_, index) => f.manager.add(`https://example.org/new-${index}.zip`, "C:\\Downloads")));
      background = f.manager.refreshAll({ background: true });
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(peak).toBe(6);
      expect(f.engine.status).toHaveBeenCalledTimes(6);
    } finally { release(); await Promise.all([manual, background]); }
    expect(peak).toBe(6);
    expect(f.engine.add).toHaveBeenCalledTimes(6);
    expect(vi.mocked(f.engine.status).mock.calls.some(([id]) => id === "new-5.zip")).toBe(true);
  });

  it("refreshes an existing job while a new source URL is still being resolved", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const resolveTarget = vi.fn(async () => {
      await gate;
      return { protocol: "http" as const, url: "https://cdn.example.test/queued.zip" };
    });
    const f = fixture([task({ state: "downloading", engineTaskId: "active" }),
      task({ id: "queued", sourceUrl: "https://example.org/queued.zip", dedupeKey: "queued" })], 2, { resolveTarget });
    const refresh = f.manager.refreshAll();
    try {
      await vi.waitFor(() => expect(resolveTarget).toHaveBeenCalledTimes(1));
      await vi.waitFor(() => expect(f.tasks()[0].completedBytes).toBe(10));
      expect(f.tasks()[1].state).toBe("queued");
      expect(f.engine.add).not.toHaveBeenCalled();
    } finally { release(); await refresh; }
    expect(f.engine.add).toHaveBeenCalledTimes(1);
  });

  it("starts the next download as soon as any slot is freed even if another status read is slow", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const f = fixture([task({ state: "downloading", engineTaskId: "slow" }),
      task({ id: "finishing", state: "downloading", engineTaskId: "finishing", dedupeKey: "finishing" }),
      task({ id: "queued", dedupeKey: "queued" })], 2);
    vi.mocked(f.engine.status).mockImplementation(async (id) => {
      if (id === "slow") await gate;
      return { state: id === "finishing" ? "completed" : "downloading", totalBytes: 100, completedBytes: id === "finishing" ? 100 : 50,
        speedBytesPerSecond: 0, files: [] };
    });
    const refresh = f.manager.refreshAll();
    try {
      await vi.waitFor(() => expect(f.tasks().find((row) => row.id === "queued")?.state).toBe("downloading"));
      expect(f.tasks()[0].completedBytes).toBe(0);
      expect(f.completed).toHaveBeenCalledTimes(1);
    } finally { release(); await refresh; }
    expect(f.engine.add).toHaveBeenCalledTimes(1);
  });

  it("finishes background refreshes so later polls can free a slot while another source is still resolving", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const resolveTarget = vi.fn(async (entry: DownloadTask) => {
      if (entry.id === "slow") await gate;
      return { protocol: "http" as const, url: entry.sourceUrl };
    });
    const f = fixture([task({ id: "active", state: "downloading", engineTaskId: "active" }),
      task({ id: "slow", dedupeKey: "slow", sourceUrl: "https://example.org/slow.zip" }),
      task({ id: "waiting", dedupeKey: "waiting", sourceUrl: "https://example.org/waiting.zip" })], 2, { resolveTarget });
    let finished = false;
    let backgroundFinished = false;
    let progress = 10;
    vi.mocked(f.engine.status).mockImplementation(async (id) => ({ state: id === "active" && finished ? "completed" : "downloading",
      totalBytes: 100, completedBytes: finished ? 100 : progress, speedBytesPerSecond: 0, files: [] }));
    const background = f.manager.refreshAll({ background: true }).then(() => { backgroundFinished = true; });
    try {
      await vi.waitFor(() => expect(backgroundFinished).toBe(true));
      expect(resolveTarget).toHaveBeenCalledTimes(1);
      expect(f.tasks().map((row) => row.state)).toEqual(["downloading", "queued", "queued"]);
      for (const bytes of [20, 30]) {
        progress = bytes;
        await f.manager.refreshAll({ background: true });
        expect(f.tasks().find((row) => row.id === "active")?.completedBytes).toBe(bytes);
        expect(resolveTarget).toHaveBeenCalledTimes(1);
      }
      finished = true;
      await f.manager.refreshAll({ background: true });
      await vi.waitFor(() => expect(f.tasks().find((row) => row.id === "waiting")?.state).toBe("downloading"));
      expect(f.completed).toHaveBeenCalledTimes(1);
      expect(f.engine.add).toHaveBeenCalledTimes(1);
      expect(resolveTarget.mock.calls.map(([row]) => row.id)).toEqual(["slow", "waiting"]);
    } finally { release(); await background; await f.manager.refreshAll(); }
  });

  it.each([false, true])("surfaces a delayed background startup storage fault on the next refresh (background=%s)", async (background) => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const f = fixture([task()], 1, { resolveTarget: async (entry) => {
      await gate;
      return { protocol: "http", url: entry.sourceUrl };
    } });
    vi.mocked(f.repository.update).mockRejectedValueOnce(new Error("disk full"));
    try {
      await f.manager.refreshAll({ background: true });
      expect(f.engine.add).not.toHaveBeenCalled();
      release();
      await vi.waitFor(() => expect(f.tasks()[0].state).toBe("failed"));
      await expect(f.manager.refreshAll({ background })).rejects.toThrow("记录保存失败");
      await expect(f.manager.refreshAll({ background })).resolves.toBeUndefined();
      expect(f.engine.cancel).toHaveBeenCalledExactlyOnceWith("remote-one");
      expect(f.engine.add).toHaveBeenCalledTimes(1);
    } finally { release(); }
  });

  it("keeps background progress and queue refill running while a manual refresh awaits a slow source", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const f = fixture([task({ id: "active", state: "downloading", engineTaskId: "active" }),
      task({ id: "slow", dedupeKey: "slow", sourceUrl: "https://example.org/slow.zip" }),
      task({ id: "waiting", dedupeKey: "waiting", sourceUrl: "https://example.org/waiting.zip" })], 2,
    { resolveTarget: async (entry) => {
      if (entry.id === "slow") await gate;
      return { protocol: "http", url: entry.sourceUrl };
    } });
    let progress = 10;
    vi.mocked(f.engine.status).mockImplementation(async (id) => ({ state: id === "active" && progress === 100 ? "completed" : "downloading",
      totalBytes: 100, completedBytes: progress, speedBytesPerSecond: 0, files: [] }));
    await f.manager.refreshAll({ background: true });
    progress = 20;
    let manualFinished = false;
    const manual = f.manager.refreshAll().then(() => { manualFinished = true; });
    let background: Promise<void> | undefined;
    let backgroundFinished = false;
    try {
      await vi.waitFor(() => expect(f.tasks().find((row) => row.id === "active")?.completedBytes).toBe(20));
      progress = 100;
      background = f.manager.refreshAll({ background: true }).then(() => { backgroundFinished = true; });
      await vi.waitFor(() => expect(backgroundFinished).toBe(true));
      await vi.waitFor(() => expect(f.tasks().find((row) => row.id === "waiting")?.state).toBe("downloading"));
      expect(f.tasks().find((row) => row.id === "active")?.state).toBe("completed");
      expect(manualFinished).toBe(false);
      expect(f.completed).toHaveBeenCalledTimes(1);
      expect(f.engine.add).toHaveBeenCalledTimes(1);
    } finally { release(); await Promise.all([manual, background]); }
  });

  it("skips a queued handle that starts resolving after the background poll snapshot was taken", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const resolveTarget = vi.fn(async (entry: DownloadTask) => {
      await gate;
      return { protocol: "http" as const, url: entry.sourceUrl };
    });
    const f = fixture([task({ id: "finishing", state: "downloading", engineTaskId: "finishing" }),
      task({ id: "active", state: "downloading", engineTaskId: "active" }),
      ...Array.from({ length: 4 }, (_, index) => task({ id: `paused-${index}`, state: "paused", engineTaskId: `paused-${index}` })),
      task({ id: "retry", sourceUrl: "https://example.org/retry.zip", engineTaskId: "retry" })], 2,
    { resolveTarget, requiresFreshTarget: (entry) => entry.id === "retry" });
    vi.mocked(f.engine.status).mockImplementation(async (id) => ({
      state: id === "finishing" ? "completed" : id === "active" ? "downloading" : id === "retry" ? "failed" : "paused",
      totalBytes: 100, completedBytes: id === "finishing" ? 100 : 10, speedBytesPerSecond: 0, files: [],
    }));
    let backgroundFinished = false;
    const background = f.manager.refreshAll({ background: true }).then(() => { backgroundFinished = true; });
    try {
      await vi.waitFor(() => expect(resolveTarget).toHaveBeenCalledTimes(1));
      await vi.waitFor(() => expect(backgroundFinished).toBe(true));
      expect(f.tasks().find((row) => row.id === "finishing")?.state).toBe("completed");
      expect(f.tasks().find((row) => row.id === "retry")?.state).toBe("queued");
      expect(f.engine.add).not.toHaveBeenCalled();
    } finally { release(); await background; await f.manager.refreshAll(); }
  });

  it("keeps manual refresh waiting for an existing background start and reports its storage fault once", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const f = fixture([task()], 1, { resolveTarget: async (entry) => {
      await gate;
      return { protocol: "http", url: entry.sourceUrl };
    } });
    vi.mocked(f.repository.update).mockRejectedValueOnce(new Error("disk full"));
    await f.manager.refreshAll({ background: true });
    let manualFinished = false;
    const manual = f.manager.refreshAll().finally(() => { manualFinished = true; });
    const rejected = expect(manual).rejects.toThrow("记录保存失败");
    try {
      await Promise.resolve();
      await Promise.resolve();
      expect(manualFinished).toBe(false);
    } finally { release(); await rejected; }
    await expect(f.manager.refreshAll({ background: true })).resolves.toBeUndefined();
    expect(f.engine.cancel).toHaveBeenCalledExactlyOnceWith("remote-one");
  });

  it("does not report a manual startup storage fault again after background polling joins its startup", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const resolveTarget = vi.fn(async (entry: DownloadTask) => {
      await gate;
      return { protocol: "http" as const, url: entry.sourceUrl };
    });
    const f = fixture([task()], 1, { resolveTarget });
    vi.mocked(f.repository.update).mockRejectedValueOnce(new Error("disk full"));
    const manual = f.manager.refreshAll();
    const rejected = expect(manual).rejects.toThrow("记录保存失败");
    try {
      await vi.waitFor(() => expect(resolveTarget).toHaveBeenCalledTimes(1));
      await f.manager.refreshAll({ background: true });
    } finally { release(); await rejected; }
    await expect(f.manager.refreshAll({ background: true })).resolves.toBeUndefined();
    expect(f.engine.cancel).toHaveBeenCalledExactlyOnceWith("remote-one");
    expect(f.engine.add).toHaveBeenCalledTimes(1);
  });

  it("uses free startup slots while a source is slow, including a slot freed by a failed startup", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const resolveTarget = vi.fn(async (entry: DownloadTask) => {
      if (entry.id === "slow") await gate;
      if (entry.id === "unavailable") throw new Error("来源暂时不可用");
      return { protocol: "http" as const, url: entry.sourceUrl };
    });
    const f = fixture(["slow", "unavailable", "fast", "waiting"].map((id) => task({ id, dedupeKey: id, sourceUrl: `https://example.org/${id}.zip` })),
      2, { resolveTarget });
    const refresh = f.manager.refreshAll();
    try {
      await vi.waitFor(() => expect(f.tasks().find((row) => row.id === "fast")?.state).toBe("downloading"));
      expect(f.tasks().map((row) => row.state)).toEqual(["queued", "failed", "downloading", "queued"]);
      expect(resolveTarget.mock.calls.map(([row]) => row.id)).toEqual(["slow", "unavailable", "fast"]);
      expect(f.engine.add).toHaveBeenCalledTimes(1);
    } finally { release(); await refresh; }
    expect(f.tasks().map((row) => row.state)).toEqual(["downloading", "failed", "downloading", "queued"]);
    expect(f.engine.add).toHaveBeenCalledTimes(2);
  });

  it("wakes the scheduler for a newly queued task during an unrelated start", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const resolveTarget = vi.fn(async (entry: DownloadTask) => {
      if (entry.id === "slow") await gate;
      return { protocol: "http" as const, url: entry.sourceUrl };
    });
    const f = fixture([task({ id: "slow" }), task({ id: "paused", state: "paused", engineTaskId: "partial" })], 2, { resolveTarget });
    const refresh = f.manager.refreshAll();
    let resume: Promise<void> | undefined;
    let resumed = false;
    try {
      await vi.waitFor(() => expect(resolveTarget).toHaveBeenCalledTimes(1));
      resume = f.manager.resume("paused").then(() => { resumed = true; });
      await vi.waitFor(() => expect(f.tasks().find((row) => row.id === "paused")?.state).toBe("downloading"));
      expect(f.engine.resume).toHaveBeenCalledExactlyOnceWith("partial");
      expect(f.engine.add).not.toHaveBeenCalled();
      await vi.waitFor(() => expect(resumed).toBe(true));
    } finally { release(); await Promise.all([refresh, resume]); }
    expect(f.engine.resume).toHaveBeenCalledTimes(1);
    expect(f.engine.add).toHaveBeenCalledTimes(1);
  });

  it("returns a later startup failure and fills its slot before an earlier source resolves", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    let fail!: () => void;
    const failing = new Promise<void>((resolve) => { fail = resolve; });
    const resolveTarget = vi.fn(async (entry: DownloadTask) => {
      if (entry.id === "slow") await gate;
      if (entry.sourceUrl.endsWith("bad.zip")) { await failing; throw new Error("来源读取失败"); }
      return { protocol: "http" as const, url: entry.sourceUrl };
    });
    const f = fixture([task({ id: "slow" })], 2, { resolveTarget });
    const operations: Promise<unknown>[] = [f.manager.refreshAll()];
    try {
      await vi.waitFor(() => expect(resolveTarget).toHaveBeenCalledTimes(1));
      let failure: unknown;
      operations.push(f.manager.add("https://example.org/bad.zip", "C:\\Downloads").catch((cause) => { failure = cause; }));
      await vi.waitFor(() => expect(resolveTarget).toHaveBeenCalledTimes(2));
      operations.push(f.manager.add("https://example.org/fast.zip", "C:\\Downloads"));
      await vi.waitFor(() => expect(f.tasks().find((row) => row.filename === "fast.zip")?.state).toBe("queued"));
      fail();
      await vi.waitFor(() => expect(f.tasks().find((row) => row.filename === "fast.zip")?.state).toBe("downloading"));
      expect(failure).toEqual(new Error("来源读取失败"));
      expect(f.engine.add).toHaveBeenCalledTimes(1);
      expect(resolveTarget.mock.calls.map(([entry]) => entry.sourceUrl)).toEqual([
        "https://example.org/one.zip", "https://example.org/bad.zip", "https://example.org/fast.zip",
      ]);
    } finally { fail(); release(); await Promise.all(operations); }
  });

  it("does not rewrite paused jobs whose engine snapshots are unchanged", async () => {
    const files = ["C:\\Downloads\\one.zip"];
    const f = fixture([task({ state: "paused", engineTaskId: "paused", totalBytes: 100, completedBytes: 10, files })]);
    vi.mocked(f.engine.status).mockImplementation(async () => ({ state: "paused", totalBytes: 100, completedBytes: 10,
      speedBytesPerSecond: 0, files: [...files] }));
    await f.manager.refreshAll();
    await f.manager.refreshAll();
    expect(f.engine.status).toHaveBeenCalledTimes(2);
    expect(f.repository.update).not.toHaveBeenCalled();
    expect(f.tasks()[0].updatedAt).toBe("2026-10-01");
    vi.mocked(f.engine.status).mockResolvedValueOnce({ state: "completed", totalBytes: 100, completedBytes: 100,
      speedBytesPerSecond: 0, files });
    await f.manager.refreshAll();
    expect(f.repository.update).toHaveBeenCalledTimes(1);
    expect(f.completed).toHaveBeenCalledTimes(1);
  });

  it("preserves known payload progress while reacquiring metadata, then accepts the content GID's actual resumed counters", async () => {
    for (const stage of ["fetching_torrent", "fetching_metadata"] as const) {
      const files = ["C:\\Downloads\\episode.mp4"];
      const f = fixture([task({ protocol: stage === "fetching_torrent" ? "torrent" : "magnet", state: "downloading", stage: "connecting", engineTaskId: "metadata",
        totalBytes: 416074928, completedBytes: 27279360, filename: "episode.mp4", files, infoHash: "a".repeat(40) })]);
      vi.mocked(f.engine.status).mockResolvedValue({ state: "downloading", stage, totalBytes: 9736, completedBytes: 9736, speedBytesPerSecond: 9736,
        filename: "episode.torrent", files: ["C:\\Downloads\\episode.torrent"] });
      await f.manager.refreshAll();
      await f.manager.refreshAll();
      expect(f.tasks()[0]).toMatchObject({ stage, totalBytes: 416074928, completedBytes: 27279360, files, filename: "episode.mp4", speedBytesPerSecond: 0, infoHash: "a".repeat(40) });
      vi.mocked(f.engine.status).mockResolvedValue({ state: "downloading", stage: "checking", engineTaskId: "content", totalBytes: 416074928, completedBytes: 20000000,
        speedBytesPerSecond: 0, files, verifiedBytes: 20000000 });
      await f.manager.refreshAll();
      expect(f.tasks()[0]).toMatchObject({ engineTaskId: "content", stage: "checking", completedBytes: 20000000, verifiedBytes: 20000000, files });
    }
  });
});

describe("recovering an unanswered managed aria2 submission", () => {
  const gid = "0123456789abcdef";
  const stable = "https://www.letmoe.com/resource/16273?acgn_file=40091";
  const resolved = { protocol: "http" as const, url: "https://cdn.example.test/one.zip?signature=private", filename: "作品.zip" };
  const reservedPath = "C:/Downloads/作品.zip";
  const setup = (initial: Partial<DownloadTask> = {}) => {
    const resolveTarget = vi.fn(async () => resolved);
    const f = fixture([task({ sourceUrl: stable, filename: "作品.zip", ...initial })], 1,
      { resolveTarget, requiresFreshTarget: () => true });
    const inspect = vi.fn<NonNullable<DownloadEngine["inspectReservedTask"]>>();
    f.engine.reserveTaskId = vi.fn(() => gid);
    f.engine.inspectReservedTask = inspect;
    return { ...f, resolveTarget, inspect };
  };
  const native = (state: DownloadStatus["state"], files = [reservedPath]): DownloadStatus => ({
    engineTaskId: gid, state, files, totalBytes: 100, completedBytes: state === "completed" ? 100 : 20,
    speedBytesPerSecond: state === "downloading" ? 3 : 0, stage: state === "completed" ? "completed" : "downloading",
  });

  it.each(["downloading", "completed"] as const)("journals before submit and adopts the %s task after losing the response", async (state) => {
    const f = setup();
    f.inspect.mockResolvedValue(native(state));
    vi.mocked(f.engine.status).mockResolvedValue(native(state));
    vi.mocked(f.engine.add).mockImplementation(async (_target, options) => {
      const saved = await f.repository.findById("one");
      expect(saved).toMatchObject({ pendingAria2: { id: gid, filenames: ["作品.zip"] }, sourceUrl: stable, filename: "作品.zip" });
      expect(options).toMatchObject({ engineTaskId: gid, filename: "作品.zip" });
      expect(JSON.stringify(saved)).not.toContain("signature=private");
      throw new Error("connection interrupted after submit");
    });
    await f.manager.refreshAll();
    expect(f.tasks()[0]).toMatchObject({ state, engineTaskId: gid, sourceUrl: stable, pendingAria2: undefined });
    await f.manager.refreshAll();
    expect(f.engine.add).toHaveBeenCalledTimes(1);
    expect(f.inspect).toHaveBeenCalledExactlyOnceWith(gid);
    expect(f.completed).toHaveBeenCalledTimes(state === "completed" ? 1 : 0);
  });

  it("recovers a saved reservation after relaunch without resolving the source again", async () => {
    const f = setup({ pendingAria2: { id: gid, filenames: ["作品.zip"] }, freshOutputRequired: true });
    f.inspect.mockResolvedValue(native("completed"));
    await f.manager.refreshAll();
    expect(f.tasks()[0]).toMatchObject({ state: "completed", engineTaskId: gid, tempPath: reservedPath });
    expect(f.completed).toHaveBeenCalledTimes(1);
    expect(f.engine.add).not.toHaveBeenCalled();
    expect(f.resolveTarget).not.toHaveBeenCalled();
  });

  it.each([new Error("Unauthorized"), new Error("connection refused"), native("downloading", ["C:/Other/作品.zip"]),
    { ...native("downloading"), engineTaskId: "1111111111111111" }])("preserves unknown or mismatched reservations without a second submit (%o)", async (outcome) => {
    const f = setup({ pendingAria2: { id: gid, filenames: ["作品.zip"] }, freshOutputRequired: true, state: "failed" });
    if (outcome instanceof Error) f.inspect.mockRejectedValue(outcome); else f.inspect.mockResolvedValue(outcome);
    await expect(f.manager.retry("one")).rejects.toThrow();
    expect(f.tasks()[0]).toMatchObject({ state: "failed", pendingAria2: { id: gid } });
    expect(f.engine.add).not.toHaveBeenCalled();
    expect(f.engine.cancel).not.toHaveBeenCalled();
    expect(f.resolveTarget).not.toHaveBeenCalled();
  });

  it("retries a confirmed missing reservation with the same GID and a separate output, then adopts a delayed original", async () => {
    const f = setup({ pendingAria2: { id: gid, filenames: ["作品.zip"] }, freshOutputRequired: true, state: "failed" });
    f.inspect.mockResolvedValueOnce(undefined).mockResolvedValueOnce(native("downloading"));
    vi.mocked(f.engine.add).mockImplementation(async (_target, options) => {
      expect(options).toMatchObject({ engineTaskId: gid, filename: expect.stringMatching(/^作品 - 重试 .*\.zip$/) });
      expect(await f.repository.findById("one")).toMatchObject({ pendingAria2: { id: gid, filenames: ["作品.zip", options.filename] } });
      throw new Error("No URI to download.");
    });
    await f.manager.retry("one");
    expect(f.tasks()[0]).toMatchObject({ state: "downloading", filename: "作品.zip", engineTaskId: gid, completedBytes: 20 });
    expect(f.resolveTarget).toHaveBeenCalledTimes(1);
    expect(f.engine.reserveTaskId).not.toHaveBeenCalled();
    expect(f.engine.add).toHaveBeenCalledTimes(1);
  });

  it("leaves the confirmed GID recoverable if storing the acknowledgement fails", async () => {
    const f = setup();
    vi.mocked(f.engine.add).mockResolvedValue(gid);
    const save = vi.mocked(f.repository.update).getMockImplementation()!;
    vi.mocked(f.repository.update).mockImplementationOnce(save).mockRejectedValueOnce(new Error("disk unavailable"));
    await expect(f.manager.refreshAll()).rejects.toThrow("已保留任务编号");
    expect(await f.repository.findById("one")).toMatchObject({ pendingAria2: { id: gid } });
    expect(f.engine.cancel).not.toHaveBeenCalled();
    expect(f.engine.pause).not.toHaveBeenCalled();
    f.inspect.mockResolvedValue(native("completed"));
    await f.manager.refreshAll();
    expect(f.tasks()[0]).toMatchObject({ state: "completed", engineTaskId: gid });
    expect(f.engine.add).toHaveBeenCalledTimes(1);
  });

  it("honors pause and cancel on verified remote reservations", async () => {
    const f = setup({ pendingAria2: { id: gid, filenames: ["作品.zip"] }, state: "queued" });
    f.inspect.mockResolvedValue(native("downloading"));
    await f.manager.pause("one");
    expect(f.engine.pause).toHaveBeenCalledExactlyOnceWith(gid);
    expect(f.tasks()[0]).toMatchObject({ engineTaskId: gid, pendingAria2: undefined, state: "paused" });

    const retry = setup({ pendingAria2: { id: gid, filenames: ["作品.zip"] }, state: "failed" });
    retry.inspect.mockResolvedValue(native("downloading"));
    await retry.manager.cancel("one");
    expect(retry.engine.cancel).toHaveBeenCalledExactlyOnceWith(gid);
    expect(retry.tasks()[0]).toMatchObject({ engineTaskId: undefined, pendingAria2: undefined, state: "cancelled" });
  });

  it("resumes a paused reservation with the user's first continue action", async () => {
    const f = setup({ pendingAria2: { id: gid, filenames: ["作品.zip"] }, state: "paused" });
    f.inspect.mockResolvedValue(native("paused"));
    await f.manager.resume("one");
    expect(f.engine.resume).toHaveBeenCalledExactlyOnceWith(gid);
    expect(f.engine.add).not.toHaveBeenCalled();
    expect(f.tasks()[0]).toMatchObject({ engineTaskId: gid, pendingAria2: undefined, state: "downloading" });
  });

  it("keeps a paused reservation queued while all download slots are occupied", async () => {
    const f = setup({ pendingAria2: { id: gid, filenames: ["作品.zip"] }, state: "paused" });
    await f.repository.insert(task({ id: "busy", dedupeKey: "busy", state: "downloading", engineTaskId: "busy-gid" }));
    f.inspect.mockResolvedValue(native("paused"));
    await f.manager.resume("one");
    await f.manager.refreshAll();
    expect(f.tasks().find((row) => row.id === "one")).toMatchObject({ state: "queued", pendingAria2: { id: gid } });
    expect(f.engine.resume).not.toHaveBeenCalled();
    await f.manager.pause("busy");
    expect(f.engine.resume).toHaveBeenCalledExactlyOnceWith(gid);
    expect(f.engine.add).not.toHaveBeenCalled();
    expect(f.tasks().find((row) => row.id === "one")).toMatchObject({ state: "downloading", engineTaskId: gid, pendingAria2: undefined });
  });

  it("backs off background checks for an unanswered reservation but honors a manual refresh", async () => {
    const f = setup({ pendingAria2: { id: gid, filenames: ["作品.zip"] }, state: "failed" });
    f.inspect.mockResolvedValue(undefined);
    let now = 1;
    const clock = vi.spyOn(performance, "now").mockImplementation(() => now);
    try {
      await f.manager.refreshAll({ background: true });
      now += 1_000;
      await f.manager.refreshAll({ background: true });
      expect(f.inspect).toHaveBeenCalledTimes(1);
      now += 1_000;
      await f.manager.refreshAll({ background: true });
      now += 2_000;
      await f.manager.refreshAll({ background: true });
      expect(f.inspect).toHaveBeenCalledTimes(2);
      expect(f.tasks()[0].pendingAria2?.id).toBe(gid);
      f.inspect.mockResolvedValue(native("completed"));
      await f.manager.refreshAll();
      expect(f.inspect).toHaveBeenCalledTimes(3);
      expect(f.tasks()[0]).toMatchObject({ engineTaskId: gid, pendingAria2: undefined, state: "completed" });
      expect(f.engine.add).not.toHaveBeenCalled();
    } finally { clock.mockRestore(); }
  });

  it("runs a requested manual check after an in-flight background pass that skipped the reservation", async () => {
    const f = setup({ pendingAria2: { id: gid, filenames: ["作品.zip"] }, state: "failed" });
    const other = task({ id: "other", dedupeKey: "other", state: "downloading", engineTaskId: "other-gid" });
    await f.repository.insert(other);
    f.inspect.mockResolvedValue(undefined);
    await f.manager.refreshAll({ background: true });
    const current = vi.mocked(f.engine.status).getMockImplementation()!;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    vi.mocked(f.engine.status).mockImplementationOnce(async (id, context) => { await gate; return current(id, context); });
    const background = f.manager.refreshAll({ background: true });
    try {
      await vi.waitFor(() => expect(f.engine.status).toHaveBeenCalledTimes(2));
      f.inspect.mockResolvedValue(native("completed"));
      const manual = f.manager.refreshAll();
      expect(manual).not.toBe(background);
      expect(f.manager.refreshAll()).toBe(manual);
      release();
      await Promise.all([background, manual]);
    } finally { release(); await background; }
    expect(f.inspect).toHaveBeenCalledTimes(2);
    expect(f.tasks()[0]).toMatchObject({ engineTaskId: gid, state: "completed" });
  });

  it("retains cancellation intent when the submit is missing and stops the same late-arriving task", async () => {
    const f = setup({ pendingAria2: { id: gid, filenames: ["作品.zip"] }, state: "failed" });
    f.inspect.mockResolvedValueOnce(undefined).mockResolvedValueOnce(native("downloading"));
    await f.manager.cancel("one");
    expect(await f.repository.findById("one")).toMatchObject({ state: "cancelled", pendingAria2: { id: gid } });
    expect(f.engine.cancel).not.toHaveBeenCalled();
    await f.manager.refreshAll();
    expect(f.engine.cancel).toHaveBeenCalledExactlyOnceWith(gid);
    expect(f.tasks()[0]).toMatchObject({ state: "cancelled", pendingAria2: undefined });
    expect(f.engine.add).not.toHaveBeenCalled();
  });

  it("never submits an aria2 reservation that cannot be saved first", async () => {
    const f = setup();
    vi.mocked(f.repository.update).mockRejectedValueOnce(new Error("disk unavailable"));
    await f.manager.refreshAll();
    expect(f.tasks()[0]).toMatchObject({ state: "failed", error: "disk unavailable" });
    expect(f.engine.add).not.toHaveBeenCalled();
    expect(f.inspect).not.toHaveBeenCalled();
  });
});
