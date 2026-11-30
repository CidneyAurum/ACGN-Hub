import { describe, expect, it, vi } from "vitest";
import { LetMoeSourceProvider, LETMOE_BASE } from "@/infrastructure/sources/letmoe-source-provider";
import type { JsonFetcher } from "@/infrastructure/metadata/json-transport";
import { resourceDedupeKey } from "@/domain/resource";
import { galgameResourceFacets, matchesGalgameResource } from "@/domain/galgame-resource";

const id = "letmoe:" + LETMOE_BASE;
const fileUrl = "https://dl.imoe.uk/letmoe/0d2b07a8-a1a6-4c5b-a388-cc9c5e4b5e04.zip";
const query = { keyword: "Fate/stay night", aliases: [], mediaType: "visual_novel" as const };
const game = { id: 572, name_en_us: query.keyword, name_ja_jp: query.keyword, release_date: "2004-01-30",
  catalog: { medium: "galgame", titles: [{ title: "命运之夜" }] } };
const edition = { id: 16273, game_id: 572, title: "PC 中文最终版 + 安卓KR版", game_name: query.keyword,
  resource_type: "game", status: "active", language: ["zh-cn"], platform: ["win", "and"], runtime: ["native-win", "kirikiroid2"],
  description_html: "<p>人工汉化整合版</p>", direct_mirror_count: 2, mirror_count: 2, file_size_bytes: 200,
  updated: "2026-11-25T07:38:31Z", checksum_blake3: "a".repeat(64) };
const archive = { mirror_id: 40091, state: "ready", file_count: 2, total_bytes: 8000,
  entries: [{ path: "Fate/Fate.exe", size: 7000 }, { path: "Fate/data.xp3", size: 1000 }], truncated: false };
type Routes = Record<string, unknown>;
function network(changes: Routes = {}) {
  const routes: Routes = {
    "/games?q=Fate%2Fstay%20night&page=1": { items: [game], total: 1 },
    "/games/572": game,
    "/games/572/resources?page=1": { items: [{ id: 16273 }], total: 1 },
    "/resources/16273": edition,
    "/resources/16273/files": { items: [archive, { ...archive, mirror_id: 40092, entries: [{ path: "Fate/data.xp3", size: 2000 }] }] },
    "/resources/16273/reveal": { resource_id: 16273, mirrors: [{ id: 40091, kind: "s3", url_or_s3_key: fileUrl }] },
    ...changes,
  };
  const fetcher = vi.fn<JsonFetcher>(async (url, init) => {
    expect(init.method).toBe("GET"); expect(init.credentials).toBe("omit");
    expect(init.body).toBeUndefined(); expect(init.headers).toEqual({ Accept: "application/json" });
    const path = url.slice((LETMOE_BASE + "/api/v1").length);
    if (!(path in routes)) throw new Error("Unexpected fixture request: " + path);
    return { status: 200, json: async () => routes[path] === null ? { code: 403, data: null } : { code: 0, data: routes[path] } };
  });
  return { fetcher, source: new LetMoeSourceProvider(undefined, { fetcher }), paths: () => fetcher.mock.calls.map(([url]) => url.replace(LETMOE_BASE + "/api/v1", "")) };
}

describe("LetMoe public game versions and real file acquisition", () => {
  it("searches names and verifies omitted aliases without accepting fuzzy unrelated results", async () => {
    const f = network({ ["/games?q=" + encodeURIComponent("命运之夜") + "&page=1"]: { items: [{ id: 572, name_en_us: query.keyword }, { id: 999, name_en_us: "Unrelated" }], total: 2 },
      "/games/999": { id: 999, name_en_us: "Another work" } });
    expect(await f.source.search(query)).toMatchObject([{ sourceItemId: "572", aliases: expect.arrayContaining(["命运之夜"]) }]);
    expect(await f.source.search({ ...query, keyword: "命运之夜" })).toMatchObject([{ sourceItemId: "572" }]);
    expect(f.paths()).not.toEqual(expect.arrayContaining([expect.stringContaining("reveal")]));
  });

  it("reuses alias detail requests across search terms and fills up to three detail slots", async () => {
    const summaries = [572, 573, 574, 575].map((gameId) => ({ id: gameId, name_en_us: `Unmatched label ${gameId}` }));
    const reads: number[] = [];
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const fetcher = vi.fn<JsonFetcher>(async (url) => {
      const path = new URL(url).pathname;
      if (path.endsWith("/games")) return { status: 200, json: async () => ({ code: 0, data: { items: summaries, total: 4 } }) };
      const gameId = Number(path.split("/").pop());
      reads.push(gameId);
      if (gameId === 572) await gate;
      return { status: 200, json: async () => ({ code: 0, data: { ...game, id: gameId } }) };
    });
    const pending = new LetMoeSourceProvider(undefined, { fetcher }).search({ ...query, aliases: ["命运之夜", "Fate Stay Night"] });
    try { await vi.waitFor(() => expect(reads).toEqual([572, 573, 574, 575])); }
    finally { release(); }
    expect((await pending).map((result) => result.sourceItemId)).toEqual(["572", "573", "574", "575"]);
    expect(fetcher.mock.calls.filter(([url]) => new URL(url).pathname.endsWith("/games"))).toHaveLength(3);
    expect(reads).toHaveLength(4);
  });

  it("uses only real Latin title tokens and keeps source pagination explicit", async () => {
    const f = network({ "/games?q=AIR&page=2": { items: [{ id: 999, name_en_us: "Hair" }], total: 50 }, "/games/999": { id: 999, name_en_us: "Hair" } });
    expect(await f.source.search({ ...query, keyword: "AIR", page: 2 })).toEqual([]);
    expect(f.paths()[0]).toBe("/games?q=AIR&page=2");
    await expect(f.source.search({ ...query, page: 201 })).rejects.toThrow("页码");
    await expect(f.source.search({ ...query, page: 0 })).rejects.toThrow("页码");
    expect(await f.source.search({ ...query, mediaType: "novel" })).toEqual([]);
  });

  it.each(["572", LETMOE_BASE + "/game/572"])("supports exact source work input %s", async (keyword) => {
    const f = network();
    expect(await f.source.search({ ...query, keyword })).toMatchObject([{ sourceItemId: "572" }]);
    expect(f.paths()).toEqual(["/games/572"]);
  });

  it("retains exact resource-page identity through work selection and only lists that version", async () => {
    const f = network();
    const [selected] = await f.source.search({ ...query, keyword: LETMOE_BASE + "/resource/16273" });
    expect(selected.sourceItemId).toBe("resource:16273");
    const files = await f.source.listResources(selected.sourceItemId);
    expect(files).toHaveLength(2);
    expect(files.map((file) => file.id)).toEqual([id + ":572:16273:40091", id + ":572:16273:40092"]);
    expect(new Set(files.map(resourceDedupeKey)).size).toBe(2);
    expect(f.paths().some((path) => path.includes("reveal") || path.includes("/resources?page="))).toBe(false);
    expect(f.paths().filter((path) => path === "/resources/16273")).toHaveLength(2); // Once per user action.
  });

  it("keeps stable file URLs and distinguishes mixed-platform mirrors without inventing file size or hashes", async () => {
    const f = network();
    const files = await f.source.listResources("572");
    expect(files).toHaveLength(2);
    expect(files[0]).toMatchObject({ targetUrl: LETMOE_BASE + "/resource/16273?acgn_file=40091", format: "ZIP", language: "简体中文",
      metadata: { downloadMode: "direct_file", needsFreshDownloadTarget: true, platforms: [], declaredPlatforms: ["win", "and"], fileCount: 2 } });
    expect(files[0].sizeBytes).toBeUndefined(); // total_bytes describes extracted contents, not the ZIP.
    expect(files[0].metadata.sourceHash).toBeUndefined(); // one resource hash cannot identify both mirrors.
    expect(galgameResourceFacets(files[0])).toMatchObject({ chinese: true, windows: false, content: "game", acquisition: "direct" });
    expect(f.paths()).not.toContain("/resources/16273/reveal");
  });

  it("separates machine translations, patches and external mirrors, suppressing blocked editions", async () => {
    const f = network({ "/games/572/resources?page=1": { items: [{ id: 16273 }, { id: 16274 }, { id: 16275 }, { id: 16276 }], total: 4 },
      "/resources/16273": { ...edition, mirror_count: 3 },
      "/resources/16274": { ...edition, id: 16274, title: "Gemini 机翻版", platform: ["win"], direct_mirror_count: 0, mirror_count: 1 },
      "/resources/16275": { ...edition, id: 16275, title: "中文补丁", resource_type: "patch", direct_mirror_count: 0, mirror_count: 1 },
      "/resources/16276": { ...edition, id: 16276, download_blocked_at: "2026-11-26" } });
    const files = await f.source.listResources("572");
    expect(files).toHaveLength(5);
    const machine = files.find((file) => file.metadata.letmoeResourceId === "16274")!;
    expect(machine.metadata.translationLabel).toContain("机器翻译");
    expect(machine.metadata.downloadMode).toBe("external_link");
    const patch = files.find((file) => file.metadata.letmoeResourceId === "16275")!;
    expect(matchesGalgameResource(patch, { chinese: false, windows: false, game: true, acquisition: "all" })).toBe(false);
    expect(files.some((file) => file.metadata.letmoeResourceId === "16276")).toBe(false);
    expect(f.paths().some((path) => path.includes("reveal"))).toBe(false);
  });

  it("does not label a declared non-machine translation as machine translated", async () => {
    const f = network({ "/resources/16273": { ...edition, title: "非机翻 人工汉化整合" } });
    const files = await f.source.listResources("resource:16273");
    expect(files[0].metadata.translationLabel).not.toContain("机器");
  });

  it.each([
    ["人工汉化 AI 超分高清版", "<p>采用 AI 提升画质，翻译采用原人工汉化。</p>"],
    ["人工汉化整合", "<p>附 AI 攻略和 Gemini 角色介绍，插画使用 AI 放大。</p>"],
    ["Gemini 与少女的故事", "<p>Gemini 是角色名。游戏由原汉化组制作中文文本。</p>"],
    ["人工汉化整合", "<p>禁止 AI 翻译，拒绝机翻转载。</p>"],
    ["非机翻 人工汉化", "<p>本版不是 AI 翻译，也没有使用机器翻译。</p>"],
    ["汉化来源待核实", "<p>是否 AI 翻译？请先到原站确认。</p>"],
    ["中文整合版", "<p>AI translation is prohibited. Machine translation is not used.</p>"],
  ])("does not infer machine translation from non-translation or negative text: %s", async (title, description_html) => {
    const f = network({ "/resources/16273": { ...edition, title, description_html } });
    const [file] = await f.source.listResources("resource:16273");
    expect(file.metadata.translationType).toBe("unknown");
    expect(matchesGalgameResource(file, { chinese: false, windows: false, game: false, acquisition: "all", excludeMachine: true })).toBe(true);
  });

  it.each([
    ["AI翻译整合版", "<p>人工校对。</p>"],
    ["Gemini4neon翻译 carbon校对", ""],
    ["DeepSeek 翻译版", ""],
    ["中文版", "<p>翻译：Gemini 2.5</p>"],
    ["机器翻译润色版", "<p>禁止二次 AI 翻译后转载。</p>"],
    ["中文版", "<p>Translated by GPT-4o, manually proofread.</p>"],
  ])("retains a positive machine-translation declaration: %s", async (title, description_html) => {
    const f = network({ "/resources/16273": { ...edition, title, description_html } });
    const [file] = await f.source.listResources("resource:16273");
    expect(file.metadata.translationType).toBe("machine");
    expect(matchesGalgameResource(file, { chinese: false, windows: false, game: false, acquisition: "all", excludeMachine: true })).toBe(false);
  });

  it("keeps contradictory translation identity claims unknown rather than claiming a human translation", async () => {
    const f = network({ "/resources/16273": { ...edition, title: "非机翻 人工汉化", description_html: "<p>本版由 Gemini 翻译。</p>" } });
    const [file] = await f.source.listResources("resource:16273");
    expect(file.metadata.translationType).toBe("unknown");
    expect(file.metadata.translationLabel).toBe("翻译方式见来源说明");
  });

  it("reads the exact game's resource pages, deduplicates repeats and does not query the broken game_id filter", async () => {
    const f = network({ "/games/572/resources?page=1": { items: [{ id: 16273 }], total: 2 },
      "/games/572/resources?page=2": { items: [{ id: 16273 }, { id: 16274 }], total: 2 },
      "/resources/16274": { ...edition, id: 16274, direct_mirror_count: 0, mirror_count: 1 } });
    const files = await f.source.listResources("572");
    expect(files).toHaveLength(3);
    expect(f.paths()).toContain("/games/572/resources?page=2");
    expect(f.paths().some((path) => path.includes("game_id="))).toBe(false);
  });

  it("reports further search pages using source totals and keeps explicit selections single-page", async () => {
    const f = network({ "/games?q=Fate%2Fstay%20night&page=1": { items: [game], total: 2 },
      "/games?q=Fate%2Fstay%20night&page=2": { items: [{ ...game, id: 573, name_en_us: "Fate/stay night REMASTERED" }], total: 2 } });
    expect(await f.source.searchPage(query)).toMatchObject({ items: [{ sourceItemId: "572" }], hasMore: true });
    expect(await f.source.searchPage({ ...query, page: 2 })).toMatchObject({ items: [{ sourceItemId: "573" }], hasMore: false });
    expect(await f.source.searchPage({ ...query, keyword: "572" })).toMatchObject({ hasMore: false });
    expect(await f.source.searchPage({ ...query, keyword: "572", page: 2 })).toEqual({ items: [], hasMore: false });
  });

  it("loads repeated version IDs only once even if a single source page contains duplicates", async () => {
    const f = network({ "/games/572/resources?page=1": { items: [{ id: 16273 }, { id: 16273 }], total: 1 } });
    expect(await f.source.listResources("572")).toHaveLength(2);
    expect(f.paths().filter((path) => path === "/resources/16273")).toHaveLength(1);
  });

  it("keeps available versions when one detail fails, while all-detail failure is an error", async () => {
    const f = network({ "/games/572/resources?page=1": { items: [{ id: 16273 }, { id: 16274 }], total: 2 }, "/resources/16274": null });
    const files = await f.source.listResources("572");
    expect(files).toHaveLength(2);
    expect(files.every((item) => item.metadata.partialResults === true)).toBe(true);
    expect(files[0].metadata.warnings).toEqual(expect.arrayContaining([expect.stringContaining("1 个版本")]));
    const failed = network({ "/resources/16273": null });
    await expect(failed.source.listResources("572")).rejects.toThrow("读取失败");
    expect(f.paths().some((path) => path.endsWith("reveal"))).toBe(false);
  });

  it("keeps a validated version's external page if its archive directory fails, never faking a file", async () => {
    const f = network({ "/resources/16273/files": null });
    const files = await f.source.listResources("resource:16273");
    expect(files).toHaveLength(1);
    expect(files[0]).toMatchObject({ targetUrl: LETMOE_BASE + "/resource/16273", metadata: { downloadMode: "external_link", partialResults: true } });
    expect(files[0].metadata.needsFreshDownloadTarget).toBeUndefined();
    expect(f.paths()).not.toContain("/resources/16273/reveal");
  });

  it("retains the first source resource page when loading a later page fails", async () => {
    const f = network({ "/games/572/resources?page=1": { items: [{ id: 16273 }], total: 2 }, "/games/572/resources?page=2": null });
    const files = await f.source.listResources("572");
    expect(files).toHaveLength(2);
    expect(files[0].metadata.warnings).toEqual(expect.arrayContaining([expect.stringContaining("后续版本目录")]));
  });

  it.each([
    [archive, { ...archive, mirror_id: 40092 }],
    [archive, { ...archive, mirror_id: 40092, state: "pending" }],
  ])("does not assign the primary archive's size or hash when declared mirror counts are stale", async (...archives) => {
    const f = network({ "/resources/16273": { ...edition, direct_mirror_count: 1, mirror_count: 1 }, "/resources/16273/files": { items: archives } });
    const files = await f.source.listResources("resource:16273");
    for (const file of files) { expect(file.sizeBytes).toBeUndefined(); expect(file.metadata.sourceHash).toBeUndefined(); }
  });

  it.each([undefined, "", "pending"])("does not offer files when resource status is not explicitly active: %s", async (status) => {
    const f = network({ "/resources/16273": { ...edition, status } });
    expect(await f.source.listResources("resource:16273")).toEqual([]);
    expect(f.paths()).not.toContain("/resources/16273/files");
    await expect(f.source.resolve(id + ":572:16273:40091")).rejects.toThrow("停止下载");
    expect(f.paths()).not.toContain("/resources/16273/reveal");
  });

  it("limits version requests to three concurrent reads while preserving source version order", async () => {
    const ids = [16273, 16274, 16275, 16276, 16277];
    const routes: Routes = { "/games/572/resources?page=1": { items: ids.map((id) => ({ id })), total: ids.length } };
    for (const value of ids) routes["/resources/" + value] = { ...edition, id: value, direct_mirror_count: 0, mirror_count: 1 };
    const f = network(routes);
    let active = 0; let maximum = 0;
    const gates: Array<() => void> = [];
    const source = new LetMoeSourceProvider(undefined, { fetcher: async (url, init) => {
      if (/\/resources\/\d+$/.test(url)) {
        active++; maximum = Math.max(maximum, active);
        await new Promise<void>((resolve) => gates.push(resolve));
        active--;
      }
      return f.fetcher(url, init);
    } });
    const pending = source.listResources("572");
    await vi.waitFor(() => expect(gates).toHaveLength(3));
    expect(maximum).toBe(3);
    gates[1](); gates[2]();
    await vi.waitFor(() => expect(gates).toHaveLength(5));
    gates[3](); gates[4](); gates[0]();
    const files = await pending;
    expect(files.map((item) => item.metadata.letmoeResourceId)).toEqual(ids.map(String));
    expect(maximum).toBe(3);
  });

  it("bounds a whole version load and returns its successful items when a native read never settles", async () => {
    const f = network({ "/games/572/resources?page=1": { items: [{ id: 16273 }, { id: 16274 }], total: 2 } });
    const source = new LetMoeSourceProvider(undefined, { operationTimeoutMs: 500, timeoutMs: 15000,
      fetcher: (url, init) => url.endsWith("/resources/16274") ? new Promise<never>(() => {}) : f.fetcher(url, init) });
    const files = await source.listResources("572");
    expect(files).toHaveLength(2);
    expect(files[0].metadata.partialResults).toBe(true);
    expect(f.paths().some((path) => path.includes("reveal"))).toBe(false);
  });

  it("does not turn user cancellation into a partial-result success", async () => {
    const controller = new AbortController();
    const f = network({ "/games/572/resources?page=1": { items: [{ id: 16273 }, { id: 16274 }], total: 2 } });
    const source = new LetMoeSourceProvider(undefined, { signal: controller.signal, fetcher: (url, init) => url.endsWith("/resources/16274") ? new Promise<never>(() => {}) : f.fetcher(url, init) });
    const pending = source.listResources("572");
    await vi.waitFor(() => expect(f.paths()).toContain("/resources/16273/files"));
    controller.abort(new Error("停止读取"));
    await expect(pending).rejects.toThrow("停止读取");
  });

  it("resolves a current mirror from a cold instance only on a requested download", async () => {
    const f = network();
    const target = await f.source.resolve(id + ":572:16273:40091");
    expect(target).toMatchObject({ protocol: "http", url: fileUrl, filename: expect.stringContaining("16273-40091.zip") });
    expect(f.paths()).toEqual(["/resources/16273", "/resources/16273/files", "/resources/16273/reveal"]);
    await f.source.resolve(id + ":572:16273:40091");
    expect(f.paths().filter((path) => path.endsWith("/reveal"))).toHaveLength(2);
  });

  it("external versions resolve to a clearly labelled source page without revealing download links", async () => {
    const f = network();
    expect(await f.source.resolve(id + ":572:16273:page")).toEqual({ protocol: "http", url: LETMOE_BASE + "/resource/16273" });
    expect(f.paths()).toEqual(["/resources/16273"]);
  });

  it.each([
    { "/resources/16273": { ...edition, game_id: 573 } },
    { "/resources/16273": { ...edition, status: "inactive" } },
    { "/resources/16273/files": { items: [{ ...archive, state: "pending" }] } },
    { "/resources/16273/files": { items: [archive, archive] } },
  ])("rejects changed, blocked or ambiguous files before reveal", async (changes) => {
    const f = network(changes);
    await expect(f.source.resolve(id + ":572:16273:40091")).rejects.toThrow();
    expect(f.paths().some((path) => path.endsWith("/reveal"))).toBe(false);
  });

  it.each(["https://dl.imoe.uk.evil.example/letmoe/file.zip", "http://dl.imoe.uk/letmoe/a.zip", "https://dl.imoe.uk/file.zip", fileUrl + "?token=secret", fileUrl + "#fragment", fileUrl.replace(".zip", ".exe")])("does not send unverified revealed URL %s to a downloader", async (url) => {
    const f = network({ "/resources/16273/reveal": { resource_id: 16273, mirrors: [{ id: 40091, kind: "s3", url_or_s3_key: url }] } });
    await expect(f.source.resolve(id + ":572:16273:40091")).rejects.toThrow("文件地址");
  });

  it("rejects a different reveal resource or an external mirror without guessing its link", async () => {
    for (const changed of [{ resource_id: 999, mirrors: [] }, { resource_id: 16273, mirrors: [{ id: 40091, kind: "external", url_or_s3_key: fileUrl }] }]) {
      const f = network({ "/resources/16273/reveal": changed });
      await expect(f.source.resolve(id + ":572:16273:40091")).rejects.toThrow();
    }
  });

  it("keeps distinct archive identities at the end of long download names", async () => {
    const f = network({ "/resources/16273": { ...edition, title: "很长的版本说明".repeat(90) } });
    const files = await f.source.listResources("resource:16273");
    const names = files.map((file) => String(file.metadata.downloadFileName));
    expect(names[0].length).toBeLessThanOrEqual(180);
    expect(names[0]).toMatch(/16273-40091\.zip$/); expect(names[1]).toMatch(/16273-40092\.zip$/);
    expect(names[0]).not.toBe(names[1]);
  });

  it("health checks never increase source download counts and failures remain visible", async () => {
    const f = network({ "/games?q=CLANNAD&page=1": { items: [], total: 0 } });
    expect(await f.source.healthCheck()).toMatchObject({ ok: true });
    expect(f.paths()).toEqual(["/games?q=CLANNAD&page=1"]);
    const failed = new LetMoeSourceProvider(undefined, { fetcher: async () => ({ status: 403, json: async () => ({}) }) });
    expect(await failed.healthCheck()).toMatchObject({ ok: false, message: expect.stringContaining("403") });
  });

  it("bounds native waits even when fetch or JSON does not settle", async () => {
    const never = new Promise<never>(() => {});
    const source = new LetMoeSourceProvider(undefined, { timeoutMs: 500, fetcher: async () => ({ status: 200, json: () => never }) });
    await expect(source.search({ ...query, keyword: "572" })).rejects.toThrow("超时");
    const controller = new AbortController();
    const aborted = new LetMoeSourceProvider(undefined, { signal: controller.signal, fetcher: () => never });
    const pending = aborted.search({ ...query, keyword: "572" });
    controller.abort(new Error("用户停止"));
    await expect(pending).rejects.toThrow("用户停止");
  });

  it("does not mistake an overall timeout during alias verification for an empty search", async () => {
    const f = network({ "/games?q=Fate%2Fstay%20night&page=1": { items: [{ id: 572, name_en_us: "Omitted alias" }], total: 1 } });
    const source = new LetMoeSourceProvider(undefined, { operationTimeoutMs: 500,
      fetcher: (url, init) => url.endsWith("/games/572") ? new Promise<never>(() => {}) : f.fetcher(url, init) });
    await expect(source.searchPage(query)).rejects.toThrow("超时");
  });

  it("reports failed alias verification if it cannot confirm any matching work", async () => {
    const f = network({ "/games?q=Fate%2Fstay%20night&page=1": { items: [{ id: 572, name_en_us: "Omitted alias" }], total: 1 }, "/games/572": null });
    await expect(f.source.searchPage(query)).rejects.toThrow("别名");
  });

  it("reports unreadable game summaries instead of showing an empty search", async () => {
    const f = network({ "/games?q=Fate%2Fstay%20night&page=1": { items: [{ ...game, id: "572" }], total: 1 } });
    await expect(f.source.searchPage(query)).rejects.toThrow("作品摘要");
    expect(f.paths()).toEqual(["/games?q=Fate%2Fstay%20night&page=1"]);
  });

  it("preserves validated matches but warns when another game summary cannot be read", async () => {
    const f = network({ "/games?q=Fate%2Fstay%20night&page=1": { items: [game, { ...game, id: "573" }], total: 2 } });
    const result = await f.source.searchPage(query);
    expect(result).toMatchObject({ items: [{ sourceItemId: "572" }], hasMore: false });
    expect(result.items[0].raw?.warnings).toEqual(expect.arrayContaining([expect.stringContaining("部分检索")]));
    expect(f.paths()).toEqual(["/games?q=Fate%2Fstay%20night&page=1"]);
  });

  it("still treats valid non-game summaries as inapplicable rather than unreadable", async () => {
    const f = network({ "/games?q=Fate%2Fstay%20night&page=1": { items: [{ ...game, catalog: { medium: "novel", titles: [] } }], total: 1 } });
    await expect(f.source.searchPage(query)).resolves.toEqual({ items: [], hasMore: false });
  });

  it("does not let an empty alias response hide another alias verification failure", async () => {
    const f = network({ "/games?q=Fate%2Fstay%20night&page=1": { items: [{ id: 572, name_en_us: "Omitted alias" }], total: 1 },
      "/games/572": null, "/games?q=Other&page=1": { items: [], total: 0 } });
    await expect(f.source.searchPage({ ...query, aliases: ["Other"] })).rejects.toThrow("别名");
  });

  it("preserves verified matches and indicates a failed alias branch", async () => {
    const f = network({ "/games?q=Other&page=1": null });
    const result = await f.source.searchPage({ ...query, aliases: ["Other"] });
    expect(result.items).toHaveLength(1);
    expect(result.items[0].raw?.warnings).toEqual(expect.arrayContaining([expect.stringContaining("部分检索")]));
  });

  it("rejects unknown hosts, invalid IDs and malformed source URLs", async () => {
    for (const base of ["http://www.letmoe.com", "https://www.letmoe.com.evil.test", LETMOE_BASE + "/api", LETMOE_BASE + "?token=private"]) expect(() => new LetMoeSourceProvider(base)).toThrow();
    const f = network();
    for (const keyword of [LETMOE_BASE + "/game/572#x", LETMOE_BASE + "/resource/0", "https://other.example/game/572"]) await expect(f.source.search({ ...query, keyword })).rejects.toThrow();
    await expect(f.source.listResources("../572")).rejects.toThrow("ID");
    await expect(f.source.resolve(id + ":572:0:12")).rejects.toThrow("身份");
    expect(f.paths()).toEqual([]);
  });
});
