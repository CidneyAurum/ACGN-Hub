import type { Page } from "@playwright/test";
import { test, expect } from "./fixtures";

// Return a real 503 Response without the browser logging a network failure for the test fixture.
async function unavailableOnce(page: Page, url: string) {
  await page.evaluate((target) => {
    const original = window.fetch;
    window.fetch = (input, init) => {
      if (String(input) !== target) return original(input, init);
      window.fetch = original;
      return Promise.resolve(new Response(null, { status: 503 }));
    };
  }, url);
}

async function openCatalogue(page: Page, options: { defaultMode?: boolean; pages?: number } = {}) {
  // Keep the existing one-page request and retry contracts covered explicitly.
  await page.addInitScript((useDefault) => {
    if (!useDefault && !localStorage.getItem("acgn-hub.comic-reader.v1")) {
      localStorage.setItem("acgn-hub.comic-reader.v1", JSON.stringify({
        version: 1, notes: [], favorites: [], history: [], filter: "原图", mode: "balanced", includeDex: false, readingMode: "single",
      }));
    }
    localStorage.setItem("acgn-hub.source-configs.v1", JSON.stringify([
      { type: "komiic", name: "Komiic", url: "https://komiic.com" },
      { type: "copymanga", name: "热辣漫画", url: "https://api.2024manga.com" },
    ].map((c) => ({ ...c, id: "fixture:" + c.type, enabled: true, createdAt: "2026-01-01", updatedAt: "2026-01-01" }))));
  }, !!options.defaultMode);
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAFAgH/q842AAAAAElFTkSuQmCC", "base64");
  const title = "久保同學不放過我";
  await page.route("https://komiic.com/api/query", (route) => {
    const { operationName, variables } = route.request().postDataJSON();
    const data = {
      searchComicAndAuthorQuery: { searchComicsAndAuthors: { comics: [{ id: "1213", title, authors: [{ name: "作者甲" }] }] } },
      comicByIds: { comicByIds: [{ title }] },
      chapterByComicId: { chaptersByComicId: [{ id: "1", serial: "01", type: "chapter" }, { id: "2", serial: "1", type: "book" }, { id: "3", serial: "02", type: "chapter" }] },
      imagesByChapterId: { imagesByChapterId: Array.from({ length: options.pages ?? 3 }, (_, index) => ({ kid: variables.chapterId + "-" + (index + 1) })) },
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

test("切换笔记范围时保留其他草稿，关闭前可回到编辑", async ({ page }) => {
  await openCatalogue(page);
  await page.getByRole("button", { name: "开始阅读" }).click();
  const reader = page.locator(".online-comic");
  await expect(reader.locator("main img")).toBeVisible();
  await reader.getByRole("button", { name: "私人笔记" }).click();
  const editor = page.locator(".comic-notes");
  await editor.getByLabel("感想").fill("页笔记草稿");
  await editor.getByRole("button", { name: "作品", exact: true }).click();
  await editor.getByLabel("感想").fill("作品已保存");
  await editor.getByRole("button", { name: "保存笔记" }).click();
  await expect(editor).toBeVisible({ timeout: 1600 });
  await expect(editor.getByLabel("感想")).toHaveValue("页笔记草稿");
  await page.keyboard.press("Escape");
  await editor.getByRole("button", { name: "继续编辑" }).click();
  await expect(editor.getByLabel("感想")).toHaveValue("页笔记草稿");
  await editor.getByRole("button", { name: "保存笔记" }).click();
  await expect(editor).toBeHidden();
  const notes = await page.evaluate(() => JSON.parse(localStorage.getItem("acgn-hub.comic-reader.v1")!).notes);
  expect(notes.map((n: { body: string }) => n.body)).toEqual(["页笔记草稿", "作品已保存"]);
});

test("阅读偏好在重开后保留，清空跳页框不会回到第一页", async ({ page }) => {
  await openCatalogue(page);
  await page.getByRole("button", { name: "开始阅读" }).click();
  const reader = page.locator(".online-comic");
  await reader.getByRole("button", { name: "下一页" }).click();
  const img = reader.locator("main img");
  await expect(img).toHaveAttribute("alt", "第01话 第 2 页");
  await reader.getByLabel("在线页码").fill("");
  await reader.getByLabel("在线页码").press("Enter");
  await expect(reader.getByLabel("在线页码")).toHaveValue("2");
  await reader.getByLabel("阅读设置", { exact: true }).click();
  await reader.getByLabel("画面大小").selectOption({ label: "适合宽度" });
  await reader.getByLabel("翻页方向").selectOption({ label: "从右到左" });
  await page.reload();
  await page.locator(".shelf .tile").first().click();
  await expect(img).toHaveClass(/wide/, { timeout: 2000 });
  await expect(img).toHaveAttribute("alt", "第01话 第 2 页");
  await page.keyboard.press("ArrowLeft");
  await expect(img).toHaveAttribute("alt", "第01话 第 3 页");
});

test("换源成功后返回新目录，改动对比页码不会沿用旧图", async ({ page }) => {
  await openCatalogue(page);
  await page.getByRole("button", { name: "开始阅读" }).click();
  const reader = page.locator(".online-comic");
  await reader.getByRole("button", { name: /画质对比/ }).click();
  const compare = reader.locator(".compare");
  await compare.getByRole("button", { name: "联网比较并测速" }).click();
  await expect(compare.locator(".zoom img")).toHaveCount(2);
  await compare.getByLabel("对比页").fill("2");
  await expect(compare.locator(".zoom img")).toHaveCount(0, { timeout: 1600 });
  await compare.getByRole("button", { name: "联网比较并测速" }).click();
  await expect(compare.locator(".zoom img")).toHaveCount(2);
  await compare.locator("article").filter({ hasText: "热辣漫画" }).getByRole("button", { name: "选用此源" }).click();
  await expect(compare.getByLabel("起始页")).toHaveValue("1");
  await compare.getByRole("button", { name: "确认换源" }).click();
  await expect(reader.locator("header")).toContainText("热辣漫画");
  await reader.getByRole("button", { name: "返回" }).click();
  await expect(page.locator(".book-heading")).toContainText("热辣漫画");
  await expect(page.locator(".chapter-list button")).toHaveCount(1);
});

test("章节筛选按话数精确定位，目录关闭后保留搜索结果", async ({ page }) => {
  await openCatalogue(page);
  await page.getByLabel("筛选漫画章节").fill("第1話");
  await expect(page.locator(".chapter-list button")).toHaveText(["第01话"], { timeout: 1600 });
  await page.getByRole("button", { name: "返回搜索结果" }).click();
  await expect(page.locator(".result-list")).toHaveCount(2);
});

test("单独重试失败来源，保留其他结果，仍能从收藏中移除已离线的版本", async ({ page }) => {
  const requests = await openCatalogue(page);
  await page.getByRole("button", { name: "开始阅读" }).click();
  const reader = page.locator(".online-comic");
  await expect(reader.locator("main img")).toBeVisible();
  await reader.getByRole("button", { name: "收藏此版" }).click();
  await reader.getByRole("button", { name: "返回" }).click();
  let copySearches = 0, fail = true;
  await page.route("https://api.2024manga.com/**", async (route) => {
    copySearches++;
    return route.fallback();
  });
  await page.route("https://komiic.com/api/query", (route) =>
    fail ? route.fulfill({ json: { data: null, errors: [{ message: "temporarily unavailable" }] } }) : route.fallback());
  await page.getByRole("button", { name: "搜索漫画" }).click();
  const retry = page.getByRole("button", { name: "重试 Komiic" });
  await expect(retry).toBeVisible();
  await expect(page.locator(".result-list")).toHaveCount(1);
  const other = copySearches;
  fail = false;
  await retry.click();
  await expect(page.locator(".result-list")).toHaveCount(2);
  expect(copySearches).toBe(other);
  fail = true;
  await page.locator(".shelf-tabs").getByRole("button", { name: "我的收藏" }).click();
  await page.getByRole("button", { name: /^取消收藏 久保/ }).click();
  await expect(page.locator(".favorite-entry")).toHaveCount(0);
  await page.getByRole("button", { name: "撤销" }).click();
  await expect(page.locator(".favorite-entry")).toHaveCount(1);
  expect(requests).toHaveLength(1);
});

test("翻页超时或取消都保留上次成功显示的位置，迟到的图片不能覆盖新页", async ({ page }) => {
  await openCatalogue(page);
  const reader = page.locator(".online-comic");
  const img = reader.locator("main img");
  await page.getByRole("button", { name: "开始阅读" }).click();
  await expect(img).toHaveAttribute("alt", "第01话 第 1 页");
  let release!: () => void;
  const blocked = new Promise<void>((resolve) => { release = resolve; });
  let inFlight!: () => void;
  const started = new Promise<void>((resolve) => { inFlight = resolve; });
  await page.route("**/api/image/1-2", async (route) => {
    inFlight();
    await blocked;
    await route.fallback();
  }, { times: 1 });
  await reader.getByRole("button", { name: "下一页" }).click();
  await started;
  await expect(reader.getByRole("button", { name: "私人笔记" })).toBeDisabled();
  await reader.getByRole("button", { name: "取消加载" }).click();
  await expect(img).toHaveAttribute("alt", "第01话 第 1 页");
  await unavailableOnce(page, "https://komiic.com/api/image/1-3");
  await reader.getByLabel("漫画阅读进度").press("End");
  await expect(reader.getByRole("alert")).toContainText("读取第 3 页失败，HTTP 503");
  await expect(img).toHaveAttribute("alt", "第01话 第 1 页");
  const lastPage = () => page.evaluate(() => JSON.parse(localStorage.getItem("acgn-hub.comic-reader.v1")!).history[0].page);
  expect(await lastPage()).toBe(1);
  await reader.getByRole("button", { name: "重试", exact: true }).click();
  await expect(img).toHaveAttribute("alt", "第01话 第 3 页");
  release();
  await expect.poll(lastPage).toBe(3);
  await page.reload();
  await page.locator(".shelf .tile").first().click();
  await expect(img).toHaveAttribute("alt", "第01话 第 3 页");
});

test("换源失败后可以单独重试，手选章节优先且收藏只在图片可用后迁移", async ({ page }) => {
  await openCatalogue(page);
  await page.route("https://api.2024manga.com/**", (route) => {
    if (!new URL(route.request().url()).pathname.endsWith("/chapters")) return route.fallback();
    return route.fulfill({ json: { code: 200, results: { total: 2, list: [
      { uuid: "one", name: "第1话", index: 1 }, { uuid: "two", name: "第2话", index: 2 },
    ] } } });
  });
  await page.getByRole("button", { name: "开始阅读" }).click();
  const reader = page.locator(".online-comic");
  await reader.getByRole("button", { name: "收藏此版" }).click();
  await reader.getByRole("button", { name: /画质对比/ }).click();
  const compare = reader.locator(".compare");
  await unavailableOnce(page, "https://img.example.test/1.png");
  await compare.getByRole("button", { name: "联网比较并测速" }).click();
  const alt = compare.locator("article").filter({ hasText: "热辣漫画" });
  await expect(alt.getByRole("button", { name: "选用此源" })).toHaveCount(0);
  await alt.getByRole("button", { name: "重试 热辣漫画" }).click();
  await expect(compare.locator(".zoom img")).toHaveCount(2);
  await alt.getByLabel("热辣漫画 章节").selectOption({ label: "第2话" });
  await alt.getByRole("button", { name: "选用此源" }).click();
  await expect(compare.getByLabel("换源目标章节").locator("option:checked")).toHaveText("第2话");
  const submit = compare.getByRole("button", { name: "确认换源" });
  await compare.getByLabel("起始页").fill("-1");
  await expect(submit).toBeDisabled();
  await compare.getByLabel("起始页").fill("2");
  await unavailableOnce(page, "https://img.example.test/2.png");
  await submit.click();
  await expect(reader.getByRole("alert")).toContainText("503");
  const favorite = () => page.evaluate(() => JSON.parse(localStorage.getItem("acgn-hub.comic-reader.v1")!).favorites[0].source);
  expect(await favorite()).toBe("Komiic");
  await reader.getByRole("button", { name: "重试", exact: true }).click();
  await expect(reader.locator("main img")).toHaveAttribute("alt", "第2话 第 2 页");
  expect(await favorite()).toBe("热辣漫画");
});

test("能从在线页笔记回到原版原章，不受上次读到的其他章节影响", async ({ page }) => {
  await openCatalogue(page);
  await page.getByRole("button", { name: "开始阅读" }).click();
  const reader = page.locator(".online-comic");
  await reader.getByRole("button", { name: "下一页" }).click();
  await expect(reader.locator("main img")).toHaveAttribute("alt", "第01话 第 2 页");
  await reader.getByRole("button", { name: "私人笔记" }).click();
  await page.getByLabel("感想").fill("回到第一页之后的分镜");
  await page.getByRole("button", { name: "保存笔记" }).click();
  await reader.getByRole("button", { name: "下一章" }).click();
  await expect(reader.locator("main img")).toHaveAttribute("alt", "第02话 第 1 页");
  await reader.getByRole("button", { name: "返回" }).click();
  await page.locator(".shelf-tabs").getByRole("button", { name: "私人笔记" }).click();
  await page.getByRole("button", { name: "回到这一页" }).click();
  await expect(reader.locator("main img")).toHaveAttribute("alt", "第01话 第 2 页");
});

test("长书架分批显示，离线筛选可找到尚未显示的记录", async ({ page }) => {
  await page.addInitScript(() => {
    const history = Array.from({ length: 85 }, (_, id) => ({
      work: { configId: "demo", revision: "v1", source: "模拟来源", itemId: String(id), title: "星海旅人 " + id },
      resourceId: "ch" + id, chapter: "第1话", page: 3,
    }));
    localStorage.setItem("acgn-hub.comic-reader.v1", JSON.stringify({
      version: 1, notes: [], favorites: [], filter: "原图", mode: "balanced", includeDex: false, history,
    }));
  });
  await page.goto("/#/comics");
  const books = page.locator(".shelf .tile");
  await expect(books).toHaveCount(36);
  await page.getByRole("button", { name: /显示更多/ }).click();
  await expect(books).toHaveCount(72);
  await page.getByLabel("筛选继续阅读").fill("84");
  await expect(books).toHaveCount(1);
  await expect(books).toContainText("星海旅人 84");
  await page.getByLabel("筛选继续阅读").fill("");
  await expect(books).toHaveCount(36);
});

test("在线漫画默认上下滚动，滚轮、跳页、切换模式和重新打开都保留读到的页", async ({ page }) => {
  const requests = await openCatalogue(page, { defaultMode: true, pages: 80 });
  await page.getByRole("button", { name: "开始阅读" }).click();
  const reader = page.locator(".online-comic");
  const stage = reader.locator("main");
  const image = stage.locator('[aria-current="page"] img');
  const number = reader.getByLabel("在线页码");
  const saved = () => page.evaluate(() => JSON.parse(localStorage.getItem("acgn-hub.comic-reader.v1")!).history[0].page);
  await expect(image).toHaveAttribute("alt", "第01话 第 1 页");
  await expect(stage.locator('[data-page="2"] img')).toBeAttached();
  await stage.hover();
  await page.mouse.wheel(0, 970);
  await expect(image).toHaveAttribute("alt", "第01话 第 2 页");
  await expect(number).toHaveValue("2");
  await expect.poll(saved).toBe(2);
  await page.mouse.wheel(0, -970);
  await expect(number).toHaveValue("1");
  await number.fill("52");
  await number.press("Enter");
  await expect(image).toHaveAttribute("alt", "第01话 第 52 页");
  await expect(image).toBeInViewport();
  await expect.poll(saved).toBe(52);
  expect(requests.length).toBeLessThan(12);
  expect(await stage.locator("img").count()).toBeLessThanOrEqual(6);
  await reader.getByRole("button", { name: "切换到单页翻页" }).click();
  await expect(stage.locator("img")).toHaveCount(1);
  await expect(stage.locator("img")).toHaveAttribute("alt", "第01话 第 52 页");
  await expect.poll(() => stage.locator("img").evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0);
  await reader.getByRole("button", { name: "切换到连续滚动" }).click();
  await expect(image).toHaveAttribute("alt", "第01话 第 52 页");
  await page.reload();
  await page.locator(".shelf .tile").first().click();
  await expect(image).toHaveAttribute("alt", "第01话 第 52 页");
  await expect(image).toBeInViewport();
  await stage.press("End");
  await expect(image).toHaveAttribute("alt", "第01话 第 80 页");
  await expect.poll(saved).toBe(80);
  await stage.getByRole("button", { name: /接着读下一章/ }).click();
  await expect(image).toHaveAttribute("alt", "第02话 第 1 页");
  await expect(number).toHaveValue("1");
});

test("在线长条阅读在手机横竖屏、沉浸和笔记之间保持页码，横滑不误翻", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openCatalogue(page, { defaultMode: true, pages: 24 });
  await page.getByRole("button", { name: "开始阅读" }).click();
  const reader = page.locator(".online-comic");
  const stage = reader.locator("main");
  const current = stage.locator('[aria-current="page"] img');
  const number = reader.getByLabel("在线页码");
  await expect(current).toBeVisible();
  await number.fill("12");
  await number.press("Enter");
  await expect(current).toHaveAttribute("alt", "第01话 第 12 页");
  await expect(stage.locator('[data-page="11"] img')).toBeAttached();
  await stage.dispatchEvent("touchstart", { touches: [{ identifier: 0, clientX: 315, clientY: 180 }] });
  await stage.dispatchEvent("touchend", { changedTouches: [{ identifier: 0, clientX: 49, clientY: 180 }] });
  await stage.click();
  await expect(reader.getByLabel("显示工具栏")).toBeVisible();
  await page.setViewportSize({ width: 844, height: 390 });
  await expect(current).toBeInViewport();
  await reader.getByLabel("显示工具栏").click();
  await expect(number).toHaveValue("12");
  await page.setViewportSize({ width: 320, height: 640 });
  await expect(current).toBeInViewport();
  await reader.getByLabel("私人笔记", { exact: true }).click();
  await expect(page.locator(".comic-notes .location")).toContainText("第 12 页");
  await page.getByRole("button", { name: "关闭", exact: true }).click();
  await reader.getByLabel("阅读设置", { exact: true }).click();
  await reader.getByRole("button", { name: "单页翻页", exact: true }).click();
  await expect(stage.locator("img")).toHaveAttribute("alt", "第01话 第 12 页");
  expect(await reader.evaluate((element) => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(1);
});

test("滚动遇到失败页只在成功重试后记进度，已读页仍可返回", async ({ page }) => {
  await openCatalogue(page, { defaultMode: true, pages: 10 });
  await unavailableOnce(page, "https://komiic.com/api/image/1-2");
  await page.getByRole("button", { name: "开始阅读" }).click();
  const reader = page.locator(".online-comic");
  const stage = reader.locator("main");
  const saved = () => page.evaluate(() => JSON.parse(localStorage.getItem("acgn-hub.comic-reader.v1")!).history[0].page);
  await expect(stage.locator('[data-page="2"] [role=alert]')).toContainText("503");
  await reader.getByRole("button", { name: "下一页" }).click();
  await expect(reader.getByLabel("在线页码")).toHaveValue("2");
  await expect(reader.getByRole("button", { name: "私人笔记" })).toBeDisabled();
  expect(await saved()).toBe(1);
  await stage.getByRole("button", { name: "重试这一页" }).click();
  await expect(stage.locator('[aria-current="page"] img')).toHaveAttribute("alt", "第01话 第 2 页");
  await expect.poll(saved).toBe(2);
  await reader.getByRole("button", { name: "上一页" }).click();
  await expect.poll(saved).toBe(1);
});

async function openDexTranslations(page: Page, languages: string[], viewport = { width: 360, height: 720 }, englishChapter = "1", extra = false) {
  await page.setViewportSize(viewport);
  await page.addInitScript(() => {
    localStorage.setItem("acgn-hub.source-configs.v1", JSON.stringify([{
      type: "mangadex", name: "MangaDex", url: "https://api.mangadex.org", id: "fixture:dex",
      enabled: true, createdAt: "2026-01-01", updatedAt: "2026-01-01",
    }]));
  });
  const work = { id: "11111111-2222-3333-4444-555555555555", attributes: { title: { zh: "孤独摇滚！" } } };
  const image = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAFAgH/q842AAAAAElFTkSuQmCC", "base64");
  await page.route("https://api.mangadex.org/**", (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path.startsWith("/at-home")) return route.fulfill({ json: { result: "ok", baseUrl: "https://img.example.test", chapter: { hash: "1", data: ["a.png"] } } });
    const data = path === "/manga" ? [work] : path.endsWith("/feed") ? languages.map((lang) => ({
      id: "first-" + lang, attributes: { translatedLanguage: lang, volume: "1", chapter: lang === "en" ? englishChapter : "1", pages: 1 },
    })) : work;
    if (extra && Array.isArray(data) && path.endsWith("/feed")) {
      return route.fulfill({ json: { result: "ok", data: [...data, {
        id: "special", attributes: { translatedLanguage: "en", volume: "1", chapter: "13.5", pages: 1, title: "Extra" },
      }] } });
    }
    return route.fulfill({ json: { result: "ok", data } });
  });
  await page.route("https://img.example.test/**", (route) => route.fulfill({ contentType: "image/png", body: image }));
  await page.route("https://komiic.com/api/query", (route) => {
    const { operationName, variables } = route.request().postDataJSON();
    const title = "孤獨搖滾";
    const data = {
      searchComicAndAuthorQuery: { searchComicsAndAuthors: { comics: JSON.stringify(variables).includes("！") ? [] : [{ id: "1232", title }] } },
      comicByIds: { comicByIds: [{ title }] },
      chapterByComicId: { chaptersByComicId: [{ id: "1", serial: "01", type: "chapter" }] },
      imagesByChapterId: { imagesByChapterId: [{ kid: "1-1" }] },
    }[operationName as string];
    return route.fulfill({ json: { data } });
  });
  await page.route("https://komiic.com/api/image/**", (route) => route.fulfill({ contentType: "image/png", body: image }));
  await page.goto("/#/comics");
  await page.getByRole("combobox", { name: "漫画来源" }).selectOption("fixture:dex");
  await page.getByRole("searchbox", { name: "搜索漫画" }).fill("孤独摇滚！");
  await page.getByRole("button", { name: "搜索漫画" }).click();
  await page.locator(".result-list button").first().click();
  await expect(page.locator(".chapter-list")).toBeVisible();
}

test("MangaDex 混合语言目录优先简中，允许明确选择英文", async ({ page }) => {
  await openDexTranslations(page, ["en", "zh-hk", "zh", "ja"]);
  const group = page.getByRole("group", { name: "章节语言" });
  await expect(group.getByRole("button", { name: "简中" })).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator(".chapter-list button")).toHaveCount(1);
  await expect(page.locator(".chapter-list button")).toContainText("简中");
  await expect(page.getByRole("button", { name: "阅读简中版" })).toBeVisible();
  await group.getByRole("button", { name: "英文" }).click();
  await page.getByRole("button", { name: "阅读英文版" }).click();
  await expect(page.locator(".reader-title")).toContainText("英文 · 第1话");
  await page.locator(".online-comic").getByRole("button", { name: "查找中文版", exact: true }).click();
  await page.getByLabel("MangaDex 章节", { exact: true }).selectOption({ index: 1 });
  const find = page.getByRole("dialog", { name: "查找中文版" });
  await expect(find.getByLabel("MangaDex 章节").locator("option")).toHaveCount(3);
  await find.getByText("选用此源").click();
  await find.getByText("确认换源").click();
  await expect(page.locator(".reader-title")).toContainText("简中 · 第1话");
  await expect(page.getByLabel("在线章节").locator("option")).toHaveCount(4);
});

test("纯英文版先说明语言，明确启用中文源后按简繁标题换源", async ({ page }) => {
  await openDexTranslations(page, ["en"]);
  await expect(page.getByText("此版本暂无中文章节，仅有英文")).toBeVisible();
  await page.getByRole("button", { name: "阅读英文版" }).click();
  const reader = page.getByRole("dialog", { name: "在线漫画阅读器" });
  await reader.getByRole("button", { name: "查找中文版" }).click();
  const find = page.getByRole("dialog", { name: "查找中文版" });
  await find.getByRole("button", { name: "启用 Komiic 并搜索" }).click();
  await expect(find.locator("article")).toHaveCount(1);
  await find.getByText("选用此源").click();
  await find.getByText("确认换源").click();
  await expect(reader.locator(".reader-title")).toContainText("中文 · 第01话 · Komiic");
  await expect(reader.getByRole("button", { name: "查找中文版" })).toHaveCount(0);
  await expect(reader.getByRole("button", { name: "私人笔记" })).toBeEnabled();
});

test("电脑端从英文目录查找中文版，仅查中文源并在聚合搜索中优先显示", async ({ page }) => {
  await openDexTranslations(page, ["en"], { width: 1280, height: 860 });
  const book = page.locator(".catalogue");
  await expect(book.getByRole("button", { name: "阅读英文版" })).toBeVisible();
  await book.getByRole("button", { name: "启用 Komiic 查找中文版" }).click();
  const sources = page.getByRole("combobox", { name: "漫画来源" });
  await expect(sources.locator("option:checked")).toHaveText("仅中文源");
  const labels = page.locator(".search-results .result > strong");
  await expect(labels).toHaveText([/Komiic.*中文源/, "本地漫画"]);
  await expect(page.locator(".result-list button")).toContainText("孤獨搖滾");
  await sources.selectOption({ label: "聚合搜索" });
  await page.getByRole("checkbox", { name: "包含 MangaDex" }).check();
  await page.getByRole("button", { name: "搜索漫画" }).click();
  await expect(labels).toHaveText([/Komiic.*中文源/, /MangaDex.*多语言/, "本地漫画"]);
  await page.locator(".result-list").first().getByRole("button").click();
  await page.getByRole("button", { name: "开始阅读" }).click();
  const reader = page.getByRole("dialog", { name: "在线漫画阅读器" });
  await expect(reader.locator(".reader-title")).toContainText("中文 · 第01话 · Komiic");
  await expect(reader.getByRole("button", { name: "切换到单页翻页" })).toBeVisible();
  await expect(reader.getByRole("button", { name: "查找中文版" })).toHaveCount(0);
  expect(await reader.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
});

test("筛选后阅读按钮只打开可见章节，空结果不能跳到其他话", async ({ page }) => {
  await openCatalogue(page);
  const start = page.locator(".book-actions .comic-primary");
  const field = page.getByRole("searchbox", { name: "筛选漫画章节" });
  const reader = page.locator(".online-comic");
  await field.fill("999");
  await expect(start).toBeDisabled();
  await field.fill("2");
  await expect(start).toContainText("第2话");
  await start.click();
  await expect(reader.locator("main img")).toHaveAttribute("alt", "第02话 第 1 页");
  await reader.getByRole("button", { name: "返回" }).click();
  await field.clear();
  await page.getByRole("button", { name: "单行本" }).click();
  await expect(start).toContainText("第1卷");
  await start.click();
  await expect(reader.locator("main img")).toHaveAttribute("alt", "第1卷 第 1 页");
});

test("换源遇到较短版本可选择有效起始页，不会反复请求缺失页", async ({ page }) => {
  await openCatalogue(page, { pages: 5 });
  await page.getByRole("button", { name: "开始阅读" }).click();
  const reader = page.locator(".online-comic");
  const field = reader.getByLabel("在线页码");
  await field.fill("5");
  await field.press("Enter");
  await expect(reader.locator("main img")).toHaveAttribute("alt", "第01话 第 5 页");
  await reader.getByRole("button", { name: /画质对比/ }).click();
  const compare = reader.locator(".compare");
  await compare.getByRole("button", { name: "联网比较并测速" }).click();
  const alt = compare.locator("article").filter({ hasText: "热辣漫画" });
  await expect(alt).toContainText("共 3 页");
  await alt.getByRole("button", { name: "选择起始页" }).click();
  const start = compare.getByLabel("起始页");
  await expect(start).toHaveValue("1");
  await expect(start).toHaveAttribute("max", "3");
  await start.fill("4");
  await expect(compare.getByRole("button", { name: "确认换源" })).toBeDisabled();
  await start.fill("2");
  await compare.getByRole("button", { name: "确认换源" }).click();
  await expect(reader.locator("main img")).toHaveAttribute("alt", "第1话 第 2 页");
});

test("阅读途中启用中文源又取消换源，返回后保留原目录和进度", async ({ page }) => {
  await openDexTranslations(page, ["en"], { width: 1280, height: 860 });
  await page.getByRole("button", { name: "阅读英文版" }).click();
  const reader = page.locator(".online-comic");
  await reader.getByRole("button", { name: "查找中文版" }).click();
  const find = page.getByRole("dialog", { name: "查找中文版" });
  await find.getByRole("button", { name: "启用 Komiic 并搜索" }).click();
  await expect(find.getByRole("button", { name: "选用此源" })).toBeEnabled();
  await find.getByRole("button", { name: "关闭对比" }).click();
  await reader.getByRole("button", { name: "返回" }).click();
  await expect(page.locator(".book-heading")).toContainText("孤独摇滚！");
  await expect(page.getByRole("button", { name: "续读英文版" })).toBeEnabled();
});

test("找中文时原站缺当前话仍能启用其他中文源，预览不改进度", async ({ page }) => {
  await openDexTranslations(page, ["en", "zh"], { width: 360, height: 720 }, "0");
  const languages = page.getByRole("group", { name: "章节语言" });
  await languages.getByRole("button", { name: "英文" }).click();
  await page.getByRole("button", { name: "阅读英文版" }).click();
  const reader = page.locator(".online-comic");
  await reader.getByRole("button", { name: "查找中文版" }).click();
  const find = reader.locator(".compare");
  await expect(find.getByText(/没有第 0 话/)).toBeVisible();
  await find.getByRole("button", { name: "启用 Komiic 并搜索" }).click();
  const row = find.locator("article").filter({ hasText: "Komiic" });
  await row.getByRole("button", { name: "预览首话" }).click();
  await row.getByRole("button", { name: "选用此源" }).click();
  await expect(find.getByLabel("换源目标章节").locator("option:checked")).toHaveText("第01话");
  await expect(find.getByRole("status")).toContainText("请核对起始位置");
  await expect(find.getByLabel("起始页")).toHaveValue("1");
  await find.getByRole("button", { name: "取消" }).click();
  await find.getByRole("button", { name: "关闭对比" }).click();
  await expect(reader.locator(".reader-title")).toContainText("英文 · 第0话");
});

test("安卓窄屏换到较短译本时可直接输入页码，确认栏不溢出", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await openCatalogue(page, { pages: 5 });
  const filter = page.getByRole("searchbox", { name: "筛选漫画章节" });
  await filter.fill("999");
  await expect(page.locator(".book-actions .comic-primary")).toBeDisabled();
  await page.getByRole("button", { name: "清除章节筛选" }).click();
  await page.getByRole("button", { name: "开始阅读" }).click();
  const reader = page.locator(".online-comic");
  const field = reader.getByLabel("在线页码");
  await field.fill("5");
  await field.press("Enter");
  await expect(reader.locator("main img")).toHaveAttribute("alt", "第01话 第 5 页");
  await reader.getByRole("button", { name: /画质对比/ }).click();
  const dialog = reader.locator(".compare");
  await expect(dialog.getByLabel("对比页")).toHaveAttribute("inputmode", "numeric");
  await dialog.getByRole("button", { name: "联网比较并测速" }).click();
  const choose = dialog.getByRole("button", { name: "选择起始页" });
  await expect(choose).toBeEnabled();
  expect(await choose.evaluate((el) => el.clientHeight)).toBeGreaterThanOrEqual(40);
  await choose.click();
  await expect(dialog.getByLabel("起始页")).toHaveAttribute("inputmode", "numeric");
  await expect(dialog.getByLabel("起始页")).toHaveAttribute("max", "3");
  expect(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
  await dialog.getByLabel("起始页").fill("2");
  await dialog.getByRole("button", { name: "确认换源" }).click();
  await expect(reader.locator("main img")).toHaveAttribute("alt", "第1话 第 2 页");
});

test("手机按数字筛选不混入小数特别篇，仍能直接筛选该特别篇", async ({ page }) => {
  await openDexTranslations(page, ["en"], { width: 360, height: 720 }, "5", true);
  const filter = page.getByLabel("筛选漫画章节");
  const entries = page.locator(".chapter-list button");
  await filter.fill("5");
  await expect(entries).toHaveCount(1);
  await expect(entries).toContainText("第5话");
  await filter.fill("13.5");
  await expect(entries).toHaveCount(1);
  await expect(entries).toContainText("第13.5话");
  await expect(page.locator(".book-actions .comic-primary")).toContainText("第13.5话");
  await filter.fill("Extra");
  await expect(entries).toHaveCount(1);
  await expect(entries).toContainText("第13.5话");
});
