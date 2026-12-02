import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures";

const endpoint = "https://lnovel.animes.garden";
const bindsKey = "acgn-hub.confirmed-source-works.v1";
const configKey = "acgn-hub.source-configs.v1";
const active = { id: "test-active", type: "lnovel", name: "可用的目录", url: endpoint, enabled: true };
const paused = { ...active, id: "test-paused", name: "停用的目录", enabled: false };
const changed = { ...active, id: "test-changed", name: "改址的目录", url: endpoint + "/other" };
const subject = 931021;
const workId = `bangumi:${subject}`;
const binding = { mediaId: workId, configId: active.id, configType: "lnovel", endpoint, sourceItemId: "41", title: "旅行日记" };

async function seed(page: Page, records: Array<typeof binding>, configs: Array<typeof active>): Promise<void> {
  await page.addInitScript(({ bindsKey, configKey, records, configs }) => {
    const stamp = "2026-11-30T00:00:00.000Z";
    localStorage.setItem("acgn-hub.resource-source-migration.v18", "1");
    if (localStorage.getItem(configKey) === null) {
      localStorage.setItem(configKey, JSON.stringify(configs.map((config) => ({ ...config, createdAt: stamp, updatedAt: stamp }))));
    }
    if (localStorage.getItem(bindsKey) === null) localStorage.setItem(bindsKey, JSON.stringify(records));
  }, { bindsKey, configKey, records, configs });
}

test("settings lists all source binding states and asks before removing a record", async ({ page }) => {
  const records = [
    binding,
    { ...binding, mediaId: "bangumi:931022", configId: paused.id, sourceItemId: "42", title: "停用条目" },
    { ...binding, mediaId: "bangumi:931023", configId: changed.id, sourceItemId: "43", title: "旧地址条目" },
    { ...binding, mediaId: "bangumi:931024", configId: "test-missing", sourceItemId: "44", title: "缺少配置的条目" },
  ];
  await seed(page, records, [active, paused, changed]);
  await page.goto("/#/settings");
  await page.getByText("来源绑定管理", { exact: true }).click();
  const list = page.getByRole("list", { name: "已确认来源绑定" });
  await expect(list.getByRole("listitem")).toHaveCount(4);
  await expect(list.getByText("有效", { exact: true })).toBeVisible();
  await expect(list.getByText("来源已停用", { exact: true })).toBeVisible();
  await expect(list.getByText("来源地址或类型已更改", { exact: true })).toBeVisible();
  await expect(list.getByText("缺少来源配置", { exact: true })).toBeVisible();
  await expect(list.getByRole("listitem").filter({ hasText: binding.title }).getByRole("link", { name: "查看作品" }))
    .toHaveAttribute("href", /#\/media\/bangumi%3A931021$/i);

  await page.getByRole("combobox", { name: "绑定状态" }).selectOption("missing");
  await expect(list.getByRole("listitem")).toHaveCount(1);
  await page.getByRole("button", { name: "解除绑定", exact: true }).click();
  await expect(page.getByRole("button", { name: "确认解除", exact: true })).toBeVisible();
  expect(await page.evaluate((key) => JSON.parse(localStorage.getItem(key) ?? "[]"), bindsKey)).toHaveLength(4);
  await page.getByRole("button", { name: "确认解除", exact: true }).click();
  await expect(page.getByText("没有符合条件的绑定。", { exact: true })).toBeVisible();
  expect(await page.evaluate((key) => JSON.parse(localStorage.getItem(key) ?? "[]"), bindsKey)).toEqual(records.slice(0, 3));
});

async function openManagerWithoutBindingNotifications(page: Page): Promise<void> {
  await seed(page, [binding], [active]);
  await page.addInitScript(() => {
    const suppress = (event: Event) => event.stopImmediatePropagation();
    window.addEventListener("storage", suppress, true);
    window.addEventListener("focus", suppress, true);
    document.addEventListener("visibilitychange", suppress, true);
  });
  await page.goto("/#/settings");
  await page.getByText("来源绑定管理", { exact: true }).click();
}

function storedBindings(page: Page): Promise<Array<typeof binding & { revision?: string }>> {
  return page.evaluate((key) => JSON.parse(localStorage.getItem(key) ?? "[]"), bindsKey);
}

async function restoreBindingFromAnotherWindow(page: Page) {
  const other = await page.context().newPage();
  const origin = new URL(page.url()).origin;
  await other.route("**/*", (route) => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
  try {
    await other.goto(`${origin}/#/settings`);
    await other.getByText("来源绑定管理", { exact: true }).click();
    const otherRow = other.getByRole("listitem").filter({ hasText: binding.title });
    await otherRow.getByRole("button", { name: "解除绑定", exact: true }).click();
    await otherRow.getByRole("button", { name: "确认解除", exact: true }).click();
    await expect(otherRow).toHaveCount(0);
    expect(await storedBindings(other)).toEqual([]);

    const summary = other.getByText("来源绑定备份", { exact: true });
    await summary.click();
    const backup = other.locator("details").filter({ has: summary });
    await backup.getByLabel("选择来源绑定备份文件", { exact: true }).setInputFiles({
      name: "bindings.json",
      mimeType: "application/json",
      buffer: Buffer.from(JSON.stringify({ format: "acgn-hub.confirmed-source-works", version: 1, bindings: [binding] })),
    });
    await expect(backup.getByText(/将新增 1 个来源绑定/)).toBeVisible();
    await backup.getByRole("button", { name: "导入来源绑定", exact: true }).click();
    await expect(backup.getByText(/已导入 1 个来源绑定/)).toBeVisible();
    const restored = await storedBindings(other);
    expect(restored).toEqual([{ ...binding, revision: expect.any(String) }]);
    return restored;
  } finally {
    await other.close();
  }
}

test("a pending removal cannot delete an identical binding restored in another window", async ({ page }) => {
  await openManagerWithoutBindingNotifications(page);
  const manager = page.locator("#source-binding-management");
  const original = manager.getByRole("listitem").filter({ hasText: binding.title });
  await original.getByRole("button", { name: "解除绑定", exact: true }).click();
  const confirm = original.getByRole("button", { name: "确认解除", exact: true });
  await expect(confirm).toBeVisible();
  const restored = await restoreBindingFromAnotherWindow(page);

  await expect(confirm).toBeVisible();
  await confirm.click();
  await expect(manager.getByRole("alert")).toContainText("这条绑定已更改，请重新确认");
  expect(await storedBindings(page)).toEqual(restored);
  await expect(original).toBeVisible();

  await original.getByRole("button", { name: "解除绑定", exact: true }).click();
  await confirm.click();
  await expect(original).toHaveCount(0);
  expect(await storedBindings(page)).toEqual([]);
});

test("a pending rebind stops if an identical binding is restored while work metadata loads", async ({ page }) => {
  let release!: () => void;
  const held = new Promise<void>((resolve) => { release = resolve; });
  const subjectUrl = `https://api.bgm.tv/v0/subjects/${subject}`;
  await page.route(subjectUrl, async (route) => {
    await held;
    await route.fulfill({ json: { id: subject, type: 1, name: "旅の手帳", name_cn: "原作旅行手账", platform: "小说" } });
  });
  try {
    await openManagerWithoutBindingNotifications(page);
    const manager = page.locator("#source-binding-management");
    const metadata = page.waitForRequest(subjectUrl);
    await manager.getByRole("button", { name: "重新绑定", exact: true }).click();
    await metadata;
    const restored = await restoreBindingFromAnotherWindow(page);
    release();

    await expect(manager.getByRole("alert")).toContainText("这条绑定已更改，请重新确认");
    await expect(page).toHaveURL(/#\/settings$/);
    expect(await storedBindings(page)).toEqual(restored);

    await manager.getByRole("button", { name: "重新绑定", exact: true }).click();
    await expect(page).toHaveURL(/#\/resources\?/);
    await expect(page.getByText("为《原作旅行手账》选择来源作品。", { exact: false })).toBeVisible();
  } finally {
    release();
  }
});

test("rebinding an unsaved work uses its exact metadata and retains its source selection", async ({ page }) => {
  const uncollected = { ...binding, configId: paused.id };
  await seed(page, [uncollected], [active, paused]);
  let requests = 0;
  await page.route(`https://api.bgm.tv/v0/subjects/${subject}`, (route) => {
    requests++;
    return route.fulfill({ json: { id: subject, type: 1, name: "旅の手帳", name_cn: "原作旅行手账", platform: "小说" } });
  });
  await page.goto("/#/settings");
  await page.getByText("来源绑定管理", { exact: true }).click();
  await page.getByRole("button", { name: "重新绑定", exact: true }).click();
  await expect(page).toHaveURL((url) => {
    const [path, search] = url.hash.slice(1).split("?");
    const query = new URLSearchParams(search);
    return path === "/resources" && query.get("forWork") === workId && query.get("sourceId") === paused.id;
  });
  await expect(page.getByText("为《原作旅行手账》选择来源作品。", { exact: false })).toBeVisible();
  await expect(page.getByRole("combobox", { name: "检索来源" })).toHaveValue(paused.id);
  expect(requests).toBe(1);
  expect(await page.evaluate((key) => JSON.parse(localStorage.getItem(key) ?? "[]"), bindsKey)).toEqual([uncollected]);
  const saved = await page.evaluate((key) => JSON.parse(localStorage.getItem(key) ?? "[]"), configKey);
  expect(saved.find((item: { id: string }) => item.id === paused.id)?.enabled).toBe(false);
});
