import { test, expect } from "./fixtures";

const title = "固定译名";
const originalTitle = "固定の小説";
const alternateTitle = "另一种译名";
const preferredTitle = "我熟悉的书名";
const subjectId = 999001;
const mediaId = `bangumi:${subjectId}`;
const mediaPath = `/#/media/${encodeURIComponent(mediaId)}`;
const libraryKey = "acgn-hub.media-library.v1";
const novelSource = "https://lnovel.animes.garden";
const subject = {
  id: subjectId, type: 1, name: originalTitle, name_cn: title, platform: "小说",
  date: "2025-05-20", images: { large: "https://lain.bgm.tv/example/preferred-title.jpg" },
  tags: [{ name: "轻小说", count: 20 }],
  infobox: [{ key: "别名", value: [{ v: alternateTitle }] }],
};

test("a personal display name follows the same work across detail, resource search and collection", async ({ page, mockNetwork }) => {
  await page.route("https://api.bgm.tv/v0/search/subjects?**", async (route) => {
    const { keyword } = route.request().postDataJSON() as { keyword: string };
    const data = keyword === title ? [subject] : [];
    await route.fulfill({ json: { data, total: data.length, limit: 30, offset: 0 } });
  });
  await page.route("https://api.bgm.tv/v0/search/persons?**", (route) =>
    route.fulfill({ json: { data: [], total: 0, limit: 10, offset: 0 } }));
  const savedMedia = {
    id: mediaId, type: "novel", title, originalTitle, aliases: [originalTitle, title, alternateTitle],
    externalIds: [{ provider: "bangumi", value: String(subjectId) }],
    metadata: { tracking: { status: "watching", episode: 4 } },
  };
  const savedJson = JSON.stringify([savedMedia]);
  await page.addInitScript(({ key, saved, url }) => {
    if (!localStorage.getItem(key)) localStorage.setItem(key, saved);
    const stamp = "2026-11-28T00:00:00Z";
    localStorage.setItem("acgn-hub.resource-source-migration.v18", "1");
    localStorage.setItem("acgn-hub.source-configs.v1", JSON.stringify([{
      id: "preferred-title-novels", type: "lnovel", name: "固定小说来源", url, enabled: true, createdAt: stamp, updatedAt: stamp,
    }]));
  }, { key: libraryKey, saved: savedJson, url: novelSource });
  await page.route(`https://api.bgm.tv/v0/subjects/${subjectId}`, (route) => route.fulfill({ json: subject }));
  const volume = { nid: 4649, vid: 100, title: "固定小说第一卷" };
  await page.route(`${novelSource}/api/bili/novels`, (route) => route.fulfill({ json: {
    ok: true, data: [{ nid: 4649, name: title }],
  } }));
  await page.route(`${novelSource}/api/bili/novel/4649`, (route) => route.fulfill({ json: {
    ok: true, data: { nid: 4649, name: title, volumes: [volume] },
  } }));

  await page.goto(mediaPath);
  await expect(page.getByRole("heading", { name: title, exact: true, level: 1 })).toBeVisible();
  await expect(page.getByText(originalTitle, { exact: true })).toBeVisible();
  await expect(page.getByText("已读 4 章", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: /查找资源/ }).click();
  const panel = page.getByRole("region", { name: "作品资源", exact: true });
  await expect(panel.getByLabel("资源检索词")).toHaveValue(title);
  await expect(panel.getByText(volume.title, { exact: false })).toBeVisible();

  await page.getByRole("button", { name: "选择显示名称", exact: true }).click();
  const input = page.getByLabel("偏好的名称", { exact: true });
  await page.getByRole("button", { name: alternateTitle, exact: true }).click();
  await expect(input).toHaveValue(alternateTitle);
  await input.fill(preferredTitle);
  await page.getByRole("button", { name: "保存显示名称", exact: true }).click();
  await expect(page.getByRole("heading", { name: preferredTitle, exact: true, level: 1 })).toBeVisible();
  await expect(panel.getByLabel("资源检索词")).toHaveValue(preferredTitle);
  await expect(page.getByText(originalTitle, { exact: true })).toBeVisible();

  await page.reload();
  await expect(page.getByRole("heading", { name: preferredTitle, exact: true, level: 1 })).toBeVisible();
  await expect(page.getByText("已读 4 章", { exact: true })).toBeVisible();
  await page.goto("/#/library");
  const collection = page.getByRole("region", { name: "收藏作品", exact: true });
  for (const name of [preferredTitle, title, alternateTitle]) {
    await page.getByRole("searchbox", { name: "搜索收藏作品" }).fill(name);
    await expect(collection.getByRole("link", { name: preferredTitle, exact: true }))
      .toHaveAttribute("href", mediaPath.slice(1));
  }
  for (const name of [preferredTitle, title]) {
    await page.goto(`/#/search?type=novel&q=${encodeURIComponent(name)}`);
    await expect(page.getByRole("region", { name: "作品搜索结果" }).getByRole("link", { name: preferredTitle, exact: true }))
      .toHaveAttribute("href", mediaPath.slice(1));
  }

  await page.goto(mediaPath);
  await page.getByRole("button", { name: "选择显示名称", exact: true }).click();
  await page.getByRole("button", { name: "使用默认名称", exact: true }).click();
  await expect(page.getByRole("heading", { name: title, exact: true, level: 1 })).toBeVisible();
  await page.reload();
  await expect(page.getByRole("heading", { name: title, exact: true, level: 1 })).toBeVisible();
  await expect(page.getByText("已读 4 章", { exact: true })).toBeVisible();
  expect(await page.evaluate((key) => localStorage.getItem(key), libraryKey)).toBe(savedJson);
  expect(mockNetwork.calls.filter((call) => call.method === "aria2.addUri")).toHaveLength(0);
});

test("separate catalogues agree across Chinese scripts, while a personal display name takes precedence", async ({ page }) => {
  const wenku = "https://raw.githubusercontent.com/mojimoon/wenku8/main";
  const sharedTitle = "星空来信";
  const traditionalTitle = "星空來信";
  const author = "固定作者";
  let offerSecondMatch = false;
  let titleConflict = false;
  let failedVolumeLookups = 0;
  await page.addInitScript(({ novelSource, wenku }) => {
    const stamp = "2026-11-28T00:00:00Z";
    localStorage.setItem("acgn-hub.resource-source-migration.v18", "1");
    localStorage.setItem("acgn-hub.source-configs.v1", JSON.stringify([
      { id: "first-title-catalogue", type: "lnovel", name: "甲小说目录", url: novelSource, enabled: true, createdAt: stamp, updatedAt: stamp },
      { id: "second-title-catalogue", type: "wenku8_epub", name: "乙小说目录", url: wenku, enabled: true, createdAt: stamp, updatedAt: stamp },
    ]));
  }, { novelSource, wenku });
  await page.route(`https://api.bgm.tv/v0/subjects/${subjectId}`, (route) => route.fulfill({ json: { ...subject,
    infobox: [{ key: "别名", value: [{ v: sharedTitle }] }, { key: "作者", value: [{ v: author }] }],
  } }));
  const authors = [{ name: author, position: "author" }];
  await page.route(`${novelSource}/api/bili/novels`, (route) => route.fulfill({
    json: { ok: true, data: [{ nid: 4649, name: titleConflict ? title : traditionalTitle, authors }] },
  }));
  await page.route(`${novelSource}/api/bili/top/{monthvisit,weekvisit}`, (route) =>
    route.fulfill({ json: { ok: true, data: { items: [] } } }));
  await page.route(`${novelSource}/api/bili/novel/4649`, (route) => {
    if (titleConflict) {
      failedVolumeLookups++;
      return route.fulfill({ json: { ok: false, message: "固定章节目录暂不可读" } });
    }
    return route.fulfill({
      json: { ok: true, data: { nid: 4649, name: traditionalTitle, authors, volumes: [{ nid: 4649, vid: 100, title: "甲资源第一卷" }] } },
    });
  });
  await page.route(`${wenku}/out/epub_index.json`, (route) => route.fulfill(offerSecondMatch ? {
    json: { "8989": { title: sharedTitle, author, repo: "mojimoon/wenku8-epub", tag: "book-8989",
      volumes: [{ index: 1, title: "乙资源第一卷", file: "v01.epub", chapters: 10, size: 3000 }] } },
  } : { json: {} }));

  await page.goto(mediaPath);
  const heading = page.locator(".subject-hero h1");
  await expect(heading).toHaveText(title);
  await page.getByRole("button", { name: /查找资源/ }).click();
  const panel = page.getByRole("region", { name: "作品资源", exact: true });
  await expect(panel.getByText("甲资源第一卷", { exact: false })).toBeVisible();
  await expect(panel.getByRole("alert")).toContainText("目录没有有效作品");
  await expect(heading).toHaveText(title);

  offerSecondMatch = true;
  const search = panel.getByRole("button", { name: "重新检索", exact: true });
  await search.click();
  await expect(panel.getByText("乙资源第一卷", { exact: false })).toBeVisible();
  await expect(heading).toHaveText(sharedTitle);
  await expect(panel.getByLabel("资源检索词")).toHaveValue(sharedTitle);

  await page.getByRole("button", { name: "选择显示名称", exact: true }).click();
  await expect(page.getByRole("button", { name: traditionalTitle, exact: true })).toBeVisible();
  await page.getByLabel("偏好的名称", { exact: true }).fill(preferredTitle);
  await page.getByRole("button", { name: "保存显示名称", exact: true }).click();
  await search.click();
  await expect(search).toBeEnabled();
  await expect(panel.getByText("乙资源第一卷", { exact: false })).toBeVisible();
  await expect(heading).toHaveText(preferredTitle);
  await page.getByRole("button", { name: "选择显示名称", exact: true }).click();
  await page.getByRole("button", { name: "使用默认名称", exact: true }).click();
  await expect(heading).toHaveText(sharedTitle);

  // The first directory can publish a conflicting title even if its separate
  // chapter request fails. Reload to discard the first comparison's caches.
  titleConflict = true;
  await page.reload();
  await expect(heading).toHaveText(sharedTitle);
  await page.getByRole("button", { name: /查找资源/ }).click();
  await expect(panel.getByRole("alert")).toContainText("甲小说目录");
  await expect(panel.getByText("乙资源第一卷", { exact: false })).toBeVisible();
  expect(failedVolumeLookups).toBe(1);
  await expect(heading).toHaveText(title);
  await expect(panel.getByLabel("资源检索词")).toHaveValue(title);
});
