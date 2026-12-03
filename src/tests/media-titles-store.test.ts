import { createPinia, setActivePinia } from "pinia";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { parseDisplayNameBackup, serializeDisplayNameBackup } from "@/domain/display-name-backup";
import type { Media } from "@/domain/media";
import { displayNameCatalogue, sourceDisplayNameIdentity } from "@/domain/source-display-name";
import type { SourceConfig } from "@/domain/source";
import { useMediaTitlesStore } from "@/stores/media-titles";

const book: Media = { id: "bangumi:900001", type: "novel", title: "原有译名", aliases: ["目录译名", "另一种译名"], externalIds: [], metadata: {} };
const other: Media = { ...book, id: "source:builtin:lnovel:900002", title: "另一本书" };
const second: Media = { ...book, id: "bangumi:900002", title: "另一本目录作品" };
const storageKey = "acgn-hub.media-titles.v1";

beforeEach(() => {
  const data = new Map<string, string>();
  vi.stubGlobal("window", { localStorage: {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => data.set(key, value),
  } });
  setActivePinia(createPinia());
});

afterEach(() => vi.unstubAllGlobals());

it("retains evidence and remembers a dismissed source title per work across new searches and restarts", async () => {
  const titles = useMediaTitlesStore();
  const suggestion = "来源补充译名";
  const evidence = ["轻小说来源", "插图目录"];
  await titles.rememberSources(book.id, [suggestion], suggestion, true, undefined, evidence);
  await titles.rememberSources(second.id, [suggestion], suggestion, true, undefined, evidence);
  expect(titles.titleBasis(book)).toEqual({ kind: "suggested", sources: evidence });
  await titles.ignoreSourceTitle(book, suggestion, true);
  await titles.rememberSources(book.id, [suggestion], suggestion, true, undefined, evidence);

  const restored = useMediaTitlesStore(createPinia());
  expect(restored.titleBasis(book)).toEqual({ kind: "catalogue", sources: [] });
  expect(restored.recognized(book).aliases).not.toContain(suggestion);
  expect(restored.ignoredSourceTitles(book)).toEqual([suggestion]);
  expect(restored.displayTitle(second)).toBe(suggestion);
  await restored.ignoreSourceTitle(book, suggestion, false);
  await restored.rememberSources(book.id, [suggestion], suggestion, true, undefined, evidence);
  expect(restored.titleBasis(book)).toEqual({ kind: "suggested", sources: evidence });
});

it("restores work-scoped candidate rejection without erasing a manually set display name", async () => {
  const titles = useMediaTitlesStore();
  const candidate = { key: JSON.stringify(["lnovel", "a", "rev1", "101"]), title: "来源中的作品", sourceName: "目录 A" };
  await titles.setPreferred(book, "我确定的名称");
  await titles.ignoreSourceCandidate(book, candidate, true);
  const restored = useMediaTitlesStore(createPinia());
  expect(restored.ignoredSourceCandidates(book)).toEqual([candidate]);
  expect(restored.ignoredSourceCandidates(second)).toEqual([]);
  expect(restored.displayTitle(book)).toBe("我确定的名称");
  await restored.ignoreSourceCandidate(book, candidate, false);
  expect(restored.ignoredSourceCandidates(book)).toEqual([]);
});

it("keeps the last confirmed default during partial comparisons and updates it only on a complete round", async () => {
  const titles = useMediaTitlesStore();
  await titles.rememberSources(book.id, ["目录译名"], "目录译名", false);
  expect(titles.displayTitle(book)).toBe(book.title);
  expect(titles.recognized(book).aliases).toContain("目录译名");

  await titles.rememberSources(book.id, ["目录译名"], "目录译名", true);
  await titles.rememberSources(book.id, ["另一种译名"], "另一种译名", false);
  expect(titles.displayTitle(book)).toBe("目录译名");
  await titles.rememberSources(book.id, ["另一种译名"], undefined, false);
  expect(titles.displayTitle(book)).toBe("目录译名");

  await titles.setPreferred(book.id, "我的书名");
  await titles.rememberSources(book.id, book.aliases, undefined, true);
  setActivePinia(createPinia());
  const restored = useMediaTitlesStore();
  expect(restored.displayTitle(book)).toBe("我的书名");
  await restored.resetPreferred(book.id);
  expect(restored.displayTitle(book)).toBe(book.title);
});

it("uses the same title priorities for media IDs without a loaded catalogue record", async () => {
  const titles = useMediaTitlesStore();
  const reviewedId = "bangumi:573423";
  const fallback = "下载时的文件名";
  expect(titles.displayTitleForId(undefined, fallback)).toBe(fallback);
  expect(titles.displayTitleForId(book.id, fallback)).toBe(fallback);

  await titles.rememberSources(book.id, ["目录译名"], "目录译名", true);
  await titles.rememberSources(reviewedId, ["不采用的目录译名"], "不采用的目录译名", true);
  expect(titles.displayTitleForId(book.id, fallback)).toBe("目录译名");
  expect(titles.displayTitleForId(reviewedId, fallback)).toBe("玩乐关系");
  await titles.setPreferred(reviewedId, "我的书名");
  expect(titles.displayTitleForId(reviewedId, fallback)).toBe("我的书名");
});

it("backs up manually chosen names when the source has a proven catalogue identity", async () => {
  const titles = useMediaTitlesStore();
  const config: SourceConfig = { id: "builtin:lnovel", type: "lnovel", name: "测试轻小说目录", url: "https://catalogue.test/subpath", enabled: true,
    createdAt: "2026-12-02T00:00:00Z", updatedAt: "2026-12-02T00:00:00Z" };
  const source = (await sourceDisplayNameIdentity(config, "lnovel:https://catalogue.test", "900002"))!;
  expect(source.catalogue).toMatch(/^[a-f0-9]{64}$/);
  const media = { ...other, metadata: { sourceDisplayName: source, sourceConfigId: config.id, sourceItemId: source.itemId, sourceType: config.type } };
  await titles.rememberSources(book.id, ["目录译名"], "目录译名", true);
  await titles.setPreferred(other.id, "旧版名称");
  await titles.setPreferred(media, "自选书名");
  await titles.setPreferred("source:builtin:rss:https://example.test/?token=secret", "单次订阅");
  await titles.setPreferred("vndb:v123", "自选游戏名");

  const backup = titles.exportBackup();
  expect(backup).toMatchObject({ count: 2, omitted: 2 });
  expect(parseDisplayNameBackup(backup.text)).toEqual([
    { source, title: "自选书名" },
    { id: "vndb:v123", title: "自选游戏名" },
  ]);
  expect(backup.text).not.toMatch(/目录译名|旧版名称|catalogue\.test|secret|单次订阅|sourceTitles/);
  expect(titles.displayTitle(other)).toBe("旧版名称");
  expect(titles.displayTitle(media)).toBe("自选书名");
  expect(titles.displayTitleForId(media.id, media.title, source)).toBe("自选书名");
  expect(titles.displayTitleForId(media.id, media.title, { ...source, catalogue: "0".repeat(64) })).toBe(media.title);
  expect(titles.displayTitle({ ...media, metadata: { ...media.metadata, sourceDisplayName: { ...source, catalogue: "0".repeat(64) } } })).toBe(media.title);
  await titles.resetPreferred(media);
  expect(titles.displayTitle(media)).toBe(media.title);
  expect(titles.displayTitle(other)).toBe("旧版名称");
});

it("uses the same catalogue scope as each adapter and omits authenticated sources", async () => {
  const config: SourceConfig = { id: "custom", name: "测试目录", type: "wenku8_epub", url: "https://books.example/a/", enabled: true,
    createdAt: "2026-12-02T00:00:00Z", updatedAt: "2026-12-02T00:00:00Z" };
  const main = await displayNameCatalogue(config);
  expect(main?.catalogue).toMatch(/^[a-f0-9]{64}$/);
  expect(await displayNameCatalogue({ ...config, id: "new", url: "https://books.example/a", enabled: false })).toEqual(main);
  expect(await displayNameCatalogue({ ...config, url: "https://books.example/b" })).not.toEqual(main);
  expect(await displayNameCatalogue(config, "wenku8_epub:https://books.example/different")).toBeUndefined();

  const manga = { ...config, type: "copymanga" as const };
  const publicDirectory = await displayNameCatalogue(manga);
  expect(publicDirectory?.catalogue).toMatch(/^[a-f0-9]{64}$/);
  expect(await displayNameCatalogue({ ...manga, url: "https://books.example/b" })).toEqual(publicDirectory);
  expect(await displayNameCatalogue({ ...manga, token: "test-token" })).toBeUndefined();
  expect(await displayNameCatalogue({ ...manga, url: "https://books.example/?token=test-token" })).toBeUndefined();
  expect(await displayNameCatalogue({ ...manga, url: "https://name:pass@books.example/" })).toBeUndefined();
});

it("previews without writing, then merges by ID and preserves local title evidence after reload", async () => {
  const titles = useMediaTitlesStore();
  await titles.setPreferred(book.id, "本机书名");
  await titles.rememberSources(second.id, ["本机来源名"], "本机来源名", true);
  const backup = serializeDisplayNameBackup([
    { id: book.id, title: "外部书名" },
    { id: second.id, title: "恢复名称" },
    { id: other.id, title: "旧版来源名称" },
  ]);
  const original = window.localStorage.getItem(storageKey);
  await expect(titles.previewBackup(backup)).resolves.toEqual({ added: 1, kept: 1, legacySourceNames: 1 });
  expect(window.localStorage.getItem(storageKey)).toBe(original);
  expect(titles.displayTitle(second)).toBe("本机来源名");

  await expect(titles.importBackup(backup)).resolves.toEqual({ added: 1, kept: 1, legacySourceNames: 1 });
  await expect(titles.importBackup(backup)).resolves.toEqual({ added: 0, kept: 2, legacySourceNames: 1 });
  setActivePinia(createPinia());
  const restored = useMediaTitlesStore();
  expect(restored.displayTitle(book)).toBe("本机书名");
  expect(restored.displayTitle(second)).toBe("恢复名称");
  expect(restored.displayTitle(other)).toBe(other.title);
  await restored.resetPreferred(second.id);
  expect(restored.displayTitle(second)).toBe("本机来源名");
});

it("rechecks conflicting preferences at confirmation", async () => {
  const titles = useMediaTitlesStore();
  const backup = serializeDisplayNameBackup([{ id: book.id, title: "外部书名" }]);
  await expect(titles.previewBackup(backup)).resolves.toEqual({ added: 1, kept: 0 });

  window.localStorage.setItem(storageKey, JSON.stringify([[book.id, { preferred: "刚设置的书名", sourceTitles: [] }]]));
  await expect(titles.importBackup(backup)).resolves.toEqual({ added: 0, kept: 1 });
  expect(titles.displayTitle(book)).toBe("刚设置的书名");
  expect(window.localStorage.getItem(storageKey)).toContain("刚设置的书名");
});

it("finds every saved ID matching a complete personal or confirmed source title", async () => {
  const titles = useMediaTitlesStore();
  await titles.setPreferred(book.id, "Ａ．　共用译名");
  await titles.rememberSources(other.id, ["A. 共用译名"], undefined, false);
  expect(titles.findMatchingMediaIds(" a.   共用译名 ")).toEqual([book.id, other.id]);
  expect(titles.findMatchingMediaIds("共用译名")).toEqual([]);
  expect(titles.findMatchingMediaIds("a 共用译名")).toEqual([]);
  await titles.resetPreferred(book.id);
  expect(titles.findMatchingMediaIds("a. 共用译名")).toEqual([other.id]);
});

it("keeps restored names when an older store records evidence or edits a different work", async () => {
  const importer = useMediaTitlesStore();
  const older = useMediaTitlesStore(createPinia());
  await importer.importBackup(serializeDisplayNameBackup([{ id: book.id, title: "恢复名称" }]));

  await older.rememberSources(book.id, ["后续目录译名"], "后续目录译名", true);
  expect(older.displayTitle(book)).toBe("恢复名称");
  await older.setPreferred(other.id, "另一本的手动名称");
  await older.resetPreferred(other.id);

  const restored = useMediaTitlesStore(createPinia());
  expect(restored.displayTitle(book)).toBe("恢复名称");
  expect(restored.recognized(book).aliases).toContain("后续目录译名");
  expect(restored.displayTitle(other)).toBe(other.title);
});

it("uses the same write lock for imports, manual edits and current source evidence", async () => {
  const titles = useMediaTitlesStore();
  const importer = useMediaTitlesStore(createPinia());
  let resume!: () => void;
  let queue: Promise<unknown> = new Promise<void>((resolve) => { resume = resolve; });
  const request = vi.fn((name: string, write: () => Promise<unknown>) => {
    expect(name).toBe(storageKey);
    const result = queue.then(write);
    queue = result.catch(() => undefined);
    return result;
  });
  Object.defineProperty(window, "navigator", { value: { locks: { request } } });
  let sourceIsCurrent = true;
  const backup = serializeDisplayNameBackup([{ id: book.id, title: "备份书名" }, { id: second.id, title: "恢复书名" }]);
  const manual = titles.setPreferred(book.id, "手选书名");
  const evidence = titles.rememberSources(book.id, ["现用来源名"], "现用来源名", true);
  const stale = importer.rememberSources(book.id, ["过期来源名"], "过期来源名", true, () => sourceIsCurrent);
  const imported = importer.importBackup(backup);
  expect(request).toHaveBeenCalledTimes(4);
  await expect(importer.previewBackup(backup)).resolves.toEqual({ added: 2, kept: 0 });
  expect(window.localStorage.getItem(storageKey)).toBeNull();

  sourceIsCurrent = false;
  resume();
  await Promise.all([manual, evidence, stale]);
  await expect(imported).resolves.toEqual({ added: 1, kept: 1 });
  const latest = useMediaTitlesStore(createPinia());
  expect(latest.displayTitle(book)).toBe("手选书名");
  expect(latest.displayTitle(second)).toBe("恢复书名");
  expect(latest.recognized(book).title).toBe("现用来源名");
  expect(latest.recognized(book).aliases).not.toContain("过期来源名");
  await latest.resetPreferred(book.id);
  expect(request).toHaveBeenCalledTimes(5);
  expect(latest.displayTitle(book)).toBe("现用来源名");
});

it("flags malformed storage before a title edit can overwrite the original data", async () => {
  const broken = JSON.stringify([[book.id, { preferred: "手选书名", sourceTitles: [] }], null]);
  window.localStorage.setItem(storageKey, broken);
  const titles = useMediaTitlesStore();
  expect(titles.displayTitle(book)).toBe("手选书名");
  await expect(titles.setPreferred(other.id, "第二本书的新名称")).rejects.toThrow("原记录仍保留");
  await expect(titles.rememberSources(book.id, ["目录名"], "目录名", true)).rejects.toThrow("原记录仍保留");
  expect(window.localStorage.getItem(storageKey)).toBe(broken);
});

it("leaves existing data intact if validation or storage fails", async () => {
  const titles = useMediaTitlesStore();
  await titles.setPreferred(book.id, "本机书名");
  const original = window.localStorage.getItem(storageKey);
  const preference = { id: second.id, title: "恢复名称" };

  for (const invalid of [
    serializeDisplayNameBackup([preference, preference]),
    serializeDisplayNameBackup([preference, { id: "source:builtin:rss:https://example.test", title: "网址条目" }]),
    serializeDisplayNameBackup([preference, { id: book.id, title: " " }]),
    serializeDisplayNameBackup([preference]).replace('"version": 1', '"version": 3'),
  ]) {
    await expect(titles.importBackup(invalid)).rejects.toThrow();
  }
  const write = vi.spyOn(window.localStorage, "setItem").mockImplementation(() => {
    throw new Error("QuotaExceededError");
  });
  await expect(titles.importBackup(serializeDisplayNameBackup([preference]))).rejects.toThrow("QuotaExceededError");
  write.mockRestore();
  expect(window.localStorage.getItem(storageKey)).toBe(original);
  expect(titles.displayTitle(book)).toBe("本机书名");
  expect(titles.displayTitle(other)).toBe(other.title);
});
