import { describe, expect, it } from "vitest";
import { updateWorkSnapshot, workUpdateFailureMessage, workUpdateKey, workUpdateListing } from "@/domain/work-updates";
import type { ConfirmedSourceWork } from "@/domain/confirmed-source-work";
import type { ResourceItem } from "@/domain/resource";
import { createWorkUpdateDigest, nextDigestCheck } from "@/domain/work-update-digest";

const binding: ConfirmedSourceWork = {
  mediaId: "bangumi:1",
  configId: "source-a",
  configType: "lnovel",
  endpoint: "https://example.test",
  sourceItemId: "12",
  title: "目录作品",
};
const first = { id: "volume-1", title: "第一卷" };
const second = { id: "volume-2", title: "第二卷" };

describe("work updates", () => {
  it("schedules opt-in checks and includes just the counts and titles reported by this run", () => {
    const hour = 60 * 60 * 1000;
    expect(nextDigestCheck(0, hour, hour)).toBeUndefined();
    expect(nextDigestCheck(3, hour, 2 * hour)).toBe(4 * hour);
    const finding = { mediaId: binding.mediaId, title: binding.title, source: "本地来源" };
    const digest = createWorkUpdateDigest(4, [{ ...finding, added: 0, failed: true, names: [] },
      { ...finding, added: 2, failed: false, names: ["第二卷", "第三卷"] }], hour);
    expect(digest).toMatchObject({ checked: 4, checkedAt: hour, added: 2, failed: 1, findings: [
      { failed: false, names: ["第二卷", "第三卷"] }, { failed: true },
    ] });
  });
  it("retains the source diagnostics returned as native IPC strings", () => {
    expect(workUpdateFailureMessage(" 只允许请求已接入的元数据 API 域名 ")).toBe("只允许请求已接入的元数据 API 域名");
    expect(workUpdateFailureMessage("[NETWORK_DNS] 域名解析失败（example.test）")).toContain("域名解析失败");
    expect(workUpdateFailureMessage(new Error("来源作品身份不匹配"))).toBe("来源作品身份不匹配");
    expect(workUpdateFailureMessage("  ")).toBe("来源检查失败。");
    expect(workUpdateFailureMessage(null)).toBe("来源检查失败。");
  });

  it("gives timeout failures the same retry message on native and browser transports", () => {
    expect(workUpdateFailureMessage(new DOMException("Timed out", "TimeoutError"))).toBe("读取来源目录超时，可以重试。");
    expect(workUpdateFailureMessage("[NETWORK_TIMEOUT] 请求超时（example.test）")).toBe("读取来源目录超时，可以重试。");
  });

  it("uses the first listing as the baseline and only notifies once for each new resource", () => {
    const baseline = updateWorkSnapshot(undefined, [first, first], "2026-11-30T00:00:00Z");
    expect(baseline).toMatchObject({ seen: [first.id], unread: [] });
    const newer = updateWorkSnapshot(baseline, [first, second, second], "2026-11-30T00:01:00Z");
    expect(newer).toMatchObject({ seen: [first.id, second.id], unread: [second] });
    const read = { ...newer, unread: [] };
    const omitted = updateWorkSnapshot(read, [second], "2026-11-30T00:02:00Z");
    expect(updateWorkSnapshot(omitted, [first, second], "2026-11-30T00:03:00Z").unread).toEqual([]);
  });

  it("keeps pending unread updates during a partial listing and separates changed work and source IDs", () => {
    const baseline = updateWorkSnapshot(undefined, [first], "2026-11-30T00:00:00Z");
    const newer = updateWorkSnapshot(baseline, [second], "2026-11-30T00:01:00Z");
    expect(updateWorkSnapshot(newer, [first], "2026-11-30T00:02:00Z").unread).toEqual([second]);
    expect(workUpdateKey(binding)).not.toBe(workUpdateKey({ ...binding, endpoint: "https://example.test/mirror" }));
    expect(workUpdateKey(binding)).not.toBe(workUpdateKey({ ...binding, sourceItemId: "13" }));
    expect(workUpdateKey(binding)).not.toBe(workUpdateKey({ ...binding, mediaId: "bangumi:2" }));
  });

  it("does not announce a Wenku8 EPUB illustration quality change as a new volume", () => {
    const epubBinding = { ...binding, configType: "wenku8_epub" as const };
    const epub: ResourceItem = {
      ...first, sourceId: "wenku8_epub", sourceItemId: "12", volume: 1, protocol: "http",
      targetUrl: "https://example.test/book", createdAt: "2026-11-30T00:00:00Z", metadata: {},
    };
    const baseline = updateWorkSnapshot(undefined, workUpdateListing(epubBinding, [epub]), epub.createdAt);
    const reencoded = { ...epub, id: "volume-1:orig" };
    expect(updateWorkSnapshot(baseline, workUpdateListing(epubBinding, [reencoded]), epub.createdAt).unread).toEqual([]);
  });
});
