import { describe, expect, it, vi } from "vitest";
import { discoverResources, getResourceWarnings, loadSourceItemResources, searchSourceCandidates } from "@/application/resource-discovery";
import { rankSourceCandidates, resourceTitleLabels, sourceSearchTerms } from "@/infrastructure/sources/source-matching";
import { LNovelSourceProvider } from "@/infrastructure/sources/lnovel-source-provider";
import { RssAtomProvider } from "@/infrastructure/feeds/rss-atom-provider";
import { RssSourceProvider } from "@/infrastructure/feeds/rss-source-provider";
import { sourceSupportsType } from "@/infrastructure/sources/source-catalog";
import { PublicVideoSourceProvider } from "@/infrastructure/sources/public-video-source-provider";
import { InternetArchiveSourceProvider } from "@/infrastructure/sources/internet-archive-source-provider";
import type { SourceProvider, SourceSearchResult } from "@/application/source-ports";
import type { SourceConfig } from "@/domain/source";
import type { ResourceItem } from "@/domain/resource";
import type { Media } from "@/domain/media";
import type { ConfirmedSourceWork } from "@/domain/confirmed-source-work";

// Titles/IDs observed in the public read-only audit; no chapter bodies or credentials.
const source: SourceConfig = { id: "copy", type: "copymanga", name: "漫画来源", url: "https://api.example", enabled: true, createdAt: "2026-01-01", updatedAt: "2026-01-01" };
const observed: SourceSearchResult[] = [
  { sourceId: "copy", sourceItemId: "zangsongdefulilianheji", title: "葬送的芙莉莲合集" },
  { sourceId: "copy", sourceItemId: "zangsongdefulilian", title: "葬送的芙莉蓮" },
  { sourceId: "copy", sourceItemId: "zsdfllzpj", title: "葬送的芙莉蓮 作品集 ~享受各種旅行的魔法~" },
];
function providerFixture() {
  const resource: ResourceItem = { id: "chapter", sourceId: "copy", sourceItemId: "zangsongdefulilian", title: "葬送的芙莉蓮 · 第1话", protocol: "http", targetUrl: "https://api.example/chapter", metadata: { downloadMode: "manga_cbz" }, createdAt: "2026-01-01" };
  const provider: SourceProvider = { id: "copy", name: "Copy", supportedTypes: ["manga"], search: vi.fn(async () => observed),
    listResources: vi.fn(async () => [resource]), resolve: vi.fn(), healthCheck: vi.fn() };
  return provider;
}

function confirmedResourceFixture() {
  const media: Media = { id: "bangumi:900001", type: "novel", title: "河畔书信", aliases: [], externalIds: [], metadata: {} };
  const config = { ...source, id: "epub", type: "wenku8_epub" as const };
  const provider: SourceProvider = { ...providerFixture(), id: "wenku8_epub:https://api.example", supportedTypes: ["novel"] };
  const binding: ConfirmedSourceWork = {
    mediaId: media.id, configId: config.id, configType: config.type, endpoint: config.url, sourceItemId: "902", title: "风过信笺",
  };
  const resource: ResourceItem = {
    id: "confirmed-volume-1", sourceId: provider.id, sourceItemId: binding.sourceItemId, title: "风过信笺 · 第1卷",
    protocol: "http", targetUrl: "https://api.example/vol/902/1", metadata: {}, createdAt: "2026-01-01",
  };
  const input = { media, keyword: media.title, mediaType: media.type, sources: [config], confirmedSourceWorks: [binding] };
  return { input, provider, config, binding, resource };
}

it("loads a confirmed novel ID independently while other sources still search titles and list their resources", async () => {
  const { input, provider, config, binding, resource } = confirmedResourceFixture();
  const otherConfig = { ...source, id: "txt", type: "lnovel" as const };
  const other = { ...providerFixture(), id: "lnovel:https://api.example", supportedTypes: ["novel" as const] };
  const candidate = { sourceId: other.id, sourceItemId: "912", title: input.media.title };
  vi.mocked(other.search).mockResolvedValue([candidate]);
  vi.mocked(other.listResources).mockResolvedValue([{
    ...resource, id: "other-txt", sourceId: other.id, sourceItemId: candidate.sourceItemId, targetUrl: "https://api.example/txt/912/1",
  }]);
  let finishConfirmed!: (value: ResourceItem[]) => void;
  vi.mocked(provider.listResources).mockReturnValue(new Promise((resolve) => { finishConfirmed = resolve; }));

  const pending = discoverResources({ ...input, sources: [config, otherConfig] }, (current) => current.id === config.id ? provider : other);
  try {
    await vi.waitFor(() => expect(other.listResources).toHaveBeenCalledExactlyOnceWith(candidate.sourceItemId));
    expect(provider.listResources).toHaveBeenCalledExactlyOnceWith(binding.sourceItemId);
    expect(provider.search).not.toHaveBeenCalled();
  } finally {
    finishConfirmed([resource]);
  }
  const result = await pending;
  expect(result.items).toMatchObject([
    { resource: { id: resource.id }, config: { id: config.id }, sourceItemTitle: binding.title },
    { resource: { id: "other-txt" }, config: { id: otherConfig.id } },
  ]);
  expect(result.candidates).toMatchObject([{ candidate }]);
  expect(result.failures).toEqual([]);
});

it.each([
  ["sourceItemId", "903"],
  ["sourceId", "other-provider"],
] as const)("withholds an entire confirmed source response containing the wrong %s", async (field, value) => {
  const { input, provider, binding, resource } = confirmedResourceFixture();
  vi.mocked(provider.listResources).mockResolvedValue([resource, { ...resource, id: "unexpected-volume", [field]: value }]);
  const result = await discoverResources(input, () => provider);
  expect(result.items).toEqual([]);
  expect(result.failures).toMatchObject([{ message: expect.stringContaining("与已确认的作品 ID 不匹配") }]);
  expect(result.searchFailures).toEqual([]);
  expect(provider.listResources).toHaveBeenCalledExactlyOnceWith(binding.sourceItemId);
  expect(provider.search).not.toHaveBeenCalled();
});

it("does not fall back to a title search when the confirmed work has no volumes", async () => {
  const { input, provider } = confirmedResourceFixture();
  vi.mocked(provider.listResources).mockResolvedValue([]);
  const result = await discoverResources(input, () => provider);
  expect(result.items).toEqual([]);
  expect(result.failures).toMatchObject([{ message: expect.stringContaining("没有可用资源") }]);
  expect(provider.search).not.toHaveBeenCalled();
});

it("does not publish a cancelled confirmed lookup or start a replacement search", async () => {
  const { input, provider, binding, resource } = confirmedResourceFixture();
  const controller = new AbortController();
  let finish!: (value: ResourceItem[]) => void;
  vi.mocked(provider.listResources).mockReturnValue(new Promise((resolve) => { finish = resolve; }));
  const pending = discoverResources({ ...input, signalForSource: () => controller.signal }, () => provider);
  await vi.waitFor(() => expect(provider.listResources).toHaveBeenCalledExactlyOnceWith(binding.sourceItemId, controller.signal));
  controller.abort();
  const result = await pending;
  finish([resource]);
  expect(result.items).toEqual([]);
  expect(result.failures).toEqual([]);
  expect(provider.search).not.toHaveBeenCalled();
});

it("does not consult an old confirmed work ID when the endpoint changes or is disabled", async () => {
  const { input, provider, config } = confirmedResourceFixture();
  vi.mocked(provider.search).mockResolvedValue([]);
  const factory = vi.fn(() => provider);
  await discoverResources({ ...input, sources: [{ ...config, url: "https://elsewhere.example" }] }, factory);
  expect(provider.listResources).not.toHaveBeenCalled();
  expect(provider.search).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ keyword: input.keyword }));

  factory.mockClear();
  await discoverResources({ ...input, sources: [{ ...config, enabled: false }] }, factory);
  expect(factory).not.toHaveBeenCalled();
});

it("keeps an explicit source page intact instead of hiding results after twelve candidates", async () => {
  const provider = providerFixture();
  const items = Array.from({ length: 24 }, (_, index) => ({ sourceId: "letmoe", sourceItemId: String(index + 1), title: `固定作品 ${index + 1}` }));
  provider.searchPage = vi.fn(async () => ({ items, hasMore: true }));
  const progress = vi.fn();
  const result = await searchSourceCandidates({ keyword: "固定作品", mediaType: "visual_novel", sources: [{ ...source, type: "letmoe" }], page: 2, onSourceResult: progress }, () => provider);
  expect(result.candidates).toHaveLength(24);
  expect(provider.searchPage).toHaveBeenCalledWith(expect.objectContaining({ page: 2 }));
  expect(provider.search).not.toHaveBeenCalled();
  expect(progress).toHaveBeenCalledWith(expect.objectContaining({ page: 2, hasMore: true }));
});

it("does not repeat legacy sources on later pages and reports that no next page is available", async () => {
  const provider = providerFixture();
  const progress = vi.fn();
  const result = await searchSourceCandidates({ keyword: "葬送的芙莉莲", mediaType: "manga", sources: [source], page: 2, onSourceResult: progress }, () => provider);
  expect(provider.search).not.toHaveBeenCalled();
  expect(result.candidates).toEqual([]);
  expect(progress).toHaveBeenCalledWith(expect.objectContaining({ page: 2, hasMore: false }));
});

it("rejects overlong pages rather than silently dropping their trailing works", async () => {
  const provider = providerFixture();
  provider.searchPage = vi.fn(async () => ({ items: Array.from({ length: 101 }, (_, index) => ({ sourceId: "s", sourceItemId: String(index), title: "固定作品" })), hasMore: false }));
  const result = await searchSourceCandidates({ keyword: "固定作品", mediaType: "visual_novel", sources: [{ ...source, type: "letmoe" }] }, () => provider);
  expect(result.candidates).toEqual([]);
  expect(result.failures[0].message).toContain("单页超过 100");
});

it("retains a source-confirmed novel author's works without treating description mentions as authors", async () => {
  const provider = providerFixture();
  provider.supportedTypes.splice(0, 1, "novel");
  vi.mocked(provider.search).mockResolvedValue([
    { sourceId: "lnovel", sourceItemId: "1", title: "安达与岛村", raw: { authors: ["入间人间"] } },
    { sourceId: "lnovel", sourceItemId: "2", title: "妹妹人生", raw: { authors: ["入間人間"] } },
    { sourceId: "lnovel", sourceItemId: "3", title: "其他小说", raw: { authors: ["别人"], description: "推荐给入间人间的读者" } },
  ]);
  const result = await searchSourceCandidates({ keyword: "入间人间", mediaType: "novel", sources: [{ ...source, type: "lnovel" }] }, () => provider);
  expect(result.candidates.map((item) => item.candidate.sourceItemId)).toEqual(["1", "2"]);
  expect(result.candidates.every((item) => item.score === 100)).toBe(true);
});

it("matches two-character CJK book and game titles while keeping the feed threshold", async () => {
  const provider = providerFixture();
  vi.mocked(provider.search).mockResolvedValue([{ sourceId: "shionlib", sourceItemId: "water", title: "水仙 1st & 2nd" }]);
  const game = await searchSourceCandidates({ keyword: "水仙", mediaType: "visual_novel", sources: [{ ...source, type: "shionlib" }] }, () => provider);
  expect(game.candidates).toHaveLength(1);
  const anime = await searchSourceCandidates({ keyword: "水仙", mediaType: "anime", sources: [{ ...source, type: "rss" }] }, () => provider);
  expect(anime.candidates).toEqual([]);
  expect(rankSourceCandidates([{ sourceId: "s", sourceItemId: "1", title: "Hair Trial" }], "AI", [], 12, { allowShortCjk: true })).toEqual([]);
});

it("reports a fast source before the slow source settles and preserves a later source failure", async () => {
  const fast = providerFixture();
  const slow = providerFixture();
  let rejectSlow!: (reason: Error) => void;
  vi.mocked(slow.search).mockImplementation(() => new Promise((_, reject) => { rejectSlow = reject; }));
  const progress = vi.fn();
  const pending = searchSourceCandidates({ keyword: "葬送的芙莉莲", mediaType: "manga", sources: [source, { ...source, id: "slow" }], onSourceResult: progress }, (config) => config.id === "slow" ? slow : fast);
  await vi.waitFor(() => expect(progress).toHaveBeenCalledTimes(1));
  expect(progress.mock.calls[0][0]).toMatchObject({ config: { id: "copy" }, completed: 1, total: 2 });
  expect(progress.mock.calls[0][0].candidates.length).toBeGreaterThan(0);
  rejectSlow(new Error("来源超时"));
  const result = await pending;
  expect(progress).toHaveBeenCalledTimes(2);
  expect(progress.mock.calls[1][0]).toMatchObject({ config: { id: "slow" }, completed: 2, total: 2, failure: { message: "来源超时" } });
  expect(result.candidates.length).toBeGreaterThan(0);
  expect(result.failures).toHaveLength(1);
});

it("settles a cancelled source even when its provider ignores the signal, keeping the other results", async () => {
  const fast = providerFixture();
  const slow = providerFixture();
  vi.mocked(slow.search).mockReturnValue(new Promise(() => {}));
  const controller = new AbortController();
  const progress = vi.fn();
  const pending = searchSourceCandidates({
    keyword: "葬送的芙莉莲", mediaType: "manga", sources: [source, { ...source, id: "slow" }],
    signalForSource: (config) => config.id === "slow" ? controller.signal : undefined,
    onSourceResult: progress,
  }, (config) => config.id === "slow" ? slow : fast);
  await vi.waitFor(() => expect(progress).toHaveBeenCalledTimes(1));
  expect(slow.search).toHaveBeenCalledWith(expect.objectContaining({ signal: controller.signal }));
  controller.abort();
  const result = await pending;
  expect(result.candidates.length).toBeGreaterThan(0);
  expect(result.candidates.every((item) => item.config.id === source.id)).toBe(true);
  expect(result.failures).toEqual([]);
  expect(progress).toHaveBeenCalledTimes(1);
});

it("keeps a custom resource query separate from the book's verified identities", async () => {
  const provider = providerFixture();
  const config = { ...source, type: "lnovel" as const };
  const media: Media = {
    id: "bangumi:900001", type: "novel", title: "河畔书信", originalTitle: "川辺の手紙",
    aliases: ["河邊手記"], externalIds: [], metadata: { authors: ["葵关南"] },
  };
  vi.mocked(provider.search).mockResolvedValue([
    { sourceId: "lnovel", sourceItemId: "wrong", title: "另一部作品", raw: { authors: ["葵关南"] } },
    { sourceId: "lnovel", sourceItemId: "homonym", title: "河畔书信", raw: { authors: ["其他作者"] } },
    { sourceId: "lnovel", sourceItemId: "right", title: "河邊手記" },
  ]);
  vi.mocked(provider.listResources).mockResolvedValue([]);
  const result = await discoverResources({ media, keyword: "另一部作品", mediaType: "novel", sources: [config] }, () => provider);
  expect(provider.search).toHaveBeenCalledWith(expect.objectContaining({ keyword: "另一部作品" }));
  expect(vi.mocked(provider.listResources).mock.calls).toEqual([["right"]]);
  expect(result.skippedUnverified).toBe(2);
});

it.each(["苍穹来客", "蒼穹來客"])("checks author evidence before using a script variant of %s on the work detail", async (keyword) => {
  const provider = providerFixture();
  const config = { ...source, type: "lnovel" as const };
  const media: Media = {
    id: "bangumi:900001", type: "novel", title: "苍穹来客", aliases: [], externalIds: [], metadata: { authors: ["青空"] },
  };
  vi.mocked(provider.search).mockResolvedValue([
    { sourceId: "lnovel", sourceItemId: "right", title: "蒼穹來客", raw: { authors: ["青空"] } },
    { sourceId: "lnovel", sourceItemId: "unverified", title: "蒼穹來客" },
    { sourceId: "lnovel", sourceItemId: "homonym", title: "蒼穹來客", raw: { authors: ["赤月"] } },
    { sourceId: "lnovel", sourceItemId: "other-edition", title: "蒼穹・來客", raw: { authors: ["青空"] } },
  ]);
  vi.mocked(provider.listResources).mockResolvedValue([]);
  await discoverResources({ media, keyword, mediaType: "novel", sources: [config] }, () => provider);
  expect(vi.mocked(provider.listResources).mock.calls).toEqual([["right"]]);
});

it("does not use an ambiguous legacy glyph substitution as the default novel identity", async () => {
  const provider = providerFixture();
  const config = { ...source, type: "lnovel" as const };
  const media: Media = {
    id: "bangumi:900001", type: "novel", title: "解说者的书", originalTitle: "語り手の本",
    aliases: [], externalIds: [], metadata: { authors: ["青空"] },
  };
  const ambiguous = { sourceId: "lnovel", sourceItemId: "ambiguous", title: "解説者的書", raw: { authors: ["青空"] } };
  const input = { media, keyword: media.title, mediaType: "novel" as const, sources: [config] };
  vi.mocked(provider.search).mockResolvedValue([ambiguous]);
  vi.mocked(provider.listResources).mockResolvedValue([]);
  expect((await discoverResources(input, () => provider)).skippedUnverified).toBe(1);
  expect(provider.listResources).not.toHaveBeenCalled();

  vi.mocked(provider.search).mockResolvedValue([{ ...ambiguous, raw: { ...ambiguous.raw, originalTitle: media.originalTitle } }]);
  await discoverResources(input, () => provider);
  expect(vi.mocked(provider.listResources).mock.calls).toEqual([["ambiguous"]]);
});

it("withholds two IDs in the same novel catalogue when their titles differ only by one-to-one script variants", async () => {
  const provider = providerFixture();
  const config = { ...source, type: "lnovel" as const };
  const media: Media = {
    id: "bangumi:900001", type: "novel", title: "苍穹来客", aliases: [], externalIds: [], metadata: { authors: ["青空"] },
  };
  vi.mocked(provider.search).mockResolvedValue(["苍穹来客", "蒼穹來客"].map((title, index) => ({
    sourceId: "lnovel", sourceItemId: String(index + 1), title, raw: { authors: ["青空"] },
  })));
  const result = await discoverResources({ media, keyword: media.title, mediaType: "novel", sources: [config] }, () => provider);
  expect(result.skippedAmbiguous).toBe(2);
  expect(provider.listResources).not.toHaveBeenCalled();
});

it("keeps the actual volume in script variant matching even when retrieval also uses a shorter term", async () => {
  const provider = providerFixture();
  const config = { ...source, type: "lnovel" as const };
  const media: Media = {
    id: "bangumi:900001", type: "novel", title: "苍穹来客 1", aliases: [], externalIds: [], metadata: { authors: ["青空"] },
  };
  vi.mocked(provider.search).mockResolvedValue([
    { sourceId: "lnovel", sourceItemId: "series", title: "蒼穹來客", raw: { authors: ["青空"] } },
  ]);
  await discoverResources({ media, keyword: media.title, mediaType: "novel", sources: [config] }, () => provider);
  expect(provider.search).toHaveBeenCalledWith(expect.objectContaining({ aliases: ["苍穹来客"] }));
  expect(provider.listResources).not.toHaveBeenCalled();
});

it.each([
  { label: "a conflicting author", credits: [["青空"], ["赤月"]], accepted: ["one"], ambiguous: 0 },
  { label: "a unique matching author", credits: [[], ["青空"]], accepted: ["two"], ambiguous: 1 },
  { label: "two missing authors", credits: [[], []], accepted: [], ambiguous: 2 },
  { label: "two entries by the same author", credits: [["青空"], ["青空"]], accepted: [], ambiguous: 2 },
])("handles a default novel search with $label before reading volumes", async ({ credits, accepted, ambiguous }) => {
  const provider = providerFixture();
  const config = { ...source, type: "lnovel" as const };
  const media: Media = { id: "bangumi:900001", type: "novel", title: "河畔书信", originalTitle: "川辺の手紙",
    aliases: ["河畔書信"], externalIds: [], metadata: { authors: ["青空"] } };
  vi.mocked(provider.search).mockResolvedValue([
    { sourceId: "lnovel", sourceItemId: "one", title: "河畔书信", raw: { authors: credits[0] } },
    { sourceId: "lnovel", sourceItemId: "two", title: "河畔書信", raw: { authors: credits[1] } },
  ]);
  vi.mocked(provider.listResources).mockResolvedValue([]);
  const result = await discoverResources({ media, keyword: media.title, mediaType: "novel", sources: [config] }, () => provider);
  expect(vi.mocked(provider.listResources).mock.calls.flat()).toEqual(accepted);
  expect(result.skippedAmbiguous).toBe(ambiguous);
});

it("withholds the same title across catalogues when their credited authors disagree without independent evidence", async () => {
  const left = providerFixture();
  const right = providerFixture();
  const first = { ...source, type: "lnovel" as const };
  const second = { ...source, id: "epub", type: "wenku8_epub" as const };
  const media: Media = { id: "bangumi:900001", type: "novel", title: "河畔书信", aliases: [], externalIds: [], metadata: {} };
  vi.mocked(left.search).mockResolvedValue([{ sourceId: "lnovel", sourceItemId: "one", title: media.title, raw: { authors: ["青空"] } }]);
  vi.mocked(right.search).mockResolvedValue([{ sourceId: "wenku8", sourceItemId: "two", title: media.title, raw: { authors: ["赤月"] } }]);
  const result = await discoverResources({ media, keyword: media.title, mediaType: "novel", sources: [first, second] }, (config) => config.id === first.id ? left : right);
  expect(left.listResources).not.toHaveBeenCalled();
  expect(right.listResources).not.toHaveBeenCalled();
  expect(result.skippedAmbiguous).toBe(2);
});

it("uses the reviewed LNovel book despite localized credits, without applying that identity to a mirror", async () => {
  const media: Media = { id: "bangumi:573423", type: "novel", title: "玩乐关系", originalTitle: "あそびのかんけい",
    aliases: ["玩玩的恋爱关系"], externalIds: [], metadata: { authors: ["葵せきな"] } };
  for (const origin of ["https://lnovel.animes.garden", "https://mirror.example.test"]) {
    const provider = { ...providerFixture(), id: "lnovel:" + origin };
    const config = { ...source, type: "lnovel" as const, url: origin };
    vi.mocked(provider.search).mockResolvedValue([
      { sourceId: provider.id, sourceItemId: "4649", title: media.title, raw: { authors: ["葵关南"] } },
      { sourceId: provider.id, sourceItemId: "8888", title: media.title, raw: { authors: ["葵せきな"] } },
    ]);
    vi.mocked(provider.listResources).mockResolvedValue([]);
    await discoverResources({ media, keyword: media.title, mediaType: "novel", sources: [config] }, () => provider);
    expect(provider.listResources).toHaveBeenCalledExactlyOnceWith(origin.includes("animes.garden") ? "4649" : "8888");
  }
});

it("never automatically substitutes a cached side story when the original novel was requested", async () => {
  const provider = providerFixture();
  provider.supportedTypes.splice(0, 1, "novel");
  vi.mocked(provider.search).mockResolvedValue([{ sourceId: "lnovel", sourceItemId: "side", title: "无职转生 ～蛇足篇～" }]);
  const config = { ...source, type: "lnovel" as const };
  const direct = await searchSourceCandidates({ keyword: "无职转生", mediaType: "novel", sources: [config] }, () => provider);
  expect(direct.candidates).toHaveLength(1);
  const automatic = await discoverResources({ keyword: "无职转生", mediaType: "novel", sources: [config] }, () => provider);
  expect(automatic.items).toEqual([]);
  expect(automatic.failures[0].message).toContain("未将它当作正篇");
  expect(provider.listResources).not.toHaveBeenCalled();
  const explicit = await discoverResources({ keyword: "无职转生 蛇足篇", mediaType: "novel", sources: [config] }, () => provider);
  expect(explicit.items).toHaveLength(1);
});

it("keeps a shared official page for distinct trial, full and platform releases through discovery", async () => {
  const provider = providerFixture();
  provider.supportedTypes.splice(0, 1, "visual_novel");
  vi.mocked(provider.search).mockResolvedValue([{ sourceId: "vndb-releases", sourceItemId: "v123", title: "固定视觉小说" }]);
  const base: ResourceItem = { id: "full", sourceId: "vndb-releases", sourceItemId: "v123", title: "固定视觉小说 · 完整发行版", protocol: "http", targetUrl: "https://game.example/official/", metadata: { downloadMode: "external_link", vndbReleaseId: "r1" }, createdAt: "2026-10-31" };
  vi.mocked(provider.listResources).mockResolvedValue([base,
    { ...base, id: "trial", title: "固定视觉小说 · 试玩版", metadata: { downloadMode: "external_link", vndbReleaseId: "r2" } },
    { ...base, id: "console", title: "固定视觉小说 · 主机发行版", metadata: { downloadMode: "external_link", vndbReleaseId: "r3" } },
    { ...base, id: "same-edition-duplicate", targetUrl: base.targetUrl + "#download" },
  ]);
  const result = await discoverResources({ keyword: "固定视觉小说", mediaType: "visual_novel", sources: [{ ...source, type: "vndb_release", url: "https://api.vndb.org/kana" }] }, () => provider);
  expect(result.items.map((item) => item.resource.id)).toEqual(["full", "trial", "console"]);
});

it("never applies anime-season warnings to Galgame full-save archives in search or exact work reload", async () => {
  const provider = providerFixture();
  provider.supportedTypes.splice(0, 1, "visual_novel");
  vi.mocked(provider.search).mockResolvedValue([{ sourceId: "kungal", sourceItemId: "12", title: "亚托莉" }]);
  vi.mocked(provider.listResources).mockResolvedValue([{ id: "game-full-save", sourceId: "kungal", sourceItemId: "12", title: "亚托莉 · 全集存档+PC+安卓", protocol: "http", targetUrl: "https://game.example/resource/12", metadata: { downloadMode: "external_link" }, createdAt: "2026-10-31" }]);
  const config: SourceConfig = { ...source, type: "kungal" };
  const discovered = await discoverResources({ keyword: "亚托莉", mediaType: "visual_novel", sources: [config] }, () => provider);
  const reloaded = await loadSourceItemResources({ config, sourceItemId: "12", title: "亚托莉", mediaType: "visual_novel" }, () => provider);
  expect(discovered.items[0].warnings).toEqual([]);
  expect(reloaded.resources[0].metadata.matchWarnings).toEqual([]);
});

it("keeps bounded same-game file editions from Shinnku rather than hiding alternatives after the first archive", async () => {
  const provider = providerFixture();
  provider.supportedTypes.splice(0, 1, "visual_novel");
  vi.mocked(provider.search).mockResolvedValue(Array.from({ length: 12 }, (_, index) => ({ sourceId: "shinnku", sourceItemId: `file:edition${index}`, title: "亚托莉", aliases: ["ATRI"] })));
  vi.mocked(provider.listResources).mockImplementation(async (id) => [{ id, sourceId: "shinnku", sourceItemId: id, title: `亚托莉 ${id}.7z`, protocol: "http", targetUrl: `https://files.example/${id}.7z`, metadata: { downloadMode: "direct_file" }, createdAt: "2026-10-31" }]);
  const found = await discoverResources({ keyword: "亚托莉", mediaType: "visual_novel", sources: [{ ...source, type: "shinnku" }] }, () => provider);
  expect(found.items).toHaveLength(8);
  expect(new Set(found.items.map((item) => item.resource.sourceItemId)).size).toBe(8);
  expect(provider.listResources).toHaveBeenCalledTimes(8);
});

const archiveSource: SourceConfig = { ...source, id: "archive", type: "archive", name: "公开档案", url: "https://archive.org" };
function archiveDurationFixture() {
  return new InternetArchiveSourceProvider(undefined, { fetcher: async (url) => ({ status: 200, json: async () => url.includes("/advancedsearch.php")
    ? { response: { docs: [{ identifier: "duration-warning-fixture", title: "Big Buck Bunny" }] } }
    : { metadata: { identifier: "duration-warning-fixture", title: "Big Buck Bunny" }, files: [
      { name: "ten.mp4", format: "MPEG4", length: "10", size: "1000000" },
      { name: "feature.avi", format: "AVI", length: "596.5", size: "332243668" },
      { name: "book.txt", format: "Text", size: "20000" },
    ] } }) });
}

describe("source work discovery", () => {
  it("keeps Archive duration warnings on the short file during broad discovery without contaminating other files", async () => {
    const provider = archiveDurationFixture();
    const result = await discoverResources({ keyword: "Big Buck Bunny", mediaType: "anime", sources: [archiveSource] }, () => provider);
    expect(result.failures).toEqual([]);
    expect(result.items).toHaveLength(3);
    const short = result.items.find((item) => item.resource.metadata.fileName === "ten.mp4")!;
    expect(short.warnings).toHaveLength(1);
    expect(short.warnings[0]).toContain("视频时长不足 2 分钟");
    expect(short.resource.metadata.matchWarnings).toEqual(short.warnings);
    expect(short.resource.metadata.resourceLabel).toBe("短视频直链 · 片段/样片待核对");
    for (const item of result.items.filter((item) => item !== short)) {
      expect(item.warnings).toEqual([]);
      expect(item.resource.metadata.matchWarnings).toEqual([]);
      expect(item.resource.metadata.warnings).toBeUndefined();
    }
  });

  it("preserves Archive file warnings through exact-source loading and the detail page warning merge", async () => {
    const provider = archiveDurationFixture();
    const result = await loadSourceItemResources({ config: archiveSource, sourceItemId: "duration-warning-fixture", title: "Big Buck Bunny" }, () => provider);
    expect(result.resources).toHaveLength(3);
    // Group-level status stays independent from per-file content warnings.
    expect(result.warnings).toEqual([]);
    const short = result.resources.find((item) => item.metadata.fileName === "ten.mp4")!;
    const detailWarnings = getResourceWarnings(short, result.warnings);
    expect(detailWarnings).toHaveLength(1);
    expect(detailWarnings[0]).toContain("不能据此认定完整正片");
    expect(short.metadata.matchWarnings).toEqual(detailWarnings);
    for (const resource of result.resources.filter((item) => item !== short)) expect(getResourceWarnings(resource, result.warnings)).toEqual([]);
  });

  it("merges provider and match warnings once, ignores empty/malformed entries and retains original metadata", async () => {
    const provider = providerFixture();
    const original = (await provider.listResources("zangsongdefulilian"))[0];
    const metadata = { ...original.metadata, warnings: [null, "", "  图片完整性需核对  ", "图片完整性需核对", 7], matchWarnings: [false, "旧匹配提示", " "] };
    vi.mocked(provider.search).mockResolvedValue([{ ...observed[1], raw: { warnings: ["来源内容需核对", " ", false] } }]);
    vi.mocked(provider.listResources).mockResolvedValue([{ ...original, metadata }]);
    const snapshot = JSON.stringify(metadata);
    const result = await discoverResources({ keyword: "葬送的芙莉莲", mediaType: "manga", sources: [source] }, () => provider);
    expect(result.items[0].warnings).toEqual(["来源内容需核对", "图片完整性需核对", "旧匹配提示"]);
    expect(result.items[0].resource.metadata.matchWarnings).toEqual(result.items[0].warnings);
    expect(JSON.stringify(metadata)).toBe(snapshot);
  });

  it.each([
    "A1C7C817-4E59-43B7-9365-09675A149A6F",
    "https://mangadex.org/title/a1c7c817-4e59-43b7-9365-09675a149a6f/known-slug?tab=chapters",
  ])("keeps only the provider-confirmed identity for %s", async (keyword) => {
    const mangaId = "a1c7c817-4e59-43b7-9365-09675a149a6f";
    const provider = providerFixture();
    const right = { sourceId: provider.id, sourceItemId: mangaId, title: "Frieren: Beyond Journey's End" };
    const wrong = { sourceId: provider.id, sourceItemId: "11111111-1111-1111-1111-111111111111", title: keyword };
    vi.mocked(provider.search).mockResolvedValue([wrong, { ...right, sourceId: "other-source" }, right]);
    const result = await searchSourceCandidates({ keyword, mediaType: "manga", sources: [{ ...source, type: "mangadex" }] }, () => provider);
    expect(result.candidates).toMatchObject([{ score: 100, candidate: { sourceItemId: mangaId } }]);
    expect(result.candidates[0].candidate.sourceId).toBe(provider.id);

    vi.mocked(provider.search).mockResolvedValue([wrong]);
    expect((await searchSourceCandidates({ keyword, mediaType: "manga", sources: [{ ...source, type: "mangadex" }] }, () => provider)).candidates).toEqual([]);
  });

  it("searches an official MangaDex work link only with compatible MangaDex sources", async () => {
    const mangaId = "a1c7c817-4e59-43b7-9365-09675a149a6f";
    const keyword = `https://mangadex.org/title/${mangaId}/one-piece?tab=chapters`;
    const mangaDexConfig: SourceConfig = { ...source, id: "builtin:mangadex", type: "mangadex", url: "https://api.mangadex.org" };
    const mangaDex = { ...providerFixture(), id: "mangadex:https://api.mangadex.org" };
    vi.mocked(mangaDex.search).mockResolvedValue([{ sourceId: mangaDex.id, sourceItemId: mangaId, title: "One Piece" }]);
    const otherProvider = providerFixture();
    const factory = vi.fn((config: SourceConfig) => config.type === "mangadex" ? mangaDex : otherProvider);
    const onSourceResult = vi.fn();

    const result = await searchSourceCandidates({ keyword, mediaType: "manga", sources: [source, mangaDexConfig], onSourceResult }, factory);
    expect(result.searchedSources).toBe(1);
    expect(result.candidates).toMatchObject([{ config: { id: mangaDexConfig.id }, candidate: { sourceItemId: mangaId } }]);
    expect(factory).toHaveBeenCalledExactlyOnceWith(mangaDexConfig);
    expect(otherProvider.search).not.toHaveBeenCalled();
    expect(onSourceResult).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ total: 1, completed: 1 }));

    factory.mockClear();
    const unavailable = await searchSourceCandidates({ keyword, mediaType: "manga", sources: [source, { ...mangaDexConfig, enabled: false }] }, factory);
    expect(unavailable).toEqual({ candidates: [], failures: [], searchedSources: 0 });
    expect(factory).not.toHaveBeenCalled();
  });

  it("leaves the selected source scope intact for a bare work UUID", async () => {
    const keyword = "a1c7c817-4e59-43b7-9365-09675a149a6f";
    const mangaDexConfig: SourceConfig = { ...source, id: "builtin:mangadex", type: "mangadex", url: "https://api.mangadex.org" };
    const mangaDex = { ...providerFixture(), id: "mangadex:https://api.mangadex.org" };
    const otherProvider = providerFixture();
    const factory = vi.fn((config: SourceConfig) => config.type === "mangadex" ? mangaDex : otherProvider);

    const result = await searchSourceCandidates({ keyword, mediaType: "manga", sources: [source, mangaDexConfig] }, factory);
    expect(result.searchedSources).toBe(2);
    expect(mangaDex.search).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ keyword }));
    expect(otherProvider.search).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ keyword }));
  });

  it("routes an official LNovel link only to LNovel and keeps the matching source work", async () => {
    const workUrl = "https://lnovel.animes.garden/bili/novel/4649";
    const keyword = workUrl + "?utm_source=fixture#volumes";
    const config: SourceConfig = { ...source, id: "builtin:lnovel", type: "lnovel", url: "https://lnovel.animes.garden" };
    const otherConfig: SourceConfig = { ...source, id: "epub", type: "wenku8_epub", url: "https://books.example" };
    const customNovel: SourceConfig = { ...config, id: "custom:lnovel", url: "https://custom-books.example" };
    const lnovel: SourceProvider = { ...providerFixture(), id: "lnovel:" + config.url, supportedTypes: ["novel"] };
    const otherProvider = providerFixture();
    const right = { sourceId: lnovel.id, sourceItemId: "4649", title: "玩乐关系" };
    const wrong = { ...right, sourceItemId: "104", title: keyword };
    lnovel.searchPage = vi.fn(async () => ({ items: [wrong, { ...right, sourceId: otherProvider.id }, right], hasMore: true }));
    const factory = vi.fn((entry: SourceConfig) => entry.type === "lnovel" ? lnovel : otherProvider);
    const onSourceResult = vi.fn();
    const input = { keyword, mediaType: "novel" as const, sources: [otherConfig, customNovel, config], onSourceResult };

    const result = await searchSourceCandidates(input, factory);
    expect(result.searchedSources).toBe(1);
    expect(result.candidates).toMatchObject([{ score: 100, candidate: right }]);
    expect(factory).toHaveBeenCalledExactlyOnceWith(config);
    expect(lnovel.searchPage).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ keyword: workUrl, aliases: [] }));
    expect(lnovel.listResources).not.toHaveBeenCalled();
    expect(otherProvider.search).not.toHaveBeenCalled();
    expect(onSourceResult).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ total: 1, completed: 1, hasMore: false }));

    vi.mocked(lnovel.searchPage).mockResolvedValue({ items: [wrong, { ...right, sourceId: otherProvider.id }], hasMore: true });
    onSourceResult.mockClear();
    expect((await searchSourceCandidates(input, factory)).candidates).toEqual([]);
    expect(onSourceResult).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ hasMore: false }));

    factory.mockClear();
    const unavailable = await searchSourceCandidates({ ...input, sources: [otherConfig, customNovel, { ...config, enabled: false }] }, factory);
    expect(unavailable).toEqual({ candidates: [], failures: [], searchedSources: 0 });
    expect(factory).not.toHaveBeenCalled();
  });

  it("keeps a numeric LNovel lookup within its selected source scopes and rejects unrelated works", async () => {
    const config: SourceConfig = { ...source, id: "builtin:lnovel", type: "lnovel", url: "https://lnovel.animes.garden" };
    const otherConfig: SourceConfig = { ...source, id: "epub", type: "wenku8_epub", url: "https://books.example" };
    const lnovel: SourceProvider = { ...providerFixture(), id: "lnovel:" + config.url, supportedTypes: ["novel"] };
    const otherProvider = providerFixture();
    vi.mocked(lnovel.search).mockResolvedValue([{ sourceId: lnovel.id, sourceItemId: "8", title: "7" }]);
    vi.mocked(otherProvider.search).mockResolvedValue([{ sourceId: otherProvider.id, sourceItemId: "7", title: "目录作品" }]);
    const factory = vi.fn((entry: SourceConfig) => entry.type === "lnovel" ? lnovel : otherProvider);

    const result = await searchSourceCandidates({ keyword: "7", mediaType: "novel", sources: [config, otherConfig] }, factory);
    expect(result.searchedSources).toBe(2);
    expect(result.candidates).toMatchObject([{ candidate: { sourceId: otherProvider.id, sourceItemId: "7" } }]);
    expect(lnovel.search).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ keyword: "7" }));
    expect(otherProvider.search).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ keyword: "7" }));
  });

  const publicVideoSource: SourceConfig = { ...source, id: "public-video", type: "public_video", name: "B站公开投稿", url: "https://www.bilibili.com" };

  it.each([
    ["BV1UqHi6uEie", "BV1UqHi6uEie"],
    ["BV1UqHi6uEie?p=1", "BV1UqHi6uEie"],
    ["BV1UqHi6uEie?p=1000", "BV1UqHi6uEie?p=1000"],
    ["https://www.bilibili.com/video/BV1UqHi6uEie/?p=2", "BV1UqHi6uEie?p=2"],
    ["http://bilibili.com/video/BV1UqHi6uEie/?p=2&vd_source=tracking", "BV1UqHi6uEie?p=2"],
  ])("keeps an inspected explicit video %s whose display title is unrelated, including its warnings", async (keyword, sourceItemId) => {
    const inspect = vi.fn(async () => ({ id: "BV1UqHi6uEie", title: "完全不同的投稿标题", duration: 25, playable: true, formats: [] }));
    const fetcher = vi.fn(async () => { throw new Error("An explicit BV must not run a keyword search"); });
    const provider = new PublicVideoSourceProvider(undefined, { inspect, fetcher });
    const listResources = vi.spyOn(provider, "listResources");
    const result = await searchSourceCandidates({ keyword, mediaType: "anime", sources: [publicVideoSource] }, () => provider);
    expect(result.failures).toEqual([]);
    expect(result.candidates).toHaveLength(1);
    expect(result.candidates[0]).toMatchObject({ score: 100, candidate: { sourceItemId, title: "完全不同的投稿标题" } });
    expect(result.candidates[0].warnings).toContain("时长不足 10 分钟，可能是预告、片段或二创，不能当作完整正片");
    expect(inspect).toHaveBeenCalledTimes(1);
    expect(fetcher).not.toHaveBeenCalled();
    expect(listResources).not.toHaveBeenCalled();
  });

  it.each([
    "BV1UqHi6uEi", "BV1UqHi6uEie?p=0", "BV1UqHi6uEie?p=1001",
    "https://www.bilibili.com/video/BV1UqHi6uEie/?p=1&p=2",
    "https://unrelated.example/video/BV1UqHi6uEie/",
    "https://www.bilibili.com:8443/video/BV1UqHi6uEie/",
    "BV1A11111111",
  ])("does not fall back to an unrelated public-video candidate for invalid or unmatched input %s", async (keyword) => {
    const provider = providerFixture();
    vi.mocked(provider.search).mockResolvedValue([{ sourceId: "public-video", sourceItemId: "BV1UqHi6uEie", title: "完全不同的投稿标题", raw: { warnings: ["需核对内容"] } }]);
    const result = await searchSourceCandidates({ keyword, mediaType: "anime", sources: [publicVideoSource] }, () => provider);
    expect(result.candidates).toEqual([]);
    expect(provider.listResources).not.toHaveBeenCalled();
  });

  it("preserves provider warnings when an explicit numeric source ID bypasses title matching", async () => {
    const provider = providerFixture();
    vi.mocked(provider.search).mockResolvedValue([{ sourceId: provider.id, sourceItemId: "7", title: "与数字ID无关的作品名", raw: { warnings: ["分卷可能不完整", "分卷可能不完整", 7] } }]);
    const result = await searchSourceCandidates({ keyword: "7", mediaType: "novel", sources: [{ ...source, type: "lnovel" }] }, () => provider);
    expect(result.candidates).toHaveLength(1);
    expect(result.candidates[0].warnings).toEqual(["分卷可能不完整"]);
  });

  it("does not offer anime-only RSS presets as a manga or novel source", () => {
    const animeFeed = { ...source, type: "rss" as const, url: "https://mikanani.me/RSS/Classic" };
    expect(sourceSupportsType(animeFeed, "anime")).toBe(true);
    expect(sourceSupportsType(animeFeed, "manga")).toBe(false);
    expect(sourceSupportsType(animeFeed, "novel")).toBe(false);
    expect(sourceSupportsType({ ...animeFeed, url: "https://example.org/books.xml" }, "novel")).toBe(true);
  });
  it("ranks the exact traditional-Chinese original before a same-title collection", () => {
    const ranked = rankSourceCandidates(observed, "葬送的芙莉莲");
    expect(ranked[0].candidate.sourceItemId).toBe("zangsongdefulilian");
    expect(ranked[0].score).toBe(100);
    expect(ranked[1].warnings).toContain("同人、合集或衍生篇，请确认是否为所需作品");
  });

  it("matches the user's exact manga title across traditional glyphs and comma-delimited aliases", () => {
    const ranked = rankSourceCandidates([
      { sourceId: "copy", sourceItemId: "artbook", title: "腦洞學生會！官方插畫集『藤成學園活動日誌』", raw: { alias: "脑洞学生会！官方插画集" } },
      { sourceId: "copy", sourceItemId: "naoodngxueshenghui", title: "腦洞學生會", raw: { alias: "脑洞学生会,脑洞学生会！,学生会也有洞！" } },
    ], "脑洞学生会");
    expect(ranked[0]).toMatchObject({ score: 100, candidate: { sourceItemId: "naoodngxueshenghui" } });
    expect(ranked[1].warnings.length).toBeGreaterThan(0);
  });

  it("retains a different display title only for an exact explicitly declared original title", () => {
    const ranked = rankSourceCandidates([
      { sourceId: "lnovel", sourceItemId: "exact", title: "星空来信", raw: { originalTitle: "星明かりの手紙！" } },
      { sourceId: "lnovel", sourceItemId: "different-punctuation", title: "另一本书", raw: { originalTitle: "星明かりの手紙？" } },
      { sourceId: "lnovel", sourceItemId: "prefix", title: "待续故事", raw: { originalTitle: "星明かりの手紙" } },
    ], "星光下的信", ["星明かりの手紙!"]);
    expect(ranked).toMatchObject([{ score: 100, candidate: { sourceItemId: "exact", title: "星空来信" } }]);
  });

  it("identifies an archived OST cover as related content instead of an anime episode", () => {
    const candidates = [
      { sourceId: "archive", sourceItemId: "cover", title: "Frieren Episode 9 OST - Fern's Magic (HQ Cover) 『葬送的芙莉莲』第9话 背景音乐" },
      { sourceId: "archive", sourceItemId: "episode", title: "葬送的芙莉莲 第9话" },
    ];
    const ranked = rankSourceCandidates(candidates, "葬送的芙莉莲");
    expect(ranked[0].candidate.sourceItemId).toBe("episode");
    expect(ranked[1].warnings).toContain("音乐、片段或二创内容，不是正片剧集");
  });

  it("does not label the requested show's 25-second Media History or CM as a full episode", () => {
    const candidates = [
      { sourceId: "archive", sourceItemId: "history", title: "Even The Student Council Has Its Holes! Media History" },
      { sourceId: "archive", sourceItemId: "cm", title: "TVアニメ『生徒会にも穴はある！』番宣CM" },
    ];
    const ranked = rankSourceCandidates(candidates, "生徒会にも穴はある！", ["Even the Student Council Has Its Holes!"]);
    expect(ranked).toHaveLength(2);
    expect(ranked.every((item) => item.warnings.includes("音乐、片段或二创内容，不是正片剧集"))).toBe(true);
  });

  it("shows source work choices without loading any chapter list", async () => {
    const provider = providerFixture();
    const found = await searchSourceCandidates({ keyword: "葬送的芙莉莲", mediaType: "manga", sources: [source] }, () => provider);
    expect(found.candidates).toHaveLength(3);
    expect(provider.listResources).not.toHaveBeenCalled();
    expect(found.candidates[0].candidate.sourceItemId).toBe("zangsongdefulilian");
  });

  it("does not flatten all matching derivative works into a metadata work's chapters", async () => {
    const provider = providerFixture();
    const result = await discoverResources({ keyword: "葬送的芙莉莲", mediaType: "manga", sources: [source] }, () => provider);
    expect(provider.listResources).toHaveBeenCalledExactlyOnceWith("zangsongdefulilian");
    expect(result.items[0]).toMatchObject({ score: 100, sourceItemTitle: "葬送的芙莉蓮", warnings: [] });
  });

  it("loads the confirmed source ID without another fuzzy title search", async () => {
    const provider = providerFixture();
    const result = await loadSourceItemResources({ config: source, sourceItemId: "zangsongdefulilian", title: "葬送的芙莉蓮" }, () => provider);
    expect(provider.search).not.toHaveBeenCalled();
    expect(provider.listResources).toHaveBeenCalledExactlyOnceWith("zangsongdefulilian");
    expect(result.resources).toHaveLength(1);
  });

  it("keeps both same-title manga editions rather than silently choosing the first short edition", async () => {
    const provider = providerFixture();
    vi.mocked(provider.search).mockResolvedValue([
      { sourceId: "copy", sourceItemId: "old", title: "安達與島村" },
      { sourceId: "copy", sourceItemId: "new", title: "安達與島村" },
    ]);
    vi.mocked(provider.listResources).mockImplementation(async (id) => [{ id: id + "-chapter", sourceId: "copy", sourceItemId: id,
      title: "安達與島村 · " + (id === "old" ? "第18話" : "第60話"), protocol: "http", targetUrl: `https://api.example/${id}/chapter`, createdAt: "2026-01-01", metadata: {} }]);
    const result = await discoverResources({ keyword: "安达与岛村", mediaType: "manga", sources: [source] }, () => provider);
    expect(provider.listResources).toHaveBeenCalledWith("old");
    expect(provider.listResources).toHaveBeenCalledWith("new");
    expect(result.items.map((item) => item.resource.sourceItemId)).toEqual(["old", "new"]);
    expect(result.items[1].resource.title).toContain("第60話");
  });

  it("keeps the first season before a newer second-season release after service ranking", async () => {
    const provider = providerFixture();
    provider.supportedTypes.splice(0, 1, "anime");
    vi.mocked(provider.search).mockResolvedValue([
      { sourceId: "rss", sourceItemId: "season-two", title: "葬送的芙莉莲 第二季 1080p" },
      { sourceId: "rss", sourceItemId: "season-one", title: "葬送的芙莉莲 S01 [01-28] 1080p" },
    ]);
    const result = await searchSourceCandidates({ keyword: "葬送的芙莉莲", mediaType: "anime", sources: [{ ...source, type: "rss" }] }, () => provider);
    expect(result.candidates[0].candidate.sourceItemId).toBe("season-one");
    expect(result.candidates[1].warnings.join(" ")).toContain("第 2 季");
  });

  it("warns about a continuous second-season range even if the publisher labels it S01", () => {
    const title = "[7³ACG] 葬送的芙莉莲/Sousou no Frieren S01 | 29-38+SPx11 [简繁字幕] BDrip 1080p";
    expect(resourceTitleLabels(title, "葬送的芙莉莲", 28).warnings).toContain("集数 29–38 超出本作 28 集，请核对季度");
  });

  it("normalizes a Japanese volume title and never matches novels through generic synopsis words", async () => {
    expect(sourceSearchTerms("無職転生 ~異世界行ったら本気だす~ (1)")).toContain("无职转生");
    const provider = new LNovelSourceProvider("https://novel.example", { fetcher: async () => ({ status: 200, json: async () => ({ ok: true, data: [
      { nid: 4325, name: "无职转生 ～蛇足篇～" },
      { nid: 5, name: "问题儿童都来自异世界?", description: "无职转生类似的异世界轻小说" },
      { nid: 71, name: "平凡职业造就世界最强", description: "无职转生" },
    ] }) }) });
    const results = await provider.search({ keyword: "無職転生 ~異世界行ったら本気だす~ (1)", aliases: [], mediaType: "novel" });
    expect(results.map((item) => item.sourceItemId)).toEqual(["4325"]);
    const ranked = rankSourceCandidates(results, "无职转生");
    expect(ranked[0].warnings.length).toBeGreaterThan(0);
  });

  it("checks the Mikan index's Bangumi ID before reading its season feed", async () => {
    const searched: string[] = [];
    const textFetcher = async (url: string) => {
      searched.push(url);
      return { status: 200, text: async () => url.includes("/Home/Bangumi/")
        ? '<a href="https://bgm.tv/subject/400602">Bangumi番组计划链接</a>'
        : '<a href="/Home/Bangumi/3060"><span class="an-info">葬送的芙莉莲</span></a>' };
    };
    const xml = '<rss version="2.0"><channel><title>第一季</title><item><title>葬送的芙莉莲 S01 [01-28] 1080p</title><link>https://mikanani.me/Home/Episode/one</link><enclosure url="https://example.com/season-one.torrent" /></item></channel></rss>';
    const feeds: string[] = [];
    const feedProvider = new RssAtomProvider({ minIntervalMs: 0, maxRetries: 0, fetcher: async (url) => {
      feeds.push(url); return { status: 200, text: async () => xml };
    } });
    const provider = new RssSourceProvider("https://mikanani.me/RSS/Classic", feedProvider, textFetcher);
    const matches = await provider.search({ keyword: "葬送的芙莉莲", aliases: [], mediaType: "anime", subjectId: "400602" });
    expect(searched).toHaveLength(2);
    expect(feeds).toEqual(["https://mikanani.me/RSS/Search?searchstr=%E8%91%AC%E9%80%81%E7%9A%84%E8%8A%99%E8%8E%89%E8%8E%B2", "https://mikanani.me/RSS/Bangumi?bangumiId=3060"]);
    expect(matches).toHaveLength(1);
    expect((await provider.listResources(matches[0].sourceItemId))[0].metadata.seasonLabel).toBe("第 1 季");
  });
});
