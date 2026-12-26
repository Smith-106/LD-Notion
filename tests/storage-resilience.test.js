"use strict";

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
const fs = require("fs");
const os = require("os");
const path = require("path");

const { CONFIG } = require("../src/config");
const { BackupCrypto } = require("../src/utils");
const {
    Storage,
    SyncState,
    DedupStore,
    CorruptQuarantine,
    SchemaRegistry,
    StorageBackup,
} = require("../src/storage");
const { SyncStateV2 } = require("../src/storage/SyncState");
const { CredentialVault } = require("../src/auth");
const { on, off } = require("../src/coordination/event-bus");
const releaseIntegrity = require("../scripts/verify-release-integrity");

function clearEventBus() {
    off();
}

function resetStorageSingletons() {
    DedupStore._batchCaches = Object.create(null);
    SyncStateV2._cache = null;
    SyncStateV2._dirty = false;
    SyncStateV2._emitOnFlush = false;
    SyncStateV2._savePending = false;
    if (SyncStateV2._saveTimerId !== null) {
        globalThis.clearTimeout?.(SyncStateV2._saveTimerId);
        SyncStateV2._saveTimerId = null;
    }
    Storage._exportedTopicsCache = null;
    Storage._exportedTopicsMigrated = false;
    SchemaRegistry.resetCustomMigrations();
    Storage.CredentialVault = CredentialVault;
}

describe("M1: CorruptQuarantine — 损坏 JSON 隔离备份（零静默覆盖）", () => {
    beforeEach(() => {
        resetStorageSingletons();
        clearEventBus();
    });

    afterEach(() => {
        vi.restoreAllMocks();
        clearEventBus();
    });

    it("DedupStore._loadSet 遇到语法损坏 JSON 时先转存隔离键并发出告警事件", () => {
        const key = DedupStore.keyFor("linuxdo");
        const corruptRaw = '{"123": 1700000000000, "broken": ';
        GM_setValue(key, corruptRaw);

        const events = [];
        on("storage:corrupt-quarantined", (payload) => events.push(payload));

        const seen = DedupStore.getSeen("linuxdo");
        expect(seen).toEqual({});

        const list = CorruptQuarantine.list(key);
        expect(list).toHaveLength(1);
        expect(list[0].reason).toBe("json_parse_error");
        expect(list[0].sourceType).toBe("linuxdo");
        expect(CorruptQuarantine.read(list[0].key)).toBe(corruptRaw);

        expect(events).toHaveLength(1);
        expect(events[0].storageKey).toBe(key);

        // 即使后续写入新条目覆盖主键，隔离备份仍完整保留原始损坏串
        DedupStore.markSeen("linuxdo", "999");
        expect(CorruptQuarantine.read(list[0].key)).toBe(corruptRaw);
    });

    it("DedupStore._loadSet 遇到非纯对象（数组/null/原始值）时同样隔离而不静默丢弃", () => {
        const key = DedupStore.keyFor("zhihu");
        for (const badRaw of ["[1,2,3]", "null", '"oops"', "42"]) {
            GM_setValue(key, badRaw);
            expect(DedupStore.getSeen("zhihu")).toEqual({});
        }
        // 上限 3 份，FIFO 淘汰最早的 "[1,2,3]"
        const list = CorruptQuarantine.list(key);
        expect(list).toHaveLength(3);
        const contents = list.map((item) => CorruptQuarantine.read(item.key));
        expect(contents).toEqual(["null", '"oops"', "42"]);
    });

    it("CorruptQuarantine 超出 3 份时调用 GM_deleteValue 淘汰最旧隔离键且支持 clear", () => {
        const key = "ldb_test_ring";
        const first = CorruptQuarantine.quarantine(key, "raw-1", { reason: "test" });
        CorruptQuarantine.quarantine(key, "raw-2", { reason: "test" });
        CorruptQuarantine.quarantine(key, "raw-3", { reason: "test" });
        CorruptQuarantine.quarantine(key, "raw-4", { reason: "test" });

        expect(CorruptQuarantine.read(first.key)).toBeNull();
        const list = CorruptQuarantine.list(key);
        expect(list).toHaveLength(3);
        expect(list.map((e) => CorruptQuarantine.read(e.key))).toEqual(["raw-2", "raw-3", "raw-4"]);

        const cleared = CorruptQuarantine.clear(key);
        expect(cleared).toBe(3);
        expect(CorruptQuarantine.list(key)).toEqual([]);
    });

    it("SyncState._load 遇到损坏 JSON 或数组时先转存隔离键再回退默认结构", () => {
        const key = CONFIG.STORAGE_KEYS.AUTO_SYNC_STATE;
        const corruptRaw = '{"version":2,"sources":BROKEN';
        GM_setValue(key, corruptRaw);

        const events = [];
        on("storage:corrupt-quarantined", (p) => events.push(p));

        const state = SyncState.getSourceState("linuxdo");
        expect(state.watermark).toBeNull();
        expect(events).toHaveLength(1);
        expect(events[0].kind).toBe("sync_state");
        expect(events[0].reason).toBe("json_parse_error");

        const list = CorruptQuarantine.list(key);
        expect(list).toHaveLength(1);
        expect(CorruptQuarantine.read(list[0].key)).toBe(corruptRaw);

        // 非纯对象数组分支
        SyncStateV2._cache = null;
        GM_setValue(key, '["bad-array"]');
        SyncState.getSourceState("bookmark");
        const listAfter = CorruptQuarantine.list(key);
        expect(listAfter).toHaveLength(2);
        expect(listAfter[1].reason).toBe("non_plain_object");
    });

    it("正常空对象或合法状态不会触发误隔离", () => {
        const key = DedupStore.keyFor("linuxdo");
        DedupStore.markSeen("linuxdo", "101");
        expect(DedupStore.isDuplicate("linuxdo", "101")).toBe(true);
        expect(CorruptQuarantine.list(key)).toEqual([]);

        SyncState.updateSourceState("linuxdo", { lastOutcome: "success" });
        SyncState.forceFlush();
        SyncStateV2._cache = null;
        expect(SyncState.getSourceState("linuxdo").lastOutcome).toBe("success");
        expect(CorruptQuarantine.list(CONFIG.STORAGE_KEYS.AUTO_SYNC_STATE)).toEqual([]);
    });
});

describe("M1: DedupStore / SyncState 写失败防护与事件告警", () => {
    beforeEach(() => {
        resetStorageSingletons();
        clearEventBus();
    });

    afterEach(() => {
        vi.restoreAllMocks();
        clearEventBus();
    });

    it("DedupStore._saveSet 捕获 GM_setValue 异常，发 storage:write-failed 且不发 state-committed", () => {
        const failed = [];
        const committed = [];
        on("storage:write-failed", (p) => failed.push(p));
        on("storage:state-committed", (p) => committed.push(p));

        const origSet = globalThis.GM_setValue;
        globalThis.GM_setValue = () => { throw new Error("QuotaExceededError"); };
        try {
            const ok = DedupStore._saveSet("linuxdo", { "1": Date.now() });
            expect(ok).toBe(false);
            expect(failed).toHaveLength(1);
            expect(failed[0].kind).toBe("dedup");
            expect(failed[0].error).toContain("QuotaExceededError");
            expect(committed).toHaveLength(0);
        } finally {
            globalThis.GM_setValue = origSet;
        }
    });

    it("DedupStore.flushBatch 写入失败时保留 dirty 状态，恢复后重试可成功落盘", () => {
        DedupStore.beginBatch("linuxdo");
        DedupStore.markSeen("linuxdo", "topic-77");

        const origSet = globalThis.GM_setValue;
        globalThis.GM_setValue = () => { throw new Error("disk full"); };
        try {
            DedupStore.flushBatch("linuxdo");
            expect(DedupStore._batchCaches.linuxdo.dirty).toBe(true);
            expect(DedupStore._batchCaches.linuxdo.dirtyKeys.has("topic-77")).toBe(true);
        } finally {
            globalThis.GM_setValue = origSet;
        }

        // 存储恢复后 endBatch 落盘成功
        DedupStore.endBatch("linuxdo");
        expect(DedupStore.isDuplicate("linuxdo", "topic-77")).toBe(true);
    });

    it("SyncState._flushSave 写入失败时保留 _dirty 并发出 storage:write-failed，随后恢复重试成功", () => {
        const failed = [];
        const committed = [];
        on("storage:write-failed", (p) => failed.push(p));
        on("storage:state-committed", (p) => committed.push(p));

        SyncState.updateSourceState("linuxdo", { lastOutcome: "success", lastSuccessAt: 1700000000000 });

        const origSet = globalThis.GM_setValue;
        globalThis.GM_setValue = () => { throw new Error("QuotaExceededError"); };
        try {
            SyncState.forceFlush();
            expect(SyncStateV2._dirty).toBe(true);
            expect(SyncStateV2._emitOnFlush).toBe(true);
            expect(failed).toHaveLength(1);
            expect(failed[0].kind).toBe("sync_state");
            expect(committed).toHaveLength(0);
        } finally {
            globalThis.GM_setValue = origSet;
        }

        SyncState.forceFlush();
        expect(SyncStateV2._dirty).toBe(false);
        expect(committed).toHaveLength(1);
    });
});

describe("M1: BackupCrypto — 纯 WebCrypto AES-256-GCM 加密备份", () => {
    it("支持中英文及大体积 JSON 加解密往返，且每次随机 salt/IV 互异", async () => {
        const payload = {
            title: "LD-Notion 本地备份测试",
            entries: Array.from({ length: 400 }, (_, i) => ({ id: i, text: `条目-${i}-测试数据` })),
        };
        const env1 = await BackupCrypto.encryptJson(payload, "correct-horse-battery", { iterations: 100000 });
        const env2 = await BackupCrypto.encryptJson(payload, "correct-horse-battery", { iterations: 100000 });

        expect(BackupCrypto.isEncryptedEnvelope(env1)).toBe(true);
        expect(env1.salt).not.toBe(env2.salt);
        expect(env1.iv).not.toBe(env2.iv);
        expect(env1.ciphertext).not.toBe(env2.ciphertext);

        const decrypted = await BackupCrypto.decryptJson(env1, "correct-horse-battery");
        expect(decrypted).toEqual(payload);
    });

    it("拒绝错误口令、篡改密文、低迭代次数及空口令", async () => {
        await expect(BackupCrypto.encryptJson({ a: 1 }, "")).rejects.toThrow("口令不能为空");
        await expect(BackupCrypto.encryptJson({ a: 1 }, "pass", { iterations: 50000 })).rejects.toThrow("迭代次数无效");

        const env = await BackupCrypto.encryptJson({ secret: "ok" }, "my-pass", { iterations: 100000 });
        await expect(BackupCrypto.decryptJson(env, "wrong-pass")).rejects.toThrow("备份解密失败");

        const tamperedCipher = { ...env, ciphertext: "AA" + env.ciphertext.slice(2) };
        await expect(BackupCrypto.decryptJson(tamperedCipher, "my-pass")).rejects.toThrow("备份解密失败");

        const lowIter = { ...env, iterations: 1000 };
        await expect(BackupCrypto.decryptJson(lowIter, "my-pass")).rejects.toThrow("迭代次数无效");

        const badAad = { ...env, aad: "wrong-aad" };
        await expect(BackupCrypto.decryptJson(badAad, "my-pass")).rejects.toThrow("不支持的加密备份");
    });
});

describe("M1: SchemaRegistry — Schema 版本注册与幂等迁移", () => {
    beforeEach(() => {
        resetStorageSingletons();
        clearEventBus();
    });

    it("列举全部核心账本淘汰策略，明确区分 10k 导出事实与 90d 去重账本", () => {
        const schemas = SchemaRegistry.listSchemas();
        const byId = Object.fromEntries(schemas.map((s) => [s.id, s]));
        expect(byId.linuxdo_export_ledger.evictionPolicy).toBe("capacity_10000_no_ttl");
        expect(byId.bookmark_export_ledger.evictionPolicy).toBe("capacity_10000_no_ttl");
        expect(byId.url_dedup_ledgers.evictionPolicy).toBe("ttl_90d");
    });

    it("默认 1 -> 2 迁移将 V1 SyncState 归一化并落盘版本号，重复调用幂等", () => {
        GM_setValue(CONFIG.STORAGE_KEYS.AUTO_SYNC_STATE, JSON.stringify({
            bookmarks: { watermark: { time: "2025-01-01T00:00:00.000Z", ids: ["b1"] }, snapshot: { k: 1 } },
        }));

        const events = [];
        on("storage:schema-migrated", (p) => events.push(p));

        const res1 = SchemaRegistry.ensureMigrated();
        expect(res1.migrated).toBe(true);
        expect(res1.fromVersion).toBe(1);
        expect(res1.toVersion).toBe(2);
        expect(events).toHaveLength(1);

        const rawSync = JSON.parse(GM_getValue(CONFIG.STORAGE_KEYS.AUTO_SYNC_STATE, "{}"));
        expect(rawSync.version).toBe(2);
        expect(rawSync.sources.bookmark.snapshot).toEqual({ k: 1 });

        const res2 = SchemaRegistry.ensureMigrated();
        expect(res2.migrated).toBe(false);
        expect(res2.toVersion).toBe(2);
    });

    it("支持自定义递增迁移并隔离损坏的 schema 版本记录", () => {
        GM_setValue(CONFIG.STORAGE_KEYS.STORAGE_SCHEMA_VERSION, "{corrupt-schema");
        expect(SchemaRegistry.getVersion()).toBe(1);
        expect(CorruptQuarantine.list(CONFIG.STORAGE_KEYS.STORAGE_SCHEMA_VERSION)).toHaveLength(1);

        let ranV3 = false;
        SchemaRegistry.registerMigration(2, 3, () => { ranV3 = true; }, "test v2->v3");
        const res = SchemaRegistry.ensureMigrated(3);
        expect(ranV3).toBe(true);
        expect(res.toVersion).toBe(3);
        expect(SchemaRegistry.getSchemaRecord().history.length).toBe(2);
    });
});

describe("M1: StorageBackup — 脱敏导出、加密恢复与一键回滚", () => {
    beforeEach(() => {
        resetStorageSingletons();
        clearEventBus();
    });

    it("明文导出彻底剥离全部 REDACT_IN_LOGS 敏感凭证，并支持加密备份往返", async () => {
        // 写入敏感凭证与普通业务配置
        GM_setValue(CONFIG.STORAGE_KEYS.NOTION_API_KEY, "ntn_super_secret_token_1234567890");
        GM_setValue(CONFIG.STORAGE_KEYS.AI_API_KEY, "sk-secret-openai-key-1234567890");
        GM_setValue(CONFIG.STORAGE_KEYS.NOTION_OAUTH_REFRESH_TOKEN, "nrt_secret_refresh_123456");
        GM_setValue(CONFIG.STORAGE_KEYS.OBS_API_KEY, "obs_secret_key_999");

        GM_setValue(CONFIG.STORAGE_KEYS.THEME_PREFERENCE, "dark");
        GM_setValue(CONFIG.STORAGE_KEYS.EXPORT_CONCURRENCY, 3);
        DedupStore.markSeen("linuxdo", "topic-1001", 1700000000000);
        SyncState.updateSourceState("linuxdo", { lastOutcome: "success" });

        const plain = await StorageBackup.exportBackup({ encrypted: false });
        const serialized = JSON.stringify(plain);
        expect(serialized).not.toContain("ntn_super_secret");
        expect(serialized).not.toContain("sk-secret-openai");
        expect(serialized).not.toContain("nrt_secret_refresh");
        expect(serialized).not.toContain("obs_secret_key");
        expect(plain.redactedKeysCount).toBeGreaterThanOrEqual(4);
        expect(plain.entries[CONFIG.STORAGE_KEYS.THEME_PREFERENCE]).toBe("dark");
        expect(plain.entries[DedupStore.keyFor("linuxdo")]).toContain("topic-1001");

        // 加密导出
        const encrypted = await StorageBackup.exportBackup({
            encrypted: true,
            passphrase: "backup-passphrase",
            iterations: 100000,
        });
        expect(BackupCrypto.isEncryptedEnvelope(encrypted)).toBe(true);
        expect(JSON.stringify(encrypted)).not.toContain("topic-1001");

        // 模拟新环境清空后从加密备份恢复
        GM_deleteValue(CONFIG.STORAGE_KEYS.THEME_PREFERENCE);
        GM_deleteValue(DedupStore.keyFor("linuxdo"));
        const restored = await StorageBackup.importBackup(encrypted, { passphrase: "backup-passphrase" });
        expect(restored.restoredCount).toBeGreaterThan(0);
        expect(GM_getValue(CONFIG.STORAGE_KEYS.THEME_PREFERENCE)).toBe("dark");
        expect(DedupStore.isDuplicate("linuxdo", "topic-1001")).toBe(true);
    });

    it("导入拒绝敏感键、未知键与过高 Schema 版本，且支持导入后一键回滚", async () => {
        GM_setValue(CONFIG.STORAGE_KEYS.THEME_PREFERENCE, "light");

        await expect(StorageBackup.importBackup({
            format: "ld-notion-backup",
            version: 1,
            schemaVersion: 2,
            entries: { [CONFIG.STORAGE_KEYS.NOTION_API_KEY]: "ntn_evil" },
        })).rejects.toThrow("敏感凭证键");

        await expect(StorageBackup.importBackup({
            format: "ld-notion-backup",
            version: 1,
            schemaVersion: 2,
            entries: { evil_arbitrary_key: "injected" },
        })).rejects.toThrow("未知存储键");

        await expect(StorageBackup.importBackup({
            format: "ld-notion-backup",
            version: 1,
            schemaVersion: 99,
            entries: {},
        })).rejects.toThrow("更高 Schema 版本");

        // 合法导入覆盖旧值并新增此前缺失的键
        const backup = {
            format: "ld-notion-backup",
            version: 1,
            schemaVersion: 2,
            entries: {
                [CONFIG.STORAGE_KEYS.THEME_PREFERENCE]: "dark",
                [CONFIG.STORAGE_KEYS.ACTIVE_TAB]: "ai",
            },
        };
        await StorageBackup.importBackup(backup, { createRollbackSnapshot: true });
        expect(GM_getValue(CONFIG.STORAGE_KEYS.THEME_PREFERENCE)).toBe("dark");
        expect(GM_getValue(CONFIG.STORAGE_KEYS.ACTIVE_TAB)).toBe("ai");
        expect(StorageBackup.hasRollbackSnapshot()).toBe(true);

        // 回滚后恢复旧值并清除新增键
        const rb = StorageBackup.rollbackLastImport();
        expect(rb.ok).toBe(true);
        expect(GM_getValue(CONFIG.STORAGE_KEYS.THEME_PREFERENCE)).toBe("light");
        expect(GM_getValue(CONFIG.STORAGE_KEYS.ACTIVE_TAB, null)).toBeNull();
        expect(StorageBackup.hasRollbackSnapshot()).toBe(false);
    });
});

describe("M1: verify-release-integrity — 6 端版本一致与 SHA256SUMS 校验", () => {
    let tmpDir = "";

    function createFixtureRepo(overrides = {}) {
        tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "ld-notion-rel-"));
        const files = {
            "package.json": JSON.stringify({ name: "ld-notion-hub", version: overrides.pkg || "3.18.0" }, null, 2),
            "package-lock.json": JSON.stringify({
                name: "ld-notion-hub",
                version: overrides.lockRoot || "3.18.0",
                packages: { "": { version: overrides.lockPkg || "3.18.0" } },
            }, null, 2),
            "build.js": `const H = \`// ==UserScript==\n// @version      ${overrides.build || "3.18.0"}\n// ==/UserScript==\`;`,
            "src/config/index.js": `const CONFIG = { SCRIPT_VERSION: "${overrides.config || "3.18.0"}" };`,
            "chrome-extension-full/manifest.json": JSON.stringify({ manifest_version: 3, version: overrides.manifest || "3.18.0" }),
            "chrome-extension-full/background.js": "// bg",
            "chrome-extension-full/content.js": "// content",
            "chrome-extension-full/popup.html": "<html></html>",
            "chrome-extension-full/popup.js": "// popup",
            "LinuxDo-Bookmarks-to-Notion.user.js": `// ==UserScript==\n// @version      ${overrides.rootUser || "3.18.0"}\n// ==/UserScript==\n`,
            "dist/LinuxDo-Bookmarks-to-Notion.user.js": `// ==UserScript==\n// @version      ${overrides.distUser || "3.18.0"}\n// ==/UserScript==\n`,
        };
        for (const [rel, content] of Object.entries(files)) {
            const abs = path.join(tmpDir, rel);
            fs.mkdirSync(path.dirname(abs), { recursive: true });
            fs.writeFileSync(abs, content, "utf8");
        }
        return tmpDir;
    }

    afterEach(() => {
        if (tmpDir && fs.existsSync(tmpDir)) {
            fs.rmSync(tmpDir, { recursive: true, force: true });
            tmpDir = "";
        }
    });

    it("6 端版本全部一致时校验通过，任一端（含 package-lock packages['']）漂移即失败", () => {
        const dirOk = createFixtureRepo();
        const okReport = releaseIntegrity.verifyVersionConsistency(dirOk);
        expect(okReport.ok).toBe(true);
        expect(okReport.version).toBe("3.18.0");
        expect(okReport.sources.length).toBeGreaterThanOrEqual(7);

        fs.rmSync(dirOk, { recursive: true, force: true });
        const dirDrift = createFixtureRepo({ lockPkg: "3.17.9", manifest: "3.17.0" });
        const failReport = releaseIntegrity.verifyVersionConsistency(dirDrift);
        expect(failReport.ok).toBe(false);
        expect(failReport.errors.some((e) => e.includes('packages[""].version'))).toBe(true);
        expect(failReport.errors.some((e) => e.includes("manifest.json"))).toBe(true);
    });

    it("SHA256SUMS 生成与复验能捕捉 1 字节篡改及漏列发布产物", () => {
        const dir = createFixtureRepo();
        const { entries, missing } = releaseIntegrity.computeDeliverableChecksums(dir);
        expect(missing).toEqual([]);
        expect(entries).toHaveLength(releaseIntegrity.DEFAULT_DELIVERABLES.length);

        const sumsPath = path.join(dir, "SHA256SUMS.txt");
        fs.writeFileSync(sumsPath, releaseIntegrity.formatChecksums(entries), "utf8");
        expect(releaseIntegrity.verifyChecksumsFile(sumsPath, dir).ok).toBe(true);

        // 篡改 1 字节
        fs.appendFileSync(path.join(dir, "chrome-extension-full/popup.js"), " ");
        const tampered = releaseIntegrity.verifyChecksumsFile(sumsPath, dir);
        expect(tampered.ok).toBe(false);
        expect(tampered.errors.some((e) => e.includes("SHA-256 不匹配"))).toBe(true);

        // 截断清单漏列产物
        fs.writeFileSync(sumsPath, releaseIntegrity.formatChecksums(entries.slice(0, 2)), "utf8");
        const truncated = releaseIntegrity.verifyChecksumsFile(sumsPath, dir);
        expect(truncated.ok).toBe(false);
        expect(truncated.errors.some((e) => e.includes("缺少必需发布产物"))).toBe(true);
    });
});

describe("M1: DedupStore & SyncState 边界分支契约锁", () => {
    beforeEach(() => {
        resetStorageSingletons();
        clearEventBus();
    });

    afterEach(() => {
        vi.restoreAllMocks();
        clearEventBus();
    });

    it("DedupStore: URL 键源在 batch 模式下未命中返回 false，非法/零时间戳视为存活，且支持仅删哈希键", () => {
        DedupStore.beginBatch("zhihu");
        expect(DedupStore.isDuplicate("zhihu", "https://zhihu.com/question/unseen")).toBe(false);
        DedupStore.markSeen("zhihu", "https://zhihu.com/question/1");
        expect(DedupStore.isDuplicate("zhihu", "https://zhihu.com/question/1")).toBe(true);
        DedupStore.unmarkSeen("zhihu", "https://zhihu.com/question/1");
        expect(DedupStore.isDuplicate("zhihu", "https://zhihu.com/question/1")).toBe(false);
        DedupStore.endBatch("zhihu");

        // 零时间戳旧记录视为存活（不因格式误放行重复导入）
        GM_setValue(DedupStore.keyFor("zhihu"), JSON.stringify({ "https://zhihu.com/legacy": 0 }));
        expect(DedupStore.isDuplicate("zhihu", "https://zhihu.com/legacy")).toBe(true);

        // 非 batch 模式下盘上仅存在同步 pull 写入的 h: 哈希键时，unmarkSeen 必须清除并落盘
        const pulledUrl = "https://zhihu.com/pulled/42";
        const hashedKey = DedupStore._hashKeyFor("zhihu", pulledUrl);
        GM_setValue(DedupStore.keyFor("zhihu"), JSON.stringify({ [hashedKey]: Date.now() }));
        expect(DedupStore.isDuplicate("zhihu", pulledUrl)).toBe(true);
        DedupStore.unmarkSeen("zhihu", pulledUrl);
        expect(DedupStore.isDuplicate("zhihu", pulledUrl)).toBe(false);

        // 3 层嵌套 beginBatch 必须累计 depth=3，前两次 endBatch 不得释放缓存
        DedupStore.beginBatch("linuxdo");
        DedupStore.beginBatch("linuxdo");
        DedupStore.beginBatch("linuxdo");
        expect(DedupStore._batchCaches.linuxdo.depth).toBe(3);
        DedupStore.markSeen("linuxdo", "nested-1");
        DedupStore.endBatch("linuxdo");
        expect(DedupStore._batchCaches.linuxdo.depth).toBe(2);
        DedupStore.endBatch("linuxdo");
        expect(DedupStore._batchCaches.linuxdo.depth).toBe(1);
        DedupStore.flushBatch("linuxdo");
        expect(DedupStore._batchCaches.linuxdo.dirty).toBe(false);
        const setSpyFlush = vi.spyOn(globalThis, "GM_setValue");
        DedupStore.flushBatch("linuxdo");
        expect(setSpyFlush).not.toHaveBeenCalled();
        setSpyFlush.mockRestore();
        DedupStore.endBatch("linuxdo");
        expect(DedupStore._batchCaches.linuxdo).toBeUndefined();

        // _evictByCapacity 必须按最旧时间戳淘汰（无论最旧项在前还是在后，最新项均不得被误淘汰）
        const capSet = { oldestInsertedFirst: 1000, midFirst: 5000000 };
        for (let i = 0; i < DedupStore.DEDUP_CAPACITY_LIMIT - 2; i++) {
            capSet[`mid_${i}`] = 5000001 + i;
        }
        capSet.newestInsertedLast = 9999999999999;
        const evicted = DedupStore._evictByCapacity(capSet);
        expect(evicted).toBe(1);
        expect(capSet.oldestInsertedFirst).toBeUndefined();
        expect(capSet.newestInsertedLast).toBe(9999999999999);

        // markSeen 负数时间戳回退为当前时间(>0)；URL 源 batch 落盘必含哈希键；旧时间戳不得倒退覆盖新时间戳
        DedupStore.markSeen("linuxdo", "neg-ts", -100);
        expect(DedupStore.getSeen("linuxdo")["neg-ts"]).toBeGreaterThan(0);

        const recentTs = Date.now() - 1000;
        const olderRecentTs = recentTs - 5000;
        const batchUrl = "https://zhihu.com/question/batch-hash";
        const batchHash = DedupStore._hashKeyFor("zhihu", batchUrl);
        DedupStore.beginBatch("zhihu");
        DedupStore.markSeen("zhihu", batchUrl, recentTs);
        DedupStore.endBatch("zhihu");
        const diskZhihu = JSON.parse(GM_getValue(DedupStore.keyFor("zhihu"), "{}"));
        expect(diskZhihu[batchUrl]).toBe(recentTs);
        expect(diskZhihu[batchHash]).toBe(recentTs);

        DedupStore.markSeen("zhihu", batchUrl, olderRecentTs);
        const diskZhihuAfter = JSON.parse(GM_getValue(DedupStore.keyFor("zhihu"), "{}"));
        expect(diskZhihuAfter[batchHash]).toBe(recentTs);
    });

    it("SyncState: setSettingsStamps、V1/github 迁移剪枝、微任务合并、filterItems 与跨上下文监听", () => {
        // normalizeSyncRecord snapshot=null 时必须回退空对象而非 null
        const normSnap = SyncState.normalizeSyncRecord({ snapshot: null }, { keepSnapshot: true });
        expect(normSnap.snapshot).toEqual({});

        // V1 仅含 linuxdo（无 version/github/bookmarks）必须触发迁移保留水位
        SyncStateV2._cache = null;
        GM_setValue(CONFIG.STORAGE_KEYS.AUTO_SYNC_STATE, JSON.stringify({
            linuxdo: { watermark: { time: "2025-02-01T00:00:00.000Z", ids: ["t-1"] } },
        }));
        expect(SyncState.getSourceState("linuxdo").watermark).toEqual({
            time: "2025-02-01T00:00:00.000Z",
            ids: ["t-1"],
        });

        // V2 存量 github-* 键（如 github-stars）加载时必须被剪枝
        SyncStateV2._cache = null;
        GM_setValue(CONFIG.STORAGE_KEYS.AUTO_SYNC_STATE, JSON.stringify({
            version: 2,
            sources: {
                "github-stars": { lastOutcome: "success" },
                "github-meta": { lastOutcome: "success" },
            },
        }));
        const loadedPruned = SyncStateV2._load();
        expect(loadedPruned.sources["github-stars"]).toBeUndefined();
        expect(loadedPruned.sources["github-meta"]).toBeUndefined();

        // 连续两次 _save 在同一事件循环合并为单次 queueMicrotask
        const qmSpy = vi.spyOn(globalThis, "queueMicrotask").mockImplementation(() => {});
        SyncState.updateSourceState("linuxdo", { lastOutcome: "running" });
        expect(SyncStateV2._savePending).toBe(true);
        SyncState.updateSourceState("linuxdo", { lastOutcome: "success" });
        expect(qmSpy).toHaveBeenCalledTimes(1);
        qmSpy.mockRestore();
        SyncState.forceFlush();

        // getSettingsStamps 对 null 回退 {}；setSettingsStamps 变更写入、等值短路
        SyncStateV2._cache.settingsStamps = null;
        expect(SyncState.getSettingsStamps()).toEqual({});
        const stamps = { ldb_theme_preference: { h: "abc", t: "2025-01-01T00:00:00.000Z" } };
        SyncState.setSettingsStamps(stamps);
        expect(SyncState.getSettingsStamps()).toEqual(stamps);
        SyncState.forceFlush();
        const setSpy = vi.spyOn(globalThis, "GM_setValue");
        SyncState.setSettingsStamps({ ldb_theme_preference: { h: "abc", t: "2025-01-01T00:00:00.000Z" } });
        expect(SyncStateV2._dirty).toBe(false);
        SyncState.forceFlush();
        expect(setSpy).not.toHaveBeenCalled();
        setSpy.mockRestore();

        // filterItems 保留晚于水位的新项，过滤早于水位的旧项
        const filtered = SyncState.filterItems(
            [
                { id: "new-1", t: "2025-01-02T00:00:00.000Z" },
                { id: "same-seen", t: "2025-01-01T00:00:00.000Z" },
                { id: "old-1", t: "2024-12-31T00:00:00.000Z" },
            ],
            { time: "2025-01-01T00:00:00.000Z", ids: ["same-seen"] },
            (item) => item.t,
            (item) => item.id
        );
        expect(filtered.map((x) => x.id)).toEqual(["new-1"]);

        // isItemAfterWatermark 空水位与边界时间戳
        expect(SyncState.isItemAfterWatermark("2025-01-01T00:00:00.000Z", "id-1", null)).toBe(true);
        expect(SyncState.isItemAfterWatermark("2025-01-01T00:00:00.000Z", "id-1", { time: "invalid", ids: [] })).toBe(true);
        expect(SyncState.isItemAfterWatermark("", "id-1", { time: "2025-01-01T00:00:00.000Z", ids: [] })).toBe(true);
        expect(SyncState.isItemAfterWatermark("2025-01-02T00:00:00.000Z", "id-1", { time: "2025-01-01T00:00:00.000Z", ids: [] })).toBe(true);
        expect(SyncState.isItemAfterWatermark("2024-12-31T00:00:00.000Z", "id-1", { time: "2025-01-01T00:00:00.000Z", ids: [] })).toBe(false);
        expect(SyncState.isItemAfterWatermark("2025-01-01T00:00:00.000Z", "id-1", { time: "2025-01-01T00:00:00.000Z", ids: ["id-1"] })).toBe(false);

        // forceFlush: 无句柄时不调用 clearTimeout，有定时器句柄时调用 clearTimeout
        const clearSpy = vi.spyOn(globalThis, "clearTimeout");
        SyncStateV2._saveTimerId = null;
        SyncState.forceFlush();
        expect(clearSpy).not.toHaveBeenCalled();

        const origQueueMicrotask = globalThis.queueMicrotask;
        globalThis.queueMicrotask = undefined;
        try {
            SyncState.updateSourceState("linuxdo", { lastOutcome: "running" });
            const timerId = SyncStateV2._saveTimerId;
            expect(timerId).not.toBeNull();
            SyncState.forceFlush();
            expect(clearSpy).toHaveBeenCalledWith(timerId);
            expect(SyncStateV2._saveTimerId).toBeNull();
        } finally {
            globalThis.queueMicrotask = origQueueMicrotask;
            clearSpy.mockRestore();
        }

        // 模块初始态 + 跨上下文 GM_addValueChangeListener 远端失效清理待写状态
        const captured = [];
        const origAddListener = globalThis.GM_addValueChangeListener;
        globalThis.GM_addValueChangeListener = (key, cb) => {
            captured.push({ key, cb });
        };
        const modulePath = require.resolve("../src/storage/SyncState");
        const cachedModule = require.cache[modulePath];
        delete require.cache[modulePath];
        try {
            const { SyncStateV2: freshSync } = require("../src/storage/SyncState");
            expect(freshSync._dirty).toBe(false);
            expect(freshSync._emitOnFlush).toBe(false);
            expect(freshSync._savePending).toBe(false);
            expect(captured).toHaveLength(1);

            freshSync._cache = { version: 2, sources: {} };
            freshSync._dirty = true;
            freshSync._emitOnFlush = true;
            freshSync._savePending = true;
            // 本 tab 自写(remote=false) 不清缓存与待写标记
            captured[0].cb(CONFIG.STORAGE_KEYS.AUTO_SYNC_STATE, "{}", "{}", false);
            expect(freshSync._dirty).toBe(true);
            // 远端写入(remote=true) 必须清空全部待写标记与句柄
            const fakeTimer = globalThis.setTimeout(() => {}, 10000);
            freshSync._saveTimerId = fakeTimer;
            captured[0].cb(CONFIG.STORAGE_KEYS.AUTO_SYNC_STATE, "{}", "{}", true);
            expect(freshSync._cache).toBeNull();
            expect(freshSync._dirty).toBe(false);
            expect(freshSync._emitOnFlush).toBe(false);
            expect(freshSync._savePending).toBe(false);
            expect(freshSync._saveTimerId).toBeNull();
        } finally {
            if (cachedModule) require.cache[modulePath] = cachedModule;
            globalThis.GM_addValueChangeListener = origAddListener;
        }
    });
});
