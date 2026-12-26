import { resourceBookEdition } from "./book-reading-edition";
import { downloadOutputPathKey } from "./download-output";
import { getLocalViewerKind, isLocalFileHash, type LocalFileFingerprint } from "./local-viewer";
import type { LocalDownloadReading, LocalDownloadTask } from "./local-download";

export const BOOK_EXTENSIONS = ["txt", "epub", "cbz", "zip"];
export const FILE_REVIEW_LIMIT = 100;

export interface BookProbeTarget { path: string; allowedRoot: string }
export interface CheckedBookFile extends BookProbeTarget { fingerprint: LocalFileFingerprint }

export interface BookImportDraft extends CheckedBookFile {
  selected: boolean;
  allowDuplicateComic?: boolean;
  title: string;
  unitNumber: number | "";
  edition: string;
  mediaId: string;
}

export interface BookRepairRequest {
  taskId: string;
  title: string;
  path: string;
  before: LocalFileFingerprint;
}

export interface BookRepairMatch extends BookRepairRequest { destination: CheckedBookFile }

export function bookExtension(path: string): string {
  if (/\.zip$/i.test(path)) return "cbz";
  return path.split(/[\\/]/).pop()?.split(".").pop()?.toLowerCase() ?? "";
}

export function isBookFile(path: string): boolean {
  const kind = getLocalViewerKind(path);
  return kind === "comic" || kind === "text";
}

export function bookProbeTarget(path: string): BookProbeTarget | undefined {
  if (!isBookFile(path) || !downloadOutputPathKey(path)) return;
  const separator = Math.max(path.lastIndexOf("\\"), path.lastIndexOf("/"));
  const hasDriveRoot = separator === 2 && /^[a-z]:/i.test(path);
  const allowedRoot = path.slice(0, !separator || hasDriveRoot ? separator + 1 : separator);
  if (allowedRoot && downloadOutputPathKey(allowedRoot)) return { path, allowedRoot };
}

export function isBookFingerprint(value: unknown): value is LocalFileFingerprint {
  if (!value || typeof value !== "object") return false;
  const fingerprint = value as Partial<LocalFileFingerprint>;
  return typeof fingerprint.sizeBytes === "number" && Number.isSafeInteger(fingerprint.sizeBytes) && fingerprint.sizeBytes > 0 &&
    typeof fingerprint.modifiedAt === "string" && fingerprint.modifiedAt.length > 0 && fingerprint.modifiedAt.length <= 128 &&
    isLocalFileHash(fingerprint.contentSha256);
}

export function bookDraft(file: CheckedBookFile): BookImportDraft {
  return { ...file, ...bookLabel(file.path), edition: "", mediaId: "", selected: true };
}

export function bookLabel(path: string): Pick<BookImportDraft, "title" | "unitNumber"> {
  const filename = path.split(/[\\/]/).pop() ?? path;
  const stem = filename.slice(0, filename.lastIndexOf(".")).normalize("NFKC").trim();
  const suffix = stem.match(/(?:[\s._·\-–—]+\s*|^)(?:第\s*(\d{1,5}(?:\.\d{1,3})?)\s*(?:卷|话|話|章|節|节)|(?:vol(?:ume)?|chapter|ch)\.?[\s._-]*(\d{1,5}(?:\.\d{1,3})?))$/i);
  const title = (suffix ? stem.slice(0, suffix.index).trim() : stem) || stem;
  return { title: title.slice(0, 150), unitNumber: suffix ? Number(suffix[1] ?? suffix[2]) : "" };
}

export function bookReadingMetadata(book: Pick<BookImportDraft, "title" | "unitNumber" | "edition" | "mediaId" | "path">): LocalDownloadReading {
  const seriesTitle = book.title.trim();
  const edition = book.edition.trim();
  const unitNumber = book.unitNumber === "" ? undefined : book.unitNumber;
  if (!seriesTitle || seriesTitle.length > 150 || edition.length > 80 || /[\p{Cc}]/u.test(seriesTitle + edition) ||
      (unitNumber !== undefined && (!Number.isFinite(unitNumber) || unitNumber < 0 || unitNumber > 100_000))) {
    throw new Error("请核对作品名、版本标签和卷章编号。");
  }
  const bookEdition = edition ? resourceBookEdition({
    sourceId: "local-books",
    sourceItemId: JSON.stringify([book.mediaId || seriesTitle.normalize("NFKC").toLowerCase(), edition.normalize("NFKC").toLowerCase(), bookExtension(book.path)]),
    metadata: {},
  }) : undefined;
  return {
    seriesTitle,
    ...(book.mediaId ? { mediaId: book.mediaId } : {}),
    ...(bookEdition ? { bookEdition } : {}),
    ...(unitNumber !== undefined ? { unitNumber, unitTitle: "第 " + unitNumber + (getLocalViewerKind(book.path) === "comic" ? " 话" : " 卷") } : {}),
  };
}

export function bookContentKey(path: string, fingerprint: LocalFileFingerprint): string {
  return JSON.stringify([bookExtension(path), fingerprint.sizeBytes, fingerprint.contentSha256]);
}

export function matchBookRepairs(requests: readonly BookRepairRequest[], candidates: readonly CheckedBookFile[]): BookRepairMatch[] {
  const destinations = new Map<string, CheckedBookFile[]>();
  for (const candidate of candidates) {
    const key = bookContentKey(candidate.path, candidate.fingerprint);
    const matches = destinations.get(key) ?? [];
    matches.push(candidate);
    destinations.set(key, matches);
  }
  const claims = new Map<string, number>();
  for (const request of requests) {
    const key = bookContentKey(request.path, request.before);
    claims.set(key, (claims.get(key) ?? 0) + 1);
  }
  return requests.flatMap((request) => {
    const key = bookContentKey(request.path, request.before);
    const matches = destinations.get(key);
    return claims.get(key) === 1 && matches?.length === 1 &&
      downloadOutputPathKey(matches[0].path) !== downloadOutputPathKey(request.path) ? [{ ...request, destination: matches[0] }] : [];
  });
}

export function referencedBookContentKeys(tasks: readonly LocalDownloadTask[]): Set<string> {
  return new Set(tasks.flatMap((task) => task.stage === "completed" && task.contentFingerprint
    ? [bookContentKey(task.outputPath, task.contentFingerprint)] : []));
}
