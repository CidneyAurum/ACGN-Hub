import { describe, expect, it } from "vitest";
import { resourceBookEdition } from "@/domain/book-reading-edition";
import type { DownloadTask } from "@/domain/download";
import type { LocalDownloadTask } from "@/domain/local-download";
import { buildViewerSeries } from "@/domain/viewer-series";
import { resourceBookUnitNumber, type ResourceItem } from "@/domain/resource";

const root = "D:\\ACGN-E2E\\Library";

function local(id: string, file: string, overrides: Partial<LocalDownloadTask> = {}): LocalDownloadTask {
  return {
    id, kind: "manga", title: file.replace(/\.cbz$/i, ""), sourceName: "漫画来源", directory: root,
    outputPath: `${root}\\${file}`, stage: "completed", completedUnits: 10, totalUnits: 10,
    createdAt: "2026-10-31T00:00:00Z", updatedAt: "2026-10-31T00:00:00Z", ...overrides,
  };
}

function engine(id: string, files: string[], overrides: Partial<DownloadTask> = {}): DownloadTask {
  return {
    id, engineId: "aria2", directory: root, sourceUrl: "https://fixture.example.test/file",
    protocol: "http", state: "completed", files, totalBytes: 100, completedBytes: 100,
    speedBytesPerSecond: 0, dedupeKey: id, createdAt: "2026-10-31T00:00:00Z", updatedAt: "2026-10-31T00:00:00Z", ...overrides,
  };
}

function series(current: { collection: "local" | "engine"; id: string; file?: string }, localTasks: LocalDownloadTask[], engineTasks: DownloadTask[] = []) {
  return buildViewerSeries({ localTasks, engineTasks, configuredRoots: [root], current,
    ownedLocalOutput: (id) => localTasks.find((task) => task.id === id)?.outputPath });
}

describe("viewer series grouping", () => {
  it("uses an explicit volume before stored ordering and rejects invalid ordering metadata", () => {
    expect(resourceBookUnitNumber({ volume: 2, chapter: 5, metadata: { volumeOrder: 7 } })).toBe(2);
    expect(resourceBookUnitNumber({ chapter: 5, metadata: { volumeOrder: 100_000 } })).toBe(100_000);
    for (const order of [0, -1, 2.5, 100_001, "2", NaN]) {
      expect(resourceBookUnitNumber({ volume: NaN, chapter: 0, episode: 3, metadata: { volumeOrder: order } })).toBe(0);
    }
    expect(resourceBookUnitNumber({ episode: 0, metadata: {} })).toBe(0);
  });

  it("keeps the selected EPUB quality while continuing past other copies of the current volume", () => {
    const tasks = [engine("one-default", [`${root}\\book-v1-default.epub`], { mediaId: "book", resourceId: "one-default" }),
      engine("one-orig", [`${root}\\book-v1-orig.epub`], { mediaId: "book", resourceId: "one-orig" }),
      engine("two", [`${root}\\book-v2.epub`], { mediaId: "book", resourceId: "two" })];
    const resources: ResourceItem[] = tasks.map((task) => ({ id: task.resourceId!, sourceId: "wenku8", sourceItemId: "1", mediaId: "book", title: "作品", protocol: "http", targetUrl: "https://example.test/" + task.id,
      metadata: { seriesTitle: "作品", volumeTitle: "第1卷", volumeOrder: task.id === "two" ? 2 : 1, imageQuality: task.id === "one-orig" ? "orig" : "default" }, createdAt: "2026-11-02" }));
    const input = { localTasks: [], engineTasks: tasks, resources, configuredRoots: [root], ownedLocalOutput: () => undefined };
    const selected = buildViewerSeries({ ...input, current: { collection: "engine", id: "one-orig" } });
    expect(selected.items.map((item) => item.id)).toEqual(["one-default", "one-orig", "two"]);
    expect(selected.items.map((item) => item.unitNumber)).toEqual([1, 1, 2]);
    expect(selected.items[selected.currentIndex].id).toBe("one-orig");
    expect(selected.next?.id).toBe("two");
    expect(selected.previous).toBeUndefined();
    expect(buildViewerSeries({ ...input, current: { collection: "engine", id: "one-default" } }).next?.id).toBe("two");
  });

  it("recovers the order of same-named legacy TXT volumes only from the exact saved work and resource", () => {
    const mediaId = "source:lnovel-fixture:7";
    const resources: ResourceItem[] = [
      { id: "r2", sourceId: "lnovel", sourceItemId: "7", mediaId: "other-work", title: "无关作品", protocol: "http",
        targetUrl: "https://example.test/r2", metadata: { volumeOrder: 30 }, createdAt: "2026-11-02" },
      ...[1, 2].map((order): ResourceItem => ({ id: `r${order}`, sourceId: "lnovel", sourceItemId: "7", mediaId, title: "作品", protocol: "http",
        targetUrl: `https://example.test/r${order}`, metadata: { volumeOrder: order }, createdAt: "2026-11-02" })),
    ];
    const localTasks = [
      local("two", "a.txt", { kind: "novel", reading: { mediaId, resourceId: "r2", seriesTitle: "作品", unitTitle: "第1卷" } }),
      local("one", "z.txt", { kind: "novel", reading: { mediaId, resourceId: "r1", seriesTitle: "作品", unitTitle: "第1卷", unitNumber: 1 } }),
    ];
    const input = { localTasks, engineTasks: [], resources, configuredRoots: [root],
      ownedLocalOutput: (id: string) => localTasks.find((task) => task.id === id)?.outputPath, current: { collection: "local", id: "one" } };
    const selected = buildViewerSeries(input);
    expect(selected.items.map(({ id, unitNumber }) => [id, unitNumber])).toEqual([["one", 1], ["two", 2]]);
    expect(selected.next?.id).toBe("two");
    expect(buildViewerSeries({ ...input, resources: resources.slice(0, 1) }).next).toBeUndefined();
  });

  it("requires an explicit choice for an ambiguous adjacent volume without skipping it", () => {
    const tasks = [1, 2, 2, 3].map((unit, index) => local(`record-${index}`, `volume-${unit}-${index}.txt`, {
      kind: "novel", reading: { mediaId: "book", editionId: "source:book", seriesTitle: "作品", unitNumber: unit, unitTitle: `第${unit}卷` },
    }));
    const first = series({ collection: "local", id: "record-0" }, tasks);
    expect(first.items).toHaveLength(4);
    expect(first.next).toBeUndefined();
    const last = series({ collection: "local", id: "record-3" }, tasks);
    expect(last.previous).toBeUndefined();
    // Once the reader explicitly chooses either second volume, its unambiguous
    // neighbours become usable; the other copy never becomes the next volume.
    for (const id of ["record-1", "record-2"]) {
      const chosen = series({ collection: "local", id }, tasks);
      expect(chosen.previous?.id).toBe("record-0");
      expect(chosen.next?.id).toBe("record-3");
    }
  });

  it("continues source EPUB volumes by saved volume identity even after files are renamed", () => {
    const mediaId = "source:catalogue:1";
    const sourceDisplayName = { type: "wenku8_epub", catalogue: "a".repeat(64), itemId: "1" };
    const tasks = [engine("two", [`${root}\\后来改的名字.epub`], { mediaId, resourceId: "r2" }),
      engine("one", [`${root}\\1-v01.epub`], { mediaId, resourceId: "r1" }),
      engine("other", [`${root}\\同作品其它译本.epub`], { mediaId, resourceId: "r3" })];
    const resource = (id: string, volume: number, sourceId = "wenku8"): ResourceItem => ({ id, sourceId, sourceItemId: "1", mediaId, title: "文学少女", protocol: "http", targetUrl: "https://example.test/" + id, volume,
      metadata: { seriesTitle: "文学少女", volumeTitle: volume === 1 ? "渴望死亡的小丑" : "渴求真爱的幽灵", sourceDisplayName }, createdAt: "2026-11-02" });
    const resources = [resource("r1", 1), resource("r2", 2), resource("r3", 3, "other-edition")];
    const input = { localTasks: [], engineTasks: tasks, resources, configuredRoots: [root], current: { collection: "engine", id: "one" }, ownedLocalOutput: () => undefined };
    expect(buildViewerSeries(input)).toMatchObject({ title: "文学少女", sourceDisplayName, currentIndex: 0, next: { id: "two", unitNumber: 2 } });
    expect(buildViewerSeries(input).items.map((item) => item.id)).toEqual(["one", "two"]);
    const unassociated = buildViewerSeries({ ...input, resources: resources.map((item) => ({ ...item, mediaId: "unrelated" })) });
    expect(unassociated.sourceDisplayName).toBeUndefined();
    expect(unassociated.items.every((item) => item.unitNumber === undefined && item.unitTitle === undefined)).toBe(true);
  });
  it("sorts explicit manga chapters numerically and exposes next/previous routes", () => {
    const tasks = [
      local("ch10", "安達與島村 - 第10话.cbz", { reading: { mediaId: "bgm:1", seriesTitle: "安達與島村", unitTitle: "第10话", unitNumber: 10 } }),
      local("ch2", "安達與島村 - 第02话.cbz", { reading: { mediaId: "bgm:1", seriesTitle: "安達與島村", unitTitle: "第02话", unitNumber: 2 } }),
      local("ch1", "安達與島村 - 第01话.cbz", { reading: { mediaId: "bgm:1", seriesTitle: "安達與島村", unitTitle: "第01话", unitNumber: 1 } }),
    ];
    const result = series({ collection: "local", id: "ch2" }, tasks);
    expect(result.title).toBe("安達與島村");
    expect(result.items.map((item) => item.id)).toEqual(["ch1", "ch2", "ch10"]);
    expect(result.currentIndex).toBe(1);
    expect(result.previous?.id).toBe("ch1");
    expect(result.next).toMatchObject({ id: "ch10", route: { path: "/viewer/local/ch10" } });
  });

  it("does not bridge different media IDs, seasons, or same-looking titles", () => {
    const tasks = [
      local("one", "作品 - 第01话.cbz", { reading: { mediaId: "media:one", seriesTitle: "作品", unitNumber: 1 } }),
      local("two", "作品 - 第02话.cbz", { reading: { mediaId: "media:one", seriesTitle: "作品", unitNumber: 2 } }),
      local("other", "作品 - 第03话.cbz", { reading: { mediaId: "media:other", seriesTitle: "作品", unitNumber: 3 } }),
      local("season", "作品 S02E01.cbz", { reading: { mediaId: "media:one", seriesTitle: "作品", unitNumber: 1 } }),
      local("other-title", "作品！ - 第04话.cbz", { reading: { seriesTitle: "作品！", unitNumber: 4 } }),
    ];
    const result = series({ collection: "local", id: "one" }, tasks);
    expect(result.items.map((item) => item.id)).toEqual(["one", "two"]);
  });

  it("keeps downloads from different catalogues separate when their local source and edition IDs match", () => {
    const sourceDisplayName = { type: "copymanga", catalogue: "a".repeat(64), itemId: "work" } as const;
    const reading = { mediaId: "source:catalogue:work", editionId: "catalogue-work", seriesTitle: "作品" };
    const tasks = [
      local("first", "第1话.cbz", { reading: { ...reading, sourceDisplayName, unitNumber: 1 } }),
      local("second", "第2话.cbz", { reading: { ...reading, sourceDisplayName, unitNumber: 2 } }),
      local("other", "第3话.cbz", { reading: { ...reading, sourceDisplayName: { ...sourceDisplayName, catalogue: "b".repeat(64) }, unitNumber: 3 } }),
      local("legacy1", "第4话.cbz", { reading: { ...reading, unitNumber: 4 } }),
      local("legacy2", "第5话.cbz", { reading: { ...reading, unitNumber: 5 } }),
    ];
    const first = series({ collection: "local", id: "first" }, tasks);
    expect(first.sourceDisplayName).toEqual(sourceDisplayName);
    expect(first.items.map(({ id }) => id)).toEqual(["first", "second"]);
    expect(series({ collection: "local", id: "other" }, tasks).items.map(({ id }) => id)).toEqual(["other"]);
    expect(series({ collection: "local", id: "legacy1" }, tasks).items.map(({ id }) => id)).toEqual(["legacy1", "legacy2"]);
  });

  it("keeps simplified/traditional legacy titles separate when no authoritative association exists", () => {
    const tasks = [
      local("simplified", "葬送的芙莉莲 - 第01话.cbz"),
      local("traditional", "葬送的芙莉蓮 - 第02话.cbz"),
    ];
    expect(series({ collection: "local", id: "simplified" }, tasks).items.map((item) => item.id)).toEqual(["simplified"]);
    expect(series({ collection: "local", id: "traditional" }, tasks).items.map((item) => item.id)).toEqual(["traditional"]);
  });

  it("excludes incomplete, unowned, unsupported and old same-path records", () => {
    const tasks = [
      local("current", "作品 - 第01话.cbz", { reading: { seriesTitle: "作品", unitNumber: 1 } }),
      local("pending", "作品 - 第02话.cbz", { stage: "packaging", reading: { seriesTitle: "作品", unitNumber: 2 } }),
      local("stale", "作品 - 第03话.cbz", { reading: { seriesTitle: "作品", unitNumber: 3 } }),
      local("text", "作品 - 第04话.txt", { kind: "novel", reading: { seriesTitle: "作品", unitNumber: 4 } }),
    ];
    const result = buildViewerSeries({ localTasks: tasks, engineTasks: [], configuredRoots: [root], current: { collection: "local", id: "current" },
      ownedLocalOutput: (id) => id === "stale" ? `${root}\\new-owner.cbz` : tasks.find((task) => task.id === id)?.outputPath });
    expect(result.items.map((item) => item.id)).toEqual(["current"]);
  });

  it("groups a completed engine batch only through registered outputs and a shared media ID", () => {
    const files = [`${root}\\Show [01].mp4`, `${root}\\Show [10].mp4`, `${root}\\Show [02].mp4`, `${root}\\install.exe`];
    const task = engine("batch", files, { mediaId: "anime:show", filename: "Show" });
    const result = series({ collection: "engine", id: "batch", file: files[1] }, [], [task]);
    expect(result.items.map((item) => item.path)).toEqual([files[0], files[2], files[1]]);
    expect(result.items.every((item) => item.route.query?.file === item.path)).toBe(true);
    expect(result.next).toBeUndefined();
  });

  it("uses explicit per-file titles to isolate a mixed engine batch even when it has a media ID", () => {
    const first = `${root}\\纸城 - EP01.mp4`;
    const other = `${root}\\灯塔 - EP02.mp4`;
    const unknown = `${root}\\EP03.mp4`;
    const next = `${root}\\纸城 - EP04.mp4`;
    const otherFolder = `${root}\\另一版本\\纸城 - EP04.mp4`;
    const task = engine("batch", [first, other, unknown, next, otherFolder], { mediaId: "anime:paper-city" });
    const separate = engine("separate", [`${root}\\纸城 - EP05.mp4`], { mediaId: task.mediaId });
    const grouped = series({ collection: "engine", id: task.id, file: first }, [], [task, separate]);
    expect(grouped.items.map(({ path }) => path)).toEqual([first, next]);
    expect(grouped.next?.path).toBe(next);
    for (const file of [other, unknown]) {
      const current = series({ collection: "engine", id: task.id, file }, [], [task, separate]);
      expect(current.items.map(({ path }) => path)).toEqual([file]);
      expect(current.next).toBeUndefined();
    }
    expect(series({ collection: "engine", id: separate.id }, [], [task, separate]).items.map(({ id }) => id)).toEqual([separate.id]);
  });

  it("does not merge bare numbered files from separate tasks or an untrusted directory", () => {
    const first = engine("first", [`${root}\\01.mp4`], { mediaId: undefined });
    const second = engine("second", [`${root}\\02.mp4`], { mediaId: undefined });
    expect(series({ collection: "engine", id: "first" }, [], [first, second]).items.map((item) => item.id)).toEqual(["first"]);
    const outside = engine("outside", ["D:\\Other\\03.mp4"]);
    expect(series({ collection: "engine", id: "outside" }, [], [outside]).items).toEqual([]);
  });

  it("rejects arbitrary current file paths and invalid current routes", () => {
    const task = local("one", "作品 - 第01话.cbz", { reading: { seriesTitle: "作品", unitNumber: 1 } });
    expect(series({ collection: "local", id: "one", file: task.outputPath }, [task]).items).toEqual([]);
    expect(series({ collection: "local", id: "one", file: "D:\\Secrets\\outside.cbz" }, [task]).items).toEqual([]);
    expect(series({ collection: "other" as "local", id: "one" }, [task]).items).toEqual([]);
  });

  it("groups explicit legacy title separators but preserves season and volume boundaries", () => {
    const tasks = [local("one", "安達與島村 - 第01话.cbz", { title: "安達與島村 · 第01话" }),
      local("two", "安達與島村 - 第02话.cbz", { title: "安達與島村 · 第02话" }),
      local("volume", "安達與島村 - 第01卷.cbz"),
      local("season", "安達與島村 第二季 - 第03话.cbz"),
      local("prefix", "安達與島村2 - 第04话.cbz"),
      local("nodelimiter", "安達與島村第05话.cbz")];
    expect(series({ collection: "local", id: "one" }, tasks).items.map((item) => item.id)).toEqual(["one", "two"]);
    expect(series({ collection: "local", id: "nodelimiter" }, tasks).items.map((item) => item.id)).toEqual(["nodelimiter"]);
  });

  it("keeps same-title legacy novels in separate folders and recognises Windows aliases for the same folder", () => {
    const tasks = [
      local("first", "版本甲\\作品 - 第01卷.txt", { kind: "novel", title: "作品 - 第01卷" }),
      local("different-edition", "版本乙\\作品 - 第02卷.txt", { kind: "novel", title: "作品 - 第02卷" }),
      local("same-edition", "unused.txt", {
        kind: "novel", title: "作品 - 第03卷", outputPath: `${root.toLowerCase().replace(/\\/g, "/")}/版本甲/作品 - 第03卷.txt`,
      }),
    ];
    const result = series({ collection: "local", id: "first" }, tasks);
    expect(result.items.map(({ id }) => id)).toEqual(["first", "same-edition"]);
    expect(result.next?.id).toBe("same-edition");
  });

  it("continues books across folders only with edition evidence, not a shared catalogue work ID alone", () => {
    const bookEdition = resourceBookEdition({ sourceId: "lnovel:https://fixture.example.test", sourceItemId: "book", metadata: {} });
    for (const bookKind of ["novel", "manga"] as const) {
      const ext = bookKind === "novel" ? "txt" : "cbz";
      const tasks = [1, 2].map((number) => local(`part-${number}`, `文件夹${number}\\改名.${ext}`, {
        kind: bookKind, reading: { mediaId: "catalogue:book", seriesTitle: "作品", unitNumber: number, unitTitle: `第${number}卷` },
      }));
      const current = { collection: "local", id: "part-1" } as const;
      expect(series(current, tasks).next).toBeUndefined();
      expect(series(current, tasks.map((task) => ({ ...task, reading: { ...task.reading!, bookEdition } }))).next?.id).toBe("part-2");
    }
  });

  it("keeps TXT and EPUB on separate tracks until exact source edition metadata links them", () => {
    const tasks = [
      local("first", "作品 - 第01卷.txt", { kind: "novel" }),
      local("second-epub", "作品 - 第02卷.epub", { kind: "novel" }),
      local("third", "作品 - 第03卷.txt", { kind: "novel" }),
    ];
    const current = { collection: "local", id: "first" } as const;
    expect(series(current, tasks).items.map(({ id }) => id)).toEqual(["first", "third"]);
    expect(series(current, tasks).next?.id).toBe("third");
    const bookEdition = resourceBookEdition({ sourceId: "books:https://fixture.example.test", sourceItemId: "work", metadata: {} });
    const verified = tasks.map((task, index) => ({ ...task, reading: { mediaId: "catalogue:work", seriesTitle: "作品", unitNumber: index + 1, bookEdition } }));
    expect(series(current, verified).next?.id).toBe("second-epub");
  });

  it("leaves continuation to explicit selection when completed tasks share the same registered file", () => {
    const secondVolume = `${root}\\作品 - Vol.02.txt`;
    const tasks = [
      engine("first", [`${root}\\作品 - Vol.01.txt`], { mediaId: "book" }),
      engine("second", [secondVolume], { mediaId: "book" }),
      engine("third", [`${root}\\作品 - Vol.03.txt`], { mediaId: "book" }),
      engine("old-owner", [secondVolume.toLowerCase().replace(/\\/g, "/")], { mediaId: "other-book" }),
    ];
    const first = series({ collection: "engine", id: "first" }, [], tasks);
    expect(first.items.map(({ id }) => id)).toEqual(["first", "second", "third"]);
    expect(first.next).toBeUndefined();
    const second = series({ collection: "engine", id: "second" }, [], tasks);
    expect(second.previous).toBeUndefined();
    expect(second.next).toBeUndefined();
    expect(series({ collection: "engine", id: "third" }, [], tasks).previous).toBeUndefined();
  });

  it("keeps differing names and resolution tags out of an unassociated engine batch", () => {
    const files = [`${root}\\Show EP01.mp4`, `${root}\\Show EP02.mp4`, `${root}\\Other EP03.mp4`, `${root}\\Show [1080].mp4`];
    const task = engine("batch", files);
    expect(series({ collection: "engine", id: "batch", file: files[0] }, [], [task]).items.map((item) => item.path)).toEqual(files.slice(0, 2));
    expect(series({ collection: "engine", id: "batch", file: files[2] }, [], [task]).items.map((item) => item.path)).toEqual([files[2]]);
  });

  it("does not bridge numbered files in separate folders of an unassociated engine batch", () => {
    const files = [`${root}\\TV\\EP01.mp4`, `${root}\\TV\\EP02.mp4`, `${root}\\OVA\\EP03.mp4`];
    const task = engine("batch", files);
    const result = series({ collection: "engine", id: "batch", file: files[1] }, [], [task]);
    expect(result.items.map(({ path }) => path)).toEqual(files.slice(0, 2));
    expect(result.next).toBeUndefined();
  });

  it("does not bridge season-marked files when authoritative metadata omits a season field", () => {
    const tasks = [
      local("s1", "作品 S01E01.cbz", { reading: { mediaId: "m", seriesTitle: "作品", unitNumber: 1 } }),
      local("s2", "作品 S02E01.cbz", { reading: { mediaId: "m", seriesTitle: "作品", unitNumber: 1 } }),
    ];
    expect(series({ collection: "local", id: "s1" }, tasks).items.map((item) => item.id)).toEqual(["s1"]);
  });

  it("never merges known distinct editions or legacy no-edition records of the same work", () => {
    const tasks = [
      local("new1", "new1.cbz", { reading: { mediaId: "m", editionId: "copy:new", seriesTitle: "安達與島村", unitNumber: 1 } }),
      local("new2", "new2.cbz", { reading: { mediaId: "m", editionId: "copy:new", seriesTitle: "安達與島村", unitNumber: 2 } }),
      local("old", "old.cbz", { reading: { mediaId: "m", editionId: "copy:old", seriesTitle: "安達與島村", unitNumber: 3 } }),
      local("legacy", "安達與島村 - 第04话.cbz", { reading: { mediaId: "m", seriesTitle: "安達與島村", unitNumber: 4 } }),
    ];
    expect(series({ collection: "local", id: "new1" }, tasks).items.map((item) => item.id)).toEqual(["new1", "new2"]);
    expect(series({ collection: "local", id: "old" }, tasks).items.map((item) => item.id)).toEqual(["old"]);
    expect(series({ collection: "local", id: "legacy" }, tasks).items.map((item) => item.id)).toEqual(["legacy"]);
  });

  it("keeps the captured translation track when the same chapter's resource record changes", () => {
    const a = "8469dc76-f690-483b-a59f-8e8792dde926";
    const b = "fe7f7131-be5e-4d74-bf57-32224abce4a6";
    const make = (id: string, chapter: number, language: string, groups: string[]): ResourceItem => ({
      id, mediaId: "bangumi:1", sourceId: "mangadex:https://api.mangadex.org", sourceItemId: "book",
      title: "作品", chapter, protocol: "http", targetUrl: `https://example.test/${id}`, createdAt: "2026-12-02",
      metadata: { translatedLanguage: language, scanlationGroupIds: groups, seriesTitle: "作品" },
    });
    const start = make("one", 1, "zh", [a, b]);
    const differentGroup = make("two", 2, "zh", [a]);
    const differentLanguage = make("three", 3, "zh-tw", [a, b]);
    const next = make("four", 4, "zh", [b, a, b]);
    const noGroups = make("five", 5, "zh", []);
    const unknown = make("six", 6, "zh", []);
    delete unknown.metadata.scanlationGroupIds;
    expect(resourceBookEdition(unknown)).not.toBe(resourceBookEdition(noGroups));
    const locals = [start, differentGroup, differentLanguage, next].map((r) => local(r.id, `${r.id}.cbz`, {
      reading: { mediaId: r.mediaId, resourceId: r.id, unitNumber: r.chapter, seriesTitle: r.title, bookEdition: resourceBookEdition(r) },
    }));
    const result = buildViewerSeries({ localTasks: locals, engineTasks: [], configuredRoots: [root],
      resources: [make("one", 1, "zh-tw", [a, b]), differentGroup, differentLanguage, next],
      current: { collection: "local", id: "one" }, ownedLocalOutput: (id) => locals.find((task) => task.id === id)?.outputPath });
    expect(result.items.map(({ id }) => id)).toEqual(["one", "four"]);
    expect(result.next?.id).toBe("four");
  });

  it("separates different CopyManga groups and account revisions without tracking credentials", () => {
    const base = { id: "copy", type: "copymanga" as const, name: "拷贝漫画", url: "https://example.test", enabled: true,
      token: "fixture-secret", endpointRevision: "first", createdAt: "2026-12-02", updatedAt: "2026-12-02" };
    const copy = { sourceId: "copymanga:https://example.test", sourceItemId: "work", metadata: { groupWord: "main" } };
    const edition = resourceBookEdition(copy, base);
    expect(edition).toBeTruthy();
    expect(edition).not.toContain(base.token);
    expect(resourceBookEdition({ ...copy, metadata: { groupWord: "extras" } }, base)).not.toBe(edition);
    expect(resourceBookEdition(copy, { ...base, endpointRevision: "second" })).not.toBe(edition);
    expect(resourceBookEdition({ ...copy, metadata: { ...copy.metadata, bookEdition: edition } })).toBe(edition);
  });

  it("keeps unknown units in a confirmed association with stable natural filename order", () => {
    const tasks = [local("ten", "special10.cbz", { reading: { mediaId: "manga:one", seriesTitle: "作品" } }),
      local("two", "special2.cbz", { reading: { mediaId: "manga:one", seriesTitle: "作品" } }),
      local("one", "第1话.cbz", { reading: { mediaId: "manga:one", seriesTitle: "作品", unitNumber: 1 } })];
    const result = series({ collection: "local", id: "two" }, tasks);
    expect(result.items.map((item) => item.id)).toEqual(["one", "two", "ten"]);
    expect(result.next?.id).toBe("ten");
  });

  it("matches a confirmed engine episode and generated local episode without crossing media kinds", () => {
    const tasks = [local("local", "作品 - 第01话.mp4", { kind: "video", reading: { mediaId: "anime:one", seriesTitle: "作品", unitNumber: 1 } }),
      local("comic", "作品 - 第02话.cbz", { reading: { mediaId: "anime:one", seriesTitle: "作品", unitNumber: 2 } })];
    const downloaded = engine("engine", [`${root}\\作品 - EP02.mkv`], { mediaId: "anime:one" });
    expect(series({ collection: "local", id: "local" }, tasks, [downloaded]).items.map((item) => item.id)).toEqual(["local", "engine"]);
  });

  it("rejects lexical traversal/outside-root local ownership even when the callback returns it", () => {
    for (const outputPath of ["D:\\Elsewhere\\作品 - 第02话.cbz", `${root}\\..\\Outside\\作品 - 第02话.cbz`, "relative.cbz"]) {
      const task = local("unsafe", "unused.cbz", { outputPath, reading: { seriesTitle: "作品", unitNumber: 2 } });
      expect(series({ collection: "local", id: "unsafe" }, [task]).items).toEqual([]);
    }
  });
});
