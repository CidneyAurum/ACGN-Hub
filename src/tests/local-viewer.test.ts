import { describe, expect, it } from "vitest";
import type { DownloadTask } from "@/domain/download";
import type { LocalDownloadTask } from "@/domain/local-download";
import {
  clampComicPage, clampVideoPosition, comicPageWindow, encodeLocalViewerResumeExpectation, getLocalViewerKind,
  localViewerProgressKey, parseLocalViewerProgress, parseLocalViewerResumeExpectation, readLocalViewerProgress, resolveLocalViewerTarget, writeLocalViewerProgress,
} from "@/domain/local-viewer";

const localTask: LocalDownloadTask = { id: "chapter", kind: "manga", title: "作品 · 第01话", sourceName: "漫画来源", directory: "D:\\Books", outputPath: "D:\\Books\\作品 - 第01话.cbz", stage: "completed", completedUnits: 12, totalUnits: 12, createdAt: "2026-10-31", updatedAt: "2026-10-31" };
const engineTask: DownloadTask = { id: "episode", engineId: "aria2", directory: "D:\\Incoming", sourceUrl: "magnet:?xt=urn:btih:test", protocol: "magnet", state: "completed", files: ["D:\\Incoming\\01.mp4", "D:\\Incoming\\02.mkv"], totalBytes: 100, completedBytes: 100, speedBytesPerSecond: 0, dedupeKey: "test", createdAt: "2026-10-31", updatedAt: "2026-10-31" };
const input = { collection: "local", id: localTask.id, localTasks: [localTask], engineTasks: [engineTask], ownedLocalOutput: () => localTask.outputPath, configuredRoots: ["D:\\Library"] };

describe("current local viewing targets", () => {
  it("opens the currently owned completed file and ignores no unregistered paths", () => {
    expect(resolveLocalViewerTarget(input)).toEqual({ path: localTask.outputPath, allowedRoot: localTask.directory, title: localTask.title, kind: "comic" });
    expect(() => resolveLocalViewerTarget({ ...input, file: "D:\\Secrets\\outside.cbz" })).toThrow("额外");
    expect(() => resolveLocalViewerTarget({ ...input, ownedLocalOutput: () => undefined })).toThrow("不再拥有");
    expect(() => resolveLocalViewerTarget({ ...input, localTasks: [{ ...localTask, stage: "downloading" }] })).toThrow("尚未完成");
    expect(() => resolveLocalViewerTarget({ ...input, localTasks: [{ ...localTask, outputPath: "D:\\Books\\renamed.cbz" }] })).toThrow("不再拥有");
  });

  it("requires a current registered choice for engine multi-file downloads", () => {
    const engine = { ...input, collection: "engine", id: engineTask.id };
    expect(() => resolveLocalViewerTarget(engine)).toThrow("选择一个");
    expect(resolveLocalViewerTarget({ ...engine, file: engineTask.files[1] })).toMatchObject({ path: engineTask.files[1], kind: "video", allowedRoot: engineTask.directory });
    for (const file of ["D:\\Incoming\\unknown.mp4", "D:\\Other\\01.mp4", [engineTask.files[0]], "", "D:\\Incoming\\..\\Other\\01.mp4"]) {
      expect(() => resolveLocalViewerTarget({ ...engine, file })).toThrow();
    }
  });

  it("revalidates renamed and organized engine paths instead of keeping stale choices", () => {
    const engine = { ...input, collection: "engine", id: engineTask.id, engineTasks: [{ ...engineTask, files: [engineTask.files[0]], finalPath: "D:\\Library\\作品.mp4" }] };
    expect(resolveLocalViewerTarget(engine)).toMatchObject({ path: "D:\\Library\\作品.mp4", allowedRoot: "D:\\Library" });
    expect(() => resolveLocalViewerTarget({ ...engine, file: engineTask.files[0] })).toThrow("当前登记");
    expect(() => resolveLocalViewerTarget({ ...engine, configuredRoots: [] })).toThrow();
    expect(() => resolveLocalViewerTarget({ ...engine, engineTasks: [{ ...engineTask, state: "cancelled" }] })).toThrow("尚未完成");
  });

  it("rejects unsupported formats and invalid task routes", () => {
    expect(getLocalViewerKind("第1话.CBZ")).toBe("comic");
    expect(getLocalViewerKind("volume.TXT")).toBe("text");
    expect(getLocalViewerKind("volume.EPUB")).toBe("text");
    expect(getLocalViewerKind("episode.MKV")).toBe("video");
    expect(getLocalViewerKind("chapter.zip")).toBe("comic");
    for (const path of ["book.pdf", "script.html", "video.mp4.exe", "chapter.rar", "a.cbz?path=secret"]) expect(getLocalViewerKind(path)).toBeUndefined();
    for (const route of [{ collection: "other" }, { id: [] }, { id: "" }, { id: "missing" }]) expect(() => resolveLocalViewerTarget({ ...input, ...route })).toThrow();
  });
});

describe("local reading resume expectations", () => {
  const fingerprint = { kind: "comic" as const, sizeBytes: 104_857, modifiedAt: "fixture-file-version-1", contentSha256: "ab".repeat(32) };
  const path = localTask.outputPath;
  const valid = encodeLocalViewerResumeExpectation(path, fingerprint);
  const stale = "此续读入口已失效，请返回首页重新核对。";

  it("keeps ordinary routes optional and round-trips a reading file's exact fingerprint", () => {
    expect(parseLocalViewerResumeExpectation(undefined)).toBeUndefined();
    expect(parseLocalViewerResumeExpectation(valid)).toEqual({ path, ...fingerprint });
    const book = { ...fingerprint, kind: "text" as const, modifiedAt: "1793400000000000001" };
    const bookPath = "D:\\Books\\远行 第2卷\u007f\u0081.EPUB";
    expect(parseLocalViewerResumeExpectation(encodeLocalViewerResumeExpectation(bookPath, book))).toEqual({ path: bookPath, ...book });
  });

  it("rejects duplicate query parameters, absent values and malformed shapes", () => {
    for (const query of [null, "", [valid], [valid, valid], "{", "null", "[]", JSON.stringify({ path, ...fingerprint }),
      JSON.stringify([path, fingerprint.kind, fingerprint.sizeBytes, fingerprint.modifiedAt, fingerprint.contentSha256, "extra"])]) {
      expect(() => parseLocalViewerResumeExpectation(query)).toThrow(stale);
    }
  });

  it("rejects unsupported kinds and invalid paths, sizes, modification times or digests", () => {
    const { kind, sizeBytes, modifiedAt, contentSha256 } = fingerprint;
    for (const values of [
      ["", kind, sizeBytes, modifiedAt], ["X".repeat(32_769) + ".cbz", kind, sizeBytes, modifiedAt], ["bad\0file.cbz", kind, sizeBytes, modifiedAt],
      [path, "text", sizeBytes, modifiedAt], ["wrong.rar", kind, sizeBytes, modifiedAt], ["video.mp4", "video", sizeBytes, modifiedAt],
      [path, kind, 0, modifiedAt], [path, kind, -1, modifiedAt], [path, kind, 1.5, modifiedAt], [path, kind, Number.MAX_SAFE_INTEGER + 1, modifiedAt],
      [path, kind, sizeBytes, ""], [path, kind, sizeBytes, "t".repeat(129)], [path, kind, sizeBytes, "\u007f"],
    ]) {
      expect(() => parseLocalViewerResumeExpectation(JSON.stringify([...values, contentSha256]))).toThrow(stale);
    }
    for (const hash of [undefined, null, "ab", "x".repeat(64), "FF".repeat(32)]) {
      expect(() => parseLocalViewerResumeExpectation(JSON.stringify([path, kind, sizeBytes, modifiedAt, hash]))).toThrow(stale);
    }
  });

  it("does not grant an output path or allowed root to a forged expectation", () => {
    const otherFile = "D:\\Secrets\\outside.cbz";
    const expectation = parseLocalViewerResumeExpectation(encodeLocalViewerResumeExpectation(otherFile, fingerprint));
    expect(expectation).not.toHaveProperty("allowedRoot");
    expect(resolveLocalViewerTarget({ ...input, ...expectation })).toMatchObject({ path, allowedRoot: localTask.directory });
    expect(() => resolveLocalViewerTarget({ ...input, file: expectation?.path })).toThrow("额外");
  });
});

describe("local reading position", () => {
  it("keeps the numeric fallback for old, unknown or damaged paragraph anchors", () => {
    expect(parseLocalViewerProgress("0.6")).toEqual({ position: 0.6 });
    expect(parseLocalViewerProgress('{"position":0.6,"anchor":{"block":12,"offset":0.2}}')).toEqual({ position: 0.6, anchor: { block: 12, offset: 0.2 } });
    expect(parseLocalViewerProgress('{"position":0.6,"anchor":{"block":12,"offset":1.1}}')).toEqual({ position: 0.6 });
    expect(parseLocalViewerProgress('{"position":1,"anchor":{"edge":"end"}}')).toEqual({ position: 1, anchor: { edge: "end" } });
  });

  it("separates same-path same-metadata replacement files and task owners", () => {
    const identity = { kind: "comic" as const, sizeBytes: 100, modifiedAt: "1793400000000000000", contentSha256: "ab".repeat(32) };
    const first = localViewerProgressKey(localTask.outputPath, identity);
    expect(localViewerProgressKey(localTask.outputPath, identity)).toBe(first);
    expect(localViewerProgressKey(localTask.outputPath, { ...identity, sizeBytes: 101 })).not.toBe(first);
    expect(localViewerProgressKey(localTask.outputPath, { ...identity, modifiedAt: "1793400000000000001" })).not.toBe(first);
    expect(localViewerProgressKey(localTask.outputPath, { ...identity, contentSha256: "cd".repeat(32) })).not.toBe(first);
    expect(localViewerProgressKey(localTask.outputPath, identity, { collection: "local", id: localTask.id })).not.toBe(
      localViewerProgressKey(localTask.outputPath, identity, { collection: "engine", id: localTask.id }));
    expect(localViewerProgressKey(localTask.outputPath + "x", identity)).not.toBe(first);
  });

  it("ignores damaged progress and survives unavailable storage", () => {
    const values = new Map<string, string>();
    const storage = { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => { values.set(key, value); } };
    expect(readLocalViewerProgress(storage, "new")).toBeUndefined();
    expect(writeLocalViewerProgress(storage, "comic", 4)).toBe(true);
    expect(readLocalViewerProgress(storage, "comic")).toBe(4);
    for (const raw of ["bad", '"4"', "{}", "-1", "null", "1e999"]) { values.set("bad", raw); expect(readLocalViewerProgress(storage, "bad")).toBeUndefined(); }
    expect(writeLocalViewerProgress(storage, "comic", NaN)).toBe(false);
    const broken = { getItem: () => { throw new Error("unavailable"); }, setItem: () => { throw new Error("full"); } };
    expect(readLocalViewerProgress(broken, "comic")).toBeUndefined();
    expect(writeLocalViewerProgress(broken, "comic", 3)).toBe(false);
  });

  it("clamps pages and restores video time only after valid metadata", () => {
    expect(clampComicPage(30, 12)).toBe(11);
    expect(clampComicPage(-5, 12)).toBe(0);
    expect(clampComicPage(3.9, 12)).toBe(3);
    expect(clampComicPage(NaN, 12)).toBe(0);
    expect(clampVideoPosition(80, 100)).toBe(80);
    expect(clampVideoPosition(200, 100)).toBe(99.9);
    for (const duration of [NaN, Infinity, 0, -1]) expect(clampVideoPosition(80, duration)).toBeUndefined();
    expect(clampVideoPosition(-1, 100)).toBeUndefined();
    expect(clampVideoPosition(undefined, 100)).toBeUndefined();
  });

  it("keeps continuous reading to at most the current image and its neighbours", () => {
    expect(comicPageWindow(0, 17)).toEqual([0, 1]);
    expect(comicPageWindow(8, 17)).toEqual([7, 8, 9]);
    expect(comicPageWindow(16, 17)).toEqual([15, 16]);
    expect(comicPageWindow(999, 17)).toEqual([15, 16]);
    expect(comicPageWindow(-1, 17)).toEqual([0, 1]);
    expect(comicPageWindow(0, 0)).toEqual([]);
    expect(comicPageWindow(0, 1)).toEqual([0]);
  });
});
