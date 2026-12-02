import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures";

const novelId = 573423;
const novelTitle = "玩乐关系";
const originalNovelTitle = "あそびのかんけい";
const novelDetailTag = "作品链接固定标签";
const gameId = "v932467";
const gameTitle = "星光档案馆";
const gameDeveloper = "链接测试工作室";

function observeBangumiSearches(page: Page): string[] {
  const searches: string[] = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (url.origin === "https://api.bgm.tv" && url.pathname.startsWith("/v0/search/")) searches.push(url.pathname);
  });
  return searches;
}

async function submitGlobalLink(page: Page, value: string): Promise<void> {
  const search = page.getByRole("textbox", { name: "全局搜索作品", exact: true });
  await search.fill(value);
  await search.press("Enter");
}

test("the global search opens a Bangumi subject by its ID and keeps the reviewed title", async ({ page }) => {
  const searches = observeBangumiSearches(page);
  const subjectPath = `/v0/subjects/${novelId}`;
  const subjectRequests: string[] = [];
  await page.route(`https://api.bgm.tv${subjectPath}**`, (route) => {
    const pathname = new URL(route.request().url()).pathname;
    subjectRequests.push(pathname);
    if (pathname !== subjectPath) return route.fulfill({ json: [] });
    return route.fulfill({ json: {
      id: novelId, type: 1, name: originalNovelTitle, name_cn: "玩玩的恋爱关系", platform: "小说",
      tags: [{ name: novelDetailTag, count: 3 }],
    } });
  });

  await page.goto("/#/resources?type=novel");
  await submitGlobalLink(page, `https://bgm.tv/subject/${novelId}?tracking=fixture`);

  await expect(page).toHaveURL(new RegExp(`#/media/bangumi%3A${novelId}$`, "i"));
  await expect(page.getByRole("heading", { name: novelTitle, level: 1, exact: true })).toBeVisible();
  await expect(page.getByText(novelDetailTag, { exact: true }).first()).toBeVisible();
  expect(new Set(subjectRequests)).toEqual(new Set([subjectPath, `${subjectPath}/characters`, `${subjectPath}/persons`]));
  expect(searches).toEqual([]);
});

test("the work search opens a VNDB link using the record ID for each metadata request", async ({ page }) => {
  const bangumiSearches = observeBangumiSearches(page);
  const vnFilters: unknown[] = [];
  const characterFilters: unknown[] = [];
  await page.route("https://api.vndb.org/kana/vn", (route) => {
    const request = route.request().postDataJSON() as { filters: unknown; fields: string };
    vnFilters.push(request.filters);
    const richDetails = request.fields.includes("developers{");
    return route.fulfill({ json: { more: false, results: [{
      id: gameId,
      title: gameTitle,
      ...(richDetails ? { developers: [{ name: gameDeveloper }] } : {}),
    }] } });
  });
  await page.route("https://api.vndb.org/kana/character", (route) => {
    characterFilters.push((route.request().postDataJSON() as { filters: unknown }).filters);
    return route.fulfill({ json: { results: [], more: false } });
  });

  await page.goto("/#/search?type=novel");
  await page.getByRole("searchbox", { name: "小说名称", exact: true }).fill(`https://vndb.org/${gameId}#details`);
  await page.getByRole("button", { name: "搜索", exact: true }).click();

  await expect(page).toHaveURL(new RegExp(`#/media/vndb%3A${gameId}$`, "i"));
  await expect(page.getByRole("heading", { name: gameTitle, level: 1, exact: true })).toBeVisible();
  await expect(page.getByText(gameDeveloper, { exact: true }).first()).toBeVisible();
  expect(vnFilters.length).toBeGreaterThan(0);
  for (const filters of vnFilters) expect(filters).toEqual(["id", "=", gameId]);
  expect(characterFilters).toEqual([["vn", "=", ["id", "=", gameId]]]);
  expect(bangumiSearches).toEqual([]);
});

test("opening a Bangumi link rejects another work returned by the subject endpoint", async ({ page }) => {
  const expectedId = 932468;
  const wrongTitle = "目录返回的其他作品";
  const subjectPath = `/v0/subjects/${expectedId}`;
  const requests: string[] = [];
  const searches = observeBangumiSearches(page);
  await page.route(`https://api.bgm.tv${subjectPath}**`, (route) => {
    requests.push(new URL(route.request().url()).pathname);
    return route.fulfill({ json: { id: expectedId + 1, type: 2, name: wrongTitle, name_cn: wrongTitle, platform: "TV" } });
  });

  await page.goto("/#/settings");
  await submitGlobalLink(page, `https://bgm.tv/subject/${expectedId}`);

  await expect(page).toHaveURL(new RegExp(`#/media/bangumi%3A${expectedId}$`, "i"));
  await expect(page.getByRole("alert").filter({ hasText: "这次没能打开作品" })).toContainText(/ID|身份/);
  await expect(page.getByRole("heading", { name: wrongTitle, exact: true })).toHaveCount(0);
  expect(requests).toEqual([subjectPath]);
  expect(searches).toEqual([]);
});

test("the work search routes an official LNovel link to its resource catalogue without a keyword query", async ({ page }) => {
  const searches = observeBangumiSearches(page);
  const workLink = `https://lnovel.animes.garden/bili/novel/4649`;
  const sourceRequests: string[] = [];
  await page.route("https://lnovel.animes.garden/**", (route) => {
    sourceRequests.push(route.request().url());
    return route.fulfill({ status: 404, json: { ok: false, data: null } });
  });

  await page.goto("/#/search?type=manga");
  await page.getByRole("searchbox", { name: "漫画名称", exact: true }).fill(`${workLink}?tracking=fixture`);
  await page.getByRole("button", { name: "搜索", exact: true }).click();

  await expect(page).toHaveURL((url) => {
    const [path, query] = url.hash.slice(1).split("?");
    const params = new URLSearchParams(query);
    return path === "/resources" && params.get("type") === "novel" && params.get("provider") === "lnovel"
      && params.get("q") === workLink && !params.has("lookup");
  });
  await expect(page.getByRole("combobox", { name: "检索来源", exact: true })).toHaveValue("builtin:lnovel");
  await expect(page.getByRole("button", { name: "启用此来源并搜索", exact: true })).toBeVisible();
  expect(searches).toEqual([]);
  expect(sourceRequests).toEqual([]);
});
