import { createPinia } from "pinia";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Media } from "@/domain/media";
import type { SourceConfig } from "@/domain/source";
import { canConfirmSourceCandidate, supportsConfirmedSourceWork, type ConfirmedSourceWork } from "@/domain/confirmed-source-work";
import { confirmedSourceBackupMaxBytes } from "@/domain/confirmed-source-work-backup";
import { displayNameMaxLength } from "@/domain/display-name-backup";
import { useConfirmedSourceWorksStore } from "@/stores/confirmed-source-works";

const sourceFixture = vi.hoisted(() => ({ configs: [] as SourceConfig[] }));
vi.mock("@/infrastructure/database/create-source-config-repository", () => ({
  createSourceConfigRepository: async () => ({ list: async () => sourceFixture.configs }),
}));

const key = "acgn-hub.confirmed-source-works.v1";
const book: Media = { id: "bangumi:900001", type: "novel", title: "目录书名", aliases: [], externalIds: [], metadata: {} };
const source: SourceConfig = {
  id: "test:lnovel", type: "lnovel", name: "合成来源", url: "https://books.example.test/library/?token=fixture#ignored",
  token: "separate-token", enabled: true, createdAt: "", updatedAt: "",
};
const novel = { sourceId: "lnovel:https://books.example.test", sourceItemId: "71", title: " 已确认的译名 " };
const backupBinding: ConfirmedSourceWork = {
  mediaId: book.id, configId: source.id, configType: "lnovel", endpoint: "https://books.example.test/library",
  sourceItemId: novel.sourceItemId, title: novel.title.trim(),
};
function backupWith(bindings: unknown[], version = 1): string {
  return JSON.stringify({ format: "acgn-hub.confirmed-source-works", version, bindings });
}
const table = new Map<string, string>();
const storage = {
  getItem: (name: string) => table.get(name) ?? null,
  setItem: (name: string, value: string) => { table.set(name, value); },
};

beforeEach(() => {
  table.clear();
  table.set("acgn-hub.resource-source-migration.v18", "1");
  sourceFixture.configs = [source, ...["a-second-source", "a-third-source"].map((id) => ({ ...source, id }))];
  vi.stubGlobal("window", { localStorage: storage });
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function importWith(store: ReturnType<typeof useConfirmedSourceWorksStore>, text: string, configs: SourceConfig[]) {
  sourceFixture.configs = configs;
  return store.importBackup(text);
}

describe("confirmed source works", () => {
  it("restores the exact work for one stable catalogue endpoint without storing credentials", async () => {
    const first = useConfirmedSourceWorksStore(createPinia());
    await first.confirm(book, source, novel);
    const next = useConfirmedSourceWorksStore(createPinia());
    const binding = next.find(book.id, { ...source, name: "新来源名", url: "https://books.example.test/library", enabled: false });
    expect(binding).toEqual({
      mediaId: book.id, configId: source.id, configType: source.type, endpoint: "https://books.example.test/library",
      sourceItemId: novel.sourceItemId, title: "已确认的译名",
    });
    expect(table.get(key)).not.toMatch(/token|ignored|fixture/);
    expect(next.find(book.id, { ...source, url: "https://books.example.test/other" })).toBeUndefined();
    expect(next.find(book.id, { ...source, url: "https://other.example.test/library" })).toBeUndefined();
    expect(next.find(book.id, { ...source, id: "another-source" })).toBeUndefined();
    expect(next.find(book.id, { ...source, type: "wenku8_epub" })).toBeUndefined();
  });

  it("validates the catalogue class and rejects attachment, non-exact and wrong-source IDs", async () => {
    expect(supportsConfirmedSourceWork(book, source)).toBe(true);
    expect(supportsConfirmedSourceWork(book, { ...source, type: "rss" })).toBe(false);
    expect(supportsConfirmedSourceWork({ ...book, type: "manga" }, source)).toBe(false);
    expect(supportsConfirmedSourceWork({ ...book, id: "source:local:71" }, source)).toBe(false);
    expect(canConfirmSourceCandidate(book, source, { ...novel, sourceItemId: "71:1" })).toBe(false);
    expect(canConfirmSourceCandidate(book, source, { ...novel, sourceId: "lnovel:https://foreign.example.test" })).toBe(false);
    expect(canConfirmSourceCandidate(book, { ...source, url: "file:///catalogue" }, novel)).toBe(false);
    await expect(useConfirmedSourceWorksStore(createPinia()).confirm(book, source, { ...novel, sourceItemId: "7.1" })).rejects.toThrow("没有可绑定的来源作品 ID");
    expect(table.has(key)).toBe(false);
  });

  it("allows authentic manga catalogue IDs and EPUB numeric IDs", () => {
    const manga = { ...book, type: "manga" as const };
    const config = { ...source, type: "mangabz" as const, url: "https://www.mangabz.com" };
    expect(canConfirmSourceCandidate(manga, config, { ...novel, sourceId: "mangabz:https://mangabz.com", sourceItemId: "123456789012" })).toBe(true);
    expect(canConfirmSourceCandidate(manga, { ...source, type: "mangadex" }, {
      ...novel, sourceId: "mangadex:https://books.example.test", sourceItemId: "12345678-1234-1234-abcd-1234567890ab",
    })).toBe(true);
    expect(canConfirmSourceCandidate(manga, { ...source, type: "copymanga" }, {
      ...novel, sourceId: "copymanga:https://books.example.test", sourceItemId: "sample-comic",
    })).toBe(true);
    expect(canConfirmSourceCandidate(book, { ...source, type: "wenku8_epub" }, {
      ...novel, sourceId: "wenku8_epub:https://books.example.test/library",
    })).toBe(true);
  });

  it("merges later changes, replaces only the confirmed source for this work, and can remove it", async () => {
    const first = useConfirmedSourceWorksStore(createPinia());
    const second = useConfirmedSourceWorksStore(createPinia());
    const anotherBook = { ...book, id: "bangumi:900002" };
    const anotherSource = { ...source, id: "a-second-source" };
    await first.confirm(book, source, novel);
    await second.confirm(anotherBook, source, { ...novel, sourceItemId: "22" });
    await first.confirm(book, anotherSource, { ...novel, sourceItemId: "44" });
    await second.confirm(book, source, { ...novel, sourceItemId: "88" });
    expect(second.list(book.id).map((binding) => binding.sourceItemId)).toEqual(["44", "88"]);
    first.refresh();
    const updated = first.find(book.id, source)!;
    await first.remove(updated, first.revisionFor(updated));
    expect(first.list(book.id).map((binding) => binding.sourceItemId)).toEqual(["44"]);
    expect(first.find(anotherBook.id, source)?.sourceItemId).toBe("22");
  });

  it("keeps malformed data when a save is requested and preserves state if a write fails", async () => {
    const bad = '[{"mediaId":"bangumi:900001","sourceItemId":"incomplete"}]';
    table.set(key, bad);
    const malformed = useConfirmedSourceWorksStore(createPinia());
    expect(malformed.error).toContain("无法读取");
    await expect(malformed.confirm(book, source, novel)).rejects.toThrow("原记录已保留");
    expect(table.get(key)).toBe(bad);

    table.delete(key);
    const valid = useConfirmedSourceWorksStore(createPinia());
    await valid.confirm(book, source, novel);
    const previous = table.get(key);
    vi.spyOn(storage, "setItem").mockImplementation(() => { throw new Error("simulated write failure"); });
    await expect(valid.confirm(book, source, { ...novel, sourceItemId: "88" })).rejects.toThrow("无法保存");
    expect(valid.find(book.id, source)?.sourceItemId).toBe("71");
    expect(table.get(key)).toBe(previous);
  });

  it("lists all bindings as snapshots and protects a replacement from a stale removal confirmation", async () => {
    const first = useConfirmedSourceWorksStore(createPinia());
    const otherBook = { ...book, id: "bangumi:900002" };
    await first.confirm(book, source, novel);
    await first.confirm(otherBook, source, { ...novel, sourceItemId: "22" });
    const list = first.listAll();
    expect(list.map(({ mediaId }) => mediaId)).toEqual([book.id, otherBook.id]);
    const old = list.shift()!;
    const oldRevision = first.revisionFor(old);
    expect(first.listAll()).toHaveLength(2);
    await useConfirmedSourceWorksStore(createPinia()).confirm(book, source, { ...novel, sourceItemId: "88" });
    await expect(first.remove(old, oldRevision)).rejects.toThrow("这条绑定已更改");
    expect(first.find(book.id, source)?.sourceItemId).toBe("88");
    const replacement = first.list(book.id)[0];
    await first.remove(replacement, first.revisionFor(replacement));
    expect(first.listAll().map(({ mediaId }) => mediaId)).toEqual([otherBook.id]);
  });

  it("serializes two confirmations and preserves the first choice until the other is reconfirmed", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const queues = new Map<string, Promise<unknown>>([[key, gate]]);
    const request = vi.fn((name: string, commit: () => Promise<unknown>) => {
      const result = (queues.get(name) ?? Promise.resolve()).then(commit);
      queues.set(name, result.catch(() => undefined));
      return result;
    });
    Object.defineProperty(window, "navigator", { value: { locks: { request } } });
    const first = useConfirmedSourceWorksStore(createPinia());
    const second = useConfirmedSourceWorksStore(createPinia());
    const replacement = { ...novel, sourceItemId: "88" };
    const saved = first.confirm(book, source, novel);
    const conflicting = expect(second.confirm(book, source, replacement)).rejects.toThrow("这条绑定已更改");
    expect(request.mock.calls.map(([name]) => name)).toEqual([key, key]);
    expect(table.has(key)).toBe(false);

    release();
    await Promise.all([saved, conflicting]);
    expect(second.list(book.id)[0]?.sourceItemId).toBe(novel.sourceItemId);
    expect(request.mock.calls.some(([name]) => name === "acgn-hub.source-configs.v1")).toBe(true);
    await second.confirm(book, source, replacement);
    expect(second.list(book.id)[0]?.sourceItemId).toBe(replacement.sourceItemId);
  });

  it("checks the binding for the searched source even after another window's changes are visible", async () => {
    const first = useConfirmedSourceWorksStore(createPinia());
    const editor = useConfirmedSourceWorksStore(createPinia());
    const otherSource = sourceFixture.configs[1];
    const snapshot = first.bindingSearchSnapshot(book.id);
    const replacement = { ...novel, sourceItemId: "88" };
    await editor.confirm(book, source, replacement);
    first.refresh();

    await expect(first.confirm(book, source, novel, undefined, snapshot.get(source.id) ?? null))
      .rejects.toThrow("请重新搜索后再确认");
    expect(first.find(book.id, source)?.sourceItemId).toBe(replacement.sourceItemId);
    await first.confirm(book, otherSource, novel, undefined, snapshot.get(otherSource.id) ?? null);
    expect(first.find(book.id, otherSource)?.sourceItemId).toBe(novel.sourceItemId);

    const fresh = first.bindingSearchSnapshot(book.id);
    await first.confirm(book, source, novel, undefined, fresh.get(source.id) ?? null);
    expect(first.find(book.id, source)?.sourceItemId).toBe(novel.sourceItemId);
  });

  it("rejects stale selection and current-source changes before confirming a candidate", async () => {
    const store = useConfirmedSourceWorksStore(createPinia());
    await expect(store.confirm(book, source, novel, () => false)).rejects.toThrow("请重新搜索后绑定");
    for (const changed of [{ ...source, url: "https://books.example.test/second" }, { ...source, token: "new-token" }, { ...source, enabled: false }]) {
      sourceFixture.configs = [changed];
      await expect(store.confirm(book, source, novel)).rejects.toThrow("请重新搜索后绑定");
    }
    expect(table.has(key)).toBe(false);
  });
});

describe("confirmed source work titles", () => {
  it("derives usable aliases only from matching bindings and does not persist another copy", async () => {
    const store = useConfirmedSourceWorksStore(createPinia());
    const anotherSource = { ...source, id: "a-second-source" };
    const tooLongSource = { ...source, id: "a-third-source" };
    const paddedTitle = "一".repeat(displayNameMaxLength + 1);
    await store.confirm(book, source, novel);
    await store.confirm(book, anotherSource, novel);
    await store.confirm(book, tooLongSource, { ...novel, title: paddedTitle });

    const before = table.get(key);
    const configs = [{ ...source, enabled: false }, anotherSource, tooLongSource];
    expect(store.titleAliases(book, configs)).toEqual([novel.title.trim()]);
    expect(store.titleAliases({ ...book, type: "manga" }, configs)).toEqual([]);
    expect(store.titleAliases(book, [{ ...source, url: "https://books.example.test/other" }])).toEqual([]);
    expect(store.titleAliases(book, [{ ...source, type: "wenku8_epub" }])).toEqual([]);
    expect(store.matchingTitleAliases(paddedTitle, "novel", configs)).toEqual(new Map());
    expect(store.hasTitleMatch(paddedTitle, "novel")).toBe(false);
    expect(table.get(key)).toBe(before);
  });

  it("matches the full title and compares script variants without merging distinct works", async () => {
    const store = useConfirmedSourceWorksStore(createPinia());
    const exactWork = { ...book, id: "bangumi:900002" };
    const sameNameWork = { ...book, id: "bangumi:900003" };
    const variantTitle = "紙城紀事";
    const matchingTitle = "纸城纪事";
    await store.confirm(book, source, { ...novel, title: variantTitle });
    await store.confirm(exactWork, source, { ...novel, sourceItemId: "72", title: matchingTitle });
    await store.confirm(sameNameWork, source, { ...novel, sourceItemId: "73", title: matchingTitle });

    expect(store.hasTitleMatch(" 纸城纪事 ", "novel")).toBe(true);
    expect(store.hasTitleMatch("纸城", "novel")).toBe(false);
    expect(store.hasTitleMatch(matchingTitle, "manga")).toBe(false);
    const matches = store.matchingTitleAliases(" 纸城纪事 ", "novel", [source]);
    expect(matches).toEqual(new Map([
      [exactWork.id, [matchingTitle]], [sameNameWork.id, [matchingTitle]], [book.id, [variantTitle]],
    ]));
    expect([...matches.keys()]).toEqual([exactWork.id, sameNameWork.id, book.id]);
    expect(store.matchingTitleAliases(matchingTitle, "novel", [{ ...source, url: "https://books.example.test/other" }]).size).toBe(0);
    expect(store.matchingTitleAliases(matchingTitle, "novel", [{ ...source, type: "wenku8_epub" }]).size).toBe(0);

    for (const id of [exactWork.id, sameNameWork.id]) {
      const current = store.find(id, source)!;
      await store.remove(current, store.revisionFor(current));
    }
    expect(store.matchingTitleAliases(matchingTitle, "novel", [source])).toEqual(new Map([[book.id, [variantTitle]]]));
    const current = store.find(book.id, source)!;
    await store.remove(current, store.revisionFor(current));
    expect(store.hasTitleMatch(matchingTitle, "novel")).toBe(false);
  });
});

describe("confirmed source work backups", () => {
  it("assigns a new local revision when the same binding is removed and restored", async () => {
    table.set(key, JSON.stringify([backupBinding]));
    const store = useConfirmedSourceWorksStore(createPinia());
    expect(store.revisionFor(backupBinding)).toBe("");
    await store.confirm(book, source, novel);
    expect(store.revisionFor(backupBinding)).toBe("");
    const backup = store.exportBackup().text;

    await store.remove(backupBinding, "");
    await expect(importWith(store, backup, [source])).resolves.toMatchObject({ added: 1 });
    const firstRevision = store.revisionFor(backupBinding);
    expect(firstRevision).toBeTruthy();
    await store.remove(backupBinding, firstRevision);
    await expect(importWith(store, backup, [source])).resolves.toMatchObject({ added: 1 });
    expect(store.revisionFor(backupBinding)).not.toBe(firstRevision);
    expect(useConfirmedSourceWorksStore(createPinia()).revisionFor(backupBinding)).toBe(store.revisionFor(backupBinding));
    expect(store.exportBackup().text).toBe(backup);
  });

  it("rejects a removal or rebind opened before an identical binding was restored", async () => {
    table.set(key, JSON.stringify([backupBinding]));
    const oldWindow = useConfirmedSourceWorksStore(createPinia());
    const editor = useConfirmedSourceWorksStore(createPinia());
    const original = oldWindow.find(book.id, source)!;
    const originalRevision = oldWindow.revisionFor(original);
    const backup = editor.exportBackup().text;
    await editor.remove(original, originalRevision);
    await expect(importWith(editor, backup, [source])).resolves.toMatchObject({ added: 1 });
    const restoredRevision = editor.revisionFor(original);
    expect(editor.find(book.id, source)).toEqual(original);
    expect(restoredRevision).not.toBe(originalRevision);

    await expect(oldWindow.remove(original, originalRevision)).rejects.toThrow("这条绑定已更改");
    await expect(oldWindow.verifySelection(original, originalRevision)).rejects.toThrow("这条绑定已更改");
    await expect(oldWindow.verifySelection(original, restoredRevision)).resolves.toBeUndefined();
    expect(oldWindow.exportBackup().text).toBe(backup);
    await oldWindow.remove(original, restoredRevision);
    expect(oldWindow.list(book.id)).toEqual([]);
  });

  it("exports the fresh binding as versioned JSON without credentials or unknown fields", async () => {
    const store = useConfirmedSourceWorksStore(createPinia());
    await store.confirm(book, source, novel);
    table.set(key, JSON.stringify([{ ...backupBinding, token: "do-not-export", url: source.url }]));
    const { count, omitted, text } = store.exportBackup();
    expect({ count, omitted }).toEqual({ count: 1, omitted: 0 });
    expect(JSON.parse(text)).toEqual({ format: "acgn-hub.confirmed-source-works", version: 1, bindings: [backupBinding] });
    expect(text).not.toMatch(/token|fixture|do-not-export|ignored/);
  });

  it("previews without writing and moves a binding to a unique matching source without enabling it", async () => {
    const store = useConfirmedSourceWorksStore(createPinia());
    const target = { ...source, id: "other-device-source", enabled: false };
    const text = "\uFEFF" + backupWith([{ ...backupBinding, token: "do-not-import" }]);
    const expected = { added: 1, kept: 0, unavailable: 0, ambiguous: 0 };
    expect(store.previewBackup(text, [target])).toEqual(expected);
    expect(table.has(key)).toBe(false);
    await expect(importWith(store, text, [target])).resolves.toEqual(expected);
    expect(store.find(book.id, target)).toEqual({ ...backupBinding, configId: target.id });
    expect(store.find(book.id, source)).toBeUndefined();
    expect(table.get(key)).not.toContain("do-not-import");
    expect(target.enabled).toBe(false);
  });

  it("prefers an unchanged source ID and preserves bindings entered after preview", async () => {
    const store = useConfirmedSourceWorksStore(createPinia());
    const alternate = { ...source, id: "alternate-source" };
    const text = backupWith([backupBinding]);
    expect(store.previewBackup(text, [alternate, source])).toEqual({ added: 1, kept: 0, unavailable: 0, ambiguous: 0 });
    await useConfirmedSourceWorksStore(createPinia()).confirm(book, source, { ...novel, sourceItemId: "88" });
    const stored = table.get(key);
    const write = vi.spyOn(storage, "setItem");
    await expect(importWith(store, text, [alternate, source])).resolves.toEqual({ added: 0, kept: 1, unavailable: 0, ambiguous: 0 });
    expect(store.find(book.id, source)?.sourceItemId).toBe("88");
    expect(store.find(book.id, alternate)).toBeUndefined();
    expect(write).not.toHaveBeenCalled();
    expect(table.get(key)).toBe(stored);
  });

  it("skips changed, missing, multiply matched and conflicting source bindings", async () => {
    const store = useConfirmedSourceWorksStore(createPinia());
    const target = { ...source, id: "unique-target" };
    const changed = { ...source, url: "https://books.example.test/other" };
    const text = backupWith([backupBinding, { ...backupBinding, configId: "second-old-source", sourceItemId: "82" }]);
    await expect(importWith(store, text, [changed])).resolves.toEqual({ added: 0, kept: 0, unavailable: 2, ambiguous: 0 });
    await expect(importWith(store, text, [target, { ...target, id: "also-matches" }])).resolves.toEqual({
      added: 0, kept: 0, unavailable: 0, ambiguous: 2,
    });
    await expect(importWith(store, text, [target])).resolves.toEqual({ added: 0, kept: 0, unavailable: 0, ambiguous: 2 });
    expect(table.has(key)).toBe(false);
  });

  it("merges duplicate identities from different old configurations only once", async () => {
    const store = useConfirmedSourceWorksStore(createPinia());
    const target = { ...source, id: "unique-target" };
    const text = backupWith([backupBinding, { ...backupBinding, configId: "second-old-source" }]);
    const write = vi.spyOn(storage, "setItem");
    await expect(importWith(store, text, [target])).resolves.toEqual({ added: 1, kept: 1, unavailable: 0, ambiguous: 0 });
    expect(write).toHaveBeenCalledTimes(1);
    expect(store.find(book.id, target)?.sourceItemId).toBe("71");
  });

  it("rejects the complete backup before writing if any record, version or limit is invalid", async () => {
    const store = useConfirmedSourceWorksStore(createPinia());
    const write = vi.spyOn(storage, "setItem");
    for (const binding of [
      { ...backupBinding, configId: "second-old-source", endpoint: "https://books.example.test/library?token=secret" },
      { ...backupBinding, configId: "second-old-source", endpoint: "https://user:pass@books.example.test/library" },
      { ...backupBinding, configId: "second-old-source", endpoint: "file:///books/library" },
      { ...backupBinding, configId: "second-old-source", sourceItemId: "71/vol/1" },
      backupBinding,
    ]) {
      await expect(importWith(store, backupWith([backupBinding, binding]), [source])).rejects.toThrow("备份中");
    }
    await expect(importWith(store, backupWith([backupBinding], 2), [source])).rejects.toThrow("不");
    await expect(importWith(store, backupWith(Array(4_001).fill(null)), [source])).rejects.toThrow("4000");
    await expect(importWith(store, "大".repeat(confirmedSourceBackupMaxBytes / 2), [source])).rejects.toThrow("2 MB");
    expect(write).not.toHaveBeenCalled();
  });

  it("does not publish imported bindings if local persistence fails", async () => {
    const store = useConfirmedSourceWorksStore(createPinia());
    const write = vi.spyOn(storage, "setItem").mockImplementation(() => { throw new Error("simulated write failure"); });
    await expect(importWith(store, backupWith([backupBinding]), [source])).rejects.toThrow("无法保存");
    expect(write).toHaveBeenCalledTimes(1);
    expect(table.has(key)).toBe(false);
    expect(store.find(book.id, source)).toBeUndefined();
  });
});
