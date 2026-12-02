import type { LocalDownloadTask } from "../../src/domain/local-download";
import type { ResourceItem } from "../../src/domain/resource";
import { test, expect } from "./fixtures";

test("MangaDex catalogues can reuse a chapter ID and title without overwriting a CBZ or changing its owner", async ({ page }) => {
  const mangaId = "f47ac10b-58cc-4372-a567-0e02b2c3d479";
  const chapterId = "3d740aac-f57f-4211-a966-0654d2a5894e";
  const rawId = `mangadex:${mangaId}:${chapterId}`;
  const sharedLink = `https://mangadex.org/chapter/${chapterId}`;
  const title = "沿海札记";
  const chapter = "海边";
  const catalogues = [
    { id: "manga-east", endpoint: "https://manga-east.fixture.test" },
    { id: "manga-west", endpoint: "https://manga-west.fixture.test" },
  ];
  const prepared: string[] = [];
  for (const catalogue of catalogues) {
    await page.route(`${catalogue.endpoint}/**`, (route) => {
      const { pathname } = new URL(route.request().url());
      const manga = { id: mangaId, attributes: { title: { zh: title } } };
      if (pathname === "/manga") return route.fulfill({ json: { result: "ok", data: [manga] } });
      if (pathname === `/manga/${mangaId}`) return route.fulfill({ json: { result: "ok", data: manga } });
      if (pathname === `/manga/${mangaId}/feed`) return route.fulfill({ json: { result: "ok", total: 1, data: [{
        id: chapterId, attributes: { chapter: "7", title: chapter, translatedLanguage: "zh", pages: 1 },
      }] } });
      if (pathname === `/at-home/server/${chapterId}`) {
        prepared.push(catalogue.id);
        return route.fulfill({ json: { result: "ok", baseUrl: catalogue.endpoint, chapter: { hash: "fixture", data: ["page.png"] } } });
      }
      return route.fallback();
    });
  }
  await page.route("**/src/infrastructure/manga/tauri-manga-chapter-service.ts", (route) => route.fulfill({
    contentType: "text/javascript",
    body: `export function createMangaChapterService() { return { async downloadAndPackage({ outputPath, imageUrls }) {
      return { outputPath, imagePaths: imageUrls, pageCount: imageUrls.length };
    } }; }`,
  }));
  await page.addInitScript((catalogues) => {
    const stamp = "2026-12-02T00:00:00Z";
    localStorage.setItem("acgn-hub.resource-source-migration.v18", "1");
    localStorage.setItem("acgn-hub.source-configs.v1", JSON.stringify(catalogues.map(({ id, endpoint }) => ({
      id, type: "mangadex", name: id, url: endpoint, enabled: true, createdAt: stamp, updatedAt: stamp,
    }))));
    localStorage.setItem("acgn-hub.settings.v1", JSON.stringify({ incomingDirectory: "D:\\ACGN-E2E\\Incoming", obsidianEbookDirectory: "D:\\ACGN-E2E\\Books" }));
  }, catalogues);

  const detailUrls: string[] = [];
  const owners: string[] = [];
  const rows = page.locator(".subject-resource-item");
  for (const catalogue of catalogues) {
    await page.goto(`/#/resources?type=manga&sourceId=${catalogue.id}&q=${encodeURIComponent(title)}`);
    await page.getByRole("button", { name: "搜索来源", exact: true }).click();
    const candidate = page.getByRole("region", { name: "来源作品候选" }).getByRole("article");
    await candidate.getByRole("button", { name: `选择 ${title} 并查看资源`, exact: true }).click();
    await expect(page.getByRole("heading", { level: 1, name: title, exact: true })).toBeVisible();
    await expect(rows).toHaveCount(1);
    await expect(rows).toContainText(chapter);
    detailUrls.push(page.url());
    owners.push(decodeURIComponent(new URL(page.url()).hash.slice("#/media/".length)));
    await rows.getByRole("button", { name: /下载/ }).click();
    await expect(page.getByText(/已生成 CBZ/)).toBeVisible();
  }
  expect(new Set(owners).size).toBe(2);
  expect(prepared).toEqual(catalogues.map(({ id }) => id));

  await page.goto(detailUrls[0]);
  await expect(rows).toHaveCount(1);
  await expect(rows).toContainText(chapter);
  await expect(page.getByRole("combobox", { name: "资源来源", exact: true })).toHaveValue(`mangadex:${catalogues[0].endpoint}`);
  expect(prepared).toHaveLength(2);
  const saved = await page.evaluate(() => ({
    resources: JSON.parse(localStorage.getItem("acgn-hub.resources.v1") ?? "[]") as ResourceItem[],
    tasks: JSON.parse(localStorage.getItem("acgn-hub.local-download-tasks.v1") ?? "[]") as LocalDownloadTask[],
  }));
  expect(saved.resources).toHaveLength(2);
  expect(saved.tasks).toHaveLength(2);
  for (const [index, catalogue] of catalogues.entries()) {
    expect(saved.resources).toContainEqual(expect.objectContaining({ id: rawId, mediaId: owners[index],
      sourceId: `mangadex:${catalogue.endpoint}`, targetUrl: sharedLink, title: expect.stringContaining(chapter) }));
    expect(saved.tasks).toContainEqual(expect.objectContaining({ stage: "completed", reading: expect.objectContaining({
      mediaId: owners[index], resourceId: rawId, seriesTitle: title,
    }) }));
  }
  const paths = saved.tasks.map(({ outputPath }) => outputPath.toLowerCase());
  expect(paths.every((path) => path.endsWith(".cbz"))).toBe(true);
  expect(new Set(paths).size).toBe(2);
});
