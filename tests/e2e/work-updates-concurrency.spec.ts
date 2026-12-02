import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures";

const updatesKey = "acgn-hub.work-updates.v1";
const stamp = "2026-11-30T10:00:00Z";
const endpoint = "https://lnovel.animes.garden";
const novelId = 307;
const title = "海风纪事";
const work = { id: "bangumi:982307", type: "novel", title, aliases: [], externalIds: [], metadata: {} };
const config = { id: "concurrent-lnovel", type: "lnovel", name: "追更测试目录", url: endpoint, enabled: true, createdAt: stamp, updatedAt: stamp };
const binding = {
  mediaId: work.id, configId: config.id, configType: config.type, endpoint, sourceItemId: String(novelId), title,
};
const bindingKey = JSON.stringify([binding.mediaId, binding.configId, binding.configType, binding.endpoint, binding.sourceItemId]);
const prior = { id: `lnovel:${endpoint}:${novelId}:1`, title: `${title} · 初到海城` };
const next = { id: `lnovel:${endpoint}:${novelId}:2`, title: `${title} · 海湾灯火` };
const catalogue = `${endpoint}/api/bili/novel/${novelId}`;
const initial = JSON.stringify([[bindingKey, { checkedAt: stamp, seen: [prior.id], unread: [prior] }]]);

function catalogueListing(item: { id: number; title: string }) {
  return { ok: true, data: { nid: novelId, name: title, volumes: [
    { nid: novelId, vid: 1, title: "初到海城" },
    { nid: novelId, vid: item.id, title: item.title },
  ] } };
}

function gateReply() {
  let release!: () => void;
  const ready = new Promise<void>((resolve) => { release = resolve; });
  return { ready, release };
}

async function openUpdates(page: Page): Promise<string[]> {
  await page.addInitScript(({ work, config, binding, updatesKey, initial }) => {
    if (localStorage.getItem(updatesKey) !== null) return;
    localStorage.setItem("acgn-hub.resource-source-migration.v18", "1");
    localStorage.setItem("acgn-hub.source-configs.v1", JSON.stringify([config]));
    localStorage.setItem("acgn-hub.media-library.v1", JSON.stringify([work]));
    localStorage.setItem("acgn-hub.confirmed-source-works.v1", JSON.stringify([binding]));
    localStorage.setItem(updatesKey, initial);
  }, { work, config, binding, updatesKey, initial });
  const requests: string[] = [];
  await page.route(catalogue, (route) => {
    requests.push(route.request().url());
    return route.fulfill({ json: { ok: true, data: { nid: novelId, name: title, volumes: [
      { nid: novelId, vid: 1, title: "初到海城" },
      { nid: novelId, vid: 2, title: "海湾灯火" },
    ] } } });
  });
  await page.goto("/#/updates");
  await expect(page.getByRole("link", { name: prior.title, exact: true })).toBeVisible();
  return requests;
}

async function holdUpdatesLock(page: Page): Promise<() => Promise<void>> {
  const releaseLock = await page.evaluateHandle(async (key) => {
    let release!: () => void;
    const hold = new Promise<void>((resolve) => { release = resolve; });
    await new Promise<void>((resolve, reject) => {
      void navigator.locks.request(key, () => { resolve(); return hold; }).catch(reject);
    });
    return release;
  }, updatesKey);
  return async () => {
    await releaseLock.evaluate((release) => release());
    await releaseLock.dispose();
  };
}

function pendingWrites(page: Page): Promise<number> {
  return page.evaluate(async (key) => {
    const queue = await navigator.locks.query();
    return queue.pending?.filter((lock) => lock.name === key).length ?? 0;
  }, updatesKey);
}

test("两个标签页同时检查和标为已读会保留尚未显示的新卷", async ({ page, context }) => {
  const requests = await openUpdates(page);
  const appOrigin = new URL(page.url()).origin;
  const otherRequests: string[] = [];
  await context.route("**/*", (route) => {
    if (new URL(route.request().url()).origin === appOrigin) return route.continue();
    otherRequests.push(route.request().url());
    return route.abort("blockedbyclient");
  });
  const other = await context.newPage();
  try {
    await other.goto(page.url());
    await expect(other.getByRole("link", { name: prior.title, exact: true })).toBeVisible();
    const releaseLock = await holdUpdatesLock(page);
    try {
      await page.getByRole("button", { name: "检查更新", exact: true }).click();
      await expect.poll(() => pendingWrites(page)).toBe(1);
      await other.getByRole("button", { name: "全部标为已读", exact: true }).click();
      await expect.poll(() => pendingWrites(page)).toBe(2);
      await expect(other.getByRole("link", { name: prior.title, exact: true })).toBeVisible();
      await expect(other.getByRole("link", { name: next.title, exact: true })).toHaveCount(0);
    } finally {
      await releaseLock();
    }

    for (const tab of [page, other]) {
      await expect(tab.getByRole("link", { name: next.title, exact: true })).toBeVisible();
      await expect(tab.getByRole("link", { name: prior.title, exact: true })).toHaveCount(0);
      await expect(tab.getByText("共 1 条未读", { exact: true })).toBeVisible();
    }
    await other.reload();
    await expect(other.getByRole("link", { name: next.title, exact: true })).toBeVisible();
    await expect(other.getByRole("link", { name: prior.title, exact: true })).toHaveCount(0);
    const persisted = await other.evaluate(({ updatesKey, bindingKey }) => {
      const snapshots = new Map<string, { seen: string[]; unread: Array<{ id: string }> }>(JSON.parse(localStorage.getItem(updatesKey) ?? "[]"));
      return snapshots.get(bindingKey);
    }, { updatesKey, bindingKey });
    expect(persisted?.seen).toEqual([prior.id, next.id]);
    expect(persisted?.unread).toEqual([next]);
    expect(requests).toEqual([catalogue]);
    expect(otherRequests).toEqual([]);
  } finally {
    await other.close();
  }
});

test("停止检查会取消尚在等待锁的追更写入", async ({ page }) => {
  const requests = await openUpdates(page);
  const releaseLock = await holdUpdatesLock(page);
  try {
    await page.getByRole("button", { name: "检查更新", exact: true }).click();
    await expect.poll(() => pendingWrites(page)).toBe(1);
    await page.getByRole("button", { name: "停止检查", exact: true }).click();
    await expect.poll(() => pendingWrites(page)).toBe(0);
    await expect(page.getByText(/已停止检查/)).toBeVisible();
  } finally {
    await releaseLock();
  }

  await page.evaluate((key) => navigator.locks.request(key, () => {}), updatesKey);
  await expect(page.getByRole("alert")).toHaveCount(0);
  await expect(page.getByRole("link", { name: next.title, exact: true })).toHaveCount(0);
  await expect(page.getByRole("link", { name: prior.title, exact: true })).toBeVisible();
  expect(await page.evaluate((key) => localStorage.getItem(key), updatesKey)).toBe(initial);
  expect(requests).toEqual([catalogue]);
});

test("同一来源的迟到响应不会覆盖另一标签页先保存的新目录", async ({ page, context }) => {
  const obsolete = { id: `lnovel:${endpoint}:${novelId}:90`, title: `${title} · 已撤下的旧卷` };
  const olderReply = gateReply();
  const requests: string[] = [];
  await openUpdates(page);
  await page.route(catalogue, async (route) => {
    requests.push("older");
    await olderReply.ready;
    await route.fulfill({ json: catalogueListing({ id: 90, title: "已撤下的旧卷" }) });
  });
  const origin = new URL(page.url()).origin;
  await context.route("**/*", (route) => new URL(route.request().url()).origin === origin ? route.continue() : route.abort("blockedbyclient"));
  const other = await context.newPage();
  await other.route(catalogue, (route) => {
    requests.push("newer");
    return route.fulfill({ json: catalogueListing({ id: 2, title: "海湾灯火" }) });
  });
  const storedSnapshot = () => other.evaluate((key) => localStorage.getItem(key), updatesKey);
  try {
    await other.goto(page.url());
    await expect(other.getByRole("link", { name: prior.title, exact: true })).toBeVisible();
    await page.getByRole("button", { name: "检查更新", exact: true }).click();
    await expect.poll(() => [...requests]).toEqual(["older"]);
    await other.getByRole("button", { name: "检查更新", exact: true }).click();
    await expect(other.getByRole("link", { name: next.title, exact: true })).toBeVisible();
    await expect(other.getByText("检查结束，已处理 1 个绑定来源。", { exact: true })).toBeVisible();
    const fresh = await storedSnapshot();
    const snapshot = new Map<string, unknown>(JSON.parse(fresh!)).get(bindingKey);
    expect(snapshot).toMatchObject({ seen: [prior.id, next.id], unread: [prior, next] });
    expect(snapshot).not.toHaveProperty("checkedAt", stamp);

    olderReply.release();
    await expect(page.getByText("检查结束，已处理 1 个绑定来源。", { exact: true })).toBeVisible();
    expect(await storedSnapshot()).toBe(fresh);
    for (const tab of [page, other]) {
      await expect(tab.getByRole("link", { name: next.title, exact: true })).toBeVisible();
      await expect(tab.getByRole("link", { name: obsolete.title, exact: true })).toHaveCount(0);
    }
    expect(requests).toEqual(["older", "newer"]);
  } finally {
    olderReply.release();
    await other.close();
  }
});

test("两次目录检查按发起顺序完成时会保留两次发现的新卷", async ({ page, context }) => {
  const firstVolume = { id: `lnovel:${endpoint}:${novelId}:2`, title: `${title} · 海湾灯火` };
  const secondVolume = { id: `lnovel:${endpoint}:${novelId}:3`, title: `${title} · 海上来信` };
  const olderReply = gateReply();
  const newerReply = gateReply();
  const requests: string[] = [];
  await openUpdates(page);
  await page.route(catalogue, async (route) => {
    requests.push("older");
    await olderReply.ready;
    await route.fulfill({ json: catalogueListing({ id: 2, title: "海湾灯火" }) });
  });
  const origin = new URL(page.url()).origin;
  await context.route("**/*", (route) => new URL(route.request().url()).origin === origin ? route.continue() : route.abort("blockedbyclient"));
  const other = await context.newPage();
  await other.route(catalogue, async (route) => {
    requests.push("newer");
    await newerReply.ready;
    await route.fulfill({ json: catalogueListing({ id: 3, title: "海上来信" }) });
  });
  try {
    await other.goto(page.url());
    await expect(other.getByRole("link", { name: prior.title, exact: true })).toBeVisible();
    await page.getByRole("button", { name: "检查更新", exact: true }).click();
    await expect.poll(() => [...requests]).toEqual(["older"]);
    await other.getByRole("button", { name: "检查更新", exact: true }).click();
    await expect.poll(() => [...requests]).toEqual(["older", "newer"]);

    olderReply.release();
    await expect(page.getByText("检查结束，已处理 1 个绑定来源。", { exact: true })).toBeVisible();
    await expect(page.getByRole("link", { name: firstVolume.title, exact: true })).toBeVisible();
    newerReply.release();
    await expect(other.getByText("检查结束，已处理 1 个绑定来源。", { exact: true })).toBeVisible();
    await expect(other.getByRole("link", { name: firstVolume.title, exact: true })).toBeVisible();
    await expect(other.getByRole("link", { name: secondVolume.title, exact: true })).toBeVisible();
    const snapshot = await other.evaluate(({ updatesKey, bindingKey }) => {
      return new Map<string, unknown>(JSON.parse(localStorage.getItem(updatesKey) ?? "[]")).get(bindingKey);
    }, { updatesKey, bindingKey });
    expect(snapshot).toMatchObject({ seen: [prior.id, firstVolume.id, secondVolume.id], unread: [prior, firstVolume, secondVolume] });
  } finally {
    olderReply.release();
    newerReply.release();
    await other.close();
  }
});
