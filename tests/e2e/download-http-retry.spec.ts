import type { Page } from "@playwright/test";
import { test, expect } from "./fixtures";
import type { DownloadStatus, DownloadTask } from "../../src/domain/download";

type NativeStatus = Omit<DownloadStatus, "error"> & { error?: string | null };
const directory = "/data/files/Incoming";
const waitingReason = "下载来源返回 HTTP 503 Service Unavailable；等待 9 秒后自动重试（1/2）";

function task(id: string, extra: Partial<DownloadTask> = {}): DownloadTask {
  const sourceUrl = `https://fixture.example.test/${id}.txt`;
  return { id, engineId: "mobile_http", engineTaskId: "native-" + id, filename: id + ".txt",
    protocol: "http", sourceUrl, directory, state: "downloading", stage: "retry_wait",
    totalBytes: 1000, completedBytes: 200, speedBytesPerSecond: 0, connections: 0,
    files: [], error: waitingReason, dedupeKey: sourceUrl,
    createdAt: "2026-11-29T10:39:14.718Z", updatedAt: "2026-11-29T10:39:18.520Z", ...extra };
}

async function mobileFixture(page: Page, tasks: DownloadTask[]) {
  const calls: Array<{ command: string; args: Record<string, unknown> }> = [];
  const errors = new Map<string, string>();
  const statuses = new Map<string, NativeStatus>(tasks.map((item) => [item.engineTaskId!, {
    engineTaskId: item.engineTaskId, state: item.state, stage: item.stage, totalBytes: item.totalBytes,
    completedBytes: item.completedBytes, speedBytesPerSecond: 0, connections: 0, files: [], error: item.error,
  }]));
  await page.exposeFunction("__e2eHttpRetryInvoke", async (command: string, args: Record<string, unknown>) => {
    calls.push({ command, args });
    if (command === "mobile_http_start") {
      const handle = "native-added-" + calls.filter((call) => call.command === "mobile_http_start").length;
      const status: NativeStatus = { engineTaskId: handle, state: "downloading", stage: "connecting",
        totalBytes: 1000, completedBytes: 0, speedBytesPerSecond: 0, connections: 0, files: [] };
      statuses.set(handle, status);
      return status;
    }
    const handle = String(args.taskId);
    const current = statuses.get(handle);
    if (!current) throw new Error("Unexpected native handle: " + handle);
    if (command === "mobile_http_status") {
      if (errors.has(handle)) throw new Error(errors.get(handle));
      return current;
    }
    if (command === "mobile_http_resume") {
      const status: NativeStatus = { ...current, state: "downloading", stage: "retry_wait", error: waitingReason };
      statuses.set(handle, status);
      return status;
    }
    throw new Error("Unexpected native operation: " + command);
  });
  // Production pages, manager, store and browser repositories are retained.
  // Only Android capability detection and its native IPC boundary are simulated.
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
    if (!marker.test(source)) throw new Error("Mobile HTTP native boundary changed");
    await route.fulfill({ response, body: source.replace(marker,
      "const invoke = (command, args) => window.__e2eHttpRetryInvoke(command, args);") });
  });
  await page.addInitScript(({ tasks, directory }) => {
    if (!localStorage.getItem("acgn-hub.download-tasks.v1")) localStorage.setItem("acgn-hub.download-tasks.v1", JSON.stringify(tasks));
    localStorage.setItem("acgn-hub.settings.v1", JSON.stringify({ incomingDirectory: directory,
      httpDownloadEngine: "mobile_http", autoRenameDownloads: false, maxConcurrentDownloads: 3 }));
  }, { tasks, directory });
  return { calls, errors, statuses };
}

async function savedTasks(page: Page): Promise<DownloadTask[]> {
  return page.evaluate(() => JSON.parse(localStorage.getItem("acgn-hub.download-tasks.v1") || "[]"));
}

test("Android automatic HTTP retry waits keep their reason through refresh and reload without engine warnings", async ({ page }, testInfo) => {
  const initial = task("automatic-retry");
  const native = await mobileFixture(page, [initial]);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/#/downloads");
  const row = page.locator("article.task-row").filter({ hasText: initial.filename });
  const label = row.locator('[data-state="downloading"]');
  await expect(label).toHaveText("等待自动重试");
  await expect(row.locator(".task-phase-detail")).toHaveText(waitingReason);
  await expect(row.locator(".task-meta .error-text")).toHaveCount(0);
  await expect(row).not.toContainText("引擎状态异常");
  await row.screenshot({ path: testInfo.outputPath("retry-wait-row.png"), animations: "disabled" });
  await expect(row.getByRole("button", { name: "暂停", exact: true })).toBeEnabled();
  await expect(row.getByRole("button", { name: "取消", exact: true })).toBeEnabled();
  const refresh = page.getByRole("button", { name: "刷新", exact: true });
  await refresh.click();
  await expect(refresh).toBeEnabled();
  await expect(label).toHaveText("等待自动重试");
  await page.reload();
  await expect(label).toHaveText("等待自动重试");
  await expect(row.locator(".task-phase-detail")).toHaveText(waitingReason);
  expect((await savedTasks(page))[0]).toMatchObject({ id: initial.id, state: "downloading", stage: "retry_wait", error: waitingReason, completedBytes: 200 });
  expect(native.calls.filter((call) => call.command !== "mobile_http_status")).toEqual([]);
  native.statuses.set(initial.engineTaskId!, { engineTaskId: initial.engineTaskId, state: "downloading", stage: "downloading",
    totalBytes: 1000, completedBytes: 300, speedBytesPerSecond: 50, connections: 1, files: [], error: null });
  await refresh.click();
  await expect(label).toHaveText("正在传输");
  await expect(row.locator(".task-phase-detail")).toHaveCount(0);
  await expect(row).not.toContainText(waitingReason);
});

test("manual native status failures override an earlier retry wait and clear when status recovers", async ({ page }) => {
  const initial = task("retry-status-failure");
  const native = await mobileFixture(page, [initial]);
  await page.goto("/#/downloads");
  const row = page.locator("article.task-row").filter({ hasText: initial.filename });
  const label = row.locator('[data-state="downloading"]');
  const refresh = page.getByRole("button", { name: "刷新", exact: true });
  await expect(label).toHaveText("等待自动重试");
  native.errors.set(initial.engineTaskId!, "原生状态读取失败（固定样本）");
  await refresh.click();
  await expect(label).toHaveText("状态待刷新");
  await expect(row.locator(".task-phase-detail")).toContainText("当前无法确认引擎状态");
  await expect(row.locator(".task-meta .error-text")).toContainText(["错误码：ENGINE_STATUS_UNAVAILABLE", "原生状态读取失败（固定样本）"]);
  await expect(row).not.toContainText("等待自动重试");
  await expect(row).not.toContainText(waitingReason);
  native.errors.set(initial.engineTaskId!, "connection refused（固定状态错误）");
  await refresh.click();
  await expect(label).toHaveText("引擎连接失败");
  native.errors.delete(initial.engineTaskId!);
  await refresh.click();
  await expect(label).toHaveText("等待自动重试");
  await expect(row.locator(".task-phase-detail")).toHaveText(waitingReason);
  await expect(row.locator(".task-meta .error-text")).toHaveCount(0);
});

test("older Android 503 and 429 failures explain existing retry and direct-link actions without losing records", async ({ page }, testInfo) => {
  const unavailable = task("legacy-503", { state: "failed", stage: "connecting", totalBytes: 0, completedBytes: 0,
    error: "下载来源返回 HTTP 503 Service Unavailable" });
  const limited = task("legacy-429", { state: "failed", stage: undefined, totalBytes: 0, completedBytes: 0,
    error: "下载来源返回 HTTP 429 Too Many Requests" });
  const forbidden = task("other-http-failure", { state: "failed", stage: "connecting",
    error: "下载来源返回 HTTP 403 Forbidden" });
  const native = await mobileFixture(page, [unavailable, limited, forbidden]);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/#/downloads");
  const row = (name: string) => page.locator("article.task-row").filter({ hasText: name });
  const unavailableRow = row(unavailable.filename!);
  const limitedRow = row(limited.filename!);
  await expect(unavailableRow.locator(".task-http-guidance")).toContainText("文件服务器暂时不可用（HTTP 503）");
  await expect(unavailableRow.locator(".task-http-guidance")).toContainText("在上方添加其它可用的文件直链");
  await expect(limitedRow.locator(".task-http-guidance")).toContainText("限制了请求频率（HTTP 429）");
  await expect(limitedRow.locator(".task-http-guidance")).toContainText("避免连续点击");
  await expect(unavailableRow).toContainText(unavailable.error!);
  await expect(limitedRow).toContainText(limited.error!);
  await expect(row(forbidden.filename!).locator(".task-http-guidance")).toHaveCount(0);
  await unavailableRow.screenshot({ path: testInfo.outputPath("legacy-503-guidance.png"), animations: "disabled" });
  expect(await savedTasks(page)).toEqual([unavailable, limited, forbidden]);
  await unavailableRow.getByRole("button", { name: "重试", exact: true }).click();
  await expect(unavailableRow.locator('[data-state="downloading"]')).toHaveText("等待自动重试");
  await expect(unavailableRow.locator(".task-http-guidance")).toHaveCount(0);
  expect(native.calls.filter((call) => call.command !== "mobile_http_status")).toEqual([
    { command: "mobile_http_resume", args: { taskId: unavailable.engineTaskId } },
  ]);
  const mirror = "https://fixture.example.test/recovered.txt";
  await page.getByPlaceholder("https://example.com/file.zip", { exact: true }).fill(mirror);
  await page.getByRole("button", { name: "开始下载", exact: true }).click();
  await expect(row("recovered.txt")).toBeVisible();
  const stored = await savedTasks(page);
  expect(stored).toHaveLength(4);
  expect(stored.filter((item) => item.id === unavailable.id)).toHaveLength(1);
  expect(stored.find((item) => item.id === unavailable.id)).toMatchObject({ sourceUrl: unavailable.sourceUrl, engineTaskId: unavailable.engineTaskId });
  expect(stored.find((item) => item.id === limited.id)).toEqual(limited);
  expect(native.calls.filter((call) => call.command === "mobile_http_start")).toHaveLength(1);
  expect(native.calls.find((call) => call.command === "mobile_http_start")?.args.url).toBe(mirror);
});
