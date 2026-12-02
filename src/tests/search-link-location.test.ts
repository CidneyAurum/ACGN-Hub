import { describe, expect, it } from "vitest";
import { searchLinkLocation } from "@/router/search-link-location";

describe("search links", () => {
  it.each([
    [" https://bgm.tv/subject/573423?tracking=example#section ", "bangumi%3A573423"],
    ["https://bangumi.tv/subject/573423", "bangumi%3A573423"],
    ["chii.in/subject/573423/", "bangumi%3A573423"],
    ["https://api.bgm.tv/v0/subjects/573423", "bangumi%3A573423"],
    ["http://vndb.org/v20424?tracking=example", "vndb%3Av20424"],
    ["vndb.org/v20424/", "vndb%3Av20424"],
  ])("opens the work identity for %s", (input, id) => {
    expect(searchLinkLocation(input)).toEqual({ path: "/media/" + id });
  });

  it.each([
    "玩乐关系",
    "573423",
    "v20424",
    "https://bgm.tv.example.test/subject/573423",
    "https://other.example@bgm.tv/subject/573423",
    "https://bgm.tv:8443/subject/573423",
    "https://bgm.tv/person/573423",
    "https://bgm.tv/subject/0",
    "https://api.bgm.tv/v0/subjects/573423/characters",
    "https://vndb.org/r20424",
    "ftp://vndb.org/v20424",
  ])("does not route %s directly to a work", (input) => {
    expect(searchLinkLocation(input)).toBeUndefined();
  });

  it("preserves the resource route for a supported source URL", () => {
    expect(searchLinkLocation("https://lnovel.animes.garden/bili/novel/4649?utm_source=sample")).toEqual({
      path: "/resources",
      query: { type: "novel", provider: "lnovel", q: "https://lnovel.animes.garden/bili/novel/4649", lookup: "lnovel" },
    });
  });
});
