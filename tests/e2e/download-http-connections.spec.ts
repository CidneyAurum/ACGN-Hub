import { test, expect } from "./fixtures";

for (const port of [16800, 6800]) {
  test(`new desktop HTTP files use system DNS only for the managed endpoint ${port}`, async ({ page, mockNetwork }) => {
    await page.addInitScript((port) => {
      localStorage.setItem("acgn-hub.settings.v1", JSON.stringify({
        incomingDirectory: "D:\\ACGN-E2E\\Incoming", aria2Endpoint: `http://127.0.0.1:${port}/jsonrpc`, httpConnectionsPerServer: 4,
      }));
      sessionStorage.setItem("acgn-hub.aria2-secret", "e2e-local-secret");
    }, port);
    await page.goto("/#/downloads");
    await page.getByLabel("链接", { exact: true }).fill("https://files.example.test/dns-sample.zip");
    await page.getByRole("button", { name: "开始下载", exact: true }).click();
    await expect(page.locator('article.task-row [data-state="downloading"]')).toHaveCount(1);
    const calls = mockNetwork.calls.filter((call) => call.method === "aria2.addUri");
    expect(calls).toHaveLength(1);
    const options = calls[0].params.at(-1) as Record<string, string>;
    expect(options["async-dns"]).toBe(port === 16800 ? "false" : undefined);
    expect(options).toMatchObject({ split: "4", "max-connection-per-server": "4", "min-split-size": "8388608", "check-certificate": "true" });
    expect(options["disable-ipv6"]).toBeUndefined();
  });
}

test("desktop HTTP connection preference persists, restores and stays separate from task concurrency", async ({ page }) => {
  await page.addInitScript(() => {
    if (!localStorage.getItem("acgn-hub.settings.v1")) localStorage.setItem("acgn-hub.settings.v1", JSON.stringify({
      incomingDirectory: "D:\\ACGN-E2E\\Incoming", libraryDirectory: "D:\\ACGN-E2E\\Library",
      obsidianEbookDirectory: "D:\\ACGN-E2E\\Books", backupDirectory: "D:\\ACGN-E2E\\Backups",
      maxConcurrentDownloads: 3, httpConnectionsPerServer: 4,
    }));
  });
  await page.goto("/#/settings");
  const connections = page.getByRole("spinbutton", { name: "每文件 HTTP 连接数", exact: true });
  const concurrency = page.getByRole("spinbutton", { name: "最大并发任务数", exact: true });
  await expect(connections).toHaveValue("4");
  await expect(concurrency).toHaveValue("3");
  await expect(page.getByText("HTTP 连接数用于之后开始或重新添加的直链任务", { exact: false })).toBeVisible();
  await connections.fill("2");
  await page.getByRole("button", { name: "保存设置", exact: true }).click();
  await expect(page.getByRole("status")).toContainText("设置已保存");
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem("acgn-hub.settings.v1") || "{}"))).toMatchObject({
    maxConcurrentDownloads: 3, httpConnectionsPerServer: 2,
  });
  await connections.fill("8");
  await page.getByRole("button", { name: "恢复已保存", exact: true }).click();
  await expect(connections).toHaveValue("2");
  await page.reload();
  await expect(connections).toHaveValue("2");
  await expect(concurrency).toHaveValue("3");
  await page.setViewportSize({ width: 390, height: 844 });
  await connections.scrollIntoViewIfNeeded();
  await expect(connections).toBeInViewport();
});

test("Android hides desktop connection controls without deleting their saved preference", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("acgn-hub.settings.v1", JSON.stringify({
    incomingDirectory: "/data/files/Incoming", libraryDirectory: "/data/files/Library",
    obsidianEbookDirectory: "/data/files/Books", backupDirectory: "/data/files/Backups",
    maxConcurrentDownloads: 2, httpConnectionsPerServer: 4,
  })));
  // Only the platform capability boundary is fixed. Settings and persistence
  // use their production implementations; no native runtime is invoked.
  await page.route(/\/src\/shared\/runtime\.ts(?:\?.*)?$/, async (route) => {
    const response = await route.fetch();
    const source = await response.text();
    const marker = /export function isAndroidRuntime\(\) \{[^}]+\}/;
    if (!marker.test(source)) throw new Error("Android capability boundary changed");
    await route.fulfill({ response, body: source.replace(marker, "export function isAndroidRuntime() { return true; }") });
  });
  await page.goto("/#/settings");
  await expect(page.getByRole("spinbutton", { name: "每文件 HTTP 连接数", exact: true })).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "原生 HTTP 下载", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "保存设置", exact: true }).click();
  await expect(page.getByRole("status")).toContainText("设置已保存");
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem("acgn-hub.settings.v1") || "{}"))).toMatchObject({
    maxConcurrentDownloads: 2, httpConnectionsPerServer: 4, httpDownloadEngine: "mobile_http",
  });
});
