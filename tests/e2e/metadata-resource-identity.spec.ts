import { test, expect } from "./fixtures";

const source = "https://lnovel.animes.garden";
const subjectId = 999101;
const work = "星轨旅人的日记";
const alias = "星轨手记";
const originalTitle = "星軌を歩く旅人の日記";
const unrelated = "月海船长的航线";
const author = "固定作者";
const currentVolume = "旅人日记第一卷";
const unrelatedVolume = "船长航线第一卷";

test("an unrelated resource query never attaches a different work to the open detail", async ({ page }) => {
  await page.addInitScript((url) => {
    const stamp = "2026-11-28T00:00:00Z";
    localStorage.setItem("acgn-hub.resource-source-migration.v18", "1");
    localStorage.setItem("acgn-hub.source-configs.v1", JSON.stringify([{
      id: "builtin:lnovel", type: "lnovel", name: "固定小说来源", url,
      enabled: true, createdAt: stamp, updatedAt: stamp,
    }]));
  }, source);
  await page.route(`https://api.bgm.tv/v0/subjects/${subjectId}`, (route) =>
    route.fulfill({ json: {
      id: subjectId, type: 1, name: originalTitle, name_cn: work, platform: "小说",
      infobox: [{ key: "别名", value: [{ v: alias }] }, { key: "作者", value: author }],
    } }));
  const authors = [{ name: author, position: "author" }];
  await page.route(`${source}/api/bili/novels`, (route) => route.fulfill({ json: {
    ok: true, data: [{ nid: 8501, name: alias, authors }, { nid: 8502, name: unrelated, authors }],
  } }));
  await page.route(`${source}/api/bili/novel/8501`, (route) => route.fulfill({ json: {
    ok: true, data: { nid: 8501, name: alias, authors,
      volumes: [{ nid: 8501, vid: 1, title: currentVolume }] },
  } }));
  let unrelatedLookups = 0;
  await page.route(`${source}/api/bili/novel/8502`, (route) => {
    unrelatedLookups++;
    return route.fulfill({ json: {
      ok: true, data: { nid: 8502, name: unrelated, authors,
        volumes: [{ nid: 8502, vid: 1, title: unrelatedVolume }] },
    } });
  });

  await page.goto(`/#/media/${encodeURIComponent(`bangumi:${subjectId}`)}`);
  await expect(page.getByRole("heading", { name: work, exact: true, level: 1 })).toBeVisible();
  await page.getByRole("button", { name: /查找资源/ }).click();
  const panel = page.getByRole("region", { name: "作品资源", exact: true });
  await expect(panel.getByText(currentVolume, { exact: false })).toBeVisible();

  const keyword = panel.getByLabel("资源检索词");
  await keyword.fill(unrelated);
  const refresh = panel.getByRole("button", { name: "重新检索", exact: true });
  await refresh.click();
  await expect(refresh).toBeEnabled();
  await expect(page.getByRole("heading", { name: work, exact: true, level: 1 })).toBeVisible();
  await expect(panel.getByText(unrelatedVolume, { exact: false })).toHaveCount(0);
  await expect(panel).toContainText("部分结果无法确认属于这部作品");
  expect(unrelatedLookups).toBe(0);

  await panel.getByRole("link", { name: "直接在来源中选作品 ↗", exact: true }).click();
  await expect(page).toHaveURL(/#\/resources\?/);
  await expect(page.getByRole("searchbox")).toHaveValue(unrelated);
  await page.getByRole("button", { name: "搜索来源", exact: true }).click();
  const candidate = page.locator(".resource-work-card").filter({
    has: page.getByRole("heading", { name: unrelated, exact: true }),
  });
  await candidate.getByRole("button", { name: "选择作品并查看资源", exact: true }).click();
  await expect(page).toHaveURL(/#\/media\/source/);
  await expect(page.getByRole("heading", { name: unrelated, exact: true, level: 1 })).toBeVisible();
  await expect(page.getByRole("region", { name: "作品资源", exact: true }).getByText(unrelatedVolume, { exact: false })).toBeVisible();
  expect(unrelatedLookups).toBeGreaterThan(0);
});

for (const withAuthors of [true, false]) {
  test(withAuthors
    ? "a known title with two authors reads only the matching author's work"
    : "two uncredited homonyms require an explicit source work selection", async ({ page }) => {
    await page.addInitScript((url) => {
      const stamp = "2026-11-28T00:00:00Z";
      localStorage.setItem("acgn-hub.resource-source-migration.v18", "1");
      localStorage.setItem("acgn-hub.source-configs.v1", JSON.stringify([{
        id: "builtin:lnovel", type: "lnovel", name: "固定小说来源", url,
        enabled: true, createdAt: stamp, updatedAt: stamp,
      }]));
    }, source);
    await page.route(`https://api.bgm.tv/v0/subjects/${subjectId}`, (route) =>
      route.fulfill({ json: {
        id: subjectId, type: 1, name: originalTitle, name_cn: work, platform: "小说",
        infobox: [{ key: "作者", value: author }],
      } }));
    const entries = [
      { nid: 8601, name: work, authors: withAuthors ? [{ name: "其他作者", position: "author" }] : [] },
      { nid: 8602, name: work, authors: withAuthors ? [{ name: author, position: "author" }] : [] },
    ];
    await page.route(`${source}/api/bili/novels`, (route) => route.fulfill({ json: { ok: true, data: entries } }));
    const workLookups: number[] = [];
    for (const [index, entry] of entries.entries()) {
      await page.route(`${source}/api/bili/novel/${entry.nid}`, (route) => {
        workLookups.push(entry.nid);
        return route.fulfill({ json: { ok: true, data: {
          ...entry, volumes: [{ nid: entry.nid, vid: 1, title: index ? currentVolume : unrelatedVolume }],
        } } });
      });
    }

    await page.goto(`/#/media/${encodeURIComponent(`bangumi:${subjectId}`)}`);
    await expect(page.getByRole("heading", { name: work, exact: true, level: 1 })).toBeVisible();
    await page.getByRole("button", { name: /查找资源/ }).click();
    const panel = page.getByRole("region", { name: "作品资源", exact: true });
    await expect(panel.getByLabel("资源检索词")).toHaveValue(work);
    await expect(panel.getByRole("button", { name: "重新检索", exact: true })).toBeEnabled();
    if (withAuthors) {
      await expect(panel.getByText(currentVolume, { exact: false })).toBeVisible();
      await expect(panel.getByText(unrelatedVolume, { exact: false })).toHaveCount(0);
      expect(workLookups).toEqual([8602]);
    } else {
      await expect(panel.locator(".subject-resource-item")).toHaveCount(0);
      expect(workLookups).toEqual([]);
      await expect(panel.locator(".resource-panel-note")).toContainText("发现无法区分的同名作品");
      await expect(panel.locator(".resource-panel-note")).toContainText("在来源中选作品");
      const independentSearch = panel.getByRole("link", { name: "直接在来源中选作品 ↗", exact: true });
      await expect(independentSearch).toBeVisible();
      await independentSearch.click();
      await expect(page).toHaveURL(/#\/resources\?/);
      await expect(page.getByRole("searchbox")).toHaveValue(work);
      await page.getByRole("button", { name: "搜索来源", exact: true }).click();
      const results = page.getByRole("region", { name: "来源作品候选", exact: true });
      const confirmed = results.locator(".resource-work-card").filter({ hasText: "来源作品 ID：8602" });
      await expect(results.getByText("来源作品 ID：8601", { exact: true })).toBeVisible();
      await expect(confirmed.getByText("来源作品 ID：8602", { exact: true })).toBeVisible();
      expect(workLookups).toEqual([]);
      await confirmed.getByRole("button", { name: "选择作品并查看资源", exact: true }).click();
      await expect(page.getByRole("region", { name: "作品资源", exact: true }).getByText(currentVolume, { exact: false })).toBeVisible();
      expect(workLookups).toEqual([8602]);
    }
  });
}
