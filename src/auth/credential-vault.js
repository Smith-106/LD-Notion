"use strict";

// credential-vault.js — 凭证访问与审计脱敏模块（v3.14.3 起保险箱锁定态与加解密 UI 退役，M6 清理死代码）
// 敏感凭证统一按本机 GM 明文存储，日志/Trace 经 REDACT_IN_LOGS 与 redactText 统一脱敏。

const { CONFIG } = require("../config");
const { Storage } = require("../storage");

const CredentialVault = {
    VERSION: 1,
    // 敏感键集已清空（v3.14.2 起全部走 GM 明文存储，不再依赖页面内存解锁态）
    SENSITIVE_KEYS: Object.freeze(new Set()),
    // 审计日志脱敏超集：虽改明文存储，仍不得出现在日志/Trace/导出备份
    REDACT_IN_LOGS: Object.freeze(new Set([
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
    ])),

    isSensitiveKey: (key) => CredentialVault.SENSITIVE_KEYS.has(key),

    // 自由文本/JSON 序列化脱敏 —— REDACT_IN_LOGS 键名 + token 形态正则
    redactText: (text) => {
        let out = String(text ?? "");
        for (const key of CredentialVault.REDACT_IN_LOGS) {
            out = out.split(key).join("***REDACTED***");
        }
        return out
            .replace(/ntn_[A-Za-z0-9_\-]{20,}/g, "***REDACTED***")
            .replace(/nrt_[A-Za-z0-9_\-]{12,}/g, "***REDACTED***")
            .replace(/secret_[A-Za-z0-9_\-]{8,}/g, "***REDACTED***")
            .replace(/sk-[A-Za-z0-9_\-]{20,}/g, "***REDACTED***")
            .replace(/AIza[0-9A-Za-z_\-]{30,}/g, "***REDACTED***")
            .replace(/Bearer\s+[A-Za-z0-9._~+/=-]{10,}/gi, "Bearer ***REDACTED***")
            .replace(/Basic\s+[A-Za-z0-9+/=]{12,}/gi, "Basic ***REDACTED***")
            .replace(/(x-(?:goog-)?api-key\s*[:=]\s*["']?)[^\s,"';&]+/gi, "$1***REDACTED***")
            .replace(/github_pat_[A-Za-z0-9_\-]{20,}/g, "***REDACTED***")
            .replace(/ghp_[A-Za-z0-9]{20,}/g, "***REDACTED***")
            .replace(/gho_[A-Za-z0-9]{20,}/g, "***REDACTED***")
            .replace(/gh[usr]_[A-Za-z0-9]{20,}/g, "***REDACTED***")
            .replace(/([?&](?:token|key|api_key|apikey|code|access_token|refresh_token|client_secret|state|secret|X-Amz-Signature|X-Amz-Security-Token|X-Amz-Credential)=)[^&#\s]+/gi, "$1***REDACTED***")
            .replace(/(#(?:access_token|token|id_token|code|state)=)[^&#\s]+/gi, "$1***REDACTED***")
            .replace(/("(?:access_token|refresh_token|client_secret|api_key|apiKey|obsKey|obsApiKey|notionApiKey|aiApiKey)"\s*:\s*")[^"]+(")/gi, "$1***REDACTED***$2")
            .replace(/(https?:\/\/)[^/\s:@]+:[^/\s@]+@/gi, "$1***REDACTED***@");
    },

    // 公开向后兼容壳（保险箱机制已退役，恒返回未启用/未锁定，不阻断明文读取）
    hasVault: () => false,
    isUnlocked: () => false,
    getStatus: () => ({ hasVault: false, unlocked: false, legacyCount: 0, sensitiveCount: 0 }),
    getStatusText: () => "凭证按本机明文存储，审计日志已自动脱敏。",
    lock: () => {},
    registerSyncHandler: () => () => {},
    syncRegisteredControls: () => {},

    get: (key, defaultValue = "") => Storage.getRaw(key, defaultValue),

    set: async (key, value) => {
        if (!String(value || "").trim()) {
            Storage.remove(key);
            return "";
        }
        Storage.setRaw(key, value);
        return value;
    },

    clear: async (key) => CredentialVault.set(key, ""),

    hasPersistedValue: (key) => !!String(Storage.getRaw(key, "") || "").trim(),

    getFieldPlaceholder: (key, emptyPlaceholder = "") => {
        if (!CredentialVault.hasPersistedValue(key)) return emptyPlaceholder;
        return "已配置（输入新值可更新）";
    },

    syncSensitiveInput: (input, key, emptyPlaceholder = "") => {
        if (!input) return;
        const hasLocal = !!String(Storage.get(key, "") || "").trim();
        if (typeof document === "undefined" || document.activeElement !== input) {
            input.value = "";
        }
        input.placeholder = hasLocal ? `${emptyPlaceholder}（已保存在本机）` : emptyPlaceholder;
    },
};

module.exports = { CredentialVault };
