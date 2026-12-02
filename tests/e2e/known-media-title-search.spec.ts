import { test, expect } from "./fixtures";
import type { Page } from "@playwright/test";

const titlesKey = "acgn-hub.media-titles.v1";
const resultHref = (id: number) => "#/media/" + encodeURIComponent(`bangumi:${id}`);
const searchHref = (keyword: string) => "/#/search?type=novel&q=" + encodeURIComponent(keyword);

async function importDisplayName(page: Page, id: number, title: string) {
  await page.goto("/#/settings");
  await page.getByText("显示名称备份", { exact: true }).click();
  await page.getByLabel("选择显示名称备份文件", { exact: true }).setInputFiles({
    name: "acgn-hub-display-names.json", mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify({
      format: "acgn-hub.display-names", version: 1, preferences: [{ id: `bangumi:${id}`, title }],
    })),
  });
  await page.getByRole("button", { name: "导入显示名称", exact: true }).click();
  await expect(page.getByText(/已导入 1 个显示名称/)).toBeVisible();
}

test("a restored title finds its original work while keeping a catalogue homonym separate", async ({ page }) => {
  const preferred = "雾港来信";
  const restored = { id: 9997101, type: 1, name: "霧の港から届いた手紙", name_cn: "来自雾港的信", platform: "小说" };
  const homonym = { id: 9997102, type: 1, name: "主人公が読む手紙", name_cn: preferred, platform: "小说" };
  let keywordSearches = 0;
  await page.route("https://api.bgm.tv/v0/search/subjects?**", (route) => {
    const { keyword } = route.request().postDataJSON() as { keyword: string };
    keywordSearches++;
    const data = keyword === preferred ? [homonym] : [];
    return route.fulfill({ json: { data, total: data.length, limit: 30, offset: 0 } });
  });
  await page.route("https://api.bgm.tv/v0/search/persons?**", (route) =>
    route.fulfill({ json: { data: [], total: 0, limit: 10, offset: 0 } }));
  let lookups = 0;
  await page.route(`https://api.bgm.tv/v0/subjects/${restored.id}`, (route) => {
    lookups++;
    return route.fulfill({ json: restored });
  });

  await page.goto(searchHref(preferred));
  const region = page.getByRole("region", { name: "作品搜索结果", exact: true });
  const matches = region.getByRole("link", { name: preferred, exact: true });
  await expect(matches).toHaveAttribute("href", resultHref(homonym.id));
  await expect(page.getByRole("button", { name: "搜索", exact: true })).toBeEnabled();
  await importDisplayName(page, restored.id, preferred);

  await page.goto(searchHref(preferred));
  await expect(matches).toHaveCount(2);
  const hrefs = await matches.evaluateAll((links) => links.map((link) => link.getAttribute("href")));
  expect(hrefs).toEqual(expect.arrayContaining([resultHref(restored.id), resultHref(homonym.id)]));
  await expect(region.getByText(restored.name, { exact: true })).toBeVisible();
  await expect(region.getByText(homonym.name, { exact: true })).toBeVisible();
  expect(lookups).toBe(1);
  expect(keywordSearches).toBe(1);
});

test("returning to search drops a reverted personal name and keeps the catalogue homonym", async ({ page }) => {
  const preferred = "北斗纸盒";
  const renamed = { id: 9997191, type: 1, name: "霧を渡る夜話", name_cn: "雾桥夜话", platform: "小说" };
  const homonym = { id: 9997192, type: 1, name: "北の紙箱", name_cn: preferred, platform: "小说" };
  await page.addInitScript(({ key, id, title }) => {
    localStorage.setItem(key, JSON.stringify([[`bangumi:${id}`, { preferred: title, sourceTitles: [] }]]));
  }, { key: titlesKey, id: renamed.id, title: preferred });
  await page.route("https://api.bgm.tv/v0/search/subjects?**", (route) =>
    route.fulfill({ json: { data: [homonym], total: 1, limit: 30, offset: 0 } }));
  await page.route("https://api.bgm.tv/v0/search/persons?**", (route) =>
    route.fulfill({ json: { data: [], total: 0, limit: 10, offset: 0 } }));
  await page.route(`https://api.bgm.tv/v0/subjects/${renamed.id}`, (route) => route.fulfill({ json: renamed }));

  await page.goto(searchHref(preferred));
  const region = page.getByRole("region", { name: "作品搜索结果", exact: true });
  const renamedLink = region.locator(`.subject-name[href="${resultHref(renamed.id)}"]`);
  const homonymLink = region.locator(`.subject-name[href="${resultHref(homonym.id)}"]`);
  await expect(renamedLink).toHaveText(preferred);
  await expect(homonymLink).toHaveText(preferred);
  await expect.poll(() => page.evaluate(() => JSON.parse(sessionStorage.getItem("acgn-hub.search-view.v1") ?? "{}").candidates?.length)).toBe(2);

  await renamedLink.click();
  await page.getByRole("button", { name: "选择显示名称", exact: true }).click();
  await page.getByRole("button", { name: "使用默认名称", exact: true }).click();
  await expect(page.getByRole("heading", { name: renamed.name_cn, exact: true, level: 1 })).toBeVisible();
  await page.goBack();
  await expect(homonymLink).toHaveText(preferred);
  await expect(renamedLink).toHaveCount(0);
});

test("a saved author credit does not keep a personal-name hit after another tab withdraws it", async ({ page, context }) => {
  const query = "雨巷灯笼";
  const renamed = { id: 9997171, type: 1, name: "朝の花畑", name_cn: "清晨花田", platform: "小说" };
  const homonym = { id: 9997172, type: 1, name: "路地の提灯", name_cn: query, platform: "小说" };
  const person = { id: 9997173, name: query };
  const authored = { id: 9997174, type: 1, name: "山のオルゴール", name_cn: "山间八音盒", platform: "小说" };
  // A work collected from a previous author search can retain that author
  // credit in the library, even when the new query matches only its nickname.
  const saved = {
    id: `bangumi:${renamed.id}`, type: "novel", title: renamed.name_cn, originalTitle: renamed.name, aliases: [],
    externalIds: [{ provider: "bangumi", value: String(renamed.id) }],
    metadata: { authorId: "9997170", authorName: "月河作家", authorRole: "作者" },
  };
  await page.addInitScript((media) => {
    localStorage.setItem("acgn-hub.media-library.v1", JSON.stringify([media]));
  }, saved);
  const requests = { keywords: 0, people: 0, works: 0, titleLookups: 0 };
  await page.route("https://api.bgm.tv/v0/search/subjects?**", (route) => {
    requests.keywords++;
    return route.fulfill({ json: { data: [homonym], total: 1, limit: 30, offset: 0 } });
  });
  await page.route("https://api.bgm.tv/v0/search/persons?**", (route) => {
    requests.people++;
    return route.fulfill({ json: { data: [person], total: 1, limit: 20, offset: 0 } });
  });
  await page.route(`https://api.bgm.tv/v0/persons/${person.id}/subjects`, (route) => {
    requests.works++;
    return route.fulfill({ json: [{ ...authored, staff: "作者" }] });
  });
  await page.route(`https://api.bgm.tv/v0/subjects/${authored.id}`, (route) => route.fulfill({ json: authored }));
  await page.route(`https://api.bgm.tv/v0/subjects/${renamed.id}`, (route) => {
    requests.titleLookups++;
    return route.fulfill({ json: renamed });
  });

  await page.goto(searchHref(query));
  const originalUrl = page.url();
  const region = page.getByRole("region", { name: "作品搜索结果", exact: true });
  const nameLink = (id: number) => region.locator(`.subject-name[href="${resultHref(id)}"]`);
  const resultCard = (id: number) => region.getByRole("article")
    .filter({ has: page.locator(`.subject-name[href="${resultHref(id)}"]`) });
  await expect(nameLink(homonym.id)).toHaveText(query);
  await expect(nameLink(authored.id)).toHaveText(authored.name_cn);
  await expect(nameLink(renamed.id)).toHaveCount(0);

  const editor = await context.newPage();
  const origin = new URL(originalUrl).origin;
  try {
    await editor.route("**/*", (route) => {
      const url = new URL(route.request().url());
      if (url.origin === origin) return route.continue();
      if (url.origin === "https://api.bgm.tv" && url.pathname === `/v0/subjects/${renamed.id}`) return route.fulfill({ json: renamed });
      return route.fulfill({ json: [] });
    });
    await importDisplayName(editor, renamed.id, query);
    await expect(nameLink(renamed.id)).toHaveText(query);
    await expect(nameLink(homonym.id)).toHaveText(query);
    await expect(resultCard(authored.id)).toContainText("作者：" + person.name);
    await expect.poll(() => page.evaluate(() => JSON.parse(sessionStorage.getItem("acgn-hub.search-view.v1") ?? "{}").candidates?.length)).toBe(3);
    const oldView = await page.evaluate(() => sessionStorage.getItem("acgn-hub.search-view.v1")!);
    expect(requests.titleLookups).toBe(0);

    await editor.goto(`/${resultHref(renamed.id)}`);
    await expect(editor.getByRole("heading", { name: query, level: 1, exact: true })).toBeVisible();
    await editor.getByRole("button", { name: "选择显示名称", exact: true }).click();
    await editor.getByRole("button", { name: "使用默认名称", exact: true }).click();
    await expect(editor.getByRole("heading", { name: renamed.name_cn, level: 1, exact: true })).toBeVisible();

    await expect(nameLink(renamed.id)).toHaveCount(0);
    await expect(nameLink(homonym.id)).toHaveText(query);
    await expect(nameLink(authored.id)).toBeVisible();
    await expect(page).toHaveURL(originalUrl);
    expect(requests).toEqual({ keywords: 1, people: 1, works: 1, titleLookups: 0 });

    await page.evaluate((savedView) => sessionStorage.setItem("acgn-hub.search-view.v1", savedView), oldView);
    await page.reload();
    await expect(nameLink(homonym.id)).toHaveText(query);
    await expect(resultCard(authored.id)).toContainText("作者：" + person.name);
    await expect(nameLink(renamed.id)).toHaveCount(0);
    expect(requests).toEqual({ keywords: 1, people: 1, works: 1, titleLookups: 0 });

    await page.evaluate((savedView) => {
      const legacy = JSON.parse(savedView);
      for (const candidate of legacy.candidates) {
        if (candidate.reason === "author") candidate.reason = "exact";
      }
      sessionStorage.setItem("acgn-hub.search-view.v1", JSON.stringify(legacy));
    }, oldView);
    await page.reload();
    await expect(resultCard(authored.id)).toContainText("作者：" + person.name);
    await expect(nameLink(homonym.id)).toHaveText(query);
    await expect(nameLink(renamed.id)).toHaveCount(0);
    expect(requests).toEqual({ keywords: 1, people: 2, works: 2, titleLookups: 0 });
  } finally {
    await editor.close();
  }
});

test("a delayed ID response cannot restore a name removed in another tab", async ({ page, context }) => {
  const query = "银铃小径";
  const withdrawn = { id: 9997175, type: 1, name: "遠い海から", name_cn: "来自远海", platform: "小说" };
  const retained = { id: 9997176, type: 1, name: "冬の時計", name_cn: "冬日时钟", platform: "小说" };
  let keywordRequests = 0;
  let releaseLookup = () => {};
  const lookupResponse = new Promise<void>((resolve) => { releaseLookup = resolve; });
  let lookupStarted = false;
  let lookupSettled = false;
  await page.route("https://api.bgm.tv/v0/search/subjects?**", (route) => {
    keywordRequests++;
    return route.fulfill({ json: { data: [], total: 0, limit: 30, offset: 0 } });
  });
  await page.route("https://api.bgm.tv/v0/search/persons?**", (route) =>
    route.fulfill({ json: { data: [], total: 0, limit: 20, offset: 0 } }));
  await page.route(`https://api.bgm.tv/v0/subjects/${withdrawn.id}`, async (route) => {
    lookupStarted = true;
    await lookupResponse;
    await route.fulfill({ json: withdrawn }).catch(() => undefined);
    lookupSettled = true;
  });
  await page.route(`https://api.bgm.tv/v0/subjects/${retained.id}`, (route) => route.fulfill({ json: retained }));

  await page.goto(searchHref(query));
  await expect(page.getByRole("heading", { name: "这次没有找到", exact: true })).toBeVisible();
  const originalUrl = page.url();
  await page.evaluate(({ href, titlesKey, mediaId }) => {
    new MutationObserver((mutations) => {
      for (const mutation of mutations) {
        for (const node of mutation.addedNodes) {
          if (node instanceof Element && (node.getAttribute("href") === href || node.querySelector(`a[href="${href}"]`))) {
            document.documentElement.dataset.staleTitleInserted = "true";
          }
        }
      }
    }).observe(document.body, { subtree: true, childList: true });
    window.addEventListener("storage", (event) => {
      if (event.key !== titlesKey || !event.oldValue) return;
      const previous = new Map<string, { preferred?: string }>(JSON.parse(event.oldValue));
      const current = new Map<string, { preferred?: string }>(JSON.parse(event.newValue ?? "[]"));
      if (previous.get(mediaId)?.preferred && !current.get(mediaId)?.preferred) {
        document.documentElement.dataset.titleWithdrawalObserved = "true";
      }
    });
  }, { href: resultHref(withdrawn.id), titlesKey, mediaId: `bangumi:${withdrawn.id}` });

  const editor = await context.newPage();
  const origin = new URL(originalUrl).origin;
  try {
    await editor.route("**/*", (route) => {
      const url = new URL(route.request().url());
      if (url.origin === origin) return route.continue();
      if (url.origin === "https://api.bgm.tv" && url.pathname === `/v0/subjects/${withdrawn.id}`) return route.fulfill({ json: withdrawn });
      return route.fulfill({ json: [] });
    });
    await importDisplayName(editor, withdrawn.id, query);
    await expect.poll(() => lookupStarted).toBe(true);
    await editor.goto(`/${resultHref(withdrawn.id)}`);
    await editor.getByRole("button", { name: "选择显示名称", exact: true }).click();
    await editor.getByRole("button", { name: "使用默认名称", exact: true }).click();
    await expect(editor.getByRole("heading", { name: withdrawn.name_cn, exact: true, level: 1 })).toBeVisible();
    await expect(page.locator("html")).toHaveAttribute("data-title-withdrawal-observed", "true");

    releaseLookup();
    await expect.poll(() => lookupSettled).toBe(true);
    await importDisplayName(editor, retained.id, query);
    const region = page.getByRole("region", { name: "作品搜索结果", exact: true });
    await expect(region.locator(".subject-name")).toHaveAttribute("href", resultHref(retained.id));
    await expect(page.locator("html")).not.toHaveAttribute("data-stale-title-inserted", "true");
    await expect(page).toHaveURL(originalUrl);
    expect(keywordRequests).toBe(1);
  } finally {
    releaseLookup();
    await editor.close();
  }
});

test("a new personal name can still match after six earlier IDs were rejected", async ({ page, context }) => {
  const query = "石阶回音";
  const rejected = [9997181, 9997182, 9997183, 9997184, 9997185, 9997186];
  const match = { id: 9997187, type: 1, name: "窓辺の月", name_cn: "窗畔月色", platform: "小说" };
  await page.addInitScript(({ key, ids, title }) => {
    localStorage.setItem(key, JSON.stringify(ids.map((id) => [`bangumi:${id}`, { preferred: title, sourceTitles: [] }])));
  }, { key: titlesKey, ids: rejected, title: query });

  let keywordRequests = 0;
  const lookups: number[] = [];
  await page.route("https://api.bgm.tv/v0/search/subjects?**", (route) => {
    keywordRequests++;
    return route.fulfill({ json: { data: [], total: 0, limit: 30, offset: 0 } });
  });
  await page.route("https://api.bgm.tv/v0/search/persons?**", (route) =>
    route.fulfill({ json: { data: [], total: 0, limit: 20, offset: 0 } }));
  await page.route(/^https:\/\/api\.bgm\.tv\/v0\/subjects\/\d+$/, (route) => {
    const id = Number(route.request().url().split("/").at(-1));
    lookups.push(id);
    return route.fulfill({ json: id === match.id ? match : { id, type: 2, name: "別のテレビ番組", name_cn: query, platform: "TV" } });
  });

  await page.goto(searchHref(query));
  const originalUrl = page.url();
  await expect.poll(() => lookups).toEqual(rejected);
  await expect(page.getByRole("heading", { name: "这次没有找到", exact: true })).toBeVisible();
  const editor = await context.newPage();
  const origin = new URL(originalUrl).origin;
  try {
    await editor.route("**/*", (route) => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
    await importDisplayName(editor, match.id, query);

    const region = page.getByRole("region", { name: "作品搜索结果", exact: true });
    await expect(region.locator(".subject-name")).toHaveAttribute("href", resultHref(match.id));
    await expect(page).toHaveURL(originalUrl);
    expect(lookups).toEqual([...rejected, match.id]);
    expect(keywordRequests).toBe(1);
  } finally {
    await editor.close();
  }
});

test("remembered aliases supplement only an exact catalogue identity in the selected category", async ({ page }) => {
  const alias = "晚星邮局";
  const novel = { id: 9997111, type: 1, name: "夜の郵便局", name_cn: "夜间邮局", platform: "小说" };
  const anime = { id: 9997112, type: 2, name: "別の郵便局", name_cn: "同名动画", platform: "TV" };
  const wrongId = { id: 9997114, type: 1, name: "無関係な本", name_cn: alias, platform: "小说" };
  const unrequested = 9997115;
  await page.addInitScript(({ key, ids, alias, unrequested }) => {
    localStorage.setItem(key, JSON.stringify([
      ...ids.map((id) => [`bangumi:${id}`, { sourceTitles: [alias] }]),
      [`bangumi:${unrequested}`, { sourceTitles: [alias + "故事集"] }],
    ]));
  }, { key: titlesKey, ids: [novel.id, anime.id, 9997113], alias, unrequested });
  await page.route("https://api.bgm.tv/v0/search/subjects?**", (route) =>
    route.fulfill({ json: { data: [], total: 0, limit: 30, offset: 0 } }));
  await page.route("https://api.bgm.tv/v0/search/persons?**", (route) =>
    route.fulfill({ json: { data: [], total: 0, limit: 10, offset: 0 } }));
  const subjectLookups: number[] = [];
  const subjects = new Map([[novel.id, novel], [anime.id, anime], [9997113, wrongId]]);
  await page.route(/^https:\/\/api\.bgm\.tv\/v0\/subjects\/\d+$/, (route) => {
    const id = Number(route.request().url().split("/").at(-1));
    subjectLookups.push(id);
    const subject = subjects.get(id);
    return subject ? route.fulfill({ json: subject }) : route.fulfill({ status: 404, json: {} });
  });

  await page.goto(searchHref(alias));
  const region = page.getByRole("region", { name: "作品搜索结果", exact: true });
  await expect(region.getByRole("link", { name: novel.name_cn, exact: true })).toHaveAttribute("href", resultHref(novel.id));
  await expect(page.getByText("已显示部分作品，正在补充关联结果…", { exact: true })).toHaveCount(0);
  await expect(region.getByRole("article")).toHaveCount(1);
  expect(subjectLookups.sort()).toEqual([novel.id, anime.id, 9997113]);
});

test("a simplified query finds separate saved works with ambiguous traditional spellings", async ({ page }) => {
  const query = "发卡风波";
  const first = { id: 9997161, type: 1, name: "カード発行騒動", name_cn: "新卡风波", platform: "小说" };
  const second = { id: 9997162, type: 1, name: "髪飾りを巡る事件", name_cn: "发饰谜案", platform: "小说" };
  const titles: [number, string][] = [[first.id, "發卡風波"], [second.id, "髮卡風波"]];
  await page.addInitScript(({ key, titles }) => {
    localStorage.setItem(key, JSON.stringify(titles.map(([id, preferred]) => [`bangumi:${id}`, { preferred, sourceTitles: [] }])));
  }, { key: titlesKey, titles });
  await page.route("https://api.bgm.tv/v0/search/subjects?**", (route) =>
    route.fulfill({ json: { data: [], total: 0, limit: 30, offset: 0 } }));
  await page.route("https://api.bgm.tv/v0/search/persons?**", (route) =>
    route.fulfill({ json: { data: [], total: 0, limit: 10, offset: 0 } }));
  const lookups: number[] = [];
  for (const subject of [first, second]) {
    await page.route(`https://api.bgm.tv/v0/subjects/${subject.id}`, (route) => {
      lookups.push(subject.id);
      return route.fulfill({ json: subject });
    });
  }

  await page.goto(searchHref(query));
  const region = page.getByRole("region", { name: "作品搜索结果", exact: true });
  for (const [id, preferred] of titles) {
    await expect(region.getByRole("link", { name: preferred, exact: true })).toHaveAttribute("href", resultHref(id));
  }
  await expect(page.getByRole("button", { name: "搜索", exact: true })).toBeEnabled();
  await expect(region.getByRole("article")).toHaveCount(2);
  expect(lookups.sort()).toEqual([first.id, second.id]);
});

test("a known title appears before a slow keyword search and its late homonyms stay separate", async ({ page }) => {
  const preferred = "雪庭来信";
  const known = { id: 9997141, type: 1, name: "雪の庭からの手紙", name_cn: "雪庭的信", platform: "小说" };
  const homonym = { id: 9997142, type: 1, name: "庭に届いた知らせ", name_cn: preferred, platform: "小说" };
  await page.addInitScript(({ key, title, id }) => {
    localStorage.setItem(key, JSON.stringify([[`bangumi:${id}`, { preferred: title, sourceTitles: [] }]]));
  }, { key: titlesKey, title: preferred, id: known.id });

  let release = () => {};
  const keywordResponse = new Promise<void>((resolve) => { release = resolve; });
  let keywordRequested = false;
  await page.route("https://api.bgm.tv/v0/search/subjects?**", async (route) => {
    keywordRequested = true;
    await keywordResponse;
    return route.fulfill({ json: { data: [known, homonym], total: 2, limit: 30, offset: 0 } });
  });
  await page.route("https://api.bgm.tv/v0/search/persons?**", (route) =>
    route.fulfill({ json: { data: [], total: 0, limit: 10, offset: 0 } }));
  await page.route(`https://api.bgm.tv/v0/subjects/${known.id}`, (route) =>
    route.fulfill({ json: known }));

  const region = page.getByRole("region", { name: "作品搜索结果", exact: true });
  const matches = region.getByRole("link", { name: preferred, exact: true });
  try {
    await page.goto(searchHref(preferred));
    await expect.poll(() => keywordRequested).toBe(true);
    await expect(matches).toHaveAttribute("href", resultHref(known.id));
    await expect(region.getByRole("article")).toHaveCount(1);
  } finally {
    release();
  }

  await expect(region.getByRole("article")).toHaveCount(2);
  const hrefs = await matches.evaluateAll((links) => links.map((link) => link.getAttribute("href")).sort());
  expect(hrefs).toEqual([resultHref(known.id), resultHref(homonym.id)].sort());
  await expect(region.getByText(known.name, { exact: true })).toBeVisible();
  await expect(region.getByText(homonym.name, { exact: true })).toBeVisible();
});

test("a keyword match finishes search while its redundant ID lookup is still pending", async ({ page }) => {
  const preferred = "栖霞夜话";
  const known = { id: 9997151, type: 1, name: "夕霞の物語", name_cn: "晚霞故事", platform: "小说" };
  await page.addInitScript(({ key, title, id }) => {
    localStorage.setItem(key, JSON.stringify([[`bangumi:${id}`, { preferred: title, sourceTitles: [] }]]));
  }, { key: titlesKey, title: preferred, id: known.id });

  let releaseKeyword = () => {};
  const keywordResponse = new Promise<void>((resolve) => { releaseKeyword = resolve; });
  let releaseLookup = () => {};
  const lookupResponse = new Promise<void>((resolve) => { releaseLookup = resolve; });
  let keywordRequested = false;
  let lookupRequested = false;
  await page.route("https://api.bgm.tv/v0/search/subjects?**", async (route) => {
    keywordRequested = true;
    await keywordResponse;
    return route.fulfill({ json: { data: [known], total: 1, limit: 30, offset: 0 } });
  });
  await page.route("https://api.bgm.tv/v0/search/persons?**", (route) =>
    route.fulfill({ json: { data: [], total: 0, limit: 10, offset: 0 } }));
  await page.route(`https://api.bgm.tv/v0/subjects/${known.id}`, async (route) => {
    lookupRequested = true;
    await lookupResponse;
    return route.fulfill({ json: known });
  });

  try {
    await page.goto(searchHref(preferred));
    await expect.poll(() => keywordRequested && lookupRequested).toBe(true);
    releaseKeyword();
    const region = page.getByRole("region", { name: "作品搜索结果", exact: true });
    await expect(region.getByRole("link", { name: preferred, exact: true })).toHaveAttribute("href", resultHref(known.id));
    await expect(page.getByRole("button", { name: "搜索", exact: true })).toBeEnabled({ timeout: 4_000 });
  } finally {
    releaseKeyword();
    releaseLookup();
  }
});

test("a reviewed alias finds its catalogue ID before keyword search on a fresh profile", async ({ page }) => {
  const alias = "玩乐关系";
  const novel = { id: 573423, type: 1, name: "あそびのかんけい", name_cn: "玩玩的恋爱关系", platform: "小说" };
  let release = () => {};
  const keywordResponse = new Promise<void>((resolve) => { release = resolve; });
  let keywordRequested = false;
  let subjectLookups = 0;
  await page.route("https://api.bgm.tv/v0/search/subjects?**", async (route) => {
    keywordRequested = true;
    await keywordResponse;
    return route.fulfill({ json: { data: [], total: 0, limit: 30, offset: 0 } });
  });
  await page.route("https://api.bgm.tv/v0/search/persons?**", (route) =>
    route.fulfill({ json: { data: [], total: 0, limit: 10, offset: 0 } }));
  await page.route(`https://api.bgm.tv/v0/subjects/${novel.id}`, (route) => {
    subjectLookups++;
    return route.fulfill({ json: novel });
  });

  const region = page.getByRole("region", { name: "作品搜索结果", exact: true });
  try {
    await page.goto(searchHref(alias));
    await expect.poll(() => keywordRequested).toBe(true);
    await expect(region.getByRole("link", { name: alias, exact: true })).toHaveAttribute("href", resultHref(novel.id));
  } finally {
    release();
  }

  await expect(page.getByRole("button", { name: "搜索", exact: true })).toBeEnabled();
  await expect(region.getByRole("article")).toHaveCount(1);
  expect(subjectLookups).toBe(1);
});

test("a missed Galgame alias is recovered with the recorded VNDB game ID", async ({ page }) => {
  const preferred = "玻璃月庭";
  const game = { id: "v9997121", title: "Glass Moon Garden" };
  await page.addInitScript(({ key, id, preferred }) => {
    localStorage.setItem(key, JSON.stringify([
      [`vndb:${id}`, { preferred, sourceTitles: [] }],
      ["bangumi:9997121", { preferred, sourceTitles: [] }],
    ]));
  }, { key: titlesKey, id: game.id, preferred });
  const idFilters: string[] = [];
  await page.route("https://api.vndb.org/kana/vn", (route) => {
    const { filters } = route.request().postDataJSON() as { filters: string[] };
    if (filters[0] === "id") idFilters.push(filters[2]);
    const results = filters[0] === "id" && filters[2] === game.id ? [game] : [];
    return route.fulfill({ json: { results, more: false } });
  });

  await page.goto("/#/search?type=visual_novel&q=" + encodeURIComponent(preferred));
  const region = page.getByRole("region", { name: "作品搜索结果", exact: true });
  await expect(region.getByRole("link", { name: preferred, exact: true }))
    .toHaveAttribute("href", "#/media/" + encodeURIComponent(`vndb:${game.id}`));
  expect(idFilters).toEqual([game.id]);
});

test("a cold search includes a saved work by its alias even when the catalogue returns nothing", async ({ page }) => {
  const alias = "风庭回声";
  const id = 9997131;
  const saved = {
    id: `bangumi:${id}`, type: "novel", title: "风声回响的庭院", aliases: [alias],
    externalIds: [{ provider: "bangumi", value: String(id) }], metadata: {},
  };
  await page.addInitScript((media) => {
    localStorage.setItem("acgn-hub.media-library.v1", JSON.stringify([media]));
  }, saved);
  await page.route("https://api.bgm.tv/v0/search/subjects?**", (route) =>
    route.fulfill({ json: { data: [], total: 0, limit: 30, offset: 0 } }));
  await page.route("https://api.bgm.tv/v0/search/persons?**", (route) =>
    route.fulfill({ json: { data: [], total: 0, limit: 10, offset: 0 } }));
  let detailLookups = 0;
  await page.route(`https://api.bgm.tv/v0/subjects/${id}`, (route) => {
    detailLookups++;
    return route.fulfill({ status: 404, json: {} });
  });

  await page.goto(searchHref(alias));
  const region = page.getByRole("region", { name: "作品搜索结果", exact: true });
  await expect(region.getByRole("link", { name: saved.title, exact: true })).toHaveAttribute("href", resultHref(id));
  await expect(page.getByText("已显示部分作品，正在补充关联结果…", { exact: true })).toHaveCount(0);
  expect(detailLookups).toBe(0);
});
