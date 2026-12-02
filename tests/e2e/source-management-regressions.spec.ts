import { test, expect } from "./fixtures";
import type { Page } from "@playwright/test";
import type { SourceConfig } from "../../src/domain/source";

function source(id: string, type: SourceConfig["type"], name: string, url: string, extra: Partial<SourceConfig> = {}): SourceConfig {
  return { id, type, name, url, enabled: true, createdAt: "2026-10-30T00:00:00Z", updatedAt: "2026-10-30T00:00:00Z", ...extra };
}

async function seedSources(page: Page, sources: SourceConfig[]): Promise<void> {
  await page.addInitScript((items) => {
    if (localStorage.getItem("e2e.source-management-seeded")) return;
    localStorage.setItem("acgn-hub.source-configs.v1", JSON.stringify(items));
    localStorage.setItem("acgn-hub.resource-source-migration.v18", "1");
    localStorage.setItem("e2e.source-management-seeded", "1");
  }, sources);
}

async function readSources(page: Page): Promise<SourceConfig[]> {
  return page.evaluate(() => JSON.parse(localStorage.getItem("acgn-hub.source-configs.v1") || "[]") as SourceConfig[]);
}

test("a blocked RSS source shows the HTTP status and offers a same-device browser check", async ({ page, browserErrors }) => {
  const feed = "https://blocked.fixture.example.test/rss.xml";
  await seedSources(page, [source("my:blocked", "rss", "连接诊断订阅", feed)]);
  await page.route(feed, (route) => route.fulfill({ status: 403, contentType: "text/html", body: "Access denied" }));
  await page.goto("/#/sources");
  const row = page.locator("article.source-row");
  await row.getByRole("button", { name: "检查连接", exact: true }).click();
  await expect(row).toContainText("HTTP 403");
  expect(browserErrors).toEqual(["console: Failed to load resource: the server responded with a status of 403 (Forbidden)"]);
  browserErrors.splice(0); // The deliberately blocked HTTP response is the test input.
  await expect(row).not.toContainText("无法连接 RSS/Atom 来源");
  // The new browser tab is a separate Page, so page.route does not mock it.
  await page.context().route(feed, (route) => route.fulfill({ status: 403, contentType: "text/html", body: "Access denied" }));
  const popupEvent = page.waitForEvent("popup");
  await row.getByRole("button", { name: "用浏览器检查", exact: true }).click();
  const popup = await popupEvent;
  await expect(popup).toHaveURL(feed);
  await popup.close();
  expect((await readSources(page))[0]).toMatchObject({ url: feed, enabled: true, lastHealth: { ok: false } });
});

test("source category filters preserve custom URLs, credentials and enabled states", async ({ page }) => {
  const sources = [
    source("my:mikan", "rss", "我的动画订阅", "https://mikanani.me/RSS/Classic", { enabled: false }),
    source("my:copy", "copymanga", "我的中文漫画", "https://mapi.hotmangasg.com", { token: "e2e-synthetic-token" }),
    source("my:lnovel", "lnovel", "我的轻小说", "https://lnovel.animes.garden"),
    source("my:kungal", "kungal", "我的游戏索引", "https://www.kungal.com", { enabled: false }),
    source("my:custom", "rss", "我的自定义订阅", "https://custom.fixture.example.test/my-feed.xml", { enabled: false }),
  ];
  await seedSources(page, sources);
  await page.goto("/#/sources");
  const rows = page.locator("article.source-row");
  await expect(rows).toHaveCount(5);
  const filters = page.getByRole("group", { name: "来源作品类型", exact: true });
  for (const [label, expectedNames] of [
    ["动画", ["我的动画订阅", "我的自定义订阅"]],
    ["漫画", ["我的中文漫画", "我的自定义订阅"]],
    ["轻小说", ["我的轻小说", "我的自定义订阅"]],
    ["Galgame", ["我的游戏索引", "我的自定义订阅"]],
  ] as const) {
    await filters.getByRole("button", { name: label, exact: true }).click();
    await expect(rows).toHaveCount(expectedNames.length);
    expect((await rows.getByRole("heading").allTextContents()).sort()).toEqual([...expectedNames].sort());
    expect(await readSources(page)).toEqual(sources);
  }
  const index = rows.filter({ has: page.getByRole("heading", { name: "我的游戏索引", exact: true }) });
  await expect(index).toContainText("站外资源索引");
  await expect(index).toContainText("原站登录");
  await expect(index).toContainText("未检测");
  await expect(index).not.toContainText("下载已可用");
  await page.screenshot({ path: test.info().outputPath("source-management-galgame-filter.png"), fullPage: true, animations: "disabled" });
  await filters.getByRole("button", { name: "全部", exact: true }).click();
  await expect(rows).toHaveCount(5);
  await page.reload();
  await expect(rows).toHaveCount(5);
  expect(await readSources(page)).toEqual(sources);
});

const sourceKey = "acgn-hub.source-configs.v1";
const diagnosticsKey = "acgn-hub.source-diagnostics.v1";
const validRss = '<?xml version="1.0"?><rss version="2.0"><channel><title>Fixed Feed</title><item><title>Fixed episode</title><enclosure url="https://fixture.example.test/episode.mkv" type="video/x-matroska" length="1000"/></item></channel></rss>';

function sourceRow(page: Page, name: string) {
  return page.locator("article.source-row").filter({ has: page.getByRole("heading", { name, exact: true }) });
}

async function suppressRepositoryEvents(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const suppress = (event: Event) => event.stopImmediatePropagation();
    window.addEventListener("storage", suppress, true);
    window.addEventListener("focus", suppress, true);
    document.addEventListener("visibilitychange", suppress, true);
  });
}

for (const restoreAddress of [false, true]) {
test(`a delayed failed connection check cannot publish after another tab ${restoreAddress ? "restores the original address" : "changes the address"}`, async ({ page, context }) => {
  const oldUrl = "https://probe.fixture.example.test/old.xml";
  const newUrl = "https://probe.fixture.example.test/new.xml";
  const tested = source("my:probe", "rss", "排队检查订阅", oldUrl);
  const independent = source("my:keep", "rss", "独立订阅", "https://keep.fixture.example.test/feed.xml");
  await seedSources(page, [tested, independent]);
  await suppressRepositoryEvents(page);
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  let requests = 0;
  await page.route(oldUrl, async (route) => {
    if (++requests > 1) return route.fulfill({ contentType: "application/rss+xml", body: validRss });
    await gate;
    await route.fulfill({ contentType: "text/html", body: "<html>Old service cannot return RSS</html>" });
  });
  await page.route(newUrl, (route) => route.fulfill({ contentType: "application/rss+xml", body: validRss }));
  await page.goto("/#/sources");
  const row = sourceRow(page, tested.name);
  const check = row.getByRole("button", { name: "检查连接", exact: true });
  const editor = await context.newPage();
  try {
    await editor.goto("/#/sources");
    await check.click();
    await expect.poll(() => requests).toBe(1);
    const editingRow = sourceRow(editor, tested.name);
    for (const url of restoreAddress ? [newUrl, oldUrl] : [newUrl]) {
      await editingRow.getByRole("button", { name: "编辑", exact: true }).click();
      await editingRow.getByRole("textbox", { name: "来源地址", exact: true }).fill(url);
      await editingRow.getByRole("button", { name: "保存配置", exact: true }).click();
      await expect(editingRow.getByText(url, { exact: true })).toBeVisible();
    }
    await expect(row.getByText(oldUrl, { exact: true })).toBeVisible();
    const afterEdit = await readSources(editor);
    const currentUrl = restoreAddress ? oldUrl : newUrl;
    expect(afterEdit).toEqual(expect.arrayContaining([independent, expect.objectContaining({ ...tested, url: currentUrl, updatedAt: expect.any(String) })]));

    release();
    await expect(check).toBeEnabled();
    expect(await readSources(page)).toEqual(afterEdit);
    expect(await page.evaluate((key) => JSON.parse(localStorage.getItem(key) ?? "[]"), diagnosticsKey)).toEqual([]);

    await page.reload();
    await expect(row.getByText(currentUrl, { exact: true })).toBeVisible();
    await expect(row).toContainText("未检测");
    await check.click();
    await expect(row).toContainText("上次通过");
    expect((await readSources(page)).find(({ id }) => id === tested.id)).toMatchObject({ url: currentUrl, lastHealth: { ok: true } });
    expect((await readSources(page)).find(({ id }) => id === independent.id)).toEqual(independent);
  } finally {
    release();
    await editor.close();
  }
});
}

test("source edit merges a concurrent toggle and rejects a conflicting address from an old form", async ({ page, context }) => {
  const prefix = "https://concurrent-edit.fixture.example.test";
  const config = source("my:concurrent-edit", "rss", "跨窗编辑订阅", prefix + "/old.xml");
  await seedSources(page, [config]);
  await suppressRepositoryEvents(page);
  await page.goto("/#/sources");
  const other = await context.newPage();
  const article = page.locator("article.source-row");
  const otherArticle = other.locator("article.source-row");
  const edit = (row: typeof article) => row.getByRole("button", { name: "编辑", exact: true }).click();
  const address = (row: typeof article) => row.getByRole("textbox", { name: "来源地址", exact: true });
  const save = (row: typeof article) => row.getByRole("button", { name: "保存配置", exact: true }).click();
  try {
    await other.goto("/#/sources");
    await edit(article);
    await article.getByRole("textbox", { name: "名称", exact: true }).fill("新订阅名称");
    await otherArticle.getByRole("button", { name: "停用", exact: true }).click();
    await expect(otherArticle.getByRole("button", { name: "启用", exact: true })).toBeVisible();
    await save(article);
    await expect(article.getByRole("heading", { name: "新订阅名称", exact: true })).toBeVisible();
    expect((await readSources(page))[0]).toMatchObject({ id: config.id, name: "新订阅名称", url: config.url, enabled: false });

    await other.reload();
    await edit(article);
    await address(article).fill(prefix + "/superseded.xml");
    await edit(otherArticle);
    const committedUrl = prefix + "/committed.xml";
    await address(otherArticle).fill(committedUrl);
    await save(otherArticle);
    await expect(otherArticle.getByText(committedUrl, { exact: true })).toBeVisible();
    const committed = await readSources(other);
    await save(article);
    await expect(page.locator(".error-message")).toContainText(/已更改|已更新|重新/);
    expect(await readSources(page)).toEqual(committed);
    await expect(address(article)).toHaveValue(prefix + "/superseded.xml");
  } finally { await other.close(); }
});

test("a slow connection check preserves a concurrent disable and cannot overwrite a later address edit", async ({ page }) => {
  const oldUrl = "https://slow.fixture.example.test/rss.xml";
  await seedSources(page, [source("my:slow", "rss", "慢连接订阅", oldUrl)]);
  const releases: Array<() => void> = [];
  await page.route(oldUrl, async (route) => {
    await new Promise<void>((resolve) => releases.push(resolve));
    await route.fulfill({ contentType: "application/rss+xml", body: '<?xml version="1.0"?><rss version="2.0"><channel><title>Fixed Feed</title><item><title>Fixed episode</title><enclosure url="https://fixture.example.test/episode.mkv" type="video/x-matroska" length="1000"/></item></channel></rss>' });
  });
  await page.goto("/#/sources");
  const row = page.locator("article.source-row");
  await row.getByRole("button", { name: "检查连接", exact: true }).click();
  await expect.poll(() => releases.length).toBe(1);
  await row.getByRole("button", { name: "停用", exact: true }).click();
  await expect(row.getByRole("button", { name: "启用", exact: true })).toBeVisible();
  releases[0]();
  await expect(row.getByRole("button", { name: "检查连接", exact: true })).toBeEnabled();
  await expect(row).toContainText("上次通过");
  expect((await readSources(page))[0]).toMatchObject({ id: "my:slow", enabled: false, url: oldUrl, lastHealth: { ok: true } });

  await row.getByRole("button", { name: "检查连接", exact: true }).click();
  await expect.poll(() => releases.length).toBe(2);
  await row.getByRole("button", { name: "编辑", exact: true }).click();
  await row.getByRole("textbox", { name: "名称", exact: true }).fill("改名后的订阅");
  const newUrl = "https://new.fixture.example.test/rss.xml";
  await row.getByRole("textbox", { name: "来源地址", exact: true }).fill(newUrl);
  await row.getByRole("button", { name: "保存配置", exact: true }).click();
  await expect(row.getByRole("heading", { name: "改名后的订阅", exact: true })).toBeVisible();
  releases[1]();
  await expect(row.getByRole("button", { name: "检查连接", exact: true })).toBeEnabled();
  await expect(row).toContainText("未检测");
  const stored = (await readSources(page))[0];
  expect(stored).toMatchObject({ id: "my:slow", name: "改名后的订阅", enabled: false, url: newUrl });
  expect(stored.lastHealth).toBeUndefined();
});
