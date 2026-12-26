import type { Page } from "@playwright/test";
import { test, expect, openHome, animeTitle, mangaSourceFixtures } from "./fixtures";

async function checkWidth(page: Page) {
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
}

test("发现页共用分类、真实追番进度和可切换的封面主题", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openHome(page);
  await expect(page.locator(".continue-section")).toHaveCount(0);
  await expect(page.locator(".discover-kind-switch button[aria-pressed=true]")).toHaveText("动画");
  await page.getByRole("button", { name: "切换到当季番剧 2", exact: true }).click();
  await expect(page.locator(".spotlight-copy h2")).toHaveText("当季番剧 2");
  await page.getByRole("button", { name: "切换到" + animeTitle, exact: true }).click();
  await page.locator(".spotlight-wish").click();
  await expect(page.locator(".spotlight-wish")).toHaveAttribute("aria-pressed", "true");
  await page.locator(".spotlight-poster").click();
  await expect(page.locator(".subject-hero h1")).toHaveText(animeTitle);
  await expect(page.locator(".related-media .subject-name")).toHaveCount(6);
  await expect(page.locator(".related-media")).not.toContainText(animeTitle);
  await page.getByRole("button", { name: "切换到浅色", exact: true }).click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  await page.getByRole("button", { name: /标记下一集/ }).click();
  await expect(page.locator(".subject-tracking")).toContainText("已看 1");
  await page.getByRole("button", { name: "返回上一页" }).click();
  await expect(page.locator(".continue-preview")).toContainText("已看 1");
  await page.reload();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  await expect(page.locator(".spotlight-primary")).toHaveText("查看详情");
  await expect(page.locator(".spotlight-primary")).toHaveAttribute("href", /#\/media\/bangumi%3A12345/);
  await expect(page.locator(".continue-preview")).toHaveAttribute("href", /#\/media\/bangumi%3A12345/);
  await expect(page.locator(".discovery-page a[href*='/watch/']")).toHaveCount(0);
  await page.getByRole("button", { name: "放送表", exact: true }).click();
  await expect(page.locator("#anime-schedule-title")).toBeFocused();
  await checkWidth(page);
});

test("动画选集与播放器使用同一进度，支持长篇定位及尚未放送的剧集", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 780 });
  await page.route("https://m3u8.girigirilove.com/api.php/Vod/get_list?**", (r) => r.fulfill({ json: { code: 1, info: { rows: [] } } }));
  await page.route("https://api.bgm.tv/v0/episodes?**", (r) => {
    const data = Array.from({ length: 26 }, (_, i) => ({
      id: 8801 + i, type: 0, subject_id: 12345, ep: i + 1, sort: i + 1,
      name: "旅途 " + (i + 1), name_cn: "旅途 " + (i + 1), airdate: i === 25 ? "2999-01-01" : "2024-01-01",
    }));
    return r.fulfill({ json: { data, total: data.length, limit: 100, offset: 0 } });
  });
  await page.goto("/#/media/bangumi%3A12345");
  const grid = page.getByRole("navigation", { name: "快速选集" });
  await expect(grid.locator(".episode-tile")).toHaveCount(12);
  await expect(grid.locator('[aria-current="step"]')).toHaveText("01");
  await expect(page.locator(".book-directory")).toHaveCount(0);
  await page.getByRole("button", { name: "剧集与进度" }).click();
  await page.getByRole("button", { name: "第 1 集已看", exact: true }).click();
  await expect(page.locator(".subject-watch-link")).toContainText("第 02 集");
  const filter = page.getByRole("searchbox", { name: "搜索集数或标题" });
  await filter.fill("第２５集");
  await expect(page.locator(".episode-list li")).toHaveCount(1);
  await expect(page.locator(".episode-list")).toContainText("旅途 25");
  await page.getByRole("button", { name: "收起列表" }).click();
  await expect(grid.locator('[aria-current="step"]')).toHaveText("02");
  const nav = page.getByRole("navigation", { name: "剧集分页" });
  await nav.getByRole("button", { name: "下一页" }).click();
  await nav.getByRole("button", { name: "下一页" }).click();
  await expect(grid.getByRole("button", { name: /待放送/ })).toBeDisabled();
  await checkWidth(page);
  await grid.getByRole("link", { name: "播放第 25 集", exact: true }).click();
  await expect(page).toHaveURL(/watch\/bangumi%3A12345\?episode=8825/);
  await expect(page.locator(".watch-episode[aria-current=true]")).toContainText("旅途 25");
});

test("手机漫画详情按精确话数筛选，保留目录和来源之间的导航", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  const title = mangaSourceFixtures.mangabz.title;
  await page.goto("/#/resources?type=manga&provider=mangabz");
  await page.getByRole("searchbox").fill(title);
  await page.getByRole("button", { name: "启用此来源并搜索", exact: true }).click();
  await page.getByRole("button", { name: "选择 " + title + " 并查看资源", exact: true }).click();
  await expect(page.getByRole("heading", { name: "章节目录" })).toBeVisible();
  await expect(page.locator(".subject-episodes")).toHaveCount(0);
  const search = page.getByRole("searchbox", { name: "筛选资源" });
  await expect(page.locator(".subject-resource-item")).toHaveCount(40);
  const manual = page.locator(".resource-manual-entry");
  const isAfterDirectory = await manual.evaluate((entry) =>
    entry.getBoundingClientRect().top >= document.querySelector(".directory-list")!.getBoundingClientRect().bottom);
  expect(isAfterDirectory).toBe(true);
  await search.fill("１");
  await expect(page.locator(".subject-resource-item")).toHaveCount(1);
  await expect(page.locator(".subject-resource-item")).toContainText("第1話");
  await page.getByRole("button", { name: "来源与检索" }).click();
  await expect(page.getByRole("heading", { name: "来源与检索" })).toBeFocused();
  await page.getByRole("button", { name: "返回目录", exact: true }).click();
  await expect(page.locator("#subject-resources-title")).toBeFocused();
  await expect(search).toHaveValue("１");
  await search.fill("");
  await page.getByRole("button", { name: "正序", exact: true }).click();
  await expect(page.locator(".subject-resource-item").first()).toContainText("第45話");
  await checkWidth(page);
  await page.getByRole("button", { name: "下一页目录", exact: true }).click();
  await expect(page.locator(".subject-resource-item")).toHaveCount(5);
  await expect(page.locator("#subject-resources-title")).toBeFocused();
});

test("小说选择格式和插图只改变可见卷，下载前预览不混入隐藏版本", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript(() => {
    const mediaId = "demo:book";
    localStorage.setItem("acgn-hub.media-library.v1", JSON.stringify([{
      id: mediaId, title: "海风", aliases: [], type: "novel", externalIds: [], metadata: { authorName: "测试作者" },
    }]));
    localStorage.setItem("acgn-hub.resources.v1", JSON.stringify(["EPUB", "TXT", "EPUB"].map((format, i) => ({
      mediaId, format, volume: i + 1, sourceId: "manual", sourceItemId: "test", id: "v" + i, protocol: "http",
      title: "海风 · 第" + (i + 1) + "卷", targetUrl: "https://example.test/book" + i, createdAt: "2026-01-01",
      metadata: { volumeTitle: "第" + (i + 1) + "卷", seriesTitle: "海风", imageCount: i === 0 ? 9 : 0 },
    }))));
  });
  await page.goto("/#/media/demo%3Abook");
  const directory = page.locator(".book-directory");
  await expect(directory.getByRole("heading", { name: "卷册目录" })).toBeVisible();
  await expect(page.locator(".book-credit")).toHaveText("测试作者");
  await expect(page.locator(".episode-grid")).toHaveCount(0);
  await directory.getByRole("button", { name: "TXT", exact: true }).click();
  await expect(directory.locator(".subject-resource-item")).toHaveCount(1);
  await directory.getByRole("checkbox", { name: "全选", exact: true }).check();
  await directory.getByRole("button", { name: "EPUB", exact: true }).click();
  await expect(directory.locator(".subject-resource-item")).toHaveCount(2);
  await directory.getByRole("button", { name: "带插图", exact: true }).click();
  await expect(directory.locator(".subject-resource-item")).toHaveCount(1);
  await expect(directory.locator(".subject-resource-item")).toContainText("9 张插图");
  await directory.getByRole("button", { name: "下载前预览", exact: true }).click();
  const preview = page.getByRole("dialog", { name: "下载前预览" });
  await expect(preview).toContainText("第1卷");
  await expect(preview).not.toContainText("第2卷");
  await expect(preview).not.toContainText("第3卷");
  await page.keyboard.press("Escape");
  await checkWidth(page);
});
