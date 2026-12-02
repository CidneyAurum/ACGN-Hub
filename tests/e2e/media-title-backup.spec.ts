import { readFile } from "node:fs/promises";
import type { Media } from "../../src/domain/media";
import { test, expect } from "./fixtures";

const titlesKey = "acgn-hub.media-titles.v1";
const libraryKey = "acgn-hub.media-library.v1";
const existingId = "bangumi:9997001";
const incomingId = "bangumi:9997002";
const localTitle = "本机选择的书名";
const incomingTitle = "从备份恢复的书名";
const fileName = "acgn-hub-display-names.json";

test("display name backup exports only portable personal names and merges after confirmation", async ({ page }) => {
  const existing = {
    preferred: localTitle,
    suggested: "本机自动推荐",
    sourceTitles: ["本机自动推荐", "原站别名"],
  };
  const existingTitles = JSON.stringify([
    [existingId, existing],
    ["bangumi:9997003", { suggested: "另一个自动推荐", sourceTitles: ["另一个自动推荐"] }],
    ["source:fixture:https://fixture.example.test/feed?token=local-only", { preferred: "不便携的名称", sourceTitles: [] }],
  ]);
  const library = JSON.stringify([
    { id: existingId, type: "novel", title: "原有作品", aliases: [], externalIds: [], metadata: {} },
    { id: incomingId, type: "novel", title: "等待恢复名称的作品", aliases: [], externalIds: [], metadata: {} },
  ]);
  await page.addInitScript(({ titlesKey, libraryKey, existingTitles, library }) => {
    if (!localStorage.getItem(titlesKey)) localStorage.setItem(titlesKey, existingTitles);
    if (!localStorage.getItem(libraryKey)) localStorage.setItem(libraryKey, library);
  }, { titlesKey, libraryKey, existingTitles, library });

  await page.goto("/#/settings");
  await page.getByText("显示名称备份", { exact: true }).click();
  const downloadReady = page.waitForEvent("download");
  await page.getByRole("button", { name: "导出显示名称", exact: true }).click();
  const download = await downloadReady;
  expect(download.suggestedFilename()).toBe(fileName);
  const exported = JSON.parse(await readFile(await download.path(), "utf8"));
  expect(exported).toEqual({
    format: "acgn-hub.display-names", version: 1,
    preferences: [{ id: existingId, title: localTitle }],
  });

  await page.getByLabel("选择显示名称备份文件", { exact: true }).setInputFiles({
    name: fileName,
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify({
      ...exported,
      preferences: [{ id: existingId, title: "备份里的冲突名称" }, { id: incomingId, title: incomingTitle }],
    })),
  });
  await expect(page.getByText(/将新增 1 个/)).toBeVisible();
  expect(await page.evaluate(key => localStorage.getItem(key), titlesKey)).toBe(existingTitles);

  await page.getByRole("button", { name: "导入显示名称", exact: true }).click();
  await expect(page.getByText(/已导入 1 个显示名称/)).toBeVisible();
  const imported = await page.evaluate(key => JSON.parse(localStorage.getItem(key) ?? "[]"), titlesKey);
  expect(imported).toHaveLength(4);
  expect(imported).toContainEqual([existingId, existing]);
  expect(imported).toContainEqual([incomingId, { preferred: incomingTitle, sourceTitles: [] }]);
  expect(await page.evaluate(key => localStorage.getItem(key), libraryKey)).toBe(library);

  await page.goto("/#/library");
  await page.reload();
  const collection = page.getByRole("region", { name: "收藏作品", exact: true });
  await expect(collection.getByRole("link", { name: incomingTitle, exact: true })).toBeVisible();
  await expect(collection.getByRole("link", { name: localTitle, exact: true })).toBeVisible();
});

test("editing pasted display names invalidates the preview until they are checked again", async ({ page }) => {
  await page.goto("/#/settings");
  await page.getByText("显示名称备份", { exact: true }).click();
  await page.getByText("从备份文本导入", { exact: true }).click();
  const input = page.getByRole("textbox", { name: "粘贴备份文本", exact: true });
  const check = page.getByRole("button", { name: "检查备份文本", exact: true });
  const confirm = page.getByRole("button", { name: "导入显示名称", exact: true });
  const initialTitles = await page.evaluate(key => localStorage.getItem(key), titlesKey);
  const backup = {
    format: "acgn-hub.display-names", version: 1,
    preferences: [{ id: incomingId, title: incomingTitle }],
  };

  await input.fill(JSON.stringify(backup));
  await check.click();
  await expect(page.getByText(/将新增 1 个/)).toBeVisible();
  await expect(confirm).toBeEnabled();

  await input.fill("{");
  await expect(confirm).toHaveCount(0);
  await check.click();
  await expect(page.getByRole("alert").filter({ hasText: "备份不是有效的 JSON" })).toBeVisible();
  expect(await page.evaluate(key => localStorage.getItem(key), titlesKey)).toBe(initialTitles);

  const editedTitle = "从文本恢复的书名";
  await input.fill(JSON.stringify({ ...backup, preferences: [{ id: incomingId, title: editedTitle }] }));
  await check.click();
  await expect(page.getByText(/将新增 1 个/)).toBeVisible();
  await confirm.click();
  await expect(page.getByText(/已导入 1 个显示名称/)).toBeVisible();
  const imported = await page.evaluate(key => JSON.parse(localStorage.getItem(key) ?? "[]"), titlesKey);
  expect(imported).toEqual([[incomingId, { sourceTitles: [], preferred: editedTitle }]]);
});

test("a name imported in another tab updates the already-open collection", async ({ page, context }) => {
  const originalTitle = "跨窗口恢复译名的小说";
  await page.addInitScript(({ key, id, title }) => {
    localStorage.setItem(key, JSON.stringify([{ id, type: "novel", title, aliases: [], externalIds: [], metadata: {} }]));
  }, { key: libraryKey, id: incomingId, title: originalTitle });
  await page.goto("/#/library");
  const collection = page.getByRole("region", { name: "收藏作品", exact: true });
  const original = collection.getByRole("link", { name: originalTitle, exact: true });
  await expect(original).toBeVisible();
  const href = await original.getAttribute("href");

  const settings = await context.newPage();
  await settings.route("**/*", (route) => new URL(route.request().url()).origin === new URL(page.url()).origin ? route.continue() : route.abort());
  await settings.goto("/#/settings");
  await settings.getByText("显示名称备份", { exact: true }).click();
  await settings.getByLabel("选择显示名称备份文件", { exact: true }).setInputFiles({
    name: fileName, mimeType: "application/json", buffer: Buffer.from(JSON.stringify({
      format: "acgn-hub.display-names", version: 1, preferences: [{ id: incomingId, title: incomingTitle }],
    })),
  });
  await settings.getByRole("button", { name: "导入显示名称", exact: true }).click();
  await expect(settings.getByText(/已导入 1 个显示名称/)).toBeVisible();
  await expect(collection.getByRole("link", { name: incomingTitle, exact: true })).toHaveAttribute("href", href!);
  await expect(original).toHaveCount(0);
});

test("detail edits and backup imports wait for the same cross-tab display name write lock", async ({ page, context }) => {
  const subjectId = Number(existingId.split(":")[1]);
  const originalTitle = "等待保存的小说";
  await page.route(`https://api.bgm.tv/v0/subjects/${subjectId}`, (route) => route.fulfill({
    json: { id: subjectId, type: 1, platform: "小说", name: "保存を待つ小説", name_cn: originalTitle },
  }));
  await page.goto(`/#/media/${encodeURIComponent(existingId)}`);
  const heading = page.getByRole("heading", { level: 1, name: originalTitle, exact: true });
  await expect(heading).toBeVisible();
  await page.getByRole("button", { name: "选择显示名称", exact: true }).click();
  const editor = page.getByRole("form", { name: "选择显示名称", exact: true });
  await editor.getByLabel("偏好的名称", { exact: true }).fill(localTitle);

  const settings = await context.newPage();
  const locker = await context.newPage();
  const origin = new URL(page.url()).origin;
  const lockPage = `${origin}/display-name-write-lock-fixture`;
  try {
    await settings.route("**/*", (route) => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
    await settings.goto("/#/settings");
    await settings.getByText("显示名称备份", { exact: true }).click();
    await settings.getByLabel("选择显示名称备份文件", { exact: true }).setInputFiles({
      name: fileName, mimeType: "application/json", buffer: Buffer.from(JSON.stringify({
        format: "acgn-hub.display-names", version: 1,
        preferences: [{ id: existingId, title: "备份中的旧名" }, { id: incomingId, title: incomingTitle }],
      })),
    });
    await expect(settings.getByText(/将新增 2 个显示名称/)).toBeVisible();

    await locker.route(lockPage, (route) => route.fulfill({ contentType: "text/html", body: "<!doctype html><title>显示名称写锁</title>" }));
    await locker.goto(lockPage);
    await locker.evaluate((key) => new Promise<void>((acquired, reject) => {
      void navigator.locks.request(key, () => new Promise<void>((release) => {
        Object.assign(window, { releaseDisplayNameLock: release });
        acquired();
      })).catch(reject);
    }), titlesKey);

    const pendingWrites = () => locker.evaluate(async (key) =>
      (await navigator.locks.query()).pending?.filter(({ name }) => name === key).length ?? 0, titlesKey);
    const save = editor.getByRole("button", { name: "保存显示名称", exact: true });
    const confirm = settings.getByRole("button", { name: "导入显示名称", exact: true });
    await save.click();
    await expect.poll(pendingWrites).toBe(1);
    await confirm.click();
    await expect.poll(pendingWrites).toBe(2);
    await expect(save).toBeDisabled();
    await expect(confirm).toBeDisabled();
    await expect(heading).toBeVisible();
    expect(await locker.evaluate((key) => localStorage.getItem(key), titlesKey)).toBeNull();

    await locker.evaluate(() => (window as Window & { releaseDisplayNameLock?: () => void }).releaseDisplayNameLock?.());
    await expect(page.getByRole("heading", { level: 1, name: localTitle, exact: true })).toBeVisible();
    await expect(settings.getByText(/已导入 1 个显示名称.*1 条记录无需新增/)).toBeVisible();
    const records = await locker.evaluate((key) => Object.fromEntries(JSON.parse(localStorage.getItem(key) ?? "[]")), titlesKey);
    expect(records).toEqual({
      [existingId]: { sourceTitles: [], preferred: localTitle },
      [incomingId]: { sourceTitles: [], preferred: incomingTitle },
    });
  } finally {
    await locker.close();
    await settings.close();
  }
});

test("desktop backup export reports success only after the native save completes", async ({ page }) => {
  const exports: unknown[] = [];
  let finish!: (saved: boolean) => void;
  await page.exposeFunction("__e2eSaveLocalBackup", async (command: string, { content }: { content: string }) => {
    expect(command).toBe("save_local_backup");
    exports.push(JSON.parse(content));
    return new Promise<boolean>((resolve) => { finish = resolve; });
  });
  await page.route(/\/src\/components\/LocalBackupPanel\.vue(?:\?.*)?$/, async (route) => {
    if (new URL(route.request().url()).searchParams.has("vue")) return route.continue();
    const response = await route.fetch();
    const source = await response.text();
    const ipc = /import\s*\{\s*invoke\s*\}\s*from\s*["'][^"']+["'];?/;
    const runtime = /import\s*\{[^}]*\bisTauriRuntime\b[^}]*\}\s*from\s*["'][^"']+["'];?/;
    if (!ipc.test(source) || !runtime.test(source)) throw new Error("Backup native boundary changed");
    await route.fulfill({ response, body: source
      .replace(ipc, "const invoke = (command, args) => window.__e2eSaveLocalBackup(command, args);")
      .replace(runtime, "const isTauriRuntime = () => true; const isAndroidRuntime = () => false;") });
  });
  await page.addInitScript(({ titlesKey, id, title }) => {
    localStorage.setItem(titlesKey, JSON.stringify([[id, { preferred: title, sourceTitles: [] }]]));
  }, { titlesKey, id: existingId, title: localTitle });
  await page.goto("/#/settings");
  await page.getByText("显示名称备份", { exact: true }).click();
  const button = page.getByRole("button", { name: "导出显示名称", exact: true });
  const success = page.getByText(/已保存 1 个显示名称/);
  await button.click();
  await expect.poll(() => exports.length).toBe(1);
  await expect(button).toBeDisabled();
  await expect(success).toHaveCount(0);
  finish(false);
  await expect(page.getByText("已取消保存，可复制备份文本。", { exact: true })).toBeVisible();
  await expect(page.getByLabel("可复制的备份文本", { exact: true })).toBeVisible();

  await button.click();
  await expect.poll(() => exports.length).toBe(2);
  finish(true);
  await expect(success).toBeVisible();
  expect(exports[1]).toEqual({
    format: "acgn-hub.display-names", version: 1, preferences: [{ id: existingId, title: localTitle }],
  });
});

test("a source work display name follows the catalogue address, not a reused local configuration ID", async ({ page, baseURL }) => {
  const endpointA = "https://books.fixture.test/a";
  const endpointB = "https://books.fixture.test/b";
  const titleA = "甲目录的海岛故事";
  const titleB = "乙目录的森林故事";
  const preferred = "我熟悉的海岛故事";
  const oldConfigId = "my-epub";
  const newConfigId = "moved-epub";
  const sourceItemId = "73";
  const profileFixture = new URL("/display-name-source-profile-fixture", baseURL).href;

  await page.route(profileFixture, (route) => route.fulfill({ contentType: "text/html", body: "<!doctype html><title>测试资料</title>" }));
  for (const [endpoint, title] of [[endpointA, titleA], [endpointB, titleB]]) {
    await page.route(`${endpoint}/out/epub_index.json`, (route) => route.fulfill({ json: {
      [sourceItemId]: { title, repo: "fixture/books", tag: `book-${sourceItemId}`,
        volumes: [{ index: 1, title: "第1卷", file: "v01.epub", size: 3000, chapters: 10 }] },
    } }));
  }

  async function resetTestProfile(endpoint: string, configId: string): Promise<void> {
    await page.goto(profileFixture);
    await page.evaluate(({ endpoint, configId }) => {
      localStorage.clear();
      sessionStorage.clear();
      const stamp = "2026-12-02T00:00:00.000Z";
      localStorage.setItem("acgn-hub.resource-source-migration.v18", "1");
      localStorage.setItem("acgn-hub.source-configs.v1", JSON.stringify([{
        id: configId, type: "wenku8_epub", name: "测试小说目录", url: endpoint,
        enabled: true, createdAt: stamp, updatedAt: stamp,
      }]));
    }, { endpoint, configId });
  }

  async function openWork(configId: string, title: string): Promise<void> {
    await page.goto(`/#/resources?type=novel&sourceId=${configId}&q=${encodeURIComponent(title)}`);
    await page.getByRole("button", { name: "搜索来源", exact: true }).click();
    const result = page.locator(".resource-work-card").filter({ has: page.getByRole("heading", { name: title, exact: true }) });
    await result.getByRole("button", { name: "选择作品并查看资源", exact: true }).click();
    await expect(page).toHaveURL(/#\/media\/source/);
    const mediaId = decodeURIComponent(new URL(page.url()).hash.split("?")[0].slice("#/media/".length));
    const stored = await page.evaluate((id) => (JSON.parse(localStorage.getItem("acgn-hub.media-library.v1") ?? "[]") as Media[])
      .find((work) => work.id === id), mediaId);
    expect(stored).toMatchObject({ title, metadata: { sourceConfigId: configId, sourceItemId } });
  }

  async function openBackup(): Promise<void> {
    await page.goto("/#/settings");
    await page.getByText("显示名称备份", { exact: true }).click();
  }

  await resetTestProfile(endpointA, oldConfigId);
  await openWork(oldConfigId, titleA);
  await expect(page.getByRole("heading", { name: titleA, exact: true, level: 1 })).toBeVisible();
  await page.getByRole("button", { name: "选择显示名称", exact: true }).click();
  await page.getByLabel("偏好的名称", { exact: true }).fill(preferred);
  await page.getByRole("button", { name: "保存显示名称", exact: true }).click();
  await expect(page.getByRole("heading", { name: preferred, exact: true, level: 1 })).toBeVisible();

  await openBackup();
  const downloadReady = page.waitForEvent("download");
  await page.getByRole("button", { name: "导出显示名称", exact: true }).click();
  const download = await downloadReady;
  expect(download.suggestedFilename()).toBe(fileName);
  const file = { name: fileName, mimeType: "application/json", buffer: await readFile(await download.path()) };
  const portable = JSON.parse(file.buffer.toString("utf8"));
  expect(portable).toEqual({ format: "acgn-hub.display-names", version: 2, preferences: [{
    source: { type: "wenku8_epub", catalogue: expect.stringMatching(/^[a-f0-9]{64}$/i), itemId: sourceItemId },
    title: preferred,
  }] });
  const chooseFile = page.getByLabel("选择显示名称备份文件", { exact: true });
  const confirm = page.getByRole("button", { name: "导入显示名称", exact: true });

  // The target profile has reused the old configuration ID for an unrelated
  // catalogue whose own work number happens to be the same.
  await resetTestProfile(endpointB, oldConfigId);
  await openBackup();
  await chooseFile.setInputFiles(file);
  await expect(page.getByText(/缺少对应目录/)).toBeVisible();
  await expect(confirm).toBeDisabled();
  await chooseFile.setInputFiles({
    name: fileName, mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify({ format: "acgn-hub.display-names", version: 1,
      preferences: [{ id: `source:${oldConfigId}:${sourceItemId}`, title: preferred }] })),
  });
  await expect(page.getByText(/旧备份中的来源作品名称/)).toBeVisible();
  await expect(confirm).toBeDisabled();
  await openWork(oldConfigId, titleB);
  await expect(page.getByRole("heading", { name: titleB, exact: true, level: 1 })).toBeVisible();

  // Restoring before the work has been opened lets the importer resolve the
  // catalogue by its address even when the target configuration ID differs.
  await resetTestProfile(endpointA, newConfigId);
  await openBackup();
  await chooseFile.setInputFiles(file);
  await expect(page.getByText(/将新增 1 个显示名称/)).toBeVisible();
  await confirm.click();
  await expect(page.getByText(/已导入 1 个显示名称/)).toBeVisible();
  await openWork(newConfigId, titleA);
  await expect(page.getByRole("heading", { name: preferred, exact: true, level: 1 })).toBeVisible();

  // The restored preference stays scoped when an existing local source is repointed.
  await page.goto(profileFixture);
  await page.evaluate((url) => {
    const key = "acgn-hub.source-configs.v1";
    const configs = JSON.parse(localStorage.getItem(key) ?? "[]");
    configs[0].url = url;
    localStorage.setItem(key, JSON.stringify(configs));
  }, endpointB);
  await openWork(newConfigId, titleB);
  await expect(page.getByRole("heading", { name: titleB, exact: true, level: 1 })).toBeVisible();
});
