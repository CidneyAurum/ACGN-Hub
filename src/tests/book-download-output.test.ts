import { describe, expect, it } from "vitest";
import { bookDownloadOutput, bookDownloadUnitSuffix } from "@/domain/book-download-output";
import { catalogueSourceMediaId, type SourceDisplayNameIdentity } from "@/domain/source-display-name";
import type { SourceConfig } from "@/domain/source";

const root = "D:\\Books";
const config: SourceConfig = { id: "first", type: "wenku8_epub", url: "https://books.test/epub", name: "电子书目录",
  enabled: true, createdAt: "2026-12-01T00:00:00Z", updatedAt: "2026-12-01T00:00:00Z" };
const source: SourceDisplayNameIdentity = { type: "wenku8_epub", catalogue: "a".repeat(64), itemId: "73" };
const media = { id: catalogueSourceMediaId(source), metadata: {
  sourceConfigId: config.id, sourceDisplayName: source, sourceType: source.type, sourceItemId: source.itemId,
} };
const resource = { id: "volume-one", sourceId: "wenku8_epub:https://books.test/epub", sourceItemId: "73" };
const input = { root, title: "纸都手记", filename: "纸都手记 - 第1卷.epub", media, resource, config };

describe("book delivery directories", () => {
  it("keeps chapters together and preserves a verified directory across configuration or local ID changes", async () => {
    const first = await bookDownloadOutput(input);
    const second = await bookDownloadOutput({ ...input, filename: "纸都手记 - 第2卷.epub", resource: { ...resource, id: "volume-two" } });
    const reconfigured = await bookDownloadOutput({ ...input, config: { ...config, id: "moved", endpointRevision: "new" }, media: {
      ...media, metadata: { ...media.metadata, sourceConfigId: "moved" },
    } });
    const legacy = await bookDownloadOutput({ ...input, media: { ...media, id: "source:first:73" } });
    expect(first.directory).toMatch(/^D:\\Books\\纸都手记 \[[a-f0-9]{24}\]$/);
    expect(first.filename).toMatch(/^纸都手记 - 第1卷 \[[a-f0-9]{24}\]\.epub$/);
    expect(first.path).toBe(`${first.directory}\\${first.filename}`);
    expect(second.directory).toBe(first.directory);
    expect(second.path).not.toBe(first.path);
    expect(reconfigured).toEqual(first);
    expect(legacy).toEqual(first);
  });

  it("separates different unit IDs even when their names are equal or normalize to the same basename", async () => {
    const one = await bookDownloadOutput({ ...input, filename: "插画/特典.txt" });
    const two = await bookDownloadOutput({ ...input, filename: "插画\\特典.txt", resource: { ...resource, id: "bonus-two" } });
    const third = await bookDownloadOutput({ ...input, filename: "插画/特典.txt", resource: { ...resource, id: "bonus-three" } });
    const retry = await bookDownloadOutput({ ...input, filename: "插画/特典.txt" });
    expect(new Set([one.path, two.path, third.path]).size).toBe(3);
    expect(retry.path).toBe(one.path);
    for (const output of [one, two, third]) {
      expect(output.directory).toBe(one.directory);
      expect(output.filename).toMatch(/^插画_特典 \[[a-f0-9]{24}\]\.txt$/);
      expect(bookDownloadUnitSuffix(output.filename.slice(0, -4))).toMatch(/^ \[[a-f0-9]{24}\]$/);
    }
  });

  it("separates same-named works and different credential revisions without placing credentials in paths", async () => {
    const original = await bookDownloadOutput(input);
    const other = await bookDownloadOutput({ ...input, media: { id: "bangumi:91", metadata: {} } });
    expect(other.filename).toBe(original.filename);
    expect(other.path.toLowerCase()).not.toBe(original.path.toLowerCase());
    const privateConfig = { ...config, type: "copymanga" as const, url: "https://api.fixture.test", token: "fixture-private-token", endpointRevision: "old" };
    const privateInput = { ...input, config: privateConfig, media: { id: "bangumi:92", metadata: {} },
      resource: { ...resource, sourceId: "copymanga:https://api.fixture.test" } };
    const old = await bookDownloadOutput(privateInput);
    const next = await bookDownloadOutput({ ...privateInput, config: { ...privateConfig, token: "new-private-token", endpointRevision: "new" } });
    expect(next.directory).not.toBe(old.directory);
    expect(next.path + old.path).not.toContain("private-token");
  });

  it("retains the volume identity and extension when Windows or Android must shorten a filename", async () => {
    const title = "😀纸都动漫".repeat(80);
    const filename = `${title} - 第一卷.epub`;
    for (const outputRoot of [root, "/data/user/0/local.acgnhub.mobile/files/Files/Books"]) {
      const one = await bookDownloadOutput({ ...input, root: outputRoot, title, filename });
      const two = await bookDownloadOutput({ ...input, root: outputRoot, title, filename: `${title} - 第二卷.epub`, resource: { ...resource, id: "volume-two" } });
      expect(one.directory).toBe(two.directory);
      expect(one.filename).toMatch(/ \[[a-f0-9]{24}\]\.epub$/);
      expect(one.filename).not.toMatch(/[\uD800-\uDFFF]/u);
      expect(one.path).not.toBe(two.path);
      if (outputRoot === root) expect(one.filename.length).toBeLessThanOrEqual(135);
      else expect(new TextEncoder().encode(one.filename).length).toBeLessThanOrEqual(190);
    }
  });
});
