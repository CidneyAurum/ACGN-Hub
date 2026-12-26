import { test, expect } from "./fixtures";

test("安卓漫画书架通过系统选择器导入、查重、导出笔记和合并备份", async ({ page }) => {
  test.skip(process.env.E2E_PREVIEW === "1", "The native file chooser is simulated at the development IPC boundary.");
  await page.setViewportSize({ width: 360, height: 760 });
  const calls: string[] = [];
  let imports = 0;
  const notes = {
    version: 1, filter: "原图", mode: "quality", includeDex: false, history: [], favorites: [],
    notes: [{ edition: "qa", title: "测试漫画", chapterId: "", chapter: "", page: 0, body: "安卓笔记", tags: "",
      status: "在读", rating: 8, updated: "2026-12-26T01:02:03.000Z" }],
  };
  await page.exposeFunction("__comicFiles", (command: string, args: { action: string; content?: string }) => {
    expect(command).toBe("comic_document");
    calls.push(args.action);
    if (args.action === "importComic") {
      imports++;
      if (imports === 1) return { cancelled: true };
      if (imports === 3) return { duplicate: true };
      const directory = "/data/user/0/local.acgnhub.mobile/files/Files/Library/Books/Imported";
      return { path: directory + "/demo.cbz", directory, pages: 5, name: "测试卷 - 第01话.zip", sha256: "1".repeat(64) };
    }
    if (args.action === "readBackup") return { content: JSON.stringify(notes) };
    if (args.action === "writeBackup") expect(JSON.parse(args.content!).notes).toEqual(notes.notes);
    else if (args.action === "writeNotes") expect(args.content).toContain("安卓笔记");
    else throw new Error("Unexpected file operation");
    return {};
  });
  await page.route(/\/src\/shared\/runtime\.ts(?:\?.*)?$/, async (route) => {
    const response = await route.fetch();
    const source = await response.text();
    await route.fulfill({ response, body: source.replace(/export function isAndroidRuntime\(\) \{[^}]+\}/,
      "export function isAndroidRuntime() { return true; }") });
  });
  await page.route(/\/src\/pages\/ComicsPage\.vue(?:\?.*)?$/, async (route) => {
    if (new URL(route.request().url()).searchParams.has("vue")) return route.continue();
    const response = await route.fetch();
    const source = await response.text();
    const body = source.replace(/import\s*\{\s*invoke\s*\}\s*from\s*["'][^"']+["'];?/, "const invoke = window.__comicFiles;");
    expect(body).toContain("window.__comicFiles");
    await route.fulfill({ response, body });
  });
  await page.goto("/#/comics?tab=local");
  const hub = page.locator(".comic-hub");
  const choose = hub.getByRole("button", { name: "导入 CBZ / ZIP" });
  await choose.click();
  await expect(hub.getByText("还没有本地漫画")).toBeVisible();
  await choose.click();
  await expect(hub.locator(".shelf .tile")).toHaveCount(1);
  await expect(hub.locator(".shelf .tile")).toContainText("测试卷 · 第 1 话");
  await choose.click();
  await expect(hub.getByRole("status")).toContainText("已跳过导入");
  await expect(hub.locator(".shelf .tile")).toHaveCount(1);
  await hub.getByRole("button", { name: "私人笔记" }).click();
  await hub.getByRole("button", { name: "合并备份" }).click();
  await expect(hub.getByText("安卓笔记")).toBeVisible();
  await hub.getByRole("button", { name: "导出 Markdown" }).click();
  await expect(hub.getByRole("status")).toContainText("已保存到所选位置");
  await hub.getByRole("button", { name: "备份漫画记录" }).click();
  await expect.poll(() => calls).toEqual(["importComic", "importComic", "importComic", "readBackup", "writeNotes", "writeBackup"]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
});
