import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures";

const bindingsKey = "acgn-hub.confirmed-source-works.v1";
const sourcesKey = "acgn-hub.source-configs.v1";
const titleKey = "acgn-hub.media-titles.v1";
const endpoint = "https://lnovel.animes.garden";
const sourceId = "builtin:lnovel";
const sourceTitle = "纸都手记";
const works = [
  { id: 900001, type: 1, name: "紙の街の年代記", name_cn: "纸城纪事", platform: "小说" },
  { id: 900002, type: 1, name: "影の都の巡礼", name_cn: "影都巡礼", platform: "小说" },
];
const workHref = (id: number) => "#/media/" + encodeURIComponent(`bangumi:${id}`);
const searchPath = "/#/search?type=novel&q=" + encodeURIComponent(sourceTitle);

async function seedBindings(page: Page, subjectIds: number[]): Promise<void> {
  const stamp = "2026-11-30T00:00:00.000Z";
  const sources = [{
    id: sourceId, type: "lnovel", name: "固定轻小说目录",
    url: endpoint, enabled: false, createdAt: stamp, updatedAt: stamp,
  }];
  const bindings = subjectIds.map((id, index) => ({
    mediaId: `bangumi:${id}`, configId: sourceId, configType: "lnovel",
    endpoint, sourceItemId: String(73 + index), title: sourceTitle,
  }));
  await page.addInitScript(({ sourcesKey, bindingsKey, sources, bindings }) => {
    localStorage.setItem("acgn-hub.resource-source-migration.v18", "1");
    if (!localStorage.getItem(sourcesKey)) localStorage.setItem(sourcesKey, JSON.stringify(sources));
    if (!localStorage.getItem(bindingsKey)) localStorage.setItem(bindingsKey, JSON.stringify(bindings));
  }, { sourcesKey, bindingsKey, sources, bindings });
}

async function mockCatalogue(page: Page): Promise<{ detailLookups: number[]; sourceRequests: string[] }> {
  const detailLookups: number[] = [];
  const sourceRequests: string[] = [];
  await page.route("https://api.bgm.tv/v0/search/**", (route) =>
    route.fulfill({ json: { data: [], total: 0, limit: 30, offset: 0 } }));
  await page.route(/^https:\/\/api\.bgm\.tv\/v0\/subjects\/\d+$/, (route) => {
    const id = Number(new URL(route.request().url()).pathname.split("/").at(-1));
    detailLookups.push(id);
    const record = works.find((work) => work.id === id);
    if (!record) throw new Error("Unexpected fixture subject " + id);
    return route.fulfill({ json: record });
  });
  await page.route(`${endpoint}/**`, (route) => {
    sourceRequests.push(new URL(route.request().url()).pathname);
    return route.fulfill({ json: { ok: true, data: [] } });
  });
  return { detailLookups, sourceRequests };
}

test("confirmed source titles find separate catalogue works and are offered as optional display names", async ({ page }) => {
  await seedBindings(page, works.map(({ id }) => id));
  const { detailLookups, sourceRequests } = await mockCatalogue(page);
  await page.goto(searchPath);

  const results = page.getByRole("region", { name: "作品搜索结果", exact: true });
  for (const work of works) {
    await expect(results.getByRole("link", { name: work.name_cn, exact: true })).toHaveAttribute("href", workHref(work.id));
  }
  await expect(results.getByRole("article")).toHaveCount(2);
  expect(detailLookups.slice().sort()).toEqual(works.map(({ id }) => id));
  expect(await page.evaluate((key) => localStorage.getItem(key), titleKey)).toBeNull();

  await results.getByRole("link", { name: works[0].name_cn, exact: true }).click();
  await expect(page.getByRole("heading", { name: works[0].name_cn, level: 1, exact: true })).toBeVisible();
  await page.getByRole("button", { name: "选择显示名称", exact: true }).click();
  await page.getByRole("form", { name: "选择显示名称", exact: true }).getByRole("button", { name: sourceTitle, exact: true }).click();
  await page.getByRole("button", { name: "保存显示名称", exact: true }).click();
  await expect(page.getByRole("heading", { name: sourceTitle, level: 1, exact: true })).toBeVisible();
  expect(sourceRequests).toEqual([]);
});

test("a changed source address invalidates cached title matches and prevents another ID lookup", async ({ page }) => {
  await seedBindings(page, [works[0].id]);
  const { detailLookups, sourceRequests } = await mockCatalogue(page);
  await page.goto(searchPath);
  const results = page.getByRole("region", { name: "作品搜索结果", exact: true });
  await expect(results.getByRole("link", { name: works[0].name_cn, exact: true })).toHaveAttribute("href", workHref(works[0].id));
  await expect(page.getByText("已显示部分作品，正在补充关联结果…", { exact: true })).toHaveCount(0);
  expect(detailLookups).toEqual([works[0].id]);

  await page.evaluate((key) => {
    const configs = JSON.parse(localStorage.getItem(key) ?? "[]") as Array<{ url: string }>;
    configs[0].url += "/new-catalogue";
    localStorage.setItem(key, JSON.stringify(configs));
  }, sourcesKey);
  await page.reload();
  await expect(page.getByRole("heading", { name: "这次没有找到", exact: true })).toBeVisible();
  await expect(results).toHaveCount(0);
  expect(detailLookups).toEqual([works[0].id]);
  expect(sourceRequests).toEqual([]);
});

test("removing a source binding discards its alias when returning to the historical search", async ({ page }) => {
  await seedBindings(page, [works[0].id]);
  const { sourceRequests } = await mockCatalogue(page);
  await page.goto(searchPath);
  const results = page.getByRole("region", { name: "作品搜索结果", exact: true });
  const card = results.getByRole("link", { name: works[0].name_cn, exact: true });
  await expect(card).toBeVisible();
  await expect(page.getByText("已显示部分作品，正在补充关联结果…", { exact: true })).toHaveCount(0);
  await card.click();

  await expect(page.getByRole("heading", { name: works[0].name_cn, level: 1, exact: true })).toBeVisible();
  await page.getByRole("button", { name: /查找资源/ }).click();
  const resources = page.getByRole("region", { name: "作品资源", exact: true });
  await expect(resources.getByText(`已绑定：固定轻小说目录 · ${sourceTitle}`, { exact: true })).toBeVisible();
  await resources.getByRole("button", { name: "解除绑定", exact: true }).click();
  await expect(resources.getByRole("button", { name: "解除绑定", exact: true })).toHaveCount(0);

  await page.goBack();
  await expect(page).toHaveURL((url) => url.hash.startsWith("#/search?") &&
    new URLSearchParams(url.hash.split("?")[1]).get("q") === sourceTitle);
  await expect(page.getByRole("heading", { name: "这次没有找到", exact: true })).toBeVisible();
  await expect(results).toHaveCount(0);
  expect(sourceRequests).toEqual([]);
});

test("removing a binding in another tab live-invalidates the matching search result", async ({ page }) => {
  await seedBindings(page, [works[0].id]);
  const { detailLookups, sourceRequests } = await mockCatalogue(page);
  await page.goto(searchPath);
  const searchUrl = page.url();
  const results = page.getByRole("region", { name: "作品搜索结果", exact: true });
  await expect(results.getByRole("link", { name: works[0].name_cn, exact: true })).toHaveAttribute("href", workHref(works[0].id));
  expect(detailLookups).toEqual([works[0].id]);

  const otherTab = await page.context().newPage();
  const helperUrl = new URL("/fixtures/binding-storage-helper", searchUrl).href;
  try {
    await otherTab.route(helperUrl, (route) => route.fulfill({
      contentType: "text/html", body: "<!doctype html><title>Binding storage fixture</title>",
    }));
    await otherTab.goto(helperUrl);
    await otherTab.evaluate((key) => localStorage.removeItem(key), bindingsKey);

    await expect(results).toHaveCount(0);
    await expect(page.getByRole("heading", { name: "这次没有找到", exact: true })).toBeVisible();
    await expect(page).toHaveURL(searchUrl);
    expect(detailLookups).toEqual([works[0].id]);
    expect(sourceRequests).toEqual([]);
  } finally {
    await otherTab.close();
  }
});
