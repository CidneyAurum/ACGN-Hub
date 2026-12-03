import { expect, test } from "./fixtures";

const preferred = "https://lnovel.animes.garden";
const alternative = "https://books-fixture.example.test";
const mediaId = "bangumi:999512";
const book = "纸城夜航录";
const authors = [{ name: "固定作者", position: "author" }];

test("book editions show missing volumes and persist scoped catalogue corrections", async ({ page }) => {
  await page.addInitScript(({ preferred, alternative }) => {
    const stamp = "2026-12-03T00:00:00Z";
    localStorage.setItem("acgn-hub.resource-source-migration.v18", "1");
    localStorage.setItem("acgn-hub.source-configs.v1", JSON.stringify([{
      id: "book-editions-a", name: "甲目录", type: "lnovel", url: preferred, enabled: true, createdAt: stamp, updatedAt: stamp,
    }, {
      id: "book-editions-b", name: "乙目录", type: "lnovel", url: alternative, enabled: true, createdAt: stamp, updatedAt: stamp,
    }]));
  }, { preferred, alternative });
  await page.route("https://api.bgm.tv/v0/subjects/999512", (route) => route.fulfill({ json: {
    id: 999512, type: 1, name: "紙城夜航録", name_cn: book, platform: "小说", infobox: [{ key: "作者", value: "固定作者" }],
  } }));

  let otherCatalogueReads = 0;
  let downloads = 0;
  const editions = [
    { origin: preferred, nid: 8501, volumes: [{ vid: 1, title: "第一卷 旧港" }, { vid: 3, title: "第三卷 灯塔" }] },
    { origin: alternative, nid: 8502, volumes: [{ vid: 2, title: "第二卷 海图" }] },
  ];
  for (const { origin, nid, volumes } of editions) {
    await page.route(`${origin}/api/bili/novels`, (route) => route.fulfill({ json: { ok: true, data: [{ nid, name: book, authors }] } }));
    await page.route(`${origin}/api/bili/novel/${nid}`, (route) => {
      if (origin === alternative) otherCatalogueReads++;
      return route.fulfill({ json: { ok: true, data: { nid, name: book, authors, volumes: volumes.map((volume) => ({ nid, ...volume })) } } });
    });
  }
  await page.route(`${alternative}/api/bili/novel/8502/vol/2`, (route) => {
    downloads++;
    return route.fulfill({ json: { ok: false, msg: "测试目录暂不开放这卷" } });
  });

  const path = `/#/media/${encodeURIComponent(mediaId)}`;
  await page.goto(path);
  await page.getByText("缺卷与版本", { exact: true }).click();
  const matrix = page.locator(".book-editions");
  await matrix.getByRole("button", { name: "检查作品来源", exact: true }).click();
  const versions = matrix.getByRole("combobox", { name: "查看下载版本" });
  const first = versions.getByRole("option", { name: /甲目录/ });
  await expect(first).toHaveCount(1);
  await versions.selectOption(await first.getAttribute("value") ?? "");
  const secondVolume = matrix.getByRole("listitem").filter({ has: page.getByText("第 2 卷", { exact: true }) });
  await expect(secondVolume).toContainText("本版本缺档");
  await expect(secondVolume.getByRole("button", { name: "下载本版本", exact: true })).toHaveCount(0);
  await secondVolume.getByText("其他版本（1）", { exact: true }).click();
  const alternativeDownload = secondVolume.getByRole("button", { name: /乙目录.+第二卷 海图/ });
  await alternativeDownload.click();
  await expect(secondVolume.getByRole("group", { name: "确认下载不同版本", exact: true })).toBeVisible();
  expect(downloads).toBe(0);
  await secondVolume.getByRole("button", { name: "取消", exact: true }).click();
  await expect(secondVolume.getByRole("group", { name: "确认下载不同版本", exact: true })).toHaveCount(0);
  await alternativeDownload.click();
  await secondVolume.getByRole("button", { name: "确认下载不同版本", exact: true }).click();
  await expect.poll(() => downloads).toBe(1);

  const panel = page.getByRole("region", { name: "作品资源", exact: true });
  await panel.getByText("核对来源候选", { exact: true }).click();
  await panel.getByRole("button", { name: `忽略来源候选 乙目录 ${book}`, exact: true }).click();
  await expect(panel.getByText("已忽略这个来源候选。", { exact: true })).toBeVisible();
  await expect(panel.locator(".subject-resource-item").filter({ hasText: "第二卷 海图" })).toHaveCount(0);
  await expect(versions.getByRole("option", { name: /乙目录/ })).toHaveCount(0);
  const requestsBeforeReload = otherCatalogueReads;

  await page.reload();
  await page.getByRole("button", { name: /查找资源/ }).click();
  await expect(panel.getByRole("button", { name: "重新检索", exact: true })).toBeEnabled();
  expect(otherCatalogueReads).toBe(requestsBeforeReload);
  await panel.getByText("核对来源候选", { exact: true }).click();
  await panel.getByRole("button", { name: "恢复候选", exact: true }).click();
  await panel.getByRole("button", { name: "重新检索", exact: true }).click();
  await expect(panel.locator(".subject-resource-item").filter({ hasText: "第二卷 海图" })).toHaveCount(1);
});
