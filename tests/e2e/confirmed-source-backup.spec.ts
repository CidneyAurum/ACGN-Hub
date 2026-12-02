import { readFile } from "node:fs/promises";
import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures";

const bindingsKey = "acgn-hub.confirmed-source-works.v1";
const sourcesKey = "acgn-hub.source-configs.v1";
const filename = "acgn-hub-confirmed-source-works.json";
const endpoint = "https://binding-backup.example.test";
const currentConfigId = "catalogue-current";
const previousConfigId = "catalogue-previous";
const sourceName = "本机轻小说目录";
const subjectNumber = 900321;
const originalWorkTitle = "远行纪事";
const restoredSourceTitle = "迁移来的来源译名";
const restoredVolumeTitle = "从绑定恢复的第一卷";
const restoredSourceItemId = 274;
const bindingFormat = "acgn-hub.confirmed-source-works";

async function holdBindingLock(locker: Page, origin: string) {
  const lockPage = `${origin}/source-binding-write-lock-fixture`;
  await locker.route(lockPage, (route) => route.fulfill({ contentType: "text/html", body: "<!doctype html><title>来源绑定写锁</title>" }));
  await locker.goto(lockPage);
  await locker.evaluate((key) => new Promise<void>((acquired, reject) => {
    void navigator.locks.request(key, () => new Promise<void>((release) => {
      Object.assign(window, { releaseBindingLock: release });
      acquired();
    })).catch(reject);
  }), bindingsKey);
  return {
    pending: () => locker.evaluate(async (key) => (await navigator.locks.query()).pending?.filter(({ name }) => name === key).length ?? 0, bindingsKey),
    release: () => locker.evaluate(() => (window as Window & { releaseBindingLock?: () => void }).releaseBindingLock?.()),
  };
}

function sourceBinding(mediaId: string, sourceItemId: string, title: string) {
  return { mediaId, configId: currentConfigId, configType: "lnovel", endpoint, sourceItemId, title };
}

async function seedSourceBindings(page: Page, records: ReturnType<typeof sourceBinding>[]) {
  const stamp = "2026-11-30T00:00:00.000Z";
  await page.addInitScript(({ bindingsKey, sourcesKey, records, config }) => {
    localStorage.setItem("acgn-hub.resource-source-migration.v18", "1");
    if (localStorage.getItem(bindingsKey) === null) localStorage.setItem(bindingsKey, JSON.stringify(records));
    if (localStorage.getItem(sourcesKey) === null) localStorage.setItem(sourcesKey, JSON.stringify([config]));
  }, { bindingsKey, sourcesKey, records,
    config: { id: currentConfigId, type: "lnovel", name: sourceName, url: endpoint, enabled: true, createdAt: stamp, updatedAt: stamp },
  });
}

async function previewSourceBindingBackup(settings: Page, bindings: ReturnType<typeof sourceBinding>[]) {
  await settings.getByText("来源绑定备份", { exact: true }).click();
  const panel = settings.locator("details").filter({ has: settings.getByText("来源绑定备份", { exact: true }) });
  await panel.getByLabel("选择来源绑定备份文件", { exact: true }).setInputFiles({
    name: filename, mimeType: "application/json", buffer: Buffer.from(JSON.stringify({ format: bindingFormat, version: 1, bindings })),
  });
  return panel;
}

test("source binding backup merges known catalogues and reuses the restored work ID after reload", async ({ page }) => {
  const localBinding = {
    mediaId: "bangumi:900320", configId: currentConfigId, configType: "lnovel",
    endpoint, sourceItemId: "172", title: "本机已选条目",
  };
  const restoredBinding = {
    mediaId: `bangumi:${subjectNumber}`, configId: previousConfigId, configType: "lnovel",
    endpoint, sourceItemId: String(restoredSourceItemId), title: restoredSourceTitle,
  };
  const missingSource = {
    ...restoredBinding, configId: "catalogue-unavailable", endpoint: "https://unavailable-binding.example.test",
    sourceItemId: "175", title: "没有配置的目录条目",
  };
  const initialBindings = JSON.stringify([localBinding]);
  const stamp = "2026-11-30T00:00:00.000Z";
  const sourceConfiguration = JSON.stringify([{
    id: currentConfigId, type: "lnovel", name: sourceName,
    url: endpoint + "/?token=local-url-token",
    token: "local-config-token", enabled: true, createdAt: stamp, updatedAt: stamp,
  }]);
  await page.addInitScript(({ bindingsKey, sourcesKey, initialBindings, sourceConfiguration }) => {
    localStorage.setItem("acgn-hub.resource-source-migration.v18", "1");
    if (localStorage.getItem(bindingsKey) === null) localStorage.setItem(bindingsKey, initialBindings);
    if (localStorage.getItem(sourcesKey) === null) localStorage.setItem(sourcesKey, sourceConfiguration);
  }, { bindingsKey, sourcesKey, initialBindings, sourceConfiguration });

  await page.route(`https://api.bgm.tv/v0/subjects/${subjectNumber}`, (route) => route.fulfill({ json: {
    id: subjectNumber, type: 1, name: "長い旅の記録", name_cn: originalWorkTitle, platform: "小说",
  } }));
  const sourceRequests: string[] = [];
  const expectedPath = `/api/bili/novel/${restoredSourceItemId}`;
  await page.route(`${endpoint}/**`, (route) => {
    const path = new URL(route.request().url()).pathname;
    sourceRequests.push(path);
    if (path !== expectedPath) return route.fallback();
    return route.fulfill({ json: { ok: true, data: {
      nid: restoredSourceItemId, name: restoredSourceTitle,
      volumes: [{ nid: restoredSourceItemId, vid: 1, title: restoredVolumeTitle }],
    } } });
  });

  await page.goto("/#/settings");
  await page.getByText("来源绑定备份", { exact: true }).click();
  const backupPanel = page.locator("details").filter({ has: page.getByText("来源绑定备份", { exact: true }) });
  const downloadReady = page.waitForEvent("download");
  await backupPanel.getByRole("button", { name: "导出来源绑定", exact: true }).click();
  const download = await downloadReady;
  expect(download.suggestedFilename()).toBe(filename);
  const exported = JSON.parse(await readFile(await download.path(), "utf8"));
  expect(exported).toEqual({ format: "acgn-hub.confirmed-source-works", version: 1, bindings: [localBinding] });

  const importFile = {
    ...exported,
    bindings: [
      { ...localBinding, sourceItemId: "173", title: "备份中的不同选择" },
      restoredBinding,
      missingSource,
    ],
  };
  await backupPanel.getByLabel("选择来源绑定备份文件", { exact: true }).setInputFiles({
    name: filename, mimeType: "application/json", buffer: Buffer.from(JSON.stringify(importFile)),
  });
  await expect(backupPanel.getByText(/将新增 1 个来源绑定/)).toBeVisible();
  await expect(backupPanel.getByText(/已存在或重复的 1 条记录/)).toBeVisible();
  await expect(backupPanel.getByText(/跳过 1 个缺少匹配来源配置的绑定/)).toBeVisible();
  expect(await page.evaluate((key) => localStorage.getItem(key), bindingsKey)).toBe(initialBindings);

  await backupPanel.getByRole("button", { name: "导入来源绑定", exact: true }).click();
  await expect(backupPanel.getByText(/已导入 1 个来源绑定/)).toBeVisible();
  const imported = await page.evaluate((key) => JSON.parse(localStorage.getItem(key) ?? "[]"), bindingsKey);
  expect(imported).toHaveLength(2);
  expect(imported).toContainEqual(localBinding);
  expect(imported).toContainEqual({ ...restoredBinding, configId: currentConfigId, revision: expect.any(String) });
  const savedSource = await page.evaluate((key) => JSON.parse(localStorage.getItem(key) ?? "[]"), sourcesKey);
  expect(savedSource).toEqual(JSON.parse(sourceConfiguration));
  expect(sourceRequests).toEqual([]);

  await page.goto(`/#/media/${encodeURIComponent(restoredBinding.mediaId)}?resources=linked`);
  const panel = page.getByRole("region", { name: "作品资源", exact: true });
  const bindingSummary = panel.getByText(`已绑定：${sourceName} · ${restoredSourceTitle}`, { exact: true });
  await expect(page.getByRole("heading", { name: originalWorkTitle, level: 1, exact: true })).toBeVisible();
  await expect(bindingSummary).toBeVisible();
  await expect(panel.getByText(restoredVolumeTitle, { exact: false })).toBeVisible();
  expect(sourceRequests).toEqual([expectedPath]);

  sourceRequests.length = 0;
  await page.reload();
  await expect(bindingSummary).toBeVisible();
  await expect(panel.getByText(restoredVolumeTitle, { exact: false })).toBeVisible();
  expect(sourceRequests).toEqual([expectedPath]);
});

test("removal and backup import wait on one source binding lock and merge in commit order", async ({ page, context }) => {
  const remove = sourceBinding("bangumi:900331", "181", "等待解除的条目");
  const keep = sourceBinding("bangumi:900332", "182", "应保留的现有条目");
  const restore = { ...remove, configId: previousConfigId, sourceItemId: "183", title: "备份里的新绑定" };
  const added = { ...sourceBinding("bangumi:900333", "184", "备份里的独立条目"), configId: previousConfigId };
  const initial = [remove, keep];
  await seedSourceBindings(page, initial);
  await page.goto("/#/settings");
  await page.getByText("来源绑定管理", { exact: true }).click();
  const list = page.getByRole("list", { name: "已确认来源绑定" });
  const target = list.getByRole("listitem").filter({ hasText: remove.title });
  await target.getByRole("button", { name: "解除绑定", exact: true }).click();
  const confirmRemoval = target.getByRole("button", { name: "确认解除", exact: true });

  const importer = await context.newPage();
  const locker = await context.newPage();
  const origin = new URL(page.url()).origin;
  try {
    await importer.route("**/*", (route) => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
    await importer.goto("/#/settings");
    const panel = await previewSourceBindingBackup(importer, [restore, added]);
    await expect(panel.getByText(/将新增 1 个来源绑定/)).toBeVisible();
    await expect(panel.getByText(/已存在或重复的 1 条记录/)).toBeVisible();
    const confirmImport = panel.getByRole("button", { name: "导入来源绑定", exact: true });
    const lock = await holdBindingLock(locker, origin);

    await confirmRemoval.click();
    await expect.poll(lock.pending).toBe(1);
    await confirmImport.click();
    await expect.poll(lock.pending).toBe(2);
    await expect(confirmImport).toBeDisabled();
    await expect(target).toBeVisible();
    expect(await locker.evaluate((key) => JSON.parse(localStorage.getItem(key) ?? "[]"), bindingsKey)).toEqual(initial);

    await lock.release();
    await expect(list.getByText(restore.title, { exact: true })).toBeVisible();
    await expect(target).toHaveCount(0);
    await expect(panel.getByText(/已导入 2 个来源绑定/)).toBeVisible();
    expect(await locker.evaluate((key) => JSON.parse(localStorage.getItem(key) ?? "[]"), bindingsKey)).toEqual([
      keep, { ...restore, configId: currentConfigId, revision: expect.any(String) }, { ...added, configId: currentConfigId, revision: expect.any(String) },
    ]);
  } finally {
    await locker.close();
    await importer.close();
  }
});

test("an import rechecks the source address after the binding lock becomes available", async ({ page, context }) => {
  const keep = sourceBinding("bangumi:900334", "187", "仍保留的原绑定");
  const incoming = { ...sourceBinding("bangumi:900335", "188", "原地址中的候选作品"), configId: previousConfigId };
  const newEndpoint = "https://changed-backup-catalogue.example.test";
  await seedSourceBindings(page, [keep]);
  await page.goto("/#/settings");
  const panel = await previewSourceBindingBackup(page, [incoming]);
  await expect(panel.getByText(/将新增 1 个来源绑定/)).toBeVisible();

  const editor = await context.newPage();
  const locker = await context.newPage();
  const origin = new URL(page.url()).origin;
  try {
    await editor.route("**/*", (route) => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
    await editor.goto("/#/sources");
    const source = editor.locator("article.source-row").filter({ has: editor.getByRole("heading", { name: sourceName, exact: true }) });
    await source.getByRole("button", { name: "编辑", exact: true }).click();
    await source.getByRole("textbox", { name: "来源地址", exact: true }).fill(newEndpoint);
    const lock = await holdBindingLock(locker, origin);

    const confirmImport = panel.getByRole("button", { name: "导入来源绑定", exact: true });
    await confirmImport.click();
    await expect.poll(lock.pending).toBe(1);
    await expect(confirmImport).toBeDisabled();
    await source.getByRole("button", { name: "保存配置", exact: true }).click();
    await expect(source.getByText(newEndpoint, { exact: true })).toBeVisible();
    expect(await editor.evaluate((key) => JSON.parse(localStorage.getItem(key) ?? "[]"), sourcesKey)).toMatchObject([
      { id: currentConfigId, url: newEndpoint },
    ]);

    await lock.release();
    await expect(panel.getByText(/已导入 0 个来源绑定.*跳过 1 个缺少匹配来源配置的绑定/)).toBeVisible();
    expect(await locker.evaluate((key) => JSON.parse(localStorage.getItem(key) ?? "[]"), bindingsKey)).toEqual([keep]);
  } finally {
    await locker.close();
    await editor.close();
  }
});
