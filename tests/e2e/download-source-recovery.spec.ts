import { test, expect } from "./fixtures";
import type { DownloadTask } from "../../src/domain/download";

const directory = "D:\\ACGN-E2E\\Incoming";
const sourceUrl = "https://www.letmoe.com/resource/16273?acgn_file=40091";
const oldGid = "aaaaaaaaaaaaaaaa";
const activeGid = "bbbbbbbbbbbbbbbb";
const refreshedUrl = "https://dl.imoe.uk/letmoe/0d2b07a8-a1a6-4c5b-a388-cc9c5e4b5e04.zip";
const oldTask: DownloadTask = { id: "source-recovery", mediaId: "work", resourceId: "letmoe:https://www.letmoe.com:572:16273:40091",
  sourceName: "LetMoe 测试来源", filename: "来源恢复.zip", engineId: "aria2", engineEndpoint: "http://127.0.0.1:16800/jsonrpc", engineTaskId: oldGid,
  protocol: "http", sourceUrl, directory, state: "failed", totalBytes: 1000, completedBytes: 500, speedBytesPerSecond: 0, files: [],
  error: "上次连接暂时失败", dedupeKey: sourceUrl, createdAt: "2026-11-27", updatedAt: "2026-11-27" };

test("retry recovers a source file already completed by the engine without revealing or downloading it again", async ({ page, mockNetwork }) => {
  const path = directory + "\\来源恢复.zip";
  mockNetwork.aria2Statuses.set(oldGid, { status: "complete", totalLength: "1000", completedLength: "1000", downloadSpeed: "0", files: [{ path }] });
  const sourceCalls: string[] = [];
  await page.route("https://www.letmoe.com/api/v1/**", async (route) => {
    sourceCalls.push(route.request().url());
    return route.fulfill({ contentType: "application/json", body: JSON.stringify({ code: 503, data: null }) });
  });
  await page.addInitScript(({ task, directory }) => {
    if (!localStorage.getItem("acgn-hub.download-tasks.v1")) localStorage.setItem("acgn-hub.download-tasks.v1", JSON.stringify([task]));
    localStorage.setItem("acgn-hub.settings.v1", JSON.stringify({ incomingDirectory: directory, autoRenameDownloads: false }));
  }, { task: oldTask, directory });
  await page.goto("/#/downloads");
  const row = page.locator("article.task-row").filter({ hasText: "来源恢复.zip" });
  await row.getByRole("button", { name: "重试", exact: true }).click();
  await expect(row.locator('[data-state="completed"]')).toBeVisible();
  const saved = await page.evaluate(() => JSON.parse(localStorage.getItem("acgn-hub.download-tasks.v1") || "[]") as DownloadTask[]);
  expect(saved).toHaveLength(1);
  expect(saved[0]).toMatchObject({ id: oldTask.id, sourceUrl, state: "completed", files: [path], tempPath: path });
  expect(saved[0].error).toBeUndefined();
  await page.reload();
  await expect(row.locator('[data-state="completed"]')).toBeVisible();
  expect(sourceCalls).toEqual([]);
  expect(mockNetwork.calls.filter((call) => ["aria2.addUri", "aria2.forceRemove"].includes(call.method))).toEqual([]);
});

test("an unavailable source association does not cancel the old partial after a queued retry gets its slot", async ({ page, mockNetwork }) => {
  const busy: DownloadTask = { ...oldTask, id: "busy", filename: "正在下载.zip", resourceId: undefined, engineTaskId: activeGid,
    sourceUrl: "https://files.example.test/busy.zip", state: "downloading", error: undefined, dedupeKey: "busy" };
  mockNetwork.aria2Statuses.set(oldGid, { status: "error", errorCode: "22", errorMessage: "HTTP 403", totalLength: "1000", completedLength: "500", downloadSpeed: "0", files: [] });
  mockNetwork.aria2Statuses.set(activeGid, { status: "active", totalLength: "1000", completedLength: "500", downloadSpeed: "100", files: [] });
  await page.addInitScript(({ tasks, directory }) => {
    localStorage.setItem("acgn-hub.download-tasks.v1", JSON.stringify(tasks));
    localStorage.setItem("acgn-hub.resources.v1", "[]"); // A removed resource must not become an arbitrary page download.
    localStorage.setItem("acgn-hub.settings.v1", JSON.stringify({ incomingDirectory: directory, maxConcurrentDownloads: 1, autoRenameDownloads: false }));
  }, { tasks: [oldTask, busy], directory });
  await page.goto("/#/downloads");
  const row = page.locator("article.task-row").filter({ hasText: "来源恢复.zip" });
  await row.getByRole("button", { name: "重试", exact: true }).click();
  await expect(row.locator('[data-state="queued"]')).toBeVisible();
  await page.locator("article.task-row").filter({ hasText: "正在下载.zip" }).getByRole("button", { name: "暂停", exact: true }).click();
  await expect(row.locator('[data-state="failed"]')).toBeVisible();
  await expect(row).toContainText("来源记录不可用");
  const saved = await page.evaluate(() => JSON.parse(localStorage.getItem("acgn-hub.download-tasks.v1") || "[]") as DownloadTask[]);
  expect(saved.find((item) => item.id === oldTask.id)).toMatchObject({ engineTaskId: oldGid, completedBytes: 500, state: "failed", sourceUrl });
  expect(mockNetwork.calls.filter((call) => ["aria2.addUri", "aria2.forceRemove"].includes(call.method))).toEqual([]);
});

test("a paused aria2 source task resumes the existing engine job without requesting a different link", async ({ page, mockNetwork }) => {
  const sourceCalls: string[] = [];
  await page.route("https://www.letmoe.com/api/v1/**", async (route) => {
    sourceCalls.push(route.request().url());
    return route.fulfill({ contentType: "application/json", body: JSON.stringify({ code: 503, data: null }) });
  });
  mockNetwork.aria2Statuses.set(oldGid, { status: "paused", totalLength: "1000", completedLength: "500", files: [] });
  await page.addInitScript(({ task, directory }) => {
    localStorage.setItem("acgn-hub.download-tasks.v1", JSON.stringify([task]));
    localStorage.setItem("acgn-hub.settings.v1", JSON.stringify({ incomingDirectory: directory, autoRenameDownloads: false }));
  }, { task: { ...oldTask, state: "paused" }, directory });
  await page.goto("/#/downloads");
  const row = page.locator("article.task-row").filter({ hasText: "来源恢复.zip" });
  await row.getByRole("button", { name: "继续", exact: true }).click();
  await expect(row.locator('[data-state="downloading"]')).toBeVisible();
  expect(sourceCalls).toEqual([]);
  expect(mockNetwork.calls.filter((call) => call.method === "aria2.unpause").map((call) => call.params.at(-1))).toEqual([oldGid]);
  expect(mockNetwork.calls.filter((call) => ["aria2.changeUri", "aria2.addUri", "aria2.forceRemove"].includes(call.method))).toEqual([]);
  const saved = await page.evaluate(() => JSON.parse(localStorage.getItem("acgn-hub.download-tasks.v1") || "[]") as DownloadTask[]);
  expect(saved[0]).toMatchObject({ engineTaskId: oldGid, sourceUrl, completedBytes: 500, state: "downloading" });
});

test("a failed aria2 source task uses a separate output and retains its stable source record", async ({ page, mockNetwork }) => {
  const path = directory + "\\来源恢复.zip";
  mockNetwork.aria2Statuses.set(oldGid, { status: "error", errorCode: "22", errorMessage: "HTTP 403", totalLength: "1000", completedLength: "500", downloadSpeed: "0",
    files: [{ path }] });
  await page.route("https://www.letmoe.com/api/v1/**", async (route) => {
    const pathName = new URL(route.request().url()).pathname;
    const data = pathName.endsWith("/resources/16273")
      ? { id: 16273, game_id: 572, title: "中文整合版", game_name: "固定作品", resource_type: "game", status: "active", direct_mirror_count: 1, mirror_count: 1 }
      : pathName.endsWith("/resources/16273/files")
        ? { items: [{ mirror_id: 40091, state: "ready", file_count: 1, total_bytes: 1000, entries: [{ path: "game/data.bin", size: 1000 }] }] }
        : { resource_id: 16273, mirrors: [{ id: 40091, kind: "s3", url_or_s3_key: refreshedUrl }] };
    return route.fulfill({ contentType: "application/json", body: JSON.stringify({ code: 0, data }) });
  });
  await page.addInitScript(({ task, directory }) => {
    localStorage.setItem("acgn-hub.download-tasks.v1", JSON.stringify([task]));
    localStorage.setItem("acgn-hub.resources.v1", JSON.stringify([{
      id: task.resourceId, sourceId: "letmoe:https://www.letmoe.com", sourceItemId: "572", mediaId: task.mediaId,
      title: "固定作品", protocol: "http", targetUrl: task.sourceUrl, metadata: { downloadMode: "direct_file", needsFreshDownloadTarget: true }, createdAt: "2026-11-27",
    }]));
    localStorage.setItem("acgn-hub.settings.v1", JSON.stringify({ incomingDirectory: directory, autoRenameDownloads: false }));
  }, { task: { ...oldTask, state: "failed" }, directory });
  await page.goto("/#/downloads");
  const row = page.locator("article.task-row").filter({ hasText: "来源恢复" });
  await row.getByRole("button", { name: "重试", exact: true }).click();
  await expect(row.locator('[data-state="downloading"]')).toBeVisible();
  const starts = mockNetwork.calls.filter((call) => call.method === "aria2.addUri");
  expect(starts).toHaveLength(1);
  expect(starts[0].params.slice(-2)).toEqual([[refreshedUrl], expect.objectContaining({ out: expect.stringMatching(/^来源恢复 - 重试 [a-f\d-]+\.zip$/) })]);
  expect(mockNetwork.calls.filter((call) => ["aria2.changeUri", "aria2.unpause", "aria2.forceRemove"].includes(call.method))).toEqual([]);
  const saved = await page.evaluate(() => JSON.parse(localStorage.getItem("acgn-hub.download-tasks.v1") || "[]") as DownloadTask[]);
  expect(saved).toHaveLength(1);
  const options = starts[0].params.at(-1) as { out: string; gid?: string };
  expect(saved[0]).toMatchObject({ id: oldTask.id, engineTaskId: options.gid ?? "0000000000000001", sourceUrl, state: "downloading" });
  expect(saved[0].filename).toBe(options.out);
  expect(JSON.stringify(saved)).not.toContain(refreshedUrl);
});

test("retry adopts a reserved aria2 task after losing its receipt without acquiring another signed link", async ({ page, mockNetwork }) => {
  const creatorPage = "https://npckc.itch.io/one-night-hot-springs";
  const issuedPage = `${creatorPage}/download/fixed-issued`;
  const uploadId = "2436127";
  const issuedFile = `${creatorPage}/file/${uploadId}`;
  const stable = `${creatorPage}?acgn_upload=${uploadId}`;
  const signed = "https://itchio-mirror.fixed123.r2.cloudflarestorage.com/game.zip?X-Amz-Signature=fake-receipt-fixture";
  const previousPath = directory + "\\来源恢复.zip";
  const task = { ...oldTask, sourceName: "itch.io 测试来源", resourceId: `itch_freeware:npckc/one-night-hot-springs:${uploadId}`,
    sourceUrl: stable, dedupeKey: stable };
  const sourceRequests: string[] = [];
  mockNetwork.aria2Statuses.set(oldGid, { status: "error", errorCode: "22", totalLength: "1000", completedLength: "500", files: [{ path: previousPath }] });
  mockNetwork.loseNextAria2AddReceipt = true;
  await page.route(`${creatorPage}**`, async (route) => {
    const url = route.request().url();
    sourceRequests.push(url);
    const text = (body: string) => route.fulfill({ contentType: "text/html", body });
    const json = (body: unknown) => route.fulfill({ contentType: "application/json", body: JSON.stringify(body) });
    if (url === creatorPage) return text(`<script>init_ViewGame('#game', ${JSON.stringify({ generate_download_url: `${creatorPage}/download_url`,
      game: { id: 226937, slug: "one-night-hot-springs", min_price: 0, actual_price: 0 } })});</script>`);
    if (url === `${creatorPage}/purchase`) return text('<meta name="csrf_token" value="fixture"><a class="direct_download_btn"></a>');
    if (url === `${creatorPage}/download_url`) return json({ url: issuedPage });
    if (url === issuedPage) return text(`<meta name="csrf_token" value="fixture"><div class="upload">
      <a class="download_btn" data-upload_id="${uploadId}"></a><strong class="name" title="one-night-hot-springs-win-linux.zip"></strong>
      <span class="icon-windows8"></span></div>`);
    if (url === issuedFile) return json({ url: signed, external: false });
    throw new Error("Unexpected source request " + url);
  });
  await page.addInitScript(({ task, directory }) => {
    if (!localStorage.getItem("acgn-hub.download-tasks.v1")) localStorage.setItem("acgn-hub.download-tasks.v1", JSON.stringify([task]));
    localStorage.setItem("acgn-hub.resources.v1", JSON.stringify([{
      id: task.resourceId, sourceId: "itch_freeware:https://itch.io", sourceItemId: "npckc/one-night-hot-springs", mediaId: task.mediaId,
      title: "固定作品", protocol: "http", targetUrl: task.sourceUrl, metadata: { downloadMode: "direct_file", needsFreshDownloadTarget: true }, createdAt: "2026-11-27",
    }]));
    localStorage.setItem("acgn-hub.settings.v1", JSON.stringify({ incomingDirectory: directory, autoRenameDownloads: false }));
    sessionStorage.setItem("acgn-hub.aria2-secret", "e2e-local-secret");
  }, { task, directory });

  await page.goto("/#/downloads");
  const row = page.locator("article.task-row").filter({ hasText: "来源恢复" });
  await row.getByRole("button", { name: "重试", exact: true }).click();
  await expect(row.locator('[data-state="downloading"]')).toBeVisible();
  const starts = mockNetwork.calls.filter((call) => call.method === "aria2.addUri");
  expect(starts).toHaveLength(1);
  const options = starts[0].params.at(-1) as { out: string; gid: string };
  expect(starts[0].params.at(-2)).toEqual([signed]);
  expect(options.gid).toMatch(/^[a-f\d]{16}$/);
  expect(options.gid).not.toBe(oldGid);
  expect(mockNetwork.aria2LostAddReceipts).toEqual([options.gid]);
  expect(mockNetwork.calls.some((call) => call.method === "aria2.tellStatus" && call.params.includes(options.gid))).toBe(true);
  const readDownloadState = () => page.evaluate(() => ({
    raw: JSON.stringify([Object.entries(localStorage), Object.entries(sessionStorage)]),
    tasks: JSON.parse(localStorage.getItem("acgn-hub.download-tasks.v1") ?? "[]") as DownloadTask[],
  }));
  const saved = await readDownloadState();
  expect(saved.tasks).toEqual([expect.objectContaining({ id: task.id, engineTaskId: options.gid, filename: options.out, sourceUrl: stable,
    state: "downloading", files: [directory.replace(/\\/g, "/") + "/" + options.out] })]);
  expect(saved.tasks[0].pendingAria2).toBeUndefined();
  expect(saved.raw).not.toContain("X-Amz-Signature");
  expect(saved.raw).not.toContain("fake-receipt-fixture");

  await page.reload();
  await expect(row.locator('[data-state="downloading"]')).toBeVisible();
  expect((await readDownloadState()).tasks[0]).toMatchObject({ engineTaskId: options.gid, sourceUrl: stable });
  expect(sourceRequests.filter((url) => url === issuedFile)).toHaveLength(1);
  expect(mockNetwork.calls.filter((call) => call.method === "aria2.addUri")).toHaveLength(1);
});
