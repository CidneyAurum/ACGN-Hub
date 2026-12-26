import type { Page } from "@playwright/test";
import { test, expect } from "./fixtures";

async function openCatalogue(page: Page) {
  await page.addInitScript(() => {
    localStorage.setItem("acgn-hub.source-configs.v1", JSON.stringify([
      { type: "komiic", name: "Komiic", url: "https://komiic.com" },
      { type: "copymanga", name: "热辣漫画", url: "https://api.2024manga.com" },
    ].map((c) => ({ ...c, id: "fixture:" + c.type, enabled: true, createdAt: "2026-01-01", updatedAt: "2026-01-01" }))));
  });
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAFAgH/q842AAAAAElFTkSuQmCC", "base64");
  const title = "久保同學不放過我";
  await page.route("https://komiic.com/api/query", (route) => {
    const { operationName, variables } = route.request().postDataJSON();
    const data = {
      searchComicAndAuthorQuery: { searchComicsAndAuthors: { comics: [{ id: "1213", title, authors: [{ name: "作者甲" }] }] } },
      comicByIds: { comicByIds: [{ title }] },
      chapterByComicId: { chaptersByComicId: [{ id: "1", serial: "01", type: "chapter" }, { id: "2", serial: "1", type: "book" }, { id: "3", serial: "02", type: "chapter" }] },
      imagesByChapterId: { imagesByChapterId: [1, 2, 3].map((p) => ({ kid: variables.chapterId + "-" + p })) },
    }[operationName as string];
    return route.fulfill({ json: { data } });
  });
  const requests: string[] = [];
  await page.route("https://komiic.com/api/image/**", (route) => {
    requests.push(route.request().url());
    return route.fulfill({ contentType: "image/png", body: png });
  });
  await page.route("https://api.2024manga.com/**", (route) => {
    const path = new URL(route.request().url()).pathname;
    const comic = { name: title, path_word: "kubo" };
    const results = path.includes("/search/comic") ? { list: [comic] }
      : path.includes("/comic2/") ? { comic, groups: { default: { path_word: "default" } } }
      : path.endsWith("/chapters") ? { total: 1, list: [{ uuid: "one", name: "第1话", index: 1 }] }
      : { comic, chapter: { name: "第1话", contents: [1, 2, 3].map((page) => ({ url: "https://img.example.test/" + page + ".png" })) } };
    return route.fulfill({ json: { code: 200, results } });
  });
  await page.route("https://img.example.test/**", (route) => route.fulfill({ contentType: "image/png", body: png }));
  await page.goto("/#/comics");
  await expect(page.locator('select[aria-label="漫画来源"] option')).toHaveCount(3);
  await page.getByRole("searchbox", { name: "搜索漫画" }).fill("久保同学");
  await page.getByRole("button", { name: "搜索漫画" }).click();
  await page.getByRole("button", { name: /久保同學不放過我 作者甲/ }).click();
  await expect(page.locator(".chapter-list")).toBeVisible();
  return requests;
}

test("漫画聚合搜索、同页对比、在线续读与不同版本的私人笔记", async ({ page }) => {
  const requests = await openCatalogue(page);
  await page.getByRole("button", { name: "第01话", exact: true }).click();
  const reader = page.getByRole("dialog", { name: "在线漫画阅读器" });
  await expect(reader.locator("main img")).toHaveAttribute("alt", "第01话 第 1 页");
  await reader.getByRole("button", { name: "下一页" }).click();
  await expect(reader.locator("main img")).toHaveAttribute("alt", "第01话 第 2 页");
  expect(requests.map((r) => r.split("/").pop())).toEqual(["1-1", "1-2"]);
  await reader.getByLabel("画面增强").selectOption("高对比");
  await reader.getByRole("button", { name: "收藏此版" }).click();
  await reader.getByRole("button", { name: "私人笔记" }).click();
  await page.getByLabel("感想").fill("第二页的小字");
  await page.getByRole("button", { name: "保存笔记" }).click();
  await reader.getByRole("button", { name: /画质对比/ }).click();
  const compare = page.getByRole("dialog", { name: "画质对比与换源" });
  await compare.getByLabel("对比页").fill("1");
  await compare.getByRole("button", { name: "联网比较并测速" }).click();
  await expect(compare.locator(".zoom img")).toHaveCount(2);
  const left = compare.getByLabel("左侧来源"), right = compare.getByLabel("右侧来源");
  await left.selectOption({ label: "Komiic" });
  await expect(right).toHaveValue("fixture:copymanga");
  await right.selectOption({ label: "Komiic" });
  await expect(left).toHaveValue("fixture:copymanga");
  await compare.locator("article").filter({ hasText: "热辣漫画" }).getByRole("button", { name: "选用此源" }).click();
  await expect(compare.getByLabel("起始页")).toHaveValue("2");
  await compare.getByRole("button", { name: "确认换源" }).click();
  await expect(reader.locator("main img")).toHaveAttribute("alt", "第1话 第 2 页");
  await reader.getByRole("button", { name: "私人笔记" }).click();
  await expect(page.getByLabel("感想")).toHaveValue("");
  await page.getByRole("button", { name: "关闭", exact: true }).click();
  await reader.getByRole("button", { name: "返回" }).click();
  await page.reload();
  await page.getByRole("button", { name: /Komiic · 第01话 · 第 2 页/ }).click();
  await expect(reader.locator("main img")).toHaveAttribute("alt", "第01话 第 2 页");
  await expect(reader.getByLabel("画面增强")).toHaveValue("高对比");
  await reader.getByRole("button", { name: "下一章" }).click();
  await expect(reader.locator("main img")).toHaveAttribute("alt", "第02话 第 1 页");
  await reader.getByRole("button", { name: "返回" }).click();
  await page.getByRole("button", { name: "私人笔记" }).click();
  await expect(page.getByText("第二页的小字")).toBeVisible();
  expect(await page.evaluate(() => localStorage.getItem("acgn-hub.comic-reader.v1"))).not.toContain("api/image");
  await page.getByText("第二页的小字").click();
  await page.getByRole("button", { name: "删除", exact: true }).click();
  await page.getByRole("button", { name: "确认删除这条笔记" }).click();
  await expect(page.getByText("没有匹配的笔记。")).toBeVisible();
});

test("漫画书架能直接启用来源，备份合并保留本地记录", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/#/comics");
  const hub = page.locator(".comic-hub");
  await hub.getByRole("button", { name: "启用 Komiic", exact: true }).click();
  await expect(hub.locator('select[aria-label="漫画来源"] option')).toHaveCount(2);
  await hub.getByRole("button", { name: "私人笔记" }).click();
  const note = { edition: "fixture", title: "海风", chapterId: "first", chapter: "第1话", page: 3,
    body: "保留本地内容", tags: "海", status: "在读", rating: 9, updated: new Date().toISOString() };
  const backup = (body: string) => ({ name: "comic.json", mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify({ version: 1, notes: [{ ...note, body }], history: [],
      favorites: [], mode: "balanced", includeDex: false, filter: "原图" })) });
  await hub.locator('input[type=file]').setInputFiles(backup(note.body));
  await expect(hub.getByText(note.body)).toBeVisible();
  await hub.locator('input[type=file]').setInputFiles(backup("来自另一个备份"));
  await expect(hub.getByText(note.body)).toBeVisible();
  await expect(hub.getByText("来自另一个备份")).toHaveCount(0);
  const saving = page.waitForEvent("download");
  await hub.getByRole("button", { name: "导出 Markdown" }).click();
  expect((await saving).suggestedFilename()).toMatch(/\.md$/);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
});

test("漫画目录能按卷话筛选、反转顺序和找到指定话数", async ({ page }) => {
  await openCatalogue(page);
  const list = page.locator(".chapter-list button");
  await page.getByRole("button", { name: "单行本" }).click();
  await expect(list).toHaveText(["第1卷"]);
  await page.getByRole("button", { name: "分话" }).click();
  await expect(list).toHaveText(["第01话", "第02话"]);
  await page.getByRole("button", { name: "正序" }).click();
  await expect(list).toHaveText(["第02话", "第01话"]);
  await page.getByLabel("筛选漫画章节").fill("01");
  await expect(list).toHaveText(["第01话"]);
  await page.getByRole("button", { name: "返回搜索结果" }).click();
  await expect(page.getByRole("region", { name: "漫画搜索结果" })).toBeVisible();
});

test("横竖屏漫画阅读保留画面、选章、进度条和沉浸模式", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await openCatalogue(page);
  await page.getByRole("button", { name: "开始阅读" }).click();
  const reader = page.locator(".online-comic");
  const canvas = reader.locator("main"), img = canvas.locator("img");
  await expect(img).toHaveAttribute("alt", "第01话 第 1 页");
  for (const viewport of [{ width: 320, height: 640 }, { width: 844, height: 390 }, { width: 390, height: 844 }]) {
    await page.setViewportSize(viewport);
    expect(await reader.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
    await expect(reader.getByLabel("在线章节")).toBeInViewport();
    await expect(reader.getByLabel("漫画阅读进度")).toBeInViewport();
    await expect(reader.getByRole("button", { name: "私人笔记" })).toBeInViewport();
    const before = (await canvas.boundingBox())!.height;
    await canvas.click();
    await expect(reader.getByLabel("显示工具栏")).toBeVisible();
    expect((await canvas.boundingBox())!.height).toBeGreaterThan(before);
    await page.keyboard.press("Escape");
    await expect(reader.getByLabel("阅读设置", { exact: true })).toBeVisible();
  }
  await reader.getByLabel("阅读设置", { exact: true }).click();
  await reader.getByLabel("翻页方向").selectOption({ label: "从右到左" });
  await page.keyboard.press("Escape");
  await canvas.click({ position: { x: 32, y: 145 } });
  await expect(img).toHaveAttribute("alt", "第01话 第 2 页");
  const progress = reader.getByLabel("漫画阅读进度");
  await progress.press("End");
  await expect(img).toHaveAttribute("alt", "第01话 第 3 页");
  await canvas.dispatchEvent("touchstart", { touches: [{ identifier: 0, clientX: 250, clientY: 140 }] });
  await canvas.dispatchEvent("touchend", { changedTouches: [{ identifier: 0, clientX: 150, clientY: 420 }] });
  await expect(img).toHaveAttribute("alt", "第01话 第 3 页");
  await reader.getByRole("button", { name: /画质对比/ }).click();
  const compare = page.locator(".compare");
  await compare.getByLabel("对比页").fill("1");
  await compare.getByRole("button", { name: "联网比较并测速" }).click();
  await expect(compare.locator(".zoom img")).toHaveCount(2);
  await compare.getByRole("button", { name: "看样图" }).click();
  await expect(compare.locator(".zoom")).toBeInViewport();
  expect(await compare.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
});
