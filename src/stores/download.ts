import { computed, ref } from "vue";
import { defineStore } from "pinia";
import { invoke } from "@tauri-apps/api/core";
import type { DownloadTask } from "@/domain/download";
import type { LocalFileFingerprint } from "@/domain/local-viewer";
import { carryRenamedReadingProgress, replayOrganizedReadingProgress } from "@/domain/recent-reading";
import { downloadOutputPathKey, unorganizedDownloadPaths } from "@/domain/download-output";
import type { OrganizationPlan, OrganizationRecoveryReport, OrganizationResult, OrganizedReadingHandoff, RecoveredOrganization } from "@/domain/organization";
import { DownloadManager, errorMessage } from "@/application/download-manager";
import type { TaskRepository } from "@/application/ports";
import { createTaskRepository } from "@/infrastructure/database/create-task-repository";
import { createDownloadEngine } from "@/infrastructure/download/create-download-engine";
import { loadSettings } from "@/shared/settings";
import { isAndroidRuntime, isTauriRuntime } from "@/shared/runtime";
import { emitDownloadCompleted } from "@/application/download-events";
import { automaticNameEligible, previewCompletedName, type CompletedNamePreview, type CompletedNamingSources } from "@/application/completed-download-naming";
import { createMediaLibraryRepository } from "@/infrastructure/library/create-media-library-repository";
import { createResourceRepository } from "@/infrastructure/database/create-resource-repository";
import { requiresFreshSourceTarget, resolveSourceDownloadTarget } from "@/application/refreshable-source-download";

interface CompletedRenameResult {
  status: "renamed" | "unchanged";
  destinationPath: string;
  readingFingerprint?: { before: LocalFileFingerprint; after: LocalFileFingerprint };
}

export const useDownloadStore = defineStore("downloads", () => {
  const tasks = ref<DownloadTask[]>([]);
  const loading = ref(false);
  const error = ref("");
  const namingBusy = ref(new Set<string>());
  const automaticNaming = ref(new Set<string>());
  const namingRecoveryMessage = ref("");
  const organizationRecoveryMessage = ref("");
  const organizationRecoveryBusy = ref(false);
  const organizedReadingPending = ref(false);
  const organizedReadingRevision = ref(0);
  let manager: DownloadManager | undefined;
  let initializing: Promise<void> | undefined;
  let organizationRecovery: Promise<void> | undefined;

  function registeredReadingPath(task: DownloadTask | undefined, item: RecoveredOrganization): string {
    const oldKey = downloadOutputPathKey(item.sourcePath);
    return (oldKey && task?.files.find((path) => downloadOutputPathKey(path) === oldKey)) || item.sourcePath;
  }

  async function confirmOrganizedReading(task: DownloadTask | undefined, handoff: OrganizedReadingHandoff): Promise<boolean> {
    const apply = async (): Promise<boolean> => {
      try {
        const path = registeredReadingPath(task, handoff);
        if (replayOrganizedReadingProgress(localStorage, handoff.taskId, path, handoff.destinationPath, handoff.readingFingerprint) === "retry") return false;
        organizedReadingRevision.value++;
        await invoke("ack_organized_reading_handoff", { handoffId: handoff.id });
        return true;
      } catch { return false; }
    };
    const locks = typeof navigator === "undefined" ? undefined : navigator.locks;
    try {
      return locks ? await locks.request(`acgn-hub.organized-reading:${handoff.id}`, apply) : await apply();
    } catch { return false; }
  }

  async function replayOrganizedReading(repository: TaskRepository): Promise<void> {
    try {
      const handoffs = await invoke<OrganizedReadingHandoff[]>("list_organized_reading_handoffs");
      let pending = false;
      for (const handoff of handoffs) {
        try {
          if (typeof handoff?.id !== "string" || typeof handoff.taskId !== "string" ||
              typeof handoff.sourcePath !== "string" || typeof handoff.destinationPath !== "string" || !handoff.readingFingerprint) {
            pending = true;
            continue;
          }
          const task = await repository.findById(handoff.taskId);
          if (task && !await confirmOrganizedReading(task, handoff)) pending = true;
        } catch { pending = true; }
      }
      organizedReadingPending.value = pending;
    } catch { organizedReadingPending.value = true; }
  }

  async function readOrganizationRecovery(): Promise<string[]> {
    try {
      const result = await invoke<OrganizationRecoveryReport>("recover_organized_downloads");
      if (!result || !Array.isArray(result.recovered) || !Array.isArray(result.messages) ||
          !Number.isSafeInteger(result.pending) || result.pending < 0) throw new Error("整理恢复返回的记录无效");
      organizationRecoveryMessage.value = result.pending ? result.messages.join("\n") || "有整理记录尚待核对。" : "";
      const ids: string[] = [];
      for (const entry of result.recovered) {
        if (typeof entry?.taskId !== "string" || typeof entry.sourcePath !== "string" || typeof entry.destinationPath !== "string") continue;
        ids.push(entry.taskId);
      }
      return ids;
    } catch (cause) {
      organizationRecoveryMessage.value = `无法核对整理记录。${errorMessage(cause)}`;
      return [];
    }
  }

  function recoverOrganizedDownloads(): Promise<void> {
    if (!isTauriRuntime() || isAndroidRuntime()) return Promise.resolve();
    if (organizationRecovery) return organizationRecovery;
    organizationRecoveryBusy.value = true;
    organizationRecovery = (async () => {
      await initialize();
      const repository = await createTaskRepository();
      const ids = await readOrganizationRecovery();
      await replayOrganizedReading(repository);
      await manager?.reloadOrganizedTasks(ids);
    })().catch((cause) => {
      organizationRecoveryMessage.value = `无法核对整理记录。${errorMessage(cause)}`;
    }).finally(() => {
      organizationRecovery = undefined;
      organizationRecoveryBusy.value = false;
    });
    return organizationRecovery;
  }

  function requireOrganizationReady(): void {
    if (organizationRecoveryMessage.value || organizationRecoveryBusy.value) throw new Error("请先到自动整理页重新核对待恢复的整理记录。");
  }

  async function initialize(): Promise<void> {
    if (manager) return;
    if (initializing) return initializing;
    loading.value = true;
    error.value = "";
    initializing = (async () => {
      const repository = await createTaskRepository();
      if (isTauriRuntime() && !isAndroidRuntime()) {
        const recovery = await invoke<{ recovered: number; pending: number; messages: string[] }>("recover_completed_download_renames");
        namingRecoveryMessage.value = recovery.pending ? recovery.messages.join("；") || "有成品命名操作尚待恢复，请先检查文件位置。" : "";
        await readOrganizationRecovery();
        await replayOrganizedReading(repository);
      }
      const candidate = new DownloadManager({
        repository,
        engine: (id, endpoint) => {
          const settings = loadSettings();
          if (endpoint) {
            if (id === "aria2") settings.aria2Endpoint = endpoint;
            else settings.qbittorrentEndpoint = endpoint;
          }
          return createDownloadEngine(id, settings);
        },
        settings: loadSettings,
        onChange: (next) => { tasks.value = next; },
        requiresFreshTarget: requiresFreshSourceTarget,
        resolveTarget: resolveSourceDownloadTarget,
        onComplete: (task) => { void automaticallyName(task).finally(() => emitDownloadCompleted(tasks.value.find((item) => item.id === task.id) ?? task)); },
      });
      await candidate.initialize();
      manager = candidate;
      // Also handle completed rows from an older version, once. Active BT files
      // keep their original names until the engine confirms completion.
      if (isTauriRuntime() && !isAndroidRuntime() && !namingRecoveryMessage.value) for (const task of [...tasks.value]) void automaticallyName(task);
    })().catch((cause) => { error.value = errorMessage(cause); throw cause; })
      .finally(() => { loading.value = false; initializing = undefined; });
    return initializing;
  }
  async function useManager<T>(action: (value: DownloadManager) => Promise<T>): Promise<T> {
    await initialize();
    if (!manager) throw new Error("下载服务未就绪，请在设置中检查本地存储。");
    try {
      const result = await action(manager);
      error.value = "";
      return result;
    } catch (cause) { error.value = errorMessage(cause); throw cause; }
  }
  const add = (url: string, directory: string, association: { mediaId?: string; resourceId?: string; sourceName?: string; filename?: string } = {},
    beforeCreate?: () => Promise<void>, authorizeCreate?: (insert: () => Promise<void>) => Promise<void>) =>
    useManager((value) => value.add(url, directory, association, beforeCreate, authorizeCreate));
  const refreshAll = (options?: { background?: boolean }) => useManager((value) => value.refreshAll(options));
  const pause = (task: DownloadTask) => useManager((value) => value.pause(task.id));
  const resume = (task: DownloadTask) => useManager((value) => value.resume(task.id));
  const cancel = (task: DownloadTask) => useManager((value) => value.cancel(task.id));
  const retry = (task: DownloadTask) => useManager((value) => value.retry(task.id));
  async function withOrganizationLock<T>(taskId: string, action: () => Promise<T>): Promise<T> {
    const locks = typeof navigator === "undefined" ? undefined : navigator.locks;
    return locks ? await locks.request(`acgn-hub.organize-download:${taskId}`, action) : action();
  }

  const markOrganized = (taskId: string, path: string) => withOrganizationLock(taskId, () => useManager((value) => {
    requireOrganizationReady();
    return value.markOrganized(taskId, path);
  }));
  async function organizeCompletedFile(plan: OrganizationPlan, move: () => Promise<OrganizationResult>): Promise<OrganizationResult> {
    try {
      return await withOrganizationLock(plan.taskId, () => useManager((value) => {
        requireOrganizationReady();
        return value.organizeCompletedFile(plan, async () => {
          const result = await move();
          if (result.status === "moved" && result.sourcePath === plan.sourcePath && result.destinationPath === plan.destinationPath && result.readingFingerprint) {
            const task = tasks.value.find(({ id }) => id === plan.taskId);
            if (result.readingHandoffId) {
              const saved = await confirmOrganizedReading(task, { ...result, id: result.readingHandoffId, taskId: plan.taskId, readingFingerprint: result.readingFingerprint });
              if (!saved) organizedReadingPending.value = true;
            } else if (!result.registered) {
              try { carryRenamedReadingProgress(localStorage, plan.taskId, registeredReadingPath(task, { ...result, taskId: plan.taskId }), result.destinationPath, result.readingFingerprint); }
              catch { /* A storage problem must not interrupt registration of the moved file. */ }
            }
          }
          return result;
        });
      }));
    } catch (cause) {
      if (!organizationRecoveryMessage.value && !organizationRecoveryBusy.value) await recoverOrganizedDownloads();
      throw cause;
    }
  }

  const namingSources: CompletedNamingSources = {
    async findMedia(id) { return (await (await createMediaLibraryRepository()).list()).find((item) => item.id === id); },
    async findResource(id, mediaId) { return (await createResourceRepository()).findById(id, mediaId); },
  };
  async function previewName(task: DownloadTask, filePath?: string): Promise<CompletedNamePreview> {
    await initialize();
    return previewCompletedName(tasks.value.find((item) => item.id === task.id) ?? task, namingSources, filePath);
  }
  async function renameCompleted(task: DownloadTask, newFileName: string, filePath?: string): Promise<void> {
    if (!isTauriRuntime()) throw new Error("修改成品文件名需要使用桌面版。");
    if (namingRecoveryMessage.value) throw new Error(namingRecoveryMessage.value);
    if (namingBusy.value.has(task.id)) throw new Error("正在保存该任务的文件名，请稍候。");
    namingBusy.value.add(task.id);
    try {
      await withOrganizationLock(task.id, async () => {
        await recoverOrganizedDownloads();
        requireOrganizationReady();
        await useManager((value) => value.mutateCompletedTask(task.id, async (current) => {
          const remaining = unorganizedDownloadPaths(current);
          const sourcePath = filePath ?? (remaining.length === 1 ? remaining[0] : undefined);
          const sourceKey = sourcePath && downloadOutputPathKey(sourcePath);
          if (!sourcePath || !sourceKey || !remaining.some((path) => downloadOutputPathKey(path) === sourceKey)) {
            throw new Error("请选择仍在下载目录中的成品文件。");
          }
          const result = await invoke<CompletedRenameResult>("rename_completed_download", { taskId: current.id, sourcePath, newFileName });
          if (result?.status === "renamed" && result.readingFingerprint) {
            // Keep the registered spelling of the old path for its existing progress key.
            try { carryRenamedReadingProgress(localStorage, current.id, sourcePath, result.destinationPath, result.readingFingerprint); }
            catch { /* The file and its download record have already been renamed. */ }
          }
        }));
      });
    } catch (cause) {
      // A retained native journal owns the recovery snapshot. Do not rewrite
      // naming_json/updatedAt and invalidate that snapshot after a rollback fault.
      try {
        const recovery = await invoke<{ recovered: number; pending: number; messages: string[] }>("recover_completed_download_renames");
        if (recovery.pending) namingRecoveryMessage.value = recovery.messages.join("；") || "改名尚待安全恢复，请先检查原文件和新文件位置。";
      } catch { namingRecoveryMessage.value = "改名结果尚待核对，请保留现有文件并重新打开程序恢复。"; }
      const current = tasks.value.find((item) => item.id === task.id);
      if (current && manager && !namingRecoveryMessage.value && !organizationRecoveryMessage.value && !organizationRecoveryBusy.value) {
        await withOrganizationLock(task.id, () => manager!.recordNamingResult(task.id, { ...current.naming, status: "failed", message: errorMessage(cause) }));
      }
      throw cause;
    } finally { namingBusy.value.delete(task.id); }
  }
  async function automaticallyName(task: DownloadTask): Promise<void> {
    if (!isTauriRuntime() || automaticNaming.value.has(task.id) || namingBusy.value.has(task.id) || namingRecoveryMessage.value || organizationRecoveryMessage.value || organizationRecoveryBusy.value) return;
    try {
      if (!automaticNameEligible(task, loadSettings().autoRenameDownloads)) return;
      automaticNaming.value.add(task.id);
      const preview = await previewCompletedName(task, namingSources);
      if (!preview.newFileName) {
        if (manager) await withOrganizationLock(task.id, () => manager!.recordNamingResult(task.id, { status: "skipped", message: preview.reason || "未能确定成品名称，已保留原名。" }));
        return;
      }
      await renameCompleted(task, preview.newFileName, preview.filePath);
    } catch (cause) {
      // Completion stays successful. Naming faults have their own retryable record.
      const current = tasks.value.find((item) => item.id === task.id);
      if (current && manager && !namingRecoveryMessage.value && !organizationRecoveryMessage.value && !organizationRecoveryBusy.value && current.naming?.status !== "failed") {
        try { await withOrganizationLock(task.id, () => manager!.recordNamingResult(task.id, { ...current.naming, status: "failed", message: errorMessage(cause) })); }
        catch { namingRecoveryMessage.value = "成品已下载，但命名记录无法保存，请检查资料库与文件位置。"; }
      }
    } finally { automaticNaming.value.delete(task.id); }
  }
  const remove = (task: DownloadTask, deleteFiles: boolean) => withOrganizationLock(task.id, async () => {
    await recoverOrganizedDownloads();
    requireOrganizationReady();
    return useManager((value) => value.remove(task.id, async (current) => {
      if (!deleteFiles || !current.files.length) return;
      if (!isTauriRuntime()) throw new Error("删除下载文件需要使用桌面版。");
      const latest = await (await createTaskRepository()).findById(current.id);
      if (!latest || latest.state !== current.state || latest.updatedAt !== current.updatedAt || latest.finalPath || latest.organizedOutputs?.length) {
        throw new Error("此任务已变更或包含已整理入库的文件。请在本地文件管理中确认文件，避免误删作品。");
      }
      await invoke("delete_download_files", { paths: latest.files, allowedRoot: latest.directory });
    }));
  });

  return {
    tasks: computed(() => [...tasks.value].sort((a, b) => b.createdAt.localeCompare(a.createdAt))),
    loading, error, initialize, add, refreshAll, pause, resume, cancel, retry, markOrganized, organizeCompletedFile, remove,
    namingBusy: computed(() => new Set([...namingBusy.value, ...automaticNaming.value])), namingRecoveryMessage, previewName, renameCompleted,
    organizationRecoveryBusy, organizationRecoveryMessage, organizedReadingPending, organizedReadingRevision, recoverOrganizedDownloads,
  };
});
