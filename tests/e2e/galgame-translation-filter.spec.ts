import { test, expect } from "./fixtures";

test("excluding machine translations combines with existing conditions, retains unknown labels and can be cleared", async ({ page, mockNetwork }) => {
  const stamp = "2026-11-26T00:00:00Z";
  const mediaId = "source:translation-fixture:572";
  const sourceId = "letmoe:https://www.letmoe.com";
  const defaults = { resourceType: "game", languages: ["zh-cn"], platforms: ["win"], downloadMode: "direct_file" };
  const records = [
    { id: "machine", title: "结构化机翻版本", metadata: { ...defaults, translationType: "machine", translationLabel: "来源机翻版本" } },
    { id: "labelled", title: "标签机翻版本", metadata: { ...defaults, translationLabel: "机器翻译（来源说明）" } },
    { id: "unknown", title: "翻译方式未知版本", metadata: { ...defaults, translationType: "unknown", translationLabel: "翻译方式见来源说明", searchTerms: ["原始归档", "v2.6"] } },
    { id: "human", title: "人工汉化版本", metadata: { ...defaults, translationLabel: "非机翻 人工汉化" } },
    { id: "android", title: "安卓版本", metadata: { ...defaults, platforms: ["and"] } },
    { id: "japanese", title: "日文原版", metadata: { ...defaults, languages: ["ja-jp"] } },
    { id: "patch", title: "人工汉化补丁", metadata: { ...defaults, resourceType: "patch" } },
    { id: "external", title: "来源网页版本", metadata: { ...defaults, downloadMode: "external_link" } },
  ].map((item) => ({ ...item, sourceId, sourceItemId: "572", mediaId, protocol: "http", targetUrl: `https://files.example/${item.id}.zip`, createdAt: stamp }));
  await page.addInitScript(({ mediaId, records, stamp }) => {
    localStorage.setItem("acgn-hub.resource-source-migration.v18", "1");
    localStorage.setItem("acgn-hub.source-configs.v1", JSON.stringify([{ id: "translation-fixture", type: "letmoe", name: "翻译分类测试来源", url: "https://www.letmoe.com", enabled: false, createdAt: stamp, updatedAt: stamp }]));
    localStorage.setItem("acgn-hub.media-library.v1", JSON.stringify([{ id: mediaId, type: "visual_novel", title: "Fate/stay night", aliases: [], externalIds: [], metadata: { sourceConfigId: "translation-fixture", sourceItemId: "572" } }]));
    localStorage.setItem("acgn-hub.resources.v1", JSON.stringify(records));
  }, { mediaId, records, stamp });
  await page.goto("/#/media/" + encodeURIComponent(mediaId));
  const panel = page.getByRole("region", { name: "作品资源", exact: true });
  const rows = panel.locator(".subject-resource-item");
  const conditions = panel.getByLabel("Galgame 资源条件", { exact: true });
  const exclude = conditions.getByRole("button", { name: "排除机翻", exact: true });
  await expect(rows).toHaveCount(8);
  await expect(exclude).toHaveAttribute("aria-pressed", "false");
  await exclude.click();
  await expect(exclude).toHaveAttribute("aria-pressed", "true");
  await expect(rows).toHaveCount(6);
  await expect(rows.filter({ hasText: "结构化机翻版本" })).toHaveCount(0);
  await expect(rows.filter({ hasText: "标签机翻版本" })).toHaveCount(0);
  await expect(rows.filter({ hasText: "翻译方式未知版本" })).toHaveCount(1);
  await conditions.getByRole("button", { name: "中文", exact: true }).click();
  await conditions.getByRole("button", { name: "Windows", exact: true }).click();
  await conditions.getByRole("button", { name: "游戏本体", exact: true }).click();
  await panel.getByRole("combobox", { name: "Galgame 获取方式", exact: true }).selectOption("direct");
  await expect(rows).toHaveCount(2);
  await expect(rows.filter({ hasText: "翻译方式未知版本" })).toHaveCount(1);
  await expect(rows.filter({ hasText: "人工汉化版本" })).toHaveCount(1);
  await panel.getByRole("searchbox", { name: "筛选资源", exact: true }).fill("原始归档 v2.6");
  await expect(rows).toHaveCount(1);
  await expect(rows).toContainText("翻译方式未知版本");
  await panel.getByRole("button", { name: "清除筛选", exact: true }).click();
  await expect(rows).toHaveCount(8);
  await expect(exclude).toHaveAttribute("aria-pressed", "false");
  await expect(panel.getByRole("searchbox", { name: "筛选资源", exact: true })).toHaveValue("");
  expect(mockNetwork.calls.filter((call) => call.method === "aria2.addUri")).toHaveLength(0);
  await page.setViewportSize({ width: 390, height: 844 });
  await exclude.scrollIntoViewIfNeeded();
  await expect(exclude).toBeInViewport();
});
