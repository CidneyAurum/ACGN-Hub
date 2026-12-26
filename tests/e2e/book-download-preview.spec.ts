import type { DownloadTask } from "../../src/domain/download";
import type { LocalDownloadTask } from "../../src/domain/local-download";
import type { LocalFileMetadata } from "../../src/domain/local-viewer";
import { expect, test } from "./fixtures";

const origin = "https://lnovel.animes.garden";
const configId = "fixture-book-preview";
const workId = 901;
const workMediaId = `source:${configId}:${workId}`;
const book = "雾港札记";
const stamp = "2026-11-30T10:00:00Z";
const incoming = "D:\\ACGN-E2E\\Incoming";
const outputRoot = "D:\\ACGN-E2E\\Books";
const volumes = [
  { nid: workId, vid: 801, title: "第一卷 旧港" },
  { nid: workId, vid: 802, title: "第二卷 夜泊" },
  { nid: workId, vid: 803, title: "第三卷 潮汐" },
  { nid: workId, vid: 804, title: "第四卷 灯岛" },
  { nid: workId, vid: 805, title: "第五卷 回潮" },
  { nid: workId, vid: 806, title: "第六卷 雾散" },
];
const resourceId = (volume: (typeof volumes)[number]) => `lnovel:${origin}:${volume.nid}:${volume.vid}`;
const itemTitle = (volume: (typeof volumes)[number]) => `${book} · ${volume.title}`;
const tasksKey = "acgn-hub.local-download-tasks.v1";

function priorDownload(volume: (typeof volumes)[number], outputFingerprint?: LocalFileMetadata): LocalDownloadTask {
  const outputPath = `${outputRoot}\\${volume.vid}.txt`;
  return {
    id: `old-volume-${volume.vid}`, kind: "novel", title: itemTitle(volume), sourceName: "预览测试目录",
    directory: outputRoot, outputPath, cleanupPaths: [{ path: outputPath, allowedRoot: outputRoot }],
    reading: { mediaId: workMediaId, resourceId: resourceId(volume), seriesTitle: book, unitTitle: volume.title },
    ...(outputFingerprint ? { outputFingerprint } : {}),
    stage: "completed", completedUnits: 1, totalUnits: 1, createdAt: stamp, updatedAt: stamp,
  };
}

test("整卷下载预览核对同路径文件，部分失败后只补下载未完成的卷", async ({ page }) => {
  test.skip(process.env.E2E_PREVIEW === "1", "本机文件检查和写入边界通过开发模块模拟。");
  const [legacySaved, retryable, unverified, verified, replaced, succeeds] = volumes;
  const footprint = { modifiedAt: stamp, sizeBytes: 800 };
  const [savedTask, unverifiedTask, verifiedTask, replacedTask] = [
    priorDownload(legacySaved), priorDownload(unverified), priorDownload(verified, footprint), priorDownload(replaced, footprint),
  ];
  const completed = [savedTask, unverifiedTask, verifiedTask, replacedTask];
  const anotherMediaId = "source:other-catalogue:" + workId;
  const priorForAnotherWork = priorDownload(retryable, footprint);
  priorForAnotherWork.reading = { ...priorForAnotherWork.reading!, mediaId: anotherMediaId };
  const unlinkedLegacy = priorDownload(succeeds);
  unlinkedLegacy.reading = undefined;
  const failedForAnotherWork: DownloadTask = {
    id: "other-engine-task", engineId: "aria2", mediaId: anotherMediaId, resourceId: resourceId(succeeds),
    sourceUrl: "https://fixture.test/other-book.epub", protocol: "http", directory: outputRoot, state: "failed",
    totalBytes: 0, completedBytes: 0, speedBytesPerSecond: 0, files: [], dedupeKey: "other-engine-task",
    createdAt: stamp, updatedAt: stamp,
  };
  await page.addInitScript(({ origin, configId, workId, workMediaId, book, stamp, incoming, outputRoot, tasksKey, tasks, engineTasks }) => {
    localStorage.setItem("acgn-hub.resource-source-migration.v18", "1");
    localStorage.setItem("acgn-hub.source-configs.v1", JSON.stringify([{
      id: configId, type: "lnovel", name: "预览测试目录", url: origin, enabled: true, createdAt: stamp, updatedAt: stamp,
    }]));
    localStorage.setItem("acgn-hub.media-library.v1", JSON.stringify([{
      id: workMediaId, type: "novel", title: book, aliases: [], externalIds: [],
      metadata: { sourceConfigId: configId, sourceProviderId: "lnovel:" + origin, sourceItemId: String(workId), sourceType: "lnovel" },
    }]));
    localStorage.setItem("acgn-hub.settings.v1", JSON.stringify({ incomingDirectory: incoming, obsidianEbookDirectory: outputRoot }));
    localStorage.setItem(tasksKey, JSON.stringify(tasks));
    localStorage.setItem("acgn-hub.download-tasks.v1", JSON.stringify(engineTasks));
  }, { origin, configId, workId, workMediaId, book, stamp, incoming, outputRoot, tasksKey,
    tasks: [...completed, priorForAnotherWork, unlinkedLegacy], engineTasks: [failedForAnotherWork] });

  const files = new Map([
    [savedTask.outputPath, footprint], [verifiedTask.outputPath, footprint], [priorForAnotherWork.outputPath, footprint],
    [replacedTask.outputPath, { ...footprint, sizeBytes: 1_200 }],
  ]);
  const fileChecks: Array<{ path: string; allowedRoot: string }> = [];
  await page.exposeFunction("__e2ePreviewFileCommand", (command: string, input: { targets: typeof fileChecks; includeContent?: boolean }) => {
    expect(command).toBe("check_local_media_files");
    expect(input.includeContent).toBeFalsy();
    fileChecks.push(...input.targets);
    return input.targets.map(({ path }) => files.get(path) ?? null);
  });
  await page.route(/\/src\/infrastructure\/media\/local-viewer-service\.ts(?:\?.*)?$/, async (route) => {
    const response = await route.fetch();
    const source = await response.text();
    const nativeImport = /import\s*\{\s*convertFileSrc\s*,\s*invoke\s*\}\s*from\s*["'][^"']+["'];?/;
    const runtimeImport = /import\s*\{\s*isTauriRuntime\s*\}\s*from\s*["'][^"']+["'];?/;
    expect(source).toMatch(nativeImport);
    expect(source).toMatch(runtimeImport);
    return route.fulfill({ response, body: source.replace(nativeImport, "const invoke = window.__e2ePreviewFileCommand; const convertFileSrc = () => '';")
      .replace(runtimeImport, "const isTauriRuntime = () => true;") });
  });

  const writes: Array<{ content: string; outputPath: string }> = [];
  await page.exposeFunction("__e2eWritePreviewNovel", (command: string, payload: (typeof writes)[number]) => {
    expect(command).toBe("write_text_file");
    expect(files.has(payload.outputPath)).toBe(false);
    writes.push(payload);
    files.set(payload.outputPath, { modifiedAt: stamp, sizeBytes: Buffer.byteLength(payload.content, "utf8") });
  });
  await page.route(/\/src\/infrastructure\/sources\/lnovel-source-provider\.ts(?:\?.*)?$/, async (route) => {
    const response = await route.fetch();
    const source = (await response.text())
      .replace(/import\s*\{\s*invoke\s*\}\s*from\s*["'][^"']+["'];?/, "const invoke = window.__e2eWritePreviewNovel;")
      .replace(/import\s*\{\s*isTauriRuntime\s*\}\s*from\s*["'][^"']+["'];?/, "const isTauriRuntime = () => true;");
    expect(source).toContain("const invoke = window.__e2eWritePreviewNovel;");
    expect(source).toContain("const isTauriRuntime = () => true;");
    return route.fulfill({ response, body: source });
  });

  const path = `/api/bili/novel/${workId}`;
  const volumePath = ({ vid }: (typeof volumes)[number]) => `${path}/vol/${vid}`;
  const chapterPath = ({ vid }: (typeof volumes)[number]) => `${path}/chapter/${vid * 100 + 1}`;
  const requests: string[] = [];
  let failPreparation = true;
  const preparationError = "LNovel 分卷或章节身份不匹配，已停止下载，请刷新来源";
  await page.route(`${origin}/api/bili/**`, (route) => {
    const requested = new URL(route.request().url()).pathname;
    requests.push(requested);
    if (requested === path) return route.fulfill({ json: { ok: true, data: { nid: workId, name: book, volumes } } });
    const volume = [retryable, succeeds].find((item) => [volumePath(item), chapterPath(item)].includes(requested));
    if (!volume) throw new Error(`预览流程不得读取其他分卷：${requested}`);
    const chapter = { nid: workId, vid: volume.vid, cid: volume.vid * 100 + 1, title: `${volume.title}正文` };
    if (requested === volumePath(volume)) {
      const wrongVolume = volume === retryable && failPreparation;
      if (wrongVolume) failPreparation = false;
      return route.fulfill({ json: { ok: true, data: { ...volume, vid: wrongVolume ? 999 : volume.vid, name: volume.title, chapters: [chapter] } } });
    }
    return route.fulfill({ json: { ok: true, data: { ...chapter, content: `<p>${volume.title}的固定正文</p>` } } });
  });

  await page.goto(`/#/media/${encodeURIComponent(workMediaId)}`);
  const panel = page.getByRole("region", { name: "作品资源", exact: true });
  await expect(panel).toHaveAttribute("data-total", String(volumes.length));
  const open = panel.getByRole("button", { name: "下载前预览", exact: true });
  const preview = page.getByRole("dialog", { name: "下载前预览", exact: true });
  const row = (volume: (typeof volumes)[number]) => preview.locator("label").filter({
    has: page.getByRole("checkbox", { name: "预览选择 " + itemTitle(volume), exact: true }),
  });
  const choice = (volume: (typeof volumes)[number]) => row(volume).getByRole("checkbox");
  const taskStage = (volume: (typeof volumes)[number]) => page.evaluate(({ key, id, mediaId }) => {
    const tasks = JSON.parse(localStorage.getItem(key) ?? "[]") as LocalDownloadTask[];
    return tasks.filter((task) => task.reading?.resourceId === id && task.reading.mediaId === mediaId).map(({ stage }) => stage);
  }, { key: tasksKey, id: resourceId(volume), mediaId: workMediaId });

  // Opening the work and opening a download preview are independent checks.
  // An absent file or a changed fingerprint must not be offered for offline reading.
  await expect(page.locator(".offline-books a")).toHaveCount(2);
  await expect(page.locator(".offline-books")).toContainText("第 1 卷");
  await expect(page.locator(".offline-books")).toContainText("第 4 卷");
  expect(fileChecks).toEqual(completed.map(({ outputPath }) => ({ path: outputPath, allowedRoot: outputRoot })));
  fileChecks.length = 0;
  await open.click();
  for (const volume of [legacySaved, verified]) await expect(row(volume).getByText("已下载", { exact: true })).toBeVisible();
  for (const volume of [unverified, replaced]) await expect(row(volume).getByText("有下载记录 · 文件待核对", { exact: true })).toBeVisible();
  await expect(preview.getByText("预览测试目录 · 简体中文 · TXT").first()).toBeVisible();
  for (const volume of [legacySaved, verified, unverified, replaced]) await expect(choice(volume)).toBeDisabled();
  for (const volume of [retryable, succeeds]) {
    await expect(row(volume).getByText("待下载", { exact: true })).toBeVisible();
    await expect(choice(volume)).toBeEnabled();
  }
  expect(fileChecks).toEqual(completed.map(({ outputPath }) => ({ path: outputPath, allowedRoot: outputRoot })));
  await preview.getByRole("button", { name: "选择未下载", exact: true }).click();
  await expect(preview.locator("input:checked")).toHaveCount(2);
  for (const volume of [retryable, succeeds]) await expect(choice(volume)).toBeChecked();
  await preview.getByRole("button", { name: "关闭", exact: true }).click();
  await expect(preview).not.toBeVisible();
  expect(requests).toEqual([path]);
  expect(writes).toEqual([]);

  await open.click();
  await preview.getByRole("button", { name: "选择未下载", exact: true }).click();
  await preview.getByRole("button", { name: "确认下载 2 项", exact: true }).click();
  const error = panel.getByRole("alert");
  await expect(error).toContainText("本批次下载有 1 项未完成。");
  await expect(error).toContainText(`${itemTitle(retryable)}：${preparationError}`);
  await expect.poll(() => taskStage(succeeds)).toEqual(["completed"]);
  expect(await taskStage(retryable)).toEqual([]);
  expect(writes.map(({ content }) => content.includes(`${succeeds.title}的固定正文`))).toEqual([true]);
  expect(requests).toEqual([path, volumePath(retryable), volumePath(succeeds), chapterPath(succeeds)]);

  await open.click();
  await expect(row(succeeds).getByText("已下载", { exact: true })).toBeVisible();
  await expect(choice(succeeds)).toBeDisabled();
  await expect(choice(retryable)).toBeEnabled();
  await expect(choice(retryable)).toBeChecked();
  await expect(preview.locator("input:checked")).toHaveCount(1);
  await preview.getByRole("button", { name: "确认下载 1 项", exact: true }).click();
  await expect.poll(() => taskStage(retryable)).toEqual(["completed"]);
  expect(await taskStage(succeeds)).toEqual(["completed"]);
  await expect(error).toHaveCount(0);
  expect(writes).toHaveLength(2);
  expect(writes[1].content).toContain(`${retryable.title}的固定正文`);
  expect(requests).toEqual([path, volumePath(retryable), volumePath(succeeds), chapterPath(succeeds), volumePath(retryable), chapterPath(retryable)]);
});
