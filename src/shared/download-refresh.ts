import type { DownloadTask } from "@/domain/download";

/** A missing aria2 receipt can leave a live download behind a terminal UI state. */
export function needsBackgroundDownloadRefresh(task: DownloadTask): boolean {
  return task.pendingAria2 !== undefined || ["queued", "downloading", "paused"].includes(task.state) ||
    (task.state === "failed" && task.errorCode === "ENGINE_TASK_NOT_FOUND");
}
