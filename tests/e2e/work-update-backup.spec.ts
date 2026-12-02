import { readFile } from "node:fs/promises";
import type { Page } from "@playwright/test";
import type { ConfirmedSourceWork } from "../../src/domain/confirmed-source-work";
import type { WorkUpdateSnapshot } from "../../src/domain/work-updates";
import { expect, test } from "./fixtures";

const filename = "acgn-hub-work-updates.json";
const updatesKey = "acgn-hub.work-updates.v1";
const bindingsKey = "acgn-hub.confirmed-source-works.v1";
const configsKey = "acgn-hub.source-configs.v1";
const endpoint = "https://tracking-backup.example.test";
const stamp = "2026-11-30T10:00:00.000Z";
const previousStamp = "2026-11-30T09:00:00.000Z";
const title = "冬日观测簿";
const nid = 611;
const sourceBinding: ConfirmedSourceWork = {
  mediaId: "bangumi:991611", configId: "first-device-catalogue", configType: "lnovel",
  endpoint, sourceItemId: String(nid), title,
};
const localBinding = { ...sourceBinding, configId: "second-device-catalogue" };
const volumeTitles = ["旧卷甲", "旧卷乙", "来源设备已读卷", "待阅迁移卷", "本机待阅卷", "下一次新卷"];
const updates = volumeTitles.map((volumeTitle, index) => ({
  id: `lnovel:${endpoint}:${nid}:${index + 1}`,
  title: `${title} · ${volumeTitle}`,
}));

function keyFor(binding: ConfirmedSourceWork): string {
  return JSON.stringify([binding.mediaId, binding.configId, binding.configType, binding.endpoint, binding.sourceItemId]);
}

function snapshot(seen: number[], unread: number[], checkedAt: string): WorkUpdateSnapshot {
  return { checkedAt, seen: seen.map((volume) => updates[volume - 1].id), unread: unread.map((volume) => updates[volume - 1]) };
}

async function seedDevice(page: Page, bindings: ConfirmedSourceWork[], snapshots: [string, WorkUpdateSnapshot][]) {
  const configs = bindings.map((binding) => ({
    id: binding.configId, type: binding.configType, name: binding.configId,
    url: `${binding.endpoint}/?token=device-url-token`, token: "local-secret", enabled: true,
    createdAt: stamp, updatedAt: stamp,
  }));
  const works = [...new Map(bindings.map((binding) => [binding.mediaId, {
    id: binding.mediaId, type: "novel", title: binding.title, aliases: [], externalIds: [], metadata: {},
  }])).values()];
  await page.addInitScript(({ bindings, snapshots, configs, works, bindingsKey, configsKey, updatesKey }) => {
    if (localStorage.getItem(updatesKey) !== null) return;
    localStorage.setItem("acgn-hub.resource-source-migration.v18", "1");
    localStorage.setItem("acgn-hub.media-library.v1", JSON.stringify(works));
    localStorage.setItem(bindingsKey, JSON.stringify(bindings));
    localStorage.setItem(configsKey, JSON.stringify(configs));
    localStorage.setItem(updatesKey, JSON.stringify(snapshots));
  }, { bindings, snapshots, configs, works, bindingsKey, configsKey, updatesKey });
  return configs;
}

async function openBackup(page: Page) {
  await page.goto("/#/settings");
  const summary = page.getByText("追更记录备份", { exact: true });
  await summary.click();
  return page.locator("details.local-backup-panel").filter({ has: summary });
}

test("追更备份迁移到不同配置 ID，合并未读并继续识别后续新卷", async ({ page, browser }) => {
  const original = snapshot([1, 2, 3, 4], [2, 4], stamp);
  await seedDevice(page, [sourceBinding], [[keyFor(sourceBinding), original]]);
  const exportedPanel = await openBackup(page);
  const downloading = page.waitForEvent("download");
  await exportedPanel.getByRole("button", { name: "导出追更记录", exact: true }).click();
  const download = await downloading;
  expect(download.suggestedFilename()).toBe(filename);
  const exported = await readFile(await download.path());
  expect(JSON.parse(exported.toString("utf8"))).toEqual({
    format: "acgn-hub.work-updates", version: 1, records: [{ binding: sourceBinding, snapshot: original }],
  });
  expect(exported.toString("utf8")).not.toMatch(/device-url-token|local-secret/);

  const origin = new URL(page.url()).origin;
  const target = await browser.newContext({ baseURL: origin, locale: "zh-CN" });
  const requests: string[] = [];
  const unexpected: string[] = [];
  const expectedPath = `${endpoint}/api/bili/novel/${nid}`;
  await target.route("**/*", (route) => {
    const request = route.request();
    const url = request.url();
    if (new URL(url).origin === origin) return route.continue();
    if (request.method() === "GET" && url === expectedPath) {
      requests.push(url);
      return route.fulfill({ json: { ok: true, data: {
        nid, name: title, volumes: volumeTitles.map((name, index) => ({ nid, vid: index + 1, title: name })),
      } } });
    }
    unexpected.push(`${request.method()} ${url}`);
    return route.abort("blockedbyclient");
  });

  try {
    const targetPage = await target.newPage();
    const local = snapshot([1, 2, 5], [1, 5], previousStamp);
    const localKey = keyFor(localBinding);
    const initial = [[localKey, local]] as [string, WorkUpdateSnapshot][];
    const configs = await seedDevice(targetPage, [localBinding], initial);
    const panel = await openBackup(targetPage);
    const file = panel.getByLabel("选择追更记录备份文件", { exact: true });
    const confirm = panel.getByRole("button", { name: "导入追更记录", exact: true });
    const upload = { name: filename, mimeType: "application/json", buffer: exported };
    await file.setInputFiles(upload);
    await expect(confirm).toBeEnabled();
    expect(await targetPage.evaluate((key) => localStorage.getItem(key), updatesKey)).toBe(JSON.stringify(initial));
    await confirm.click();
    await expect(panel.getByText("已恢复或合并 1 条追更记录。", { exact: true })).toBeVisible();

    const imported = await targetPage.evaluate((key) => JSON.parse(localStorage.getItem(key) ?? "[]"), updatesKey);
    expect(imported).toHaveLength(1);
    expect(imported[0][0]).toBe(localKey);
    expect(imported[0][1].checkedAt).toBe(stamp);
    expect([...imported[0][1].seen].sort()).toEqual(updates.slice(0, 5).map(({ id }) => id).sort());
    expect(imported[0][1].unread.map(({ id }: { id: string }) => id).sort()).toEqual([updates[0].id, updates[3].id, updates[4].id].sort());
    expect(await targetPage.evaluate((key) => JSON.parse(localStorage.getItem(key) ?? "[]"), configsKey)).toEqual(configs);
    expect(await targetPage.evaluate((key) => JSON.parse(localStorage.getItem(key) ?? "[]"), bindingsKey)).toEqual([localBinding]);

    await file.setInputFiles(upload);
    await expect(confirm).toBeDisabled();
    expect(requests).toEqual([]);

    await targetPage.goto("/#/library");
    const entry = targetPage.locator(".collection-heading-actions").getByRole("link", { name: /追更中心/ });
    await expect(entry).toContainText("未读 3 条");
    await entry.click();
    await expect(targetPage.getByText("共 3 条未读", { exact: true })).toBeVisible();
    for (const volume of [1, 4, 5]) {
      await expect(targetPage.getByRole("link", { name: updates[volume - 1].title, exact: true })).toBeVisible();
    }
    for (const volume of [2, 3]) {
      await expect(targetPage.getByRole("link", { name: updates[volume - 1].title, exact: true })).toHaveCount(0);
    }
    await targetPage.getByRole("button", { name: "检查更新", exact: true }).click();
    await expect(targetPage.getByRole("link", { name: updates[5].title, exact: true })).toBeVisible();
    await expect(targetPage.getByText("共 4 条未读", { exact: true })).toBeVisible();
    expect(requests).toEqual([expectedPath]);
    expect(unexpected).toEqual([]);
  } finally {
    await target.close();
  }
});

test("追更备份跳过变更的来源、不同作品与无法唯一匹配的绑定", async ({ page }) => {
  const anotherWork = { ...localBinding, mediaId: "bangumi:991612", sourceItemId: "612", configId: "current-source-a", title: "另一本观测簿" };
  const anotherCatalogue = { ...anotherWork, configId: "current-source-b" };
  const initial = [[keyFor(localBinding), snapshot([1], [], previousStamp)]] as [string, WorkUpdateSnapshot][];
  const configs = await seedDevice(page, [localBinding, anotherWork, anotherCatalogue], initial);
  const panel = await openBackup(page);
  const records = [
    { ...sourceBinding, endpoint: `${endpoint}/old-catalogue` },
    { ...sourceBinding, sourceItemId: "999" },
    { ...sourceBinding, mediaId: "bangumi:991613" },
    { ...anotherWork, configId: "old-ambiguous-source" },
  ].map((binding) => {
    const item = { id: `lnovel:${new URL(binding.endpoint).origin}:${binding.sourceItemId}:4`, title: `${binding.title} · 第四卷` };
    return { binding, snapshot: { checkedAt: stamp, seen: [item.id], unread: [item] } };
  });

  await panel.getByText("从备份文本导入追更记录", { exact: true }).click();
  await panel.getByLabel("粘贴追更记录备份文本", { exact: true }).fill(JSON.stringify({
    format: "acgn-hub.work-updates", version: 1, records,
  }));
  await panel.getByRole("button", { name: "检查追更记录备份文本", exact: true }).click();
  await expect(panel.getByRole("button", { name: "导入追更记录", exact: true })).toBeDisabled();
  await expect(panel.getByRole("status")).toContainText(/跳过 3 (?:个|条)/);
  await expect(panel.getByRole("status")).toContainText(/跳过 1 (?:个|条)/);
  expect(await page.evaluate((key) => localStorage.getItem(key), updatesKey)).toBe(JSON.stringify(initial));
  expect(await page.evaluate((key) => JSON.parse(localStorage.getItem(key) ?? "[]"), configsKey)).toEqual(configs);
  expect(await page.evaluate((key) => JSON.parse(localStorage.getItem(key) ?? "[]"), bindingsKey)).toEqual([localBinding, anotherWork, anotherCatalogue]);
});
