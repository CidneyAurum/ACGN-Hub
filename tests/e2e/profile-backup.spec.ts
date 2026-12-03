import { readFile } from "node:fs/promises";
import type { LocalDownloadTask } from "../../src/domain/local-download";
import { localViewerProgressKey } from "../../src/domain/local-viewer";
import type { Media } from "../../src/domain/media";
import { parseProfileBackup } from "../../src/domain/profile-backup";
import type { ReadingNote } from "../../src/domain/reading-notes";
import { expect, test } from "./fixtures";

test("full backup keeps private fields out and previews conflicts before restoring verified reading data", async ({ page }) => {
  test.skip(process.env.E2E_PREVIEW === "1", "Profile restore verifies native book bytes through the development media service fixture.");
  const libraryKey = "acgn-hub.media-library.v1";
  const tasksKey = "acgn-hub.local-download-tasks.v1";
  const notesKey = "acgn-hub.reading-notes.v1";
  const filename = "acgn-hub-profile-backup.json";
  const date = "2026-12-03T00:00:00Z";
  const library: Media[] = [{
    id: "bangumi:9971001", title: "本机的收藏", type: "novel", aliases: ["备用书名"],
    externalIds: [{ provider: "bangumi", value: "9971001" }],
    coverUrl: "https://fixture.example.test/cover.webp?signature=hidden-cover-credential",
    metadata: { tracking: { status: "watching", episode: 3, total: 9, updatedAt: date },
      token: "hidden-metadata-credential", outputPath: "D:\\私有目录\\本机.txt", rawMedia: "hidden-inline-media" },
  }, {
    id: "source:legacy:https://fixture.example.test/?token=hidden-legacy-media-key",
    title: "旧目录收藏", type: "novel", aliases: [], externalIds: [], metadata: {},
  }];
  const directory = "D:\\私有目录";
  const existing = { id: "book-kept", path: directory + "\\海边.txt",
    fingerprint: { kind: "text" as const, sizeBytes: 764, modifiedAt: "1796253000000000000", contentSha256: "ab".repeat(32) } };
  const destination = { id: "book-here", path: directory + "\\远行.txt",
    fingerprint: { kind: "text" as const, sizeBytes: 800, modifiedAt: "1796253500000000000", contentSha256: "cd".repeat(32) } };
  const tasks: LocalDownloadTask[] = [existing, destination].map(({ id, path }) => ({
    id, kind: "novel", sourceName: "书库", title: id, directory, outputPath: path,
    cleanupPaths: [{ path, allowedRoot: directory }], stage: "completed",
    totalUnits: 1, completedUnits: 1, createdAt: date, updatedAt: date,
  }));
  const existingKey = localViewerProgressKey(existing.path, existing.fingerprint, { collection: "local", id: existing.id });
  const destinationKey = localViewerProgressKey(destination.path, destination.fingerprint, { collection: "local", id: destination.id });
  const localPosition = '{"position":0.3,"anchor":{"block":10,"offset":0.5}}';
  const newPosition = '{"position":0.61,"anchor":{"block":42,"offset":0.25}}';
  const incomingNote: ReadingNote = { collection: "local", id: "book-elsewhere", kind: "text", contentSha256: destination.fingerprint.contentSha256,
    noteId: "portable-note", location: { kind: "text", block: 42, offset: 0.25 }, title: "远行", chapter: "第二章", note: "到这里停一下",
    createdAt: 1796253000000, updatedAt: 1796253000000 };
  await page.addInitScript(({ library, libraryKey, tasks, tasksKey, existingKey, localPosition, date }) => {
    localStorage.setItem(libraryKey, JSON.stringify(library));
    localStorage.setItem(tasksKey, JSON.stringify(tasks));
    localStorage.setItem(existingKey, localPosition);
    localStorage.setItem("acgn-hub.source-configs.v1", JSON.stringify([{
      id: "private-ln", type: "lnovel", name: "目录设置", url: "https://fixture.example.test/lnovel",
      token: "hidden-source-credential", enabled: true, createdAt: date, updatedAt: date,
    }]));
  }, { library, libraryKey, tasks, tasksKey, existingKey, localPosition, date });

  const checked: string[] = [];
  await page.exposeFunction("__profileBackupFileCheck", (command: string, input: {
    targets: { path: string; allowedRoot: string }[]; includeContent?: boolean;
  }) => {
    expect(command).toBe("check_local_media_files");
    expect(input.includeContent).toBe(true);
    checked.push(...input.targets.map(({ path }) => path));
    return input.targets.map(({ path, allowedRoot }) => {
      expect(allowedRoot).toBe(directory);
      return [existing, destination].find((file) => file.path === path)?.fingerprint ?? null;
    });
  });
  await page.route(/\/src\/infrastructure\/media\/local-viewer-service\.ts(?:\?.*)?$/, async (route) => {
    const response = await route.fetch();
    const source = (await response.text())
      .replace(/import\s*\{\s*convertFileSrc\s*,\s*invoke\s*\}\s*from\s*["'][^"']+["'];?/, "const invoke = window.__profileBackupFileCheck; const convertFileSrc = () => '';")
      .replace(/import\s*\{\s*isTauriRuntime\s*\}\s*from\s*["'][^"']+["'];?/, "const isTauriRuntime = () => true;");
    expect(source).toContain("const invoke = window.__profileBackupFileCheck;");
    return route.fulfill({ response, body: source });
  });

  await page.goto("/#/settings");
  const title = page.getByText("完整资料备份", { exact: true });
  await title.click();
  const panel = page.locator("details.local-backup-panel").filter({ has: title });
  const downloadReady = page.waitForEvent("download");
  await panel.getByRole("button", { name: "导出完整资料", exact: true }).click();
  const download = await downloadReady;
  expect(download.suggestedFilename()).toBe(filename);
  const text = await readFile(await download.path(), "utf8");
  const exported = parseProfileBackup(text);
  expect(Object.keys(exported).sort()).toEqual(["bindings", "displayNames", "library", "notes", "positions", "updates"]);
  expect(text).not.toMatch(/hidden-(?:cover-credential|metadata-credential|source-credential|inline-media)|私有目录|outputPath|cleanupPaths/);
  expect(text).not.toContain("hidden-legacy-media-key");
  expect(exported.library.find(({ id }) => id === library[0].id)).toMatchObject({
    coverUrl: "https://fixture.example.test/cover.webp", metadata: { tracking: { status: "watching", episode: 3 } },
  });
  expect(exported.positions).toMatchObject([{ id: existing.id, fileName: "海边.txt", value: localPosition }]);

  const added: Media = { id: "bangumi:9971002", title: "从备份导入的作品", type: "novel", aliases: [],
    externalIds: [{ provider: "bangumi", value: "9971002" }],
    metadata: { tracking: { status: "completed", episode: 7, total: 7, updatedAt: date } } };
  const incoming = {
    format: "acgn-hub.profile-backup", version: 1,
    sections: {
      ...exported,
      library: [{ ...library[0], title: "与本机冲突的名称" }, added,
        { ...added, id: "bangumi:9971902", title: "同一个外部作品的重复登记" }],
      positions: [
        { ...exported.positions[0], value: "0.9" },
        { ...exported.positions[0], id: incomingNote.id, contentSha256: destination.fingerprint.contentSha256,
          sizeBytes: destination.fingerprint.sizeBytes, fileName: "远行.txt", value: newPosition },
      ],
      notes: [incomingNote],
    },
  };
  await panel.getByLabel("选择完整资料备份文件").setInputFiles({ name: filename, mimeType: "application/json", buffer: Buffer.from(JSON.stringify(incoming)) });
  const summary = (name: string) => panel.locator("dt").filter({ hasText: name }).locator("xpath=following-sibling::dd[1]");
  await expect(summary("收藏及观看进度")).toHaveText("新增或合并 1 · 保留本机 1 · 冲突需核对 1");
  await expect(summary("阅读位置")).toHaveText("新增或合并 1 · 保留本机 1");
  await expect(summary("书签与笔记")).toHaveText("新增或合并 1 · 保留本机 0");
  expect(await page.evaluate(({ libraryKey, destinationKey, notesKey }) => ({
    library: JSON.parse(localStorage.getItem(libraryKey)!), position: localStorage.getItem(destinationKey), notes: localStorage.getItem(notesKey),
  }), { libraryKey, destinationKey, notesKey })).toEqual({ library, position: null, notes: null });

  await panel.getByRole("button", { name: "导入完整资料", exact: true }).click();
  await expect(panel.getByRole("status")).toContainText("已恢复或合并 3 条完整资料");
  const restored = await page.evaluate(({ libraryKey, existingKey, destinationKey, notesKey }) => ({
    library: JSON.parse(localStorage.getItem(libraryKey)!) as Media[],
    existing: localStorage.getItem(existingKey), destination: localStorage.getItem(destinationKey),
    notes: JSON.parse(localStorage.getItem(notesKey)!) as ReadingNote[],
  }), { libraryKey, existingKey, destinationKey, notesKey });
  expect(restored.library).toEqual(expect.arrayContaining([...library, added]));
  expect(restored.library).toHaveLength(3);
  expect(restored.existing).toBe(localPosition);
  expect(restored.destination).toBe(newPosition);
  expect(restored.notes).toEqual([{ ...incomingNote, id: destination.id }]);
  expect(checked).toEqual([existing.path, destination.path, existing.path, destination.path]);
});
