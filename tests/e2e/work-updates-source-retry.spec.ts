import type { Page } from "@playwright/test";
import type { ConfirmedSourceWork } from "../../src/domain/confirmed-source-work";
import type { WorkUpdateSnapshot } from "../../src/domain/work-updates";
import { expect, test } from "./fixtures";

const updatesKey = "acgn-hub.work-updates.v1";
const stamp = "2026-12-01T00:00:00.000Z";
const tide = { id: "bangumi:991911", type: "novel", title: "临潮日记", aliases: [], externalIds: [], metadata: {} };
const mountain = { id: "bangumi:991912", type: "novel", title: "群山档案", aliases: [], externalIds: [], metadata: {} };
const displayTide = "临潮手帐";
const sources = [
  { id: "source-retry-main", name: "海港主目录", url: "https://update-retry-main.example.test" },
  { id: "source-retry-mirror", name: "海港备用目录", url: "https://update-retry-mirror.example.test" },
].map((source) => ({ ...source, type: "lnovel", enabled: true, createdAt: stamp, updatedAt: stamp }));

function bind(media: typeof tide, config: (typeof sources)[number], nid: number, newTitle: string) {
  const binding: ConfirmedSourceWork = {
    mediaId: media.id, configId: config.id, configType: "lnovel", endpoint: config.url, sourceItemId: String(nid), title: media.title,
  };
  const key = JSON.stringify([binding.mediaId, binding.configId, binding.configType, binding.endpoint, binding.sourceItemId]);
  const url = `${binding.endpoint}/api/bili/novel/${nid}`;
  const id = (vid: number) => `lnovel:${binding.endpoint}:${nid}:${vid}`;
  const item = (vid: number, title: string) => ({ id: id(vid), title: `${media.title} · ${title}` });
  return { binding, key, url, nid, item, sourceName: config.name, newTitle };
}

const good = bind(tide, sources[0], 911, "主目录新卷");
const badVisible = bind(tide, sources[1], 912, "临潮补查卷");
const badHidden = bind(mountain, sources[1], 913, "群山补查卷");
const catalogues = [good, badVisible, badHidden];
const preserved = good.item(5, "已有未读卷");
const seeded = new Map<string, WorkUpdateSnapshot>(catalogues.map((catalogue) => {
  const start = catalogue.item(1, "第一卷");
  return [catalogue.key, catalogue === good
    ? { checkedAt: stamp, seen: [start.id, preserved.id], unread: [preserved] }
    : { checkedAt: stamp, seen: [start.id], unread: [] }];
}));

async function seedFollowed(page: Page): Promise<void> {
  await page.addInitScript(({ updatesKey, sources, works, snapshots, bindings, displayTide }) => {
    if (localStorage.getItem(updatesKey) !== null) return;
    localStorage.setItem("acgn-hub.resource-source-migration.v18", "1");
    localStorage.setItem("acgn-hub.media-library.v1", JSON.stringify(works));
    localStorage.setItem("acgn-hub.media-titles.v1", JSON.stringify([[works[0].id, { preferred: displayTide, sourceTitles: [] }]]));
    localStorage.setItem("acgn-hub.source-configs.v1", JSON.stringify(sources));
    localStorage.setItem("acgn-hub.confirmed-source-works.v1", JSON.stringify(bindings));
    localStorage.setItem(updatesKey, JSON.stringify(snapshots));
  }, { updatesKey, sources, works: [tide, mountain], snapshots: [...seeded], bindings: catalogues.map(({ binding }) => binding), displayTide });
}

async function snapshots(page: Page): Promise<Map<string, WorkUpdateSnapshot>> {
  return new Map(await page.evaluate((key) => JSON.parse(localStorage.getItem(key) ?? "[]") as [string, WorkUpdateSnapshot][], updatesKey));
}

function catalogueListing(catalogue: typeof good, mismatch = false) {
  const nid = mismatch ? catalogue.nid + 5000 : catalogue.nid;
  const volumes = [{ nid, vid: 1, title: "第一卷" }];
  if (catalogue !== good) volumes.push({ nid, vid: 2, title: catalogue.newTitle });
  return { ok: true, data: { nid, name: catalogue.binding.title, volumes } };
}

test("失败行可单独重试，搜索隐藏的失败也可从汇总区补查", async ({ page }) => {
  await seedFollowed(page);
  let phase: "initial" | "visible" | "cancel" | "hidden" = "initial";
  const requests = { initial: [] as string[], visible: [] as string[], cancel: [] as string[], hidden: [] as string[] };
  let releaseCancelled!: () => void;
  const holdCancelled = new Promise<void>((resolve) => { releaseCancelled = resolve; });
  const staleReplies: string[] = [];
  for (const catalogue of catalogues) {
    await page.route(catalogue.url, async (route) => {
      expect(route.request().method()).toBe("GET");
      const requestedDuring = phase;
      requests[requestedDuring].push(route.request().url());
      if (requestedDuring === "cancel") {
        await holdCancelled;
        await route.fulfill({ json: catalogueListing(catalogue) }).catch(() => undefined);
        staleReplies.push(catalogue.url);
        return;
      }
      await route.fulfill({ json: catalogueListing(catalogue, requestedDuring === "initial" && catalogue !== good) });
    });
  }

  try {
    await page.goto("/#/updates");
    const check = page.getByRole("button", { name: "检查更新", exact: true });
    const work = (name: string) => page.locator("article.updates-work").filter({ has: page.getByRole("heading", { name, exact: true, level: 2 }) });
    const source = (workTitle: string, sourceName: string) => work(workTitle).locator("section.updates-source").filter({
      has: page.getByRole("heading", { name: sourceName, exact: true, level: 3 }),
    });
    const failedVisible = source(displayTide, badVisible.sourceName);
    const failedOther = source(mountain.title, badHidden.sourceName);
    const visibleRetry = failedVisible.getByRole("button", { name: `重试 ${displayTide} 的 ${badVisible.sourceName}`, exact: true });
    const failureText = "作品身份不匹配";
    await check.click();
    await expect(check).toBeEnabled();
    await expect(failedVisible.getByRole("alert")).toContainText(failureText);
    await expect(failedOther.getByRole("alert")).toContainText(failureText);
    expect([...requests.initial].sort()).toEqual(catalogues.map(({ url }) => url).sort());
    const afterInitial = await snapshots(page);
    expect(afterInitial.get(good.key)?.unread).toEqual([preserved]);
    expect(afterInitial.get(badVisible.key)).toEqual(seeded.get(badVisible.key));
    expect(afterInitial.get(badHidden.key)).toEqual(seeded.get(badHidden.key));

    phase = "visible";
    await visibleRetry.click();
    await expect(check).toBeEnabled();
    await expect(failedVisible.getByRole("alert")).toHaveCount(0);
    await expect(failedVisible.getByRole("link", { name: badVisible.item(2, badVisible.newTitle).title, exact: true })).toBeVisible();
    await expect(failedOther.getByRole("alert")).toContainText(failureText);
    expect(requests.visible).toEqual([badVisible.url]);
    const afterVisible = await snapshots(page);
    expect(afterVisible.get(good.key)).toEqual(afterInitial.get(good.key));
    expect(afterVisible.get(badHidden.key)).toEqual(afterInitial.get(badHidden.key));

    const search = page.getByRole("searchbox", { name: "搜索追更作品", exact: true });
    const onlyUnread = page.getByRole("button", { name: "只看未读", exact: true });
    await search.fill(displayTide);
    await onlyUnread.click();
    await expect(onlyUnread).toHaveAttribute("aria-pressed", "true");
    await expect(work(mountain.title)).toHaveCount(0);
    const summary = page.getByText(/其他作品的检查失败（1 个来源）/);
    const hiddenFailures = page.locator("details.updates-failures").filter({ has: summary });
    await expect(summary).toBeVisible();
    await summary.click();
    const hiddenRetry = hiddenFailures.getByRole("button", { name: `重试 ${mountain.title} 的 ${badHidden.sourceName}`, exact: true });
    await expect(hiddenFailures.getByText(failureText, { exact: false })).toBeVisible();

    phase = "cancel";
    await hiddenRetry.click();
    await expect.poll(() => requests.cancel).toEqual([badHidden.url]);
    await page.getByRole("button", { name: "停止检查", exact: true }).click();
    await expect(hiddenRetry).toBeEnabled();
    releaseCancelled();
    await expect.poll(() => staleReplies).toEqual([badHidden.url]);
    await expect(hiddenFailures.getByText(failureText, { exact: false })).toBeVisible();
    expect(await snapshots(page)).toEqual(afterVisible);

    phase = "hidden";
    await hiddenRetry.click();
    await expect(check).toBeEnabled();
    await expect(summary).toHaveCount(0);
    expect(requests.hidden).toEqual([badHidden.url]);
    const afterHidden = await snapshots(page);
    expect(afterHidden.get(good.key)).toEqual(afterVisible.get(good.key));
    expect(afterHidden.get(badVisible.key)).toEqual(afterVisible.get(badVisible.key));
    expect(afterHidden.get(badHidden.key)?.unread).toEqual([badHidden.item(2, badHidden.newTitle)]);
    await search.fill("");
    await expect(work(mountain.title).getByRole("link", { name: badHidden.item(2, badHidden.newTitle).title, exact: true })).toBeVisible();
  } finally {
    releaseCancelled();
  }
});
