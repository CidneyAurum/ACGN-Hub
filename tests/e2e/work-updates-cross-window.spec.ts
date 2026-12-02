import type { BrowserContext, Page } from "@playwright/test";
import { expect, test } from "./fixtures";

const endpoint = "https://lnovel.animes.garden";
const stamp = "2026-11-30T10:00:00Z";
const updatesKey = "acgn-hub.work-updates.v1";
const sources = [
  { id: "cross-window-disable", type: "lnovel", name: "窗边书库" },
  { id: "cross-window-keep", type: "lnovel", name: "山海书库" },
].map((source) => ({ ...source, url: endpoint, enabled: true, createdAt: stamp, updatedAt: stamp }));

function makeNovels(entries: Array<{ nid: number; title: string; configId: string }>) {
  return entries.map(({ nid, title, configId }) => {
    const media = { id: `bangumi:984${nid}`, type: "novel", title, aliases: [], externalIds: [], metadata: {} };
    const binding = { mediaId: media.id, configId, configType: "lnovel", endpoint, sourceItemId: String(nid), title };
    const bindingKey = JSON.stringify([media.id, configId, "lnovel", endpoint, String(nid)]);
    const initialId = `lnovel:${endpoint}:${nid}:1`;
    const update = { id: `lnovel:${endpoint}:${nid}:2`, title: `${title} · 第二卷 新篇` };
    return { nid, media, binding, bindingKey, initialId, update, url: `${endpoint}/api/bili/novel/${nid}` };
  });
}

const novels = makeNovels([
  { nid: 461, title: "林中读信", configId: sources[0].id },
  { nid: 462, title: "松海旧闻", configId: sources[1].id },
  { nid: 463, title: "浮云编年", configId: sources[1].id },
]);

function initialSnapshots(works: typeof novels) {
  return works.map(({ bindingKey, initialId }) => [bindingKey, { checkedAt: stamp, seen: [initialId], unread: [] }]);
}

function holdReply(): { ready: Promise<void>; release: () => void } {
  let release!: () => void;
  const ready = new Promise<void>((resolve) => { release = resolve; });
  return { ready, release };
}

async function seedUpdates(page: Page, works: typeof novels): Promise<void> {
  await page.addInitScript(({ sources, works, baseline, updatesKey }) => {
    if (localStorage.getItem(updatesKey) !== null) return;
    localStorage.setItem("acgn-hub.resource-source-migration.v18", "1");
    localStorage.setItem("acgn-hub.source-configs.v1", JSON.stringify(sources));
    localStorage.setItem("acgn-hub.media-library.v1", JSON.stringify(works.map(({ media }) => media)));
    localStorage.setItem("acgn-hub.confirmed-source-works.v1", JSON.stringify(works.map(({ binding }) => binding)));
    localStorage.setItem(updatesKey, JSON.stringify(baseline));
  }, { sources, works, baseline: initialSnapshots(works), updatesKey });
}

async function blockOtherTabRequests(context: BrowserContext, origin: string): Promise<string[]> {
  const unexpected: string[] = [];
  await context.route("**/*", (route) => {
    if (new URL(route.request().url()).origin === origin) return route.continue();
    unexpected.push(route.request().url());
    return route.abort("blockedbyclient");
  });
  return unexpected;
}

function firstSourceRow(page: Page) {
  return page.locator("article.source-row").filter({ has: page.getByRole("heading", { name: sources[0].name, exact: true }) });
}

function listing(novel: (typeof novels)[number]) {
  return { ok: true, data: { nid: novel.nid, name: novel.media.title, volumes: [
    { nid: novel.nid, vid: 1, title: "第一卷 起点" },
    { nid: novel.nid, vid: 2, title: "第二卷 新篇" },
  ] } };
}

test("另一标签页停用来源或取消收藏时，追更只保存仍有效的结果", async ({ page, context }) => {
  const [disabled, uncollected, kept] = novels;
  const staleReplies = holdReply();
  const keptReply = holdReply();
  const requests: string[] = [];
  const settled: string[] = [];
  await seedUpdates(page, novels);
  for (const novel of novels) {
    await page.route(novel.url, async (route) => {
      requests.push(novel.url);
      await (novel === kept ? keptReply.ready : staleReplies.ready);
      const reply = route.fulfill({ json: listing(novel) });
      if (novel === kept) await reply;
      else await reply.catch(() => undefined); // The browser can close an aborted request before this reply arrives.
      settled.push(novel.url);
    });
  }

  await page.goto("/#/updates");
  const origin = new URL(page.url()).origin;
  const otherRequests = await blockOtherTabRequests(context, origin);
  const other = await context.newPage();
  const check = page.getByRole("button", { name: "检查更新", exact: true });
  const heading = (novel: typeof kept) => page.getByRole("heading", { name: novel.media.title, exact: true });
  const sourceRow = firstSourceRow(other);

  try {
    for (const novel of novels) await expect(heading(novel)).toBeVisible();
    await other.goto(`${origin}/#/sources`);
    await expect(sourceRow).toContainText("已启用");
    await check.click();
    const expectedRequests = novels.map(({ url }) => url).sort();
    await expect.poll(() => [...requests].sort()).toEqual(expectedRequests);

    await other.bringToFront();
    await sourceRow.getByRole("button", { name: "停用", exact: true }).click();
    await expect(sourceRow).toContainText("已停用");
    await expect(heading(disabled)).toHaveCount(0);
    await expect(heading(uncollected)).toBeVisible();

    await other.goto(`${origin}/#/library`);
    const remove = other.getByRole("button", { name: `取消收藏${uncollected.media.title}`, exact: true });
    await remove.click();
    await expect(remove).toHaveCount(0);
    await expect(heading(uncollected)).toHaveCount(0);
    await expect(heading(kept)).toBeVisible();
    await expect(page.getByText("正在检查 2 / 3 个绑定来源…", { exact: true })).toBeVisible();

    await other.goto(`${origin}/#/sources`);
    await sourceRow.getByRole("button", { name: "启用", exact: true }).click();
    await expect(heading(disabled)).toBeVisible();
    await expect(check).toBeDisabled();

    staleReplies.release();
    await expect.poll(() => [...settled].sort()).toEqual([disabled.url, uncollected.url].sort());
    await expect(page.getByText("共 0 条未读", { exact: true })).toBeVisible();
    keptReply.release();
    await expect(check).toBeEnabled();
    await expect(page.getByRole("link", { name: kept.update.title, exact: true })).toBeVisible();
    await expect(page.getByText("共 1 条未读", { exact: true })).toBeVisible();
    const persisted = await page.evaluate((key) => JSON.parse(localStorage.getItem(key) ?? "[]") as Array<[string, unknown]>, updatesKey);
    const snapshots = new Map(persisted);
    const baseline = initialSnapshots(novels);
    expect(snapshots.get(disabled.bindingKey)).toEqual(baseline[0][1]);
    expect(snapshots.get(uncollected.bindingKey)).toEqual(baseline[1][1]);
    expect(snapshots.get(kept.bindingKey)).toMatchObject({ seen: [kept.initialId, kept.update.id], unread: [kept.update] });
    expect([...requests].sort()).toEqual(expectedRequests);
    expect(otherRequests).toEqual([]);
  } finally {
    staleReplies.release();
    keptReply.release();
    await other.close();
  }
});

test("错过跨窗通知时，保存追更结果前仍会核验来源状态", async ({ page, context }) => {
  const [novel] = novels;
  const held = holdReply();
  const requested = holdReply();
  await seedUpdates(page, [novel]);
  await page.addInitScript(() => {
    const suppress = (event: Event) => event.stopImmediatePropagation();
    window.addEventListener("storage", suppress, true);
    window.addEventListener("focus", suppress, true);
    document.addEventListener("visibilitychange", suppress, true);
  });
  await page.route(novel.url, async (route) => {
    requested.release();
    await held.ready;
    await route.fulfill({ json: listing(novel) });
  });
  await page.goto("/#/updates");
  const origin = new URL(page.url()).origin;
  const otherRequests = await blockOtherTabRequests(context, origin);
  const other = await context.newPage();
  const heading = page.getByRole("heading", { name: novel.media.title, exact: true });
  try {
    await expect(heading).toBeVisible();
    await other.goto(`${origin}/#/sources`);
    const sourceRow = firstSourceRow(other);
    await page.getByRole("button", { name: "检查更新", exact: true }).click();
    await requested.ready;
    await other.bringToFront();
    await sourceRow.getByRole("button", { name: "停用", exact: true }).click();
    await expect(sourceRow).toContainText("已停用");
    await expect(heading).toBeVisible();
    await expect(page.getByText("正在检查 0 / 1 个绑定来源…", { exact: true })).toBeVisible();

    held.release();
    await expect(page.getByText("检查结束，已处理 1 个绑定来源。", { exact: true })).toBeVisible();
    await expect(page.getByRole("heading", { name: "还没有可追更的作品", exact: true })).toBeVisible();
    expect(await page.evaluate((key) => localStorage.getItem(key), updatesKey)).toBe(JSON.stringify(initialSnapshots([novel])));
    expect(otherRequests).toEqual([]);
  } finally {
    held.release();
    await other.close();
  }
});

test("来源恢复启用时，失效的排队项目仍从旧批次跳过", async ({ page, context }) => {
  const works = makeNovels([
    { nid: 471, title: "A 星空简报", configId: sources[1].id },
    { nid: 472, title: "B 山地手稿", configId: sources[1].id },
    { nid: 473, title: "C 航海日志", configId: sources[1].id },
    { nid: 474, title: "Z 森林散记", configId: sources[0].id },
  ]);
  const queued = works[3];
  const activeRequests = works.slice(0, 3).map(({ url }) => url).sort();
  const held = holdReply();
  const requests: string[] = [];
  await seedUpdates(page, works);
  for (const work of works) {
    await page.route(work.url, async (route) => {
      requests.push(work.url);
      if (work !== queued) await held.ready;
      await route.fulfill({ json: listing(work) });
    });
  }
  await page.goto("/#/updates");
  const origin = new URL(page.url()).origin;
  const otherRequests = await blockOtherTabRequests(context, origin);
  const other = await context.newPage();
  const check = page.getByRole("button", { name: "检查更新", exact: true });
  const heading = page.getByRole("heading", { name: queued.media.title, exact: true });
  try {
    await expect(heading).toBeVisible();
    await other.goto(`${origin}/#/sources`);
    const sourceRow = firstSourceRow(other);
    await check.click();
    await expect.poll(() => [...requests].sort()).toEqual(activeRequests);
    await other.bringToFront();
    await sourceRow.getByRole("button", { name: "停用", exact: true }).click();
    await expect(heading).toHaveCount(0);
    await sourceRow.getByRole("button", { name: "启用", exact: true }).click();
    await expect(heading).toBeVisible();
    await expect(check).toBeDisabled();

    held.release();
    await expect(check).toBeEnabled();
    await expect(page.getByText("共 3 条未读", { exact: true })).toBeVisible();
    expect([...requests].sort()).toEqual(activeRequests);
    expect(otherRequests).toEqual([]);
  } finally {
    held.release();
    await other.close();
  }
});
