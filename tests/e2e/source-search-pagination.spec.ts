import { test, expect } from "./fixtures";

const wenkuBase = "https://raw.githubusercontent.com/mojimoon/wenku8/main";
const wenkuCatalog = wenkuBase + "/out/epub_index.json";
const lnovelBase = "https://lnovel.animes.garden";
const stamp = "2026-11-26T00:00:00Z";
function epub(aid: number) {
  return { title: `分页小说 ${aid}`, author: "入间人间", repo: "mojimoon/wenku8-epub", tag: `book-${aid}`,
    volumes: [{ index: 1, title: "第1卷", file: "v01.epub", size: 3000, chapters: 10, images: 8 }],
    variants: { orig: { repo: "mojimoon/wenku8-epub", tag: `book-${aid}`,
      volumes: [{ index: 1, title: "第1卷", file: "orig-v01.epub", size: 6000, chapters: 10, images: 8 }] } } };
}

test("legacy WebView can reach a novel author's last EPUB page and open its illustrated volume", async ({ page }) => {
  await page.addInitScript(() => { Object.defineProperty(Object, "hasOwn", { configurable: true, value: undefined }); });
  let calls = 0;
  await page.route(wenkuCatalog, async (route) => {
    calls++;
    await route.fulfill({ contentType: "application/json", body: JSON.stringify(Object.fromEntries(Array.from({ length: 43 }, (_, index) => [String(index + 1), epub(index + 1)]))) });
  });
  await page.goto("/#/resources?type=novel&provider=wenku8_epub&q=入間人間");
  await page.getByRole("button", { name: "启用此来源并搜索", exact: true }).click();
  await expect(page.locator(".resource-work-card")).toHaveCount(40);
  await page.getByRole("button", { name: "Wenku8 · 插图 EPUB · 加载更多作品", exact: true }).click();
  await expect(page.locator(".resource-work-card")).toHaveCount(43);
  await expect(page.getByRole("button", { name: /加载更多作品/ })).toHaveCount(0);
  expect(calls).toBe(1); // Both result pages use the same cached catalogue.
  const last = page.locator(".resource-work-card").filter({ has: page.getByRole("heading", { name: "分页小说 43", exact: true }) });
  await last.getByRole("button", { name: "选择作品并查看资源", exact: true }).click();
  const panel = page.getByRole("region", { name: "作品资源", exact: true });
  await expect(panel.locator(".subject-resource-item")).toHaveCount(1);
  await expect(panel).toContainText("插图原图版");
});

test("all-source novel results keep a separate next page for each source without losing previous works", async ({ page }) => {
  await page.addInitScript((stamp) => localStorage.setItem("acgn-hub.source-configs.v1", JSON.stringify([
    { id: "my-epub", name: "我的 EPUB", type: "wenku8_epub", url: "https://raw.githubusercontent.com/mojimoon/wenku8/main", enabled: true, createdAt: stamp, updatedAt: stamp },
    { id: "my-txt", name: "我的 TXT", type: "lnovel", url: "https://lnovel.animes.garden", enabled: true, createdAt: stamp, updatedAt: stamp },
  ])), stamp);
  await page.route(wenkuCatalog, (route) => route.fulfill({ contentType: "application/json", body: JSON.stringify(Object.fromEntries(Array.from({ length: 43 }, (_, index) => [String(index + 1), epub(index + 1)]))) }));
  await page.route(lnovelBase + "/api/bili/novels", (route) => route.fulfill({ contentType: "application/json", body: JSON.stringify({ ok: true, data: Array.from({ length: 47 }, (_, index) => ({ nid: index + 1, name: `分页小说 TXT ${index + 1}`, authors: [] })) }) }));
  await page.goto("/#/resources?type=novel&sourceId=all&q=分页小说");
  await page.getByRole("button", { name: "搜索来源", exact: true }).click();
  await expect(page.locator(".resource-work-card")).toHaveCount(80);
  await page.getByRole("button", { name: "我的 EPUB · 加载更多作品", exact: true }).click();
  await expect(page.locator(".resource-work-card")).toHaveCount(83);
  await expect(page.getByRole("button", { name: "我的 EPUB · 加载更多作品", exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "我的 TXT · 加载更多作品", exact: true }).click();
  await expect(page.locator(".resource-work-card")).toHaveCount(90);
  await expect(page.getByRole("button", { name: /加载更多作品/ })).toHaveCount(0);
});

test("LetMoe keeps the whole first page, retries the failed second page and deduplicates overlapping works", async ({ page }) => {
  let secondPageRequests = 0;
  const requestedPages: number[] = [];
  await page.route("https://www.letmoe.com/api/v1/games?**", async (route) => {
    const url = new URL(route.request().url());
    const pageNumber = Number(url.searchParams.get("page"));
    requestedPages.push(pageNumber);
    if (pageNumber === 2 && ++secondPageRequests === 1) return route.fulfill({ contentType: "application/json", body: JSON.stringify({ code: 503, data: null }) });
    const indices = pageNumber === 1 ? Array.from({ length: 24 }, (_, index) => index + 1) : [24, 25, 26, 27];
    return route.fulfill({ contentType: "application/json", body: JSON.stringify({ code: 0, data: { items: indices.map((id) => ({ id, name_en_us: `Fate 作品 ${id}` })), total: 27 } }) });
  });
  await page.goto("/#/resources?type=visual_novel&provider=letmoe&q=Fate");
  await page.getByRole("button", { name: "启用此来源并搜索", exact: true }).click();
  await expect(page.locator(".resource-work-card")).toHaveCount(24);
  await page.getByRole("button", { name: "LetMoe · 一起萌 · 加载更多作品", exact: true }).click();
  await expect(page.locator(".resource-work-card")).toHaveCount(24);
  await expect(page.getByRole("alert")).toContainText("503");
  await page.getByRole("button", { name: "LetMoe · 一起萌 · 重试第 2 页", exact: true }).click();
  await expect(page.locator(".resource-work-card")).toHaveCount(27);
  await expect(page.getByRole("button", { name: /加载更多作品|重试第/ })).toHaveCount(0);
  expect(requestedPages).toEqual([1, 2, 2]);
});

test("changing the keyword discards an in-flight next page and leaves the next search usable", async ({ page }) => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  let waiting = false;
  await page.route("https://www.letmoe.com/api/v1/games?**", async (route) => {
    const url = new URL(route.request().url());
    if (url.searchParams.get("q") === "新的作品") return route.fulfill({ contentType: "application/json", body: JSON.stringify({ code: 0, data: { items: [{ id: 999, name_zh_cn: "新的作品" }], total: 1 } }) });
    if (url.searchParams.get("page") === "2") { waiting = true; await gate; }
    const items = [{ id: url.searchParams.get("page") === "2" ? 2 : 1, name_en_us: "Fate old" }];
    return route.fulfill({ contentType: "application/json", body: JSON.stringify({ code: 0, data: { items, total: 2 } }) });
  });
  await page.goto("/#/resources?type=visual_novel&provider=letmoe&q=Fate");
  await page.getByRole("button", { name: "启用此来源并搜索", exact: true }).click();
  await expect(page.locator(".resource-work-card")).toHaveCount(1);
  await page.getByRole("button", { name: "LetMoe · 一起萌 · 加载更多作品", exact: true }).click();
  await expect.poll(() => waiting).toBe(true);
  await page.getByRole("searchbox").fill("新的作品");
  release();
  await expect(page.locator(".resource-work-card")).toHaveCount(0);
  await page.getByRole("button", { name: "搜索来源", exact: true }).click();
  await expect(page.locator(".resource-work-card")).toHaveCount(1);
  await expect(page.getByRole("heading", { name: "新的作品", exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Fate old", exact: true })).toHaveCount(0);
});

test("stopping a second page aborts its fetch and retries with the same learned page size", async ({ page }) => {
  let release!: () => void;
  const held = new Promise<void>((resolve) => { release = resolve; });
  const requested: number[] = [];
  await page.addInitScript(() => {
    const originalFetch = globalThis.fetch;
    document.documentElement?.setAttribute("data-test-aborted-pages", "0");
    globalThis.fetch = (input, init) => {
      if (String(input).includes("www.letmoe.com/api/v1/games?") && new URL(String(input)).searchParams.get("page") === "2") {
        init?.signal?.addEventListener("abort", () => document.documentElement.setAttribute("data-test-aborted-pages", "1"), { once: true });
      }
      return originalFetch(input, init);
    };
  });
  await page.route("https://www.letmoe.com/api/v1/games?**", async (route) => {
    const number = Number(new URL(route.request().url()).searchParams.get("page"));
    requested.push(number);
    if (number === 2 && requested.filter((value) => value === 2).length === 1) {
      await held;
      await route.abort().catch(() => undefined);
      return;
    }
    const ids = number === 1 ? [1, 2, 3, 4] : number === 2 ? [5, 6, 7] : [8, 9];
    await route.fulfill({ json: { code: 0, data: { items: ids.map((id) => ({ id, name: `Fate 作品 ${id}` })), total: 9 } } });
  });
  try {
    await page.goto("/#/resources?type=visual_novel&provider=letmoe&q=Fate");
    await page.getByRole("button", { name: "启用此来源并搜索", exact: true }).click();
    const more = page.getByRole("button", { name: "LetMoe · 一起萌 · 加载更多作品", exact: true });
    await expect(page.locator(".resource-work-card")).toHaveCount(4);
    await more.click();
    await expect.poll(() => requested).toEqual([1, 2]);
    await page.getByRole("button", { name: "停止等待", exact: true }).click();
    await expect(page.locator("html")).toHaveAttribute("data-test-aborted-pages", "1");
    await expect(page.getByRole("status").filter({ hasText: "已停止等待" })).toBeVisible();
    await expect(page.locator(".resource-work-card")).toHaveCount(4);
    await expect(page.getByRole("alert")).toHaveCount(0);

    await more.click();
    await expect(page.locator(".resource-work-card")).toHaveCount(7);
    await more.click();
    await expect(page.locator(".resource-work-card")).toHaveCount(9);
    expect(requested).toEqual([1, 2, 2, 3]);
  } finally { release(); }
});

test("stopping before a result arrives does not present an empty search or reuse the cancelled catalogue", async ({ page }) => {
  let release!: () => void;
  const held = new Promise<void>((resolve) => { release = resolve; });
  let requests = 0;
  await page.addInitScript((catalog) => {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (input, init) => {
      if (String(input) === catalog) {
        init?.signal?.addEventListener("abort", () => document.documentElement.setAttribute("data-test-catalog-aborted", "yes"), { once: true });
      }
      return originalFetch(input, init);
    };
  }, wenkuCatalog);
  await page.route(wenkuCatalog, async (route) => {
    if (++requests === 1) {
      await held;
      await route.abort().catch(() => undefined);
      return;
    }
    await route.fulfill({ json: { "43": epub(43) } });
  });
  try {
    await page.goto("/#/resources?type=novel&provider=wenku8_epub&q=入間人間");
    await page.getByRole("button", { name: "启用此来源并搜索", exact: true }).click();
    await expect.poll(() => requests).toBe(1);
    await page.getByRole("button", { name: "停止等待", exact: true }).click();
    await expect(page.locator("html")).toHaveAttribute("data-test-catalog-aborted", "yes");
    await expect(page.getByRole("status").filter({ hasText: "已停止等待" })).toBeVisible();
    await expect(page.getByRole("heading", { name: "这个来源没有找到对应作品", exact: true })).toHaveCount(0);
    await expect(page.getByRole("alert")).toHaveCount(0);
    await page.getByRole("button", { name: "搜索来源", exact: true }).click();
    await expect(page.getByRole("heading", { name: "分页小说 43", exact: true })).toBeVisible();
    expect(requests).toBe(2);
  } finally { release(); }
});
