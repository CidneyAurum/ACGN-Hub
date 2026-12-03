import { describe, expect, it } from "vitest";
import type { DownloadTask } from "@/domain/download";
import type { LocalDownloadTask } from "@/domain/local-download";
import { LEGACY_VIEWER_PROGRESS_PREFIX, localViewerProgressKey, writeLocalViewerProgress } from "@/domain/local-viewer";
import {
  carryRenamedReadingProgress, collectRecentReading, LEGACY_RECENT_READING_KEY, RECENT_READING_KEY, rememberRecentReading, replayOrganizedReadingProgress, verifiedRecentReading,
  type RecentReadingRecord, type RecentReadingStorage,
} from "@/domain/recent-reading";

const directory = "D:\\Books";
const comicPath = directory + "\\纸城 - 第1话.cbz";
const bookPath = directory + "\\远行 - 第2卷.epub";
const fileIdentity = { sizeBytes: 1200, modifiedAt: "1793400000000000000", contentSha256: "a".repeat(64) };
const comicOwner = { collection: "local", id: "comic" } as const;
const bookOwner = { collection: "engine", id: "books" } as const;
const localTask: LocalDownloadTask = {
  id: "comic", kind: "manga", title: "纸城", sourceName: "固定来源", stage: "completed", directory, outputPath: comicPath,
  completedUnits: 10, totalUnits: 10, createdAt: "2026-10-31", updatedAt: "2026-10-31",
  reading: { seriesTitle: "纸城", unitTitle: "第1话", mediaId: "bangumi:901" },
};
const engineTask: DownloadTask = {
  id: "books", engineId: "aria2", state: "completed", sourceUrl: "https://fixture.example.test/book.epub", protocol: "http",
  directory, files: [bookPath, directory + "\\附件.pdf"], totalBytes: 1200, completedBytes: 1200, speedBytesPerSecond: 0,
  dedupeKey: "books", createdAt: "2026-10-31", updatedAt: "2026-10-31",
};

function memory(): RecentReadingStorage {
  const data = new Map<string, string>();
  return {
    get length() { return data.size; },
    key: (index) => [...data.keys()][index] ?? null,
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => { data.set(key, value); },
  };
}

function setup() {
  const storage = memory();
  storage.setItem(localViewerProgressKey(comicPath, { ...fileIdentity, kind: "comic" }, comicOwner), "3");
  storage.setItem(localViewerProgressKey(bookPath, { ...fileIdentity, kind: "text" }, bookOwner), "0.27");
  const input = {
    storage, localTasks: [localTask], engineTasks: [engineTask],
    ownedLocalOutput: () => comicPath, configuredRoots: [],
  };
  const book: RecentReadingRecord = { ...fileIdentity, ...bookOwner, path: bookPath, kind: "text", readAt: 1000, chapter: "第六章" };
  rememberRecentReading(storage, book);
  return { storage, input, book };
}

describe("continue reading on home", () => {
  it("prioritizes timestamped reads and includes verified owner progress without a bookmark", () => {
    const { input } = setup();
    const candidates = collectRecentReading(input);
    expect(candidates.map(({ path }) => path)).toEqual([bookPath, comicPath]);
    expect(verifiedRecentReading(candidates, [fileIdentity, fileIdentity])).toMatchObject([
      { collection: "engine", id: "books", path: bookPath, chapter: "第六章", position: 0.27 },
      { collection: "local", id: "comic", path: comicPath, unitTitle: "第1话", mediaId: "bangumi:901", position: 3 },
    ]);
  });

  it("preserves only a verified local file's matching source work identity", () => {
    const { input } = setup();
    const mediaId = "source:catalogue:123";
    const sourceDisplayName = { type: "mangabz", catalogue: "a".repeat(64), itemId: "123" } as const;
    const reading = { seriesTitle: "纸城", mediaId, sourceDisplayName };
    const checked = (localReading: LocalDownloadTask["reading"]) => verifiedRecentReading(collectRecentReading({
      ...input,
      localTasks: [{ ...localTask, reading: localReading }],
      engineTasks: [{ ...engineTask, mediaId }],
    }), [fileIdentity, fileIdentity]);
    const [book, comic] = checked(reading);
    expect(book.sourceDisplayName).toBeUndefined();
    expect(comic.sourceDisplayName).toEqual(sourceDisplayName);
    expect(checked({ ...reading, mediaId: "bangumi:123" })[1].sourceDisplayName).toBeUndefined();
    expect(checked({ ...reading, sourceDisplayName: { ...sourceDisplayName, itemId: "456" } })[1].sourceDisplayName).toBeUndefined();
  });

  it("drops missing or replaced outputs and stale ownership while keeping actual saved positions", () => {
    const { input, storage } = setup();
    const candidates = collectRecentReading(input);
    expect(verifiedRecentReading(candidates, [null, { ...fileIdentity, modifiedAt: "new" }])).toEqual([]);
    expect(collectRecentReading({ ...input, ownedLocalOutput: () => undefined }).map(({ path }) => path)).toEqual([bookPath]);
    expect(storage.getItem(localViewerProgressKey(comicPath, { ...fileIdentity, kind: "comic" }, comicOwner))).toBe("3");
  });

  it("does not assign another task's reading position through a path alias", () => {
    const { input } = setup();
    expect(collectRecentReading({
      ...input, engineTasks: [engineTask, { ...engineTask, id: "other", files: [comicPath.toLowerCase()] }],
    }).map(({ path }) => path)).toEqual([bookPath, comicPath]);
  });

  it("restores the verified chapter after same-size, same-timestamp files trade places", () => {
    const { input, storage, book } = setup();
    const replacement = { ...book, contentSha256: "b".repeat(64), readAt: 3000, chapter: "第九章" };
    expect(verifiedRecentReading(collectRecentReading(input), [replacement, fileIdentity])).toMatchObject([{ path: comicPath, position: 3 }]);
    storage.setItem(localViewerProgressKey(bookPath, replacement, bookOwner), "0.7");
    rememberRecentReading(storage, { ...fileIdentity, collection: "local", id: localTask.id, path: comicPath, kind: "comic", readAt: 2000 });
    rememberRecentReading(storage, replacement);
    const candidates = collectRecentReading(input);
    expect(candidates.map(({ path }) => path)).toEqual([bookPath, comicPath]);
    expect(verifiedRecentReading(candidates, [replacement, fileIdentity])).toMatchObject([
      { path: bookPath, chapter: "第九章", position: 0.7 },
      { path: comicPath, position: 3 },
    ]);
    expect(verifiedRecentReading(candidates, [fileIdentity, fileIdentity])).toMatchObject([
      { path: comicPath, position: 3 },
      { path: bookPath, chapter: "第六章", position: 0.27 },
    ]);
  });

  it("retains v1 positions and bookmarks without promoting them even when metadata and owner agree", () => {
    const { input, book } = setup();
    const storage = memory();
    const identity = [bookPath, "text", fileIdentity.sizeBytes, fileIdentity.modifiedAt];
    const unownedKey = LEGACY_VIEWER_PROGRESS_PREFIX + JSON.stringify(identity);
    const ownedKey = LEGACY_VIEWER_PROGRESS_PREFIX + JSON.stringify([...identity, bookOwner.collection, bookOwner.id]);
    const { contentSha256: _hash, ...legacy } = book;
    const rawBookmark = JSON.stringify([legacy]);
    storage.setItem(unownedKey, "0.45");
    storage.setItem(ownedKey, "0.63");
    storage.setItem(LEGACY_RECENT_READING_KEY, rawBookmark);
    expect(collectRecentReading({ ...input, storage, localTasks: [] })).toEqual([]);
    expect(storage.getItem(localViewerProgressKey(bookPath, book, bookOwner))).toBeNull();
    expect(storage.getItem(unownedKey)).toBe("0.45");
    expect(storage.getItem(ownedKey)).toBe("0.63");
    expect(storage.getItem(LEGACY_RECENT_READING_KEY)).toBe(rawBookmark);
  });

  it("keeps a replacement task's position independent from a known owner at the same path and timestamp", () => {
    const { input, storage, book } = setup();
    const replacement = { ...book, id: "replacement", readAt: 2000, chapter: "第三章" };
    const task = { ...engineTask, id: replacement.id };
    const oldKey = localViewerProgressKey(bookPath, book, bookOwner);
    const newKey = localViewerProgressKey(bookPath, replacement, replacement);
    expect(newKey).not.toBe(oldKey);
    expect(storage.getItem(newKey)).toBeNull();
    expect(collectRecentReading({ ...input, localTasks: [], engineTasks: [task] })).toEqual([]);

    expect(writeLocalViewerProgress(storage, newKey, 0.4, { block: 12, offset: 0.5 })).toBe(true);
    rememberRecentReading(storage, replacement);
    expect(storage.getItem(oldKey)).toBe("0.27");
    for (const [engine, position, chapter] of [[task, 0.4, "第三章"], [engineTask, 0.27, "第六章"]] as const) {
      const candidates = collectRecentReading({ ...input, localTasks: [], engineTasks: [engine] });
      expect(verifiedRecentReading(candidates, [fileIdentity])).toMatchObject([{ id: engine.id, position, chapter }]);
    }
    expect(collectRecentReading({ ...input, localTasks: [], engineTasks: [{ ...task, id: "third" }] })).toEqual([]);
  });
});

describe("reading progress after a completed download rename", () => {
  const renamedPath = directory + "\\远行（收藏名）.EPUB";
  const renamedIdentity = { ...fileIdentity, modifiedAt: "1793400001000000000" };
  const originalKey = localViewerProgressKey(bookPath, { ...fileIdentity, kind: "text" }, bookOwner);
  const renamedKey = localViewerProgressKey(renamedPath, { ...renamedIdentity, kind: "text" }, bookOwner);
  const rename = { before: fileIdentity, after: renamedIdentity };

  it("copies the exact position and matching bookmark while preserving ownership, chapter and time", () => {
    const { storage, input, book } = setup();
    const otherPosition = { ...book, id: "different-task", readAt: 2000 };
    const staleFile = { ...book, modifiedAt: "1793390000000000000", readAt: 100 };
    const differentCollection = { ...book, collection: "local" };
    const differentKind = { ...book, kind: "comic" };
    const differentPath = { ...book, path: bookPath + ".previous" };
    storage.setItem(RECENT_READING_KEY, JSON.stringify([otherPosition, book, staleFile, differentCollection, differentKind, differentPath]));

    expect(carryRenamedReadingProgress(storage, engineTask.id, bookPath, renamedPath, rename)).toBe(true);
    expect(storage.getItem(originalKey)).toBe("0.27");
    expect(storage.getItem(renamedKey)).toBe("0.27");
    expect(JSON.parse(storage.getItem(RECENT_READING_KEY)!)).toEqual([
      otherPosition, { ...book, ...renamedIdentity, path: renamedPath }, book, differentCollection, differentKind, differentPath, staleFile,
    ]);
    const candidates = collectRecentReading({ ...input, engineTasks: [{ ...engineTask, finalPath: renamedPath }] });
    expect(verifiedRecentReading(candidates, [renamedIdentity, fileIdentity])[0]).toMatchObject({
      path: renamedPath, chapter: "第六章", position: 0.27,
    });
  });

  it.each(["0", "0.8", "broken"])("leaves existing new-file progress and chapter untouched (%s)", (existing) => {
    const { storage, book } = setup();
    const next = { ...book, ...renamedIdentity, path: renamedPath, chapter: "第八章", readAt: 3000 };
    rememberRecentReading(storage, next);
    const records = storage.getItem(RECENT_READING_KEY);
    storage.setItem(renamedKey, existing);

    expect(carryRenamedReadingProgress(storage, engineTask.id, bookPath, renamedPath, rename)).toBe(false);
    expect(storage.getItem(renamedKey)).toBe(existing);
    expect(storage.getItem(RECENT_READING_KEY)).toBe(records);
  });

  it("copies a verified position without a bookmark or fresh read time", () => {
    const storage = memory();
    const destination = directory + "\\纸城 收藏名.cbz";
    storage.setItem(localViewerProgressKey(comicPath, { ...fileIdentity, kind: "comic" }, bookOwner), "3");
    expect(carryRenamedReadingProgress(storage, engineTask.id, comicPath, destination, rename)).toBe(true);
    expect(storage.getItem(localViewerProgressKey(destination, { ...renamedIdentity, kind: "comic" }, bookOwner))).toBe("3");
    expect(storage.getItem(RECENT_READING_KEY)).toBeNull();
  });

  it("will not transfer a position owned only by a different task through a rename", () => {
    const { storage } = setup();
    expect(carryRenamedReadingProgress(storage, "other", bookPath, renamedPath, rename)).toBe(false);
    expect(storage.getItem(renamedKey)).toBeNull();
    expect(storage.getItem(originalKey)).toBe("0.27");
  });

  it.each(["rename", "organize"] as const)("preserves the text anchor and both task owners after %s", (operation) => {
    const { storage, book } = setup();
    const scoped = { ...book, id: "replacement", readAt: 2000 };
    const anotherOwner = { ...book, ...renamedIdentity, path: renamedPath, id: "other-at-destination", readAt: 3000 };
    const sourceKey = localViewerProgressKey(bookPath, scoped, scoped);
    const anchor = { block: 23, offset: 0.5 };
    expect(writeLocalViewerProgress(storage, sourceKey, 0.53, anchor)).toBe(true);
    rememberRecentReading(storage, scoped);
    const otherTargetKey = localViewerProgressKey(renamedPath, anotherOwner, anotherOwner);
    storage.setItem(otherTargetKey, "0.8");
    rememberRecentReading(storage, anotherOwner);

    const move = operation === "rename" ? carryRenamedReadingProgress : replayOrganizedReadingProgress;
    expect(move(storage, scoped.id, bookPath, renamedPath, rename)).toBe(operation === "rename" ? true : "handled");
    const targetKey = localViewerProgressKey(renamedPath, { ...scoped, ...renamedIdentity }, scoped);
    expect(targetKey).not.toBe(otherTargetKey);
    expect(JSON.parse(storage.getItem(targetKey)!)).toEqual({ position: 0.53, anchor });
    expect(storage.getItem(otherTargetKey)).toBe("0.8");
    expect(storage.getItem(originalKey)).toBe("0.27");
    expect(storage.getItem(sourceKey)).toBe(storage.getItem(targetKey));
  });

  it("ignores missing or invalid positions and unsafe file identities", () => {
    const { storage } = setup();
    const records = storage.getItem(RECENT_READING_KEY);
    const falseClaims = [
      { ...rename, before: { ...fileIdentity, modifiedAt: "1793410000000000000" } },
      { ...rename, after: { ...renamedIdentity, sizeBytes: 1201 } },
      { ...rename, after: { ...renamedIdentity, contentSha256: "not a hash" } },
      { ...rename, after: { ...renamedIdentity, contentSha256: "b".repeat(64) } },
    ];
    for (const claimed of falseClaims) {
      expect(carryRenamedReadingProgress(storage, engineTask.id, bookPath, renamedPath, claimed)).toBe(false);
    }
    expect(carryRenamedReadingProgress(storage, engineTask.id, bookPath, renamedPath + ".txt", rename)).toBe(false);
    storage.setItem(originalKey, "1.2");
    expect(carryRenamedReadingProgress(storage, engineTask.id, bookPath, renamedPath, rename)).toBe(false);
    expect(storage.getItem(renamedKey)).toBeNull();
    expect(storage.getItem(RECENT_READING_KEY)).toBe(records);
  });

  it("retains a transferred position even when bookmark metadata cannot be written", () => {
    const { storage } = setup();
    const records = storage.getItem(RECENT_READING_KEY);
    const blocked = { ...storage, setItem(key: string, value: string) {
      if (key === RECENT_READING_KEY) throw new Error("storage is unavailable");
      storage.setItem(key, value);
    } };
    expect(carryRenamedReadingProgress(blocked, engineTask.id, bookPath, renamedPath, rename)).toBe(true);
    expect(storage.getItem(renamedKey)).toBe("0.27");
    expect(storage.getItem(RECENT_READING_KEY)).toBe(records);
  });
});

describe("replaying a durable organized reading receipt", () => {
  const movedPath = "D:\\Library\\远行 - 第2卷.epub";
  const after = { ...fileIdentity, modifiedAt: "1793400001000000000" };
  const oldKey = localViewerProgressKey(bookPath, { ...fileIdentity, kind: "text" }, bookOwner);
  const movedKey = localViewerProgressKey(movedPath, { ...after, kind: "text" }, bookOwner);
  const replay = (storage: Pick<RecentReadingStorage, "getItem" | "setItem">) =>
    replayOrganizedReadingProgress(storage, engineTask.id, bookPath, movedPath, { before: fileIdentity, after });

  it("retries the unwritten position after the bookmark was already moved", () => {
    const { storage, book } = setup();
    const blockedPosition = { ...storage, setItem(key: string, value: string) {
      if (key === movedKey) throw new Error("storage quota");
      storage.setItem(key, value);
    } };

    expect(replay(blockedPosition)).toBe("retry");
    expect(storage.getItem(oldKey)).toBe("0.27");
    expect(storage.getItem(movedKey)).toBeNull();
    expect(JSON.parse(storage.getItem(RECENT_READING_KEY)!)).toEqual([{ ...book, ...after, path: movedPath }, book]);

    expect(replay(storage)).toBe("handled");
    const rebound = storage.getItem(RECENT_READING_KEY);
    expect(replay(storage)).toBe("handled");
    expect(storage.getItem(movedKey)).toBe("0.27");
    expect(storage.getItem(RECENT_READING_KEY)).toBe(rebound);
  });

  it("retains the receipt if a source read or bookmark write fails", () => {
    const { storage } = setup();
    const originalBookmark = storage.getItem(RECENT_READING_KEY);
    const blockedRead = { ...storage, getItem(key: string) {
      if (key === oldKey) throw new Error("storage read unavailable");
      return storage.getItem(key);
    } };
    const blockedBookmark = { ...storage, setItem(key: string, value: string) {
      if (key === RECENT_READING_KEY) throw new Error("storage write unavailable");
      storage.setItem(key, value);
    } };

    expect(replay(blockedRead)).toBe("retry");
    expect(replay(blockedBookmark)).toBe("retry");
    expect(storage.getItem(movedKey)).toBeNull();
    expect(storage.getItem(RECENT_READING_KEY)).toBe(originalBookmark);
    expect(replay(storage)).toBe("handled");
    expect(storage.getItem(movedKey)).toBe("0.27");
  });

  it.each(["0.27", "0.8", "broken"])("keeps an existing position and never moves an old chapter onto it (%s)", (position) => {
    const { storage } = setup();
    const originalBookmark = storage.getItem(RECENT_READING_KEY);
    storage.setItem(movedKey, position);

    expect(replay(storage)).toBe("handled");
    expect(storage.getItem(movedKey)).toBe(position);
    expect(storage.getItem(RECENT_READING_KEY)).toBe(originalBookmark);
  });

  it("copies a missing position without overwriting an existing destination bookmark", () => {
    const { storage, book } = setup();
    rememberRecentReading(storage, { ...book, ...after, path: movedPath, chapter: "第八章", readAt: 2000 });
    const bookmarks = storage.getItem(RECENT_READING_KEY);

    expect(replay(storage)).toBe("handled");
    expect(storage.getItem(movedKey)).toBe("0.27");
    expect(storage.getItem(RECENT_READING_KEY)).toBe(bookmarks);
  });

  it("adds the moved version beside another destination version and keeps the source ownership", () => {
    const { storage, book, input } = setup();
    const previousDestination = { ...book, path: movedPath, modifiedAt: "1793400000900000000", chapter: "第八章", readAt: 2000 };
    rememberRecentReading(storage, previousDestination);
    expect(replay(storage)).toBe("handled");
    expect(JSON.parse(storage.getItem(RECENT_READING_KEY)!)).toEqual([previousDestination, { ...book, ...after, path: movedPath }, book]);
    expect(storage.getItem(movedKey)).toBe("0.27");
    const other = { ...engineTask, id: "other" };
    expect(collectRecentReading({ ...input, localTasks: [], engineTasks: [other] })).toEqual([]);
  });

  it("acknowledges a receipt without copying a different task's position", () => {
    const { storage } = setup();
    const bookmarks = storage.getItem(RECENT_READING_KEY);
    expect(replayOrganizedReadingProgress(storage, "other", bookPath, movedPath, { before: fileIdentity, after })).toBe("handled");
    expect(storage.getItem(movedKey)).toBeNull();
    expect(storage.getItem(RECENT_READING_KEY)).toBe(bookmarks);
  });

  it("keeps both ends of the move when the oldest bookmark fills the history", () => {
    const { storage, book } = setup();
    const otherBookmarks = Array.from({ length: 39 }, (_, index) => ({
      ...book, path: directory + `\\第${index + 3}卷.epub`, readAt: book.readAt + 100 - index,
    }));
    storage.setItem(RECENT_READING_KEY, JSON.stringify([...otherBookmarks, book]));
    expect(replay(storage)).toBe("handled");
    expect(JSON.parse(storage.getItem(RECENT_READING_KEY)!)).toEqual([
      ...otherBookmarks.slice(0, 38), { ...book, ...after, path: movedPath }, book,
    ]);
  });

  it("retains malformed bookmark data but still copies the numeric position", () => {
    const { storage } = setup();
    storage.setItem(RECENT_READING_KEY, "broken");

    expect(replay(storage)).toBe("handled");
    expect(storage.getItem(movedKey)).toBe("0.27");
    expect(storage.getItem(RECENT_READING_KEY)).toBe("broken");
  });

  it("acknowledges absent or invalid old progress without adding a destination bookmark", () => {
    const storage = memory();
    expect(replay(storage)).toBe("handled");
    storage.setItem(oldKey, "1.2");
    expect(replay(storage)).toBe("handled");
    storage.setItem(oldKey, "broken");
    expect(replay(storage)).toBe("handled");
    expect(storage.getItem(movedKey)).toBeNull();
    expect(storage.getItem(RECENT_READING_KEY)).toBeNull();
  });
});
