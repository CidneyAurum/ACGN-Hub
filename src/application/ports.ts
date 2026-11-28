import type {
  DownloadOptions,
  DownloadStatus,
  DownloadTarget,
  DownloadTask,
  DownloadEngineSettings,
} from "@/domain/download";

export interface TaskRepository {
  initialize(): Promise<void>;
  list(): Promise<DownloadTask[]>;
  insert(task: DownloadTask): Promise<void>;
  update(task: DownloadTask): Promise<void>;
  remove(id: string): Promise<void>;
  findById(id: string): Promise<DownloadTask | undefined>;
}

export interface DownloadEngine {
  readonly id: string;
  add(target: DownloadTarget, options: DownloadOptions): Promise<string>;
  reserveTaskId?(target: DownloadTarget): string | undefined;
  /** Undefined means the engine explicitly reported this exact reservation missing. */
  inspectReservedTask?(engineTaskId: string): Promise<DownloadStatus | undefined>;
  pause(engineTaskId: string): Promise<void>;
  resume(engineTaskId: string): Promise<void>;
  /** Update a source-owned URL in the same stopped job; the native engine must verify any retained partial. */
  resumeWithTarget?(engineTaskId: string, target: DownloadTarget): Promise<void>;
  cancel(engineTaskId: string): Promise<void>;
  status(engineTaskId: string, context?: Pick<DownloadTarget, "protocol">): Promise<DownloadStatus>;
  /** Optional so external engines and existing integrations retain their contract. */
  applySettings?(settings: DownloadEngineSettings, engineTaskIds: string[]): Promise<void>;
}
