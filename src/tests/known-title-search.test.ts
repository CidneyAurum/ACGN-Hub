import { expect, it, vi } from "vitest";
import type { MetadataProvider } from "@/application/metadata-ports";
import type { Media } from "@/domain/media";
import { recoverKnownTitles } from "@/infrastructure/metadata/known-title-search";

function novel(id: string, nsfw = false): Media {
  return { id, type: "novel", title: "示例小说", aliases: [], externalIds: [], metadata: { raw: { nsfw } } };
}

function bangumi(getById: MetadataProvider["getById"]): MetadataProvider {
  return { id: "bangumi", supportedTypes: ["novel"], search: async () => [], getById };
}

it("checks the catalogue ID, media category and search visibility of each recovered title", async () => {
  const getById = vi.fn()
    .mockResolvedValueOnce(novel("bangumi:9"))
    .mockResolvedValueOnce({ ...novel("bangumi:2"), type: "manga" })
    .mockResolvedValueOnce(novel("bangumi:3", true))
    .mockResolvedValueOnce(novel("bangumi:4"));
  const lookup = recoverKnownTitles(
    ["source:rss:book", "vndb:v6", "bangumi:1", "bangumi:2", "bangumi:3", "bangumi:4"],
    "novel", [bangumi(getById)], new AbortController().signal, () => false,
  );
  await expect(lookup.next()).resolves.toEqual({ value: novel("bangumi:4"), done: false });
  await expect(lookup.next()).resolves.toEqual({ value: undefined, done: true });
  expect(getById.mock.calls.flat()).toEqual(["bangumi:1", "bangumi:2", "bangumi:3", "bangumi:4"]);
});

it("stops scheduling further lookups when the query changes with an ID request pending", async () => {
  const controller = new AbortController();
  let resolvePending!: (item: Media) => void;
  const pending = new Promise<Media>((resolve) => { resolvePending = resolve; });
  const getById = vi.fn(() => pending);
  const lookup = recoverKnownTitles(["bangumi:1", "bangumi:2"], "novel", [bangumi(getById)], controller.signal, () => false);
  const next = lookup.next();
  await Promise.resolve();
  expect(getById.mock.calls).toHaveLength(1);
  controller.abort();
  await expect(next).resolves.toEqual({ value: undefined, done: true });
  resolvePending(novel("bangumi:1"));
  expect(getById.mock.calls).toHaveLength(1);
});

it("yields a completed lookup and skips later IDs already found by the keyword search", async () => {
  const getById = vi.fn(async (id: string) => novel(id));
  const visible = new Set(["bangumi:1"]);
  const lookup = recoverKnownTitles(
    ["bangumi:1", "bangumi:2", "bangumi:3", "bangumi:4"], "novel", [bangumi(getById)],
    new AbortController().signal, (id) => visible.has(id),
  );
  await expect(lookup.next()).resolves.toEqual({ value: novel("bangumi:2"), done: false });
  expect(getById.mock.calls.flat()).toEqual(["bangumi:2"]);
  visible.add("bangumi:3");
  await expect(lookup.next()).resolves.toEqual({ value: novel("bangumi:4"), done: false });
  expect(getById.mock.calls.flat()).toEqual(["bangumi:2", "bangumi:4"]);
});
