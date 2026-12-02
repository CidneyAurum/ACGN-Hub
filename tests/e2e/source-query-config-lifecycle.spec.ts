import type { Page } from "@playwright/test";
import type { SourceConfig } from "../../src/domain/source";
import { test, expect } from "./fixtures";

const stamp = "2026-11-27T00:00:00Z";
function source(id: string, url: string): SourceConfig {
  return { id, type: "rss", name: id, url, enabled: true, createdAt: stamp, updatedAt: stamp };
}
const feed = (title: string) => `<?xml version="1.0"?><rss version="2.0"><channel><title>固定订阅</title><item><guid>work</guid><title>${title}</title><enclosure url="https://files.example.test/episode.mkv" type="video/x-matroska" length="1000"/></item></channel></rss>`;

async function seed(page: Page, configs: SourceConfig[]): Promise<void> {
  await page.addInitScript((values) => {
    localStorage.setItem("acgn-hub.source-configs.v1", JSON.stringify(values));
    localStorage.setItem("acgn-hub.resource-source-migration.v18", "1");
    localStorage.setItem("acgn-hub.media-library.v1", "[]");
  }, configs);
}

/** Change the real source store as another source-management surface would.
 * The test does not replace the search page, provider, or store implementation. */
async function updateSource(page: Page, id: string, changed: Partial<SourceConfig>): Promise<void> {
  await page.evaluate(async ({ id, changed }) => {
    const path = "/src/stores/source-config.ts";
    const { useSourceConfigStore } = await import(path);
    const store = useSourceConfigStore();
    const current = store.configs.find((item: SourceConfig) => item.id === id);
    if (!current) throw new Error("Expected saved source absent");
    const { lastHealth, updatedAt: _updatedAt, ...patch } = changed;
    const latest = await store.patch(current, patch);
    if (lastHealth) await store.recordHealth(latest, lastHealth);
  }, { id, changed });
}

test("an edited pending source cannot replace unaffected all-source results or reuse its old provider", async ({ page }) => {
  const prefix = "https://query-config.fixture.example.test";
  await seed(page, [source("稳定来源", prefix + "/fast.xml"), source("待修改来源", prefix + "/old.xml")]);
  let release!: () => void; let waiting = false;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const requests: string[] = [];
  await page.route(prefix + "/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    requests.push(path);
    if (path === "/old.xml") { waiting = true; await gate; }
    return route.fulfill({ contentType: "application/rss+xml", body: feed(path === "/fast.xml" ? "星海物语 稳定版本" : path === "/old.xml" ? "星海物语 旧地址版本" : "星海物语 新地址版本") });
  });
  try {
    await page.goto("/#/resources?type=anime&sourceId=all&q=星海物语");
    await page.getByRole("button", { name: "搜索来源", exact: true }).click();
    await expect.poll(() => waiting).toBe(true);
    await expect(page.getByRole("heading", { name: "星海物语 稳定版本", exact: true })).toBeVisible();
    await updateSource(page, "待修改来源", { url: prefix + "/new.xml", updatedAt: "2026-11-27T00:01:00Z" });
    release();
    await expect(page.getByRole("button", { name: "搜索来源", exact: true })).toBeEnabled();
    await expect(page.locator(".resource-work-card")).toHaveCount(1);
    await expect(page.getByRole("heading", { name: "星海物语 旧地址版本", exact: true })).toHaveCount(0);
    await page.getByRole("button", { name: "搜索来源", exact: true }).click();
    await expect(page.locator(".resource-work-card")).toHaveCount(2);
    await expect(page.getByRole("heading", { name: "星海物语 新地址版本", exact: true })).toBeVisible();
    expect(requests.filter((path) => path === "/old.xml")).toHaveLength(1);
    expect(requests).toContain("/new.xml");
  } finally { release(); }
});

test("disabling a source invalidates its displayed candidate before a stale click can save or open it", async ({ page }) => {
  const url = "https://query-config.fixture.example.test/visible.xml";
  await seed(page, [source("可停用来源", url)]);
  await page.route(url, (route) => route.fulfill({ contentType: "application/rss+xml", body: feed("星海物语 待失效作品") }));
  await page.goto("/#/resources?type=anime&sourceId=可停用来源&q=星海物语");
  await page.getByRole("button", { name: "搜索来源", exact: true }).click();
  const choice = page.getByRole("button", { name: "星海物语 待失效作品", exact: true });
  await expect(choice).toBeVisible();
  const detached = await choice.elementHandle();
  await updateSource(page, "可停用来源", { enabled: false, updatedAt: "2026-11-27T00:02:00Z" });
  // The old DOM reference deliberately bypasses the visible-page selector.
  await detached!.evaluate((button) => (button as HTMLButtonElement).click());
  await expect(page.locator(".resource-work-card")).toHaveCount(0);
  await expect(page).toHaveURL(/#\/resources/);
  await expect(page.getByRole("button", { name: "启用此来源并搜索", exact: true })).toBeEnabled();
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem("acgn-hub.media-library.v1") || "[]"))).toEqual([]);
});

test("health timestamps do not invalidate a pending page or discard observed source page size", async ({ page }) => {
  const config: SourceConfig = { ...source("健康检查来源", "https://www.letmoe.com"), type: "letmoe" };
  await seed(page, [config]);
  let release!: () => void; let waiting = false;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  await page.route("https://www.letmoe.com/api/v1/games?**", async (route) => {
    const pageNumber = Number(new URL(route.request().url()).searchParams.get("page"));
    if (pageNumber === 2) { waiting = true; await gate; }
    return route.fulfill({ contentType: "application/json", body: JSON.stringify({ code: 0, data: { items: [{ id: pageNumber, name_en_us: `Fate ${pageNumber}` }], total: 2 } }) });
  });
  try {
    await page.goto("/#/resources?type=visual_novel&sourceId=健康检查来源&q=Fate");
    await page.getByRole("button", { name: "搜索来源", exact: true }).click();
    await expect(page.locator(".resource-work-card")).toHaveCount(1);
    await page.getByRole("button", { name: "健康检查来源 · 加载更多作品", exact: true }).click();
    await expect.poll(() => waiting).toBe(true);
    await updateSource(page, config.id, { updatedAt: "2026-11-27T00:03:00Z", lastHealth: { ok: true, checkedAt: "2026-11-27T00:03:00Z", message: "目录正常" } });
    release();
    await expect(page.locator(".resource-work-card")).toHaveCount(2);
    await expect(page.getByRole("button", { name: /加载更多作品|重试第/ })).toHaveCount(0);
    await expect(page.getByRole("alert")).toHaveCount(0);
  } finally { release(); }
});

test("turning the same source off and on cannot revive its old in-flight result", async ({ page }) => {
  const url = "https://query-config.fixture.example.test/toggled.xml";
  await seed(page, [source("切换来源", url)]);
  let release!: () => void; let requests = 0; let waiting = false;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  await page.route(url, async (route) => {
    const number = ++requests;
    if (number === 1) { waiting = true; await gate; }
    return route.fulfill({ contentType: "application/rss+xml", body: feed(number === 1 ? "星海物语 旧请求" : "星海物语 新请求") });
  });
  try {
    await page.goto("/#/resources?type=anime&sourceId=切换来源&q=星海物语");
    await page.getByRole("button", { name: "搜索来源", exact: true }).click();
    await expect.poll(() => waiting).toBe(true);
    await updateSource(page, "切换来源", { enabled: false });
    await updateSource(page, "切换来源", { enabled: true });
    release();
    await expect(page.locator(".resource-work-card")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "搜索来源", exact: true })).toBeEnabled();
    await page.getByRole("button", { name: "搜索来源", exact: true }).click();
    await expect(page.getByRole("heading", { name: "星海物语 新请求", exact: true })).toBeVisible();
    await expect(page.getByRole("heading", { name: "星海物语 旧请求", exact: true })).toHaveCount(0);
  } finally { release(); }
});
