import { test, expect, openHome, animeTitle } from "./fixtures";
import type { Page } from "@playwright/test";
import { bangumiDetailsFixture } from "../../src/tests/fixtures/bangumi";

async function expectNoHorizontalOverflow(page: Page): Promise<void> {
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(1);
}

for (const viewport of [{ width: 390, height: 844 }, { width: 844, height: 390 }, { width: 914, height: 411 }, { width: 320, height: 640 }]) {
  test(`phone navigation keeps all tools reachable at ${viewport.width} × ${viewport.height}`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await openHome(page);
    const navigation = page.getByRole("navigation", { name: "手机主导航", exact: true });
    await expect(navigation).toBeVisible();
    await expect(page.locator(".anime-sidebar")).toBeHidden();
    await expectNoHorizontalOverflow(page);
    const more = navigation.getByRole("button", { name: "更多", exact: true });
    await more.click();
    const tools = page.getByRole("dialog", { name: "我的工具", exact: true });
    await expect(tools).toBeVisible();
    await expect(tools.getByRole("link")).toHaveCount(8);
    await expect(tools.getByRole("link", { name: "漫画阅读", exact: true })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(tools).toBeHidden();
    await expect(more).toBeFocused();
    await more.click();
    await tools.getByRole("link", { name: "追更中心", exact: true }).click();
    await expect(page.getByRole("heading", { name: "追更中心", exact: true })).toBeVisible();
    await expect(tools).toBeHidden();
    await expectNoHorizontalOverflow(page);
    await more.click();
    await tools.getByRole("link", { name: "来源管理", exact: true }).click();
    await expect(page).toHaveURL(/#\/sources$/);
    await expect(tools).toBeHidden();
    await expectNoHorizontalOverflow(page);
    await navigation.getByRole("link", { name: "找资源", exact: true }).click();
    await expect(page.getByRole("heading", { name: "找资源，先选对作品。", exact: true })).toBeVisible();
    await expectNoHorizontalOverflow(page);
    await navigation.getByRole("link", { name: "下载", exact: true }).click();
    await expect(page.getByRole("heading", { name: "下载中心", exact: true })).toBeVisible();
    await expectNoHorizontalOverflow(page);
    await more.click();
    await tools.getByRole("link", { name: "设置与数据迁移", exact: true }).click();
    await expect(page).toHaveURL(/#\/settings$/);
    await expectNoHorizontalOverflow(page);
    await page.getByRole("button", { name: "保存设置", exact: true }).scrollIntoViewIfNeeded();
    const savebar = await page.locator(".settings-savebar").boundingBox();
    const navbox = await navigation.boundingBox();
    expect(savebar).not.toBeNull(); expect(navbox).not.toBeNull();
    expect(savebar!.y + savebar!.height).toBeLessThanOrEqual(navbox!.y);
  });
}

test("phone global search and real result links stay usable without losing the desktop layout", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openHome(page);
  await page.getByRole("textbox", { name: "全局搜索作品", exact: true }).fill(animeTitle);
  await page.getByRole("textbox", { name: "全局搜索作品", exact: true }).press("Enter");
  await expect(page.locator(".poster-results-grid .subject-name")).toHaveText(animeTitle);
  await expectNoHorizontalOverflow(page);
  await page.locator(".poster-results-grid .subject-name").click();
  await expect(page.getByRole("heading", { name: animeTitle, exact: true })).toBeVisible();
  await expectNoHorizontalOverflow(page);
  await page.setViewportSize({ width: 1440, height: 1000 });
  await expect(page.getByRole("navigation", { name: "手机主导航", exact: true })).toBeHidden();
  await expect(page.locator(".anime-sidebar")).toBeVisible();
  await expectNoHorizontalOverflow(page);
});

test("a long work title leaves resource, collection and tracking controls reachable on a narrow phone", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  const title = "寻找失落的灯塔以及所有仍留在旧码头的故事";
  const summary = "远行的船只在薄雾中靠岸。\n\n" + "港边的人还在等一个没有被写完的故事。".repeat(26);
  await page.route("https://api.bgm.tv/v0/subjects/12345", (route) => route.fulfill({
    json: { ...bangumiDetailsFixture, name: title, name_cn: title, summary },
  }));
  await page.goto("/#/media/bangumi%3A12345");
  const route = page.url();
  const hero = page.locator(".subject-hero");
  const heading = hero.getByRole("heading", { name: title, exact: true });
  const resources = hero.getByRole("button", { name: /^查找资源/ });
  const save = hero.getByRole("button", { name: /收藏作品/ });
  const status = hero.getByRole("combobox", { name: "追番状态", exact: true });
  const topbar = page.locator(".anime-topbar");
  const navigation = page.getByRole("navigation", { name: "手机主导航", exact: true });

  async function expectUncoveredControl(control: typeof heading): Promise<void> {
    await expect(control).toBeInViewport({ ratio: 1 });
    const item = (await control.boundingBox())!;
    const top = (await topbar.boundingBox())!;
    const bottom = (await navigation.boundingBox())!;
    expect(item.y).toBeGreaterThanOrEqual(top.y + top.height - 1);
    expect(item.y + item.height).toBeLessThanOrEqual(bottom.y + 1);
  }
  await expect(heading).toBeVisible();
  for (const control of [heading, resources, save, status]) await expectUncoveredControl(control);
  await expectNoHorizontalOverflow(page);

  await save.click();
  await expect(hero.getByRole("button", { name: /已收藏/ })).toBeVisible();
  await status.selectOption("watching");
  await expect(status).toHaveValue("watching");
  await expect(page).toHaveURL(route);

  const jumpNav = page.getByRole("navigation", { name: "作品分区", exact: true });
  const overview = page.locator(".subject-story");
  const overviewHeading = page.getByRole("heading", { name: "关于这部作品", exact: true });
  const expectUncoveredHeading = async (destination: typeof heading): Promise<void> => {
    await expect(destination).toBeFocused();
    await expect.poll(async () => {
      const bounds = (await destination.boundingBox())!;
      const header = (await topbar.boundingBox())!;
      return bounds.y - (header.y + header.height);
    }).toBeGreaterThanOrEqual(0);
    await expect(destination).toBeInViewport({ ratio: 1 });
    await expect(page).toHaveURL(route);
  };
  await jumpNav.getByRole("button", { name: "简介", exact: true }).press("Enter");
  await expectUncoveredHeading(overviewHeading);
  await expect(overview.getByText(summary, { exact: true })).toBeVisible();
  await expect(page.getByText(summary, { exact: true })).toHaveCount(1);
  await overview.getByRole("button", { name: "返回作品页首", exact: true }).press("Enter");
  await expectUncoveredHeading(heading);

  await resources.press("Enter");
  const panel = page.getByRole("region", { name: "作品资源", exact: true });
  await expectUncoveredHeading(panel.getByRole("heading", { name: "查找资源", exact: true }));
  await panel.getByRole("button", { name: "返回作品页首", exact: true }).press("Enter");
  await expectUncoveredHeading(heading);
  await expect(status).toHaveValue("watching");
  await expectNoHorizontalOverflow(page);

  await page.setViewportSize({ width: 844, height: 390 });
  await page.evaluate(() => window.scrollTo({ top: 0, behavior: "instant" }));
  for (const control of [heading, resources, status]) await expectUncoveredControl(control);
  await expectNoHorizontalOverflow(page);
});

test("a compact desktop window keeps labeled navigation and settings usable with the tools expanded", async ({ page }) => {
  await page.setViewportSize({ width: 760, height: 540 });
  await openHome(page);
  const sidebar = page.locator(".anime-sidebar");
  const mainNavigation = page.getByRole("navigation", { name: "主导航", exact: true });
  await expect(mainNavigation.getByRole("link", { name: "发现", exact: true })).toHaveAttribute("aria-current", "page");
  await expect(mainNavigation.getByRole("link", { name: "我的收藏", exact: true })).toBeInViewport();
  await expect(page.getByRole("navigation", { name: "手机主导航", exact: true })).toBeHidden();

  const more = sidebar.getByRole("button", { name: /更多工具/ });
  await more.click();
  await expect(more).toHaveAttribute("aria-expanded", "true");
  const tools = sidebar.getByRole("navigation", { name: "更多工具", exact: true });
  const lastTool = tools.getByRole("link", { name: "Galgame 工具", exact: true });
  await lastTool.scrollIntoViewIfNeeded();
  await expect(lastTool).toBeInViewport({ ratio: 1 });
  const settings = sidebar.getByRole("link", { name: /^设置/ });
  await expect(settings).toBeInViewport({ ratio: 1 });
  await settings.click();
  await expect(page).toHaveURL(/#\/settings$/);
  await expectNoHorizontalOverflow(page);
});

test("the mobile tools dialog closes when returning to desktop or reselecting the current page", async ({ page }) => {
  await page.setViewportSize({ width: 884, height: 390 });
  await openHome(page);
  const navigation = page.getByRole("navigation", { name: "手机主导航", exact: true });
  const more = navigation.getByRole("button", { name: "更多", exact: true });
  const tools = page.getByRole("dialog", { name: "我的工具", exact: true });

  await more.click();
  await expect(tools).toBeVisible();
  await page.setViewportSize({ width: 884, height: 768 });
  await expect(tools).toBeHidden();
  const desktop = page.getByRole("navigation", { name: "主导航", exact: true });
  await desktop.getByRole("link", { name: "下载", exact: true }).click();
  await expect(page).toHaveURL(/#\/downloads$/);

  await page.setViewportSize({ width: 390, height: 844 });
  await more.click();
  const settings = tools.getByRole("link", { name: "设置与数据迁移", exact: true });
  await settings.click();
  await expect(page).toHaveURL(/#\/settings$/);
  await expect(tools).toBeHidden();
  await more.click();
  await settings.click();
  await expect(tools).toBeHidden();
  await expect(more).toBeFocused();
  await expectNoHorizontalOverflow(page);
});

test.describe("global navigation accessibility", () => {
  test.use({ hasTouch: true });

  test("keyboard users can skip the navigation and touch users can submit global search", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await openHome(page);
    const originalUrl = page.url();
    await page.keyboard.press("Tab");
    const skip = page.getByRole("link", { name: "跳到正文", exact: true });
    await expect(skip).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page.locator("#main-content")).toBeFocused();
    await expect(page).toHaveURL(originalUrl);
    await page.getByRole("textbox", { name: "全局搜索作品", exact: true }).fill(animeTitle);
    await page.getByRole("button", { name: "搜索作品", exact: true }).tap();
    await expect(page.locator(".poster-results-grid .subject-name")).toHaveText(animeTitle);
    await expectNoHorizontalOverflow(page);
  });
});

test("settings section jumps preserve edits and keep the save controls usable on a narrow phone", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  const original = "D:\\ACGN-E2E\\Library";
  const incoming = "D:\\ACGN-E2E\\Incoming";
  const edited = "D:\\ACGN-E2E\\Library-New";
  const settingsKey = "acgn-hub.settings.v1";
  await page.addInitScript(({ key, libraryDirectory, incomingDirectory }) => {
    if (localStorage.getItem(key) !== null) return;
    localStorage.setItem(key, JSON.stringify({
      incomingDirectory, libraryDirectory,
      obsidianEbookDirectory: "D:\\ACGN-E2E\\Books",
      backupDirectory: "D:\\ACGN-E2E\\Backups",
    }));
  }, { key: settingsKey, libraryDirectory: original, incomingDirectory: incoming });
  await page.goto("/#/settings");
  const originalUrl = page.url();
  const sections = page.getByRole("navigation", { name: "设置分区", exact: true });
  const directory = page.getByRole("textbox", { name: /^作品库目录/ });
  const savebar = page.locator(".settings-savebar");
  const save = savebar.getByRole("button", { name: "保存设置", exact: true });
  const restore = savebar.getByRole("button", { name: "恢复已保存", exact: true });

  await expect(directory).toHaveValue(original);
  await directory.fill(edited);
  await expect(savebar.getByRole("status")).toContainText("未保存");
  await sections.getByRole("button", { name: "本地资料", exact: true }).press("Enter");
  const dataHeading = page.getByRole("heading", { name: "本地资料", exact: true });
  await expect(dataHeading).toBeFocused();
  await expect(dataHeading).toBeInViewport();
  await expect.poll(async () => {
    const bounds = await dataHeading.boundingBox();
    const navigationBounds = await sections.boundingBox();
    return bounds!.y - (navigationBounds!.y + navigationBounds!.height);
  }).toBeGreaterThanOrEqual(0);
  await expect(page).toHaveURL(originalUrl);
  await expect(savebar.getByRole("status")).toContainText("未保存");
  await expect(save).toBeEnabled();
  const saveBounds = await save.boundingBox();
  const restoreBounds = await restore.boundingBox();
  const bottomNav = await page.getByRole("navigation", { name: "手机主导航", exact: true }).boundingBox();
  expect(saveBounds).not.toBeNull();
  expect(restoreBounds).not.toBeNull();
  expect(bottomNav).not.toBeNull();
  expect(Math.abs(saveBounds!.y - restoreBounds!.y)).toBeLessThanOrEqual(1);
  expect(restoreBounds!.x + restoreBounds!.width).toBeLessThanOrEqual(saveBounds!.x);
  expect(saveBounds!.y + saveBounds!.height).toBeLessThanOrEqual(bottomNav!.y);
  await expectNoHorizontalOverflow(page);

  await sections.getByRole("button", { name: "保存位置", exact: true }).click();
  await expect(page.getByRole("heading", { name: "保存位置", exact: true })).toBeFocused();
  await expect(directory).toHaveValue(edited);
  await directory.fill(incoming);
  await save.click();
  await expect(page.getByRole("alert")).toContainText("待整理目录和作品库目录需要分别设置");
  await expect(directory).toBeFocused();
  expect(await page.evaluate((key) => JSON.parse(localStorage.getItem(key)!).libraryDirectory, settingsKey)).toBe(original);
  await restore.click();
  await expect(directory).toHaveValue(original);
  await expect(savebar.getByRole("status")).toContainText("已恢复已保存");

  await sections.getByRole("button", { name: "下载调度", exact: true }).click();
  const concurrency = page.getByRole("spinbutton", { name: "最大并发任务数", exact: true });
  await concurrency.fill("99");
  await save.click();
  await expect(concurrency).toBeFocused();
  await expect(concurrency).toHaveAttribute("aria-invalid", "true");
  await expect(page.getByRole("alert")).toContainText("请输入 1 到 20 之间的整数");
  await restore.click();
  await expect(concurrency).toHaveValue("3");

  await sections.getByRole("button", { name: "保存位置", exact: true }).click();
  await directory.fill(edited);
  await save.click();
  await expect(savebar.getByRole("status")).toContainText("设置已保存");
  await page.reload();
  await expect(directory).toHaveValue(edited);
  await expect(page).toHaveURL(originalUrl);
  await expectNoHorizontalOverflow(page);
});
