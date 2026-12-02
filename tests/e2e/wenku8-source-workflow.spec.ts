import { test, expect } from "./fixtures";

const baseUrl = "https://raw.githubusercontent.com/mojimoon/wenku8/main";
const catalogUrl = baseUrl + "/out/epub_index.json";
const providerId = "wenku8_epub:" + baseUrl;
const title = "文学少女";
const author = "野村美月";
const booksFolder = "D:\\ACGN-E2E\\Books";
const volume = (index: number) => ({ index, title: `第${index}卷`, file: `v${String(index).padStart(2, "0")}.epub`, size: 2_856_332, chapters: 10, images: 14 });
const book = (aid: number, name: string, writer: string) => ({ title: name, author: writer, repo: "mojimoon/wenku8-epub", tag: `book-${aid}`, volumes: [volume(1), volume(2), volume(3)] });
const detailMediaId = (url: string) => decodeURIComponent(new URL(url).hash.split("?")[0].slice("#/media/".length));

test("a disabled EPUB preset finds an author's works, selects original illustrations and restores its exact volumes", async ({ page, mockNetwork }) => {
  const calls: string[] = [];
  const catalog = {
    "1": { ...book(1, title, author), variants: { orig: {
      repo: "mojimoon/wenku8-epub", tag: "book-1", volumes: [{ ...volume(1), file: "orig-v01.epub", size: 4_218_271 }],
    } } },
    "2": book(2, "固定另一部小说", author),
    "3": book(3, "无关作品", "其他作者"),
  };
  await page.route(catalogUrl, async (route) => {
    calls.push(route.request().url());
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(catalog) });
  });
  await page.addInitScript(() => {
    localStorage.setItem("acgn-hub.settings.v1", JSON.stringify({ incomingDirectory: "D:\\ACGN-E2E\\Incoming", obsidianEbookDirectory: "D:\\ACGN-E2E\\Books" }));
  });
  await page.goto("/#/resources?type=novel&provider=wenku8_epub");
  await expect(page.locator(".resource-source select")).toHaveValue("builtin:wenku8-epub");
  await page.getByRole("searchbox").fill(author);
  await page.getByRole("button", { name: "启用此来源并搜索", exact: true }).click();
  await expect(page.locator(".resource-work-card")).toHaveCount(2);
  const choice = page.locator(".resource-work-card").filter({ has: page.getByRole("heading", { name: title, exact: true }) });
  await expect(choice).toContainText(`作者：${author}`);
  await choice.getByRole("button", { name: "选择作品并查看资源", exact: true }).click();
  await expect(page).toHaveURL(/#\/media\/source/);
  const detailUrl = page.url();
  const panel = page.getByRole("region", { name: "作品资源", exact: true });
  await expect(panel.locator(".subject-resource-item")).toHaveCount(3);
  await expect(panel.locator(".subject-resource-item strong")).toHaveText([`${title} · 第1卷`, `${title} · 第2卷`, `${title} · 第3卷`]);
  await expect(panel.getByRole("button", { name: /下载 EPUB/ })).toHaveCount(3);
  const first = panel.locator(".subject-resource-item").first();
  await expect(first).toContainText("插图原图版");
  await expect(first).toContainText("10 章正文");
  await expect(first).toContainText("14 张插图");
  await first.getByRole("button", { name: /下载 EPUB/ }).click();
  await expect.poll(() => mockNetwork.calls.filter((call) => call.method === "aria2.addUri").length).toBe(1);
  const added = mockNetwork.calls.find((call) => call.method === "aria2.addUri")!;
  const originalFileName = expect.stringMatching(/^文学少女 - 第1卷 - 原图版 \[[0-9a-f]{24}\]\.epub$/u);
  expect(added.params).toEqual(expect.arrayContaining([
    ["https://github.com/mojimoon/wenku8-epub/releases/download/book-1/1-orig-v01.epub"],
    expect.objectContaining({ out: originalFileName, dir: expect.stringMatching(/^D:\\ACGN-E2E\\Books\\文学少女 \[[0-9a-f]{24}\]$/) }),
  ]));
  await page.reload();
  await expect(page).toHaveURL(detailUrl);
  await expect(panel.locator(".subject-resource-item")).toHaveCount(3);
  await expect(panel.getByRole("combobox", { name: "资源来源", exact: true })).toHaveValue(providerId);
  await expect(panel.locator(".subject-resource-item").first()).toContainText("插图原图版");
  const stored = await page.evaluate(() => ({
    configs: JSON.parse(localStorage.getItem("acgn-hub.source-configs.v1") ?? "[]"),
    resources: JSON.parse(localStorage.getItem("acgn-hub.resources.v1") ?? "[]"),
    tasks: JSON.parse(localStorage.getItem("acgn-hub.download-tasks.v1") ?? "[]"),
  }));
  expect(stored.configs).toEqual(expect.arrayContaining([expect.objectContaining({ id: "builtin:wenku8-epub", type: "wenku8_epub", enabled: true })]));
  expect(stored.resources).toEqual(expect.arrayContaining([expect.objectContaining({ id: providerId + ":1:1:orig", metadata: expect.objectContaining({ seriesTitle: title, volumeOrder: 1, imageQuality: "orig" }) })]));
  expect(stored.tasks).toEqual(expect.arrayContaining([expect.objectContaining({ resourceId: providerId + ":1:1:orig", filename: originalFileName })]));
  expect(calls).toHaveLength(2);
});

test("same-named EPUBs from different catalogues keep separate output folders and task owners", async ({ page, mockNetwork }) => {
  const itemId = 73;
  const name = "雾海旅人";
  const catalogues = [
    { configId: "epub-same-title-a", endpoint: "https://wenku8-review.fixture.test/a", releaseRepo: "fixture/edition-a" },
    { configId: "epub-same-title-b", endpoint: "https://wenku8-review.fixture.test/b", releaseRepo: "fixture/edition-b" },
  ];
  for (const catalogue of catalogues) {
    await page.route(`${catalogue.endpoint}/out/epub_index.json`, (route) => route.fulfill({ json: {
      [itemId]: { ...book(itemId, name, author), repo: catalogue.releaseRepo, volumes: [volume(1)] },
    } }));
  }
  await page.addInitScript(({ catalogues, booksFolder }) => {
    if (localStorage.getItem("acgn-hub.source-configs.v1")) return;
    const stamp = "2026-12-02T00:00:00.000Z";
    localStorage.setItem("acgn-hub.resource-source-migration.v18", "1");
    localStorage.setItem("acgn-hub.source-configs.v1", JSON.stringify(catalogues.map(({ configId, endpoint }, index) => ({
      id: configId, type: "wenku8_epub", name: `小说目录 ${index + 1}`, url: endpoint, enabled: true, createdAt: stamp, updatedAt: stamp,
    }))));
    localStorage.setItem("acgn-hub.settings.v1", JSON.stringify({ incomingDirectory: "D:\\ACGN-E2E\\Incoming", obsidianEbookDirectory: booksFolder }));
  }, { catalogues, booksFolder });

  const downloads = () => mockNetwork.calls.filter((call) => call.method === "aria2.addUri");
  const owners: Array<{ mediaId: string; resourceId: string; directory: string; sourceUrl: string; filename: string }> = [];
  for (const [index, catalogue] of catalogues.entries()) {
    await page.goto(`/#/resources?type=novel&sourceId=${catalogue.configId}&q=${encodeURIComponent(name)}`);
    await page.getByRole("button", { name: "搜索来源", exact: true }).click();
    const choice = page.locator(".resource-work-card").filter({ has: page.getByRole("heading", { name, exact: true }) });
    await choice.getByRole("button", { name: "选择作品并查看资源", exact: true }).click();
    await expect(page).toHaveURL(/#\/media\/source/);
    const mediaId = detailMediaId(page.url());
    const resourceId = `wenku8_epub:${catalogue.endpoint}:${itemId}:1`;
    const sourceUrl = `https://github.com/${catalogue.releaseRepo}/releases/download/book-${itemId}/${itemId}-v01.epub`;
    const panel = page.getByRole("region", { name: "作品资源", exact: true });
    await expect(panel.locator(".subject-resource-item strong")).toHaveText([`${name} · 第1卷`]);
    await panel.getByRole("button", { name: /下载 EPUB/ }).click();
    await expect.poll(() => downloads().length).toBe(index + 1);
    await expect(panel.getByText(/已加入下载中心/)).toBeVisible();

    const call = downloads()[index];
    expect(call.params).toContainEqual([sourceUrl]);
    const options = call.params.find((param): param is { dir: string; out: string } =>
      !!param && typeof param === "object" && "dir" in param && "out" in param);
    expect(options?.out).toMatch(/^雾海旅人 - 第1卷 \[[0-9a-f]{24}\]\.epub$/u);
    owners.push({ mediaId, resourceId, directory: options!.dir, sourceUrl, filename: options!.out });
  }
  expect(owners[0].mediaId).not.toBe(owners[1].mediaId);
  expect(owners[0].directory).not.toBe(owners[1].directory);
  expect(owners[0].filename).toBe(owners[1].filename);

  const stored = await page.evaluate(() => ({
    tasks: JSON.parse(localStorage.getItem("acgn-hub.download-tasks.v1") ?? "[]"),
    resources: JSON.parse(localStorage.getItem("acgn-hub.resources.v1") ?? "[]"),
  }));
  expect(stored.tasks).toHaveLength(2);
  for (const owner of owners) {
    expect(owner.directory).toMatch(/^D:\\ACGN-E2E\\Books\\雾海旅人 \[[0-9a-f]{24}\]$/);
    expect(stored.tasks).toContainEqual(expect.objectContaining(owner));
    expect(stored.resources).toContainEqual(expect.objectContaining({ id: owner.resourceId, mediaId: owner.mediaId, targetUrl: owner.sourceUrl }));
  }
});

test("two volumes with the same title in one EPUB work keep distinct filenames", async ({ page, mockNetwork }) => {
  const sameTitle = "同行篇";
  await page.route(catalogUrl, (route) => route.fulfill({ json: {
    "1": { ...book(1, title, author), volumes: [1, 2].map((index) => ({ ...volume(index), title: sameTitle })) },
  } }));
  await page.addInitScript((obsidianEbookDirectory) => {
    localStorage.setItem("acgn-hub.settings.v1", JSON.stringify({ incomingDirectory: "D:\\ACGN-E2E\\Incoming", obsidianEbookDirectory }));
  }, booksFolder);

  await page.goto(`/#/resources?type=novel&provider=wenku8_epub&q=${encodeURIComponent(title)}`);
  await page.getByRole("button", { name: "启用此来源并搜索", exact: true }).click();
  const choice = page.locator(".resource-work-card").filter({ has: page.getByRole("heading", { name: title, exact: true }) });
  await choice.getByRole("button", { name: "选择作品并查看资源", exact: true }).click();
  await expect(page).toHaveURL(/#\/media\/source/);
  const mediaId = detailMediaId(page.url());
  const panel = page.getByRole("region", { name: "作品资源", exact: true });
  const downloads = () => mockNetwork.calls.filter((call) => call.method === "aria2.addUri");
  await expect(panel.locator(".subject-resource-item strong")).toHaveText([1, 2].map((index) => `${title} · ${sameTitle} · 第 ${index} 卷`));
  const buttons = panel.getByRole("button", { name: /下载 EPUB/ });
  const queued = [];
  for (const index of [1, 2]) {
    await buttons.nth(index - 1).click();
    await expect.poll(() => downloads().length).toBe(index);
    await expect(panel.getByText(/已加入下载中心/)).toBeVisible();
    const sourceUrl = `https://github.com/mojimoon/wenku8-epub/releases/download/book-1/1-v0${index}.epub`;
    const call = downloads()[index - 1];
    expect(call.params).toContainEqual([sourceUrl]);
    const options = call.params.find((param): param is { dir: string; out: string } =>
      !!param && typeof param === "object" && "dir" in param && "out" in param)!;
    expect(options.out).toMatch(/^文学少女 - 同行篇 \[[0-9a-f]{24}\]\.epub$/u);
    queued.push({ mediaId, resourceId: `${providerId}:1:${index}`, directory: options.dir, filename: options.out, sourceUrl });
  }

  expect(queued[0].directory).toBe(queued[1].directory);
  expect(queued[0].filename).not.toBe(queued[1].filename);
  const tasks = await page.evaluate(() => JSON.parse(localStorage.getItem("acgn-hub.download-tasks.v1") ?? "[]"));
  expect(tasks).toHaveLength(2);
  for (const saved of queued) expect(tasks).toContainEqual(expect.objectContaining(saved));
});

test("a withdrawn original remains distinct from a spin-off and cannot enqueue an EPUB download", async ({ page, mockNetwork }) => {
  const original = "无职转生～到了异世界就拿出真本事～";
  await page.route(catalogUrl, (route) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({
    "1587": { title: original, blocked: "copyright" },
    "3765": book(3765, "无职转生～蛇足篇～", "理不尽な孙の手"),
  }) }));
  await page.goto("/#/resources?type=novel&provider=wenku8_epub&q=无职转生");
  await page.getByRole("button", { name: "启用此来源并搜索", exact: true }).click();
  await expect(page.locator(".resource-work-card")).toHaveCount(2);
  const choice = page.locator(".resource-work-card").filter({ has: page.getByRole("heading", { name: original, exact: true }) });
  await expect(choice).toContainText("版权下架");
  await choice.getByRole("button", { name: "选择作品并查看资源", exact: true }).click();
  const panel = page.getByRole("region", { name: "作品资源", exact: true });
  await expect(page.getByRole("heading", { name: original, exact: true }).first()).toBeVisible();
  await expect(panel.getByRole("alert")).toContainText("版权下架");
  await expect(panel.locator(".subject-resource-item")).toHaveCount(0);
  await expect(panel.getByRole("button", { name: /下载 EPUB/ })).toHaveCount(0);
  expect(mockNetwork.calls.some((call) => call.method === "aria2.addUri")).toBe(false);
  await page.reload();
  await expect(panel.getByRole("alert")).toContainText("版权下架");
  await expect(panel.locator(".subject-resource-item")).toHaveCount(0);
});

test("rejecting an existing EPUB keeps the original work's resource and download association", async ({ page, mockNetwork }) => {
  const resourceId = providerId + ":1:1";
  const targetUrl = "https://github.com/mojimoon/wenku8-epub/releases/download/book-1/1-v01.epub";
  const previousOwner = "bangumi:932001";
  const stamp = "2026-11-02T00:00:00.000Z";
  await page.route(catalogUrl, (route) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ "1": book(1, title, author) }) }));
  await page.addInitScript(({ baseUrl, providerId, resourceId, targetUrl, previousOwner, stamp, title }) => {
    localStorage.setItem("acgn-hub.resource-source-migration.v18", "1");
    localStorage.setItem("acgn-hub.settings.v1", JSON.stringify({ incomingDirectory: "D:\\ACGN-E2E\\Incoming", obsidianEbookDirectory: "D:\\ACGN-E2E\\Books" }));
    localStorage.setItem("acgn-hub.source-configs.v1", JSON.stringify([{ id: "builtin:wenku8-epub", type: "wenku8_epub", name: "Wenku8 · 插图 EPUB", url: baseUrl, enabled: true, createdAt: stamp, updatedAt: stamp }]));
    localStorage.setItem("acgn-hub.resources.v1", JSON.stringify([{ id: resourceId, sourceId: providerId, sourceItemId: "1", mediaId: previousOwner,
      title: "既有作品 · 原本保存的第一卷", protocol: "http", targetUrl, format: "EPUB", volume: 1,
      metadata: { downloadMode: "direct", seriesTitle: "既有作品", volumeTitle: "原本保存的第一卷", volumeOrder: 1 }, createdAt: stamp }]));
    localStorage.setItem("acgn-hub.download-tasks.v1", JSON.stringify([{ id: "original-epub-task", engineId: "aria2", sourceUrl: targetUrl, protocol: "http",
      directory: "D:\\ACGN-E2E\\Books", filename: `${title} - 第1卷.epub`, mediaId: previousOwner, resourceId, state: "completed", totalBytes: 100,
      completedBytes: 100, speedBytesPerSecond: 0, files: [], dedupeKey: targetUrl, createdAt: stamp, updatedAt: stamp }]));
  }, { baseUrl, providerId, resourceId, targetUrl, previousOwner, stamp, title });

  await page.goto("/#/resources?type=novel&provider=wenku8_epub");
  await page.getByRole("searchbox").fill(author);
  await page.getByRole("button", { name: "搜索来源", exact: true }).click();
  const choice = page.locator(".resource-work-card").filter({ has: page.getByRole("heading", { name: title, exact: true }) });
  await expect(choice).toContainText(`作者：${author}`);
  await choice.getByRole("button", { name: "选择作品并查看资源", exact: true }).click();
  await expect(page).toHaveURL(/#\/media\/source/);
  const mediaId = detailMediaId(page.url());
  const panel = page.getByRole("region", { name: "作品资源", exact: true });
  await expect(panel.locator(".subject-resource-item")).toHaveCount(3);
  await panel.locator(".subject-resource-item").first().getByRole("button", { name: /下载 EPUB/ }).click();
  await expect(panel.getByRole("alert")).toContainText("相同链接");
  const stored = await page.evaluate((id) => ({
    resource: JSON.parse(localStorage.getItem("acgn-hub.resources.v1") ?? "[]").find((resource: { id: string }) => resource.id === id),
    tasks: JSON.parse(localStorage.getItem("acgn-hub.download-tasks.v1") ?? "[]"),
    works: JSON.parse(localStorage.getItem("acgn-hub.media-library.v1") ?? "[]"),
  }), resourceId);
  expect(stored.works).toEqual(expect.arrayContaining([expect.objectContaining({ id: mediaId, title,
    metadata: expect.objectContaining({ sourceItemId: "1", sourceProviderId: providerId }) })]));
  expect(stored.resource).toMatchObject({ id: resourceId, mediaId: previousOwner, title: "既有作品 · 原本保存的第一卷", targetUrl,
    metadata: { seriesTitle: "既有作品", volumeTitle: "原本保存的第一卷", volumeOrder: 1 }, createdAt: stamp });
  expect(stored.tasks).toHaveLength(1);
  expect(stored.tasks[0]).toMatchObject({ id: "original-epub-task", mediaId: previousOwner, resourceId, sourceUrl: targetUrl, state: "completed" });
  expect(mockNetwork.calls.filter((call) => call.method === "aria2.addUri")).toHaveLength(0);
});

test("one source configuration can change catalogues without reassigning saved works and EPUB downloads", async ({ page, mockNetwork }) => {
  const configId = "editable-wenku8";
  const sourceName = "可编辑的 EPUB 目录";
  const itemId = 73;
  const catalogues = [
    { endpoint: "https://wenku8-review.fixture.test/old", title: "海岛札记", volumeTitle: "码头篇", repo: "fixture/island-epub" },
    { endpoint: "https://wenku8-review.fixture.test/new", title: "森林旅人", volumeTitle: "林间篇", repo: "fixture/forest-epub" },
  ];
  const [original, replacement] = catalogues;
  const requestedCatalogues: string[] = [];
  for (const catalogue of catalogues) {
    await page.route(`${catalogue.endpoint}/out/epub_index.json`, (route) => {
      requestedCatalogues.push(catalogue.endpoint);
      return route.fulfill({ json: {
        [itemId]: { ...book(itemId, catalogue.title, author), repo: catalogue.repo, volumes: [{ ...volume(1), title: catalogue.volumeTitle }] },
      } });
    });
  }
  await page.addInitScript(({ id, name, url }) => {
    const key = "acgn-hub.source-configs.v1";
    if (!localStorage.getItem(key)) {
      const stamp = "2026-12-02T00:00:00.000Z";
      localStorage.setItem("acgn-hub.resource-source-migration.v18", "1");
      localStorage.setItem(key, JSON.stringify([{ id, name, url, type: "wenku8_epub", enabled: true, createdAt: stamp, updatedAt: stamp }]));
      localStorage.setItem("acgn-hub.settings.v1", JSON.stringify({ incomingDirectory: "D:\\ACGN-E2E\\Incoming", obsidianEbookDirectory: "D:\\ACGN-E2E\\Books" }));
    }
  }, { id: configId, name: sourceName, url: original.endpoint });

  const panel = page.getByRole("region", { name: "作品资源", exact: true });
  const row = panel.locator(".subject-resource-item");
  const downloads = () => mockNetwork.calls.filter((call) => call.method === "aria2.addUri");

  async function openWork(catalogue: typeof original, selectedConfig = configId) {
    await page.goto(`/#/resources?type=novel&sourceId=${selectedConfig}&q=${encodeURIComponent(catalogue.title)}`);
    await page.getByRole("button", { name: "搜索来源", exact: true }).click();
    const choice = page.locator(".resource-work-card").filter({ has: page.getByRole("heading", { name: catalogue.title, exact: true }) });
    await expect(choice).toBeVisible();
    await choice.getByRole("button", { name: "选择作品并查看资源", exact: true }).click();
    await expect(page).toHaveURL(/#\/media\/source/);
    await expect(page.getByRole("heading", { name: catalogue.title, exact: true }).first()).toBeVisible();
    await expect(row).toHaveCount(1);
    await expect(row).toContainText(catalogue.volumeTitle);
    return detailMediaId(page.url());
  }

  async function downloadVolume(count: number) {
    await expect(page.getByRole("button", { name: "♥ 已收藏", exact: true })).toBeVisible();
    await row.getByRole("button", { name: /下载 EPUB/ }).click();
    await expect.poll(() => downloads().length).toBe(count);
    await expect(panel.getByText(/已加入下载中心/)).toBeVisible();
  }

  async function updateSource(url: string) {
    await page.goto("/#/sources");
    const source = page.locator("article.source-row").filter({ has: page.getByRole("heading", { name: sourceName, exact: true }) });
    await source.getByRole("button", { name: "编辑", exact: true }).click();
    await source.getByRole("textbox", { name: "来源地址", exact: true }).fill(url);
    await source.getByRole("button", { name: "保存配置", exact: true }).click();
    await expect(source.getByText(url, { exact: true })).toBeVisible();
  }

  const originalId = await openWork(original);
  const trackingStatus = page.getByLabel("追番状态", { exact: true });
  await trackingStatus.selectOption("watching");
  await expect(trackingStatus).toBeEnabled();
  await downloadVolume(1);
  await updateSource(replacement.endpoint);
  const replacementId = await openWork(replacement);
  expect(replacementId).not.toBe(originalId);
  await downloadVolume(2);

  await page.goto("/#/library");
  const shelf = page.getByRole("region", { name: "收藏作品", exact: true });
  const originalLink = shelf.getByRole("link", { name: original.title, exact: true });
  const replacementLink = shelf.getByRole("link", { name: replacement.title, exact: true });
  const originalHref = `#/media/${encodeURIComponent(originalId)}`;
  await expect(originalLink).toHaveAttribute("href", originalHref);
  await expect(replacementLink).toHaveAttribute("href", `#/media/${encodeURIComponent(replacementId)}`);
  const previousRequestCount = requestedCatalogues.length;
  await originalLink.click();
  await expect(page.getByRole("heading", { name: original.title, exact: true }).first()).toBeVisible();
  await expect(panel.getByRole("alert")).toContainText("返回资源搜索重新选择准确作品");
  await expect(row.filter({ hasText: replacement.volumeTitle })).toHaveCount(0);
  expect(requestedCatalogues.slice(previousRequestCount)).not.toContain(replacement.endpoint);

  await updateSource(original.endpoint);
  await page.goto(`/${originalHref}`);
  await expect(page.getByRole("heading", { name: original.title, exact: true }).first()).toBeVisible();
  await expect(row).toHaveCount(1);
  await expect(row).toContainText(original.volumeTitle);
  expect(await openWork(original)).toBe(originalId);
  await expect(trackingStatus).toHaveValue("watching");

  const migratedConfigId = "migrated-wenku8";
  const profile = new URL("/wenku8-identity-profile-fixture", page.url()).href;
  await page.route(profile, (route) => route.fulfill({ contentType: "text/html", body: "<!doctype html><title>Fixture</title>" }));
  await page.goto(profile);
  await page.evaluate(({ from, to }) => {
    const key = "acgn-hub.source-configs.v1";
    const configs = JSON.parse(localStorage.getItem(key) ?? "[]");
    const current = configs.find((item: { id: string }) => item.id === from);
    if (!current) throw new Error("Expected saved catalogue configuration");
    current.id = to;
    localStorage.setItem(key, JSON.stringify(configs));
  }, { from: configId, to: migratedConfigId });
  const beforeReopen = requestedCatalogues.length;
  await page.goto(`/${originalHref}`);
  await expect.poll(() => requestedCatalogues.slice(beforeReopen)).toContain(original.endpoint);
  await expect(row).toContainText(original.volumeTitle);
  expect(await openWork(original, migratedConfigId)).toBe(originalId);
  await expect(trackingStatus).toHaveValue("watching");

  await page.goto("/#/library");
  await expect(shelf.locator(".collection-card")).toHaveCount(2);

  const stored = await page.evaluate(() => ({
    resources: JSON.parse(localStorage.getItem("acgn-hub.resources.v1") ?? "[]"),
    tasks: JSON.parse(localStorage.getItem("acgn-hub.download-tasks.v1") ?? "[]"),
  }));
  for (const [index, catalogue] of catalogues.entries()) {
    const mediaId = [originalId, replacementId][index];
    const id = `wenku8_epub:${catalogue.endpoint}:${itemId}:1`;
    const url = `https://github.com/${catalogue.repo}/releases/download/book-${itemId}/${itemId}-v01.epub`;
    expect(downloads()[index].params).toContainEqual([url]);
    expect(stored.resources).toContainEqual(expect.objectContaining({ id, mediaId, targetUrl: url }));
    expect(stored.tasks).toContainEqual(expect.objectContaining({ resourceId: id, mediaId, sourceUrl: url }));
  }
});
