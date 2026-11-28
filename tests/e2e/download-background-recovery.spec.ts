import type { DownloadTask } from "../../src/domain/download";
import { expect, test } from "./fixtures";

const gid = "1234567890abcdef";
const endpoint = "http://127.0.0.1:16800/jsonrpc";
const directory = "D:\\ACGN-E2E\\Incoming";
const filename = "待确认任务.zip";
const output = "D:/ACGN-E2E/Incoming/" + filename;

test.describe("background aria2 submission recovery", () => {
  for (const state of ["failed", "cancelled"] as const) {
    test(`checks a ${state} reservation after the user leaves Downloads`, async ({ page, mockNetwork }) => {
      const sourceUrl = "https://www.letmoe.com/resource/12345?acgn_file=678";
      const task: DownloadTask = {
        id: "background-reservation", sourceUrl, dedupeKey: sourceUrl, directory, filename,
        resourceId: "letmoe:https://www.letmoe.com:111:12345:678", protocol: "http", engineId: "aria2", engineEndpoint: endpoint,
        state, pendingAria2: { id: gid, filenames: [filename] }, totalBytes: 0, completedBytes: 0, speedBytesPerSecond: 0,
        files: [], createdAt: "2026-11-27", updatedAt: "2026-11-27",
      };
      mockNetwork.aria2StatusErrors.set(gid, `GID ${gid} is not found`);
      await page.addInitScript(({ task, directory }) => {
        if (!localStorage.getItem("acgn-hub.download-tasks.v1")) localStorage.setItem("acgn-hub.download-tasks.v1", JSON.stringify([task]));
        localStorage.setItem("acgn-hub.settings.v1", JSON.stringify({ incomingDirectory: directory, pollIntervalMs: 1000, autoRenameDownloads: false }));
        sessionStorage.setItem("acgn-hub.aria2-secret", "background-fixture-secret");
      }, { task, directory });

      await page.goto("/#/downloads");
      await expect(page.locator("article.task-row").filter({ hasText: filename })).toBeVisible();
      await expect.poll(() => mockNetwork.calls.some((call) => call.method === "aria2.tellStatus" && call.params.includes(gid))).toBe(true);
      await page.getByRole("navigation", { name: "主导航" }).getByRole("link", { name: "我的收藏" }).click();
      await expect(page).toHaveURL(/#\/library$/);

      mockNetwork.aria2StatusErrors.delete(gid);
      const completed = state === "failed";
      mockNetwork.aria2Statuses.set(gid, { status: completed ? "complete" : "active", files: [{ path: output }],
        totalLength: "1024", completedLength: completed ? "1024" : "512", downloadSpeed: completed ? "0" : "128" });

      const readTask = () => page.evaluate(() => (JSON.parse(localStorage.getItem("acgn-hub.download-tasks.v1") ?? "[]") as DownloadTask[])[0]);
      await expect.poll(async () => (await readTask())?.pendingAria2).toBeUndefined();
      expect(await readTask()).toMatchObject(completed
        ? { state: "completed", engineTaskId: gid, completedBytes: 1024, files: [output], sourceUrl }
        : { state: "cancelled", sourceUrl });
      expect(mockNetwork.calls.filter((call) => call.method === "aria2.addUri")).toHaveLength(0);
      expect(mockNetwork.calls.filter((call) => call.method === "aria2.forceRemove" && call.params.includes(gid))).toHaveLength(completed ? 0 : 1);
      await expect(page).toHaveURL(/#\/library$/);
    });
  }
});
