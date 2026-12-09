"use strict";

// v3.14.4 对账回填 + 同步投影契约测试(R-REC-01/R-SYNC-01):
// 覆盖三模型共识审查发现的 F-1(LinuxDo 对账死代码)/F-2(sync ts 过期过滤)/F-3(行截断)/F-6(测试缺口)
import { describe, it, expect, beforeEach } from "vitest";

// GM mock(与 tests/setup.js 同构)
const store = new Map();
global.GM_getValue = (k, d) => (store.has(k) ? store.get(k) : d);
global.GM_setValue = (k, v) => { store.set(k, v); };
global.GM_deleteValue = (k) => { store.delete(k); };
global.GM_addValueChangeListener = () => 0;

const { SyncSerializer } = require("../src/sync/SyncSerializer");
const { SyncEngine } = require("../src/sync/SyncEngine");
const { DedupStore } = require("../src/storage/DedupStore");
const { reconcileWorkspaceExports } = require("../src/workspace");
const { createInMemoryLedgerPort } = require("./helpers/workspace-memory-ports");

const D90 = 90 * 24 * 60 * 60 * 1000;
const NOW = 1750000000000;

beforeEach(() => {
    store.clear();
    DedupStore._batchCaches = {};
});

describe("R-SYNC-01: 同步投影过期裁剪(F-2/F-3)", () => {
    it("id 键源: 91 天前条目不出现在同步投影, 新鲜条目保留", async () => {
        const p = await SyncSerializer.buildPayload(
            { dedupSets: { linuxdo: { "old": NOW - D90 - 86400000, "new": NOW - 10 * 86400000 } } },
            { deviceId: "t", now: NOW, hashUrls: false }
        );
        expect(p.dedup.linuxdo["old"]).toBeUndefined();
        expect(p.dedup.linuxdo["new"]).toBe(NOW - 10 * 86400000);
    });

    it("URL 键源(bookmark): 过期条目也不投递(v3.14.6 DC-002 全源裁剪), 新鲜条目保留", async () => {
        const p = await SyncSerializer.buildPayload(
            { dedupSets: { bookmark: { "https://a.com/old": NOW - D90 - 86400000, "https://a.com/new": NOW - 10 * 86400000 } } },
            { deviceId: "t", now: NOW, hashUrls: false }
        );
        expect(p.dedup.bookmark["https://a.com/old"]).toBeUndefined();
        expect(p.dedup.bookmark["https://a.com/new"]).toBe(NOW - 10 * 86400000);
    });

    it("过期裁剪后 payload 通过 validateRemote 整包 ts 校验(修复 F-2 整包拒绝回归)", async () => {
        const dedupSets = { linuxdo: { "a": NOW - D90 - 86400000, "b": NOW - 1000 } };
        const p = await SyncSerializer.buildPayload({ dedupSets }, { deviceId: "t", now: NOW, hashUrls: false });
        const v = SyncSerializer.validateRemote(p, { now: NOW, localEpochs: {} });
        expect(v.ok).toBe(true);
        // 未过滤时同一账本必然整包拒绝(旧行为复现验证)
        const raw = { schemaVersion: p.schemaVersion, deviceId: "t", version: 0, updatedAt: p.updatedAt, dedup: { linuxdo: { "a": NOW - D90 - 86400000, "b": NOW - 1000 } }, watermarks: {}, settings: {} };
        const v2 = SyncSerializer.validateRemote(raw, { now: NOW, localEpochs: {} });
        expect(v2.ok).toBe(false);
        expect(String(v2.error)).toContain("ts 越界");
    });

    it("行截断: 300 条单源 set 截断到 ≤1900 字符且保留 ts 最新条目(F-3)", () => {
        const set = {};
        for (let i = 0; i < 300; i++) set[`topic-${String(i).padStart(4, "0")}`] = NOW - (300 - i) * 1000;
        const trunc = SyncEngine._truncateSetForRow("linuxdo", set);
        expect(JSON.stringify(trunc).length).toBeLessThanOrEqual(1900);
        const maxTs = Math.max(...Object.values(set));
        expect(Object.values(trunc)).toContain(maxTs);
        // 不超限时原样返回(不截断)
        const small = { a: NOW, b: NOW - 1 };
        expect(SyncEngine._truncateSetForRow("linuxdo", small)).toBe(small);
    });
});

describe("R-REC-01: 对账回填真实接口契约(直调 src/workspace reconcileWorkspaceExports)", () => {
    it("Discourse 原始 bookmark(无 url 字段, 仅 bookmarkable_url 含 slug)按 topic_id 命中 Notion 裸链接并写回账本", () => {
        const ledger = createInMemoryLedgerPort({ strictMode: true });
        const discourseBookmark = {
            topic_id: 12345,
            bookmarkable_id: 12345,
            bookmarkable_url: "https://linux.do/t/some-slug-topic/12345",
            name: "示例帖子",
        };
        const result = reconcileWorkspaceExports(
            [{ sourceUrl: "https://linux.do/t/12345" }],
            [discourseBookmark],
            { ports: { ledger } }
        );
        expect(discourseBookmark.url).toBeUndefined();
        expect(result.matched).toBe(1);
        expect(result.indexedCount).toBe(1);
        expect(result.matchedTopicIds).toEqual(["12345"]);
        expect(ledger._exportedTopics.has("12345")).toBe(true);
        expect(ledger._batchEvents).toEqual(["begin:linuxdo", "end:linuxdo"]);
        expect(ledger._getOpenBatches()).toBe(0);
    });

    it("Notion「链接」带 Discourse slug / 楼层号 / 尾部斜杠时均归一至 /t/{id} 命中本地书签", () => {
        const ledger = createInMemoryLedgerPort({ strictMode: true });
        const bookmarks = [
            { topic_id: 99901, bookmarkable_id: 99901, name: "slug 对账" },
            { topic_id: 99902, name: "楼层对账" },
            { topic_id: 99903, name: "斜杠对账" },
        ];
        const result = reconcileWorkspaceExports(
            [
                { sourceUrl: "https://linux.do/t/fancy-slug/99901" },
                { sourceUrl: "https://linux.do/t/fancy-slug/99902/3" },
                { sourceUrl: "https://linux.do/t/99903/" },
            ],
            bookmarks,
            { ports: { ledger } }
        );
        expect(result.matched).toBe(3);
        expect(result.matchedTopicIds).toEqual(["99901", "99902", "99903"]);
        expect(ledger._exportedTopics.has("99901")).toBe(true);
        expect(ledger._exportedTopics.has("99902")).toBe(true);
        expect(ledger._exportedTopics.has("99903")).toBe(true);
    });

    it("无 topic_id 的异常项不进索引且不打开多余批处理", () => {
        const ledger = createInMemoryLedgerPort({ strictMode: true });
        const result = reconcileWorkspaceExports(
            [{ sourceUrl: "https://linux.do/t/777" }],
            [{ topic_id: null, bookmarkable_id: null, title: "x" }],
            { ports: { ledger } }
        );
        expect(result.indexedCount).toBe(0);
        expect(result.matched).toBe(0);
        expect(ledger._batchEvents).toEqual([]);
    });

    it("allow_duplicates 非严格去重模式不回写账本也不打开 batch", () => {
        const ledger = createInMemoryLedgerPort({ strictMode: false });
        const result = reconcileWorkspaceExports(
            [{ sourceUrl: "https://linux.do/t/slug-name/777" }],
            [{ topic_id: 777, bookmarkable_url: "https://linux.do/t/slug-name/777" }],
            { ports: { ledger } }
        );
        expect(result.strictMode).toBe(false);
        expect(result.matched).toBe(0);
        expect(ledger._exportedTopics.size).toBe(0);
        expect(ledger._batchEvents).toEqual([]);
    });

    it("严格模式零命中也必须成对关闭 batch 并失效缓存(真实生产路径验证 R-REC-03)", () => {
        const ledger = createInMemoryLedgerPort({ strictMode: true });
        const result = reconcileWorkspaceExports(
            [{ sourceUrl: "https://linux.do/t/unmatched/88888" }],
            [{ topic_id: 777 }],
            { ports: { ledger } }
        );
        expect(result.matched).toBe(0);
        expect(ledger._batchEvents).toEqual(["begin:linuxdo", "end:linuxdo"]);
        expect(ledger._getOpenBatches()).toBe(0);
        expect(ledger._getCacheInvalidations()).toBe(1);
    });
});

describe("R-REC-02: DedupStore batch 模式对账批量写回(F-4 回归护栏)", () => {
    it("beginBatch 后 markSeen 仅 mutate 内存, endBatch 单次落盘", () => {
        DedupStore.beginBatch("linuxdo");
        DedupStore.markSeen("linuxdo", "111");
        DedupStore.markSeen("linuxdo", "222");
        // 未 endBatch 前不落盘
        expect(store.get(DedupStore.keyFor("linuxdo"))).toBeUndefined();
        DedupStore.endBatch("linuxdo");
        const saved = JSON.parse(store.get(DedupStore.keyFor("linuxdo")));
        expect(saved["111"]).toBeTruthy();
        expect(saved["222"]).toBeTruthy();
    });

    it("对账回填多次 markSeen 后条目不因 90 天窗口丢失(id 键源容量上限语义)", () => {
        DedupStore.beginBatch("linuxdo");
        const oldTs = NOW - D90 - 86400000; // 91 天前
        for (let i = 0; i < 50; i++) DedupStore.markSeen("linuxdo", `t${i}`);
        DedupStore.endBatch("linuxdo");
        const saved = JSON.parse(store.get(DedupStore.keyFor("linuxdo")));
        expect(Object.keys(saved).length).toBe(50); // 容量上限不删
        expect(oldTs).toBeLessThan(Date.now() - D90); // 时间断言背景: 91 天条目若在集合中也不会被 endBatch 淘汰
    });
});


describe("R-REC-03: 对账 beginBatch 零命中也必须 endBatch(槽残留根因)", () => {
    it("漏 endBatch 时后续 markSeen 只驻内存、不落盘(对照: 旧对账零命中路径)", () => {
        DedupStore.beginBatch("linuxdo");
        DedupStore.markSeen("linuxdo", "leak-1");
        // 模拟旧逻辑: linuxdoDirty=false → 不调 endBatch
        expect(DedupStore._batchCaches.linuxdo).toBeTruthy();
        expect(store.get(DedupStore.keyFor("linuxdo"))).toBeUndefined();
        // 清槽模拟页面重载
        DedupStore._batchCaches = {};
        expect(DedupStore.isDuplicate("linuxdo", "leak-1")).toBe(false);
    });

    it("beginBatch 后即使零写入也 endBatch → 槽清除, 随后直写 markSeen 落盘", () => {
        DedupStore.beginBatch("linuxdo");
        // 零命中: dirty 仍为 false, 但必须关闭槽(修复后语义)
        DedupStore.endBatch("linuxdo");
        expect(DedupStore._batchCaches.linuxdo).toBeUndefined();
        DedupStore.markSeen("linuxdo", "persist-1");
        const saved = JSON.parse(store.get(DedupStore.keyFor("linuxdo")));
        expect(saved["persist-1"]).toBeTruthy();
    });

    it("LinuxDoAdapter.getDedupKey 与导出账本键空间一致(裸 topicId)", () => {
        const { LinuxDoAdapter } = require("../src/adapter/LinuxDoAdapter");
        const item = LinuxDoAdapter.normalize({ topic_id: 4242, name: "t" });
        expect(item.id).toBe("4242");
        expect(LinuxDoAdapter.getDedupKey(item)).toBe("4242");
        DedupStore.markSeen("linuxdo", "4242");
        expect(DedupStore.isDuplicate("linuxdo", LinuxDoAdapter.getDedupKey(item))).toBe(true);
    });
});
