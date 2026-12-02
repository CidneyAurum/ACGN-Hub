import type { BrowserContext, Page } from "@playwright/test";
import type { ConfirmedSourceWork } from "../../src/domain/confirmed-source-work";
import type { WorkUpdateSnapshot } from "../../src/domain/work-updates";
import { expect, test } from "./fixtures";

const updatesKey = "acgn-hub.work-updates.v1";
const stamp = "2026-12-01T01:00:00.000Z";
const config = {
  id: "pause-fixture-source", type: "lnovel", name: "冬港目录",
  url: "https://pause-updates.example.test", enabled: true, createdAt: stamp, updatedAt: stamp,
};
const works = [{ title: "鹭湾寻路", nid: 981 }, { title: "书房札记", nid: 982 }].map(({ title, nid }) => {
  const media = { id: `bangumi:992${nid}`, type: "novel", title, aliases: [], externalIds: [], metadata: {} };
  const binding: ConfirmedSourceWork = {
    mediaId: media.id, configId: config.id, configType: "lnovel", endpoint: config.url, sourceItemId: String(nid), title,
  };
  const key = JSON.stringify([binding.mediaId, binding.configId, binding.configType, binding.endpoint, binding.sourceItemId]);
  const item = (vid: number, title: string) => ({ id: `lnovel:${config.url}:${nid}:${vid}`, title: `${media.title} · ${title}` });
  const history: WorkUpdateSnapshot = {
    checkedAt: stamp, seen: [item(1, "第一卷").id, item(2, "已有未读卷").id], unread: [item(2, "已有未读卷")],
  };
  return { media, nid, binding, key, url: `${config.url}/api/bili/novel/${nid}`, history, item };
});
const [target, other] = works;
const newTitle = "暂停后的新卷";

async function seed(page: Page): Promise<void> {
  await page.addInitScript(({ fixtures, config, updatesKey }) => {
    if (localStorage.getItem(updatesKey) !== null) return;
    localStorage.setItem("acgn-hub.resource-source-migration.v18", "1");
    localStorage.setItem("acgn-hub.media-library.v1", JSON.stringify(fixtures.map(({ media }) => media)));
    localStorage.setItem("acgn-hub.confirmed-source-works.v1", JSON.stringify(fixtures.map(({ binding }) => binding)));
    localStorage.setItem("acgn-hub.source-configs.v1", JSON.stringify([config]));
    localStorage.setItem(updatesKey, JSON.stringify(fixtures.map(({ key, history }) => [key, history])));
  }, { fixtures: works.map(({ media, binding, key, history }) => ({ media, binding, key, history })), config, updatesKey });
}

function readSnapshots(page: Page): Promise<Map<string, WorkUpdateSnapshot>> {
  return page.evaluate((key) => JSON.parse(localStorage.getItem(key) ?? "[]") as [string, WorkUpdateSnapshot][], updatesKey)
    .then((entries) => new Map(entries));
}

function listing(work: typeof target, added = 3, title = newTitle) {
  const { nid } = work;
  return { ok: true, data: { nid, name: work.media.title, volumes: [
    { nid, vid: 1, title: "第一卷" },
    { nid, vid: 2, title: "已有未读卷" },
    { nid, vid: added, title },
  ] } };
}

function pause(page: Page, work = target) {
  return page.getByRole("button", { name: `暂停 ${work.media.title} 的追更`, exact: true });
}

function resume(page: Page, work = target) {
  return page.getByRole("button", { name: `恢复 ${work.media.title} 的追更`, exact: true });
}

function pausedSummary(page: Page) {
  return page.locator("summary").filter({ hasText: /^已暂停/ });
}

function unread(page: Page, count: number) {
  return page.getByText(`共 ${count} 条未读`, { exact: true });
}

function check(page: Page) {
  return page.getByRole("button", { name: "检查更新", exact: true });
}

function checkWork(page: Page, work = target) {
  return page.getByRole("button", { name: `检查 ${work.media.title} 的更新`, exact: true });
}

function deferred() {
  let release!: () => void;
  const done = new Promise<void>((resolve) => { release = resolve; });
  return { done, release };
}

async function missPeerNotifications(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const suppress = (event: Event) => event.stopImmediatePropagation();
    window.addEventListener("storage", suppress, true);
    window.addEventListener("focus", suppress, true);
    document.addEventListener("visibilitychange", suppress, true);
  });
}

async function openOtherTab(page: Page, context: BrowserContext) {
  const origin = new URL(page.url()).origin;
  const unexpected: string[] = [];
  await context.route("**/*", (route) => {
    if (new URL(route.request().url()).origin === origin) return route.continue();
    unexpected.push(route.request().url());
    return route.abort("blockedbyclient");
  });
  const tab = await context.newPage();
  await tab.goto(page.url());
  return { tab, unexpected };
}

test("暂停追更后跳过检查与批量已读，刷新和恢复保留作品记录", async ({ page }) => {
  await seed(page);
  const requests: string[] = [];
  for (const work of works) {
    await page.route(work.url, (route) => {
      expect(route.request().method()).toBe("GET");
      requests.push(route.request().url());
      return route.fulfill({ json: listing(work) });
    });
  }

  await page.goto("/#/updates");
  await expect(unread(page, 2)).toBeVisible();
  await pause(page).click();
  await expect(pausedSummary(page)).toBeVisible();
  await expect(pause(page)).toHaveCount(0);
  await expect(unread(page, 1)).toBeVisible();
  expect((await readSnapshots(page)).get(target.key)).toEqual(target.history);
  expect(requests).toEqual([]);
  await page.goto("/#/library");
  const tray = page.locator(".collection-heading-actions").getByRole("link", { name: /追更中心/ });
  await expect(tray).toContainText("未读 1 条");
  await tray.click();

  await check(page).click();
  await expect(unread(page, 2)).toBeVisible();
  await expect(check(page)).toBeEnabled();
  expect(requests).toEqual([other.url]);
  await page.getByRole("button", { name: "全部标为已读", exact: true }).click();
  await expect(unread(page, 0)).toBeVisible();
  const marked = await readSnapshots(page);
  expect(marked.get(target.key)).toEqual(target.history);
  expect(marked.get(other.key)?.unread).toEqual([]);

  await page.reload();
  await expect(pausedSummary(page)).toBeVisible();
  await expect(unread(page, 0)).toBeVisible();
  expect(await readSnapshots(page)).toEqual(marked);
  await pausedSummary(page).click();
  await resume(page).click();
  await expect(pausedSummary(page)).toHaveCount(0);
  await expect(unread(page, 1)).toBeVisible();
  await expect(page.getByRole("link", { name: target.history.unread[0].title, exact: true })).toBeVisible();
  expect(requests).toEqual([other.url]);

  await checkWork(page).click();
  await expect(unread(page, 2)).toBeVisible();
  await expect(checkWork(page)).toBeEnabled();
  expect(requests).toEqual([other.url, target.url]);
  const resumed = await readSnapshots(page);
  expect(resumed.get(target.key)?.unread).toEqual([...target.history.unread, target.item(3, newTitle)]);
  expect(resumed.get(other.key)).toEqual(marked.get(other.key));
});

async function verifyPausedRace(page: Page, context: BrowserContext, receivesChanges: boolean): Promise<void> {
  await seed(page);
  const held = deferred();
  const batches = { initial: [] as string[], next: [] as string[] };
  const settled: string[] = [];
  let batch: keyof typeof batches = "initial";
  for (const work of works) {
    await page.route(work.url, async (route) => {
      expect(route.request().method()).toBe("GET");
      const current = batch;
      batches[current].push(route.request().url());
      if (current === "initial") {
        await held.done;
        if (work === target) await route.fulfill({ json: listing(work, 90, "已取消的迟到卷") }).catch(() => undefined);
        else await route.fulfill({ json: listing(work) });
        settled.push(work.url);
        return;
      }
      await route.fulfill({ json: listing(work) });
    });
  }

  await page.goto("/#/updates");
  const { tab, unexpected } = await openOtherTab(page, context);
  const allUrls = works.map(({ url }) => url).sort();
  try {
    await expect(pause(tab)).toBeVisible();
    await check(page).click();
    await expect.poll(() => [...batches.initial].sort()).toEqual(allUrls);
    await pause(tab).click();
    if (receivesChanges) {
      await expect(pausedSummary(page)).toBeVisible();
      await expect(pause(page)).toHaveCount(0);
    } else {
      await expect(pausedSummary(tab)).toBeVisible();
      await expect(pausedSummary(page)).toHaveCount(0);
    }
    await pausedSummary(tab).click();
    await resume(tab).click();
    await expect(pause(tab)).toBeVisible();
    await expect(pause(page)).toBeVisible();
    await expect(check(page)).toBeDisabled();
    expect([...batches.initial].sort()).toEqual(allUrls);

    held.release();
    await expect.poll(() => [...settled].sort()).toEqual(allUrls);
    await expect(check(page)).toBeEnabled();
    const firstBatch = await readSnapshots(page);
    expect(firstBatch.get(target.key)).toEqual(target.history);
    expect(firstBatch.get(other.key)?.unread).toEqual([...other.history.unread, other.item(3, newTitle)]);
    await expect(unread(page, 3)).toBeVisible();
    await expect(unread(tab, 3)).toBeVisible();

    batch = "next";
    await check(page).click();
    await expect(unread(page, 4)).toBeVisible();
    await expect(check(page)).toBeEnabled();
    expect([...batches.next].sort()).toEqual(allUrls);
    expect((await readSnapshots(page)).get(target.key)?.unread).toEqual([...target.history.unread, target.item(3, newTitle)]);
    await expect(page.getByRole("link", { name: /已取消的迟到卷/ })).toHaveCount(0);
    expect(unexpected).toEqual([]);
  } finally {
    held.release();
    await tab.close();
  }
}

test("另一个标签暂停再恢复后，旧批次仍忽略该作品的迟到结果", async ({ page, context }) => {
  await verifyPausedRace(page, context, true);
});

test("原标签错过暂停通知时，保存前仍拒绝已失效的迟到结果", async ({ page, context }) => {
  await missPeerNotifications(page);
  await verifyPausedRace(page, context, false);
});

async function verifyRevokedDirectoryResponse(page: Page, context: BrowserContext, restoreDirectory: (tab: Page) => Promise<void>) {
  await seed(page);
  await missPeerNotifications(page);
  const response = deferred();
  let started = 0;
  await page.route(target.url, async (route) => {
    started += 1;
    if (started === 1) {
      await response.done;
      await route.fulfill({ json: listing(target, 90, "旧目录响应的迟到卷") }).catch(() => undefined);
    } else await route.fulfill({ json: listing(target) });
  });

  await page.goto("/#/updates");
  const { tab, unexpected } = await openOtherTab(page, context);
  try {
    await expect(unread(page, 2)).toBeVisible();
    await checkWork(page).click();
    await expect.poll(() => started).toBe(1);
    await expect(checkWork(page)).toBeDisabled();

    await restoreDirectory(tab);
    await expect(checkWork(page)).toBeDisabled();
    response.release();
    await expect(checkWork(page)).toBeEnabled();
    expect((await readSnapshots(page)).get(target.key)).toEqual(target.history);
    expect((await readSnapshots(page)).get(other.key)).toEqual(other.history);
    await expect(page.getByRole("link", { name: /旧目录响应的迟到卷/ })).toHaveCount(0);

    await checkWork(page).click();
    await expect(unread(page, 3)).toBeVisible();
    await expect(checkWork(page)).toBeEnabled();
    expect(started).toBe(2);
    expect((await readSnapshots(page)).get(target.key)?.unread).toEqual([...target.history.unread, target.item(3, newTitle)]);
    expect(unexpected).toEqual([]);
  } finally {
    response.release();
    await tab.close();
  }
}

test("来源换址再改回时，错过通知的检查也不会采用旧响应", async ({ page, context }) => {
  await verifyRevokedDirectoryResponse(page, context, async (tab) => {
    await tab.goto("/#/sources");
    const source = tab.locator("article.source-row").filter({ has: tab.getByRole("heading", { name: config.name, exact: true }) });
    for (const url of [`${config.url}/alternate`, config.url]) {
      await source.getByRole("button", { name: "编辑", exact: true }).click();
      await source.getByRole("textbox", { name: "来源地址", exact: true }).fill(url);
      await source.getByRole("button", { name: "保存配置", exact: true }).click();
      await expect(source.getByText(url, { exact: true })).toBeVisible();
    }
    const saved = await tab.evaluate(() => JSON.parse(localStorage.getItem("acgn-hub.source-configs.v1") ?? "[]"));
    expect(saved).toMatchObject([{ id: config.id, url: config.url, enabled: true }]);
  });
});

test("解绑再导入同一绑定时，错过通知的检查也不会采用旧响应", async ({ page, context }) => {
  await verifyRevokedDirectoryResponse(page, context, async (tab) => {
    await tab.goto("/#/settings");
    await tab.getByText("来源绑定管理", { exact: true }).click();
    const list = tab.getByRole("list", { name: "已确认来源绑定" });
    const binding = list.getByRole("listitem").filter({ hasText: target.binding.title });
    await binding.getByRole("button", { name: "解除绑定", exact: true }).click();
    await binding.getByRole("button", { name: "确认解除", exact: true }).click();
    await expect(binding).toHaveCount(0);

    await tab.getByText("来源绑定备份", { exact: true }).click();
    const backup = tab.locator("details").filter({ has: tab.getByText("来源绑定备份", { exact: true }) });
    await backup.getByLabel("选择来源绑定备份文件", { exact: true }).setInputFiles({
      name: "source-binding.json", mimeType: "application/json",
      buffer: Buffer.from(JSON.stringify({ format: "acgn-hub.confirmed-source-works", version: 1, bindings: [target.binding] })),
    });
    await expect(backup.getByText(/将新增 1 个来源绑定/)).toBeVisible();
    await backup.getByRole("button", { name: "导入来源绑定", exact: true }).click();
    await expect(backup.getByText(/已导入 1 个来源绑定/)).toBeVisible();
    await expect(binding).toBeVisible();
    const saved = await tab.evaluate(() => JSON.parse(localStorage.getItem("acgn-hub.confirmed-source-works.v1") ?? "[]"));
    expect(saved).toContainEqual(expect.objectContaining({ ...target.binding }));
  });
});
