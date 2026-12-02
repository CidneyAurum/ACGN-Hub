import type { Page, Request } from "@playwright/test";
import { expect, test } from "./fixtures";

test("追更中心按绑定目录识别新增分卷，保留未读并独立显示失败来源", async ({ page }) => {
  const endpoint = "https://lnovel.animes.garden";
  const configId = "tracked-lnovel";
  const stamp = "2026-11-30T10:00:00Z";
  const works = [
    { id: "bangumi:982301", type: "novel", title: "观星日记", aliases: [], externalIds: [], metadata: {} },
    { id: "bangumi:982302", type: "novel", title: "海灯札记", aliases: [], externalIds: [], metadata: {} },
  ];
  await page.addInitScript(({ endpoint, configId, stamp, works }) => {
    localStorage.setItem("acgn-hub.resource-source-migration.v18", "1");
    localStorage.setItem("acgn-hub.source-configs.v1", JSON.stringify([{
      id: configId, type: "lnovel", name: "追更测试目录", url: endpoint, enabled: true, createdAt: stamp, updatedAt: stamp,
    }]));
    localStorage.setItem("acgn-hub.media-library.v1", JSON.stringify(works));
    localStorage.setItem("acgn-hub.confirmed-source-works.v1", JSON.stringify(works.map((work, index) => ({
      mediaId: work.id, configId, configType: "lnovel", endpoint, sourceItemId: String(index + 301),
      title: work.title,
    }))));
  }, { endpoint, configId, stamp, works });

  let run = 0;
  const requests: string[] = [];
  await page.route(endpoint + "/**", (route) => {
    const path = new URL(route.request().url()).pathname;
    requests.push(path);
    const id = Number(path.split("/").at(-1));
    const mismatch = run >= 1 && id === 302;
    const volumes = [{ nid: id, vid: 1, title: "第一卷" }];
    if (id === 301 && run >= 1) volumes.push({ nid: id, vid: 2, title: "暮色新卷" });
    return route.fulfill({ json: { ok: true, data: {
      nid: mismatch ? 900 : id, name: works[id - 301]?.title ?? "意外目录", volumes,
    } } });
  });
  await page.goto("/#/updates");
  await expect(page.getByRole("heading", { name: "追更中心", exact: true })).toBeVisible();
  const check = page.getByRole("button", { name: "检查更新", exact: true });
  const tracked = page.getByRole("article").filter({ hasText: "观星日记" });
  expect(requests).toEqual([]);
  await check.click();
  await expect(tracked.getByText("暂无新内容")).toBeVisible();
  await expect(check).toBeEnabled();
  expect(requests.sort()).toEqual(["/api/bili/novel/301", "/api/bili/novel/302"]);

  run = 1;
  await check.click();
  await expect(tracked.getByText("未读 1 条")).toBeVisible();
  await expect(tracked.getByText(/暮色新卷/)).toBeVisible();
  const failed = page.getByRole("article").filter({ hasText: "海灯札记" });
  await expect(failed.getByRole("alert")).toContainText("作品身份不匹配");
  await expect(failed.getByText(/上次检查/)).toBeVisible();
  await expect(check).toBeEnabled();
  expect(requests.sort()).toEqual([
    "/api/bili/novel/301", "/api/bili/novel/301", "/api/bili/novel/302", "/api/bili/novel/302",
  ]);

  await page.reload();
  await expect(tracked.getByText("未读 1 条")).toBeVisible();
  await tracked.getByRole("button", { name: "标为已读", exact: true }).click();
  await expect(tracked.getByText("暂无新内容")).toBeVisible();
  await expect(tracked.getByText(/暮色新卷/)).toHaveCount(0);
  await check.click();
  await expect(check).toBeEnabled();
  await expect(tracked.getByText(/暮色新卷/)).toHaveCount(0);
  expect(requests.every((path) => /^(?:\/api\/bili\/novel\/30[12])$/.test(path))).toBe(true);
});

test("书架的追更入口显示未读数，更新链接定位到对应来源的新增分卷", async ({ page }) => {
  const endpoint = "https://lnovel.animes.garden";
  const otherEndpoint = "https://mirror-updates.example.test";
  const stamp = "2026-11-30T10:00:00Z";
  const subjectId = 982303;
  const nid = 303;
  const work = { id: `bangumi:${subjectId}`, type: "novel", title: "白夜纪行", aliases: [], externalIds: [], metadata: {} };
  const quietWork = { ...work, id: "bangumi:982304", title: "长昼笔记" };
  const binding = {
    mediaId: work.id, configId: "tracked-lnovel", configType: "lnovel", endpoint,
    sourceItemId: String(nid), title: work.title,
  };
  const otherBinding = { ...binding, configId: "other-lnovel", endpoint: otherEndpoint, sourceItemId: "304" };
  const quietBinding = { ...otherBinding, mediaId: quietWork.id, sourceItemId: "305", title: quietWork.title };
  const bindingKey = JSON.stringify([work.id, binding.configId, binding.configType, endpoint, binding.sourceItemId]);
  const targetVolumeId = 45;
  const volumes = Array.from({ length: 46 }, (_, index) => ({ nid, vid: index + 1, title: `第 ${index + 1} 卷` }));
  const read = { id: `lnovel:${endpoint}:${nid}:44`, title: `${work.title} · ${volumes[43].title}` };
  const target = { id: `lnovel:${endpoint}:${nid}:${targetVolumeId}`, title: `${work.title} · ${volumes[targetVolumeId - 1].title}` };
  await page.addInitScript(({ binding, otherBinding, quietBinding, bindingKey, stamp, work, quietWork, read, target }) => {
    localStorage.setItem("acgn-hub.resource-source-migration.v18", "1");
    localStorage.setItem("acgn-hub.source-configs.v1", JSON.stringify([binding, otherBinding].map((entry, index) => ({
      id: entry.configId, type: entry.configType, name: index === 0 ? "白夜测试目录" : "备用轻小说目录",
      url: entry.endpoint, enabled: true, createdAt: stamp, updatedAt: stamp,
    }))));
    localStorage.setItem("acgn-hub.media-library.v1", JSON.stringify([work, quietWork]));
    localStorage.setItem("acgn-hub.confirmed-source-works.v1", JSON.stringify([binding, otherBinding, quietBinding]));
    localStorage.setItem("acgn-hub.work-updates.v1", JSON.stringify([[bindingKey, {
      checkedAt: stamp, seen: [read.id, target.id], unread: [read, target],
    }]]));
  }, { binding, otherBinding, quietBinding, bindingKey, stamp, work, quietWork, read, target });

  await page.route(`https://api.bgm.tv/v0/subjects/${subjectId}`, (route) => route.fulfill({
    json: { id: subjectId, type: 1, platform: "小说", name: work.title, name_cn: work.title },
  }));
  const workPath = `/api/bili/novel/${nid}`;
  const requests: string[] = [];
  await page.route(`${endpoint}/**`, (route) => {
    const url = new URL(route.request().url());
    requests.push(`${url.pathname}${url.search}`);
    if (url.pathname !== workPath) return route.fulfill({ json: { ok: false, data: null } });
    return route.fulfill({ json: { ok: true, data: { nid, name: work.title, volumes } } });
  });
  const otherRequests: string[] = [];
  await page.route(`${otherEndpoint}/**`, (route) => {
    otherRequests.push(route.request().url());
    return route.fulfill({ json: { ok: true, data: [] } });
  });

  await page.goto("/#/library");
  const libraryUpdates = page.locator(".collection-heading-actions").getByRole("link", { name: /追更中心/ });
  await expect(libraryUpdates).toContainText("未读 2 条");
  await libraryUpdates.click();
  await expect(page.getByRole("heading", { name: "追更中心", exact: true })).toBeVisible();
  const quietWorkHeading = page.getByRole("heading", { name: quietWork.title, exact: true });
  await expect(quietWorkHeading).toBeVisible();
  await page.getByRole("button", { name: "只看未读", exact: true }).click();
  await expect(quietWorkHeading).toHaveCount(0);
  await page.getByRole("button", { name: `将 ${read.title} 标为已读`, exact: true }).click();
  const tracked = page.getByRole("article").filter({ hasText: work.title });
  await expect(tracked.getByRole("link", { name: read.title, exact: true })).toHaveCount(0);
  await expect(tracked.getByText("未读 1 条", { exact: true })).toBeVisible();
  await expect(page.getByText("共 1 条未读", { exact: true })).toBeVisible();
  expect(requests).toEqual([]);
  expect(otherRequests).toEqual([]);

  await tracked.getByRole("link", { name: target.title, exact: true }).click();
  await expect(page).toHaveURL((url) => {
    const [path, query] = url.hash.slice(1).split("?");
    const params = new URLSearchParams(query);
    return decodeURIComponent(path) === `/media/${work.id}` && params.get("resources") === "linked"
      && params.get("updateBinding") === bindingKey && params.get("updateItem") === target.id;
  });
  const panel = page.getByRole("region", { name: "作品资源", exact: true });
  const highlighted = panel.locator(".subject-resource-item--update-target");
  await expect(highlighted).toBeVisible();
  await expect(highlighted.getByText(target.title, { exact: true })).toBeVisible();
  await expect(highlighted.getByText("本次更新", { exact: true })).toBeVisible();
  expect(requests).toEqual([workPath]);
  expect(otherRequests).toEqual([]);

  await page.goBack();
  await expect(tracked.getByText("未读 1 条", { exact: true })).toBeVisible();
  const expiredBinding = bindingKey.replace(endpoint, endpoint + "/old-catalogue");
  const stale = new URLSearchParams({ resources: "linked", updateBinding: expiredBinding, updateItem: target.id });
  await page.evaluate((hash) => { location.hash = hash; }, `/media/${encodeURIComponent(work.id)}?${stale}`);
  await expect(panel.getByRole("alert")).toContainText("来源绑定已失效");
  await expect(panel.getByRole("link", { name: "查看全部资源", exact: true })).toBeVisible();
  await expect(highlighted).toHaveCount(0);
  expect(requests).toEqual([workPath]);
  expect(otherRequests).toEqual([]);
});

const updateEndpoint = "https://lnovel.animes.garden";
const updateConfigId = "work-update-lifecycle";
const initialVolume = { vid: 1, title: "第一卷" };

interface TrackedNovel {
  nid: number;
  title: string;
}

async function seedFollowedNovels(page: Page, novels: TrackedNovel[]): Promise<void> {
  await page.addInitScript(({ novels, endpoint, configId }) => {
    const timestamp = "2026-11-30T10:00:00Z";
    const records = novels.map(({ nid, title }) => {
      const mediaId = `bangumi:983${nid}`;
      return {
        media: { id: mediaId, type: "novel", title, aliases: [], externalIds: [], metadata: {} },
        binding: { mediaId, configId, configType: "lnovel", endpoint, sourceItemId: String(nid), title },
        baseline: [JSON.stringify([mediaId, configId, "lnovel", endpoint, String(nid)]), {
          checkedAt: timestamp, seen: [`lnovel:${endpoint}:${nid}:1`], unread: [],
        }],
      };
    });
    localStorage.setItem("acgn-hub.resource-source-migration.v18", "1");
    localStorage.setItem("acgn-hub.source-configs.v1", JSON.stringify([{
      id: configId, type: "lnovel", name: "追更检查测试目录", url: endpoint, enabled: true,
      createdAt: timestamp, updatedAt: timestamp,
    }]));
    localStorage.setItem("acgn-hub.media-library.v1", JSON.stringify(records.map((record) => record.media)));
    localStorage.setItem("acgn-hub.confirmed-source-works.v1", JSON.stringify(records.map((record) => record.binding)));
    localStorage.setItem("acgn-hub.work-updates.v1", JSON.stringify(records.map((record) => record.baseline)));
  }, { novels, endpoint: updateEndpoint, configId: updateConfigId });
}

function novelListing(novel: TrackedNovel, nextVolume: { vid: number; title: string }, returnedId = novel.nid) {
  return { ok: true, data: {
    nid: returnedId, name: novel.title, volumes: [initialVolume, nextVolume].map((volume) => ({ ...volume, nid: returnedId })),
  } };
}

function requestedNovel(request: Request, novels: TrackedNovel[]): TrackedNovel {
  const path = new URL(request.url());
  const match = /^\/api\/bili\/novel\/(\d+)$/.exec(path.pathname);
  const novel = match && novels.find(({ nid }) => nid === Number(match[1]));
  if (!novel || path.search) throw new Error(`追更发出了非预期的目录请求 ${request.url()}`);
  return novel;
}

function deferredResponse(): { pending: Promise<void>; release: () => void } {
  let release!: () => void;
  const pending = new Promise<void>((resolve) => { release = resolve; });
  return { pending, release };
}

test("追更检查跨页面继续，重新进入后只重试失败的来源绑定", async ({ page }) => {
  const novels = [{ nid: 421, title: "山窗短篇" }, { nid: 422, title: "星河食堂" }];
  const [successful, failed] = novels;
  const failure = deferredResponse();
  const attempts: number[] = [];
  await seedFollowedNovels(page, novels);
  await page.route(updateEndpoint + "/**", async (route) => {
    const novel = requestedNovel(route.request(), novels);
    const firstFailure = novel === failed && !attempts.includes(failed.nid);
    attempts.push(novel.nid);
    if (firstFailure) {
      await failure.pending;
      return route.fulfill({ json: novelListing(novel, { vid: 90, title: "错误作品的卷" }, 901) });
    }
    return route.fulfill({ json: novelListing(novel, { vid: 2, title: "第二卷 雨后" }) });
  });

  const check = page.getByRole("button", { name: "检查更新", exact: true });
  const retry = page.getByRole("button", { name: "只重试失败来源", exact: true });
  const library = page.getByRole("navigation", { name: "主导航" }).getByRole("link", { name: "我的收藏", exact: true });
  const libraryUpdates = page.locator(".collection-heading-actions").getByRole("link", { name: /追更中心/ });
  const progress = page.getByText("正在检查 1 / 2 个绑定来源…", { exact: true });
  const sourceFailure = page.getByRole("article").filter({ hasText: failed.title }).getByRole("alert");

  try {
    await page.goto("/#/updates");
    await check.click();
    await expect(progress).toBeVisible();
    await expect.poll(() => [...attempts].sort()).toEqual([successful.nid, failed.nid]);
    await library.click();
    await expect(libraryUpdates).toContainText("未读 1 条");
    await libraryUpdates.click();
    await expect(progress).toBeVisible();
    await expect(check).toBeDisabled();
    expect([...attempts].sort()).toEqual([successful.nid, failed.nid]);

    await library.click();
    await expect(libraryUpdates).toBeVisible();
    failure.release();
    await libraryUpdates.click();
    await expect(sourceFailure).toContainText("作品身份不匹配");
    await expect(retry).toBeEnabled();
    await retry.click();
    await expect(page.getByText("共 2 条未读", { exact: true })).toBeVisible();
    await expect(check).toBeEnabled();
    await expect(sourceFailure).toHaveCount(0);
    expect([...attempts].sort()).toEqual([successful.nid, failed.nid, failed.nid]);
  } finally {
    failure.release();
  }
});

test("停止追更后保留已保存结果，晚到旧批次不会写入或结束新一轮", async ({ page }) => {
  const novels = [431, 432, 433, 434, 435].map((nid) => ({ nid, title: `夜航日志 ${nid}` }));
  const [first] = novels;
  const last = novels[novels.length - 1];
  const staleReply = deferredResponse();
  const finalReply = deferredResponse();
  const cancelledRequests: Request[] = [];
  const attempts: { nid: number; run: "initial" | "retry" }[] = [];
  let run: "initial" | "retry" = "initial";
  await seedFollowedNovels(page, novels);
  await page.route(updateEndpoint + "/**", async (route) => {
    const novel = requestedNovel(route.request(), novels);
    attempts.push({ nid: novel.nid, run });
    if (run === "initial" && novel !== first) {
      cancelledRequests.push(route.request());
      await staleReply.pending;
      return route.fulfill({ json: novelListing(novel, { vid: 90, title: "停止后的旧卷" }) }).catch(() => undefined);
    }
    if (run === "retry" && novel === last) await finalReply.pending;
    return route.fulfill({ json: novelListing(novel, { vid: 2, title: "第二卷 夜归" }) });
  });

  const check = page.getByRole("button", { name: "检查更新", exact: true });
  const stop = page.getByRole("button", { name: "停止检查", exact: true });
  const unread = (count: number) => page.getByText(`共 ${count} 条未读`, { exact: true });
  const requestedIds = (batch: "initial" | "retry") => attempts.filter((attempt) => attempt.run === batch).map(({ nid }) => nid).sort();

  try {
    await page.goto("/#/updates");
    await check.click();
    await expect(unread(1)).toBeVisible();
    await expect.poll(() => requestedIds("initial")).toEqual([431, 432, 433, 434]);
    await stop.click();
    await expect(page.getByText(/已停止检查/)).toBeVisible();
    await expect(check).toBeEnabled();
    await expect(unread(1)).toBeVisible();
    await expect(page.getByRole("alert")).toHaveCount(0);

    run = "retry";
    await check.click();
    const progress = page.getByText("正在检查 4 / 5 个绑定来源…", { exact: true });
    await expect(progress).toBeVisible();
    const replies = cancelledRequests.map(async (request) => { await (await request.response())?.finished(); });
    staleReply.release();
    await Promise.all(replies);
    await expect(progress).toBeVisible();
    await expect(unread(4)).toBeVisible();
    await expect(page.getByText(/停止后的旧卷/)).toHaveCount(0);
    expect(requestedIds("initial")).toEqual([431, 432, 433, 434]);

    finalReply.release();
    await expect(check).toBeEnabled();
    await expect(unread(5)).toBeVisible();
    await expect(page.getByText(/停止后的旧卷/)).toHaveCount(0);
    expect(requestedIds("retry")).toEqual(novels.map(({ nid }) => nid));
  } finally {
    staleReply.release();
    finalReply.release();
  }
});
