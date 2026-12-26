import type { Page } from "@playwright/test";
import { createHash } from "node:crypto";
import type { DownloadTask } from "../../src/domain/download";
import type { LocalDownloadTask } from "../../src/domain/local-download";
import type { ResourceItem } from "../../src/domain/resource";
import { localViewerProgressKey, parseLocalViewerProgress, type LocalFileFingerprint, type LocalViewerSession } from "../../src/domain/local-viewer";
import { READING_NOTES_STORAGE_KEY, type ReadingNote } from "../../src/domain/reading-notes";
import { test, expect } from "./fixtures";

const directory = "D:\\ACGN-E2E\\Incoming";
const comicSessionId = "0123456789abcdef0123456789abcdef";
const novelSessionId = "123456789abcdef0123456789abcdef0";
const videoSessionId = "23456789abcdef0123456789abcdef01";
const chapterOneSessionId = "3456789abcdef0123456789abcdef012";
const chapterTwoSessionId = "456789abcdef0123456789abcdef0123";
const modifiedAt = "2026-10-31T08:00:00Z";
const contentSha256 = "a".repeat(64);
function contentHash(content: string): string { return createHash("sha256").update(content).digest("hex"); }
interface NativeRequest { path: string; allowedRoot: string; preferSystem?: boolean }
interface ViewerSimulation {
  prepared: NativeRequest[];
  closed: string[];
  opened: NativeRequest[];
  images: Array<{ sessionId: string; index: number }>;
  prepare(request: NativeRequest): Promise<LocalViewerSession>;
  readable: Map<string, LocalFileFingerprint>;
  checked: string[][];
  contentChecked: string[][];
  brokenImages: Set<string>;
  imageSizes: Array<{ width: number; height: number }>;
}

function localTask(id: string, kind: LocalDownloadTask["kind"], filename: string, overrides: Partial<LocalDownloadTask> = {}): LocalDownloadTask {
  const outputPath = directory + "\\" + filename;
  return { id, kind, title: filename.replace(/\.[^.]+$/, ""), sourceName: "固定本地下载", directory, outputPath,
    cleanupPaths: [{ path: outputPath, allowedRoot: directory }], stage: "completed", completedUnits: 3, totalUnits: 3,
    createdAt: "2026-10-31T00:00:00Z", updatedAt: "2026-10-31T00:00:00Z", ...overrides };
}

function engineTask(id: string, files: string[]): DownloadTask {
  return { id, filename: "固定多文件番剧", engineId: "aria2", engineEndpoint: "http://127.0.0.1:16800/jsonrpc",
    sourceUrl: "https://fixture.example.test/batch.torrent", protocol: "torrent", directory, state: "completed", files,
    totalBytes: 1000, completedBytes: 1000, speedBytesPerSecond: 0, dedupeKey: id,
    createdAt: "2026-10-31T00:00:00Z", updatedAt: "2026-10-31T00:00:00Z" };
}

function comicSession(id = comicSessionId): LocalViewerSession {
  return { sessionId: id, kind: "comic", title: "固定漫画 - 第01话", pageCount: 3, sizeBytes: 1200, modifiedAt, contentSha256 };
}

function ownedProgressKey(path: string, fingerprint: Pick<LocalViewerSession, "kind" | keyof LocalFileFingerprint>, collection: "local" | "engine", id: string): string {
  return localViewerProgressKey(path, fingerprint, { collection, id });
}

function localTaskProgressKey(task: LocalDownloadTask, fingerprint: Pick<LocalViewerSession, "kind" | keyof LocalFileFingerprint>): string {
  return ownedProgressKey(task.outputPath, fingerprint, "local", task.id);
}

async function seedTasks(page: Page, local: LocalDownloadTask[] = [], engine: DownloadTask[] = []): Promise<void> {
  await page.addInitScript(({ localRecords, engineRecords }) => {
    localStorage.setItem("acgn-hub.local-download-tasks.v1", JSON.stringify(localRecords));
    localStorage.setItem("acgn-hub.download-tasks.v1", JSON.stringify(engineRecords));
  }, { localRecords: local, engineRecords: engine });
}

/** Replace only native boundaries in the service and this page's desktop check.
 * Production route resolution, service validation, stores and progress persistence
 * remain active; Tauri is never enabled globally and no user file is opened.
 */
async function simulateViewer(page: Page): Promise<ViewerSimulation> {
  const simulation: ViewerSimulation = {
    prepared: [], closed: [], opened: [], images: [], brokenImages: new Set(), readable: new Map(), checked: [], contentChecked: [],
    imageSizes: Array.from({ length: 3 }, () => ({ width: 480, height: 720 })),
    prepare: async () => comicSession(),
  };
  await page.exposeFunction("__e2eLocalViewerCommand", async (command: string, input: NativeRequest & { sessionId?: string; targets?: NativeRequest[]; includeContent?: boolean }) => {
    if (command === "prepare_local_viewer") { simulation.prepared.push(input); return simulation.prepare(input); }
    if (command === "close_local_viewer") { simulation.closed.push(input.sessionId!); return; }
    if (command === "open_downloaded_media") { simulation.opened.push(input); return; }
    if (command === "check_local_media_files") {
      const paths = input.targets!.map(({ path }) => path);
      simulation.checked.push(paths);
      if (input.includeContent) simulation.contentChecked.push(paths);
      return paths.map((path) => {
        const file = simulation.readable.get(path);
        if (!file) return null;
        const { sizeBytes, modifiedAt, contentSha256 } = file;
        return { sizeBytes, modifiedAt, ...(input.includeContent ? { contentSha256 } : {}) };
      });
    }
    throw new Error("Unexpected viewer native command: " + command);
  });
  await page.route(/\/src\/infrastructure\/media\/local-viewer-service\.ts(?:\?.*)?$/, async (route) => {
    const response = await route.fetch();
    const source = await response.text();
    const nativeImport = /import\s*\{\s*convertFileSrc\s*,\s*invoke\s*\}\s*from\s*["'][^"']+["'];?/;
    const runtimeImport = /import\s*\{[^}]*\bisTauriRuntime\b[^}]*\}\s*from\s*["'][^"']+["'];?/;
    if (!nativeImport.test(source) || !runtimeImport.test(source)) throw new Error("Local viewer native boundary import changed");
    await route.fulfill({ response, body: source.replace(nativeImport, `
      const invoke = (command, args) => window.__e2eLocalViewerCommand(command, args);
      const convertFileSrc = (path, protocol) => {
        if (protocol !== "acgn-local") throw new Error("Unexpected viewer protocol");
        // Match Tauri's native URL conversion: its entire filePath argument is
        // encoded, so passing protocol routing slashes here must fail the exact
        // fixture path matcher rather than being silently repaired by the mock.
        return new URL("/__e2e-local-viewer/" + encodeURIComponent(path), location.origin).href;
      };`).replace(runtimeImport, "const isTauriRuntime = () => true; const isAndroidRuntime = () => false;") });
  });
  await page.route(/\/src\/pages\/DownloadsPage\.vue(?:\?.*)?$/, async (route) => {
    if (new URL(route.request().url()).searchParams.has("vue")) return route.continue();
    const response = await route.fetch();
    const source = await response.text();
    const runtimeImport = /import\s*\{[^}]*\bisTauriRuntime\b[^}]*\}\s*from\s*["'][^"']+["'];?/;
    if (!runtimeImport.test(source)) throw new Error("DownloadsPage desktop boundary import changed");
    await route.fulfill({ response, body: source.replace(runtimeImport, "const isTauriRuntime = () => true; const isAndroidRuntime = () => false;") });
  });
  await page.route("**/__e2e-local-viewer/**", async (route) => {
    const url = new URL(route.request().url());
    const match = url.pathname.match(/^\/__e2e-local-viewer\/([a-f0-9]{32})\/page\/(\d+)$/);
    if (match) {
      const index = Number(match[2]);
      simulation.images.push({ sessionId: match[1], index });
      if (simulation.brokenImages.has(match[1] + ":" + index)) {
        // A successful transport containing damaged bytes exercises image decode
        // failure without browser network errors being hidden by the fixture.
        return route.fulfill({ status: 200, contentType: "image/png", body: "damaged-page", headers: { "Cache-Control": "no-store" } });
      }
      const { width, height } = simulation.imageSizes[index];
      return route.fulfill({ status: 200, contentType: "image/svg+xml", headers: { "Cache-Control": "no-store" },
        body: `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><rect width="${width}" height="${height}" fill="${["#eee1f4", "#d3e8f0", "#e9e4ce"][index]}"/><text x="60" y="120" font-size="50">Page ${index + 1}</text></svg>` });
    }
    if (/\/[a-f0-9]{32}\/video$/.test(url.pathname)) {
      // A small PCM metadata stream tests the actual media element and fallback
      // controls. It does not stand in for native MP4/HEVC decoding verification.
      const samples = 8_000;
      const wav = Buffer.alloc(44 + samples * 2);
      wav.write("RIFF", 0); wav.writeUInt32LE(wav.length - 8, 4); wav.write("WAVEfmt ", 8);
      wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22);
      wav.writeUInt32LE(8_000, 24); wav.writeUInt32LE(16_000, 28); wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34);
      wav.write("data", 36); wav.writeUInt32LE(samples * 2, 40);
      const headers = { "Cache-Control": "no-store", "Accept-Ranges": "bytes" };
      const range = /^bytes=(\d+)-(\d*)$/.exec(route.request().headers().range ?? "");
      if (range) {
        const start = Number(range[1]);
        const end = range[2] ? Math.min(Number(range[2]), wav.length - 1) : wav.length - 1;
        if (start >= wav.length || end < start) {
          return route.fulfill({ status: 416, headers: { ...headers, "Content-Range": `bytes */${wav.length}` } });
        }
        return route.fulfill({ status: 206, contentType: "audio/wav", body: wav.subarray(start, end + 1),
          headers: { ...headers, "Content-Range": `bytes ${start}-${end}/${wav.length}` } });
      }
      return route.fulfill({ status: 200, contentType: "audio/wav", body: wav, headers });
    }
    throw new Error("Unexpected local viewer fixture URL: " + url.pathname);
  });
  return simulation;
}

function localRow(page: Page, title: string) {
  return page.locator("article.task-row").filter({ has: page.locator(".task-title-line strong", { hasText: title }) });
}

test("an author-authorized TXT queues in the books directory and opens in the reader", async ({ page, mockNetwork }) => {
  test.skip(process.env.E2E_PREVIEW === "1", "The native viewer boundary uses development modules.");
  const title = "空間魔導書與少年魔法師";
  const author = "睡半夜怎麼三更";
  const books = "D:\\ACGN-E2E\\Books";
  const direct = "https://huggingface.co/datasets/asd567557275/chinese_novel/resolve/be27e745bf43ba34e18bd1f6fff1b42feaee1c40/%E5%85%A8%E6%9B%B8.txt";
  const viewer = await simulateViewer(page);
  viewer.prepare = async () => ({ sessionId: novelSessionId, kind: "text", title, sizeBytes: 128, modifiedAt, contentSha256,
    text: "序章 測試標題\n測試正文。\n\n間章之一 測試導覽\n測試間章正文。" });
  await page.addInitScript(({ books, directory }) => localStorage.setItem("acgn-hub.settings.v1", JSON.stringify({
    obsidianEbookDirectory: books, incomingDirectory: directory, autoRenameDownloads: false,
  })), { books, directory });
  await page.goto("/#/resources?type=novel&provider=author_novel");
  await expect(page.locator(".resource-source select")).toHaveValue("builtin:author-novel");
  await page.getByRole("searchbox").fill("睡半夜怎么三更");
  await page.getByRole("button", { name: "启用此来源并搜索", exact: true }).click();
  const candidate = page.locator(".resource-work-card").filter({ hasText: title });
  await expect(candidate).toContainText(author);
  await candidate.getByRole("button", { name: "选择作品并查看资源", exact: true }).click();
  const panel = page.getByRole("region", { name: "作品资源", exact: true });
  await expect(panel).toContainText("CC BY 4.0");
  await expect(panel).toContainText("283 章正文");
  await panel.getByRole("button", { name: /下载 TXT/ }).click();
  const submissions = () => mockNetwork.calls.filter((call) => call.method === "aria2.addUri");
  await expect.poll(() => submissions().length).toBe(1);
  const submit = submissions()[0];
  expect(submit.params.slice(-2)).toEqual([[direct], expect.objectContaining({ out: expect.stringMatching(/\.txt$/) })]);
  const options = submit.params[submit.params.length - 1] as { dir: string; out: string };
  expect(options.dir.startsWith(`${books}\\${title} [`)).toBe(true);
  expect(options.dir).toMatch(/\[[a-f0-9]{24}\]$/);
  const gid = [...mockNetwork.taskStates.keys()][0];
  const path = options.dir + "\\" + options.out;
  mockNetwork.taskStates.delete(gid);
  mockNetwork.aria2Statuses.set(gid, { status: "complete", files: [{ path }], totalLength: "5253226", completedLength: "5253226", downloadSpeed: "0" });
  await page.goto("/#/downloads");
  await localRow(page, title).getByRole("button", { name: "阅读小说", exact: true }).click();
  await expect(page).toHaveURL(/#\/viewer\/engine\//);
  await expect(page.getByRole("combobox", { name: "小说章节目录", exact: true }).locator("option")).toHaveText(["序章 測試標題", "間章之一 測試導覽"]);
  expect(viewer.prepared).toEqual([{ path, allowedRoot: options.dir }]);
});

test("downloaded EPUB uses its own chapter directory, renders illustrations and continues the saved work's next volume", async ({ page }) => {
  const firstPath = directory + "\\第一本改名了.epub";
  const secondPath = directory + "\\第二本改名了.epub";
  const records = [
    { ...engineTask("epub1", [firstPath]), mediaId: "epub-book", resourceId: "epub-r1", protocol: "http" as const },
    { ...engineTask("epub2", [secondPath]), mediaId: "epub-book", resourceId: "epub-r2", protocol: "http" as const },
  ];
  await seedTasks(page, [], records);
  await page.addInitScript(() => {
    localStorage.setItem("acgn-hub.resources.v1", JSON.stringify([1, 2].map((volume) => ({
      id: "epub-r" + volume, sourceId: "wenku8:test", sourceItemId: "1", mediaId: "epub-book", title: "图文小说",
      protocol: "http", targetUrl: "https://example.test/volume" + volume + ".epub", volume,
      metadata: { seriesTitle: "图文小说", volumeTitle: "来源分卷" + volume }, createdAt: "2026-11-02",
    }))));
  });
  const simulation = await simulateViewer(page);
  simulation.brokenImages.add(chapterOneSessionId + ":0");
  const doc = { blocks: [{ text: "月下相遇", heading: true }, { text: "正文前段", heading: false },
    { text: "原书插图", heading: false, imageIndex: 0 }, { text: "正文后段<script>literal</script>", heading: false },
    { text: "到家之后", heading: true }, { text: "最后的正文", heading: false }],
    chapters: [{ title: "月下相遇", blockIndex: 0 }, { title: "到家之后", blockIndex: 4 }], imageCount: 1 };
  simulation.prepare = async (request) => ({ sessionId: request.path === firstPath ? chapterOneSessionId : chapterTwoSessionId,
    kind: "text", title: "图文小说", sizeBytes: 3000, modifiedAt, contentSha256, epub: doc });
  await page.goto("/#/viewer/engine/epub1");
  await expect(page.getByRole("combobox", { name: "小说章节目录", exact: true }).locator("option")).toHaveText(["月下相遇", "到家之后"]);
  await expect(page.getByRole("combobox", { name: "作品章节目录", exact: true }).locator("option")).toHaveText(["来源分卷1", "来源分卷2"]);
  await expect(page.getByText("正文后段<script>literal</script>", { exact: true })).toBeAttached();
  await page.locator(".novel-illustration").scrollIntoViewIfNeeded();
  await expect(page.getByRole("alert")).toContainText("插图暂时无法读取");
  simulation.brokenImages.delete(chapterOneSessionId + ":0");
  await page.getByRole("button", { name: "重新读取插图", exact: true }).click();
  const image = page.getByRole("img", { name: "原书插图", exact: true });
  await expect(image).toHaveJSProperty("naturalWidth", 480);
  await expect(image).toHaveAttribute("src", new RegExp(chapterOneSessionId + "/page/0$"));
  await page.getByRole("combobox", { name: "小说章节目录", exact: true }).selectOption({ label: "到家之后" });
  await expect(page.getByRole("heading", { name: "到家之后", exact: true })).toBeInViewport();
  await page.getByRole("button", { name: "下一话 / 卷", exact: true }).click();
  await expect(page).toHaveURL(/#\/viewer\/engine\/epub2/);
  await expect(page.getByRole("combobox", { name: "作品章节目录", exact: true })).toHaveValue("1");
  await expect.poll(() => simulation.closed).toContain(chapterOneSessionId);
});

test("same-named volumes show their saved order and next volume opens the right file", async ({ page }) => {
  const first = { id: "same-name-first", path: `${directory}\\Z-volume.epub`, order: 1 };
  const second = { id: "same-name-second", path: `${directory}\\A-volume.epub`, order: 2 };
  const mediaId = "same-name-work";
  const volumes = [second, first];
  await seedTasks(page, [], volumes.map(({ id, path }) => ({ ...engineTask(id, [path]), mediaId, resourceId: id, protocol: "http" })));
  await page.addInitScript(({ volumes, mediaId }) => {
    localStorage.setItem("acgn-hub.resources.v1", JSON.stringify(volumes.map(({ id, order }) => ({
      id, mediaId, sourceId: "wenku8:test", sourceItemId: "73", title: "海岛篇", protocol: "http", format: "EPUB",
      targetUrl: `https://fixture.example.test/${id}.epub`, createdAt: "2026-12-02",
      metadata: { seriesTitle: "岛上故事", volumeTitle: "海岛篇", volumeOrder: order },
    }))));
  }, { volumes, mediaId });
  const viewer = await simulateViewer(page);
  viewer.prepare = async (request) => ({ sessionId: request.path === first.path ? chapterOneSessionId : chapterTwoSessionId,
    kind: "text", title: "岛上故事", sizeBytes: 100, modifiedAt, contentSha256, text: "第一章 正文\n固定测试正文。" });
  await page.goto(`/#/viewer/engine/${first.id}`);
  const units = page.getByRole("combobox", { name: "作品章节目录", exact: true });
  await expect(units.locator("option")).toHaveText(["海岛篇 · 第 1 卷", "海岛篇 · 第 2 卷"]);
  await expect(units).toHaveValue("0");
  await page.getByRole("button", { name: "下一话 / 卷", exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`#/viewer/engine/${second.id}`));
  await expect(units).toHaveValue("1");
  await expect.poll(() => viewer.prepared.map(({ path }) => path)).toEqual([first.path, second.path]);
});

test("legacy TXT downloads continue within the resource's source edition of the same work", async ({ page }) => {
  test.skip(process.env.E2E_PREVIEW === "1", "The native viewer boundary uses development modules.");
  const mediaId = "bangumi:999443";
  const seriesTitle = "灯塔的故事";
  const sourceA = "lnovel:https://lighthouse-a.fixture.test";
  const sourceB = "lnovel:https://lighthouse-b.fixture.test";
  const volumes = [
    { sourceId: sourceA, number: 1, marker: "甲目录第一卷", chapter: "第二章 港灯" },
    { sourceId: sourceB, number: 2, marker: "乙目录第二卷", chapter: "第二章 山风" },
    { sourceId: sourceA, number: 3, marker: "甲目录第三卷", chapter: "第二章 出航" },
  ];
  const resources: ResourceItem[] = volumes.map(({ sourceId, number }) => ({
    id: `${sourceId}:73:${number}`, sourceId, sourceItemId: "73", mediaId,
    title: `${seriesTitle} · 第${number}卷`, protocol: "http", format: "TXT",
    targetUrl: `${sourceId.slice("lnovel:".length)}/api/bili/novel/73/vol/${number}`, volume: number,
    metadata: { seriesTitle, volumeTitle: `第${number}卷` }, createdAt: modifiedAt,
  }));
  const tasks = volumes.map(({ number, marker }, index) => localTask(`legacy-source-volume-${number}`, "novel", `${marker}.txt`, {
    reading: { mediaId, resourceId: resources[index].id, seriesTitle, unitTitle: `第${number}卷`, unitNumber: number },
  }));
  const [first, other, next] = tasks;
  const otherOwner = { ...resources[1], mediaId: "bangumi:999444", sourceId: sourceA };
  await seedTasks(page, tasks);
  await page.addInitScript((items) => localStorage.setItem("acgn-hub.resources.v1", JSON.stringify(items)), [otherOwner, ...resources]);
  const native = await simulateViewer(page);
  const sessions = new Map(tasks.map((task, index) => {
    const { marker, chapter } = volumes[index];
    const text = ["第一章 开篇", `${marker}的正文。`.repeat(350), chapter, "清晨的浪声涌向岸边。".repeat(350)].join("\n\n");
    const session: LocalViewerSession = { sessionId: [novelSessionId, chapterOneSessionId, chapterTwoSessionId][index],
      kind: "text", title: task.title, sizeBytes: Buffer.byteLength(text), modifiedAt, contentSha256: contentHash(text), text };
    native.readable.set(task.outputPath, session);
    return [task.outputPath, session] as const;
  }));
  native.prepare = async ({ path }) => {
    const session = sessions.get(path);
    if (!session) throw new Error(`Unexpected TXT output: ${path}`);
    return session;
  };

  await page.goto("/#/downloads");
  const open = (task: LocalDownloadTask) => localRow(page, task.title).getByRole("button", { name: "阅读小说", exact: true }).click();
  const back = page.getByRole("link", { name: "← 返回下载", exact: true });
  const units = page.getByRole("combobox", { name: "作品章节目录", exact: true });
  const chapters = page.getByRole("combobox", { name: "小说章节目录", exact: true });
  const nextVolume = page.getByRole("button", { name: "下一话 / 卷", exact: true });
  const body = page.getByRole("article", { name: "小说正文", exact: true });
  await open(first);
  await expect(body).toContainText(volumes[0].marker);
  await expect(units.locator("option")).toHaveText(["第1卷", "第3卷"]);
  await chapters.selectOption({ label: volumes[0].chapter });
  await expect(page.getByRole("heading", { name: volumes[0].chapter, exact: true })).toBeInViewport();
  await nextVolume.click();
  await expect(page).toHaveURL(new RegExp(`#/viewer/local/${next.id}$`));
  await expect(body).toContainText(volumes[2].marker);

  await back.click();
  await open(other);
  await expect(page).toHaveURL(new RegExp(`#/viewer/local/${other.id}$`));
  await expect(body).toContainText(volumes[1].marker);
  await expect(units.locator("option")).toHaveText(["第2卷"]);
  await expect(nextVolume).toBeDisabled();
  await expect(chapters.locator("option:checked")).toHaveText("第一章 开篇");
  await chapters.selectOption({ label: volumes[1].chapter });
  await expect(page.getByRole("heading", { name: volumes[1].chapter, exact: true })).toBeInViewport();

  for (const [index, task] of [first, other].entries()) {
    await back.click();
    await open(task);
    await expect(chapters.locator("option:checked")).toHaveText(volumes[index].chapter);
  }
  expect(native.prepared.map(({ path }) => path)).toEqual([first, next, other, first, other].map(({ outputPath }) => outputPath));
  const stored = await page.evaluate(() => JSON.parse(localStorage.getItem("acgn-hub.local-download-tasks.v1") ?? "[]"));
  expect(stored).toEqual(tasks);
});

async function expectComicPage(page: Page, number: number, width = 480, sessionId = comicSessionId, title = "固定漫画 - 第01话"): Promise<void> {
  const image = page.getByRole("img", { name: `${title}，第 ${number} 页`, exact: true });
  await expect(image).toHaveAttribute("src", `${new URL(page.url()).origin}/__e2e-local-viewer/${sessionId}/page/${number - 1}`);
  await expect(image).toBeVisible();
  await expect(image).toHaveJSProperty("complete", true);
  await expect(image).toHaveJSProperty("naturalWidth", width);
  await expect(page.getByRole("spinbutton", { name: "跳转页码" })).toHaveValue(String(number));
}

async function chooseSinglePageMode(page: Page): Promise<void> {
  const mode = page.getByRole("button", { name: "单页翻页", exact: true });
  await mode.click();
  await expect(mode).toHaveAttribute("aria-pressed", "true");
}

async function waitDownloadReady(page: Page): Promise<void> {
  // Route-leave closes the session before the lazy Downloads module finishes
  // loading. Wait for rendered task rows before teardown disposes responses.
  await expect(page).toHaveURL(/#\/downloads$/);
  await expect(page.getByRole("heading", { name: "下载中心", exact: true })).toBeVisible();
  await expect(page.locator("article.task-row").first()).toBeVisible();
}

test("phone comic swipes distinguish vertical reading and support WebView immersive fallback", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const saved = localTask("phone-comic", "manga", "固定漫画 - 第01话.cbz");
  await simulateViewer(page);
  await seedTasks(page, [saved]);
  await page.goto("/#/viewer/local/phone-comic");
  await chooseSinglePageMode(page);
  await expectComicPage(page, 1);
  await page.evaluate(() => { Object.defineProperty(HTMLElement.prototype, "requestFullscreen", { configurable: true, value: undefined }); });
  await page.getByRole("button", { name: "全屏观看", exact: true }).click();
  await expect(page.locator(".viewer-surface")).toHaveClass(/is-immersive/);
  await expect(page.getByRole("button", { name: "退出全屏", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "下一页 →", exact: true })).toBeInViewport();
  const stage = page.locator('[aria-label="漫画阅读区域"]');
  const swipe = async (x: number, y: number) => stage.evaluate((element, delta) => {
    const rect = element.getBoundingClientRect();
    const origin = { identifier: 1, target: element, clientX: rect.x + rect.width / 2, clientY: rect.y + rect.height / 2 };
    const start = new Touch(origin);
    element.dispatchEvent(new TouchEvent("touchstart", { touches: [start], changedTouches: [start], bubbles: true }));
    const end = new Touch({ ...origin, clientX: origin.clientX + delta.x, clientY: origin.clientY + delta.y });
    element.dispatchEvent(new TouchEvent("touchend", { touches: [], changedTouches: [end], bubbles: true }));
  }, { x, y });
  await swipe(-15, -100);
  await expectComicPage(page, 1);
  await swipe(-100, 10);
  await expectComicPage(page, 2);
  await swipe(100, -5);
  await expectComicPage(page, 1);
  await page.setViewportSize({ width: 844, height: 390 });
  await expect(page.getByRole("button", { name: "退出全屏", exact: true })).toBeInViewport();
  await expect(page.getByRole("button", { name: "下一页 →", exact: true })).toBeInViewport();
  const stageBounds = await stage.boundingBox();
  expect(stageBounds!.height).toBeGreaterThan(80);
  await page.getByRole("button", { name: "退出全屏", exact: true }).click();
  await expect(page.locator(".viewer-surface")).not.toHaveClass(/is-immersive/);
  await expect(page.getByRole("navigation", { name: "手机主导航", exact: true })).toBeVisible();
});

test("completed CBZ opens inside the app, turns pages and restores the last successfully read page", async ({ page }) => {
  const saved = localTask("comic-completed", "manga", "固定漫画 - 第01话.cbz");
  const simulation = await simulateViewer(page);
  await seedTasks(page, [saved]);
  await page.goto("/#/downloads");
  await localRow(page, saved.title).getByRole("button", { name: "阅读漫画", exact: true }).click();
  await expect(page).toHaveURL(/#\/viewer\/local\/comic-completed$/);
  await chooseSinglePageMode(page);
  await expectComicPage(page, 1);
  await expect(page.getByRole("button", { name: "← 上一页", exact: true })).toBeDisabled();
  await page.getByRole("button", { name: "下一页 →", exact: true }).click();
  await expectComicPage(page, 2);
  await page.getByRole("spinbutton", { name: "跳转页码" }).fill("3");
  await page.getByRole("button", { name: "跳转", exact: true }).click();
  await expectComicPage(page, 3);
  await expect(page.getByRole("button", { name: "下一页 →", exact: true })).toBeDisabled();
  await page.locator('[aria-label="漫画阅读区域"]').focus();
  await page.keyboard.press("Home");
  await expectComicPage(page, 1);
  await page.keyboard.press("ArrowRight");
  await expectComicPage(page, 2);
  await page.getByRole("link", { name: "← 返回下载", exact: true }).click();
  await waitDownloadReady(page);
  await expect.poll(() => simulation.closed).toEqual([comicSessionId]);
  await localRow(page, saved.title).getByRole("button", { name: "阅读漫画", exact: true }).click();
  await chooseSinglePageMode(page);
  await expectComicPage(page, 2);
  expect(simulation.prepared).toEqual([{ path: saved.outputPath, allowedRoot: directory }, { path: saved.outputPath, allowedRoot: directory }]);
  expect(simulation.opened).toEqual([]);
});

test("home continues the last comic page and hides a missing output", async ({ page }) => {
  const saved = localTask("home-reading", "manga", "纸城 - 第01话.cbz");
  const simulation = await simulateViewer(page);
  simulation.readable.set(saved.outputPath, comicSession());
  await seedTasks(page, [saved]);
  await page.goto("/#/viewer/local/home-reading");
  await chooseSinglePageMode(page);
  await expectComicPage(page, 1);
  await page.getByRole("button", { name: "下一页 →", exact: true }).click();
  await expectComicPage(page, 2);
  await page.getByRole("link", { name: "← 返回下载", exact: true }).click();
  await page.getByRole("navigation", { name: "主导航" }).getByRole("link", { name: "发现", exact: true }).click();
  const shelf = page.getByRole("region", { name: "继续阅读", exact: true });
  await shelf.getByRole("link", { name: "继续阅读 纸城 - 第01话，第 2 页", exact: true }).click();
  await expect(page).toHaveURL(/#\/viewer\/local\/home-reading\?resume=/);
  await expectComicPage(page, 2);
  await expect(page.getByRole("button", { name: "系统程序打开 ↗", exact: true })).toBeEnabled();

  simulation.readable.clear();
  await page.getByRole("link", { name: "← 返回下载", exact: true }).click();
  await page.getByRole("navigation", { name: "主导航" }).getByRole("link", { name: "发现", exact: true }).click();
  await expect(page).toHaveURL(/#\/$/);
  await expect(shelf).toHaveCount(0);
  expect(simulation.prepared).toHaveLength(2);
});

test("offline work headings use the chosen name without a library entry or renamed files", async ({ page }) => {
  const subjectId = 999041;
  const mediaId = `bangumi:${subjectId}`;
  const original = "纸灯原译";
  const preferred = "纸灯记";
  const unit = "第01话";
  const filename = `${original} - ${unit}.cbz`;
  const saved = localTask("offline-preferred-title", "manga", filename, {
    reading: { mediaId, seriesTitle: original, unitTitle: unit, unitNumber: 1 },
  });
  const simulation = await simulateViewer(page);
  simulation.prepare = async () => ({ ...comicSession(), title: filename });
  simulation.readable.set(saved.outputPath, comicSession());
  await seedTasks(page, [saved]);
  await page.route(`https://api.bgm.tv/v0/subjects/${subjectId}`, (route) => route.fulfill({ json: {
    id: subjectId, type: 1, name: "紙灯の記録", name_cn: original, platform: "漫画",
  } }));
  await page.goto(`/#/media/${encodeURIComponent(mediaId)}`);
  await expect(page.getByRole("heading", { name: original, exact: true, level: 1 })).toBeVisible();
  await page.getByRole("button", { name: "选择显示名称", exact: true }).click();
  await page.getByLabel("偏好的名称", { exact: true }).fill(preferred);
  await page.getByRole("button", { name: "保存显示名称", exact: true }).click();
  await expect(page.getByRole("heading", { name: preferred, exact: true, level: 1 })).toBeVisible();

  const navigation = page.getByRole("navigation", { name: "主导航" });
  await navigation.getByRole("link", { name: "下载", exact: true }).click();
  const series = page.getByRole("region", { name: "按作品观看", exact: true });
  await expect(series.getByRole("heading", { name: preferred, exact: true })).toBeVisible();
  await expect(localRow(page, saved.title)).toBeVisible();
  await series.getByRole("link", { name: "开始阅读", exact: true }).click();
  const readingOrder = page.getByRole("navigation", { name: "作品阅读顺序" });
  await expect(readingOrder.getByText(preferred, { exact: true })).toBeVisible();
  await expect(readingOrder.getByRole("combobox", { name: "作品章节目录" }).locator("option:checked")).toHaveText(unit);
  await expect(page.getByRole("heading", { name: filename, exact: true, level: 1 })).toBeVisible();
  await chooseSinglePageMode(page);
  await expectComicPage(page, 1, 480, comicSessionId, filename);
  await page.getByRole("button", { name: "下一页 →", exact: true }).click();
  await expectComicPage(page, 2, 480, comicSessionId, filename);

  await page.getByRole("link", { name: "← 返回下载", exact: true }).click();
  await navigation.getByRole("link", { name: "发现", exact: true }).click();
  const shelf = page.getByRole("region", { name: "继续阅读", exact: true });
  await shelf.getByRole("link", { name: `继续阅读 ${preferred}，${unit} · 第 2 页`, exact: true }).click();
  await expectComicPage(page, 2, 480, comicSessionId, filename);
  expect(simulation.prepared).toEqual(Array(2).fill({ path: saved.outputPath, allowedRoot: directory }));
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem("acgn-hub.media-library.v1") ?? "[]"))).toEqual([]);
});

test("opening a reassigned comic ignores the previous owner's progress and keeps unverified legacy data", async ({ page }) => {
  const task = localTask("new-same-file-owner", "manga", "共用输出 - 第01话.cbz");
  const previousId = "removed-same-file-owner";
  const native = await simulateViewer(page);
  const opened = comicSession();
  const legacyKey = "acgn-hub.viewer-progress.v1:" + JSON.stringify([task.outputPath, opened.kind, opened.sizeBytes, opened.modifiedAt, "local", task.id]);
  const previousOwnerKey = ownedProgressKey(task.outputPath, opened, "local", previousId);
  const newOwnerKey = localTaskProgressKey(task, opened);
  await seedTasks(page, [task]);
  await page.addInitScript(({ path, previousId, previousOwnerKey, legacyKey, sizeBytes, modifiedAt, contentSha256 }) => {
    localStorage.setItem("acgn-hub.viewer-comic-mode.v1", "single");
    localStorage.setItem(legacyKey, "2");
    localStorage.setItem(previousOwnerKey, "2");
    localStorage.setItem("acgn-hub.recent-reading.v1", JSON.stringify([{
      collection: "local", id: previousId, path, kind: "comic", sizeBytes, modifiedAt, contentSha256, readAt: 1,
    }]));
  }, { path: task.outputPath, previousId, previousOwnerKey, legacyKey, sizeBytes: opened.sizeBytes, modifiedAt: opened.modifiedAt, contentSha256: opened.contentSha256 });

  await page.goto(`/#/viewer/local/${task.id}`);
  await expectComicPage(page, 1);
  await page.getByRole("button", { name: "下一页 →", exact: true }).click();
  await expectComicPage(page, 2);
  await expect.poll(() => page.evaluate((keys) => keys.map((key) => localStorage.getItem(key)), [legacyKey, previousOwnerKey, newOwnerKey]))
    .toEqual(["2", "2", "1"]);
  expect(native.prepared.map(({ path }) => path)).toEqual([task.outputPath]);
  await page.reload();
  await expectComicPage(page, 2);
});

test("home rejects a replaced comic with the same size and modification time and opens the replacement at page one", async ({ page }) => {
  const saved = localTask("home-replaced-comic", "manga", "旧纸城 - 第01话.cbz");
  const original = comicSession();
  const replaced = { ...comicSession(chapterOneSessionId), contentSha256: "b".repeat(64) };
  const reopened = { ...replaced, sessionId: chapterTwoSessionId };
  const originalProgressKey = localTaskProgressKey(saved, original);
  const replacedProgressKey = localTaskProgressKey(saved, replaced);
  const simulation = await simulateViewer(page);
  simulation.readable.set(saved.outputPath, original);
  await seedTasks(page, [saved]);
  await page.goto("/#/viewer/local/home-replaced-comic");
  await chooseSinglePageMode(page);
  await expectComicPage(page, 1);
  await page.getByRole("button", { name: "下一页 →", exact: true }).click();
  await expectComicPage(page, 2);
  await page.getByRole("link", { name: "← 返回下载", exact: true }).click();
  const navigation = page.getByRole("navigation", { name: "主导航" });
  await navigation.getByRole("link", { name: "发现", exact: true }).click();
  const shelf = page.getByRole("region", { name: "继续阅读", exact: true });
  const resume = shelf.getByRole("link", { name: "继续阅读 旧纸城 - 第01话，第 2 页", exact: true });
  await expect(resume).toBeVisible();

  simulation.prepare = async () => replaced;
  await resume.click();
  const failure = page.getByRole("alert").filter({ hasText: "文件已变更，请返回首页重新核对续读记录。" });
  await expect(failure).toBeVisible();
  await expect(page.getByRole("button", { name: "系统程序打开 ↗", exact: true })).toHaveCount(0);
  await expect(page.getByRole("spinbutton", { name: "跳转页码" })).toHaveCount(0);
  await expect.poll(() => simulation.closed).toEqual([original.sessionId, replaced.sessionId]);
  expect(simulation.images.filter(({ sessionId }) => sessionId === replaced.sessionId)).toEqual([]);
  expect(await page.evaluate((keys) => keys.map((key) => localStorage.getItem(key)), [originalProgressKey, replacedProgressKey]))
    .toEqual(["1", null]);

  simulation.readable.set(saved.outputPath, replaced);
  const previousChecks = simulation.contentChecked.length;
  await failure.getByRole("link", { name: "返回首页", exact: true }).click();
  await expect(page).toHaveURL(/#\/$/);
  await expect.poll(() => simulation.contentChecked.slice(previousChecks)).toContainEqual([saved.outputPath]);
  await expect(shelf).toHaveCount(0);

  simulation.prepare = async () => reopened;
  await page.goto("/#/downloads");
  await localRow(page, saved.title).getByRole("button", { name: "阅读漫画", exact: true }).click();
  await expect(page).toHaveURL(/#\/viewer\/local\/home-replaced-comic$/);
  await expectComicPage(page, 1, 480, reopened.sessionId);
  expect(simulation.prepared).toEqual(Array(3).fill({ path: saved.outputPath, allowedRoot: directory }));
});

test("home keeps a novel's progress when native preparation rejects a changing file", async ({ page }) => {
  const saved = localTask("home-prepare-retry", "novel", "长路物语.txt");
  const text = "原始正文，长路通向海岸。".repeat(800);
  const original: LocalViewerSession = { sessionId: novelSessionId, kind: "text", title: saved.title,
    sizeBytes: Buffer.byteLength(text), modifiedAt, contentSha256: contentHash(text), text };
  const changed = { ...original, sizeBytes: original.sizeBytes + 10 };
  const originalKey = localTaskProgressKey(saved, original);
  const changedKey = localTaskProgressKey(saved, changed);
  const nativeChange = "本地文件在打开时发生变化，请重新打开";
  const simulation = await simulateViewer(page);
  simulation.readable.set(saved.outputPath, original);
  await seedTasks(page, [saved]);
  await page.addInitScript((key) => localStorage.setItem(key, "0.55"), originalKey);
  await page.goto("/#/");
  const resume = page.getByRole("link", { name: `继续阅读 ${saved.title}，已读 55%`, exact: true });
  await expect(resume).toBeVisible();

  simulation.readable.set(saved.outputPath, changed);
  simulation.prepare = async () => { throw nativeChange; };
  await resume.click();
  const failure = page.getByRole("alert");
  const body = page.getByRole("article", { name: "小说正文", exact: true });
  await expect(failure.getByText(nativeChange, { exact: true })).toBeVisible();
  await expect(body).toHaveCount(0);
  expect(simulation.closed).toEqual([]);
  expect(await page.evaluate((keys) => keys.map((key) => localStorage.getItem(key)), [originalKey, changedKey]))
    .toEqual(["0.55", null]);

  simulation.readable.set(saved.outputPath, original);
  simulation.prepare = async () => original;
  await failure.getByRole("button", { name: "重新尝试", exact: true }).click();
  await expect(body).toContainText("原始正文");
  await expect.poll(() => body.evaluate((element) => element.scrollTop / (element.scrollHeight - element.clientHeight)))
    .toBeCloseTo(0.55, 2);
  expect(simulation.prepared).toEqual(Array(2).fill({ path: saved.outputPath, allowedRoot: directory }));
});

test("home restores a novel's own chapter when the original bytes return after a same-size replacement", async ({ page }) => {
  const saved = localTask("home-restored-novel", "novel", "纸窗物语.txt");
  const originalChapter = "第二章 夜航";
  const replacementChapter = "第三章 晴湾";
  const originalBody = ["第一章 长夜", "初版正文，记下窗外的星光。".repeat(150), originalChapter,
    "船帆消失在夜色里。".repeat(150), "第三章 靠岸", "港口渐渐亮起灯火。".repeat(150)].join("\n\n");
  const replacementBody = ["第一章 晨风", "新版正文，记下山谷的风声。".repeat(150), "第二章 越岭",
    "山路转过峡谷。".repeat(150), replacementChapter, "海湾映着晴空。".repeat(200)].join("\n\n");
  const sizeBytes = Math.max(Buffer.byteLength(originalBody), Buffer.byteLength(replacementBody));
  const originalText = originalBody + "\n".repeat(sizeBytes - Buffer.byteLength(originalBody));
  const replacementText = replacementBody + "\n".repeat(sizeBytes - Buffer.byteLength(replacementBody));
  const original: LocalViewerSession = { sessionId: novelSessionId, kind: "text", title: saved.title,
    sizeBytes, modifiedAt, contentSha256: contentHash(originalText), text: originalText };
  const replacement: LocalViewerSession = { ...original, sessionId: chapterOneSessionId,
    contentSha256: contentHash(replacementText), text: replacementText };
  const simulation = await simulateViewer(page);
  simulation.prepare = async () => original;
  simulation.readable.set(saved.outputPath, original);
  await seedTasks(page, [saved]);
  await page.goto("/#/downloads");

  const open = localRow(page, saved.title).getByRole("button", { name: "阅读小说", exact: true });
  const navigation = page.getByRole("navigation", { name: "主导航" });
  const discover = navigation.getByRole("link", { name: "发现", exact: true });
  const back = page.getByRole("link", { name: "← 返回下载", exact: true });
  const contents = page.getByRole("combobox", { name: "小说章节目录", exact: true });
  const body = page.getByRole("article", { name: "小说正文", exact: true });
  const shelf = page.getByRole("region", { name: "继续阅读", exact: true });
  const resumeOriginal = shelf.getByRole("link", { name: `继续阅读 ${saved.title}，${originalChapter}`, exact: true });
  const resumeReplacement = shelf.getByRole("link", { name: `继续阅读 ${saved.title}，${replacementChapter}`, exact: true });

  await open.click();
  await expect(body).toContainText("初版正文");
  await contents.selectOption({ label: originalChapter });
  await expect.poll(() => body.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
  const originalScroll = await body.evaluate((element) => element.scrollTop);
  await back.click();
  await discover.click();
  await expect(resumeOriginal).toBeVisible();

  simulation.prepare = async () => replacement;
  simulation.readable.set(saved.outputPath, replacement);
  await navigation.getByRole("link", { name: "下载", exact: true }).click();
  await open.click();
  await expect(contents.locator("option:checked")).toHaveText("第一章 晨风");
  await expect(body).toContainText("新版正文");
  await contents.selectOption({ label: replacementChapter });
  await expect.poll(() => body.evaluate((element) => element.scrollTop)).toBeGreaterThan(originalScroll);
  await back.click();
  await discover.click();
  await expect(resumeReplacement).toBeVisible();

  await navigation.getByRole("link", { name: "下载", exact: true }).click();
  simulation.prepare = async () => ({ ...original, sessionId: chapterTwoSessionId });
  simulation.readable.set(saved.outputPath, original);
  await discover.click();
  await expect(resumeOriginal).toBeVisible();
  await expect(resumeReplacement).toHaveCount(0);
  await resumeOriginal.click();
  await expect(body).toContainText("初版正文");
  await expect(contents.locator("option:checked")).toHaveText(originalChapter);
  await expect.poll(() => body.evaluate((element, scroll) => Math.abs(element.scrollTop - scroll), originalScroll)).toBeLessThanOrEqual(2);
});

test("completed TXT is rendered as plain text and preserves an internal reading experience", async ({ page }) => {
  const saved = localTask("novel-completed", "novel", "固定轻小说 - 第一卷.txt");
  const text = "第一章\n<script>window.__viewerInjected = true</script>\n<img src=x onerror=window.__viewerInjected=true>\n这是下载完成的正文。";
  const simulation = await simulateViewer(page);
  simulation.prepare = async () => ({ sessionId: novelSessionId, kind: "text", title: saved.title, sizeBytes: 320, modifiedAt, contentSha256: contentHash(text), text });
  await seedTasks(page, [saved]);
  await page.goto("/#/downloads");
  await localRow(page, saved.title).getByRole("button", { name: "阅读小说", exact: true }).click();
  const body = page.getByRole("article", { name: "小说正文", exact: true });
  await expect(body).toContainText("第一章");
  await expect(body).toContainText("<script>window.__viewerInjected = true</script>");
  await expect(body).toContainText("<img src=x onerror=window.__viewerInjected=true>");
  await expect(body.locator("script,img")).toHaveCount(0);
  expect(await page.evaluate(() => (window as unknown as { __viewerInjected?: boolean }).__viewerInjected)).toBeUndefined();
  await page.getByRole("button", { name: "放大字号", exact: true }).click();
  await expect(body).toHaveCSS("font-size", "20px");
  await page.locator("summary", { hasText: "阅读设置" }).click();
  await page.getByRole("combobox", { name: "小说纸色", exact: true }).selectOption("sage");
  await expect(page.locator(".viewer-surface")).toHaveClass(/paper-sage/);
  await page.getByRole("link", { name: "← 返回下载", exact: true }).click();
  await waitDownloadReady(page);
  await expect.poll(() => simulation.closed).toEqual([novelSessionId]);
});

test("multi-file engine viewing requires a registered safe file and offers system fallback", async ({ page }) => {
  const files = [directory + "\\Batch\\EP01.mkv", directory + "\\Batch\\EP02.mp4", directory + "\\Batch\\install.bat"];
  const saved = engineTask("engine-batch", files);
  const simulation = await simulateViewer(page);
  const retrySessionId = "56789abcdef0123456789abcdef01234";
  simulation.prepare = async () => ({ sessionId: simulation.prepared.length === 1 ? videoSessionId : retrySessionId,
    kind: "video", title: "EP02.mp4", sizeBytes: 16044, modifiedAt, contentSha256 });
  await page.route(`**/__e2e-local-viewer/${videoSessionId}/video`, (route) => route.fulfill({
    status: 200, contentType: "video/mp4", body: Buffer.from("invalid MP4"), headers: { "Cache-Control": "no-store" },
  }));
  await seedTasks(page, [], [saved]);
  await page.goto("/#/downloads");
  const row = localRow(page, saved.filename!);
  const view = row.getByRole("button", { name: "应用内播放", exact: true });
  await expect(view).toBeDisabled();
  const choose = row.getByRole("combobox", { name: "选择打开文件", exact: true });
  await expect(choose.getByRole("option")).toHaveText(["先选择一个文件", "EP01.mkv", "EP02.mp4"]);
  await choose.selectOption(files[1]);
  await view.click();
  await expect(page).toHaveURL(/#\/viewer\/engine\/engine-batch\?file=/);
  await expect(page.locator('[aria-label="本地视频区域"] video')).toHaveAttribute("controls", "");
  await expect(page.locator("video")).toHaveAttribute("src", new URL(`/__e2e-local-viewer/${videoSessionId}/video`, page.url()).href);
  const alert = page.getByRole("alert");
  await expect(alert).toContainText("无法读取或解码此文件");
  expect(await page.locator("video").evaluate((element: HTMLVideoElement) => element.error?.code)).toBeTruthy();
  await page.locator("video").dispatchEvent("loadedmetadata");
  await expect(alert).toContainText("无法读取或解码此文件");
  await page.getByRole("button", { name: "使用系统播放器", exact: true }).click();
  expect(simulation.opened).toEqual([{ path: files[1], allowedRoot: directory, preferSystem: true }]);
  await page.getByRole("button", { name: "重新读取", exact: true }).click();
  await expect(page.locator("video")).toHaveAttribute("data-viewer-session", retrySessionId);
  await expect.poll(() => page.locator("video").evaluate((element: HTMLVideoElement) => element.readyState)).toBeGreaterThanOrEqual(1);
  await expect(alert).toHaveCount(0);
  await page.getByRole("link", { name: "← 返回下载", exact: true }).click();
  await waitDownloadReady(page);
  await expect.poll(() => simulation.closed).toEqual([videoSessionId, retrySessionId]);
  for (const invalid of ["D:\\Secrets\\private.mp4", files[2], directory + "\\Batch\\not-registered.mp4"]) {
    await page.evaluate((file) => { location.hash = "/viewer/engine/engine-batch?file=" + encodeURIComponent(file); }, invalid);
    await expect(page.getByRole("heading", { name: "暂时无法打开", exact: true })).toBeVisible();
    await expect(page.getByRole("alert")).toContainText("选择一个已完成的文件");
    await expect(page.locator("video")).toHaveCount(0);
  }
  expect(simulation.prepared).toEqual(Array(2).fill({ path: files[1], allowedRoot: directory }));
});

test("a different download task cannot inherit video progress even when it opens the same path and bytes", async ({ page }) => {
  const path = `${directory}\\共享视频.mp4`;
  const previous = engineTask("previous-video-owner", [path]);
  const current = engineTask("current-video-owner", [path]);
  const opened: LocalViewerSession = { sessionId: videoSessionId, kind: "video", title: "共享视频.mp4",
    sizeBytes: 16044, modifiedAt, contentSha256 };
  const simulation = await simulateViewer(page);
  simulation.prepare = async () => ({ ...opened, sessionId: simulation.prepared.length === 1 ? videoSessionId : chapterTwoSessionId });
  const previousKey = ownedProgressKey(path, opened, "engine", previous.id);
  await seedTasks(page, [], [previous, current]);
  await page.addInitScript((key) => localStorage.setItem(key, "0.55"), previousKey);

  await page.goto(`/#/viewer/engine/${previous.id}`);
  const video = page.locator("video");
  await expect.poll(() => video.evaluate((element: HTMLVideoElement) => element.currentTime)).toBeCloseTo(0.55, 2);

  await page.evaluate((id) => { location.hash = `/viewer/engine/${id}`; }, current.id);
  await expect(video).toHaveAttribute("data-viewer-session", chapterTwoSessionId);
  await expect.poll(() => video.evaluate((element: HTMLVideoElement) => element.readyState)).toBeGreaterThanOrEqual(1);
  await expect(video).toHaveJSProperty("currentTime", 0);
  expect(await page.evaluate((key) => localStorage.getItem(key), previousKey)).toBe("0.55");
});

test("leaving an idle video tab keeps the newer playback position saved by another tab", async ({ page, context, baseURL }) => {
  const path = `${directory}\\双窗口视频.mp4`;
  const saved = engineTask("shared-video-position", [path]);
  const opened: LocalViewerSession = { sessionId: videoSessionId, kind: "video", title: "双窗口视频.mp4",
    sizeBytes: 16044, modifiedAt, contentSha256 };
  const key = ownedProgressKey(path, opened, "engine", saved.id);
  const location = `/#/viewer/engine/${saved.id}`;
  const second = await context.newPage();
  const currentTime = (reader: Page) => reader.locator("video").evaluate((video: HTMLVideoElement) => video.currentTime);
  const back = (reader: Page) => reader.getByRole("link", { name: "← 返回下载", exact: true });
  const storedPosition = () => page.evaluate((progressKey) => Number(localStorage.getItem(progressKey)), key);

  try {
    await second.route("**/*", (route) => new URL(route.request().url()).origin === new URL(baseURL!).origin ? route.continue() : route.abort());
    const olderReader = await simulateViewer(page);
    const newerReader = await simulateViewer(second);
    olderReader.prepare = async () => opened;
    newerReader.prepare = async () => ({ ...opened, sessionId: chapterTwoSessionId });
    await seedTasks(page, [], [saved]);
    await seedTasks(second, [], [saved]);
    await page.addInitScript((progressKey) => localStorage.setItem(progressKey, "0.2"), key);
    await page.goto(location);
    await second.goto(location);
    await expect.poll(() => currentTime(page)).toBeCloseTo(0.2, 2);
    await expect.poll(() => currentTime(second)).toBeCloseTo(0.2, 2);

    await second.locator("video").evaluate((video: HTMLVideoElement) => { video.currentTime = 0.75; });
    await expect.poll(() => currentTime(second)).toBeCloseTo(0.75, 2);
    await back(second).click();
    await expect.poll(storedPosition).toBeCloseTo(0.75, 2);
    await expect.poll(() => currentTime(page)).toBeCloseTo(0.2, 2);

    await back(page).click();
    await expect.poll(() => olderReader.closed).toContain(videoSessionId);
    expect(await storedPosition()).toBeCloseTo(0.75, 2);
  } finally {
    await second.close();
  }
});

test("old same-path completed history cannot enter the reader or prepare a native session", async ({ page }) => {
  const previous = localTask("comic-old", "manga", "固定漫画 - 第01话.cbz", { title: "旧漫画成品", cleanupPaths: undefined });
  const current = { ...previous, id: "comic-current", title: "当前漫画成品", cleanupPaths: [{ path: previous.outputPath, allowedRoot: directory }], createdAt: "2026-10-31T01:00:00Z" };
  const simulation = await simulateViewer(page);
  await seedTasks(page, [previous, current]);
  await page.goto("/#/downloads");
  await expect(localRow(page, previous.title).getByRole("button", { name: "阅读漫画", exact: true })).toBeDisabled();
  await page.evaluate(() => { location.hash = "/viewer/local/comic-old"; });
  await expect(page.getByRole("alert")).toContainText("此任务已不再拥有该成品");
  expect(simulation.prepared).toEqual([]);
  await page.getByRole("link", { name: "回到下载中心", exact: true }).click();
  await waitDownloadReady(page);
  await localRow(page, current.title).getByRole("button", { name: "阅读漫画", exact: true }).click();
  await chooseSinglePageMode(page);
  await expectComicPage(page, 1);
  expect(simulation.prepared).toEqual([{ path: current.outputPath, allowedRoot: directory }]);
});

test("a native preparation failure is visible and retry opens the same registered output", async ({ page }) => {
  const saved = localTask("prepare-retry", "manga", "固定漫画 - 第01话.cbz");
  const simulation = await simulateViewer(page);
  let attempts = 0;
  simulation.prepare = async () => {
    if (++attempts === 1) throw new Error("固定样本：压缩包暂时被其它程序占用");
    return comicSession();
  };
  await seedTasks(page, [saved]);
  await page.goto("/#/viewer/local/prepare-retry");
  await expect(page.getByRole("alert")).toContainText("固定样本：压缩包暂时被其它程序占用");
  await page.getByRole("button", { name: "重新尝试", exact: true }).click();
  await chooseSinglePageMode(page);
  await expectComicPage(page, 1);
  expect(simulation.prepared).toEqual([{ path: saved.outputPath, allowedRoot: directory }, { path: saved.outputPath, allowedRoot: directory }]);
  await page.getByRole("link", { name: "← 返回下载", exact: true }).click();
  await waitDownloadReady(page);
  await expect.poll(() => simulation.closed).toEqual([comicSessionId]);
});

test("a damaged page can be retried without advancing saved reading progress", async ({ page }) => {
  const saved = localTask("page-retry", "manga", "固定漫画 - 第01话.cbz");
  const simulation = await simulateViewer(page);
  simulation.brokenImages.add(comicSessionId + ":1");
  await seedTasks(page, [saved]);
  await page.goto("/#/viewer/local/page-retry");
  await chooseSinglePageMode(page);
  await expectComicPage(page, 1);
  await page.getByRole("button", { name: "下一页 →", exact: true }).click();
  await expect(page.getByRole("alert")).toContainText("第 2 页读取失败");
  const stored = await page.evaluate(() => Object.keys(localStorage).filter((key) => key.startsWith("acgn-hub.viewer-progress.v2:")).map((key) => localStorage.getItem(key)));
  expect(stored).toEqual(["0"]);
  simulation.brokenImages.clear();
  await page.getByRole("button", { name: "重试这一页", exact: true }).click();
  await expectComicPage(page, 2);
  expect(simulation.prepared).toHaveLength(1);
  await page.getByRole("link", { name: "← 返回下载", exact: true }).click();
  await waitDownloadReady(page);
  await expect.poll(() => simulation.closed).toEqual([comicSessionId]);
});

test("a late preparation result is closed after rapid route changes and never replaces the current reader", async ({ page }) => {
  const slow = localTask("slow-comic", "manga", "固定漫画 - 第01话.cbz");
  const novel = localTask("current-novel", "novel", "当前轻小说.txt");
  const simulation = await simulateViewer(page);
  let release!: () => void;
  const pending = new Promise<void>((resolve) => { release = resolve; });
  simulation.prepare = async (request) => {
    if (request.path === slow.outputPath) { await pending; return comicSession(); }
    return { sessionId: novelSessionId, kind: "text", title: novel.title, sizeBytes: 12, modifiedAt, contentSha256, text: "当前轻小说正文" };
  };
  await seedTasks(page, [slow, novel]);
  await page.goto("/#/viewer/local/slow-comic");
  await expect.poll(() => simulation.prepared.length).toBe(1);
  try {
    await page.evaluate(() => { location.hash = "/viewer/local/current-novel"; });
    await expect(page.getByRole("article", { name: "小说正文", exact: true })).toHaveText("当前轻小说正文");
  } finally { release(); }
  await expect.poll(() => simulation.closed).toContain(comicSessionId);
  await expect(page.getByRole("heading", { name: novel.title, exact: true })).toBeVisible();
  await expect(page.getByRole("img", { name: /固定漫画/ })).toHaveCount(0);
  await page.getByRole("link", { name: "← 返回下载", exact: true }).click();
  await waitDownloadReady(page);
  await expect(localRow(page, novel.title).getByRole("button", { name: "阅读小说", exact: true })).toBeEnabled();
  await expect.poll(() => [...simulation.closed].sort()).toEqual([comicSessionId, novelSessionId].sort());
});

test("fullscreen keeps mouse page controls, page jumps and exit inside the active reader", async ({ page }) => {
  const saved = localTask("fullscreen-comic", "manga", "固定漫画 - 第01话.cbz");
  await simulateViewer(page);
  await seedTasks(page, [saved]);
  await page.goto("/#/viewer/local/fullscreen-comic");
  await chooseSinglePageMode(page);
  await expectComicPage(page, 1);
  await page.getByRole("button", { name: "全屏观看", exact: true }).click();
  const fullscreen = page.locator(".viewer-surface:fullscreen");
  await expect(fullscreen).toBeVisible();
  await expect(fullscreen.getByRole("button", { name: "退出全屏", exact: true })).toBeInViewport();
  await expect(fullscreen.getByRole("button", { name: "← 上一页", exact: true })).toBeInViewport();
  await expect(fullscreen.getByRole("button", { name: "下一页 →", exact: true })).toBeInViewport();
  await expect(fullscreen.getByRole("spinbutton", { name: "跳转页码", exact: true })).toBeInViewport();
  await fullscreen.getByRole("button", { name: "全屏下一页", exact: true }).click();
  await expectComicPage(page, 2);
  await fullscreen.getByRole("spinbutton", { name: "跳转页码", exact: true }).fill("3");
  await fullscreen.getByRole("button", { name: "跳转", exact: true }).click();
  await expectComicPage(page, 3);
  await fullscreen.getByRole("button", { name: "← 上一页", exact: true }).click();
  await expectComicPage(page, 2);
  await fullscreen.getByRole("button", { name: "退出全屏", exact: true }).click();
  await expect(page.locator(":fullscreen")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "全屏观看", exact: true })).toBeVisible();
});

test("long TXT keeps late chapters selectable and follows scrolling back across chapters", async ({ page }) => {
  const saved = localTask("long-txt", "novel", "长篇.txt");
  const chapters = Array.from({ length: 240 }, (_, index) => [
    `第${index + 1}章`, ...Array.from({ length: 52 }, (_, paragraph) => `正文${paragraph}`),
  ].join("\n\n"));
  const text = chapters.join("\n\n");
  const simulation = await simulateViewer(page);
  simulation.prepare = async () => ({ sessionId: novelSessionId, kind: "text", title: saved.title, sizeBytes: text.length, modifiedAt, contentSha256: contentHash(text), text });
  await seedTasks(page, [saved]);
  await page.goto("/#/viewer/local/long-txt");
  const contents = page.getByRole("combobox", { name: "小说章节目录", exact: true });
  await expect(contents.getByRole("option")).toHaveCount(chapters.length);
  const body = page.getByRole("article", { name: "小说正文" });
  await contents.selectOption({ label: "第239章" });
  await expect(body.getByRole("heading", { name: "第239章", exact: true })).toBeInViewport();
  const earlier = body.getByRole("heading", { name: "第110章", exact: true });
  await earlier.evaluate(element => element.scrollIntoView({ block: "start" }));
  await expect(contents.locator("option:checked")).toHaveText("第110章");
});

for (const mode of ["native", "webview-fallback"] as const) {
  test(`fullscreen survives loading the next novel volume and exits cleanly (${mode})`, async ({ page }) => {
    if (mode === "webview-fallback") await page.setViewportSize({ width: 390, height: 844 });
    const first = localTask("fullscreen-novel-1", "novel", "星海物语 - 第1卷.txt", {
      reading: { mediaId: "fullscreen-novel", seriesTitle: "星海物语", unitTitle: "第1卷", unitNumber: 1 },
    });
    const second = localTask("fullscreen-novel-2", "novel", "星海物语 - 第2卷.txt", {
      reading: { mediaId: "fullscreen-novel", seriesTitle: "星海物语", unitTitle: "第2卷", unitNumber: 2 },
    });
    let finishPreparation!: () => void;
    const preparing = new Promise<void>((resolve) => { finishPreparation = resolve; });
    const simulation = await simulateViewer(page);
    simulation.prepare = async (request) => {
      const next = request.path === second.outputPath;
      if (next) await preparing;
      return { sessionId: next ? chapterTwoSessionId : chapterOneSessionId, kind: "text", title: next ? second.title : first.title,
        sizeBytes: 1000, modifiedAt, contentSha256, text: `第一章\n${next ? "第二卷正文" : "第一卷正文"}\n${"这是小说正文。".repeat(120)}` };
    };
    await seedTasks(page, [first, second]);
    await page.goto("/#/viewer/local/fullscreen-novel-1");
    await expect(page.getByRole("article", { name: "小说正文", exact: true })).toContainText("第一卷正文");
    if (mode === "webview-fallback") await page.evaluate(() => {
      Object.defineProperty(HTMLElement.prototype, "requestFullscreen", { configurable: true, value: undefined });
    });
    await page.getByRole("button", { name: "全屏观看", exact: true }).click();
    const reader = page.locator(".viewer-surface");
    const fullscreen = page.locator(mode === "native" ? ".viewer-surface:fullscreen" : ".viewer-surface.is-immersive");
    await expect(fullscreen).toBeVisible();
    const originalSurface = await reader.elementHandle();
    await reader.getByRole("button", { name: "下一话 / 卷", exact: true }).click();
    await expect(page).toHaveURL(/#\/viewer\/local\/fullscreen-novel-2$/);
    await expect(reader).toHaveAttribute("aria-busy", "true");
    await expect(reader.getByRole("status")).toContainText("正在打开你的本地文件");
    await expect(fullscreen).toBeVisible();
    await expect(reader.getByRole("button", { name: "退出全屏", exact: true })).toBeInViewport();
    finishPreparation();
    await expect(reader.getByRole("article", { name: "小说正文", exact: true })).toContainText("第二卷正文");
    await expect(reader).toHaveAttribute("aria-busy", "false");
    expect(await originalSurface!.evaluate((element) => element.isConnected && element === document.querySelector(".viewer-surface"))).toBe(true);
    await expect(fullscreen).toBeVisible();
    await reader.getByRole("button", { name: "退出全屏", exact: true }).click();
    await expect(fullscreen).toHaveCount(0);
    await expect(reader.getByRole("button", { name: "全屏观看", exact: true })).toBeVisible();
    await expect(page.locator("body")).not.toHaveClass(/viewer-immersive/);
    // OS/browser exit and the fallback Escape path must update the label too.
    await reader.getByRole("button", { name: "全屏观看", exact: true }).click();
    await expect(fullscreen).toBeVisible();
    if (mode === "native") await page.evaluate(() => document.exitFullscreen());
    else await page.keyboard.press("Escape");
    await expect(fullscreen).toHaveCount(0);
    await expect(reader.getByRole("button", { name: "全屏观看", exact: true })).toBeVisible();
    await expect(page.locator("body")).not.toHaveClass(/viewer-immersive/);
    await page.getByRole("link", { name: "← 返回下载", exact: true }).click();
    await waitDownloadReady(page);
    await expect.poll(() => [...simulation.closed].sort()).toEqual([chapterOneSessionId, chapterTwoSessionId].sort());
  });
}

test("continuous reading loads nearby pages on scroll, restores progress and switches back to single pages", async ({ page }) => {
  const saved = localTask("continuous-comic", "manga", "固定漫画 - 第01话.cbz");
  const simulation = await simulateViewer(page);
  simulation.imageSizes = [{ width: 600, height: 900 }, { width: 600, height: 1600 }, { width: 900, height: 600 }];
  await seedTasks(page, [saved]);
  await page.goto("/#/downloads");
  await localRow(page, saved.title).getByRole("button", { name: "阅读漫画", exact: true }).click();
  await expect(page.getByRole("button", { name: "连续滚动", exact: true })).toHaveAttribute("aria-pressed", "true");
  const stage = page.locator('[aria-label="漫画阅读区域"]');
  const placeholders = stage.locator("[data-page-index]");
  await expect(placeholders).toHaveCount(3);
  await expectComicPage(page, 1, 600);
  await expect(placeholders.nth(1).locator("img")).toHaveJSProperty("naturalWidth", 600);
  await expect(placeholders.nth(1).locator("img")).toHaveJSProperty("naturalHeight", 1600);
  // Loading an adjacent portrait page may resize its placeholder; it must not
  // change the current successfully displayed reading position.
  await expect(page.getByRole("spinbutton", { name: "跳转页码" })).toHaveValue("1");
  await expect(placeholders.nth(2).locator("img")).toHaveCount(0);
  expect(simulation.images.every((request) => request.index <= 1)).toBe(true);
  const positions = await placeholders.evaluateAll((elements) => elements.map((element) => element.getBoundingClientRect().top));
  expect(positions[0]).toBeLessThan(positions[1]);
  expect(positions[1]).toBeLessThan(positions[2]);
  await stage.hover();
  await page.mouse.wheel(0, 1_000);
  await expectComicPage(page, 2, 600);
  await expect.poll(() => simulation.images.some((request) => request.index === 2)).toBe(true);
  await expect(placeholders.nth(2).locator("img")).toHaveJSProperty("naturalHeight", 600);
  await expect(page.getByRole("spinbutton", { name: "跳转页码" })).toHaveValue("2");
  await page.mouse.wheel(0, 2_000);
  await expectComicPage(page, 3, 900);
  await expect(placeholders.nth(0).locator("img")).toHaveCount(0);
  await page.getByRole("link", { name: "← 返回下载", exact: true }).click();
  await waitDownloadReady(page);
  await expect.poll(() => simulation.closed).toEqual([comicSessionId]);
  await localRow(page, saved.title).getByRole("button", { name: "阅读漫画", exact: true }).click();
  await expect(page.getByRole("button", { name: "连续滚动", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expectComicPage(page, 3, 900);
  await expect.poll(() => stage.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
  await chooseSinglePageMode(page);
  await expect(stage.locator("[data-page-index]")).toHaveCount(0);
  await expectComicPage(page, 3, 900);
  await page.getByRole("button", { name: "← 上一页", exact: true }).click();
  await expectComicPage(page, 2, 600);
  await page.getByRole("link", { name: "← 返回下载", exact: true }).click();
  await waitDownloadReady(page);
  await expect.poll(() => simulation.closed).toEqual([comicSessionId, comicSessionId]);
});

test("completed chapters auto-continue only within the same work and leave unrelated works out of the queue", async ({ page }) => {
  const first = localTask("series-chapter-1", "manga", "星海物语 - 第1话.cbz", {
    reading: { mediaId: "media-series-a", seriesTitle: "星海物语", unitTitle: "第1话", unitNumber: 1 },
  });
  const second = localTask("series-chapter-2", "manga", "星海物语 - 第2话.cbz", {
    reading: { mediaId: "media-series-a", seriesTitle: "星海物语", unitTitle: "第2话", unitNumber: 2 },
  });
  const unrelated = localTask("other-chapter-2", "manga", "星河物语 - 第2话.cbz", {
    reading: { mediaId: "media-series-b", seriesTitle: "星河物语", unitTitle: "第2话", unitNumber: 2 },
  });
  const simulation = await simulateViewer(page);
  const secondChapter = { ...comicSession(chapterTwoSessionId), title: "星海物语 · 第2话", pageCount: 1, sizeBytes: 100 };
  simulation.prepare = async (request) => request.path === first.outputPath
    ? { sessionId: chapterOneSessionId, kind: "comic", title: "星海物语 · 第1话", pageCount: 1, sizeBytes: 100, modifiedAt, contentSha256 }
    : secondChapter;
  simulation.readable.set(second.outputPath, secondChapter);
  await seedTasks(page, [first, second, unrelated]);
  await page.goto("/#/viewer/local/series-chapter-1");
  await expect(page.getByRole("heading", { name: "星海物语 · 第1话", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "连续滚动", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByRole("button", { name: "下一话 / 卷", exact: true })).toBeEnabled();
  await expect(page.getByRole("button", { name: "自动接续已开启", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByRole("combobox", { name: "作品章节目录", exact: true }).getByRole("option")).toHaveText(["第1话", "第2话"]);
  await expect(page.getByRole("img", { name: "星海物语 · 第1话，第 1 页", exact: true })).toHaveJSProperty("naturalWidth", 480);
  // Auto continuation is gated by user interaction and a successfully loaded
  // final page; reaching the end alone must not move to another work.
  const readingStage = page.locator('[aria-label="漫画阅读区域"]');
  await readingStage.hover();
  await page.mouse.wheel(0, 1200);
  await expect(page.getByRole("status")).toContainText(/秒后继续/);
  await expect(page.getByRole("heading", { name: "星海物语 · 第2话", exact: true })).toBeVisible({ timeout: 7000 });
  await expect(page).toHaveURL(/#\/viewer\/local\/series-chapter-2\?resume=/);
  await expect(page.getByRole("heading", { name: "星河物语", exact: false })).toHaveCount(0);
  await page.getByRole("button", { name: "自动接续已开启", exact: true }).click();
  await expect(page.getByRole("button", { name: "自动接续已关闭", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "下一话 / 卷", exact: true })).toBeDisabled();
  await page.getByRole("link", { name: "← 返回下载", exact: true }).click();
  await waitDownloadReady(page);
  await expect.poll(() => simulation.closed).toContain(chapterOneSessionId);
  await expect.poll(() => simulation.closed).toContain(chapterTwoSessionId);
  // The unrelated work was seeded as completed but was never prepared or routed.
  expect(simulation.prepared.map((request) => request.path)).not.toContain(unrelated.outputPath);
});

test("plain-text novel exposes chapter navigation, reading controls and restores its position", async ({ page }) => {
  const saved = localTask("novel-reader", "novel", "星海物语 - 第一卷.txt", {
    reading: { mediaId: "novel-series-a", seriesTitle: "星海物语", unitTitle: "第一卷", unitNumber: 1 },
  });
  const text = [
    "序章", "这是序章正文。".repeat(100), "第二章 星光", "这是第二章正文。".repeat(100),
    "第三章 远航", "这是第三章正文。".repeat(100),
  ].join("\n\n");
  const simulation = await simulateViewer(page);
  simulation.prepare = async () => ({ sessionId: novelSessionId, kind: "text", title: saved.title, sizeBytes: text.length, modifiedAt, contentSha256: contentHash(text), text });
  await seedTasks(page, [saved]);
  await page.goto("/#/viewer/local/novel-reader");
  const body = page.getByRole("article", { name: "小说正文", exact: true });
  await expect(body).toContainText("序章");
  const contents = page.getByRole("combobox", { name: "小说章节目录", exact: true });
  await expect(contents.getByRole("option")).toHaveText(["序章", "第二章 星光", "第三章 远航"]);
  await contents.selectOption({ label: "第二章 星光" });
  await expect.poll(() => body.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
  await page.locator("summary", { hasText: "阅读设置" }).click();
  await page.getByRole("combobox", { name: "小说行距", exact: true }).selectOption("2.4");
  await page.getByRole("combobox", { name: "小说纸色", exact: true }).selectOption("sage");
  await expect(body).toHaveCSS("line-height", "45.6px");
  await expect(page.locator(".viewer-surface")).toHaveClass(/paper-sage/);
  await contents.selectOption({ label: "第三章 远航" });
  await expect.poll(() => body.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
  await expect.poll(async () => parseLocalViewerProgress(await page.evaluate(() => {
    const key = Object.keys(localStorage).find((entry) => entry.startsWith("acgn-hub.viewer-progress.v2:"));
    return key ? localStorage.getItem(key) : null;
  }))?.position ?? 0).toBeGreaterThan(0);
  await page.getByRole("link", { name: "← 返回下载", exact: true }).click();
  await waitDownloadReady(page);
  await expect.poll(() => simulation.closed).toEqual([novelSessionId]);
  await page.evaluate(() => { location.hash = "/viewer/local/novel-reader"; });
  await expect(page.getByRole("article", { name: "小说正文", exact: true })).toBeVisible();
  await expect.poll(() => page.getByRole("article", { name: "小说正文", exact: true }).evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
  await expect(page.getByRole("combobox", { name: "小说章节目录", exact: true }).locator("option:checked")).toHaveText("第三章 远航");
});

test("leaving an idle reader tab keeps the newer position saved by another tab", async ({ page, context, baseURL }) => {
  const saved = localTask("shared-novel-position", "novel", "两扇窗.txt");
  const chapters = ["第一章 起点", "第二章 山路", "第三章 海岸"];
  const text = chapters.flatMap((title, index) => [title, `第${index + 1}章的正文段落。`.repeat(280)]).join("\n\n");
  const fingerprint = { sizeBytes: Buffer.byteLength(text), modifiedAt, contentSha256: contentHash(text), kind: "text" as const };
  const key = localTaskProgressKey(saved, fingerprint);
  const location = "/#/viewer/local/" + saved.id;
  const second = await context.newPage();
  try {
    await second.route("**/*", (route) => new URL(route.request().url()).origin === new URL(baseURL!).origin ? route.continue() : route.abort());
    const firstViewer = await simulateViewer(page);
    const secondViewer = await simulateViewer(second);
    firstViewer.prepare = async () => ({ sessionId: novelSessionId, title: saved.title, ...fingerprint, text });
    secondViewer.prepare = async () => ({ sessionId: chapterOneSessionId, title: saved.title, ...fingerprint, text });
    await seedTasks(page, [saved]);
    await seedTasks(second, [saved]);
    await page.goto(location);
    await second.goto(location);
    const chapterSelect = (reader: Page) => reader.getByRole("combobox", { name: "小说章节目录", exact: true });
    await expect(chapterSelect(second).locator("option:checked")).toHaveText(chapters[0]);
    await chapterSelect(page).selectOption({ label: chapters[2] });
    const storedPosition = (reader: Page) => reader.evaluate((storageKey) => localStorage.getItem(storageKey), key);
    await expect.poll(async () => parseLocalViewerProgress(await storedPosition(page))?.position ?? 0).toBeGreaterThan(0.4);
    const savedPosition = await storedPosition(page);

    await second.getByRole("link", { name: "← 返回下载", exact: true }).click();
    await waitDownloadReady(second);
    await expect.poll(() => secondViewer.closed).toContain(chapterOneSessionId);
    expect(await storedPosition(page)).toBe(savedPosition);

    await second.goto(location);
    await expect(chapterSelect(second).locator("option:checked")).toHaveText(chapters[2]);
  } finally {
    await second.close();
  }
});

test("changing text size and reading width keeps the same paragraph at the reading position", async ({ page }) => {
  const saved = localTask("novel-keep-paragraph", "novel", "海港地图.txt");
  const marker = "在旧海图的红色标记处等候。";
  const text = [
    "第一章 入港", ...Array.from({ length: 12 }, (_, index) => `旧港第${index + 1}段。${"潮水打在码头石阶。".repeat(34)}`),
    "第二章 海图", "桌上摊开一张泛黄的海图。", marker.repeat(8), "她折好了装满标记的那张图。",
    "第三章 出航", ...Array.from({ length: 8 }, (_, index) => `远航第${index + 1}段。${"微风吹过高高的帆布。".repeat(15)}`),
  ].join("\n\n");
  const fingerprint = { sizeBytes: Buffer.byteLength(text), modifiedAt, contentSha256: contentHash(text), kind: "text" as const };
  const key = localTaskProgressKey(saved, fingerprint);
  const simulation = await simulateViewer(page);
  simulation.prepare = async () => ({ sessionId: novelSessionId, title: saved.title, ...fingerprint, text });
  await seedTasks(page, [saved]);
  const location = "/#/viewer/local/" + saved.id;
  await page.goto(location);
  // Some WebViews do not implement browser scroll anchoring. Test the viewer's
  // own restoration independently of that browser-side behavior.
  await page.addStyleTag({ content: ".viewer-text-scroll { overflow-anchor: none !important; }" });
  const body = page.getByRole("article", { name: "小说正文", exact: true });
  const paragraph = body.getByText(marker.repeat(8), { exact: true });
  const paragraphOffset = () => paragraph.evaluate((block) => block.getBoundingClientRect().top - block.closest("article")!.getBoundingClientRect().top);
  await expect(paragraph).toBeAttached();
  await body.click();
  await paragraph.evaluate((block) => {
    const reader = block.closest("article")!;
    reader.scrollTop += block.getBoundingClientRect().top - reader.getBoundingClientRect().top - 64;
  });
  await expect.poll(paragraphOffset).toBeCloseTo(64, 0);
  await expect.poll(async () => parseLocalViewerProgress(await page.evaluate((storageKey) => localStorage.getItem(storageKey), key))?.position ?? 0).toBeGreaterThan(0);

  await page.getByRole("button", { name: "放大字号", exact: true }).click();
  await expect(body).toHaveCSS("font-size", "20px");
  await expect.poll(async () => Math.abs(await paragraphOffset() - 64)).toBeLessThan(16);
  await page.locator("summary", { hasText: "阅读设置" }).click();
  await page.getByRole("combobox", { name: "小说阅读宽度", exact: true }).selectOption("wide");
  await expect(body).toHaveClass(/novel-width-wide/);
  await expect.poll(async () => Math.abs(await paragraphOffset() - 64)).toBeLessThan(16);

  await page.reload();
  await expect(body).toHaveClass(/novel-width-wide/);
  await expect(body).toHaveCSS("font-size", "20px");
  await expect.poll(async () => Math.abs(await paragraphOffset() - 64)).toBeLessThan(16);
  await expect(page.getByRole("combobox", { name: "小说章节目录", exact: true }).locator("option:checked")).toHaveText("第二章 海图");
});

test("a Gutenberg-style contents list does not duplicate Roman body chapters or steal their reading position", async ({ page }) => {
  const saved = localTask("roman-chapter-reader", "novel", "pg11-three-chapters.txt");
  const chapters = [
    { numeral: "I", title: "Down the Rabbit-Hole" },
    { numeral: "II", title: "The Pool of Tears" },
    { numeral: "III", title: "A Caucus-Race and a Long Tale" },
  ];
  const labels = chapters.map(({ numeral, title }) => `CHAPTER ${numeral}. ${title}`);
  // Match the device's pg11 structure: each contents entry has its title on
  // the same line, while the body title immediately follows its Roman heading.
  const text = [
    "Alice's Adventures in Wonderland", "", "Contents", "",
    ...chapters.map(({ numeral, title }) => ` CHAPTER ${numeral}.     ${title}`), "", "",
    ...chapters.flatMap(({ numeral, title }) => [
      `CHAPTER ${numeral}.`, title, "",
      ...Array.from({ length: 6 }, (_, index) => `Body ${numeral}, paragraph ${index + 1}: ${"This is the actual story, beyond the contents list. ".repeat(5)}\n`), "",
    ]),
  ].join("\n");
  const simulation = await simulateViewer(page);
  simulation.prepare = async () => ({ sessionId: novelSessionId, kind: "text", title: saved.title,
    sizeBytes: Buffer.byteLength(text), modifiedAt, contentSha256: contentHash(text), text });
  await seedTasks(page, [saved]);
  await page.goto("/#/viewer/local/roman-chapter-reader");
  const body = page.getByRole("article", { name: "小说正文", exact: true });
  const contents = page.getByRole("combobox", { name: "小说章节目录", exact: true });
  await expect(contents.getByRole("option")).toHaveText(labels);
  await expect(body.getByRole("heading")).toHaveText(labels);
  await contents.selectOption({ label: labels[1] });
  const secondHeading = body.getByRole("heading", { name: labels[1], exact: true });
  await expect(secondHeading).toBeInViewport();
  expect(await secondHeading.evaluate((heading) => heading.nextElementSibling?.textContent?.trim())).toMatch(/^Body II, paragraph 1:/);
  await expect(body.locator("p").filter({ hasText: /^Contents/ })).not.toBeInViewport();
  await contents.selectOption({ label: labels[2] });
  await expect(body.getByRole("heading", { name: labels[2], exact: true })).toBeInViewport();
  await contents.selectOption({ label: labels[1] });
  await expect(secondHeading).toBeInViewport();
  await expect(contents.locator("option:checked")).toHaveText(labels[1]);
  await expect.poll(async () => parseLocalViewerProgress(await page.evaluate(() => {
    const key = Object.keys(localStorage).find((entry) => entry.startsWith("acgn-hub.viewer-progress.v2:"));
    return key ? localStorage.getItem(key) : null;
  }))?.position ?? 0).toBeGreaterThan(0);
  await page.getByRole("link", { name: "← 返回下载", exact: true }).click();
  await waitDownloadReady(page);
  await expect.poll(() => simulation.closed).toEqual([novelSessionId]);
  await page.evaluate(() => { location.hash = "/viewer/local/roman-chapter-reader"; });
  await expect(contents.getByRole("option")).toHaveText(labels);
  await expect(contents.locator("option:checked")).toHaveText(labels[1]);
  await expect(secondHeading).toBeInViewport();
});

for (const mode of ["native", "webview-fallback"] as const) {
  test(`a short final novel chapter remains selected at the bottom and after reopening (${mode})`, async ({ page }) => {
    if (mode === "webview-fallback") await page.setViewportSize({ width: 390, height: 844 });
    const saved = localTask("short-final-chapter", "novel", "星海物语 - 第一卷.txt");
    const text = ["第一章 启程", "旅程中的正文。".repeat(800), "第二章 尾声", "终点的短篇正文。"].join("\n\n");
    const simulation = await simulateViewer(page);
    simulation.prepare = async () => ({ sessionId: novelSessionId, kind: "text", title: saved.title, sizeBytes: text.length, modifiedAt, contentSha256: contentHash(text), text });
    await seedTasks(page, [saved]);
    await page.goto("/#/viewer/local/short-final-chapter");
    const contents = page.getByRole("combobox", { name: "小说章节目录", exact: true });
    const body = page.getByRole("article", { name: "小说正文", exact: true });
    await contents.selectOption({ label: "第二章 尾声" });
    await expect.poll(() => body.evaluate((element) => element.scrollHeight - element.clientHeight - element.scrollTop)).toBeLessThan(2);
    await expect(body.getByRole("heading", { name: "第二章 尾声", exact: true })).toBeInViewport();
    // A short final chapter cannot scroll to the top. Waiting for a settled
    // scroll event must not move the contents selector back to chapter one.
    await expect.poll(async () => {
      await page.waitForTimeout(350);
      return contents.locator("option:checked").textContent();
    }).toBe("第二章 尾声");
    if (mode === "webview-fallback") await page.evaluate(() => {
      Object.defineProperty(HTMLElement.prototype, "requestFullscreen", { configurable: true, value: undefined });
    });
    await page.getByRole("button", { name: "全屏观看", exact: true }).click();
    const fullscreen = page.locator(mode === "native" ? ".viewer-surface:fullscreen" : ".viewer-surface.is-immersive");
    await expect(fullscreen).toBeVisible();
    await expect(contents.locator("option:checked")).toHaveText("第二章 尾声");
    await expect(body.getByRole("heading", { name: "第二章 尾声", exact: true })).toBeInViewport();
    if (mode === "native") await page.evaluate(() => document.exitFullscreen());
    else await page.keyboard.press("Escape");
    await expect(fullscreen).toHaveCount(0);
    await expect(body.getByRole("heading", { name: "第二章 尾声", exact: true })).toBeInViewport();
    await page.getByRole("button", { name: "全屏观看", exact: true }).click();
    await page.getByRole("button", { name: "退出全屏", exact: true }).click();
    await expect(contents.locator("option:checked")).toHaveText("第二章 尾声");
    if (mode === "native") await page.setViewportSize({ width: 1200, height: 800 });
    else {
      await page.getByRole("button", { name: "全屏观看", exact: true }).click();
      await page.setViewportSize({ width: 844, height: 390 });
      await expect(body.getByRole("heading", { name: "第二章 尾声", exact: true })).toBeInViewport();
      await page.setViewportSize({ width: 390, height: 844 });
      await page.getByRole("button", { name: "退出全屏", exact: true }).click();
    }
    await page.getByRole("link", { name: "← 返回下载", exact: true }).click();
    await waitDownloadReady(page);
    await page.evaluate(() => { location.hash = "/viewer/local/short-final-chapter"; });
    await expect(body.getByRole("heading", { name: "第二章 尾声", exact: true })).toBeInViewport();
    await expect(contents.locator("option:checked")).toHaveText("第二章 尾声");
  });
}

test("a short landscape final comic page becomes current at the bottom and is restored", async ({ page }) => {
  const saved = localTask("short-final-comic", "manga", "固定漫画 - 第01话.cbz");
  const simulation = await simulateViewer(page);
  simulation.imageSizes = [{ width: 600, height: 900 }, { width: 600, height: 900 }, { width: 1200, height: 100 }];
  await seedTasks(page, [saved]);
  await page.goto("/#/viewer/local/short-final-comic");
  await expectComicPage(page, 1, 600);
  await page.getByRole("spinbutton", { name: "跳转页码" }).fill("3");
  await page.getByRole("button", { name: "跳转", exact: true }).click();
  const stage = page.locator('[aria-label="漫画阅读区域"]');
  const last = stage.locator('[data-page-index="2"]');
  await expect(last.locator("img")).toHaveJSProperty("naturalWidth", 1200);
  await expect(last).toBeInViewport();
  await expect.poll(() => stage.evaluate((element) => element.scrollHeight - element.clientHeight - element.scrollTop)).toBeLessThan(2);
  await expect(page.getByRole("spinbutton", { name: "跳转页码" })).toHaveValue("3");
  await page.getByRole("link", { name: "← 返回下载", exact: true }).click();
  await waitDownloadReady(page);
  await page.evaluate(() => { location.hash = "/viewer/local/short-final-comic"; });
  await expect(page.getByRole("spinbutton", { name: "跳转页码" })).toHaveValue("3");
  await expect(stage.locator('[data-page-index="2"] img')).toHaveJSProperty("naturalWidth", 1200);
});

test("a short final comic page auto-continues only after reading and supports cancellation", async ({ page }) => {
  const first = localTask("short-page-series-1", "manga", "星海物语 - 第1话.cbz", {
    reading: { mediaId: "short-page-series", seriesTitle: "星海物语", unitTitle: "第1话", unitNumber: 1 },
  });
  const second = localTask("short-page-series-2", "manga", "星海物语 - 第2话.cbz", {
    reading: { mediaId: "short-page-series", seriesTitle: "星海物语", unitTitle: "第2话", unitNumber: 2 },
  });
  const simulation = await simulateViewer(page);
  simulation.imageSizes = [{ width: 600, height: 900 }, { width: 600, height: 900 }, { width: 1200, height: 100 }];
  const secondChapter = { ...comicSession(chapterTwoSessionId), title: second.title };
  simulation.prepare = async (request) => request.path === first.outputPath
    ? { ...comicSession(chapterOneSessionId), title: first.title }
    : secondChapter;
  simulation.readable.set(second.outputPath, secondChapter);
  await seedTasks(page, [first, second]);
  await page.goto("/#/viewer/local/short-page-series-1");
  const stage = page.locator('[aria-label="漫画阅读区域"]');
  await stage.hover();
  await page.mouse.wheel(0, 20_000);
  await expect(page.getByRole("spinbutton", { name: "跳转页码" })).toHaveValue("3");
  await expect(page.getByRole("status")).toContainText(/秒后继续/);
  await page.getByRole("button", { name: "取消本次接续", exact: true }).click();
  await page.waitForTimeout(3500);
  await expect(page).toHaveURL(/#\/viewer\/local\/short-page-series-1$/);
  await expect(page.getByRole("status")).toHaveCount(0);
  await page.getByRole("button", { name: "下一话 →", exact: true }).click();
  await expect(page).toHaveURL(/#\/viewer\/local\/short-page-series-2$/);
  await expect(page.getByRole("heading", { name: second.title, exact: true })).toBeVisible();
});

test("novel end continuation waits for reading, can be cancelled and never repeats on reopen", async ({ page }) => {
  const first = localTask("short-novel-series-1", "novel", "星海物语 - 第1卷.txt", {
    reading: { mediaId: "short-novel-series", seriesTitle: "星海物语", unitTitle: "第1卷", unitNumber: 1 },
  });
  const second = localTask("short-novel-series-2", "novel", "星海物语 - 第2卷.txt", {
    reading: { mediaId: "short-novel-series", seriesTitle: "星海物语", unitTitle: "第2卷", unitNumber: 2 },
  });
  const simulation = await simulateViewer(page);
  const novel = ["第一章 启程", "旅程中的正文。".repeat(300), "第二章 尾声", "终点的短篇正文。"].join("\n\n");
  const secondVolume: LocalViewerSession = { sessionId: chapterTwoSessionId, kind: "text", title: second.title,
    sizeBytes: Buffer.byteLength(novel), modifiedAt, contentSha256: contentHash(novel), text: novel };
  simulation.prepare = async (request) => request.path === first.outputPath
    ? { ...secondVolume, sessionId: chapterOneSessionId, title: first.title }
    : secondVolume;
  simulation.readable.set(second.outputPath, secondVolume);
  await seedTasks(page, [first, second]);
  await page.goto("/#/viewer/local/short-novel-series-1");
  await page.getByRole("combobox", { name: "小说章节目录", exact: true }).selectOption({ label: "第二章 尾声" });
  await expect(page.getByRole("status")).toContainText(/秒后继续/);
  await page.getByRole("button", { name: "取消本次接续", exact: true }).click();
  await page.waitForTimeout(3500);
  await expect(page).toHaveURL(/#\/viewer\/local\/short-novel-series-1$/);
  await page.getByRole("link", { name: "← 返回下载", exact: true }).click();
  await waitDownloadReady(page);
  await page.evaluate(() => { location.hash = "/viewer/local/short-novel-series-1"; });
  await expect(page.getByRole("combobox", { name: "小说章节目录", exact: true }).locator("option:checked")).toHaveText("第二章 尾声");
  await page.waitForTimeout(3500);
  await expect(page).toHaveURL(/#\/viewer\/local\/short-novel-series-1$/);
  await expect(page.getByRole("status")).toHaveCount(0);
  const body = page.getByRole("article", { name: "小说正文", exact: true });
  await body.hover();
  await page.mouse.wheel(0, -300);
  await page.mouse.wheel(0, 1000);
  await expect(page.getByRole("status")).toContainText(/秒后继续/);
  await expect(page).toHaveURL(/#\/viewer\/local\/short-novel-series-2\?resume=/, { timeout: 7000 });
});

test("automatic continuation rejects a next volume replaced during countdown with the same size and time", async ({ page }) => {
  const seriesTitle = "潮声档案";
  const first = localTask("replacement-countdown-1", "novel", `${seriesTitle} - 第1卷.txt`, {
    reading: { mediaId: "replacement-countdown", seriesTitle, unitTitle: "第1卷", unitNumber: 1 },
  });
  const second = localTask("replacement-countdown-2", "novel", `${seriesTitle} - 第2卷.txt`, {
    reading: { mediaId: "replacement-countdown", seriesTitle, unitTitle: "第2卷", unitNumber: 2 },
  });
  const text = ["第一章 启程", "第一卷阅读正文。".repeat(300), "第二章 尾声", "原卷到这里结束。"].join("\n\n");
  const target = "第一章 下一卷\n\n原始正文。";
  const changedTarget = "第一章 另一卷\n\n替换正文。";
  expect(Buffer.byteLength(changedTarget)).toBe(Buffer.byteLength(target));
  const firstVolume: LocalViewerSession = { sessionId: chapterOneSessionId, kind: "text", title: first.title,
    sizeBytes: Buffer.byteLength(text), modifiedAt, contentSha256: contentHash(text), text };
  const originalTarget: LocalViewerSession = { sessionId: chapterTwoSessionId, kind: "text", title: second.title,
    sizeBytes: Buffer.byteLength(target), modifiedAt, contentSha256: contentHash(target), text: target };
  const replacement: LocalViewerSession = { ...originalTarget, contentSha256: contentHash(changedTarget), text: changedTarget };
  let secondVolume = originalTarget;
  const simulation = await simulateViewer(page);
  simulation.prepare = async ({ path }) => path === first.outputPath ? firstVolume : secondVolume;
  simulation.readable.set(second.outputPath, originalTarget);
  await seedTasks(page, [first, second]);
  await page.goto(`/#/viewer/local/${first.id}`);

  const body = page.getByRole("article", { name: "小说正文", exact: true });
  await expect(body).toContainText("原卷到这里结束");
  await page.getByRole("combobox", { name: "小说章节目录", exact: true }).selectOption({ label: "第二章 尾声" });
  await expect(page.locator(".viewer-auto-next")).toContainText("第2卷");
  await expect(body).toContainText("原卷到这里结束");
  expect(simulation.contentChecked).toContainEqual([second.outputPath]);
  secondVolume = replacement;
  simulation.readable.set(second.outputPath, replacement);

  await expect(page.getByRole("alert")).toContainText("文件已变更", { timeout: 7000 });
  await expect(body).toHaveCount(0);
  await expect.poll(() => simulation.closed).toContain(originalTarget.sessionId);
  const keys = [localTaskProgressKey(first, firstVolume), localTaskProgressKey(second, originalTarget), localTaskProgressKey(second, replacement)];
  const [firstPosition, originalPosition, replacementPosition] = await page.evaluate((entries) => entries.map((key) => localStorage.getItem(key)), keys);
  expect(parseLocalViewerProgress(firstPosition)?.position).toBeGreaterThan(0);
  expect([originalPosition, replacementPosition]).toEqual([null, null]);
});

test("a running continuation countdown is cancelled when its target download is removed", async ({ page }) => {
  test.skip(process.env.E2E_PREVIEW === "1", "The native viewer boundary uses development modules.");
  const seriesTitle = "潮汐物语";
  const tasks = [1, 2, 3].map((unitNumber) => {
    const unitTitle = `第${unitNumber}卷`;
    return localTask(`countdown-target-${unitNumber}`, "novel", `${seriesTitle} - ${unitTitle}.txt`, {
      reading: { mediaId: "countdown-target-work", seriesTitle, unitTitle, unitNumber },
    });
  });
  const [first, removed, next] = tasks;
  const simulation = await simulateViewer(page);
  simulation.prepare = async ({ path }) => {
    const task = tasks.find(({ outputPath }) => outputPath === path);
    if (!task) throw new Error(`Unexpected TXT output: ${path}`);
    return { sessionId: task.id === first.id ? chapterOneSessionId : chapterTwoSessionId, kind: "text", title: task.title, sizeBytes: 1000, modifiedAt, contentSha256,
      text: ["第一章 启程", "海风推动航船。".repeat(300), "第二章 尾声", "抵达了岸边。"].join("\n\n") };
  };
  const nextFingerprint = { sizeBytes: 1000, modifiedAt, contentSha256 };
  simulation.readable.set(removed.outputPath, nextFingerprint);
  simulation.readable.set(next.outputPath, nextFingerprint);
  await seedTasks(page, tasks);
  await page.goto(`/#/viewer/local/${first.id}`);
  const countdown = page.locator(".viewer-auto-next");
  await page.getByRole("combobox", { name: "小说章节目录", exact: true }).selectOption({ label: "第二章 尾声" });
  await expect(countdown).toContainText("第2卷");

  await page.evaluate(async (id) => {
    const modulePath = "/src/stores/local-download.ts";
    const { useLocalDownloadStore } = await import(modulePath);
    const store = useLocalDownloadStore();
    const task = store.tasks.find((item: LocalDownloadTask) => item.id === id);
    if (!task) throw new Error(`Missing saved task: ${id}`);
    await store.remove(task, false);
  }, removed.id);
  await expect(countdown).toHaveCount(0);
  await page.waitForTimeout(3100);
  await expect(page).toHaveURL(new RegExp(`#/viewer/local/${first.id}$`));
  expect(simulation.prepared.map(({ path }) => path)).toEqual([first.outputPath]);

  const body = page.getByRole("article", { name: "小说正文", exact: true });
  await body.hover();
  await page.mouse.wheel(0, -400);
  await expect.poll(() => body.evaluate((element) => element.scrollHeight - element.clientHeight - element.scrollTop)).toBeGreaterThan(100);
  await page.mouse.wheel(0, 1500);
  await expect(countdown).toContainText("第3卷");
  await countdown.getByRole("button", { name: "立即继续", exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`#/viewer/local/${next.id}\\?resume=`));
  await expect(page.getByRole("heading", { name: next.title, exact: true })).toBeVisible();
  expect(simulation.prepared.map(({ path }) => path)).toEqual([first.outputPath, next.outputPath]);
});

test("reader keeps multiple versioned bookmarks and exports their Markdown", async ({ page }) => {
  test.skip(process.env.E2E_PREVIEW === "1", "The native viewer boundary uses development modules.");
  const task = localTask("paragraph-bookmarks", "novel", "灯塔.txt");
  const chapters = ["第一章 港口", "第二章 岔路", "第三章 灯塔"];
  const original = chapters.flatMap((heading, index) => [heading, `这是第${index + 1}章的段落。`.repeat(220)]).join("\n\n");
  let text = original;
  const simulation = await simulateViewer(page);
  simulation.prepare = async () => ({ sessionId: novelSessionId, kind: "text", title: task.title,
    sizeBytes: Buffer.byteLength(text), modifiedAt, contentSha256: contentHash(text), text });
  await seedTasks(page, [task]);
  const url = `/#/viewer/local/${task.id}`;
  await page.goto(url);
  const contents = page.getByRole("combobox", { name: "小说章节目录", exact: true });
  const toggle = page.locator(".reader-notes summary");
  const panel = page.locator(".notes-panel");
  async function saveNote(note: string) {
    await panel.getByRole("button", { name: "标记当前段落" }).click();
    await panel.getByRole("textbox", { name: "批注（可留空）" }).fill(note);
    await panel.getByRole("button", { name: "保存书签" }).click();
    await expect(panel.getByText(note, { exact: true })).toBeVisible();
  }
  await expect(contents).toBeVisible();
  await toggle.click();
  await saveNote("第一个标记");
  await toggle.click();
  await contents.selectOption({ label: chapters[1] });
  await toggle.click();
  await saveNote("第二个标记");
  await expect(panel.locator("li")).toHaveCount(2);
  const firstBookmark = panel.locator("li").filter({ hasText: "第一个标记" });
  await firstBookmark.getByRole("button", { name: chapters[0], exact: true }).click();
  await expect(contents.locator("option:checked")).toHaveText(chapters[0]);
  const pending = page.waitForEvent("download");
  await panel.getByRole("button", { name: "导出 Markdown" }).click();
  expect((await pending).suggestedFilename()).toBe("acgn-hub-reading-notes.md");
  const markdown = await panel.getByRole("textbox", { name: "Markdown 文本" }).inputValue();
  expect(markdown).toContain("## 第一章 港口");
  expect(markdown).toContain("第二个标记");
  await page.reload();
  await toggle.click();
  await expect(panel.locator("li")).toHaveCount(2);

  text = original.replace("港口", "车站");
  expect(Buffer.byteLength(original)).toBe(Buffer.byteLength(text));
  await page.reload();
  await expect(contents.locator("option:checked")).toHaveText("第一章 车站");
  await toggle.click();
  await expect(panel.getByText("为当前段落或页面添加书签。")).toBeVisible();
  expect(await page.evaluate((key) => JSON.parse(localStorage.getItem(key)!).length, READING_NOTES_STORAGE_KEY)).toBe(2);
});

test("offline book search links to exact paragraphs and keeps notes from replaced files separate", async ({ page }) => {
  test.skip(process.env.E2E_PREVIEW === "1", "The native viewer boundary uses development modules.");
  const task = localTask("offline-book-search", "novel", "手稿.txt");
  const bodyMarker = "窗外闪过青色信号。";
  const original = ["第一章 港口", "正文第一段。".repeat(230), "第二章 山路", "正文中间段。".repeat(140), bodyMarker,
    "第三章 黎明", "正文第三段。".repeat(230)].join("\n\n");
  let text = original;
  const simulation = await simulateViewer(page);
  simulation.prepare = async () => ({ sessionId: novelSessionId, kind: "text", title: task.title,
    sizeBytes: Buffer.byteLength(text), modifiedAt, contentSha256: contentHash(text), text });
  await page.route(/\/src\/pages\/BookSearchPage\.vue(?:\?.*)?$/, async (route) => {
    if (new URL(route.request().url()).searchParams.has("vue")) return route.continue();
    const response = await route.fetch();
    const source = await response.text();
    const boundary = /import\s*\{[^}]*\bisTauriRuntime\b[^}]*\}\s*from\s*["'][^"']+["'];?/;
    if (!boundary.test(source)) throw new Error("BookSearchPage runtime boundary import changed");
    await route.fulfill({ response, body: source.replace(boundary, "const isTauriRuntime = () => true;") });
  });
  const note: ReadingNote = { noteId: "book-search-note", collection: "local", id: task.id, kind: "text", title: task.title,
    contentSha256: contentHash(original), chapter: "第二章 山路", location: { kind: "text", block: 4, offset: 0 },
    note: "青色信号可能是水手暗号", createdAt: 1, updatedAt: 1 };
  await seedTasks(page, [task]);
  await page.addInitScript(({ key, notes }) => localStorage.setItem(key, JSON.stringify(notes)), { key: READING_NOTES_STORAGE_KEY, notes: [note] });
  await page.goto("/#/library/search");
  const results = page.locator(".search-results li");
  await page.getByRole("searchbox", { name: "关键词" }).fill("青色信号");
  await page.getByRole("button", { name: "搜索", exact: true }).click();
  await expect(results).toHaveCount(2);
  await expect.poll(() => simulation.closed).toContain(novelSessionId);
  const textResult = results.filter({ hasText: bodyMarker }).getByRole("link");
  await textResult.click();
  await expect(page.getByText(bodyMarker, { exact: true })).toBeInViewport();
  await expect(page.getByRole("combobox", { name: "小说章节目录" }).locator("option:checked")).toHaveText("第二章 山路");
  await page.getByRole("link", { name: "← 返回搜索" }).click();
  await page.getByRole("searchbox", { name: "关键词" }).fill("青色信号");
  await page.getByRole("button", { name: "搜索", exact: true }).click();
  await expect(results).toHaveCount(2);
  text = original.replace("青色", "金色");
  expect(Buffer.byteLength(original)).toBe(Buffer.byteLength(text));
  await textResult.click();
  await expect(page.getByText("文件已变更，请重新搜索正文或批注。", { exact: true })).toBeVisible();
  await page.getByRole("link", { name: "返回正文搜索", exact: true }).click();
  await page.getByRole("searchbox", { name: "关键词" }).fill("青色信号");
  await page.getByRole("button", { name: "搜索", exact: true }).click();
  await expect(page.getByRole("region", { name: "原文件暂不可用的批注" })).toContainText(note.note);
  await expect(results).toHaveCount(0);
});

test("cancel opening retires a pending reader session and allows a clean retry", async ({ page }) => {
  test.skip(process.env.E2E_PREVIEW === "1", "The native viewer boundary uses development modules.");
  const task = localTask("cancel-verification", "manga", "可取消的卷.cbz");
  const simulation = await simulateViewer(page);
  let release!: (opened: LocalViewerSession) => void;
  const pending = new Promise<LocalViewerSession>((resolve) => { release = resolve; });
  simulation.prepare = async () => simulation.prepared.length === 1 ? pending : comicSession(chapterTwoSessionId);
  await seedTasks(page, [task]);
  await page.goto(`/#/viewer/local/${task.id}`);
  await expect.poll(() => simulation.prepared.length).toBe(1);
  await page.getByRole("button", { name: "取消打开", exact: true }).click();
  await expect(page.getByText("已停止打开文件。", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "重新尝试", exact: true }).click();
  await expect(page.locator(".viewer-comic-page, .viewer-flow-page img").first()).toBeVisible();
  release(comicSession(chapterOneSessionId));
  await expect.poll(() => simulation.closed).toEqual([chapterOneSessionId]);
  await expect(page.getByText("已停止打开文件。", { exact: true })).toHaveCount(0);
});

test("本地漫画笔记暂停接续，并核对文件后返回原页", async ({ page }) => {
  const first = localTask("comic-note-1", "manga", "灯塔 - 第1话.cbz", {
    reading: { mediaId: "lighthouse", seriesTitle: "灯塔", unitTitle: "第1话", unitNumber: 1 },
    contentFingerprint: { contentSha256, sizeBytes: 1200, modifiedAt },
  });
  const second = localTask("comic-note-2", "manga", "灯塔 - 第2话.cbz", {
    reading: { mediaId: "lighthouse", seriesTitle: "灯塔", unitTitle: "第2话", unitNumber: 2 },
    contentFingerprint: { contentSha256: "b".repeat(64), sizeBytes: 1200, modifiedAt },
  });
  const simulation = await simulateViewer(page);
  simulation.imageSizes = [{ width: 600, height: 900 }, { width: 600, height: 900 }, { width: 1200, height: 100 }];
  simulation.readable.set(second.outputPath, { ...comicSession(chapterTwoSessionId), contentSha256: "b".repeat(64) });
  await seedTasks(page, [first, second]);
  await page.goto("/#/comics?tab=local");
  await page.locator(".shelf .tile").filter({ hasText: "灯塔 - 第1话" }).click();
  const stage = page.locator('[aria-label="漫画阅读区域"]');
  await stage.hover();
  await page.mouse.wheel(0, 20000);
  await expect(page.getByRole("status")).toContainText(/秒后继续/);
  await page.getByRole("button", { name: "私人笔记" }).click();
  const editor = page.locator(".comic-notes");
  await editor.getByLabel("感想").fill("最后一页");
  await expect(page.locator(".viewer-auto-next")).toHaveCount(0);
  await editor.getByRole("button", { name: "保存笔记" }).click();
  await chooseSinglePageMode(page);
  await page.getByRole("button", { name: "← 上一页" }).click();
  await expectComicPage(page, 2, 600);
  await page.getByRole("link", { name: /返回漫画书架/ }).click();
  await page.locator(".shelf-tabs").getByRole("button", { name: "私人笔记" }).click();
  await page.getByRole("link", { name: "本地阅读" }).click();
  await expectComicPage(page, 3, 1200);
  await page.getByRole("link", { name: /返回私人笔记/ }).click();
  await expect(page.getByText("最后一页")).toBeVisible();
  simulation.prepare = async () => ({ ...comicSession(), contentSha256: "c".repeat(64) });
  await page.getByRole("link", { name: "本地阅读" }).click();
  await expect(page.getByRole("alert")).toContainText("文件已变更");
  await expect(stage).not.toBeVisible();
});

test("作品详情只续读当前作品的已验证成品，文件替换后不复用旧记录", async ({ page }) => {
  test.skip(process.env.E2E_PREVIEW === "1", "Uses the development native file boundary.");
  const id = "local:layout";
  const saved = localTask("detail-resume", "novel", "沿岸航线-第二卷.txt", {
    reading: { mediaId: id, seriesTitle: "沿岸航线", unitTitle: "第 2 卷", unitNumber: 2 },
  });
  const unrelated = localTask("other-work", "novel", "另一部作品.txt", {
    reading: { mediaId: "local:other", seriesTitle: "另一部作品" },
  });
  const original = { kind: "text" as const, sizeBytes: 752, modifiedAt, contentSha256 };
  const simulation = await simulateViewer(page);
  simulation.readable.set(saved.outputPath, original);
  simulation.readable.set(unrelated.outputPath, original);
  await seedTasks(page, [saved, unrelated]);
  await page.addInitScript(({ id, key, foreignKey }) => {
    localStorage.setItem("acgn-hub.media-library.v1", JSON.stringify([{
      id, title: "沿岸航线", aliases: [], type: "novel", externalIds: [], metadata: {},
    }]));
    localStorage.setItem(key, "0.55");
    localStorage.setItem(foreignKey, "0.71");
  }, { id, key: localTaskProgressKey(saved, original), foreignKey: localTaskProgressKey(unrelated, original) });
  await page.goto("/#/media/" + encodeURIComponent(id));
  const primary = page.locator(".subject-watch-link");
  await expect(primary).toContainText("继续阅读");
  await expect(primary).toHaveAttribute("href", /viewer\/local\/detail-resume\?resume=/);
  await expect(page.locator(".book-position")).toContainText("第 2 卷 · 已读 55%");
  await expect(page.locator(".offline-books")).not.toContainText("另一部作品");
  expect(simulation.contentChecked.flat()).not.toContain(unrelated.outputPath);
  simulation.readable.set(saved.outputPath, { ...original, contentSha256: "b".repeat(64) });
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(primary).toContainText("离线阅读");
  await expect(primary).toHaveAttribute("href", /viewer\/local\/detail-resume$/);
  await expect(page.locator(".book-position")).not.toContainText("55%");
  simulation.readable.delete(saved.outputPath);
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(primary).toHaveCount(0);
  await expect(page.locator(".offline-books")).toHaveCount(0);
});
