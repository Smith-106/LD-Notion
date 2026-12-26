"use strict";

const { CONFIG } = require("../config");
const { BackupCrypto } = require("../utils/backup-crypto");
const { emit } = require("../coordination/event-bus");
const { SyncStateV2 } = require("./SyncState");
const { DedupStore } = require("./DedupStore");
const { SchemaRegistry } = require("./SchemaRegistry");

/**
 * StorageBackup — 脱敏 / 加密本地备份恢复与导入前回滚快照（M1）
 *
 * 安全不变量：
 * 1. 导出自动剥离全部凭证敏感键（REDACT_IN_LOGS 超集 + OAuth 临时键 + 锁与回滚键），绝不泄露明文密钥
 * 2. 导入前严格校验格式、版本号与白名单键集（拒绝包含敏感键或未知任意键的载荷）
 * 3. 加密备份复用 src/utils/backup-crypto.js（纯 WebCrypto AES-256-GCM），严禁引入 src/sync/
 * 4. 导入默认生成回滚快照（CONFIG.STORAGE_KEYS.BACKUP_ROLLBACK_SNAPSHOT），支持一键回滚
 */
const BACKUP_FORMAT = "ld-notion-backup";
const BACKUP_VERSION = 1;
const MISSING_SENTINEL = "__LD_NOTION_MISSING_KEY__";

// 与 CredentialVault.REDACT_IN_LOGS 同步的静态兜底敏感键集合，保证不引入 storage -> auth 反向依赖
const BUILTIN_SENSITIVE_KEYS = Object.freeze([
    CONFIG.STORAGE_KEYS.AI_API_KEY,
    CONFIG.STORAGE_KEYS.AI_BASE_URL,
    CONFIG.STORAGE_KEYS.GITHUB_TOKEN,
    CONFIG.STORAGE_KEYS.OBS_API_KEY,
    CONFIG.STORAGE_KEYS.OBS_API_URL,
    CONFIG.STORAGE_KEYS.NOTION_API_KEY,
    CONFIG.STORAGE_KEYS.NOTION_OAUTH_CLIENT_SECRET,
    CONFIG.STORAGE_KEYS.NOTION_OAUTH_REFRESH_TOKEN,
    CONFIG.STORAGE_KEYS.CREDENTIAL_VAULT,
    CONFIG.STORAGE_KEYS.NOTION_OAUTH_STATE,
    CONFIG.STORAGE_KEYS.NOTION_OAUTH_REFRESH_LEASE,
    CONFIG.STORAGE_KEYS.NOTION_OAUTH_META,
    CONFIG.STORAGE_KEYS.NOTION_OAUTH_NOTICE,
    CONFIG.STORAGE_KEYS.NOTION_OAUTH_POST_AUTH_TARGET,
]);

// 非业务配置/瞬态锁键：不参与备份导出与导入覆盖
const NON_BACKUP_EPHEMERAL_KEYS = Object.freeze([
    CONFIG.STORAGE_KEYS.AUTO_SYNC_LEASE,
    CONFIG.STORAGE_KEYS.BACKUP_ROLLBACK_SNAPSHOT,
]);

const DERIVED_DEDUP_SOURCES = Object.freeze(["linuxdo", "bookmark", "zhihu", "generic"]);

let _storageHooks = {
    getCredentialVault: () => null,
    clearCaches: () => {},
};

function _getSensitiveKeySet() {
    const set = new Set(BUILTIN_SENSITIVE_KEYS);
    const vault = _storageHooks.getCredentialVault?.();
    if (vault && vault.REDACT_IN_LOGS) {
        for (const k of vault.REDACT_IN_LOGS) set.add(k);
    }
    if (vault && vault.SENSITIVE_KEYS) {
        for (const k of vault.SENSITIVE_KEYS) set.add(k);
    }
    return set;
}

function _getExcludedKeySet() {
    const set = _getSensitiveKeySet();
    for (const k of NON_BACKUP_EPHEMERAL_KEYS) set.add(k);
    return set;
}

function _getAllowedBackupKeys() {
    const excluded = _getExcludedKeySet();
    const allowed = new Set();
    for (const value of Object.values(CONFIG.STORAGE_KEYS || {})) {
        if (typeof value === "string" && value && !excluded.has(value)) {
            allowed.add(value);
        }
    }
    for (const sourceType of DERIVED_DEDUP_SOURCES) {
        allowed.add(DedupStore.keyFor(sourceType));
    }
    return allowed;
}

function _safeDelete(key) {
    if (typeof GM_deleteValue === "function") {
        GM_deleteValue(key);
    } else {
        GM_setValue(key, undefined);
    }
}

function _invalidateRuntimeCaches() {
    SyncStateV2._cache = null;
    SyncStateV2._dirty = false;
    SyncStateV2._emitOnFlush = false;
    DedupStore._batchCaches = Object.create(null);
    _storageHooks.clearCaches?.();
}

function _validatePayloadObject(payload) {
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
        throw new Error("备份载荷必须是 JSON 对象");
    }
    if (payload.format !== BACKUP_FORMAT || payload.version !== BACKUP_VERSION) {
        throw new Error("不支持的备份文件格式或版本");
    }
    if (!payload.entries || typeof payload.entries !== "object" || Array.isArray(payload.entries)) {
        throw new Error("备份缺少合法的 entries 映射");
    }
    const schemaVersion = Number(payload.schemaVersion || 1);
    if (!Number.isInteger(schemaVersion) || schemaVersion < 1) {
        throw new Error("备份 schemaVersion 无效");
    }
    if (schemaVersion > SchemaRegistry.CURRENT_VERSION) {
        throw new Error(`备份来自更高 Schema 版本 (v${schemaVersion} > v${SchemaRegistry.CURRENT_VERSION})，请先升级版本`);
    }

    const sensitiveSet = _getSensitiveKeySet();
    const allowedSet = _getAllowedBackupKeys();
    const entryKeys = Object.keys(payload.entries);
    for (const key of entryKeys) {
        if (sensitiveSet.has(key)) {
            throw new Error(`拒绝导入包含敏感凭证键的备份: ${key}`);
        }
        if (!allowedSet.has(key)) {
            throw new Error(`拒绝导入未知存储键: ${key}`);
        }
    }
    return { schemaVersion, entryKeys };
}

const StorageBackup = {
    FORMAT: BACKUP_FORMAT,
    VERSION: BACKUP_VERSION,

    _bindStorageHooks(hooks) {
        if (hooks && typeof hooks === "object") {
            _storageHooks = { ..._storageHooks, ...hooks };
        }
    },

    getSensitiveKeys() {
        return Array.from(_getSensitiveKeySet());
    },

    isSensitiveKey(key) {
        return _getSensitiveKeySet().has(key);
    },

    getAllowedKeys() {
        return Array.from(_getAllowedBackupKeys());
    },

    isAllowedKey(key) {
        return _getAllowedBackupKeys().has(key);
    },

    hasRollbackSnapshot() {
        const raw = GM_getValue(CONFIG.STORAGE_KEYS.BACKUP_ROLLBACK_SNAPSHOT, "");
        return Boolean(raw);
    },

    async exportBackup({ encrypted = false, passphrase = "", iterations } = {}) {
        // 导出前冲刷未落盘的增量同步与去重缓存
        SyncStateV2.forceFlush();
        DedupStore.flushBatch();

        const sensitiveSet = _getSensitiveKeySet();
        const allowedKeys = Array.from(_getAllowedBackupKeys()).sort();
        const entries = {};

        let redactedKeysCount = 0;
        for (const sKey of sensitiveSet) {
            const val = GM_getValue(sKey, MISSING_SENTINEL);
            if (val !== MISSING_SENTINEL && val !== undefined && val !== null && val !== "") {
                redactedKeysCount += 1;
            }
        }

        for (const key of allowedKeys) {
            const val = GM_getValue(key, MISSING_SENTINEL);
            if (val !== MISSING_SENTINEL && val !== undefined) {
                entries[key] = val;
            }
        }

        const payload = {
            format: BACKUP_FORMAT,
            version: BACKUP_VERSION,
            schemaVersion: SchemaRegistry.getVersion(),
            appVersion: CONFIG.SCRIPT_VERSION,
            exportedAt: new Date().toISOString(),
            redactedKeysCount,
            entries,
        };

        if (encrypted) {
            return BackupCrypto.encryptJson(payload, passphrase, iterations ? { iterations } : {});
        }
        return payload;
    },

    async importBackup(input, { passphrase = "", createRollbackSnapshot = true } = {}) {
        let parsed = input;
        if (typeof input === "string") {
            try {
                parsed = JSON.parse(input);
            } catch {
                throw new Error("备份文本不是合法 JSON");
            }
        }

        let payload = parsed;
        if (BackupCrypto.isEncryptedEnvelope(parsed)) {
            payload = await BackupCrypto.decryptJson(parsed, passphrase);
        }

        const { schemaVersion, entryKeys } = _validatePayloadObject(payload);

        // 先刷新当前在途写缓存，确保回滚快照完整反映导入前状态
        SyncStateV2.forceFlush();
        DedupStore.flushBatch();

        if (createRollbackSnapshot) {
            const previousValues = {};
            const missingKeys = [];
            for (const key of entryKeys) {
                const existing = GM_getValue(key, MISSING_SENTINEL);
                if (existing === MISSING_SENTINEL || existing === undefined) {
                    missingKeys.push(key);
                } else {
                    previousValues[key] = existing;
                }
            }
            const snapshot = {
                createdAt: new Date().toISOString(),
                previousSchemaVersion: SchemaRegistry.getVersion(),
                keys: entryKeys,
                previousValues,
                missingKeys,
            };
            GM_setValue(CONFIG.STORAGE_KEYS.BACKUP_ROLLBACK_SNAPSHOT, JSON.stringify(snapshot));
        }

        for (const key of entryKeys) {
            GM_setValue(key, payload.entries[key]);
        }

        _invalidateRuntimeCaches();
        const migration = SchemaRegistry.ensureMigrated();
        emit("storage:backup-restored", {
            restoredCount: entryKeys.length,
            sourceSchemaVersion: schemaVersion,
            currentSchemaVersion: migration.toVersion,
            rollbackAvailable: Boolean(createRollbackSnapshot),
        });

        return {
            restoredCount: entryKeys.length,
            sourceSchemaVersion: schemaVersion,
            currentSchemaVersion: migration.toVersion,
            rollbackAvailable: Boolean(createRollbackSnapshot),
        };
    },

    rollbackLastImport() {
        const snapKey = CONFIG.STORAGE_KEYS.BACKUP_ROLLBACK_SNAPSHOT;
        const raw = GM_getValue(snapKey, "");
        if (!raw) {
            return { ok: false, reason: "no_snapshot", restoredCount: 0 };
        }
        let snapshot;
        try {
            snapshot = typeof raw === "string" ? JSON.parse(raw) : raw;
        } catch {
            return { ok: false, reason: "corrupt_snapshot", restoredCount: 0 };
        }
        if (!snapshot || typeof snapshot !== "object" || !Array.isArray(snapshot.keys)) {
            return { ok: false, reason: "invalid_snapshot", restoredCount: 0 };
        }

        const allowedSet = _getAllowedBackupKeys();
        const missingSet = new Set(Array.isArray(snapshot.missingKeys) ? snapshot.missingKeys : []);
        const prevValues = snapshot.previousValues && typeof snapshot.previousValues === "object"
            ? snapshot.previousValues
            : {};

        let restoredCount = 0;
        for (const key of snapshot.keys) {
            if (!allowedSet.has(key)) continue;
            if (missingSet.has(key)) {
                _safeDelete(key);
            } else if (Object.prototype.hasOwnProperty.call(prevValues, key)) {
                GM_setValue(key, prevValues[key]);
            }
            restoredCount += 1;
        }

        _safeDelete(snapKey);
        _invalidateRuntimeCaches();
        emit("storage:backup-rolled-back", { restoredCount });
        return { ok: true, restoredCount };
    },
};

module.exports = { StorageBackup };
