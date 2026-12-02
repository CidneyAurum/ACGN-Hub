import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures";

const baseUrl = "https://lnovel.animes.garden";
const customUrl = "https://custom-books.example.test";
const sourceConfigId = "builtin:lnovel";
const workId = 4649;
const workTitle = "玩乐关系";
const author = "葵关南";
const workPath = `/api/bili/novel/${workId}`;
const canonicalWorkUrl = `${baseUrl}/bili/novel/${workId}`;
const workUrl = `${canonicalWorkUrl}?tracking=fixture`;
const volumes = [
  { nid: workId, vid: 464901, title: "玩乐关系 1（测试卷）" },
  { nid: workId, vid: 464902, title: "玩乐关系 2（测试卷）" },
];

async function mockCatalogue(page: Page, enabled: boolean, returnedId = workId) {
  await page.addInitScript(({ baseUrl, customUrl, sourceConfigId, enabled }) => {
    const stamp = "2026-11-30T00:00:00.000Z";
    localStorage.setItem("acgn-hub.source-configs.v1", JSON.stringify([{
      id: "custom:lnovel", type: "lnovel", name: "自定义轻小说目录",
      url: customUrl, enabled: true, createdAt: stamp, updatedAt: stamp,
    }, {
      id: sourceConfigId, type: "lnovel", name: "LNovel 中文轻小说",
      url: baseUrl, enabled, createdAt: stamp, updatedAt: stamp,
    }]));
  }, { baseUrl, customUrl, sourceConfigId, enabled });
  const requests: URL[] = [];
  const otherSearches: string[] = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if ((url.hostname === "api.bgm.tv" && url.pathname.startsWith("/v0/search/")) ||
      (url.hostname === "api.vndb.org" && url.pathname === "/kana/vn") ||
      url.origin === customUrl ||
      (url.hostname === "api.mangadex.org" && url.pathname.startsWith("/manga"))) otherSearches.push(url.href);
  });
  await page.route(`${baseUrl}/**`, (route) => {
    const url = new URL(route.request().url());
    requests.push(url);
    if (url.pathname !== workPath) return route.fulfill({ status: 404, json: { ok: false, data: null } });
    return route.fulfill({ json: {
      ok: true,
      data: { nid: returnedId, name: workTitle, authors: [{ name: author, position: "author" }], volumes },
    } });
  });
  return { requests, otherSearches };
}

async function submitGlobalWorkLink(page: Page): Promise<void> {
  await page.goto("/#/resources?type=manga&provider=mangadex");
  await expect(page.getByRole("button", { name: "漫画", exact: true })).toHaveClass(/active/);
  const globalSearch = page.getByRole("textbox", { name: "全局搜索作品", exact: true });
  await globalSearch.fill(workUrl);
  await globalSearch.press("Enter");

  await expect(page).toHaveURL((url) => {
    const [path, query] = url.hash.slice(1).split("?");
    const params = new URLSearchParams(query);
    return path === "/resources" && params.get("type") === "novel" && params.get("provider") === "lnovel" &&
      params.get("q") === canonicalWorkUrl && !params.has("lookup");
  });
  await expect(page.getByRole("button", { name: "小说", exact: true })).toHaveClass(/active/);
  await expect(page.getByRole("combobox", { name: "检索来源" })).toHaveValue(sourceConfigId);
  await expect(page.getByRole("searchbox", { name: "作品名称 / 来源作品 ID" })).toHaveValue(canonicalWorkUrl);
}

test("a global LNovel work link retrieves its candidate before showing volumes for the selected work", async ({ page }) => {
  const { requests, otherSearches } = await mockCatalogue(page, true);
  await submitGlobalWorkLink(page);

  const card = page.getByRole("region", { name: "来源作品候选" }).getByRole("article").filter({
    has: page.getByRole("heading", { name: workTitle, exact: true }),
  });
  await expect(card).toBeVisible();
  await expect(card).toContainText(`作者：${author}`);
  await expect(page.getByRole("region", { name: "作品资源", exact: true })).toHaveCount(0);
  expect(requests.map(({ pathname }) => pathname)).toEqual([workPath]);
  expect(requests[0].search).toBe("");
  expect(otherSearches).toEqual([]);

  await card.getByRole("button", { name: `选择 ${workTitle} 并查看资源`, exact: true }).click();
  const panel = page.getByRole("region", { name: "作品资源", exact: true });
  await expect(panel).toHaveAttribute("data-total", String(volumes.length));
  await expect(panel.locator(".subject-resource-item strong")).toHaveText(volumes.map(({ title }) => `${workTitle} · ${title}`));
  expect(requests.every(({ pathname }) => pathname === workPath)).toBe(true);
  await expect(page).toHaveURL(/#\/media\/source/);
  const mediaId = decodeURIComponent(new URL(page.url()).hash.split("?")[0].slice("#/media/".length));
  const savedWorks = await page.evaluate(() => JSON.parse(localStorage.getItem("acgn-hub.media-library.v1") ?? "[]"));
  expect(savedWorks).toEqual(expect.arrayContaining([expect.objectContaining({
    id: mediaId, title: workTitle,
    metadata: expect.objectContaining({ sourceConfigId, sourceItemId: String(workId), sourceQuery: canonicalWorkUrl }),
  })]));
});

test("a global LNovel work link waits for explicit consent when the source is disabled", async ({ page }) => {
  const { requests, otherSearches } = await mockCatalogue(page, false);
  await submitGlobalWorkLink(page);
  const enable = page.getByRole("button", { name: "启用此来源并搜索", exact: true });
  await expect(enable).toBeVisible();
  expect(requests).toHaveLength(0);
  expect(otherSearches).toEqual([]);

  await enable.click();
  await expect(page.getByRole("region", { name: "来源作品候选" }).getByRole("heading", { name: workTitle, exact: true })).toBeVisible();
  expect(requests.map(({ pathname }) => pathname)).toEqual([workPath]);
});

test("a global LNovel work link rejects a catalogue response for a different novel ID", async ({ page }) => {
  const { requests, otherSearches } = await mockCatalogue(page, true, 4650);
  await submitGlobalWorkLink(page);
  await expect(page.getByRole("alert").filter({ hasText: "LNovel 作品身份不匹配" })).toBeVisible();
  await expect(page.getByRole("region", { name: "来源作品候选" })).toHaveCount(0);
  expect(requests.map(({ pathname }) => pathname)).toEqual([workPath]);
  expect(otherSearches).toEqual([]);
});
