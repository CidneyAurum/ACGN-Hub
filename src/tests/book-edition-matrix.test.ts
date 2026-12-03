import { describe, expect, it } from "vitest";
import { bookEditionRows, buildBookEditionGroups, type BookEditionResource } from "@/domain/book-edition-matrix";
import { resourceBookEdition } from "@/domain/book-reading-edition";
import type { LocalDownloadTask } from "@/domain/local-download";
import type { DownloadTask } from "@/domain/download";

const mediaId = "bangumi:421";
const root = "D:\\Books";
const createdAt = "2026-12-03";
const localTask: LocalDownloadTask = { id: "local", kind: "novel", title: "作品", sourceName: "纸城目录", directory: root,
  outputPath: `${root}\\纸城\\one.txt`, reading: { mediaId, seriesTitle: "纸城", unitTitle: "第一卷" },
  stage: "completed", completedUnits: 1, totalUnits: 1, createdAt, updatedAt: createdAt };
const engineTask: DownloadTask = { id: "engine", engineId: "aria2", sourceUrl: "https://example.test/book.txt", protocol: "http",
  directory: root, files: [], totalBytes: 0, completedBytes: 0, speedBytesPerSecond: 0, state: "paused", dedupeKey: "engine",
  createdAt, updatedAt: createdAt, mediaId };

function catalogue(sourceId: string, sourceName: string, id: string, title: string, format = "txt", volume?: number): BookEditionResource {
  return { sourceName, resource: { id: `${sourceId}:101:${id}`, sourceId, sourceItemId: "101", title, mediaId,
    targetUrl: `https://example.test/${id}.${format}`, protocol: "http", format, volume, createdAt, metadata: { volumeTitle: title } } };
}

function setup(options: Partial<Parameters<typeof buildBookEditionGroups>[0]> = {}) {
  return buildBookEditionGroups({ mediaId, kind: "novel", resources: [], localTasks: [], engineTasks: [],
    ownedLocalOutput: () => undefined, configuredRoots: [], ...options });
}

describe("book edition matrix", () => {
  it("uses explicit chapter titles ahead of LNovel listing offsets, preserving the missing volume and labelled alternatives", () => {
    const first = catalogue("lnovel:https://main.test", "甲目录", "801", "第一卷 旧港", "txt", 1);
    const third = catalogue("lnovel:https://main.test", "甲目录", "803", "第三卷 港灯", "txt", 2);
    const alternate = catalogue("wenku8_epub:https://other.test", "乙目录", "802", "第二卷 星图", "epub", 2);
    const group = setup({ resources: [first, third, alternate], localTasks: [{ ...localTask,
      reading: { ...localTask.reading!, bookEdition: resourceBookEdition(first.resource), resourceId: first.resource.id } }],
      ownedLocalOutput: () => localTask.outputPath });
    expect(group.map(({ completed }) => completed)).toEqual([1, 0]);
    expect(bookEditionRows("novel", group, group[0].key)).toMatchObject([
      { title: "第 1 卷", resources: [first], files: [{ id: "local" }], alternatives: [] },
      { title: "第 2 卷", resources: [], files: [], alternatives: [{ resource: alternate.resource, edition: expect.stringContaining("乙目录") }] },
      { title: "第 3 卷", resources: [third], files: [], alternatives: [] },
    ]);
  });

  it("merges only the owned book and the right resource with the selected edition", () => {
    const first = catalogue("lnovel:https://main.test", "甲目录", "801", "第一卷", "txt", 1);
    const groups = setup({ resources: [first], localTasks: [localTask, { ...localTask, id: "other", reading: { ...localTask.reading!, mediaId: "bangumi:other" } }],
      engineTasks: [{ ...engineTask, resourceId: first.resource.id }] });
    expect(groups).toHaveLength(1);
    expect(groups[0].units[0].files).toMatchObject([{ id: "engine", status: "paused" }]);
  });

  it("keeps manga chapter numbering apart from its printed volume and limits inferred gaps", () => {
    const makeChapter = (chapter: number, via: string) => {
      const entry = catalogue(`mangabz:${via}`, "漫画目录", String(chapter), `第${chapter}话`, "cbz", 1);
      entry.resource.chapter = chapter;
      return entry;
    };
    const groups = setup({ kind: "manga", resources: [makeChapter(8, "https://a.test"), makeChapter(9, "https://a.test"), makeChapter(10_000, "https://a.test")] });
    expect(bookEditionRows("manga", groups, groups[0].key).map(({ number }) => number)).toEqual([8, 9, 10_000]);
  });

  it("does not mark an unnumbered listing in another catalogue as an equivalent volume", () => {
    const first = catalogue("lnovel:https://main.test", "甲目录", "801", "第一卷 旧港", "txt", 1);
    const third = catalogue("lnovel:https://main.test", "甲目录", "803", "第三卷 港灯", "txt", 2);
    const bonus = catalogue("lnovel:https://other.test", "乙目录", "802", "番外 星图", "txt", 2);
    const groups = setup({ resources: [first, third, bonus] });
    const group = groups.find(({ label }) => label.startsWith("甲目录"))!;
    expect(bookEditionRows("novel", groups, group.key).find(({ number }) => number === 2)?.alternatives).toEqual([]);
  });
});
