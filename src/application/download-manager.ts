import type { DownloadEngine, TaskRepository } from "./ports";
import type { DownloadEngineSettings, DownloadOptions, DownloadTask, DownloadState, DownloadStatus, DownloadNaming, DownloadTarget } from "@/domain/download";
import { canTransition } from "@/domain/state-machine";
import { sanitizeFileName, sanitizeMobileFileName } from "@/domain/organization";
import { assertDownloadDirectory, normalizeDedupeKey, parseDownloadTarget } from "@/shared/validation";
import { newId, nowIso } from "@/shared/runtime";
import { downloadOutputPathKey, isUnorganizedTaskFile } from "@/domain/download-output";
import { isPathInside, type OrganizationPlan, type OrganizationResult } from "@/domain/organization";

export interface DownloadManagerDependencies {
  repository: TaskRepository;
  engine(id: string, endpoint?: string): DownloadEngine;
  settings(): { maxConcurrentDownloads: number; speedLimitBytesPerSecond: number; aria2Endpoint?: string; qbittorrentEndpoint?: string; btDownloadEngine?: "aria2" | "qbittorrent"; httpDownloadEngine?: "aria2" | "mobile_http"; httpConnectionsPerServer?: number };
  onChange(tasks: DownloadTask[]): void;
  onComplete?(task: DownloadTask): void;
  /** Resolve a source-owned file just before starting it; keep stable sourceUrl in storage. */
  resolveTarget?(task: DownloadTask): Promise<DownloadTarget>;
  requiresFreshTarget?(task: DownloadTask): boolean;
}
export interface DownloadAssociation { mediaId?: string; resourceId?: string; sourceName?: string; filename?: string }

/** A download record exists even though this add did not start a new transfer. */
export class DownloadTaskRegisteredError extends Error {}

/** Owns all task transitions; UI and timer updates share the same per-task locks. */
export class DownloadManager {
  private tasks: DownloadTask[] = [];
  private initialized?: Promise<void>;
  private locks = new Map<string, Promise<unknown>>();
  private additions: Promise<unknown> = Promise.resolve();
  private scheduling?: Promise<void>;
  private readonly starting = new Map<string, Promise<void>>();
  private startupFailure?: { cause: unknown };
  private readonly backgroundStarts = new WeakSet<Promise<void>>();
  private readonly backgroundStartupFailures = new Map<Promise<void>, unknown>();
  private readonly consumedStartupFailures = new WeakSet<Promise<void>>();
  private backgroundRefreshing?: Promise<void>;
  private manualRefreshing?: Promise<void>;
  private pollingCount = 0;
  private readonly pollingWaiters: Array<() => void> = [];
  private readonly appliedSettings = new Map<string, { signature: string; handles: Set<string> }>();
  private readonly reservationPolls = new Map<string, { delay: number; due: number }>();
  constructor(private readonly deps: DownloadManagerDependencies) {}

  initialize(): Promise<void> {
    this.initialized ??= this.deps.repository.list().then(async (tasks) => {
      this.tasks = tasks;
      const cancelledRecovery = this.cancelledRecovery();
      // Restore the correct owner of legacy BT rows; configuration changes never move active jobs.
      for (const task of tasks) {
        if (cancelledRecovery.has(task.id)) {
          await this.save({ ...task, state: "cancelled", stage: undefined, engineTaskId: undefined, speedBytesPerSecond: 0, errorCode: "USER_CANCELLED", error: undefined, updatedAt: nowIso() });
          this.clearCancelledRecovery(task.id);
          continue;
        }
        if (task.engineId === "aria2" && task.state === "failed" && !task.pendingAria2 && task.errorCode === "ENGINE_TASK_NOT_FOUND") {
          await this.save({ ...task, state: "queued", engineTaskId: undefined,
            ...(this.isFreshAria2File(task) ? { freshOutputRequired: true } : {}),
            engineEndpoint: task.engineEndpoint ?? this.endpointFor("aria2"), stage: undefined,
            errorCode: undefined, error: "引擎会话已更新，正在恢复原始链接。", speedBytesPerSecond: 0, updatedAt: nowIso() });
          continue;
        }
        const expected = task.protocol === "http" ? this.deps.settings().httpDownloadEngine ?? "aria2" : ["aria2", "qbittorrent"].includes(task.engineId) ? task.engineId : this.deps.settings().btDownloadEngine ?? "aria2";
        if (task.engineId !== expected && ["http", "magnet", "torrent"].includes(task.protocol)) {
          await this.save({ ...task, engineId: expected, engineEndpoint: this.endpointFor(expected), engineTaskId: undefined, pendingAria2: undefined, state: ["completed", "cancelled"].includes(task.state) ? task.state : "paused", error: "下载引擎已更新，点击继续恢复任务。", updatedAt: nowIso() });
        } else if (!task.engineEndpoint && this.endpointFor(task.engineId)) {
          await this.save({ ...task, engineEndpoint: this.endpointFor(task.engineId) });
        }
      }
      this.emit();
    }).catch((cause) => { this.initialized = undefined; throw cause; });
    return this.initialized;
  }

  async add(rawUrl: string, directory: string, association: DownloadAssociation = {}, beforeCreate?: () => Promise<void>,
    authorizeCreate?: (insert: () => Promise<void>) => Promise<void>,
  ): Promise<void> {
    await this.initialize();
    let createdId = "";
    const operation = this.additions.catch(() => undefined).then(async () => {
      const target = parseDownloadTarget(rawUrl);
      if (this.deps.settings().httpDownloadEngine === "mobile_http" && target.protocol !== "http") throw new Error("安卓版本暂不支持磁力或种子，请选择 HTTP/HTTPS 文件链接");
      const dedupeKey = normalizeDedupeKey(target.url);
      if (this.tasks.some((task) => {
        try { return normalizeDedupeKey(task.sourceUrl) === dedupeKey; } catch { return task.dedupeKey === dedupeKey; }
      })) throw new DownloadTaskRegisteredError("相同链接已有下载任务，可在下载中心继续或重试。");
      const timestamp = nowIso();
      const filename = association.filename ?? target.filename;
      const engineId = target.protocol === "http" ? this.deps.settings().httpDownloadEngine ?? "aria2" : this.deps.settings().btDownloadEngine ?? "aria2";
      const task: DownloadTask = {
        id: newId(), engineId,
        engineEndpoint: this.endpointFor(engineId),
        ...association, sourceUrl: target.url, protocol: target.protocol,
        directory: assertDownloadDirectory(directory), ...(filename ? { filename: engineId === "mobile_http" ? sanitizeMobileFileName(filename) : sanitizeFileName(filename) } : {}),
        state: "queued", totalBytes: 0, completedBytes: 0, speedBytesPerSecond: 0,
        files: [], dedupeKey, createdAt: timestamp, updatedAt: timestamp,
      };
      // Source metadata must exist before a queued task resolves its file, but
      // rejected duplicates must never overwrite the original association.
      await beforeCreate?.();
      const insert = () => this.deps.repository.insert(task);
      if (authorizeCreate) await authorizeCreate(insert);
      else await insert();
      this.tasks = [task, ...this.tasks];
      createdId = task.id;
      this.emit();
    });
    this.additions = operation;
    await operation;
    try {
      await this.startIfReady(createdId);
      const created = this.current(createdId);
      if (created.state === "failed") throw new Error(created.error ?? "任务启动失败，请检查引擎连接。");
    } catch (cause) {
      throw new DownloadTaskRegisteredError(errorMessage(cause), { cause });
    }
  }

  refreshAll(options: { background?: boolean } = {}): Promise<void> {
    if (options.background === true) {
      if (this.backgroundRefreshing) return this.backgroundRefreshing;
      const refresh = this.refresh(true).finally(() => { this.backgroundRefreshing = undefined; });
      this.backgroundRefreshing = refresh;
      return refresh;
    }
    if (this.manualRefreshing) return this.manualRefreshing;
    // A manual request needs its own pass if the active background pass was
    // allowed to skip unanswered reservations. Background polling continues
    // independently while the manual pass waits for source startups.
    const refresh = (this.backgroundRefreshing?.catch(() => undefined) ?? Promise.resolve())
      .then(() => this.refresh(false)).finally(() => { this.manualRefreshing = undefined; });
    this.manualRefreshing = refresh;
    return refresh;
  }
  private async refresh(background: boolean): Promise<void> {
    await this.initialize();
    const failures: unknown[] = [...this.backgroundStartupFailures.values()];
    this.backgroundStartupFailures.clear();
    const observed = new Set<string>();
    const starts = new Map<Promise<void>, Promise<void>>();
    let startupFailed = false;
    const schedule = () => {
      if (startupFailed) return Promise.resolve();
      const start = this.schedule();
      if (background) {
        // The global timer awaits this refresh before scheduling its next
        // pass. Keep source resolution independent so existing jobs continue
        // reporting progress and releasing slots during a slow startup.
        if (!this.backgroundStarts.has(start)) {
          this.backgroundStarts.add(start);
          void start.catch((cause) => {
            if (!this.consumedStartupFailures.has(start)) this.backgroundStartupFailures.set(start, cause);
          });
        }
        return Promise.resolve();
      }
      let tracked = starts.get(start);
      if (!tracked) {
        tracked = start.catch((cause) => {
          this.consumedStartupFailures.add(start);
          this.backgroundStartupFailures.delete(start);
          startupFailed = true; failures.push(cause);
        });
        starts.set(start, tracked);
      }
      return tracked;
    };
    const poll = async () => {
      const now = performance.now();
      const active = this.tasks.filter((task) => !observed.has(task.id) && !this.starting.has(task.id)
        && (task.pendingAria2
          ? !background || (this.reservationPolls.get(task.id)?.due ?? 0) <= now
          : task.engineTaskId && ["downloading", "paused", "queued"].includes(task.state)));
      let index = 0;
      const worker = async () => {
        while (index < active.length) {
          const id = active[index++].id;
          // A preceding completion can start this queued handle after the
          // snapshot was taken. Do not queue a poll behind source resolution.
          if (this.starting.has(id)) continue;
          observed.add(id);
          try {
            const freedSlot = await this.lock(id, async () => {
              const before = this.tasks.find((task) => task.id === id);
              if (!before) return false;
              await this.withPollingSlot(() => this.refreshTask(id));
              const after = this.current(id);
              if (background && before.pendingAria2 && after.pendingAria2?.id === before.pendingAria2.id) {
                const previous = this.reservationPolls.get(id);
                const delay = previous ? Math.min(30_000, previous.delay * 2) : 2_000;
                this.reservationPolls.set(id, { delay, due: performance.now() + delay });
              }
              return before.state === "downloading" && after.state !== "downloading";
            });
            if (freedSlot && this.tasks.some((task) => task.state === "queued")) void schedule();
          } catch (cause) { failures.push(cause); }
        }
      };
      await Promise.all(Array.from({ length: Math.min(6, active.length) }, worker));
    };
    // A slow source startup or settings sync must not freeze existing jobs.
    const started = schedule();
    const synchronized = background ? Promise.resolve()
      : started.then(() => this.syncEngineSettings()).catch((cause) => { failures.push(cause); });
    await Promise.all([started, poll()]);
    await poll(); // Include tasks started during the first pass.
    await schedule();
    await synchronized;
    if (background) {
      try { await this.syncEngineSettings(); } catch (cause) { failures.push(cause); }
      // Startup faults observed after this pass returns are surfaced by the
      // next refresh; faults that already arrived remain visible immediately.
      failures.push(...this.backgroundStartupFailures.values());
      this.backgroundStartupFailures.clear();
    }
    if (failures.length) throw failures[0];
  }
  private async withPollingSlot(action: () => Promise<void>): Promise<void> {
    if (this.pollingCount < 6) this.pollingCount++;
    else await new Promise<void>((resolve) => { this.pollingWaiters.push(resolve); });
    try { await action(); }
    finally {
      const next = this.pollingWaiters.shift();
      if (next) next();
      else this.pollingCount--;
    }
  }
  private async refreshTask(id: string): Promise<void> {
    const task = this.current(id);
    if (task.pendingAria2) {
      try {
        const engine = this.engine(task);
        const status = await this.inspectReservation(task, engine);
        if (!status) return;
        if (task.state === "queued" && status.state === "paused") return;
        if (task.state === "cancelled" && status.state !== "completed") {
          await this.stopCancelledReservation(task, engine, status);
        } else if (task.state === "paused" && status.state === "downloading") {
          await engine.pause(task.pendingAria2.id);
          await this.acceptReservation(task, { ...status, state: "paused", stage: undefined, speedBytesPerSecond: 0 });
        } else await this.acceptReservation(task, status);
      } catch (cause) {
        const current = this.current(id);
        if (current.pendingAria2) await this.savePolled(current, { ...current, errorCode: statusFailureCode(cause), error: errorMessage(cause) });
      }
      return;
    }
    if (!task.engineTaskId || !["downloading", "paused", "queued"].includes(task.state)) return;
    let status: DownloadStatus;
    try { status = await this.engine(task).status(task.engineTaskId, { protocol: task.protocol }); }
    catch (cause) {
      await this.savePolled(task, { ...task, speedBytesPerSecond: 0, errorCode: statusFailureCode(cause), error: errorMessage(cause) });
      return;
    }
    if (status.errorCode === "ENGINE_TASK_NOT_FOUND") {
      const paused = task.state === "paused";
      // Missing qBittorrent tasks may have been deliberately removed outside this app.
      const recover = task.engineId === "aria2" || task.engineId === "mobile_http";
      await this.save({ ...task, engineTaskId: undefined, state: paused ? "paused" : recover ? "queued" : "failed", speedBytesPerSecond: 0,
        ...(this.isFreshAria2File(task) ? { freshOutputRequired: true } : {}),
        stage: undefined, peers: undefined, connections: undefined, seeders: undefined,
        errorCode: recover ? undefined : status.errorCode,
        error: paused ? "引擎会话已更新，点击继续恢复下载。" : recover ? "引擎会话已更新，正在恢复下载。" : status.error,
        updatedAt: nowIso() });
      return;
    }
    // An explicit continue or retry keeps the old handle while waiting for a
    // slot. Its previous engine state cannot supersede that queued action.
    if (task.state === "queued" && ["failed", "cancelled", "paused"].includes(status.state)) return;
    if (!canTransition(task.state, status.state)) return;
    const metadataStage = status.stage === "fetching_torrent" || status.stage === "fetching_metadata";
    const knownPayload = task.protocol !== "http" && task.totalBytes > 0 && task.files.some((path) => {
      const filename = path.split(/[\\/]/).pop() ?? "";
      return Boolean(filename) && !/\.torrent$|^\[METADATA\]/i.test(filename);
    });
    if (metadataStage && knownPayload) {
      // Reacquiring a 9 KB torrent is not a new measurement of the existing
      // video on disk. Retain its last known payload counters and paths until
      // the content GID reports actual checked/resumed progress.
      status = { ...status, totalBytes: task.totalBytes, completedBytes: task.completedBytes,
        files: task.files, filename: task.filename, speedBytesPerSecond: 0, infoHash: status.infoHash ?? task.infoHash };
    }
    if (task.state === "paused" && status.state === "downloading") {
      // A metadata parent can create its content GID just after the user's
      // pause. Reapply that intent to the discovered child instead of silently
      // switching the UI (and download) back to active.
      const handle = status.engineTaskId ?? task.engineTaskId;
      try { await this.engine(task).pause(handle); }
      catch (cause) {
        if (isMissingRemoteTask(cause, task.engineId)) {
          await this.save({ ...task, engineTaskId: undefined, stage: undefined, speedBytesPerSecond: 0, updatedAt: nowIso(),
            ...(this.isFreshAria2File(task) ? { freshOutputRequired: true } : {}) });
          return;
        }
        await this.savePolled(task, { ...task, engineTaskId: handle, speedBytesPerSecond: 0, errorCode: statusFailureCode(cause), error: errorMessage(cause) });
        return;
      }
      status = { ...status, engineTaskId: handle, state: "paused", stage: undefined, speedBytesPerSecond: 0 };
    }
    const next: DownloadTask = {
      ...task, ...status, error: status.error, errorCode: status.errorCode,
      stage: status.stage, peers: status.peers, connections: status.connections, seeders: status.seeders,
      infoHash: status.infoHash, verifiedBytes: status.verifiedBytes, verifyIntegrityPending: status.verifyIntegrityPending,
      ...(status.state === "completed" && status.files.length === 1 ? { tempPath: status.files[0] } : {}),
    };
    const saved = await this.savePolled(task, next);
    if (saved?.state === "completed") this.deps.onComplete?.(saved);
  }

  async pause(id: string): Promise<void> {
    await this.initialize();
    await this.lock(id, async () => {
      const task = this.current(id);
      this.requireState(task, ["queued", "downloading"], "暂停");
      if (task.pendingAria2) {
        const engine = this.engine(task);
        const status = await this.inspectReservation(task, engine);
        if (status?.state === "completed") {
          await this.acceptReservation(task, status);
          throw new Error("文件已完成下载，请查看成品");
        }
        if (status?.state === "downloading") await engine.pause(task.pendingAria2.id);
        if (status && ["paused", "downloading"].includes(status.state)) {
          await this.acceptReservation(task, { ...status, state: "paused", stage: undefined, speedBytesPerSecond: 0 });
        } else {
          await this.save({ ...task, state: "paused", stage: undefined, speedBytesPerSecond: 0, error: undefined, errorCode: undefined, updatedAt: nowIso() });
        }
        return;
      }
      let engineTaskId = task.engineTaskId;
      if (engineTaskId) {
        try { await this.engine(task).pause(engineTaskId); }
        catch (cause) { if (!isMissingRemoteTask(cause, task.engineId)) throw cause; engineTaskId = undefined; }
      }
      await this.save({ ...task, engineTaskId, state: "paused", stage: undefined, speedBytesPerSecond: 0, error: undefined, errorCode: undefined, updatedAt: nowIso(),
        ...(task.engineTaskId && !engineTaskId && this.isFreshAria2File(task) ? { freshOutputRequired: true } : {}) });
    });
    await Promise.all(this.fillStartupSlots());
  }
  async resume(id: string): Promise<void> {
    await this.initialize();
    await this.lock(id, async () => {
      const task = this.current(id);
      this.requireState(task, ["paused"], "继续");
      await this.save({ ...task, state: "queued", stage: undefined, error: undefined, errorCode: undefined, updatedAt: nowIso() });
    });
    await this.startIfReady(id);
  }
  async cancel(id: string): Promise<void> {
    await this.initialize();
    await this.lock(id, async () => {
      const task = this.current(id);
      this.requireState(task, ["queued", "downloading", "paused", "failed"], "取消");
      let awaitingSubmission = false;
      if (task.pendingAria2) {
        const engine = this.engine(task);
        const status = await this.inspectReservation(task, engine);
        if (status?.state === "completed") {
          await this.acceptReservation(task, status);
          throw new Error("文件已完成下载，请查看成品");
        }
        if (status && ["downloading", "paused", "queued"].includes(status.state)) await engine.cancel(task.pendingAria2.id);
        awaitingSubmission = !status;
      } else if (task.engineTaskId) {
        try { await this.engine(task).cancel(task.engineTaskId); }
        catch (cause) { if (!isMissingRemoteTask(cause, task.engineId)) throw cause; }
      }
      const cancelled: DownloadTask = { ...task, state: "cancelled", stage: undefined, engineTaskId: undefined,
        pendingAria2: awaitingSubmission ? task.pendingAria2 : undefined, speedBytesPerSecond: 0, error: undefined, errorCode: "USER_CANCELLED", updatedAt: nowIso() };
      try { await this.save(cancelled); }
      catch (cause) {
        // Keep the user's cancellation authoritative even if disk storage fails.
        // A recovery marker is written separately so restart cannot re-add it.
        this.rememberCancelled(task.id);
        this.tasks = this.tasks.map((entry) => entry.id === task.id ? cancelled : entry);
        this.emit();
        throw cause;
      }
    });
    await Promise.all(this.fillStartupSlots());
  }
  async retry(id: string): Promise<void> {
    await this.initialize();
    await this.lock(id, async () => {
      const task = this.current(id);
      this.requireState(task, ["failed", "cancelled"], "重试");
      const freshTarget = this.deps.requiresFreshTarget?.(task) === true;
      const keepRemote = (freshTarget || ["qbittorrent", "mobile_http"].includes(task.engineId))
        && task.state === "failed" && task.errorCode !== "ENGINE_TASK_NOT_FOUND";
      await this.save({ ...task, engineTaskId: keepRemote ? task.engineTaskId : undefined, state: "queued", stage: undefined, error: undefined, errorCode: undefined, speedBytesPerSecond: 0, updatedAt: nowIso(),
        ...(!keepRemote && this.isFreshAria2File(task) ? { freshOutputRequired: true } : {}) });
      this.clearCancelledRecovery(id);
    });
    await this.startIfReady(id);
    if (this.current(id).state === "failed") throw new Error(this.current(id).error ?? "重试失败");
  }
  async markOrganized(id: string, finalPath: string): Promise<void> {
    await this.initialize();
    await this.lock(id, async () => {
      const task = await this.deps.repository.findById(id);
      if (!task) throw new Error("任务已被删除。");
      this.requireState(task, ["completed"], "登记整理结果");
      await this.save({ ...task, finalPath, updatedAt: nowIso() });
    });
  }

  async organizeCompletedFile(plan: OrganizationPlan, move: () => Promise<OrganizationResult>): Promise<OrganizationResult> {
    await this.initialize();
    return this.lock(plan.taskId, async () => {
      const task = await this.deps.repository.findById(plan.taskId);
      if (!task) throw new Error("任务已被删除。");
      if (!isUnorganizedTaskFile(task, plan.sourcePath)) throw new Error("该文件已整理或不属于当前下载任务。");
      if ((task.organizedOutputs?.length ?? 0) >= 5000) throw new Error("该任务的整理记录已达到上限。");
      const destination = downloadOutputPathKey(plan.destinationPath);
      if (!destination || downloadOutputPathKey(plan.libraryRoot) === destination || !isPathInside(plan.libraryRoot, plan.destinationPath) ||
          task.organizedOutputs?.some(({ destinationPath }) => downloadOutputPathKey(destinationPath) === destination)) {
        throw new Error("整理目标无效或已登记。");
      }
      const result = await move();
      if (result.status === "conflict") return result;
      if (result.sourcePath !== plan.sourcePath || result.destinationPath !== plan.destinationPath) {
        throw new Error("整理结果与选中的文件不一致，请核对实际位置。");
      }
      const { sourcePath, destinationPath } = result;
      if (result.registered === true) {
        const stored = await this.reloadTaskRecord(task.id);
        if (!stored?.organizedOutputs?.some((item) => item.sourcePath === sourcePath && item.destinationPath === destinationPath)) {
          throw new Error("无法确认刚才整理的文件已登记，请重新核对整理记录。");
        }
        return result;
      }
      try {
        await this.save({ ...task, organizedOutputs: [...(task.organizedOutputs ?? []), { sourcePath, destinationPath }], updatedAt: nowIso() });
      } catch (cause) {
        throw new Error(`文件已整理到 ${destinationPath}，但下载记录未能更新。请保留文件并核对该位置。`, { cause });
      }
      return result;
    });
  }

  async reloadOrganizedTasks(ids: readonly string[]): Promise<void> {
    await this.initialize();
    for (const id of new Set(ids)) await this.lock(id, () => this.reloadTaskRecord(id));
  }

  private async reloadTaskRecord(id: string): Promise<DownloadTask | undefined> {
    const stored = await this.deps.repository.findById(id);
    if (stored) {
      this.tasks = this.tasks.map((item) => item.id === id ? stored : item);
      this.emit();
    }
    return stored;
  }

  /** Serialize a native file+database change with task deletion and other UI actions. */
  async mutateCompletedTask(id: string, action: (task: DownloadTask) => Promise<void>): Promise<void> {
    await this.initialize();
    await this.lock(id, async () => {
      const task = this.current(id);
      this.requireState(task, ["completed"], "命名成品");
      try { await action(task); }
      finally {
        const stored = await this.deps.repository.findById(id);
        if (stored) {
          this.tasks = this.tasks.map((item) => item.id === id ? stored : item);
          this.emit();
        }
      }
    });
  }

  async recordNamingResult(id: string, naming: DownloadNaming): Promise<void> {
    await this.initialize();
    await this.lock(id, async () => {
      const task = await this.deps.repository.findById(id);
      if (!task) throw new Error("任务已被删除。");
      this.requireState(task, ["completed"], "保存命名记录");
      await this.save({ ...task, naming, updatedAt: nowIso() });
    });
  }
  async remove(id: string, beforeRemove?: (task: DownloadTask) => Promise<void>): Promise<void> {
    await this.initialize();
    await this.lock(id, async () => {
      let task = this.current(id);
      this.requireState(task, ["completed", "failed", "cancelled"], "删除记录");
      if (task.pendingAria2) {
        const engine = this.engine(task);
        const status = await this.inspectReservation(task, engine);
        if (status && task.state === "cancelled" && status.state !== "completed") {
          await this.stopCancelledReservation(task, engine, status);
          task = this.current(id);
        } else if (status) {
          await this.acceptReservation(task, status);
          throw new Error("已核对引擎中的原任务，请按最新状态处理");
        }
      }
      await beforeRemove?.(task);
      await this.deps.repository.remove(id);
      this.reservationPolls.delete(id);
      this.tasks = this.tasks.filter((entry) => entry.id !== id);
      this.emit();
    });
  }

  private schedule(): Promise<void> {
    this.fillStartupSlots();
    if (!this.starting.size) return Promise.resolve();
    return this.scheduling ??= this.waitForStarts();
  }

  private startIfReady(id: string): Promise<void> {
    this.fillStartupSlots();
    return this.starting.get(id) ?? Promise.resolve();
  }

  private fillStartupSlots(): Promise<void>[] {
    if (this.startupFailure) return [];
    const occupied = this.tasks.filter((task) => this.starting.has(task.id) || task.state === "downloading").length;
    const free = this.deps.settings().maxConcurrentDownloads - occupied;
    if (free <= 0) return [];
    const queued = this.tasks.filter((task) => task.state === "queued" && !this.starting.has(task.id));
    return queued.slice(0, free).map(({ id }) => {
      const started = this.startQueuedTask(id);
      this.starting.set(id, started);
      void started.then(() => this.finishStart(id), (cause) => this.finishStart(id, { cause }));
      return started;
    });
  }

  private finishStart(id: string, failure?: { cause: unknown }): void {
    this.starting.delete(id);
    this.startupFailure ??= failure;
    // A new request can join after a refresh has started waiting. Each
    // completion releases its own slot even if the earlier request is slow.
    try { this.fillStartupSlots(); }
    catch (cause) { this.startupFailure ??= { cause }; }
    if (!this.starting.size && !this.scheduling) this.startupFailure = undefined;
  }

  private async waitForStarts(): Promise<void> {
    try {
      while (this.starting.size) await Promise.allSettled(this.starting.values());
      if (this.startupFailure) throw this.startupFailure.cause;
    } finally {
      this.startupFailure = undefined;
      this.scheduling = undefined;
    }
  }

  private startQueuedTask(id: string): Promise<void> {
    return this.lock(id, async () => {
      const task = this.current(id);
      if (task.state !== "queued") return;
      let engine: DownloadEngine;
      let remoteId = "";
      let completedStatus: DownloadStatus | undefined;
      let adoptedStatus: DownloadStatus | undefined;
      let createdRemote = false;
      let restartedSource = false;
      const freshTarget = this.deps.requiresFreshTarget?.(task) === true;
      const freshAria2File = this.isFreshAria2File(task);
      let isolatedFilename: string | undefined;
      let submittingFreshOutput = false;
      let recoveredSubmission: DownloadStatus | undefined;
      try {
        engine = this.engine(task);
        const options: DownloadOptions = { directory: task.directory, filename: task.filename, clientTag: "acgn-" + task.id, speedLimitBytesPerSecond: this.deps.settings().speedLimitBytesPerSecond };
        if (task.protocol === "http" && task.engineId === "aria2") options.httpConnectionsPerServer = this.deps.settings().httpConnectionsPerServer ?? 8;
        const target = () => this.deps.resolveTarget ? this.deps.resolveTarget(task) : Promise.resolve(parseDownloadTarget(task.sourceUrl));
        const add = async (resolved: DownloadTarget) => {
          if (freshAria2File) {
            if (task.engineTaskId || task.pendingAria2 || task.freshOutputRequired || task.totalBytes || task.completedBytes || task.files.length) {
              isolatedFilename = freshOutputFilename(task.filename ?? resolved.filename);
              options.filename = isolatedFilename;
              restartedSource = true;
            }
            const filename = options.filename ?? (resolved.filename ? sanitizeFileName(resolved.filename) : undefined);
            const reservationId = engine.inspectReservedTask && filename
              ? task.pendingAria2?.id ?? engine.reserveTaskId?.(resolved)
              : undefined;
            if (reservationId && filename) {
              const filenames = [...(task.pendingAria2?.filenames ?? []), filename];
              if (filenames.length > 8) throw new Error("引擎多次未确认任务，请先刷新状态或取消任务");
              // Keep the same GID if a previous response was lost. An old
              // request still in flight cannot create a second GID.
              const reservation: DownloadTask = { ...task, engineTaskId: undefined, filename,
                pendingAria2: { id: reservationId, filenames }, freshOutputRequired: true };
              await this.save(reservation);
              try {
                const handle = await engine.add(resolved, { ...options, filename, engineTaskId: reservationId });
                if (handle.toLowerCase() !== reservationId.toLowerCase()) throw new Error("aria2 回执任务编号与提交记录不符");
                return reservationId;
              } catch (cause) {
                recoveredSubmission = await this.inspectReservation(reservation, engine);
                if (!recoveredSubmission) throw cause;
                return reservationId;
              }
            }
            if (!task.engineTaskId && !task.freshOutputRequired) {
              // The engine might start before the app's next save. Journal
              // the attempt so a restart can't reuse an unknown partial.
              await this.save({ ...task, freshOutputRequired: true });
              submittingFreshOutput = true;
            }
          }
          const handle = await engine.add(resolved, options);
          createdRemote = true;
          return handle;
        };
        if (task.pendingAria2) {
          const status = await this.inspectReservation(task, engine);
          if (status?.state === "paused") {
            await engine.resume(task.pendingAria2.id);
            recoveredSubmission = { ...status, state: "downloading", stage: "connecting" };
          } else if (status) recoveredSubmission = status;
          else remoteId = await add(await target());
        } else if (task.engineTaskId && (freshTarget || task.engineId === "mobile_http")) {
          const status = await engine.status(task.engineTaskId, { protocol: task.protocol });
          if (status.state === "completed") completedStatus = status;
          else if (status.state === "downloading") {
            // The native worker may still be active after a local record
            // failure. Adopt it without issuing a second launch request.
            remoteId = task.engineTaskId;
            adoptedStatus = status;
          }
          else if (freshTarget && engine.resumeWithTarget && ["paused", "failed", "queued"].includes(status.state)
            && status.errorCode !== "ENGINE_TASK_NOT_FOUND") {
            const resolved = await target();
            try { await engine.resumeWithTarget(task.engineTaskId, resolved); remoteId = task.engineTaskId; }
            catch (cause) {
              if (!isMissingRemoteTask(cause, task.engineId)) throw cause;
              remoteId = await add(resolved); restartedSource = true;
            }
          }
          else if (status.errorCode === "ENGINE_TASK_NOT_FOUND" || (freshTarget && ["failed", "cancelled"].includes(status.state))) {
            // Resolve only when a queue slot is available, before cancel can
            // remove a native partial file. Do not persist the resolved URL.
            const resolved = await target();
            if (!freshAria2File && status.errorCode !== "ENGINE_TASK_NOT_FOUND") {
              try { await engine.cancel(task.engineTaskId); }
              catch (cause) { if (!isMissingRemoteTask(cause, task.engineId)) throw cause; }
            }
            remoteId = await add(resolved);
            restartedSource = true;
          } else {
            remoteId = task.engineTaskId;
            try { await engine.resume(remoteId); }
            catch (cause) {
              if (!isMissingRemoteTask(cause, task.engineId)) throw cause;
              remoteId = await add(await target()); restartedSource = true;
            }
          }
        } else {
          remoteId = task.engineTaskId ?? await add(await target());
          if (task.engineTaskId) {
            try { await engine.resume(remoteId); }
            catch (cause) {
              if (!isMissingRemoteTask(cause, task.engineId)) throw cause;
              remoteId = await add(await target());
            }
          }
        }
      } catch (cause) {
        const current = this.current(task.id);
        await this.save({ ...current, state: "failed", stage: undefined, speedBytesPerSecond: 0, error: errorMessage(cause), updatedAt: nowIso(),
          ...(current.pendingAria2 ? { errorCode: statusFailureCode(cause) } : {}),
          ...(submittingFreshOutput ? { freshOutputRequired: true } : {}) });
        return;
      }
      if (recoveredSubmission) {
        await this.acceptReservation(this.current(task.id), recoveredSubmission);
        return;
      }
      if (completedStatus) {
        const next: DownloadTask = { ...task, ...completedStatus, state: "completed", stage: "completed",
          error: undefined, errorCode: undefined, speedBytesPerSecond: 0, updatedAt: nowIso(),
          tempPath: completedStatus.files.length === 1 ? completedStatus.files[0] : undefined };
        await this.save(next);
        this.deps.onComplete?.(next);
        return;
      }
      const current = this.current(task.id);
      const started: DownloadTask = { ...current, ...(adoptedStatus ? {
          totalBytes: adoptedStatus.totalBytes, completedBytes: adoptedStatus.completedBytes,
          speedBytesPerSecond: adoptedStatus.speedBytesPerSecond, files: adoptedStatus.files,
          ...(adoptedStatus.stage ? { stage: adoptedStatus.stage } : {}),
          ...(adoptedStatus.filename ? { filename: adoptedStatus.filename } : {}),
        } : {}), engineTaskId: remoteId, state: "downloading",
        ...(current.pendingAria2 ? { pendingAria2: undefined } : {}),
        ...(freshAria2File ? { freshOutputRequired: undefined } : {}),
        ...(isolatedFilename ? { filename: isolatedFilename } : {}),
        ...(restartedSource || (createdRemote && task.engineId === "mobile_http") ? { totalBytes: 0, completedBytes: 0, files: [], tempPath: undefined } : {}),
        ...(!adoptedStatus?.stage ? { stage: task.protocol === "torrent" ? "fetching_torrent" : task.protocol === "magnet" ? "fetching_metadata" : "connecting" } : {}),
        error: undefined, errorCode: undefined, updatedAt: nowIso() };
      try { await this.save(started); }
      catch (cause) {
        if (current.pendingAria2) throw new Error("本地记录保存失败，已保留任务编号，可刷新状态找回原任务。", { cause });
        let stopped = false;
        try {
          if (createdRemote) await engine.cancel(remoteId);
          else await engine.pause(remoteId);
          stopped = true;
        } catch { /* Keep the remote handle visible so the user can stop it. */ }
        const recovered: DownloadTask = { ...started, state: stopped ? createdRemote ? "failed" : "paused" : "downloading", engineTaskId: stopped && createdRemote ? undefined : remoteId,
          ...(freshAria2File && createdRemote && stopped ? { freshOutputRequired: true } : {}),
          error: stopped ? "本地记录保存失败，已停止远端任务。请检查磁盘后重试。" : "引擎已启动但记录保存失败，请在下载引擎中检查并停止任务。" };
        this.tasks = this.tasks.map((entry) => entry.id === task.id ? recovered : entry);
        this.emit();
        try { await this.deps.repository.update(recovered); } catch { /* Preserve in-memory recovery and surface the storage fault. */ }
        throw new Error(recovered.error, { cause });
      }
    });
  }

  private async inspectReservation(task: DownloadTask, engine: DownloadEngine): Promise<DownloadStatus | undefined> {
    const reservation = task.pendingAria2;
    if (!reservation || !engine.inspectReservedTask) throw new Error("当前无法核对待确认的内置 aria2 任务");
    const status = await engine.inspectReservedTask(reservation.id);
    if (!status) return;
    const path = status.files[0];
    const name = status.files.length === 1 && reservation.filenames.find((filename) => matchesAria2Output(task.directory, filename, path));
    if (status.engineTaskId?.toLowerCase() !== reservation.id.toLowerCase() || !name) {
      throw new Error("aria2 任务编号或输出文件与提交记录不一致，已保留待确认记录");
    }
    return { ...status, filename: name };
  }

  private async acceptReservation(task: DownloadTask, status: DownloadStatus): Promise<void> {
    const completed = status.state === "completed";
    const confirmed: DownloadTask = { ...task, ...status,
      filename: status.filename ?? task.filename, directory: task.directory, pendingAria2: undefined, freshOutputRequired: undefined,
      error: status.error, errorCode: status.errorCode, updatedAt: nowIso(),
      tempPath: completed ? status.files[0] : undefined };
    await this.save(confirmed);
    if (completed) this.deps.onComplete?.(confirmed);
  }

  private async stopCancelledReservation(task: DownloadTask, engine: DownloadEngine, status: DownloadStatus): Promise<void> {
    if (["downloading", "paused", "queued"].includes(status.state)) await engine.cancel(task.pendingAria2!.id);
    await this.save({ ...task, pendingAria2: undefined, error: undefined, errorCode: "USER_CANCELLED", updatedAt: nowIso() });
  }

  private async syncEngineSettings(): Promise<void> {
    const groups = new Map<string, DownloadTask[]>();
    for (const task of this.tasks) {
      if (!task.engineTaskId || !["downloading", "queued", "paused"].includes(task.state)) continue;
      const key = JSON.stringify([task.engineId, task.engineEndpoint ?? this.endpointFor(task.engineId) ?? ""]);
      const group = groups.get(key) ?? []; group.push(task); groups.set(key, group);
    }
    const settings: DownloadEngineSettings = { maxConcurrentDownloads: this.deps.settings().maxConcurrentDownloads,
      speedLimitBytesPerSecond: this.deps.settings().speedLimitBytesPerSecond };
    const signature = JSON.stringify(settings);
    const failures: string[] = [];
    for (const [key, group] of groups) {
      try {
        const engine = this.engine(group[0]);
        if (!engine.applySettings) continue;
        const handles = new Set(group.map((task) => task.engineTaskId!));
        const previous = this.appliedSettings.get(key);
        if (previous?.signature === signature && [...handles].every((id) => previous.handles.has(id))) continue;
        await engine.applySettings(settings, [...handles]);
        this.appliedSettings.set(key, { signature, handles });
      } catch (cause) { failures.push(errorMessage(cause)); }
    }
    if (failures.length) throw new Error("运行中的下载设置未能同步：" + [...new Set(failures)].join("；"));
  }
  private current(id: string): DownloadTask {
    const task = this.tasks.find((entry) => entry.id === id);
    if (!task) throw new Error("该下载任务已被移除，请刷新列表。");
    return task;
  }
  private endpointFor(id: string): string | undefined { const settings = this.deps.settings(); return id === "aria2" ? settings.aria2Endpoint : id === "qbittorrent" ? settings.qbittorrentEndpoint : undefined; }
  private engine(task: DownloadTask): DownloadEngine { return this.deps.engine(task.engineId, task.engineEndpoint); }
  private isFreshAria2File(task: DownloadTask): boolean {
    return task.engineId === "aria2" && task.protocol === "http" && this.deps.requiresFreshTarget?.(task) === true;
  }
  private rememberCancelled(id: string): void {
    try {
      if (typeof localStorage !== "undefined") {
        const key = "acgn-hub.cancelled-recovery.v1";
        const ids = JSON.parse(localStorage.getItem(key) ?? "[]") as string[];
        localStorage.setItem(key, JSON.stringify([...new Set([...ids, id])]));
      }
    } catch { /* Disk storage may itself be unavailable; the visible state still remains cancelled. */ }
  }
  private cancelledRecovery(): Set<string> {
    try {
      if (typeof localStorage === "undefined") return new Set();
      const value: unknown = JSON.parse(localStorage.getItem("acgn-hub.cancelled-recovery.v1") ?? "[]");
      return new Set(Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === "string") : []);
    } catch { return new Set(); }
  }
  private clearCancelledRecovery(id: string): void {
    try {
      const ids = this.cancelledRecovery(); ids.delete(id);
      if (typeof localStorage !== "undefined") localStorage.setItem("acgn-hub.cancelled-recovery.v1", JSON.stringify([...ids]));
    } catch { /* An already persisted cancellation is authoritative even if marker cleanup fails. */ }
  }
  private requireState(task: DownloadTask, states: DownloadState[], action: string): void {
    if (!states.includes(task.state)) throw new Error("当前任务状态无法" + action + "，请刷新后重试。");
  }
  private async save(task: DownloadTask): Promise<void> {
    await this.deps.repository.update(task);
    const previous = this.tasks.find((entry) => entry.id === task.id);
    if (!task.pendingAria2 || previous?.pendingAria2?.id !== task.pendingAria2.id || previous.state !== task.state) {
      this.reservationPolls.delete(task.id);
    }
    this.tasks = this.tasks.map((entry) => entry.id === task.id ? task : entry);
    this.emit();
  }
  private async savePolled(previous: DownloadTask, next: DownloadTask): Promise<DownloadTask | undefined> {
    const changed = (Object.keys(next) as Array<keyof DownloadTask>).some((key) => key === "files"
      ? previous.files.length !== next.files.length || next.files.some((path, index) => path !== previous.files[index])
      : next[key] !== previous[key]);
    if (!changed) return;
    const saved = { ...next, updatedAt: nowIso() };
    await this.save(saved);
    return saved;
  }
  private emit(): void { this.deps.onChange([...this.tasks]); }
  private lock<T>(id: string, action: () => Promise<T>): Promise<T> {
    const pending = (this.locks.get(id) ?? Promise.resolve()).catch(() => undefined).then(action);
    this.locks.set(id, pending);
    void pending.finally(() => { if (this.locks.get(id) === pending) this.locks.delete(id); }).catch(() => undefined);
    return pending;
  }
}

function freshOutputFilename(previous?: string): string {
  const name = sanitizeFileName(previous ?? "下载文件");
  const extension = /\.[a-z\d]{1,12}$/i.exec(name)?.[0] ?? "";
  const stem = (extension ? name.slice(0, -extension.length) : name).replace(/ - 重试 [a-z\d-]+$/i, "");
  return `${stem.slice(0, 116)} - 重试 ${newId()}${extension}`;
}

function matchesAria2Output(directory: string, filename: string, reportedPath: string): boolean {
  const normalize = (path: string) => path.replace(/\\/g, "/").replace(/^[a-z]:/i, (drive) => drive.toUpperCase());
  return normalize(reportedPath) === `${normalize(directory).replace(/\/+$/, "")}/${filename}`;
}

export function errorMessage(cause: unknown): string {
  return cause instanceof Error ? cause.message : typeof cause === "string" ? cause : "操作未完成，请重试。";
}

function isMissingRemoteTask(cause: unknown, engineId: string): boolean {
  // The native missing-record message is exact. Permission, corruption or
  // transport failures must retain their handle and never re-submit a URL.
  const message = errorMessage(cause);
  if (engineId === "mobile_http") return message === "没有找到安卓下载记录；请从资源页重新添加";
  return engineId === "aria2" && /(?:GID|download task|任务).*(?:not found|不存在)/i.test(message);
}
function statusFailureCode(cause: unknown): string {
  return /connect|network|fetch|timed?\s*out|timeout|socket|无法连接|连接失败|连接.*拒绝|RPC.*(?:unavailable|不可用|失联|离线)/i.test(errorMessage(cause))
    ? "ENGINE_UNREACHABLE" : "ENGINE_STATUS_UNAVAILABLE";
}
