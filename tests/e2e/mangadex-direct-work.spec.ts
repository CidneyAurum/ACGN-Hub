import type { Page } from "@playwright/test";
import { test, expect } from "./fixtures";

const workId = "f47ac10b-58cc-4372-a567-0e02b2c3d479";
const otherWorkId = "e77be2ab-7c36-49a2-b35d-4f3a8b333d97";
const workTitle = "只在目录响应中出现的书名";
const workPath = `/manga/${workId}`;
const feedPath = `${workPath}/feed`;
const workUrl = `https://mangadex.org/title/${workId}/different-title-slug?tracking=fixture`;
const canonicalWorkUrl = `https://mangadex.org/title/${workId}`;

async function mockCatalogue(page: Page, returnedId: string): Promise<URL[]> {
  const requests: URL[] = [];
  await page.route("https://api.mangadex.org/**", async (route) => {
    const url = new URL(route.request().url());
    requests.push(url);
    if (url.pathname === workPath) {
      return route.fulfill({ json: { result: "ok", data: { id: returnedId, attributes: { title: { zh: workTitle } } } } });
    }
    if (url.pathname === feedPath) {
      return route.fulfill({ json: { result: "ok", total: 1, data: [{
        id: "3d740aac-f57f-4211-a966-0654d2a5894e",
        attributes: { chapter: "7", title: "固定章节", translatedLanguage: "zh", pages: 12 },
      }] } });
    }
    return route.fallback();
  });
  return requests;
}

async function searchWorkLink(page: Page): Promise<void> {
  await page.goto("/#/resources?type=manga&provider=mangadex");
  await expect(page.getByRole("combobox", { name: "检索来源" })).toHaveValue("builtin:mangadex");
  await page.getByRole("searchbox", { name: "作品名称 / 来源作品 ID" }).fill(workUrl);
  await page.getByRole("button", { name: "启用此来源并搜索", exact: true }).click();
}

test("a MangaDex work link reads only its catalogue entry until the user selects it", async ({ page }) => {
  const requests = await mockCatalogue(page, workId);
  await searchWorkLink(page);

  const card = page.getByRole("region", { name: "来源作品候选" }).getByRole("article").filter({
    has: page.getByRole("heading", { name: workTitle, exact: true }),
  });
  await expect(card).toBeVisible();
  expect(requests.map(({ pathname }) => pathname)).toEqual([workPath]);
  expect(requests[0].searchParams.has("tracking")).toBe(false);

  await card.getByRole("button", { name: `选择 ${workTitle} 并查看资源`, exact: true }).click();
  await expect(page.locator("#subject-resources")).toHaveAttribute("data-total", "1");
  await expect(page.locator(".subject-resource-item strong")).toHaveText(`${workTitle} · Ch.7 · 固定章节 [zh]`);
  expect(requests.filter(({ pathname }) => pathname !== workPath).map(({ pathname }) => pathname)).toEqual([feedPath]);
  await expect(page).toHaveURL(/#\/media\/source/);
  const mediaId = decodeURIComponent(new URL(page.url()).hash.split("?")[0].slice("#/media/".length));
  const savedWorks = await page.evaluate(() => JSON.parse(localStorage.getItem("acgn-hub.media-library.v1") ?? "[]"));
  expect(savedWorks).toEqual(expect.arrayContaining([expect.objectContaining({
    id: mediaId, title: workTitle,
    metadata: expect.objectContaining({ sourceConfigId: "builtin:mangadex", sourceItemId: workId }),
  })]));
});

test("a MangaDex work link does not present a different ID from the catalogue response", async ({ page }) => {
  const requests = await mockCatalogue(page, otherWorkId);
  await searchWorkLink(page);

  await expect(page.getByRole("alert").filter({ hasText: "MangaDex" })).toBeVisible();
  await expect(page.getByRole("region", { name: "来源作品候选" })).toHaveCount(0);
  expect(requests.map(({ pathname }) => pathname)).toEqual([workPath]);
});

async function submitGlobalWorkLink(page: Page): Promise<void> {
  await page.goto("/#/resources?type=novel&provider=lnovel");
  await expect(page.getByRole("button", { name: "小说", exact: true })).toHaveClass(/active/);
  const globalSearch = page.getByRole("textbox", { name: "全局搜索作品", exact: true });
  await globalSearch.fill(workUrl);
  await globalSearch.press("Enter");
  await expectMangaDexLinkTarget(page);
}

async function expectMangaDexLinkTarget(page: Page): Promise<void> {
  await expect(page).toHaveURL((url) => {
    const [path, query] = url.hash.slice(1).split("?");
    const params = new URLSearchParams(query);
    return path === "/resources" && params.get("type") === "manga" && params.get("provider") === "mangadex" &&
      params.get("q") === canonicalWorkUrl && !params.has("lookup");
  });
  await expect(page.getByRole("combobox", { name: "检索来源" })).toHaveValue("builtin:mangadex");
  await expect(page.getByRole("searchbox", { name: "作品名称 / 来源作品 ID" })).toHaveValue(canonicalWorkUrl);
}

test("global MangaDex links prefill a disabled source and wait for explicit enablement", async ({ page }) => {
  const requests = await mockCatalogue(page, workId);
  await submitGlobalWorkLink(page);

  const enable = page.getByRole("button", { name: "启用此来源并搜索", exact: true });
  await expect(enable).toBeVisible();
  const savedConfig = await page.evaluate(() => {
    const sources = JSON.parse(localStorage.getItem("acgn-hub.source-configs.v1") ?? "[]");
    return sources.find((source: { id: string }) => source.id === "builtin:mangadex");
  });
  expect(savedConfig).toMatchObject({ enabled: false });
  expect(requests).toHaveLength(0);

  await enable.click();
  const candidates = page.getByRole("region", { name: "来源作品候选" });
  await expect(candidates.getByRole("heading", { name: workTitle, exact: true })).toBeVisible();
  expect(requests.map(({ pathname }) => pathname)).toEqual([workPath]);
});

test("global MangaDex links automatically look up an enabled source without sending the link as a title", async ({ page }) => {
  await page.addInitScript(() => {
    const stamp = "2026-11-30T00:00:00.000Z";
    localStorage.setItem("acgn-hub.source-configs.v1", JSON.stringify([{
      id: "builtin:mangadex", type: "mangadex", name: "MangaDex 漫画",
      url: "https://api.mangadex.org", enabled: true, createdAt: stamp, updatedAt: stamp,
    }]));
  });
  const requests = await mockCatalogue(page, workId);
  const metadataSearches: string[] = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if ((url.hostname === "api.bgm.tv" && url.pathname.startsWith("/v0/search/")) ||
      (url.hostname === "api.vndb.org" && url.pathname === "/kana/vn")) metadataSearches.push(url.pathname);
  });

  await submitGlobalWorkLink(page);
  const candidates = page.getByRole("region", { name: "来源作品候选" });
  await expect(candidates.getByRole("heading", { name: workTitle, exact: true })).toBeVisible();
  expect(requests.map(({ pathname }) => pathname)).toEqual([workPath]);
  expect(metadataSearches).toEqual([]);
});

test("resource search switches an official MangaDex link away from the selected MangaBZ source", async ({ page }) => {
  const requests = await mockCatalogue(page, workId);
  const mangaBzRequests: string[] = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (url.hostname === "mangabz.com") mangaBzRequests.push(url.pathname);
  });

  await page.goto("/#/resources?type=manga&provider=mangabz");
  await expect(page.getByRole("combobox", { name: "检索来源" })).toHaveValue("builtin:mangabz");
  await page.getByRole("searchbox", { name: "作品名称 / 来源作品 ID" }).fill(workUrl);
  const enable = page.getByRole("button", { name: "启用此来源并搜索", exact: true });
  await page.getByRole("button", { name: "转到 MangaDex", exact: true }).click();
  await expectMangaDexLinkTarget(page);
  await expect(enable).toBeVisible();
  expect(requests).toHaveLength(0);
  expect(mangaBzRequests).toEqual([]);

  await enable.click();
  await expect(page.getByRole("heading", { name: workTitle, exact: true })).toBeVisible();
  expect(requests.map(({ pathname }) => pathname)).toEqual([workPath]);
  expect(mangaBzRequests).toEqual([]);
  const otherSourceEnabled = await page.evaluate(() => {
    const sources = JSON.parse(localStorage.getItem("acgn-hub.source-configs.v1") ?? "[]");
    return sources.find((source: { id: string }) => source.id === "builtin:mangabz")?.enabled;
  });
  expect(otherSourceEnabled).toBe(false);
});
