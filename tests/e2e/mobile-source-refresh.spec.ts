import type { Page } from "@playwright/test";
import { test, expect } from "./fixtures";
import type { DownloadStatus, DownloadTask } from "../../src/domain/download";
import type { ResourceItem } from "../../src/domain/resource";

const base = "https://www.letmoe.com";
const sourceUrl = base + "/resource/16273?acgn_file=40091";
const refreshedUrl = "https://dl.imoe.uk/letmoe/0d2b07a8-a1a6-4c5b-a388-cc9c5e4b5e04.zip";
const directory = "/data/files/Incoming";
const handle = "native-existing-partial";
const task: DownloadTask = {
  id: "mobile-source-refresh", mediaId: "work", resourceId: "letmoe:https://www.letmoe.com:572:16273:40091",
  sourceName: "LetMoe 测试来源", filename: "来源恢复.zip", engineId: "mobile_http", engineTaskId: handle,
  protocol: "http", sourceUrl, directory, state: "paused", totalBytes: 1000, completedBytes: 500,
  speedBytesPerSecond: 0, files: [], dedupeKey: sourceUrl, createdAt: "2026-11-27", updatedAt: "2026-11-27",
};
const resource: ResourceItem = {
  id: task.resourceId!, sourceId: "letmoe:https://www.letmoe.com", sourceItemId: "572", mediaId: task.mediaId,
  title: "固定直链文件", protocol: "http", targetUrl: sourceUrl,
  metadata: { downloadMode: "direct_file", needsFreshDownloadTarget: true }, createdAt: "2026-11-27",
};
interface NativeCall { command: string; args: Record<string, unknown> }

async function installMobileBoundary(page: Page, nativeState: DownloadStatus["state"]) {
  const calls: NativeCall[] = [];
  let state = nativeState;
  await page.exposeFunction("__e2eMobileHttpInvoke", async (command: string, args: Record<string, unknown>) => {
    calls.push({ command, args });
    expect(args.taskId).toBe(handle);
    if (command === "mobile_http_resume") {
      if (state === "downloading") throw new Error("安卓下载任务正在运行，无法重复启动");
      state = "downloading";
    }
    else if (command !== "mobile_http_status") throw new Error("Unexpected native transfer mutation: " + command);
    return { engineTaskId: handle, state, totalBytes: 1000, completedBytes: 500, speedBytesPerSecond: 0,
      files: [], error: state === "failed" ? "HTTP 403: previous signature expired" : null };
  });
  // Keep the production manager, store and browser repositories. Only Android's
  // capability flag and native IPC boundary are simulated; no device is used.
  await page.route(/\/src\/shared\/runtime\.ts(?:\?.*)?$/, async (route) => {
    const response = await route.fetch();
    const source = await response.text();
    const marker = /export function isAndroidRuntime\(\) \{[^}]+\}/;
    if (!marker.test(source)) throw new Error("Android capability boundary changed");
    await route.fulfill({ response, body: source.replace(marker, "export function isAndroidRuntime() { return true; }") });
  });
  await page.route(/\/src\/infrastructure\/download\/mobile-http-client\.ts(?:\?.*)?$/, async (route) => {
    const response = await route.fetch();
    const source = await response.text();
    const marker = /import\s*\{\s*invoke\s*\}\s*from\s*["'][^"']+["'];?/;
    if (!marker.test(source)) throw new Error("Mobile HTTP native boundary import changed");
    await route.fulfill({ response, body: source.replace(marker,
      "const invoke = (command, args) => window.__e2eMobileHttpInvoke(command, args);") });
  });
  return calls;
}

async function installSourceBoundary(page: Page, revealFails = false) {
  const paths: string[] = [];
  await page.route(base + "/api/v1/**", async (route) => {
    const path = new URL(route.request().url()).pathname.replace("/api/v1", "");
    paths.push(path);
    expect(route.request().method()).toBe("GET");
    let data: unknown;
    if (path === "/resources/16273") data = { id: 16273, game_id: 572, title: "中文整合版", game_name: "固定作品",
      resource_type: "game", status: "active", direct_mirror_count: 1, mirror_count: 1 };
    else if (path === "/resources/16273/files") data = { items: [{ mirror_id: 40091, state: "ready", file_count: 1,
      total_bytes: 1000, entries: [{ path: "game/data.bin", size: 1000 }] }] };
    else if (path === "/resources/16273/reveal") {
      if (revealFails) return route.fulfill({ contentType: "application/json", body: JSON.stringify({ code: 503, data: null }) });
      data = { resource_id: 16273, mirrors: [{ id: 40091, kind: "s3", url_or_s3_key: refreshedUrl }] };
    } else throw new Error("Unexpected source resolution request: " + path);
    await route.fulfill({ contentType: "application/json", body: JSON.stringify({ code: 0, data }) });
  });
  return paths;
}

async function seedTask(page: Page, state: DownloadTask["state"]) {
  await page.addInitScript(({ initialTask, resource, directory }) => {
    if (!localStorage.getItem("acgn-hub.download-tasks.v1")) localStorage.setItem("acgn-hub.download-tasks.v1", JSON.stringify([initialTask]));
    if (!localStorage.getItem("acgn-hub.resources.v1")) localStorage.setItem("acgn-hub.resources.v1", JSON.stringify([resource]));
    localStorage.setItem("acgn-hub.settings.v1", JSON.stringify({ incomingDirectory: directory, autoRenameDownloads: false,
      httpDownloadEngine: "mobile_http", maxConcurrentDownloads: 2 }));
  }, { initialTask: { ...task, state, ...(state === "failed" ? { error: "旧链接已过期" } : {}) }, resource, directory });
}

async function savedRecords(page: Page) {
  return page.evaluate(() => ({
    tasks: JSON.parse(localStorage.getItem("acgn-hub.download-tasks.v1") || "[]") as DownloadTask[],
    resources: JSON.parse(localStorage.getItem("acgn-hub.resources.v1") || "[]") as ResourceItem[],
  }));
}

for (const initialState of ["paused", "failed"] as const) {
  test(`Android ${initialState} source task refreshes its file URL on the same native partial handle`, async ({ page }) => {
    const calls = await installMobileBoundary(page, initialState);
    const paths = await installSourceBoundary(page);
    await seedTask(page, initialState);
    await page.goto("/#/downloads");
    const row = page.locator("article.task-row").filter({ hasText: task.filename });
    await row.getByRole("button", { name: initialState === "paused" ? "继续" : "重试", exact: true }).click();
    await expect(row.locator('[data-state="downloading"]')).toBeVisible();
    expect(calls.filter((call) => call.command !== "mobile_http_status")).toEqual([
      { command: "mobile_http_resume", args: { taskId: handle, replacementUrl: refreshedUrl } },
    ]);
    expect(paths.filter((path) => path.endsWith("/reveal"))).toHaveLength(1);
    const saved = await savedRecords(page);
    expect(saved.tasks).toHaveLength(1);
    expect(saved.tasks[0]).toMatchObject({ id: task.id, engineTaskId: handle, resourceId: resource.id, sourceUrl,
      state: "downloading", completedBytes: 500, totalBytes: 1000 });
    expect(saved.tasks[0].error).toBeUndefined();
    expect(saved.resources).toEqual([resource]);
    expect(JSON.stringify(saved)).not.toContain(refreshedUrl);
    await page.reload();
    await expect(row.locator('[data-state="downloading"]')).toBeVisible();
    expect(paths.filter((path) => path.endsWith("/reveal"))).toHaveLength(1);
    expect(calls.filter((call) => call.command !== "mobile_http_status")).toHaveLength(1);
  });
}

test("Android source resolution failure preserves partial bytes and the native handle", async ({ page }) => {
  const calls = await installMobileBoundary(page, "failed");
  const paths = await installSourceBoundary(page, true);
  await seedTask(page, "failed");
  await page.goto("/#/downloads");
  const row = page.locator("article.task-row").filter({ hasText: task.filename });
  await row.getByRole("button", { name: "重试", exact: true }).click();
  await expect.poll(() => paths.filter((path) => path.endsWith("/reveal")).length).toBe(1);
  await expect(row.locator('[data-state="failed"]')).toBeVisible();
  await expect(row).toContainText("LetMoe");
  expect(calls.filter((call) => call.command !== "mobile_http_status")).toEqual([]);
  const saved = await savedRecords(page);
  expect(saved.tasks[0]).toMatchObject({ id: task.id, engineTaskId: handle, sourceUrl,
    state: "failed", completedBytes: 500, totalBytes: 1000 });
  expect(saved.tasks[0].error).toBeTruthy();
  expect(saved.resources).toEqual([resource]);
});

test("Android resume does not reveal or replace a source URL while its native handle is already downloading", async ({ page }) => {
  const calls = await installMobileBoundary(page, "downloading");
  const paths = await installSourceBoundary(page);
  // A foreground transfer may outlive the last saved paused UI snapshot.
  await seedTask(page, "paused");
  await page.goto("/#/downloads");
  const row = page.locator("article.task-row").filter({ hasText: task.filename });
  await row.getByRole("button", { name: "继续", exact: true }).click();
  await expect(row.locator('[data-state="downloading"]')).toBeVisible();
  expect(calls.some((call) => call.command === "mobile_http_status")).toBe(true);
  expect(calls.filter((call) => call.command !== "mobile_http_status")).toEqual([]);
  expect(paths).toEqual([]);
  expect((await savedRecords(page)).tasks[0]).toMatchObject({ engineTaskId: handle, sourceUrl, completedBytes: 500, state: "downloading" });
});
