export const DOWNLOAD_STATES = [
  "queued",
  "downloading",
  "paused",
  "completed",
  "failed",
  "cancelled",
] as const;

export type DownloadState = (typeof DOWNLOAD_STATES)[number];

export type DownloadProtocol = "http" | "magnet" | "torrent";
export type DownloadStage = "queued_engine" | "fetching_torrent" | "fetching_metadata" | "connecting" | "retry_wait" | "downloading" | "checking" | "completed";

export interface DownloadNaming {
  status: "renamed" | "failed" | "skipped";
  originalFileName?: string;
  originalPath?: string;
  currentFileName?: string;
  renamedAt?: string;
  message?: string;
}

export interface OrganizedOutput {
  sourcePath: string;
  destinationPath: string;
}

export function isOrganizedOutputs(value: unknown): value is OrganizedOutput[] {
  return Array.isArray(value) && value.length <= 5_000 && value.every((entry: unknown) => {
    if (!entry || typeof entry !== "object" || Array.isArray(entry) || Object.keys(entry).length !== 2) return false;
    const { sourcePath, destinationPath } = entry as Partial<OrganizedOutput>;
    return [sourcePath, destinationPath].every((path) => typeof path === "string" && !!path.trim() && !/[\u0000-\u001f]/.test(path));
  });
}

export interface DownloadDiagnostics {
  stage?: DownloadStage;
  /** Connected peers reported by the BT engine, rather than a public swarm estimate. */
  peers?: number;
  infoHash?: string;
  verifiedBytes?: number;
  verifyIntegrityPending?: boolean;
}

export interface DownloadEngineSettings {
  maxConcurrentDownloads: number;
  speedLimitBytesPerSecond: number;
}

export const isLegacyDownloadProtocol = (protocol: string): boolean =>
  !["http", "magnet", "torrent"].includes(protocol);

export interface DownloadTarget {
  protocol: DownloadProtocol;
  url: string;
  filename?: string;
}

export interface DownloadTask extends DownloadDiagnostics {
  naming?: DownloadNaming;
  /** Stored before the RPC call so an interrupted submission is recoverable. */
  pendingAria2?: { id: string; filenames: string[] };
  /** A Windows source job may have left an unverified aria2 control file. */
  freshOutputRequired?: boolean;
  id: string;
  engineId: string;
  engineEndpoint?: string;
  engineTaskId?: string;
  mediaId?: string;
  resourceId?: string;
  sourceName?: string;
  sourceUrl: string;
  protocol: DownloadProtocol;
  directory: string;
  filename?: string;
  state: DownloadState;
  totalBytes: number;
  completedBytes: number;
  speedBytesPerSecond: number;
  connections?: number;
  /** Connected seeders reported by the download engine. */
  seeders?: number;
  errorCode?: string;
  files: string[];
  /** Individual files moved to the library. The engine's registered paths remain in files. */
  organizedOutputs?: OrganizedOutput[];
  tempPath?: string;
  finalPath?: string;
  error?: string;
  dedupeKey: string;
  createdAt: string;
  updatedAt: string;
}

export interface DownloadStatus extends DownloadDiagnostics {
  engineTaskId?: string;
  filename?: string;
  /** Native mobile downloads return the checked canonical output directory. */
  directory?: string;
  state: DownloadState;
  totalBytes: number;
  completedBytes: number;
  speedBytesPerSecond: number;
  files: string[];
  connections?: number;
  seeders?: number;
  error?: string;
  errorCode?: string;
}

export interface DownloadOptions {
  directory: string;
  filename?: string;
  /** Optional GID reserved by the managed engine before the caller submits. */
  engineTaskId?: string;
  speedLimitBytesPerSecond?: number;
  /** New aria2 HTTP jobs only; native Android and BT transfers retain their own policy. */
  httpConnectionsPerServer?: number;
  clientTag?: string;
}
