import { expect, test } from "./fixtures";

test("digest checks build a baseline, run only when enabled and do not announce the same volume again", async ({ page }) => {
  test.skip(process.env.E2E_PREVIEW === "1", "The desktop digest boundary is enabled through its development module.");
  const endpoint = "https://lnovel.animes.garden";
  const configId = "digest-lnovel";
  const stamp = "2026-12-03T03:00:00Z";
  const hour = 60 * 60 * 1_000;
  const books = [
    { id: "bangumi:983511", title: "晚霞拾记", nid: 511 },
    { id: "bangumi:983512", title: "风里的目录", nid: 512 },
  ];
  await page.addInitScript(({ endpoint, configId, stamp, books }) => {
    localStorage.setItem("acgn-hub.resource-source-migration.v18", "1");
    localStorage.setItem("acgn-hub.source-configs.v1", JSON.stringify([{
      id: configId, type: "lnovel", name: "追更摘要目录", url: endpoint, enabled: true, createdAt: stamp, updatedAt: stamp,
    }]));
    localStorage.setItem("acgn-hub.media-library.v1", JSON.stringify(books.map(({ id, title }) => ({
      id, title, type: "novel", aliases: [], externalIds: [], metadata: {},
    }))));
    localStorage.setItem("acgn-hub.confirmed-source-works.v1", JSON.stringify(books.map(({ id, nid, title }) => ({
      mediaId: id, configId, configType: "lnovel", endpoint, sourceItemId: String(nid), title,
    }))));
  }, { endpoint, configId, stamp, books });
  await page.route(/\/src\/components\/WorkUpdateDigest\.vue(?:\?.*)?$/, async (route) => {
    if (new URL(route.request().url()).searchParams.has("vue")) return route.continue();
    const response = await route.fetch();
    const source = (await response.text())
      .replace(/import\s*\{\s*isAndroidRuntime\s*,\s*isTauriRuntime\s*\}\s*from\s*["'][^"']+["'];?/, "const isTauriRuntime = () => true; const isAndroidRuntime = () => false;");
    expect(source).toContain("const isTauriRuntime = () => true;");
    return route.fulfill({ response, body: source });
  });
  let listVersion = 0;
  const requests: number[] = [];
  await page.route(endpoint + "/api/bili/novel/*", (route) => {
    const id = Number(new URL(route.request().url()).pathname.split("/").at(-1));
    requests.push(id);
    const title = books.find(({ nid }) => nid === id)?.title;
    expect(title).toBeTruthy();
    const volumes = [{ nid: id, vid: 1, title: "第一卷" }];
    if (id === 511 && listVersion > 0) volumes.push({ nid: id, vid: 2, title: "暮色新卷" });
    return route.fulfill({ json: { ok: true, data: { nid: listVersion === 1 && id === 512 ? 998 : id, name: title, volumes } } });
  });

  await page.clock.install({ time: new Date(stamp) });
  await page.goto("/#/updates");
  const digest = page.getByRole("region", { name: "追更摘要", exact: true });
  const frequency = digest.getByLabel("自动检查频率");
  const run = digest.getByRole("button", { name: "检查并生成摘要" });
  await expect(frequency).toHaveValue("0");
  await expect(run).toBeEnabled();
  await page.clock.fastForward(2 * hour);
  expect(requests).toEqual([]);

  await run.click();
  await expect(digest.getByRole("status")).toContainText("检查 2 个来源，发现 0 条更新，0 个来源失败");
  const tracked = page.getByRole("article").filter({ hasText: books[0].title });
  await expect(tracked.getByText("暂无新内容")).toBeVisible();
  expect([...requests].sort()).toEqual([511, 512]);

  listVersion = 1;
  await frequency.selectOption("1");
  await expect(digest.getByText(/下次检查/)).toBeVisible();
  await page.clock.fastForward(hour - 10_000);
  expect(requests).toHaveLength(2);
  await page.clock.fastForward(20_000);
  await expect(digest.getByRole("status")).toContainText("检查 2 个来源，发现 1 条更新，1 个来源失败");
  await expect(digest.getByText(/暮色新卷/)).toBeVisible();
  await expect(digest.getByText(/检查失败/)).toBeVisible();
  await expect(tracked.getByText("未读 1 条")).toBeVisible();
  expect(requests.slice(2).sort()).toEqual([511, 512]);

  await page.evaluate(() => { location.hash = "#/library"; });
  const notice = page.getByRole("status").filter({ hasText: "1 条新增 · 1 个来源失败" });
  await expect(notice).toBeVisible();
  await notice.getByRole("button", { name: "关闭提醒" }).click();
  await expect(notice).toHaveCount(0);
  await page.evaluate(() => { location.hash = "#/updates"; });
  listVersion = 2;
  await page.clock.fastForward(hour + 20_000);
  await expect(digest.getByRole("status")).toContainText("检查 2 个来源，发现 0 条更新，0 个来源失败");
  await expect(digest.getByText(/暮色新卷/)).toHaveCount(0);
  await expect(tracked.getByText("未读 1 条")).toBeVisible();
  expect(requests.slice(4).sort()).toEqual([511, 512]);

  await frequency.selectOption("0");
  await page.clock.fastForward(2 * hour);
  expect(requests).toHaveLength(6);
});
