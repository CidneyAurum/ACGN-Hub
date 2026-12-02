import { expect, test } from "./fixtures";

const source = "https://lnovel.animes.garden";
const sourceName = "测试轻小说来源";
const subjectId = "bangumi:900001";
const workTitle = "纸城纪事";
const sourceTitle = "纸都手记";
const selectedId = 73;
const wrongId = 72;
const selectedVolume = "绑定的第一卷";
const wrongVolume = "另一部作品的第一卷";
const workPath = `/#/media/${encodeURIComponent(subjectId)}`;

test("an explicit source binding reopens the original metadata work and keeps its exact source ID", async ({ page }) => {
  await page.addInitScript(({ source, sourceName }) => {
    const stamp = "2026-11-30T00:00:00Z";
    localStorage.setItem("acgn-hub.resource-source-migration.v18", "1");
    localStorage.setItem("acgn-hub.source-configs.v1", JSON.stringify([{
      id: "builtin:lnovel", type: "lnovel", name: sourceName, url: source,
      enabled: true, createdAt: stamp, updatedAt: stamp,
    }]));
  }, { source, sourceName });
  await page.route("https://api.bgm.tv/v0/subjects/900001", (route) => route.fulfill({ json: {
    id: 900001, type: 1, name: "紙の街の年代記", name_cn: workTitle, platform: "小说",
    infobox: [{ key: "作者", value: "固定作者" }],
  } }));

  const items = [
    { nid: wrongId, name: sourceTitle, authors: [{ name: "另一位作者", position: "author" }] },
    { nid: selectedId, name: sourceTitle, authors: [{ name: "固定作者", position: "author" }] },
  ];
  const catalogueRequests: string[] = [];
  const workRequests: number[] = [];
  const chapterRequests: string[] = [];
  let selectedUnavailable = false;
  await page.route(`${source}/**`, (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/api/bili/novels") {
      catalogueRequests.push(path);
      return route.fulfill({ json: { ok: true, data: items } });
    }
    if (path.startsWith("/api/bili/top/")) {
      catalogueRequests.push(path);
      return route.fulfill({ json: { ok: true, data: { items: [] } } });
    }
    const selected = items.find(({ nid }) => path === `/api/bili/novel/${nid}`);
    if (selected) {
      workRequests.push(selected.nid);
      if (selected.nid === selectedId && selectedUnavailable) {
        return route.fulfill({ json: { ok: false, data: null } });
      }
      return route.fulfill({ json: { ok: true, data: {
        ...selected, volumes: [{ nid: selected.nid, vid: 1, title: selected.nid === selectedId ? selectedVolume : wrongVolume }],
      } } });
    }
    chapterRequests.push(path);
    return route.fulfill({ status: 404, json: { ok: false, data: null } });
  });

  await page.goto(workPath);
  await expect(page.getByRole("heading", { name: workTitle, level: 1, exact: true })).toBeVisible();
  await page.getByRole("button", { name: /查找资源/ }).click();
  const panel = page.getByRole("region", { name: "作品资源", exact: true });
  await expect(panel.getByRole("button", { name: "重新检索", exact: true })).toBeEnabled();
  await page.getByRole("link", { name: /绑定来源作品/ }).click();
  await expect(page).toHaveURL((url) => {
    const [path, query] = url.hash.slice(1).split("?");
    return path === "/resources" && new URLSearchParams(query).get("forWork") === subjectId;
  });

  await expect(page.getByRole("combobox", { name: "检索来源" })).toHaveValue("builtin:lnovel");
  await page.getByRole("searchbox", { name: "作品名称 / 来源作品 ID" }).fill(sourceTitle);
  await page.getByRole("button", { name: "搜索来源", exact: true }).click();
  const candidates = page.getByRole("region", { name: "来源作品候选", exact: true });
  const chosenCard = candidates.getByRole("article").filter({ hasText: `来源作品 ID：${selectedId}` });
  await expect(candidates.getByText(`来源作品 ID：${wrongId}`, { exact: true })).toBeVisible();
  await expect(chosenCard.getByRole("heading", { name: sourceTitle, exact: true })).toBeVisible();
  expect(workRequests).toEqual([]);

  await chosenCard.getByRole("button", { name: "绑定并查看资源", exact: true }).click();
  await expect(page).toHaveURL((url) => url.hash.toLowerCase() === "#/media/bangumi%3a900001?resources=linked");
  await expect(page.getByRole("heading", { name: workTitle, level: 1, exact: true })).toBeVisible();
  const binding = page.getByText(`已绑定：${sourceName} · ${sourceTitle}`, { exact: true });
  await expect(binding).toBeVisible();
  await expect(panel.getByText(selectedVolume, { exact: false })).toBeVisible();
  await expect(panel.getByText(wrongVolume, { exact: false })).toHaveCount(0);
  expect(workRequests).toEqual([selectedId]);

  const catalogueBeforeReload = catalogueRequests.length;
  workRequests.length = 0;
  await page.reload();
  await expect(binding).toBeVisible();
  await expect(panel.getByText(selectedVolume, { exact: false })).toBeVisible();
  expect(catalogueRequests).toHaveLength(catalogueBeforeReload);
  expect(workRequests).toEqual([selectedId]);
  await expect(panel.getByText(wrongVolume, { exact: false })).toHaveCount(0);

  selectedUnavailable = true;
  workRequests.length = 0;
  await page.reload();
  await expect(binding).toBeVisible();
  await expect(panel.getByRole("alert").filter({ hasText: sourceName })).toBeVisible();
  await expect(panel.getByText(selectedVolume, { exact: false })).toHaveCount(0);
  expect(catalogueRequests).toHaveLength(catalogueBeforeReload);
  expect(workRequests).toEqual([selectedId]);

  await page.getByRole("button", { name: "解除绑定", exact: true }).click();
  await expect(binding).toHaveCount(0);
  await expect.poll(() => catalogueRequests.length).toBeGreaterThan(catalogueBeforeReload);
  await expect(panel.getByText(wrongVolume, { exact: false })).toHaveCount(0);
  expect(workRequests).toEqual([selectedId]);
  expect(chapterRequests).toEqual([]);
});

test("a source path change hides previously saved volumes and requires a new binding", async ({ page }) => {
  const oldVolume = "旧来源已保存的分卷";
  await page.addInitScript(({ source, sourceName, subjectId, sourceTitle, selectedId, oldVolume }) => {
    const stamp = "2026-11-30T00:00:00Z";
    const configId = "builtin:lnovel";
    const sourceId = `lnovel:${source}`;
    localStorage.setItem("acgn-hub.resource-source-migration.v18", "1");
    localStorage.setItem("acgn-hub.source-configs.v1", JSON.stringify([{
      id: configId, type: "lnovel", name: sourceName, url: source + "/new",
      enabled: true, createdAt: stamp, updatedAt: stamp,
    }]));
    localStorage.setItem("acgn-hub.confirmed-source-works.v1", JSON.stringify([{
      mediaId: subjectId, configId, configType: "lnovel", endpoint: source,
      sourceItemId: String(selectedId), title: sourceTitle,
    }]));
    localStorage.setItem("acgn-hub.resources.v1", JSON.stringify([{
      id: `${sourceId}:${selectedId}:1`, mediaId: subjectId, sourceId, sourceItemId: String(selectedId),
      title: oldVolume, protocol: "http", targetUrl: `${source}/api/bili/novel/${selectedId}/vol/1`, createdAt: stamp,
      metadata: { provider: "LNovel", downloadMode: "novel_txt", novelId: selectedId, volumeId: 1 },
    }]));
    document.addEventListener("DOMContentLoaded", () => {
      new MutationObserver(() => {
        if (document.getElementById("subject-resources")?.textContent?.includes(oldVolume)) {
          document.documentElement.dataset.staleBoundVolumeShown = "1";
        }
      }).observe(document.body, { childList: true, subtree: true, characterData: true });
    }, { once: true });
  }, { source, sourceName, subjectId, sourceTitle, selectedId, oldVolume });
  await page.route("https://api.bgm.tv/v0/subjects/900001", (route) => route.fulfill({ json: {
    id: 900001, type: 1, name: "紙の街の年代記", name_cn: workTitle, platform: "小说",
  } }));
  const sourceRequests: string[] = [];
  await page.route(`${source}/**`, (route) => {
    sourceRequests.push(new URL(route.request().url()).pathname);
    return route.fulfill({ status: 404, json: { ok: false, data: null } });
  });

  await page.goto(workPath + "?resources=linked");
  const panel = page.getByRole("region", { name: "作品资源", exact: true });
  await expect(panel.getByText("来源地址已变更，请重新绑定", { exact: true })).toBeVisible();
  await expect(panel.getByRole("button", { name: /^(重新检索|搜索资源)$/ })).toBeEnabled();
  await expect(panel.locator(".subject-resource-item")).toHaveCount(0);
  await expect(page.locator("html")).not.toHaveAttribute("data-stale-bound-volume-shown", "1");
  expect(sourceRequests).toEqual([]);
});

test("a displayed candidate cannot replace a binding saved by another window after the search", async ({ page, context }) => {
  const configId = "builtin:lnovel";
  const bindingsKey = "acgn-hub.confirmed-source-works.v1";
  const initial = { mediaId: subjectId, configId, configType: "lnovel", endpoint: source, sourceItemId: "71", title: "原来源作品" };
  const replacement = { ...initial, sourceItemId: String(wrongId), title: "另一窗口选择的作品" };
  await page.addInitScript(({ source, sourceName, bindingsKey, initial, workTitle }) => {
    const stamp = "2026-11-30T00:00:00Z";
    localStorage.setItem("acgn-hub.resource-source-migration.v18", "1");
    localStorage.setItem("acgn-hub.source-configs.v1", JSON.stringify([{
      id: initial.configId, type: initial.configType, name: sourceName, url: source,
      enabled: true, createdAt: stamp, updatedAt: stamp,
    }]));
    localStorage.setItem("acgn-hub.media-library.v1", JSON.stringify([{
      id: initial.mediaId, type: "novel", title: workTitle, aliases: [], externalIds: [], metadata: {},
    }]));
    if (localStorage.getItem(bindingsKey) === null) localStorage.setItem(bindingsKey, JSON.stringify([initial]));
  }, { source, sourceName, bindingsKey, initial, workTitle });
  await page.route("https://api.bgm.tv/v0/subjects/900001", (route) => route.fulfill({ json: {
    id: 900001, type: 1, name: "紙の街の年代記", name_cn: workTitle, platform: "小说",
  } }));
  const detailRequests: string[] = [];
  await page.route(`${source}/**`, (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/api/bili/novels") {
      return route.fulfill({ json: { ok: true, data: [{ nid: selectedId, name: sourceTitle }] } });
    }
    if (path === `/api/bili/novel/${selectedId}`) {
      detailRequests.push(path);
      return route.fulfill({ json: { ok: true, data: { nid: selectedId, name: sourceTitle,
        volumes: [{ nid: selectedId, vid: 1, title: selectedVolume }] } } });
    }
    return route.fulfill({ status: 404, json: { ok: false, data: null } });
  });

  await page.goto(`/#/resources?${new URLSearchParams({ type: "novel", q: sourceTitle, forWork: subjectId, sourceId: configId })}`);
  const search = page.getByRole("button", { name: "搜索来源", exact: true });
  await search.click();
  const candidate = page.getByRole("region", { name: "来源作品候选", exact: true }).getByRole("article").filter({ hasText: `来源作品 ID：${selectedId}` });
  const confirm = candidate.getByRole("button", { name: "绑定并查看资源", exact: true });
  await expect(confirm).toBeEnabled();
  await page.evaluate((name) => {
    window.addEventListener("storage", (event) => {
      if (event.key === name && event.newValue) document.documentElement.dataset.bindingUpdate = event.newValue;
    });
  }, bindingsKey);
  const other = await context.newPage();
  const origin = new URL(page.url()).origin;
  try {
    await other.route("**/*", (route) => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
    await other.goto(`${origin}/#/settings`);
    await other.getByText("来源绑定管理", { exact: true }).click();
    const row = other.getByRole("listitem").filter({ hasText: initial.title });
    await row.getByRole("button", { name: "解除绑定", exact: true }).click();
    await row.getByRole("button", { name: "确认解除", exact: true }).click();
    await expect(row).toHaveCount(0);

    const backupSummary = other.getByText("来源绑定备份", { exact: true });
    await backupSummary.click();
    const backup = other.locator("details").filter({ has: backupSummary });
    await backup.getByLabel("选择来源绑定备份文件", { exact: true }).setInputFiles({
      name: "bindings.json", mimeType: "application/json",
      buffer: Buffer.from(JSON.stringify({ format: "acgn-hub.confirmed-source-works", version: 1, bindings: [replacement] })),
    });
    await expect(backup.getByText(/将新增 1 个来源绑定/)).toBeVisible();
    await backup.getByRole("button", { name: "导入来源绑定", exact: true }).click();
    await expect(backup.getByText(/已导入 1 个来源绑定/)).toBeVisible();
    const restored = await other.evaluate((key) => localStorage.getItem(key), bindingsKey);
    expect(JSON.parse(restored ?? "[]")).toEqual([{ ...replacement, revision: expect.any(String) }]);
    await expect(page.locator("html")).toHaveAttribute("data-binding-update", restored!);

    await confirm.click();
    await expect(page.getByRole("alert")).toContainText("绑定已更改");
    await expect(page).toHaveURL(/#\/resources\?/);
    await expect(page.getByText(`当前绑定为 ${sourceName} · ${replacement.title}（来源作品 ID ${wrongId}）`, { exact: true })).toBeVisible();
    expect(await page.evaluate((key) => localStorage.getItem(key), bindingsKey)).toBe(restored);
    expect(detailRequests).toEqual([]);

    await search.click();
    await expect(confirm).toBeEnabled();
    await confirm.click();
    await expect(page).toHaveURL((url) => url.hash.toLowerCase() === "#/media/bangumi%3a900001?resources=linked");
    await expect(page.getByText(selectedVolume, { exact: false })).toBeVisible();
    expect(JSON.parse(await page.evaluate((key) => localStorage.getItem(key), bindingsKey) ?? "[]")).toEqual([
      { ...initial, sourceItemId: String(selectedId), title: sourceTitle, revision: expect.any(String) },
    ]);
    expect(detailRequests).toEqual([`/api/bili/novel/${selectedId}`]);
  } finally {
    await other.close();
  }
});
