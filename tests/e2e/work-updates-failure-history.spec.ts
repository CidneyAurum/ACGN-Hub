import type { BrowserContext, Page } from "@playwright/test";
import type { ConfirmedSourceWork } from "../../src/domain/confirmed-source-work";
import type { WorkUpdateSnapshot } from "../../src/domain/work-updates";
import { expect, test } from "./fixtures";

const updatesKey = "acgn-hub.work-updates.v1";
const stamp = "2026-12-01T00:00:00.000Z";
const config = {
  id: "failed-update-history", type: "lnovel", name: "风铃目录",
  url: "https://failure-history.example.test", enabled: true, createdAt: stamp, updatedAt: stamp,
};
const works = [
  { title: "灯塔归航记", nid: 961 },
  { title: "北岸潮位表", nid: 962 },
].map(({ title, nid }) => {
  const media = { id: `bangumi:991${nid}`, type: "novel", title, aliases: [], externalIds: [], metadata: {} };
  const binding: ConfirmedSourceWork = {
    mediaId: media.id, configId: config.id, configType: "lnovel", endpoint: config.url, sourceItemId: String(nid), title,
  };
  const key = JSON.stringify([binding.mediaId, binding.configId, binding.configType, binding.endpoint, binding.sourceItemId]);
  const url = `${config.url}/api/bili/novel/${nid}`;
  return { media, nid, binding, key, url };
});
const [withHistory, neverSucceeded] = works;
const titles = ["第一卷 出港", "第二卷 风来", "第三卷 还乡"];
const items = titles.map((title, index) => ({
  id: `lnovel:${config.url}:${withHistory.nid}:${index + 1}`,
  title: `${withHistory.media.title} · ${title}`,
}));
const previous: WorkUpdateSnapshot = { checkedAt: stamp, seen: items.slice(0, 2).map(({ id }) => id), unread: [items[1]] };
const original = JSON.stringify([[withHistory.key, previous]]);
const reasons = ["作品身份不匹配", "目录未返回可检查的章节或分卷"];

async function seed(page: Page): Promise<void> {
  await page.addInitScript(({ works, config, updatesKey, original }) => {
    if (localStorage.getItem(updatesKey) !== null) return;
    localStorage.setItem("acgn-hub.resource-source-migration.v18", "1");
    localStorage.setItem("acgn-hub.media-library.v1", JSON.stringify(works.map(({ media }) => media)));
    localStorage.setItem("acgn-hub.confirmed-source-works.v1", JSON.stringify(works.map(({ binding }) => binding)));
    localStorage.setItem("acgn-hub.source-configs.v1", JSON.stringify([config]));
    localStorage.setItem(updatesKey, original);
  }, { works, config, updatesKey, original });
}

function card(page: Page, work: (typeof works)[number]) {
  return page.locator("article.updates-work").filter({ has: page.getByRole("heading", { name: work.media.title, level: 2, exact: true }) });
}

function retry(page: Page, work: (typeof works)[number]) {
  return card(page, work).getByRole("button", { name: `重试 ${work.media.title} 的 ${config.name}`, exact: true });
}

async function expectFailed(page: Page, work: (typeof works)[number], reason: string): Promise<void> {
  await expect(card(page, work).getByRole("alert")).toContainText(reason);
  await expect(retry(page, work)).toBeVisible();
}

async function expectRecovered(page: Page): Promise<void> {
  const recovered = card(page, withHistory);
  await expect(recovered.getByRole("alert")).toHaveCount(0);
  await expect(retry(page, withHistory)).toHaveCount(0);
  await expect(recovered.getByRole("link", { name: items[0].title, exact: true })).toHaveCount(0);
  await expect(recovered.getByRole("link", { name: items[1].title, exact: true })).toBeVisible();
  await expect(recovered.getByRole("link", { name: items[2].title, exact: true })).toBeVisible();
}

async function openSecondTab(page: Page, context: BrowserContext) {
  const origin = new URL(page.url()).origin;
  const unexpected: string[] = [];
  await context.route("**/*", (route) => {
    if (new URL(route.request().url()).origin === origin) return route.continue();
    unexpected.push(route.request().url());
    return route.abort("blockedbyclient");
  });
  return { second: await context.newPage(), unexpected };
}

function successfulListing() {
  return { ok: true, data: {
    nid: withHistory.nid, name: withHistory.media.title,
    volumes: titles.map((title, index) => ({ nid: withHistory.nid, vid: index + 1, title })),
  } };
}

test("失败原因跨刷新和同源标签保留，一项重试成功只清对应失败", async ({ page, context }) => {
  await seed(page);
  const initialRequests: string[] = [];
  for (const work of works) {
    await page.route(work.url, (route) => {
      expect(route.request().method()).toBe("GET");
      initialRequests.push(route.request().url());
      return route.fulfill({ json: { ok: true, data: {
        nid: work === withHistory ? work.nid + 5000 : work.nid, name: work.media.title, volumes: [],
      } } });
    });
  }

  await page.goto("/#/updates");
  const { second, unexpected } = await openSecondTab(page, context);
  const retryRequests: string[] = [];
  await second.route(withHistory.url, (route) => {
    expect(route.request().method()).toBe("GET");
    retryRequests.push(route.request().url());
    return route.fulfill({ json: successfulListing() });
  });

  try {
    await second.goto(page.url());
    for (const tab of [page, second]) {
      await expect(card(tab, withHistory).getByRole("link", { name: items[1].title, exact: true })).toBeVisible();
      await expect(tab.getByRole("alert")).toHaveCount(0);
    }
    const check = page.getByRole("button", { name: "检查更新", exact: true });
    await check.click();
    for (const tab of [page, second]) {
      await expectFailed(tab, withHistory, reasons[0]);
      await expectFailed(tab, neverSucceeded, reasons[1]);
      await expect(card(tab, withHistory).getByText(/上次检查成功/)).toBeVisible();
      await expect(card(tab, neverSucceeded).getByText("尚未成功检查", { exact: true })).toBeVisible();
    }
    await expect(check).toBeEnabled();
    expect([...initialRequests].sort()).toEqual(works.map(({ url }) => url).sort());
    expect(await page.evaluate((key) => localStorage.getItem(key), updatesKey)).toBe(original);
    const failedAt = await card(page, withHistory).locator("time").getAttribute("datetime") ?? "";
    expect(failedAt).toMatch(/^\d{4}-\d\d-\d\dT.+Z$/);
    await expect(card(second, withHistory).locator("time")).toHaveAttribute("datetime", failedAt);

    await page.reload();
    await expectFailed(page, withHistory, reasons[0]);
    await expectFailed(page, neverSucceeded, reasons[1]);
    await expect(card(page, withHistory).locator("time")).toHaveAttribute("datetime", failedAt);
    await expect(retry(page, withHistory)).toBeEnabled();
    await expect(card(page, withHistory).getByRole("link", { name: items[1].title, exact: true })).toBeVisible();
    expect(await page.evaluate((key) => localStorage.getItem(key), updatesKey)).toBe(original);

    await retry(second, withHistory).click();
    for (const tab of [second, page]) {
      await expectRecovered(tab);
      await expectFailed(tab, neverSucceeded, reasons[1]);
    }
    await second.reload();
    await expectRecovered(second);
    await expectFailed(second, neverSucceeded, reasons[1]);
    const saved = await second.evaluate((key) => JSON.parse(localStorage.getItem(key) ?? "[]") as [string, WorkUpdateSnapshot][], updatesKey);
    expect(saved.map(([key]) => key)).toEqual([withHistory.key]);
    expect(saved[0][1].checkedAt).not.toBe(stamp);
    expect(saved[0][1].seen).toEqual(items.map(({ id }) => id));
    expect(saved[0][1].unread).toEqual(items.slice(1));
    expect([...initialRequests].sort()).toEqual(works.map(({ url }) => url).sort());
    expect(retryRequests).toEqual([withHistory.url]);
    expect(unexpected).toEqual([]);
  } finally {
    await second.close();
  }
});

test("一个标签页的迟到失败不会覆盖另一个标签页已提交的成功", async ({ page, context }) => {
  await seed(page);
  let releaseLate!: () => void;
  const held = new Promise<void>((resolve) => { releaseLate = resolve; });
  const requests: { url: string; window: "first" | "second" }[] = [];
  await page.route(withHistory.url, async (route) => {
    expect(route.request().method()).toBe("GET");
    requests.push({ url: route.request().url(), window: "first" });
    await held;
    await route.fulfill({ json: { ok: true, data: { nid: withHistory.nid + 5000, name: withHistory.media.title, volumes: [] } } });
  });

  await page.goto("/#/updates");
  const { second, unexpected } = await openSecondTab(page, context);
  await second.route(withHistory.url, (route) => {
    expect(route.request().method()).toBe("GET");
    requests.push({ url: route.request().url(), window: "second" });
    return route.fulfill({ json: successfulListing() });
  });
  const checkWork = (tab: Page) => tab.getByRole("button", { name: `检查 ${withHistory.media.title} 的更新`, exact: true });

  try {
    await second.goto(page.url());
    await checkWork(page).click();
    const firstAttempt = { url: withHistory.url, window: "first" };
    const secondAttempt = { url: withHistory.url, window: "second" };
    await expect.poll(() => requests).toEqual([firstAttempt]);
    await expect(checkWork(page)).toBeDisabled();
    await checkWork(second).click();
    await expectRecovered(second);
    await expect(checkWork(second)).toBeEnabled();
    await expectRecovered(page);
    await expect(checkWork(page)).toBeDisabled();
    const newest = await second.evaluate((key) => localStorage.getItem(key), updatesKey);
    expect(newest).not.toBe(original);

    releaseLate();
    await expect(checkWork(page)).toBeEnabled();
    for (const tab of [page, second]) {
      await expectRecovered(tab);
      await expect(tab.getByRole("button", { name: "只重试失败来源", exact: true })).toHaveCount(0);
      expect(await tab.evaluate((key) => localStorage.getItem(key), updatesKey)).toBe(newest);
    }
    await page.reload();
    await expectRecovered(page);
    await expect(page.getByRole("button", { name: "只重试失败来源", exact: true })).toHaveCount(0);
    expect(requests).toEqual([firstAttempt, secondAttempt]);
    expect(unexpected).toEqual([]);
  } finally {
    releaseLate();
    await second.close();
  }
});
