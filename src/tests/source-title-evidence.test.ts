import { expect, it } from "vitest";
import type { Media } from "@/domain/media";
import { inferSourceDisplayTitle, sourceDisplayTitleOptions, type SourceTitleCandidate } from "@/domain/source-title-evidence";

const novel: Media = {
  id: "bangumi:102030", type: "novel", title: "星光下的信", originalTitle: "星明かりの手紙",
  aliases: ["寄给星空的信", "星空通信"], externalIds: [{ provider: "bangumi", value: "102030" }],
  metadata: { raw: { infobox: [{ key: "作者", value: [{ v: "入間人間" }] }, { key: "插图", value: "海島" }] } },
};

function hit(type = "lnovel", url = "https://lnovel.example.test", title = "寄给星空的信", id = "one"): SourceTitleCandidate {
  return { config: { type, url }, candidate: { sourceItemId: id, title } };
}

it("offers a strongly matched title from one source and prefers it only when independent catalogues agree", () => {
  const first = hit();
  const second = hit("wenku8_epub", "https://wenku.example.test");
  expect(sourceDisplayTitleOptions(novel, [first])).toEqual(["寄给星空的信"]);
  expect(inferSourceDisplayTitle(novel, [first])).toBeUndefined();
  expect(inferSourceDisplayTitle(novel, [first, second])).toBe("寄给星空的信");
  expect(inferSourceDisplayTitle(novel, [first, hit("lnovel", "https://another-mirror.example.test")])).toBeUndefined();
  expect(inferSourceDisplayTitle(novel, [first, hit("wenku8_epub", "https://www.lnovel.example.test/other")])).toBeUndefined();
});

it("treats one-to-one Chinese spellings as agreement and preserves both catalogue titles", () => {
  const traditional = hit("lnovel", "https://lnovel.example.test", "寄給星空的信");
  const simplified = hit("wenku8_epub", "https://wenku.example.test");
  expect(sourceDisplayTitleOptions(novel, [traditional, simplified])).toEqual(["寄給星空的信", "寄给星空的信"]);
  expect(inferSourceDisplayTitle(novel, [traditional, simplified])).toBe("寄给星空的信");
  expect(inferSourceDisplayTitle(novel, [simplified, traditional])).toBe("寄给星空的信");
  expect(inferSourceDisplayTitle({ ...novel, title: traditional.candidate.title }, [traditional, simplified])).toBeUndefined();
  const anotherTraditional = hit("wenku8_epub", "https://wenku.example.test", traditional.candidate.title);
  expect(inferSourceDisplayTitle(novel, [traditional, anotherTraditional])).toBe(traditional.candidate.title);
});

it("keeps same-catalogue mirrors and same-host wrappers from counting as independent votes", () => {
  const traditional = hit("lnovel", "https://lnovel.example.test", "寄給星空的信");
  const mirror = hit("lnovel", "https://mirror.example.test");
  expect(sourceDisplayTitleOptions(novel, [traditional, mirror])).toEqual(["寄給星空的信", "寄给星空的信"]);
  expect(inferSourceDisplayTitle(novel, [traditional, mirror])).toBeUndefined();
  expect(inferSourceDisplayTitle(novel, [traditional, hit("wenku8_epub", "https://www.lnovel.example.test/wrapper")])).toBeUndefined();
  const sameCatalogueHomonym = hit("lnovel", "https://mirror.example.test", "寄给星空的信", "two");
  expect(inferSourceDisplayTitle(novel, [traditional, sameCatalogueHomonym, hit("wenku8_epub", "https://wenku.example.test")])).toBeUndefined();
});

it("does not infer agreement for ambiguous Chinese characters even if both titles are known", () => {
  const media = { ...novel, aliases: ["發卡風波", "发卡风波"] };
  const first = hit("lnovel", "https://lnovel.example.test", "發卡風波");
  const second = hit("wenku8_epub", "https://wenku.example.test", "发卡风波");
  expect(sourceDisplayTitleOptions(media, [first, second])).toEqual(["發卡風波", "发卡风波"]);
  expect(inferSourceDisplayTitle(media, [first, second])).toBeUndefined();
});

it("keeps conflicting titles as choices and ignores multiple exact works within one catalogue", () => {
  const first = hit();
  const other = hit("wenku8_epub", "https://wenku.example.test", "星空通信");
  expect(sourceDisplayTitleOptions(novel, [first, other])).toEqual(["寄给星空的信", "星空通信"]);
  expect(inferSourceDisplayTitle(novel, [first, other])).toBeUndefined();
  expect(sourceDisplayTitleOptions(novel, [first, hit("lnovel", first.config.url, first.candidate.title, "two")])).toEqual([]);
});

it("abstains from automatic adoption when another catalogue has two exact candidates", () => {
  const corroborated = [hit(), hit("wenku8_epub", "https://wenku.example.test")];
  const ambiguous = [hit("author_novel", "https://author.example.test", "寄给星空的信", "first"),
    hit("author_novel", "https://author.example.test", "星空通信", "second")];
  expect(sourceDisplayTitleOptions(novel, [...corroborated, ...ambiguous])).toEqual(["寄给星空的信"]);
  expect(inferSourceDisplayTitle(novel, [...corroborated, ...ambiguous])).toBeUndefined();
});

it("requires a shared original title and matching writer before offering an unknown Chinese title", () => {
  const source = hit("lnovel", "https://lnovel.example.test", "星空来信");
  source.candidate.aliases = ["星明かりの手紙"];
  source.candidate.raw = { authors: ["入间人间"] };
  expect(sourceDisplayTitleOptions(novel, [source])).toEqual(["星空来信"]);
  expect(sourceDisplayTitleOptions(novel, [{ ...source, candidate: { ...source.candidate, aliases: ["星明かりの手紙 約束"] } }])).toEqual([]);
  expect(sourceDisplayTitleOptions(novel, [{ ...source, candidate: { ...source.candidate, raw: { authors: ["海島"] } } }])).toEqual([]);
});

it("does not use fuzzy matches, volume names, derivative labels or the wrong media category", () => {
  const wrongNames = [hit("lnovel", "https://lnovel.example.test", "寄给星空的信2"),
    hit("lnovel", "https://lnovel.example.test", "寄给星空的信 (2)"), hit("rss"),
    hit("copymanga"), { ...hit(), warnings: ["同人、合集或衍生篇，请确认是否为所需作品"] }];
  expect(sourceDisplayTitleOptions(novel, wrongNames)).toEqual([]);
  expect(inferSourceDisplayTitle(novel, wrongNames)).toBeUndefined();
});
