import { describe, expect, it } from "vitest";
import type { ConfirmedSourceWork } from "@/domain/confirmed-source-work";
import {
  exportWorkUpdateBackup, parseWorkUpdateBackup, planWorkUpdateImport, workUpdateBackupMaxBytes,
} from "@/domain/work-update-backup";
import { workUpdateKey, type WorkUpdateSnapshot } from "@/domain/work-updates";

const binding: ConfirmedSourceWork = {
  mediaId: "bangumi:900001", configId: "previous-config", configType: "lnovel", endpoint: "https://books.example.test/library",
  sourceItemId: "71", title: "目录作品",
};
const early = "2026-11-29T10:00:00Z";
const late = "2026-11-30T10:00:00.000Z";
const first = { id: "lnovel:https://books.example.test:71:1", title: "第一卷" };
const second = { id: "lnovel:https://books.example.test:71:2", title: "第二卷" };
const third = { id: "lnovel:https://books.example.test:71:3", title: "第三卷" };
const fourth = { id: "lnovel:https://books.example.test:71:4", title: "第四卷" };
const incoming: WorkUpdateSnapshot = { checkedAt: late, seen: [first.id, second.id, third.id, fourth.id], unread: [first, fourth] };
const record = { binding, snapshot: incoming };

function backupWith(records: unknown[], version = 1): string {
  return JSON.stringify({ format: "acgn-hub.work-updates", version, records });
}

describe("work update backup", () => {
  it("exports only snapshots with matching current bindings and projects the safe record fields", () => {
    const invalid = { ...binding, mediaId: "bangumi:900002" };
    const discarded = { ...binding, mediaId: "bangumi:900003" };
    const decorated = { ...binding, token: "old-source-secret" };
    const stored = { ...incoming, extra: "old-local-path", unread: [{ ...first, targetUrl: "https://sensitive.test" }, fourth] };
    const result = exportWorkUpdateBackup(new Map([
      [workUpdateKey(binding), stored],
      [workUpdateKey(invalid), { ...stored, checkedAt: "yesterday" }],
      [workUpdateKey(discarded), incoming],
    ]), [decorated, invalid]);
    expect(result).toMatchObject({ count: 1, omitted: 2 });
    expect(result.text).not.toMatch(/old-source-secret|old-local-path|sensitive.test/);
    expect(parseWorkUpdateBackup(result.text)).toEqual([record]);
    expect(stored.unread[0]).toHaveProperty("targetUrl");
  });

  it("reads UTF-8 BOM text and deduplicates seen IDs in their original order", () => {
    const duplicates = { ...record, snapshot: { ...incoming, seen: [first.id, second.id, first.id, third.id, second.id, fourth.id] } };
    expect(parseWorkUpdateBackup("\uFEFF" + backupWith([duplicates]))).toEqual([record]);
  });

  it("exports a historic check time and multiline unread labels in a form strict import accepts", () => {
    const snapshot = {
      ...incoming, checkedAt: "2026-11-30T18:00:00+08:00",
      unread: [{ ...first, title: "  第一卷\r\n雪夜\u0000 " }, { ...fourth, title: "\n " }],
    };
    const result = exportWorkUpdateBackup(new Map([[workUpdateKey(binding), snapshot]]), [binding]);
    expect(result).toMatchObject({ count: 1, omitted: 0 });
    expect(parseWorkUpdateBackup(result.text)).toEqual([{ ...record, snapshot: {
      ...incoming, unread: [{ ...first, title: "第一卷 雪夜" }, { ...fourth, title: fourth.id }],
    } }]);
    expect(snapshot.unread[0].title).toBe("  第一卷\r\n雪夜\u0000 ");
  });

  it("rejects invalid record shapes, credentials, dates, unread entries and unsupported versions", () => {
    const invalidBindings = [
      { ...binding, endpoint: "https://user:password@books.example.test/library" },
      { ...binding, endpoint: binding.endpoint + "?token=private" },
      { ...binding, sourceItemId: "71:chapter:1" },
      { ...binding, token: "private" },
    ];
    for (const invalid of invalidBindings) {
      expect(() => parseWorkUpdateBackup(backupWith([{ ...record, binding: invalid }]))).toThrow("无效的来源绑定");
    }
    for (const invalid of [
      { checkedAt: "2026-02-30T10:00:00Z" },
      { checkedAt: "2026-11-30" },
      { unread: [{ id: "unknown-id", title: "未知分卷" }] },
      { unread: [first, first] },
      { unread: [{ ...first, title: "\n" }] },
      { unread: [{ ...first, extra: "private" }] },
    ]) {
      expect(() => parseWorkUpdateBackup(backupWith([{ ...record, snapshot: { ...incoming, ...invalid } }]))).toThrow("无效的追更记录");
    }
    expect(() => parseWorkUpdateBackup(backupWith([record], 2))).toThrow("受支持的追更记录备份");
    expect(() => parseWorkUpdateBackup(backupWith([record, { ...record, binding: { ...binding, title: "更新过的作品名" } }]))).toThrow("重复");
  });

  it("validates the input byte length and record count", () => {
    expect(() => parseWorkUpdateBackup("字".repeat(Math.ceil(workUpdateBackupMaxBytes / 3)))).toThrow("2 MB");
    expect(() => parseWorkUpdateBackup(backupWith(new Array(4_001).fill(null)))).toThrow("4000");
    const oversized = { ...incoming, unread: [{ ...first, title: "字".repeat(Math.ceil(workUpdateBackupMaxBytes / 3)) }] };
    expect(() => exportWorkUpdateBackup(new Map([[workUpdateKey(binding), oversized]]), [binding])).toThrow("2 MB");
  });

  it("uses an exact configuration ID before remapping to a uniquely matching work and endpoint", () => {
    const renamed = { ...binding, configId: "new-config", title: "新设备书名" };
    const wrongWork = { ...renamed, configId: "other-work", sourceItemId: "72" };
    const wrongPath = { ...renamed, configId: "other-path", endpoint: binding.endpoint + "/other" };
    const otherType = { ...renamed, configId: "other-type", configType: "wenku8_epub" as const };
    const current = new Map<string, WorkUpdateSnapshot>();
    const exact = planWorkUpdateImport([record], [renamed, binding], current);
    expect([...exact.changes]).toEqual([[workUpdateKey(binding), incoming]]);
    const moved = planWorkUpdateImport([record], [wrongWork, wrongPath, otherType, renamed], current);
    expect([...moved.changes]).toEqual([[workUpdateKey(renamed), incoming]]);
    expect(moved.summary).toEqual({ added: 1, kept: 0, unavailable: 0, ambiguous: 0 });
    expect(planWorkUpdateImport([record], [wrongWork, wrongPath, otherType], current).summary.unavailable).toBe(1);
    expect(planWorkUpdateImport([record], [renamed, { ...renamed, configId: "duplicate-config" }], current).summary.ambiguous).toBe(1);
  });

  it("skips incoming configurations converging on one destination without depending on their order", () => {
    const target = { ...binding, configId: "new-config" };
    const colliding = { binding: { ...binding, configId: "previous-copy" }, snapshot: { ...incoming, unread: [] } };
    for (const order of [[record, colliding], [colliding, record]]) {
      const result = planWorkUpdateImport(order, [target], new Map());
      expect(result.changes.size).toBe(0);
      expect(result.summary).toEqual({ added: 0, kept: 0, unavailable: 0, ambiguous: 2 });
    }
  });

  it("keeps local statuses and merges unknown read history and unread items idempotently", () => {
    const key = workUpdateKey(binding);
    const existing = { checkedAt: early, seen: [first.id, second.id], unread: [second] };
    const current = new Map([[key, existing]]);
    const imported = planWorkUpdateImport([record], [binding], current);
    expect(imported.summary).toEqual({ added: 1, kept: 0, unavailable: 0, ambiguous: 0 });
    expect(imported.changes.get(key)).toEqual({ checkedAt: late, seen: [first.id, second.id, third.id, fourth.id], unread: [second, fourth] });
    expect(current.get(key)).toEqual(existing);

    const again = planWorkUpdateImport([record], [binding], imported.changes);
    expect(again.summary).toEqual({ added: 0, kept: 1, unavailable: 0, ambiguous: 0 });
    expect(again.changes.size).toBe(0);
  });

  it("imports an empty baseline, advances the check time alone and retains a newer local time", () => {
    const key = workUpdateKey(binding);
    const empty = { checkedAt: late, seen: [], unread: [] };
    const emptyRecord = { binding, snapshot: empty };
    expect(planWorkUpdateImport([emptyRecord], [binding], new Map()).changes.get(key)).toEqual(empty);
    const ageOnly = new Map([[key, { ...empty, checkedAt: early }]]);
    expect(planWorkUpdateImport([emptyRecord], [binding], ageOnly).changes.get(key)).toEqual(empty);
    const older = planWorkUpdateImport([{ ...record, snapshot: { ...incoming, checkedAt: early } }], [binding], new Map([[key, empty]]));
    expect(older.changes.get(key)).toEqual(incoming);
  });
});
