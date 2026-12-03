import { localViewerProgressKey } from "../../src/domain/local-viewer";
import type { LocalDownloadTask } from "../../src/domain/local-download";
import { expect, test } from "./fixtures";

test("the local shelf previews import and recovers the same book after a move", async ({ page }) => {
  test.skip(process.env.E2E_PREVIEW === "1", "File picker and media checks are simulated through development modules.");
  const original = "D:\\旧书\\海岸 - 第02卷.txt";
  const folder = "E:\\搬迁的书";
  const moved = folder + "\\重命名.txt";
  const other = folder + "\\相同大小的另一卷.txt";
  const fingerprint = { sizeBytes: 768, modifiedAt: "1796300000000000000", contentSha256: "ab".repeat(32) };
  const nextFingerprint = { ...fingerprint, modifiedAt: "1796400000000000000" };
  const files = new Map([[original, fingerprint]]);

  await page.exposeFunction("__shelfChoose", (options: { directory?: boolean }) => options.directory ? folder : [original]);
  await page.exposeFunction("__shelfMediaCommand", (command: string, options: { targets: { path: string }[]; includeContent?: boolean }) => {
    expect(command).toBe("check_local_media_files");
    return options.targets.map(({ path }) => {
      const value = files.get(path);
      return value && (options.includeContent ? value : { sizeBytes: value.sizeBytes, modifiedAt: value.modifiedAt }) || null;
    });
  });
  await page.exposeFunction("__shelfScanCommand", (command: string, options: { libraryRoot: string; withHash: boolean }) => {
    expect(command).toBe("scan_library_files");
    expect(options).toEqual({ libraryRoot: folder, withHash: false });
    return [...files].map(([path, entry]) => ({ path, sizeBytes: entry.sizeBytes }));
  });
  await page.route(/\/src\/components\/LocalBookShelf\.vue(?:\?.*)?$/, async (route) => {
    if (new URL(route.request().url()).searchParams.has("vue")) return route.continue();
    const response = await route.fetch();
    const source = (await response.text())
      .replace(/import\s*\{\s*open\s*\}\s*from\s*["'][^"']+["'];?/, "const open = window.__shelfChoose;")
      .replace(/import\s*\{\s*getCurrentWebview\s*\}\s*from\s*["'][^"']+["'];?/, "const getCurrentWebview = () => ({onDragDropEvent: async () => () => {}});")
      .replace(/import\s*\{\s*isAndroidRuntime\s*,\s*isTauriRuntime\s*\}\s*from\s*["'][^"']+["'];?/, "const isTauriRuntime = () => true; const isAndroidRuntime = () => false;");
    expect(source).toContain("const open = window.__shelfChoose;");
    return route.fulfill({ response, body: source });
  });
  await page.route(/\/src\/infrastructure\/media\/local-viewer-service\.ts(?:\?.*)?$/, async (route) => {
    const response = await route.fetch();
    const source = (await response.text())
      .replace(/import\s*\{\s*convertFileSrc\s*,\s*invoke\s*\}\s*from\s*["'][^"']+["'];?/, "const invoke = window.__shelfMediaCommand; const convertFileSrc = () => '';")
      .replace(/import\s*\{\s*isTauriRuntime\s*\}\s*from\s*["'][^"']+["'];?/, "const isTauriRuntime = () => true;");
    expect(source).toContain("const invoke = window.__shelfMediaCommand;");
    return route.fulfill({ response, body: source });
  });
  await page.route(/\/src\/infrastructure\/organizer\/local-file-scanner\.ts(?:\?.*)?$/, async (route) => {
    const response = await route.fetch();
    const source = (await response.text())
      .replace(/import\s*\{\s*invoke\s*\}\s*from\s*["'][^"']+["'];?/, "const invoke = window.__shelfScanCommand;")
      .replace(/import\s*\{\s*isTauriRuntime\s*\}\s*from\s*["'][^"']+["'];?/, "const isTauriRuntime = () => true;");
    expect(source).toContain("const invoke = window.__shelfScanCommand;");
    return route.fulfill({ response, body: source });
  });

  await page.goto("/#/library");
  const shelf = page.getByRole("region", { name: "本地书架", exact: true });
  await shelf.getByRole("button", { name: "选择文件", exact: true }).click();
  await expect(shelf.getByLabel("作品名")).toHaveValue("海岸");
  await expect(shelf.getByLabel("卷章编号")).toHaveValue("2");
  await shelf.getByLabel("作品名").fill("海岸札记");
  await shelf.getByLabel("版本标签").fill("重译");
  await shelf.getByRole("button", { name: "确认导入" }).click();
  await expect(shelf.getByText("海岸札记 · 第 2 卷", { exact: true })).toBeVisible();
  const [task] = await page.evaluate(() => JSON.parse(localStorage.getItem("acgn-hub.local-download-tasks.v1")!) as LocalDownloadTask[]);
  const route = "/viewer/local/" + encodeURIComponent(task.id);
  await expect(shelf.getByRole("link", { name: "阅读", exact: true })).toHaveAttribute("href", "#" + route);
  expect(task.cleanupPaths).toBeUndefined();
  const position = '{"position":0.6,"anchor":{"block":12,"offset":0.3}}';
  const owner = { collection: "local", id: task.id } as const;
  const previousKey = localViewerProgressKey(original, { ...fingerprint, kind: "text" }, owner);
  await page.evaluate(({ key, value }) => localStorage.setItem(key, value), { key: previousKey, value: position });

  files.delete(original);
  files.set(moved, nextFingerprint);
  files.set(other, { ...nextFingerprint, contentSha256: "cd".repeat(32) });
  await shelf.getByRole("button", { name: "找回移动的文件" }).click();
  await expect(shelf.getByText("新位置 " + moved)).toBeVisible();
  await expect(shelf.getByText("新位置 " + other)).toHaveCount(0);
  await shelf.getByRole("button", { name: "确认更新阅读入口" }).click();
  await expect(shelf.getByText(moved, { exact: true })).toBeVisible();
  await expect(shelf.getByRole("link", { name: "阅读", exact: true })).toHaveAttribute("href", "#" + route);
  const nextKey = localViewerProgressKey(moved, { ...nextFingerprint, kind: "text" }, owner);
  expect(await page.evaluate((key) => localStorage.getItem(key), nextKey)).toBe(position);
});
