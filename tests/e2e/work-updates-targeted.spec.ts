import type { Page } from "@playwright/test";
import type { ConfirmedSourceWork } from "../../src/domain/confirmed-source-work";
import type { WorkUpdateSnapshot } from "../../src/domain/work-updates";
import { expect, test } from "./fixtures";

const stamp = "2026-11-30T10:00:00Z";
const updatesKey = "acgn-hub.work-updates.v1";
const target = { id: "bangumi:991721", type: "novel", title: "A 雾岸札记", originalTitle: "霧の岸辺の手帖", aliases: ["海霧觀測錄"], externalIds: [], metadata: {} };
const other = { id: "bangumi:991722", type: "novel", title: "Z 渡河通信", aliases: [], externalIds: [], metadata: {} };
const preferred = "A 我的雾岸读本";
const main = "https://target-updates-main.example.test";
const mirror = "https://target-updates-mirror.example.test";
const templates = [
  { media: target, configId: "target-main", endpoint: main, sourceItemId: "721", newVolume: "主目录新卷" },
  { media: target, configId: "target-mirror", endpoint: mirror, sourceItemId: "722", newVolume: "镜像新卷" },
  { media: other, configId: "target-main", endpoint: main, sourceItemId: "723", newVolume: "渡河新卷" },
];
const catalogues = templates.map(({ media, configId, endpoint, sourceItemId, newVolume }) => {
  const binding: ConfirmedSourceWork = { mediaId: media.id, configId, configType: "lnovel", endpoint, sourceItemId, title: media.title };
  const key = JSON.stringify([media.id, configId, "lnovel", endpoint, sourceItemId]);
  const url = `${endpoint}/api/bili/novel/${sourceItemId}`;
  const idFor = (volume: number) => `lnovel:${endpoint}:${sourceItemId}:${volume}`;
  return { binding, key, url, idFor, newVolume };
});
const [first, second, unrelated] = catalogues;
const untouched: WorkUpdateSnapshot = {
  checkedAt: stamp,
  seen: [unrelated.idFor(1), unrelated.idFor(5)],
  unread: [{ id: unrelated.idFor(5), title: `${other.title} · 已收到的更新` }],
};

async function seedFollowed(page: Page) {
  const configs = [first, second].map(({ binding }) => ({
    id: binding.configId, type: binding.configType, url: binding.endpoint, name: binding.configId,
    enabled: true, createdAt: stamp, updatedAt: stamp,
  }));
  const snapshots = catalogues.map(({ key, idFor }) => [key, key === unrelated.key
    ? untouched : { checkedAt: stamp, seen: [idFor(1)], unread: [] }]);
  await page.addInitScript(({ works, preferred, bindings, configs, snapshots, updatesKey }) => {
    if (localStorage.getItem(updatesKey) !== null) return;
    localStorage.setItem("acgn-hub.resource-source-migration.v18", "1");
    localStorage.setItem("acgn-hub.media-library.v1", JSON.stringify(works));
    localStorage.setItem("acgn-hub.media-titles.v1", JSON.stringify([[works[0].id, { preferred, sourceTitles: [] }]]));
    localStorage.setItem("acgn-hub.confirmed-source-works.v1", JSON.stringify(bindings));
    localStorage.setItem("acgn-hub.source-configs.v1", JSON.stringify(configs));
    localStorage.setItem(updatesKey, JSON.stringify(snapshots));
  }, { works: [target, other], preferred, bindings: catalogues.map(({ binding }) => binding), configs, snapshots, updatesKey });
}

function listing(catalogue: (typeof catalogues)[number], volume = 2, volumeTitle = catalogue.newVolume) {
  const nid = Number(catalogue.binding.sourceItemId);
  return { ok: true, data: { nid, name: catalogue.binding.title, volumes: [
    { nid, vid: 1, title: "目录起点" }, { nid, vid: volume, title: volumeTitle },
  ] } };
}

function deferred() {
  let release!: () => void;
  const done = new Promise<void>((resolve) => { release = resolve; });
  return { done, release };
}

async function savedSnapshots(page: Page) {
  return new Map(await page.evaluate((key) => JSON.parse(localStorage.getItem(key) ?? "[]") as [string, WorkUpdateSnapshot][], updatesKey));
}

test("追更中心按原名或别名定位作品，只检查指定作品的两份绑定", async ({ page }) => {
  await seedFollowed(page);
  const attempts: string[] = [];
  for (const catalogue of catalogues) {
    await page.route(catalogue.url, (route) => {
      expect(route.request().method()).toBe("GET");
      attempts.push(route.request().url());
      return route.fulfill({ json: listing(catalogue) });
    });
  }
  await page.route("https://api.bgm.tv/v0/subjects/991721", (route) => route.fulfill({ json: {
    id: 991721, type: 1, name: target.originalTitle, name_cn: target.title, platform: "小说",
  } }));

  await page.goto("/#/updates");
  const headings = page.locator(".updates-work h2");
  const filter = page.getByRole("searchbox", { name: "搜索追更作品", exact: true });
  const inspect = page.getByRole("button", { name: `检查 ${preferred} 的更新`, exact: true });
  const workLink = page.getByRole("link", { name: preferred, exact: true });
  await expect(headings).toHaveText([other.title, preferred]);
  await page.setViewportSize({ width: 360, height: 760 });
  await expect(filter).toBeVisible();
  expect(await page.locator(".updates-page").evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
  await page.setViewportSize({ width: 1440, height: 900 });
  await filter.fill("找不到对应的藏书");
  await expect(page.getByRole("heading", { name: "没有匹配的追更作品", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "清除搜索", exact: true }).click();
  await expect(headings).toHaveText([other.title, preferred]);
  await filter.fill(target.originalTitle);
  await expect(headings).toHaveText([preferred]);
  await filter.fill(target.aliases[0]);
  await expect(headings).toHaveText([preferred]);
  expect(attempts).toEqual([]);

  await inspect.click();
  for (const { newVolume } of [first, second]) {
    await expect(page.getByRole("link", { name: `${target.title} · ${newVolume}`, exact: true })).toBeVisible();
  }
  await expect(inspect).toBeEnabled();
  expect([...attempts].sort()).toEqual([first.url, second.url].sort());
  const records = await savedSnapshots(page);
  expect(records.get(unrelated.key)).toEqual(untouched);
  expect(records.get(first.key)?.unread).toEqual([{ id: first.idFor(2), title: `${target.title} · ${first.newVolume}` }]);
  expect(records.get(second.key)?.unread).toEqual([{ id: second.idFor(2), title: `${target.title} · ${second.newVolume}` }]);

  await workLink.click();
  await expect(page).toHaveURL(/\/#\/media\//);
  await expect(page.getByRole("heading", { name: preferred, level: 1, exact: true })).toBeVisible();
  await page.goBack();
  await expect(filter).toHaveValue(target.aliases[0]);
  await expect(headings).toHaveText([preferred]);
  await filter.fill("");
  await expect(headings).toHaveCount(2);
  await workLink.click();
  await page.getByRole("link", { name: "查看本作品追更", exact: true }).click();
  await expect(page).toHaveURL(/\/#\/updates\?work=/);
  await expect(headings).toHaveText([preferred]);
  await expect(inspect).toBeEnabled();
  expect(await savedSnapshots(page)).toEqual(records);
  await page.getByText("查看全部追更", { exact: true }).click();
  await expect(headings).toHaveCount(2);
  expect(attempts).not.toContain(unrelated.url);
  await page.evaluate(() => { location.hash = "/updates?work=bangumi%3A999999999"; });
  await expect(page.getByRole("heading", { name: "这部作品目前无法追更", exact: true })).toBeVisible();
  await expect(headings).toHaveCount(0);
  expect(await savedSnapshots(page)).toEqual(records);
});

test("停止单作品检查后，全量检查忽略上一轮迟到的结果", async ({ page }) => {
  await seedFollowed(page);
  let phase: "targeted" | "global" = "targeted";
  const cancelled = deferred();
  const pendingGlobal = deferred();
  const attempts = { targeted: [] as string[], global: [] as string[] };
  const staleReplies: string[] = [];
  for (const catalogue of catalogues) {
    await page.route(catalogue.url, async (route) => {
      expect(route.request().method()).toBe("GET");
      const run = phase;
      attempts[run].push(catalogue.url);
      if (run === "targeted") {
        await cancelled.done;
        await route.fulfill({ json: listing(catalogue, 90, "旧检查的迟到卷") }).catch(() => undefined);
        staleReplies.push(catalogue.url);
      } else {
        if (catalogue === unrelated) await pendingGlobal.done;
        await route.fulfill({ json: listing(catalogue) });
      }
    });
  }

  const stop = page.getByRole("button", { name: "停止检查", exact: true });
  const checkAll = page.getByRole("button", { name: "检查更新", exact: true });
  try {
    await page.goto("/#/updates");
    await page.getByRole("button", { name: `检查 ${preferred} 的更新`, exact: true }).click();
    await expect.poll(() => [...attempts.targeted].sort()).toEqual([first.url, second.url].sort());
    await stop.click();
    await expect(page.getByText(/已停止检查/)).toBeVisible();
    await expect(checkAll).toBeEnabled();
    phase = "global";
    await checkAll.click();
    await expect.poll(() => [...attempts.global].sort()).toEqual(catalogues.map(({ url }) => url).sort());
    cancelled.release();
    await expect.poll(() => [...staleReplies].sort()).toEqual([first.url, second.url].sort());
    await expect(stop).toBeVisible();
    await expect(checkAll).toBeDisabled();
    await expect(page.getByRole("link", { name: /旧检查的迟到卷/ })).toHaveCount(0);

    pendingGlobal.release();
    await expect(checkAll).toBeEnabled();
    await expect(page.getByRole("link", { name: `${other.title} · ${unrelated.newVolume}`, exact: true })).toBeVisible();
    const records = await savedSnapshots(page);
    for (const catalogue of catalogues) {
      expect(records.get(catalogue.key)?.seen).toContain(catalogue.idFor(2));
      expect(records.get(catalogue.key)?.seen).not.toContain(catalogue.idFor(90));
    }
  } finally {
    cancelled.release();
    pendingGlobal.release();
  }
});
