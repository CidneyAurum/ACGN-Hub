import type { DownloadTask } from "./download";

export interface DownloadOutput {
  path: string;
  allowedRoot: string;
  label: string;
}

const SUPPORTED = /\.(?:mp4|mkv|webm|m4v|mov|avi|ts|cbz|txt|epub|pdf)$/i;

interface ComparablePath { value: string; windows: boolean }
/** Lexical filtering for UI choices only; the native opener checks the real file. */
function comparablePath(path: string): ComparablePath | undefined {
  const value = path.trim();
  if (!value || /[\u0000-\u001f]/.test(value)) return;
  if (value.split(/[\\/]/).some((part) => part === "." || part === "..")) return;
  // Native canonicalization may yield this DOS spelling; never accept device paths.
  const dos = value.replace(/^\\\\\?\\UNC\\/i, "\\\\").replace(/^\\\\\?\\(?=[A-Za-z]:\\)/, "");
  if (/^[A-Za-z]:[\\/]/.test(dos)) {
    if (/[<>:"|?*]/.test(dos.slice(2))) return;
    return { value: dos.replace(/\\/g, "/").replace(/\/+$/, "").toLocaleLowerCase(), windows: true };
  }
  if (/^\\\\[^\\/?]+[\\/][^\\/?]+/.test(dos)) {
    if (/[<>:"|?*]/.test(dos)) return;
    return { value: dos.replace(/\\/g, "/").replace(/\/+$/, "").toLocaleLowerCase(), windows: true };
  }
  if (value.startsWith("/") && !value.startsWith("//")) return { value: value.replace(/\/+$/, "") || "/", windows: false };
  return;
}

function output(path: string, roots: readonly string[], mediaOnly = true): DownloadOutput | undefined {
  if (mediaOnly && !SUPPORTED.test(path.trim())) return;
  if (!mediaOnly && (path.split(/[\\/]/).some((part) => part.startsWith(".")) || /\.(?:part|tmp)$/i.test(path.trim()))) return;
  const candidate = comparablePath(path);
  if (!candidate) return;
  const root = roots.find((value) => {
    const checked = comparablePath(value);
    if (!checked || checked.windows !== candidate.windows || candidate.value === checked.value) return false;
    return candidate.value.startsWith(checked.value === "/" ? "/" : checked.value + "/");
  });
  if (!root) return;
  return { path: path.trim(), allowedRoot: root.trim(), label: path.trim().split(/[\\/]/).pop()! };
}

export function downloadOutputPathKey(path: string): string | undefined {
  return comparablePath(path)?.value;
}

export function unorganizedDownloadPaths(task: DownloadTask, paths: readonly string[] = task.files): string[] {
  const moved = new Set(task.organizedOutputs?.map(({ sourcePath }) => downloadOutputPathKey(sourcePath)));
  return paths.filter((path) => !moved.has(downloadOutputPathKey(path)));
}

/** A directory registered by an older task can contain files expanded in the organizer. */
export function isUnorganizedTaskFile(task: DownloadTask, path: string): boolean {
  return task.state === "completed" && isRegisteredTaskFile(task, path) && unorganizedDownloadPaths(task, [path]).length > 0;
}

function isRegisteredTaskFile(task: DownloadTask, path: string): boolean {
  const key = downloadOutputPathKey(path);
  return !!key && task.files.some((registered) => downloadOutputPathKey(registered) === key || Boolean(output(path, [registered], false)));
}

/**
 * Completed engine tasks may expose only their registered files. Once organized,
 * each stored move replaces its registered source. Legacy finalPath remains
 * a single choice within an explicit setting root.
 */
export function getCompletedDownloadOutputs(task: DownloadTask, configuredRoots: readonly string[] = []): DownloadOutput[] {
  return completedFiles(task, configuredRoots, true);
}

/** Explicit export choices; native sharing rechecks the private file and its boundary. */
export function getCompletedDownloadFiles(task: DownloadTask, configuredRoots: readonly string[] = []): DownloadOutput[] {
  return completedFiles(task, configuredRoots, false);
}

function completedFiles(task: DownloadTask, configuredRoots: readonly string[], mediaOnly: boolean): DownloadOutput[] {
  if (task.state !== "completed") return [];
  if (!task.organizedOutputs?.length && task.finalPath) {
    const final = output(task.finalPath, [task.directory, ...configuredRoots], mediaOnly);
    return final ? [final] : [];
  }
  const seen = new Set<string>();
  const current = [
    ...unorganizedDownloadPaths(task).map((path) => ({ path, roots: [task.directory] })),
    ...(task.organizedOutputs ?? []).filter(({ sourcePath }) => isRegisteredTaskFile(task, sourcePath))
      .map(({ destinationPath }) => ({ path: destinationPath, roots: [task.directory, ...configuredRoots] })),
  ];
  return current.flatMap(({ path, roots }) => {
    const item = output(path, roots, mediaOnly);
    const key = item ? downloadOutputPathKey(item.path)! : "";
    if (!item || seen.has(key)) return [];
    seen.add(key);
    return [item];
  });
}
