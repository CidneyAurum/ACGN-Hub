import { afterEach, describe, expect, it, vi } from "vitest";
import type { DownloadTask } from "@/domain/download";
import { LocalStorageTaskRepository } from "@/infrastructure/database/local-storage-task-repository";

class MemoryStorage {
  private readonly values = new Map<string, string>();

  getItem(key: string): string | null {
    return this.values.get(key) ?? null;
  }

  setItem(key: string, value: string): void {
    this.values.set(key, value);
  }
}

const task: DownloadTask = {
  id: "task-1",
  engineId: "aria2",
  sourceName: "RSS/Atom",
  sourceUrl: "https://example.com/file.zip",
  protocol: "http",
  directory: "C:\\Incoming",
  state: "completed",
  totalBytes: 10,
  completedBytes: 10,
  speedBytesPerSecond: 0,
  files: ["C:\\Incoming\\file.zip"],
  dedupeKey: "http:https://example.com/file.zip",
  createdAt: "2026-08-17T00:00:00.000Z",
  updatedAt: "2026-08-17T00:00:00.000Z",
};

describe("LocalStorageTaskRepository", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("persists source metadata and removes a terminal task record", async () => {
    vi.stubGlobal("localStorage", new MemoryStorage());
    const repository = new LocalStorageTaskRepository();
    await repository.initialize();
    await repository.insert(task);

    await expect(repository.list()).resolves.toEqual([task]);
    await repository.remove(task.id);
    await expect(repository.list()).resolves.toEqual([]);
  });

  it("reopens automatic retry waits without treating the task as corrupt", async () => {
    vi.stubGlobal("localStorage", new MemoryStorage());
    const waiting: DownloadTask = { ...task, engineId: "mobile_http", state: "downloading", stage: "retry_wait",
      completedBytes: 5, files: [], error: "下载来源返回 HTTP 503 Service Unavailable；等待 3 秒后自动重试（1/2）" };
    const repository = new LocalStorageTaskRepository();
    await repository.initialize();
    await repository.insert(waiting);
    const reopened = new LocalStorageTaskRepository();
    await reopened.initialize();
    await expect(reopened.list()).resolves.toEqual([waiting]);
    await expect(reopened.update({ ...waiting, stage: "retry_forever" as DownloadTask["stage"] })).rejects.toThrow("记录无效");
    await expect(reopened.list()).resolves.toEqual([waiting]);
  });

  it("keeps old HTTP failures with absent or connecting stages and no error code", async () => {
    const storage = new MemoryStorage();
    const oldTasks: DownloadTask[] = [
      { ...task, engineId: "mobile_http", state: "failed", files: [], error: "下载来源返回 HTTP 503 Service Unavailable" },
      { ...task, id: "legacy-429", dedupeKey: "legacy-429", engineId: "mobile_http", state: "failed", stage: "connecting", files: [], error: "下载来源返回 HTTP 429 Too Many Requests" },
    ];
    storage.setItem("acgn-hub.download-tasks.v1", JSON.stringify(oldTasks));
    vi.stubGlobal("localStorage", storage);
    const repository = new LocalStorageTaskRepository();
    await repository.initialize();
    await expect(repository.list()).resolves.toEqual(oldTasks);
  });

  it("reopens organized mappings and rejects incomplete replacement records", async () => {
    vi.stubGlobal("localStorage", new MemoryStorage());
    const repository = new LocalStorageTaskRepository();
    await repository.initialize();
    const organized = { ...task, organizedOutputs: [{ sourcePath: task.files[0], destinationPath: "C:\\Library\\file.zip" }] };
    await repository.insert(organized);
    const reopened = new LocalStorageTaskRepository();
    await reopened.initialize();
    await expect(reopened.findById(task.id)).resolves.toEqual(organized);
    await expect(reopened.update({ ...organized, organizedOutputs: [{ sourcePath: task.files[0], destinationPath: " " }] }))
      .rejects.toThrow("记录无效");
    await expect(reopened.findById(task.id)).resolves.toEqual(organized);
  });
});
