import type { Page } from "@playwright/test";
import type { SourceConfig } from "../../src/domain/source";
import { test, expect } from "./fixtures";

const stamp = "2026-11-29T00:00:00Z";
const feedUrl = "https://media-config.fixture.example.test/old.xml";
const title = "来源配置测试 第一话";
const config: SourceConfig = { id: "media-config", type: "rss", name: "详情测试来源", url: feedUrl,
  enabled: true, createdAt: stamp, updatedAt: stamp };
const feed = `<?xml version="1.0"?><rss version="2.0"><channel><title>固定订阅</title><item><guid>episode</guid><title>${title}</title><enclosure url="https://files.example.test/episode.mkv" type="video/x-matroska" length="1000"/></item></channel></rss>`;

const mangaConfig: SourceConfig = { ...config, type: "copymanga", url: "https://mapi.hotmangasg.com", token: "old-fixture-token" };
const chapterUrl = `${mangaConfig.url}/api/v3/comic/fixture-manga/chapter/chapter-1?**`;
const chapterDetails = { code: 200, results: { comic: { name: "测试漫画" },
  chapter: { name: "第 1 话", contents: [{ url: "https://image.example.test/1.jpg" }] } } };

async function seed(page: Page): Promise<string> {
  const sourceItemId = feedUrl + "::episode";
  const mediaId = `source:${config.id}:${sourceItemId}`;
  await page.addInitScript(({ config, mediaId, sourceItemId, title }) => {
    localStorage.setItem("acgn-hub.resource-source-migration.v18", "1");
    localStorage.setItem("acgn-hub.source-configs.v1", JSON.stringify([config]));
    localStorage.setItem("acgn-hub.settings.v1", JSON.stringify({ incomingDirectory: "D:\\ACGN-E2E\\Incoming" }));
    localStorage.setItem("acgn-hub.media-library.v1", JSON.stringify([{ id: mediaId, type: "anime", title, aliases: [], externalIds: [],
      metadata: { sourceConfigId: config.id, sourceItemId, sourceType: config.type, sourceProviderId: "rss:" + config.url } }]));
  }, { config, mediaId, sourceItemId, title });
  return "/#/media/" + encodeURIComponent(mediaId);
}

async function updateSource(page: Page, changed: Partial<SourceConfig>): Promise<void> {
  await page.evaluate(async ({ id, changed }) => {
    const path = "/src/stores/source-config.ts";
    const { useSourceConfigStore } = await import(path);
    const store = useSourceConfigStore();
    const current = store.configs.find((item: SourceConfig) => item.id === id);
    if (!current) throw new Error("Expected saved source absent");
    const { lastHealth, updatedAt: _updatedAt, ...patch } = changed;
    const latest = await store.patch(current, patch);
    if (lastHealth) await store.recordHealth(latest, lastHealth);
  }, { id: config.id, changed });
}

test("disabling a detail source removes its old file and rejects a queued stale download click", async ({ page, mockNetwork }) => {
  const path = await seed(page);
  await page.route(feedUrl, (route) => route.fulfill({ contentType: "application/rss+xml", body: feed }));
  await page.goto(path);
  const row = page.locator(".subject-resource-item");
  await expect(row).toHaveCount(1);
  const detached = await row.getByRole("button").elementHandle();
  await updateSource(page, { enabled: false });
  await detached!.evaluate((button) => (button as HTMLButtonElement).click());
  await expect(row).toHaveCount(0);
  expect(mockNetwork.calls.filter((call) => call.method === "aria2.addUri")).toEqual([]);
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem("acgn-hub.download-tasks.v1") || "[]"))).toEqual([]);
});

test("a pending old detail request cannot return after the source is toggled off and on", async ({ page }) => {
  const path = await seed(page);
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  let requested = false;
  await page.route(feedUrl, async (route) => {
    requested = true;
    await gate;
    await route.fulfill({ contentType: "application/rss+xml", body: feed });
  });
  try {
    await page.goto(path);
    await expect.poll(() => requested).toBe(true);
    await updateSource(page, { enabled: false });
    await updateSource(page, { enabled: true });
    release();
    await expect(page.getByRole("button", { name: "搜索资源", exact: true })).toBeEnabled();
    await expect(page.locator(".subject-resource-item")).toHaveCount(0);
    await page.getByRole("button", { name: "搜索资源", exact: true }).click();
    await expect(page.locator(".subject-resource-item")).toHaveCount(1);
  } finally { release(); }
});

test("renaming or recording source health retains a detail file and permits one download", async ({ page, mockNetwork }) => {
  const path = await seed(page);
  let reads = 0;
  await page.route(feedUrl, (route) => {
    reads++;
    return route.fulfill({ contentType: "application/rss+xml", body: feed });
  });
  await page.goto(path);
  const row = page.locator(".subject-resource-item");
  await expect(row).toHaveCount(1);
  await updateSource(page, { name: "新来源名", updatedAt: stamp, lastHealth: { ok: true, checkedAt: stamp } });
  await expect(row).toHaveCount(1);
  await row.getByRole("button").click();
  await expect.poll(() => mockNetwork.calls.filter((call) => call.method === "aria2.addUri").length).toBe(1);
  expect(reads).toBe(1);
});

test("editing a detail feed address requires choosing the work again instead of reopening its embedded old feed URL", async ({ page, mockNetwork }) => {
  const path = await seed(page);
  let reads = 0;
  await page.route(feedUrl, (route) => {
    reads++;
    return route.fulfill({ contentType: "application/rss+xml", body: feed });
  });
  await page.goto(path);
  await expect(page.locator(".subject-resource-item")).toHaveCount(1);
  await updateSource(page, { url: feedUrl.replace("old.xml", "new.xml") });
  await expect(page.locator(".subject-resource-item")).toHaveCount(0);
  await page.getByRole("button", { name: "搜索资源", exact: true }).click();
  await expect(page.getByRole("alert")).toContainText("返回资源搜索重新选择准确作品");
  expect(reads).toBe(1);
  expect(mockNetwork.calls.filter((call) => call.method === "aria2.addUri")).toEqual([]);
});

async function seedManga(page: Page): Promise<string> {
  const mediaId = "source:" + config.id + ":fixture-manga";
  await page.addInitScript(({ mangaConfig, mediaId }) => {
    localStorage.setItem("acgn-hub.resource-source-migration.v18", "1");
    localStorage.setItem("acgn-hub.source-configs.v1", JSON.stringify([mangaConfig]));
    localStorage.setItem("acgn-hub.settings.v1", JSON.stringify({ incomingDirectory: "D:\\ACGN-E2E\\Incoming", obsidianEbookDirectory: "D:\\ACGN-E2E\\Books" }));
    localStorage.setItem("acgn-hub.media-library.v1", JSON.stringify([{ id: mediaId, type: "manga", title: "测试漫画", aliases: [], externalIds: [],
      metadata: { sourceConfigId: mangaConfig.id, sourceItemId: "fixture-manga", sourceType: mangaConfig.type, sourceProviderId: "copymanga:" + mangaConfig.url } }]));
  }, { mangaConfig, mediaId });
  return "/#/media/" + encodeURIComponent(mediaId);
}

test("changing a source token during chapter preparation never starts the old prepared download", async ({ page }) => {
  const path = await seedManga(page);
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  let preparing = false;
  await page.route(chapterUrl, async (route) => {
    expect(route.request().headers()["authorization"]).toBe("Token old-fixture-token");
    preparing = true;
    await gate;
    await route.fulfill({ json: chapterDetails });
  });
  try {
    await page.goto(path);
    await expect(page.locator(".subject-resource-item")).toHaveCount(1);
    await page.locator(".subject-resource-item").getByRole("button", { name: /下载章节/ }).click();
    await expect.poll(() => preparing).toBe(true);
    await updateSource(page, { token: "new-fixture-token" });
    release();
    await expect(page.getByRole("alert")).toContainText("来源配置已更改");
    await expect(page.getByRole("button", { name: "搜索资源", exact: true })).toBeEnabled();
    expect(await page.evaluate(() => JSON.parse(localStorage.getItem("acgn-hub.local-download-tasks.v1") || "[]"))).toEqual([]);
    await page.getByRole("button", { name: "搜索资源", exact: true }).click();
    await expect(page.locator(".subject-resource-item")).toHaveCount(1);
  } finally { release(); }
});

for (const whilePreparing of [false, true]) {
  test(whilePreparing
    ? "restoring the original credential in another tab does not authorize already-prepared manga pages"
    : "replacing the credential in another tab blocks the old chapter request before preparation", async ({ page, context, mockNetwork }) => {
    const path = await seedManga(page);
    await page.addInitScript(() => {
      const suppress = (event: Event) => event.stopImmediatePropagation();
      window.addEventListener("storage", suppress, true);
      window.addEventListener("focus", suppress, true);
      document.addEventListener("visibilitychange", suppress, true);
    });
    let release!: () => void;
    const held = new Promise<void>((resolve) => { release = resolve; });
    const authorizations: Array<string | undefined> = [];
    await page.route(chapterUrl, async (route) => {
      authorizations.push(route.request().headers().authorization);
      if (whilePreparing) await held;
      await route.fulfill({ json: chapterDetails });
    });

    await page.goto(path);
    const download = page.locator(".subject-resource-item").getByRole("button", { name: /下载章节/ });
    await expect(download).toBeEnabled();
    const origin = new URL(page.url()).origin;
    const editor = await context.newPage();
    try {
      await editor.route("**/*", (route) => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
      await editor.goto(`${origin}/#/sources`);
      const source = editor.locator("article.source-row").filter({ has: editor.getByRole("heading", { name: mangaConfig.name, exact: true }) });
      await source.getByText("登录凭据已配置 · 管理账号 / Token", { exact: true }).click();
      const token = source.getByLabel("拷贝漫画 Token", { exact: true });
      const save = source.getByRole("button", { name: "保存 Token", exact: true });
      const readConfig = () => editor.evaluate(() => (JSON.parse(localStorage.getItem("acgn-hub.source-configs.v1") ?? "[]") as SourceConfig[])[0]);
      if (whilePreparing) {
        await download.click();
        await expect.poll(() => authorizations).toEqual([`Token ${mangaConfig.token}`]);
      }
      const tokens = whilePreparing ? ["new-fixture-token", mangaConfig.token!] : ["new-fixture-token"];
      for (const value of tokens) {
        await token.fill(value);
        await save.click();
        await expect.poll(async () => (await readConfig()).token).toBe(value);
      }
      const current = await readConfig();
      expect(current.connectionRevision).toBeTruthy();
      // The old row is still present because this tab missed all repository events.
      await expect(page.locator(".subject-resource-item")).toHaveCount(1);
      if (whilePreparing) release();
      else await download.click();

      await expect(page.getByRole("alert")).toContainText("来源配置已更改");
      expect(authorizations).toEqual(whilePreparing ? [`Token ${mangaConfig.token}`] : []);
      const tasks = await page.evaluate(() => ["acgn-hub.local-download-tasks.v1", "acgn-hub.download-tasks.v1"]
        .map((key) => JSON.parse(localStorage.getItem(key) ?? "[]")));
      expect(tasks).toEqual([[], []]);
      expect(mockNetwork.calls.filter(({ method }) => method === "aria2.addUri")).toEqual([]);
      expect(await readConfig()).toEqual(current);
      if (!whilePreparing) {
        await page.getByRole("button", { name: /^(搜索资源|重新检索)$/ }).click();
        await expect(download).toBeEnabled();
        await download.click();
        await expect.poll(() => authorizations).toEqual(["Token new-fixture-token"]);
      }
    } finally {
      release();
      await editor.close();
    }
  });
}

for (const when of ["before", "during"] as const) {
  test("在线阅读在配置变更后丢弃旧请求 · " + when, async ({ page }) => {
    const path = await seedManga(page);
    const changed = async () => page.evaluate(() => {
      // Simulate a window which missed a source repository notification.
      const key = "acgn-hub.source-configs.v1";
      const [row] = JSON.parse(localStorage.getItem(key)!);
      localStorage.setItem(key, JSON.stringify([{ ...row, token: "different", connectionRevision: "next", endpointRevision: "changed" }]));
    });
    let chapterRequests = 0, pageRequests = 0;
    await page.route(chapterUrl, async (route) => {
      chapterRequests++;
      if (when === "during") await changed();
      await route.fulfill({ json: chapterDetails });
    });
    await page.route("https://image.example.test/1.jpg", async (route) => {
      pageRequests++;
      await route.fulfill({ body: "not a page" });
    });
    await page.goto(path);
    const read = page.locator(".subject-resource-item").getByRole("button", { name: "在线阅读" });
    await expect(read).toBeEnabled();
    if (when === "before") await changed();
    await read.click();
    await expect(page.locator(".online-comic").getByRole("alert")).toContainText("来源配置已更改", { timeout: 3000 });
    expect(chapterRequests).toBe(when === "before" ? 0 : 1);
    expect(pageRequests).toBe(0);
    expect(await page.evaluate(() => localStorage.getItem("acgn-hub.comic-reader.v1"))).toBeNull();
  });
}
