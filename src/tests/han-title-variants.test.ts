import { expect, it } from "vitest";
import { alternateHanTitle, isHanTitleVariant } from "@/domain/han-title-variants";
import { sourceCatalogueTitleSearch } from "@/infrastructure/sources/source-matching";

it("matches both directions for Chinese script variants without changing the title", () => {
  expect(isHanTitleVariant("蒼穹來客", "苍穹来客", "unambiguous")).toBe(true);
  expect(isHanTitleVariant("苍穹来客", "蒼穹來客", "unambiguous")).toBe(true);
  expect(isHanTitleVariant("蒼穹記錄", "苍穹记录")).toBe(true);
});

it("uses ambiguous pairs for candidate search but never joins their distinct traditional forms", () => {
  expect(isHanTitleVariant("發卡風波", "发卡风波")).toBe(true);
  expect(isHanTitleVariant("髮卡風波", "发卡风波")).toBe(true);
  expect(isHanTitleVariant("髮卡風波", "發卡風波")).toBe(false);
  expect(isHanTitleVariant("發卡風波", "发卡风波", "unambiguous")).toBe(false);
});

it("keeps punctuation, vocabulary, edition numbers and Japanese title wording distinct", () => {
  expect(isHanTitleVariant("蒼穹・來客", "苍穹来客")).toBe(false);
  expect(isHanTitleVariant("蒼穹來客 2", "苍穹来客 1")).toBe(false);
  expect(isHanTitleVariant("蒼穹紀錄", "苍穹记录")).toBe(false);
  expect(isHanTitleVariant("蒼穹への旅", "苍穹への旅")).toBe(false);
});

it("builds one reversible request spelling while preserving the original edition and symbols", () => {
  expect(alternateHanTitle("蒼穹・來客 2")).toBe("苍穹・来客 2");
  expect(alternateHanTitle("苍穹・来客 2")).toBe("蒼穹・來客 2");
  expect(alternateHanTitle("发髮")).toBeUndefined();
  expect(alternateHanTitle("苍穹來客")).toBeUndefined();
  expect(alternateHanTitle("蒼穹への旅")).toBeUndefined();
  expect(alternateHanTitle("https://example.test/蒼穹來客")).toBeUndefined();
});

it("adds a generated term last and scores that spelling only as a variant", () => {
  const plan = sourceCatalogueTitleSearch("苍穹来客", ["Sky Visitor"]);
  expect(plan.terms).toEqual(["苍穹来客", "Sky Visitor", "蒼穹來客"]);
  expect(plan.fallbackTerm).toBe("蒼穹來客");
  expect(plan.match("蒼穹來客").score).toBe(92);
  expect(plan.match("Sky Visitor").score).toBe(100);

  const fullPlan = sourceCatalogueTitleSearch("苍穹来客", ["Sky Visitor", "天空来客"]);
  expect(fullPlan.terms).toEqual(["苍穹来客", "Sky Visitor", "天空来客"]);
  expect(fullPlan.fallbackTerm).toBeUndefined();
  expect(sourceCatalogueTitleSearch("苍穹来客", ["蒼穹來客"]).fallbackTerm).toBeUndefined();
});
