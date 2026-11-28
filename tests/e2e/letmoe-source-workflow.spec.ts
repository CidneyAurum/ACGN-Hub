import type { Page } from "@playwright/test";
import { test, expect } from "./fixtures";

const base = "https://www.letmoe.com";
const sourceId = "letmoe:" + base;
const fileId = sourceId + ":572:16273:40091";
const stable = base + "/resource/16273?acgn_file=40091";
const title = "Fate/stay night";
const file = "https://dl.imoe.uk/letmoe/0d2b07a8-a1a6-4c5b-a388-cc9c5e4b5e04.zip";
const game = { id: 572, name_en_us: title, release_date: "2004-01-30", catalog: { medium: "galgame", titles: [{ title: "命运之夜" }] } };
const edition = { id: 16273, game_id: 572, title: "中文整合版", game_name: title, resource_type: "game", status: "active",
  language: ["zh-cn"], platform: ["win"], runtime: ["native-win"], direct_mirror_count: 1, mirror_count: 2,
  file_size_bytes: 1000, description_html: "<p>人工汉化整合</p>", updated: "2026-11-26" };

async function sourceNetwork(page: Page) {
  const paths: string[] = [];
  const queueSnapshots: Array<{ resource?: { id: string; mediaId: string }; tasks: Array<{ resourceId: string; sourceUrl: string; state: string }> }> = [];
  let hold: Promise<void> | undefined;
  await page.route(base + "/api/v1/**", async (route) => {
    const url = new URL(route.request().url());
    const path = url.pathname.replace("/api/v1", "");
    expect(route.request().method()).toBe("GET");
    expect(route.request().headers()["authorization"]).toBeUndefined();
    expect(route.request().headers()["cookie"]).toBeUndefined();
    paths.push(path);
    let data: unknown;
    if (path === "/games") data = { items: [game], total: 1 };
    else if (path === "/games/572") data = game;
    else if (path === "/games/572/resources") data = { items: [{ id: 16273 }, { id: 16274 }, { id: 16275 }, { id: 16276 }], total: 4 };
    else if (path === "/resources/16273") data = edition;
    else if (path === "/resources/16274") data = { ...edition, id: 16274, title: "日文原版", language: ["ja-jp"], direct_mirror_count: 0, mirror_count: 1 };
    else if (path === "/resources/16275") data = { ...edition, id: 16275, title: "汉化补丁", resource_type: "patch", direct_mirror_count: 0, mirror_count: 1 };
    else if (path === "/resources/16276") data = { ...edition, id: 16276, title: "Gemini 机翻版", direct_mirror_count: 0, mirror_count: 1 };
    else if (path === "/resources/16273/files") data = { items: [{ mirror_id: 40091, state: "ready", file_count: 2, total_bytes: 7000,
      entries: [{ path: "Fate/Fate.exe", size: 4000 }, { path: "Fate/data.xp3", size: 3000 }], truncated: false }] };
    else if (path === "/resources/16273/reveal") {
      queueSnapshots.push(await page.evaluate((id) => ({
        resource: JSON.parse(localStorage.getItem("acgn-hub.resources.v1") || "[]").find((item: { id: string }) => item.id === id),
        tasks: JSON.parse(localStorage.getItem("acgn-hub.download-tasks.v1") || "[]"),
      }), fileId));
      if (hold) await hold;
      data = { resource_id: 16273, mirrors: [{ id: 40091, kind: "s3", url_or_s3_key: file }] };
    } else throw new Error("Unexpected public catalogue request: " + path);
    return route.fulfill({ contentType: "application/json", body: JSON.stringify({ code: 0, data }) });
  });
  return { paths, queueSnapshots, holdReveal(gate?: Promise<void>) { hold = gate; } };
}

test("LetMoe activates a disabled source, separates versions and only reveals a file on explicit download and retry", async ({ page, mockNetwork }) => {
  const network = await sourceNetwork(page);
  await page.addInitScript(() => localStorage.setItem("acgn-hub.settings.v1", JSON.stringify({ incomingDirectory: "D:\\ACGN-E2E\\Incoming" })));
  await page.goto("/#/resources?type=visual_novel&provider=letmoe&q=Fate%2Fstay%20night");
  await expect(page.locator(".resource-source select")).toHaveValue("builtin:letmoe");
  await page.getByRole("button", { name: "启用此来源并搜索", exact: true }).click();
  const card = page.locator(".resource-work-card").filter({ has: page.getByRole("heading", { name: title, exact: true }) });
  await card.getByRole("button", { name: "选择作品并查看资源", exact: true }).click();
  await expect(page).toHaveURL(/#\/media\//);
  const workUrl = page.url();
  const panel = page.getByRole("region", { name: "作品资源", exact: true });
  const rows = panel.locator(".subject-resource-item");
  await expect(rows).toHaveCount(5);
  await expect(rows.filter({ hasText: "机器翻译（来源说明）" })).toHaveCount(1);
  await expect(rows.filter({ hasText: "日文原版" })).toContainText("日文");
  await panel.getByRole("button", { name: "游戏本体", exact: true }).click();
  await expect(rows).toHaveCount(4);
  await expect(rows.filter({ hasText: "汉化补丁" })).toHaveCount(0);
  await panel.getByRole("button", { name: "游戏本体", exact: true }).click();
  const direct = rows.filter({ hasText: "文件 40091" });
  await direct.getByText("查看压缩包内目录", { exact: true }).click();
  await expect(direct).toContainText("Fate/Fate.exe");
  await expect(direct).toContainText("不是独立下载项");
  expect(network.paths.some((path) => path.endsWith("reveal"))).toBe(false);
  await page.reload();
  await expect(rows).toHaveCount(5);
  expect(network.paths.some((path) => path.endsWith("reveal"))).toBe(false);

  let release!: () => void;
  network.holdReveal(new Promise<void>((resolve) => { release = resolve; }));
  try {
    await direct.getByRole("button", { name: "直接下载", exact: false }).click();
    await expect.poll(() => network.queueSnapshots.length).toBe(1);
    await expect(direct.getByRole("button")).toBeDisabled();
    expect(mockNetwork.calls.filter((call) => call.method === "aria2.addUri")).toHaveLength(0);
    const snapshot = network.queueSnapshots[0];
    expect(snapshot.resource).toMatchObject({ id: fileId, mediaId: expect.stringContaining("source:builtin:letmoe:") });
    expect(snapshot.tasks).toEqual(expect.arrayContaining([expect.objectContaining({ resourceId: fileId, sourceUrl: stable, state: "queued" })]));
  } finally { network.holdReveal(); release(); }
  await expect.poll(() => mockNetwork.calls.filter((call) => call.method === "aria2.addUri").length).toBe(1);
  expect(mockNetwork.calls.find((call) => call.method === "aria2.addUri")!.params).toEqual(expect.arrayContaining([[file]]));
  const saved = await page.evaluate(() => JSON.parse(localStorage.getItem("acgn-hub.download-tasks.v1") || "[]"));
  expect(saved).toHaveLength(1);
  expect(saved[0]).toMatchObject({ resourceId: fileId, sourceUrl: stable, state: "downloading" });
  await direct.getByRole("button", { name: "直接下载", exact: false }).click();
  await expect(panel.getByRole("alert")).toContainText("相同链接");
  expect(network.queueSnapshots).toHaveLength(1);

  const gid = [...mockNetwork.taskStates.keys()][0];
  mockNetwork.taskStates.delete(gid);
  mockNetwork.aria2Statuses.set(gid, { status: "error", errorCode: "3", errorMessage: "固定样本：文件访问失败", totalLength: "1000", completedLength: "0", downloadSpeed: "0", files: [] });
  await page.goto("/#/downloads");
  const row = page.locator("article.task-row").filter({ hasText: "LetMoe-16273-40091" });
  await expect(row.locator('[data-state="failed"]')).toBeVisible();
  await row.getByRole("button", { name: "重试", exact: true }).click();
  await expect.poll(() => network.queueSnapshots.length).toBe(2);
  await expect.poll(() => mockNetwork.calls.filter((call) => call.method === "aria2.addUri").length).toBe(2);
  await expect(row.locator('[data-state="downloading"]')).toBeVisible();
  await page.goto(workUrl);
  await expect(rows).toHaveCount(5);
  expect(network.queueSnapshots).toHaveLength(2);
});

test("LetMoe external mirrors open only their exact source page and never enter the engine", async ({ page, mockNetwork }) => {
  const network = await sourceNetwork(page);
  await page.addInitScript(() => {
    (window as unknown as { openedSource?: string }).openedSource = "";
    window.open = (url) => { (window as unknown as { openedSource: string }).openedSource = String(url); return null; };
  });
  await page.goto("/#/resources?type=visual_novel&provider=letmoe&q=572");
  await page.getByRole("button", { name: "启用此来源并搜索", exact: true }).click();
  await page.locator(".resource-work-card").getByRole("button", { name: "选择作品并查看资源", exact: true }).click();
  const panel = page.getByRole("region", { name: "作品资源", exact: true });
  const external = panel.locator(".subject-resource-item").filter({ hasText: "日文原版" });
  await expect(external).toContainText("原站 / 网盘入口");
  await expect(external.getByRole("checkbox")).toHaveCount(0);
  await external.getByRole("button", { name: "打开来源", exact: false }).click();
  await expect.poll(() => page.evaluate(() => (window as unknown as { openedSource: string }).openedSource)).toBe(base + "/resource/16274");
  expect(mockNetwork.calls.filter((call) => call.method === "aria2.addUri")).toHaveLength(0);
  expect(network.paths.some((path) => path.endsWith("reveal"))).toBe(false);
});

test("a failed LetMoe version does not hide the available files and a refresh restores the omitted edition", async ({ page }) => {
  const network = await sourceNetwork(page);
  let failing = true;
  await page.route(base + "/api/v1/resources/16274", async (route) => {
    if (failing) return route.fulfill({ contentType: "application/json", body: JSON.stringify({ code: 503, data: null }) });
    return route.fallback();
  });
  await page.goto("/#/resources?type=visual_novel&provider=letmoe&q=572");
  await page.getByRole("button", { name: "启用此来源并搜索", exact: true }).click();
  await page.locator(".resource-work-card").getByRole("button", { name: "选择作品并查看资源", exact: true }).click();
  const panel = page.getByRole("region", { name: "作品资源", exact: true });
  const rows = panel.locator(".subject-resource-item");
  await expect(rows).toHaveCount(4);
  await expect(rows.filter({ hasText: "文件 40091" }).getByRole("button", { name: "直接下载", exact: false })).toBeEnabled();
  await expect(panel.getByText("有 1 个版本未能完整读取，已保留其它成功结果；可重新检索补全。", { exact: true })).toBeVisible();
  await expect(rows.filter({ hasText: "日文原版" })).toHaveCount(0);
  failing = false;
  await panel.getByRole("button", { name: "重新检索", exact: true }).click();
  await expect(rows).toHaveCount(5);
  await expect(rows.filter({ hasText: "日文原版" })).toHaveCount(1);
  await expect(panel.getByText("有 1 个版本未能完整读取，已保留其它成功结果；可重新检索补全。", { exact: true })).toHaveCount(0);
  expect(network.paths.some((path) => path.endsWith("reveal"))).toBe(false);
});
