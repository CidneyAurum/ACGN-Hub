import { win32 } from "node:path";
import type { Page } from "@playwright/test";
import type { LocalDownloadTask } from "../../src/domain/local-download";
import { test, expect } from "./fixtures";

const title = "文学少女";
const author = "野村美月";
const baseUrl = "https://lnovel.animes.garden";
const providerId = `lnovel:${baseUrl}`;
const stamp = "2026-10-31T00:00:00Z";
const volumes = [
  { nid: 88, vid: 12411, title: "文学少女 1 渴望死亡的小丑" },
  { nid: 88, vid: 12421, title: "文学少女 2 渴求真爱的幽灵" },
  { nid: 88, vid: 12433, title: "文学少女 3 沉陷过往的愚者" },
];
const authorCredits = [{ name: author, position: "author" }];

async function captureNovelWrites(page: Page) {
  const writes: Array<{ content: string; outputPath: string }> = [];
  await page.exposeFunction("__e2eWriteNovel", (name: string, payload: { content: string; outputPath: string }) => {
    expect(name).toBe("write_text_file");
    writes.push(payload);
  });
  await page.route(/\/src\/infrastructure\/sources\/lnovel-source-provider\.ts(?:\?.*)?$/, async (route) => {
    const response = await route.fetch();
    const source = (await response.text())
      .replace(/import\s*\{\s*invoke\s*\}\s*from\s*["'][^"']+["'];?/, "const invoke = window.__e2eWriteNovel;")
      .replace(/import\s*\{\s*isTauriRuntime\s*\}\s*from\s*["'][^"']+["'];?/, "const isTauriRuntime = () => true;");
    expect(source).toContain("const invoke = window.__e2eWriteNovel;");
    expect(source).toContain("const isTauriRuntime = () => true;");
    return route.fulfill({ response, body: source });
  });
  await page.addInitScript(() => {
    localStorage.setItem("acgn-hub.settings.v1", JSON.stringify({ incomingDirectory: "D:\\ACGN-E2E\\Incoming", obsidianEbookDirectory: "D:\\ACGN-E2E\\Books" }));
  });
  return writes;
}

test("a volume download reads chapters in parallel and publishes the ordered TXT once", async ({ page }) => {
  test.skip(process.env.E2E_PREVIEW === "1", "The native write boundary uses the development module route.");
  const writes = await captureNovelWrites(page);
  const firstVolume = volumes[0];
  const chapterIds = [100, 101, 102];
  const requests: number[] = [];
  let releaseFirst!: () => void;
  const firstChapterGate = new Promise<void>((resolve) => { releaseFirst = resolve; });
  await page.route(`${baseUrl}/api/bili/**`, async (route) => {
    const path = new URL(route.request().url()).pathname;
    let data: unknown;
    if (path === "/api/bili/novels") data = [{ nid: 88, name: title, authors: authorCredits }];
    else if (path === "/api/bili/novel/88") data = { nid: 88, name: title, volumes: [firstVolume] };
    else if (path.endsWith(`/vol/${firstVolume.vid}`)) data = { nid: 88, vid: firstVolume.vid, name: firstVolume.title,
      chapters: chapterIds.map((cid) => ({ nid: 88, vid: firstVolume.vid, cid, title: `章节 ${cid}` })) };
    else {
      const cid = Number(path.match(/\/chapter\/(\d+)$/)?.[1]);
      expect(chapterIds).toContain(cid);
      requests.push(cid);
      if (cid === 100) await firstChapterGate;
      data = { nid: 88, vid: firstVolume.vid, cid, title: `章节 ${cid}`, content: `<p>固定正文 ${cid}</p>` };
    }
    await route.fulfill({ contentType: "application/json", body: JSON.stringify({ ok: true, data }) });
  });

  try {
    await page.goto("/#/resources?type=novel&provider=lnovel");
    await page.getByRole("searchbox").fill(title);
    await page.getByRole("button", { name: "启用此来源并搜索", exact: true }).click();
    await page.getByRole("button", { name: "选择作品并查看资源", exact: true }).click();
    await page.getByRole("region", { name: "作品资源", exact: true }).getByRole("button", { name: /下载本卷/ }).click();
    await expect.poll(() => [...requests].sort()).toEqual(chapterIds);
    expect(writes).toHaveLength(0);
    releaseFirst();
    await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem("acgn-hub.local-download-tasks.v1") ?? "[]")))
      .toMatchObject([{ kind: "novel", stage: "completed", completedUnits: 3, totalUnits: 3 }]);
    expect(writes).toHaveLength(1);
    expect(writes[0].outputPath).toMatch(/^D:\\ACGN-E2E\\Books\\[^\\]+ \[[a-f0-9]{24}\]\\[^\\]+\.txt$/);
    expect([...writes[0].content.matchAll(/固定正文 (\d+)/g)].map((match) => Number(match[1]))).toEqual(chapterIds);
  } finally {
    releaseFirst();
  }
});

test("different LNovel volumes sharing a title write distinct TXT files in the same work folder", async ({ page }) => {
  test.skip(process.env.E2E_PREVIEW === "1", "The native write boundary uses the development module route.");
  const writes = await captureNovelWrites(page);
  const nid = 88;
  const volumeTitle = "海岛篇";
  const entries = [
    { vid: 12601, cid: 18001, content: "渔船经过东边港口。" },
    { vid: 12602, cid: 18002, content: "旅人越过西边山脊。" },
  ];
  const novelPath = `/api/bili/novel/${nid}`;
  await page.route(`${baseUrl}/api/bili/**`, async (route) => {
    const path = new URL(route.request().url()).pathname;
    const json = (data: unknown) => route.fulfill({ json: { ok: true, data } });
    if (path === "/api/bili/novels") return json([{ nid, name: title, authors: authorCredits }]);
    if (path === novelPath) return json({ nid, name: title, authors: authorCredits,
      volumes: entries.map(({ vid }) => ({ nid, vid, title: volumeTitle })) });
    const entry = entries.find(({ vid, cid }) => path === `${novelPath}/vol/${vid}` || path === `${novelPath}/chapter/${cid}`);
    if (!entry) throw new Error(`Unexpected LNovel request: ${path}`);
    const { vid, cid, content } = entry;
    const chapter = { nid, vid, cid, title: "第一章" };
    if (path === `${novelPath}/vol/${vid}`) return json({ nid, vid, name: volumeTitle, chapters: [chapter] });
    return json({ ...chapter, content: `<p>${content}</p>` });
  });

  const downloadTasks = () => page.evaluate(() => JSON.parse(localStorage.getItem("acgn-hub.local-download-tasks.v1") ?? "[]") as LocalDownloadTask[]);
  await page.goto("/#/resources?type=novel&provider=lnovel");
  await page.getByRole("searchbox").fill(title);
  await page.getByRole("button", { name: "启用此来源并搜索", exact: true }).click();
  await page.getByRole("button", { name: "选择作品并查看资源", exact: true }).click();
  const panel = page.getByRole("region", { name: "作品资源", exact: true });
  const volumeLabels = entries.map((_, index) => `${title} · ${volumeTitle} · 第 ${index + 1} 卷`);
  const completedCount = async () => (await downloadTasks()).filter(({ stage }) => stage === "completed").length;
  await expect(panel.locator(".subject-resource-item strong")).toHaveText(volumeLabels);
  for (const label of volumeLabels) await expect(panel.getByRole("checkbox", { name: `选择 ${label}`, exact: true })).toBeVisible();

  await panel.getByRole("button", { name: "下载前预览", exact: true }).click();
  const preview = page.getByRole("dialog", { name: "下载前预览", exact: true });
  await expect(preview.locator("strong")).toHaveText(volumeLabels);
  await preview.getByRole("checkbox", { name: `预览选择 ${volumeLabels[1]}`, exact: true }).check();
  await expect(preview.getByRole("checkbox", { name: `预览选择 ${volumeLabels[0]}`, exact: true })).not.toBeChecked();
  await preview.getByRole("button", { name: "确认下载 1 项", exact: true }).click();
  await expect.poll(completedCount).toBe(1);
  expect(writes[0].content).toContain(entries[1].content);

  await panel.getByRole("button", { name: `下载本卷 ${volumeLabels[0]}`, exact: true }).click();
  await expect.poll(completedCount).toBe(2);
  expect(writes).toHaveLength(2);
  const paths = writes.map(({ outputPath }) => outputPath);
  expect(new Set(paths.map((path) => path.toLowerCase())).size).toBe(2);
  expect(new Set(paths.map((path) => win32.dirname(path))).size).toBe(1);
  for (const path of paths) expect(win32.basename(path)).toMatch(/ \[[a-f0-9]{24}\]\.txt$/);

  await page.reload();
  await expect(panel.locator(".subject-resource-item")).toHaveCount(2);
  const saved = await downloadTasks();
  expect(saved).toHaveLength(2);
  for (const entry of entries) {
    const write = writes.find(({ content }) => content.includes(entry.content));
    expect(write).toBeDefined();
    expect(write!.content).not.toContain(entries.find(({ vid }) => vid !== entry.vid)!.content);
    expect(saved).toContainEqual(expect.objectContaining({ stage: "completed", outputPath: write!.outputPath,
      reading: expect.objectContaining({ resourceId: `${providerId}:${nid}:${entry.vid}`, unitTitle: volumeTitle }) }));
  }
});

test("LNovel opens distinct volumes of the selected work and restores them after reload", async ({ page }) => {
  const searchKeyword = author;
  const calls: string[] = [];
  await page.route(`${baseUrl}/api/bili/**`, async (route) => {
    const path = new URL(route.request().url()).pathname;
    calls.push(path);
    const data = path === "/api/bili/novels"
      ? [{ nid: 88, name: title, authors: authorCredits, description: "固定的日轻作品资料" }]
      : path === "/api/bili/novel/88"
      ? { nid: 88, name: title, authors: authorCredits, volumes }
      : undefined;
    expect(data, "Selecting or restoring a work must not fetch chapter bodies").toBeDefined();
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true, data }) });
  });

  await page.goto("/#/resources?type=novel&provider=lnovel");
  await expect(page.locator(".resource-source select")).toHaveValue("builtin:lnovel");
  await page.getByRole("searchbox").fill(searchKeyword);
  await page.getByRole("button", { name: "启用此来源并搜索", exact: true }).click();
  const choice = page.locator(".resource-work-card").filter({ has: page.getByRole("heading", { name: title, exact: true }) });
  await expect(choice).toBeVisible();
  await expect(choice).toContainText(`作者：${author}`);
  expect(calls).toEqual(["/api/bili/novels"]);
  await choice.getByRole("button", { name: "选择作品并查看资源", exact: true }).click();
  await expect(page).toHaveURL(/#\/media\/source/);
  const detailUrl = page.url();
  const panel = page.getByRole("region", { name: "作品资源", exact: true });
  await expect(panel).toHaveAttribute("data-total", "3");
  await expect(panel.locator(".subject-resource-item")).toHaveCount(3);
  await expect(panel.locator(".subject-resource-item strong")).toHaveText(volumes.map((volume) => `${title} · ${volume.title}`));
  await expect(panel.getByRole("button", { name: /下载本卷/ })).toHaveCount(3);
  await expect(panel.locator(".subject-resource-item").first()).toContainText("中文纯文本，不含插图");
  expect(calls).toEqual(["/api/bili/novels", "/api/bili/novel/88"]);

  await page.reload();
  await expect(page).toHaveURL(detailUrl);
  await expect(page.getByRole("heading", { name: title, exact: true }).first()).toBeVisible();
  await expect(panel).toHaveAttribute("data-total", "3");
  await expect(panel.locator(".subject-resource-item")).toHaveCount(3);
  const restoredSource = panel.getByRole("combobox", { name: "资源来源", exact: true });
  await expect(restoredSource).toHaveValue(providerId);
  await expect(restoredSource).toBeDisabled();
  await expect(restoredSource.locator("option:checked")).toContainText("LNovel");
  await expect(panel.locator(".subject-resource-item strong")).toHaveText(volumes.map((volume) => `${title} · ${volume.title}`));
  const stored = await page.evaluate(() => ({
    sources: JSON.parse(localStorage.getItem("acgn-hub.source-configs.v1") ?? "[]") as Array<{ id: string; enabled: boolean; type: string }>,
    works: JSON.parse(localStorage.getItem("acgn-hub.media-library.v1") ?? "[]") as Array<{ title: string; metadata: Record<string, unknown> }>,
  }));
  expect(stored.sources.find((source) => source.id === "builtin:lnovel")).toMatchObject({ type: "lnovel", enabled: true });
  expect(stored.works).toEqual(expect.arrayContaining([expect.objectContaining({ title, metadata: expect.objectContaining({ sourceType: "lnovel", sourceItemId: "88", sourceConfigId: "builtin:lnovel", sourceQuery: searchKeyword }) })]));
  expect(calls.filter((path) => path === "/api/bili/novels")).toHaveLength(1);
  expect(calls.filter((path) => path === "/api/bili/novel/88")).toHaveLength(2);
  expect(calls.some((path) => /\/vol\/|\/chapter\//.test(path))).toBe(false);

  await page.getByRole("link", { name: "← 返回资源搜索", exact: true }).click();
  await expect(page).toHaveURL(/#\/resources\?/);
  const returnedQuery = new URLSearchParams(new URL(page.url()).hash.split("?")[1]);
  expect(Object.fromEntries(returnedQuery)).toMatchObject({ type: "novel", q: searchKeyword, sourceId: "builtin:lnovel", provider: "lnovel" });
  await expect(page.getByRole("button", { name: "小说", exact: true })).toHaveClass(/active/);
  await expect(page.locator(".resource-source select")).toHaveValue("builtin:lnovel");
  await expect(page.getByRole("searchbox")).toHaveValue(searchKeyword);
  await page.getByRole("button", { name: "搜索来源", exact: true }).click();
  await choice.getByRole("button", { name: "选择作品并查看资源", exact: true }).click();
  await expect(page).toHaveURL(detailUrl);
  await expect(panel).toHaveAttribute("data-total", "3");
  await expect(panel.locator(".subject-resource-item strong")).toHaveText(volumes.map((volume) => `${title} · ${volume.title}`));
  await expect(panel.getByRole("combobox", { name: "资源来源", exact: true })).toHaveValue(providerId);
});

test("separate LNovel APIs return independently and stopped searches discard late results", async ({ page }) => {
  const slowBaseUrl = "https://slow-novel.example.test";
  const slowTitle = "审稿男孩和投稿女孩";
  await page.addInitScript(({ stamp, baseUrl, slowBaseUrl }) => {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (input, init) => {
      if (String(input) === slowBaseUrl + "/api/bili/novels") {
        init?.signal?.addEventListener("abort", () => document.documentElement.setAttribute("data-test-slow-novel-aborted", "yes"), { once: true });
      }
      return originalFetch(input, init);
    };
    const source = (id: string, name: string, url: string) => ({ id, type: "lnovel", name, url, enabled: true, createdAt: stamp, updatedAt: stamp });
    localStorage.setItem("acgn-hub.resource-source-migration.v18", "1");
    localStorage.setItem("acgn-hub.source-configs.v1", JSON.stringify([
      source("fast-novel", "快速日轻索引", baseUrl),
      source("slow-novel", "稍慢日轻索引", slowBaseUrl),
    ]));
  }, { stamp, baseUrl, slowBaseUrl });
  let releaseSlow: () => void = () => undefined;
  const slowGate = new Promise<void>((resolve) => { releaseSlow = resolve; });
  let fastRequests = 0;
  let slowRequests = 0;
  await page.route(`${baseUrl}/api/bili/novels`, async (route) => {
    fastRequests += 1;
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true, data: [{ nid: 88, name: title, authors: authorCredits }] }) });
  });
  await page.route(`${slowBaseUrl}/api/bili/novels`, async (route) => {
    slowRequests += 1;
    if (slowRequests === 1) {
      await slowGate;
      await route.abort().catch(() => undefined);
      return;
    }
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true, data: [{ nid: 1325, name: slowTitle, authors: authorCredits }] }) });
  });
  try {
    await page.goto(`/#/resources?type=novel&q=${encodeURIComponent(author)}&sourceId=all`);
    await expect(page.locator(".resource-source select")).toHaveValue("all");
    await page.getByRole("button", { name: "搜索来源", exact: true }).click();
    await expect.poll(() => slowRequests).toBe(1);
    await expect(page.locator(".resource-work-card")).toHaveCount(1);
    await expect(page.locator(".resource-work-source")).toHaveText("快速日轻索引");
    await expect(page.locator(".resource-work-card").getByRole("heading", { name: title, exact: true })).toBeVisible();
    await expect(page.locator(".resource-search-sources")).toContainText("已返回 1 / 2");
    await expect(page.getByRole("button", { name: "选择作品并查看资源", exact: true })).toBeEnabled();
    const stop = page.getByRole("button", { name: "停止等待", exact: true });
    await expect(stop).toBeVisible();
    await stop.click();
    await expect(page.locator(".resource-search-sources")).toContainText("已停止等待，保留已返回结果");
    await expect(stop).toHaveCount(0);
    await expect(page.locator("html")).toHaveAttribute("data-test-slow-novel-aborted", "yes");
    releaseSlow();
    await expect(page.locator(".resource-work-card")).toHaveCount(1);
    await expect(page.locator(".resource-work-source")).toHaveText("快速日轻索引");
    await expect(page.getByRole("heading", { name: slowTitle, exact: true })).toHaveCount(0);
    await expect(page.locator(".resource-search-sources")).toContainText("已停止等待，保留已返回结果");
    await expect(page.getByRole("button", { name: "搜索来源", exact: true })).toBeEnabled();

    // Only the completed catalogue can be reused.
    await page.getByRole("button", { name: "搜索来源", exact: true }).click();
    await expect(page.locator(".resource-work-card")).toHaveCount(2);
    const fastChoice = page.locator(".resource-work-card").filter({ has: page.getByRole("heading", { name: title, exact: true }) });
    const slowChoice = page.locator(".resource-work-card").filter({ has: page.getByRole("heading", { name: slowTitle, exact: true }) });
    await expect(fastChoice.locator(".resource-work-source")).toHaveText("快速日轻索引");
    await expect(slowChoice.locator(".resource-work-source")).toHaveText("稍慢日轻索引");
    expect(fastRequests).toBe(1);
    expect(slowRequests).toBe(2);
  } finally {
    releaseSlow();
  }
});
