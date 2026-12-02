import { describe, expect, it } from "vitest";
import { canReuseLegacySourceMedia, exactSourceMediaId, sourceEndpointRevision } from "@/domain/exact-source-work";
import { sourceDisplayNameForReading } from "@/domain/local-download";
import type { Media } from "@/domain/media";
import type { SourceConfig } from "@/domain/source";
import { displayNameCatalogueProviderId, sourceDisplayNameForMedia, type SourceDisplayNameIdentity } from "@/domain/source-display-name";

const source: SourceConfig = {
  id: "old-config", type: "lnovel", name: "旧配置", url: "https://catalogue.test", enabled: true,
  createdAt: "2026-12-02T00:00:00.000Z", updatedAt: "2026-12-02T00:00:00.000Z",
};
const lnovelIdentity: SourceDisplayNameIdentity = { type: "lnovel", catalogue: "a".repeat(64), itemId: "73" };

function book(config: SourceConfig, identity?: SourceDisplayNameIdentity, legacy = false): Media {
  return {
    id: legacy ? `source:${config.id}:73` : exactSourceMediaId(config, "73", identity),
    type: config.type === "copymanga" ? "manga" : "novel", title: "作品", aliases: [], externalIds: [],
    metadata: {
      sourceConfigId: config.id, sourceType: config.type, sourceItemId: "73",
      sourceProviderId: displayNameCatalogueProviderId(config),
      ...(identity ? { sourceDisplayName: identity } : {}),
    },
  };
}

describe("exact source work identity", () => {
  it("uses the same public work ID across config IDs and isolates reused item IDs at different catalogues", () => {
    const renamed = { ...source, id: "new-config", name: "新配置" };
    const other = { ...source, url: "https://elsewhere.test" };
    const otherIdentity = { ...lnovelIdentity, catalogue: "b".repeat(64) };
    const original = book(source, lnovelIdentity);
    expect(original.id).toBe(`source:catalogue:lnovel:${lnovelIdentity.catalogue}:73`);
    expect(book(renamed, lnovelIdentity).id).toBe(original.id);
    expect(book(other, otherIdentity).id).not.toBe(original.id);
    expect(sourceDisplayNameForMedia(original)).toEqual(lnovelIdentity);
    expect(sourceDisplayNameForMedia({ ...original, metadata: { ...original.metadata, sourceDisplayName: otherIdentity } })).toBeUndefined();
    expect(sourceDisplayNameForReading(original.id, otherIdentity)).toBeUndefined();
  });

  it("uses a local connection revision when a catalogue identity is unavailable", () => {
    const privateSource = { ...source, type: "copymanga" as const, token: "private" };
    expect(displayNameCatalogueProviderId(privateSource)).toBeUndefined();
    expect(sourceEndpointRevision(privateSource)).toBe(source.createdAt);
    expect(exactSourceMediaId(privateSource, "work")).toBe(`source:old-config:connection:${encodeURIComponent(source.createdAt)}:work`);
    const revised = { ...privateSource, endpointRevision: "endpoint-revision", connectionRevision: "toggle-a" };
    const sameEndpoint = { ...revised, connectionRevision: "toggle-b", enabled: false };
    expect(exactSourceMediaId(revised, "work")).toBe("source:old-config:connection:endpoint-revision:work");
    expect(exactSourceMediaId(sameEndpoint, "work")).toBe(exactSourceMediaId(revised, "work"));
    expect(exactSourceMediaId(revised, "work", { type: "copymanga", catalogue: "a".repeat(64), itemId: "work" })).toBe(exactSourceMediaId(revised, "work"));
    expect(exactSourceMediaId(source, "74", lnovelIdentity)).toBe(exactSourceMediaId(source, "74"));
  });

  it("canonicalizes MangaDex UUIDs across current and legacy reading IDs", () => {
    const itemId = "ABCD1234-1234-1234-1234-123456789ABC";
    const config = { ...source, type: "mangadex" as const };
    const identity: SourceDisplayNameIdentity = { type: "mangadex", catalogue: "a".repeat(64), itemId };
    const mediaId = exactSourceMediaId(config, itemId, identity);
    expect(mediaId).toBe(`source:catalogue:mangadex:${identity.catalogue}:${itemId.toLowerCase()}`);
    expect(sourceDisplayNameForReading(mediaId, identity)).toEqual(identity);
    expect(sourceDisplayNameForReading(`source:${config.id}:${itemId}`, { ...identity, itemId: itemId.toLowerCase() })).toBeDefined();
  });

  it("reuses a legacy ID only with matching saved catalogue or verified public provider evidence", () => {
    const renamed = { ...source, id: "new-config" };
    const other = { ...source, url: "https://elsewhere.test" };
    const scoped = book(source, lnovelIdentity, true);
    expect(canReuseLegacySourceMedia(scoped, book(renamed, lnovelIdentity))).toBe(true);
    expect(canReuseLegacySourceMedia(scoped, book(renamed, { ...lnovelIdentity, catalogue: "b".repeat(64) }))).toBe(false);
    expect(canReuseLegacySourceMedia(book(source, undefined, true), book(source, lnovelIdentity))).toBe(true);
    expect(canReuseLegacySourceMedia(book(source, undefined, true), book(renamed, lnovelIdentity))).toBe(false);
    expect(canReuseLegacySourceMedia(book(source, undefined, true), book(other))).toBe(false);
    expect(canReuseLegacySourceMedia({ ...scoped, id: "source:unknown:73" }, book(renamed, lnovelIdentity))).toBe(false);
    expect(canReuseLegacySourceMedia({ ...scoped, metadata: { ...scoped.metadata, sourceDisplayName: {} } }, book(renamed, lnovelIdentity))).toBe(false);
    const copy = { ...source, type: "copymanga" as const };
    const copyIdentity = { ...lnovelIdentity, type: "copymanga" as const };
    expect(canReuseLegacySourceMedia(book(copy, undefined, true), book(copy, copyIdentity))).toBe(false);
    expect(canReuseLegacySourceMedia(book(copy, copyIdentity, true), book(copy, copyIdentity))).toBe(true);
  });
});
