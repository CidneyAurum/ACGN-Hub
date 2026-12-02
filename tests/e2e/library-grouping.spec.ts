import { expect, test } from "./fixtures";

test("merging two saved works changes the shelf and preserves both records and progress", async ({ page }) => {
  const primary = { id: "bangumi:900461", title: "岛上笔记", type: "novel", aliases: ["岛的故事"], externalIds: [],
    metadata: { tracking: { status: "watching", episode: 2 } } };
  const source = { id: "source:builtin:lnovel:98", title: "岛的故事", type: "novel", aliases: [], externalIds: [],
    metadata: { sourceItemId: "98", tracking: { status: "completed", episode: 4 } } };
  await page.addInitScript((items) => {
    if (!localStorage.getItem("acgn-hub.media-library.v1")) localStorage.setItem("acgn-hub.media-library.v1", JSON.stringify(items));
  }, [primary, source]);
  await page.goto("/#/library");
  const shelf = page.getByRole("region", { name: "收藏作品" });
  await expect(shelf.getByRole("article")).toHaveCount(2);
  await page.getByText("重复收藏归并", { exact: true }).click();
  await page.getByLabel("主收藏", { exact: true }).selectOption(primary.id);
  await page.getByLabel("来源收藏", { exact: true }).selectOption(source.id);
  await expect(page.getByLabel("归并预览")).toContainText("第 4 卷");
  await page.getByRole("button", { name: "确认归并", exact: true }).click();
  await expect(shelf.getByRole("article")).toHaveCount(1);
  await page.getByRole("searchbox", { name: "搜索收藏作品" }).fill(source.title);
  await expect(shelf.getByRole("article")).toHaveCount(1);
  await shelf.getByText("1 个来源收藏", { exact: true }).click();
  await expect(shelf.getByRole("link", { name: source.title, exact: true })).toHaveAttribute("href", "#/media/" + encodeURIComponent(source.id));
  await page.reload();
  await expect(shelf.getByRole("article")).toHaveCount(1);
  await page.getByText("重复收藏归并", { exact: true }).click();
  await page.getByRole("button", { name: "解除归并", exact: true }).click();
  await expect(shelf.getByRole("article")).toHaveCount(2);
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem("acgn-hub.media-library.v1") ?? "[]"))).toEqual([primary, source]);
});
