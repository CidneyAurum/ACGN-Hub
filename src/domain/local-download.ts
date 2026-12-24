import type { LocalFileFingerprint, LocalFileMetadata } from "./local-viewer";
import { canonicalSourceItemId, catalogueSourceMediaId, isCatalogueSourceMediaId, isSourceDisplayNameIdentity, type SourceDisplayNameIdentity } from "./source-display-name";

export type LocalDownloadKind = "novel" | "manga" | "video";
export type LocalDownloadStage = "preparing" | "downloading" | "packaging" | "completed" | "failed" | "cancelled";

export interface LocalDownloadCleanupPath {
  path: string;
  allowedRoot: string;
}

export interface LocalDownloadReading {
  mediaId?: string;
  resourceId?: string;
  sourceDisplayName?: SourceDisplayNameIdentity;
  /** Source edition captured when these bytes were downloaded. */
  bookEdition?: string;
  comicEdition?: string;
  editionId?: string;
  seriesTitle: string;
  unitTitle?: string;
  unitNumber?: number;
}

export function sourceDisplayNameForReading(mediaId: string | undefined, value: unknown): SourceDisplayNameIdentity | undefined {
  if (typeof mediaId !== "string" || !mediaId.startsWith("source:") || !isSourceDisplayNameIdentity(value)) return;
  if (isCatalogueSourceMediaId(mediaId)) {
    return mediaId === catalogueSourceMediaId(value) ? value : undefined;
  }
  const separator = mediaId.lastIndexOf(":");
  if (separator > "source:".length && canonicalSourceItemId(value.type, mediaId.slice(separator + 1)) === canonicalSourceItemId(value.type, value.itemId)) return value;
}

export interface LocalDownloadTask {
  id: string;
  kind: LocalDownloadKind;
  title: string;
  sourceName: string;
  directory: string;
  outputPath: string;
  outputFingerprint?: LocalFileMetadata;
  contentFingerprint?: LocalFileFingerprint;
  /** An explicitly selected external book. It can be read but never deleted by a download action. */
  libraryReference?: "imported" | "relinked";
  reading?: LocalDownloadReading;
  cleanupPaths?: LocalDownloadCleanupPath[];
  stage: LocalDownloadStage;
  completedUnits: number;
  totalUnits: number;
  detail?: string;
  error?: string;
  createdAt: string;
  updatedAt: string;
}
