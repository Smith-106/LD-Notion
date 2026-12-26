"use strict";

const { CONFIG } = require("../config");
const { emit } = require("../coordination/event-bus");
const { CorruptQuarantine } = require("./corrupt-quarantine");
const { SyncStateV2 } = require("./SyncState");

/**
 * SchemaRegistry — 存储 Schema 版本注册与增量迁移中心（M1）
 *
 * 职责：
 * 1. 登记各存储账本键族与淘汰策略元数据（export_fact_capacity_10k / dedup_ttl_90d / state_v2 / bounded_fifo）
 * 2. 管理持久化 Schema 版本号（CONFIG.STORAGE_KEYS.STORAGE_SCHEMA_VERSION）与有界迁移历史（上限 20 条）
 * 3. 在启动或备份恢复后幂等执行 v -> v+1 顺序迁移，支持旧数据无痛升级
 */
const CURRENT_SCHEMA_VERSION = 2;
const MAX_MIGRATION_HISTORY = 20;

const SCHEMA_CATALOG = Object.freeze([
    Object.freeze({
        id: "sync_state_v2",
        key: CONFIG.STORAGE_KEYS.AUTO_SYNC_STATE,
        version: 2,
        evictionPolicy: "bounded_ids_500",
        description: "每源同步水位、epoch 与书签快照（SyncState V2）",
    }),
    Object.freeze({
        id: "linuxdo_export_ledger",
        key: `${CONFIG.STORAGE_KEYS.EXPORTED_TOPICS}:linuxdo`,
        version: 2,
        evictionPolicy: "capacity_10000_no_ttl",
        description: "Linux.do 导出事实账本（10,000 容量上限，零时间 TTL）",
    }),
    Object.freeze({
        id: "bookmark_export_ledger",
        key: CONFIG.STORAGE_KEYS.BOOKMARK_EXPORTED,
        version: 2,
        evictionPolicy: "capacity_10000_no_ttl",
        description: "浏览器书签导出事实账本（10,000 容量上限，零时间 TTL）",
    }),
    Object.freeze({
        id: "url_dedup_ledgers",
        key: `${CONFIG.STORAGE_KEYS.EXPORTED_TOPICS}:{bookmark,zhihu,generic}`,
        version: 2,
        evictionPolicy: "ttl_90d",
        description: "URL 键源去重账本（90 天 TTL 淘汰）",
    }),
    Object.freeze({
        id: "audit_and_traces",
        key: CONFIG.STORAGE_KEYS.OPERATION_LOG,
        version: 2,
        evictionPolicy: "fifo_max_entries",
        description: "审计日志与执行链路追踪（MAX_ENTRIES FIFO 截断）",
    }),
]);

function _defaultMigrations() {
    const map = new Map();
    map.set(1, {
        from: 1,
        to: 2,
        description: "Normalize SyncState V1 -> V2 and establish SchemaRegistry v2 baseline",
        migrate: () => {
            // 读取并触发 V1 -> V2 归一化；若存在存量旧结构则立刻落盘
            const raw = GM_getValue(CONFIG.STORAGE_KEYS.AUTO_SYNC_STATE, "");
            if (raw && typeof raw === "string") {
                SyncStateV2._cache = null;
                const loaded = SyncStateV2._load();
                if (loaded && loaded.version === SyncStateV2.VERSION) {
                    SyncStateV2._save(loaded, { silent: true });
                    SyncStateV2.forceFlush();
                }
            }
        },
    });
    return map;
}

let _migrations = _defaultMigrations();

function _readRecord() {
    const key = CONFIG.STORAGE_KEYS.STORAGE_SCHEMA_VERSION;
    const raw = GM_getValue(key, "");
    if (!raw) {
        return { version: 1, updatedAt: "", history: [], initialized: false };
    }
    try {
        const parsed = typeof raw === "string" ? JSON.parse(raw) : raw;
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed) && Number.isInteger(parsed.version) && parsed.version >= 1) {
            return {
                version: parsed.version,
                updatedAt: String(parsed.updatedAt || ""),
                history: Array.isArray(parsed.history) ? parsed.history.slice(-MAX_MIGRATION_HISTORY) : [],
                initialized: true,
            };
        }
        CorruptQuarantine.quarantine(key, raw, { kind: "schema_registry", reason: "invalid_schema_record" });
        return { version: 1, updatedAt: "", history: [], initialized: false };
    } catch {
        CorruptQuarantine.quarantine(key, raw, { kind: "schema_registry", reason: "json_parse_error" });
        return { version: 1, updatedAt: "", history: [], initialized: false };
    }
}

function _writeRecord(record) {
    const payload = {
        version: record.version,
        updatedAt: record.updatedAt || new Date().toISOString(),
        history: Array.isArray(record.history) ? record.history.slice(-MAX_MIGRATION_HISTORY) : [],
    };
    GM_setValue(CONFIG.STORAGE_KEYS.STORAGE_SCHEMA_VERSION, JSON.stringify(payload));
    return payload;
}

const SchemaRegistry = {
    CURRENT_VERSION: CURRENT_SCHEMA_VERSION,
    MAX_HISTORY: MAX_MIGRATION_HISTORY,

    listSchemas() {
        return SCHEMA_CATALOG.map((item) => ({ ...item }));
    },

    getSchemaRecord() {
        return _readRecord();
    },

    getVersion() {
        return _readRecord().version;
    },

    registerMigration(fromVersion, toVersion, migrateFn, description = "") {
        if (!Number.isInteger(fromVersion) || !Number.isInteger(toVersion) || toVersion !== fromVersion + 1 || fromVersion < 1) {
            throw new Error(`无效迁移版本区间: ${fromVersion} -> ${toVersion}（须为连续正整数 v -> v+1）`);
        }
        if (typeof migrateFn !== "function") {
            throw new Error("迁移函数必须是 function");
        }
        _migrations.set(fromVersion, {
            from: fromVersion,
            to: toVersion,
            description: String(description || `migrate v${fromVersion} -> v${toVersion}`),
            migrate: migrateFn,
        });
    },

    ensureMigrated(targetVersion = CURRENT_SCHEMA_VERSION) {
        if (!Number.isInteger(targetVersion) || targetVersion < 1) {
            throw new Error(`无效目标 Schema 版本: ${targetVersion}`);
        }
        const current = _readRecord();
        if (current.version > targetVersion) {
            return {
                fromVersion: current.version,
                toVersion: current.version,
                migrated: false,
                steps: [],
                warning: `stored_version_newer_than_target(${current.version}>${targetVersion})`,
            };
        }

        let version = current.version;
        const history = current.history.slice(-MAX_MIGRATION_HISTORY);
        const appliedSteps = [];

        while (version < targetVersion) {
            const step = _migrations.get(version);
            if (!step) {
                throw new Error(`缺少存储 Schema 迁移路径: v${version} -> v${version + 1}`);
            }
            step.migrate({ from: step.from, to: step.to });
            version = step.to;
            const entry = {
                from: step.from,
                to: step.to,
                at: new Date().toISOString(),
                description: step.description,
            };
            history.push(entry);
            appliedSteps.push(entry);
            _writeRecord({ version, updatedAt: entry.at, history });
        }

        if (!current.initialized && appliedSteps.length === 0) {
            _writeRecord({ version, updatedAt: new Date().toISOString(), history });
        }

        if (appliedSteps.length > 0) {
            emit("storage:schema-migrated", {
                fromVersion: current.version,
                toVersion: version,
                steps: appliedSteps,
            });
        }

        return {
            fromVersion: current.version,
            toVersion: version,
            migrated: appliedSteps.length > 0,
            steps: appliedSteps,
        };
    },

    resetCustomMigrations() {
        _migrations = _defaultMigrations();
    },
};

module.exports = { SchemaRegistry };
