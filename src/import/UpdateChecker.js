"use strict";

const { CONFIG } = require("../config");
const { Utils } = require("../utils");
const { Storage } = require("../storage");
const { emit } = require("../coordination/event-bus");

const UpdateChecker = {
    timerId: null,
    isChecking: false,
    _epoch: 0,

    shouldCheckNow: (intervalHours) => {
        const intervalMs = (parseInt(intervalHours, 10) || 0) * 60 * 60 * 1000;
        if (intervalMs <= 0) return true;
        const lastCheckAt = parseInt(Storage.get(CONFIG.STORAGE_KEYS.UPDATE_LAST_CHECK_AT, 0), 10) || 0;
        return !lastCheckAt || (Date.now() - lastCheckAt >= intervalMs);
    },

    getCurrentVersion: () => {
        if (typeof GM_info !== "undefined" && GM_info?.script?.version) {
            return GM_info.script.version;
        }
        // Fallback tracks CONFIG.SCRIPT_VERSION directly (no stale hardcoded version stub).
        return String(CONFIG.SCRIPT_VERSION || "0.0.0");
    },

    compareVersions: (a, b) => {
        const parse = (v) => {
            const cleaned = String(v || "0").trim().replace(/^v/i, "").split("+")[0];
            const dashIdx = cleaned.indexOf("-");
            const coreStr = dashIdx >= 0 ? cleaned.slice(0, dashIdx) : cleaned;
            const preStr = dashIdx >= 0 ? cleaned.slice(dashIdx + 1) : "";
            const core = coreStr.split(".").map((n) => parseInt(n, 10) || 0);
            const pre = preStr ? preStr.split(".").filter(Boolean) : [];
            return { core, pre };
        };
        const va = parse(a);
        const vb = parse(b);
        const coreLen = Math.max(va.core.length, vb.core.length);
        for (let i = 0; i < coreLen; i++) {
            const na = va.core[i] || 0;
            const nb = vb.core[i] || 0;
            if (na !== nb) return na > nb ? 1 : -1;
        }
        // SemVer 2.0.0 §11: 正式版 > 预发布版（例如 3.18.0 > 3.18.0-beta.1）
        if (va.pre.length === 0 && vb.pre.length === 0) return 0;
        if (va.pre.length === 0) return 1;
        if (vb.pre.length === 0) return -1;
        const preLen = Math.max(va.pre.length, vb.pre.length);
        for (let i = 0; i < preLen; i++) {
            if (i >= va.pre.length) return -1;
            if (i >= vb.pre.length) return 1;
            const pa = va.pre[i];
            const pb = vb.pre[i];
            if (pa === pb) continue;
            const numA = /^\d+$/.test(pa);
            const numB = /^\d+$/.test(pb);
            if (numA && numB) {
                const diff = parseInt(pa, 10) - parseInt(pb, 10);
                if (diff !== 0) return diff > 0 ? 1 : -1;
            } else if (numA !== numB) {
                return numA ? -1 : 1;
            } else {
                return pa > pb ? 1 : -1;
            }
        }
        return 0;
    },

    fetchLatestVersion: () => {
        return new Promise((resolve, reject) => {
            GM_xmlhttpRequest({
                method: "GET",
                url: "https://api.github.com/repos/Smith-106/LD-Notion/releases/latest",
                anonymous: true,
                headers: {
                    "Accept": "application/vnd.github+json",
                    "User-Agent": "LD-Notion-UserScript",
                },
                timeout: 15000,
                onload: (response) => {
                    const status = response?.status;
                    if (status !== 200) {
                        reject(new Error(`更新检查失败: HTTP ${status ?? "无响应"}`));
                        return;
                    }
                    try {
                        const data = JSON.parse(response?.responseText || "{}");
                        const version = String(data.tag_name || data.name || "").replace(/^v/i, "").trim();
                        if (!version) {
                            reject(new Error("未获取到版本号"));
                            return;
                        }
                        // F-14: 严格校验 SemVer，防止伪造 tag_name/name 携带钓鱼或欺骗文案注入更新提示
                        if (!/^\d{1,4}\.\d{1,4}\.\d{1,4}(?:-[0-9A-Za-z.-]{1,32})?$/.test(version)) {
                            reject(new Error("版本号格式无效"));
                            return;
                        }
                        resolve(version);
                    } catch {
                        reject(new Error("解析更新信息失败"));
                    }
                },
                ontimeout: () => reject(new Error("更新检查超时")),
                onerror: () => reject(new Error("网络错误，无法检查更新")),
                // 2/3 共识(dsf+qwen): 缺少 onabort 时请求被中止 → Promise 永不 settle,
                // isChecking 永久为 true 阻塞后续检查。
                onabort: () => reject(new Error("更新检查已中止")),
            });
        });
    },

    saveResult: (result) => {
        const checkedAt = Date.now();
        Storage.set(CONFIG.STORAGE_KEYS.UPDATE_LAST_CHECK_AT, checkedAt);
        Storage.set(CONFIG.STORAGE_KEYS.UPDATE_LAST_RESULT, JSON.stringify({ ...result, checkedAt }));
        if (result.latestVersion) {
            Storage.set(CONFIG.STORAGE_KEYS.UPDATE_LAST_SEEN_VERSION, result.latestVersion);
        }
    },

    updateStatusText: (text) => {
        emit("update-checker:status", { text });
    },

    renderLastStatus: () => {
        const raw = Storage.get(CONFIG.STORAGE_KEYS.UPDATE_LAST_RESULT, "");
        if (!raw) {
            UpdateChecker.updateStatusText("尚未检查更新");
            return;
        }

        try {
            const result = JSON.parse(raw);
            const checkedAtText = result.checkedAt
                ? new Date(result.checkedAt).toLocaleString("zh-CN")
                : "未知时间";
            const latestText = result.latestVersion ? `，最新 v${result.latestVersion}` : "";
            if (result.status === "update-available") {
                UpdateChecker.updateStatusText(`发现新版本（上次检查：${checkedAtText}${latestText}）`);
            } else if (result.status === "up-to-date") {
                UpdateChecker.updateStatusText(`已是最新（上次检查：${checkedAtText}${latestText}）`);
            } else if (result.status === "error") {
                UpdateChecker.updateStatusText(`上次检查失败：${result.message || "未知错误"}`);
            } else {
                UpdateChecker.updateStatusText(`上次检查：${checkedAtText}`);
            }
        } catch {
            UpdateChecker.updateStatusText("更新状态读取失败");
        }
    },

    check: async ({ manual = false } = {}) => {
        if (UpdateChecker.isChecking) return;
        UpdateChecker.isChecking = true;

        if (manual) {
            emit("notify", { message: "正在检查更新...", type: "info" });
        }

        try {
            const currentVersion = UpdateChecker.getCurrentVersion();
            const latestVersion = await UpdateChecker.fetchLatestVersion();
            const cmp = UpdateChecker.compareVersions(latestVersion, currentVersion);

            if (cmp > 0) {
                const message = `发现新版本 v${latestVersion}（当前 v${currentVersion}）。脚本可直接更新；ZIP/解压扩展需手动重新安装或在扩展页重新加载。`;
                UpdateChecker.saveResult({
                    status: "update-available",
                    latestVersion,
                    currentVersion,
                    message,
                });
                UpdateChecker.renderLastStatus();
                if (manual) emit("notify", { message, type: "info" });
            } else {
                const message = `当前已是最新版本 v${currentVersion}`;
                UpdateChecker.saveResult({
                    status: "up-to-date",
                    latestVersion,
                    currentVersion,
                    message,
                });
                UpdateChecker.renderLastStatus();
                if (manual) emit("notify", { message, type: "success" });
            }
        } catch (error) {
            const message = error?.message || "更新检查失败";
            UpdateChecker.saveResult({ status: "error", message });
            UpdateChecker.renderLastStatus();
            if (manual) emit("notify", { message, type: "error" });
        } finally {
            UpdateChecker.isChecking = false;
        }
    },

    startPolling: (hours) => {
        UpdateChecker.stopPolling();
        const intervalHours = parseInt(hours, 10) || 0;
        if (intervalHours > 0) {
            // qwen P1 共识: 大间隔会溢出 32 位定时器(>596h)导致高频触发风暴, 限幅
            const intervalMs = Math.min(intervalHours * 60 * 60 * 1000, 2147483647);
            UpdateChecker.timerId = setInterval(() => {
                // 2/3 共识(dsf+qwen): idle 回调排队后 stopPolling 无法取消 — 捕获 epoch 复核
                const epoch = UpdateChecker._epoch;
                Utils.runWhenBrowserIdle(() => {
                    if (epoch !== UpdateChecker._epoch) return;
                    UpdateChecker.check({ manual: false });
                });
            }, intervalMs);
        }
    },

    stopPolling: () => {
        // 递增 epoch 使已排队的 idle 回调失效(停止后不再执行陈旧检查)
        UpdateChecker._epoch += 1;
        if (UpdateChecker.timerId) {
            clearInterval(UpdateChecker.timerId);
            UpdateChecker.timerId = null;
        }
    },

    init: () => {
        const enabled = Storage.get(CONFIG.STORAGE_KEYS.UPDATE_AUTO_CHECK_ENABLED, CONFIG.DEFAULTS.updateAutoCheckEnabled);
        const intervalHours = Storage.get(CONFIG.STORAGE_KEYS.UPDATE_CHECK_INTERVAL_HOURS, CONFIG.DEFAULTS.updateCheckIntervalHours);
        UpdateChecker.stopPolling();
        UpdateChecker.renderLastStatus();
        if (enabled) {
            UpdateChecker.startPolling(intervalHours);
            if (UpdateChecker.shouldCheckNow(intervalHours)) {
                // 捕获 startPolling 后的当前 epoch: 若随后 stopPolling 则丢弃本次排队检查
                const epoch = UpdateChecker._epoch;
                Utils.runWhenBrowserIdle(() => {
                    if (epoch !== UpdateChecker._epoch) return;
                    UpdateChecker.check({ manual: false });
                });
            }
        }
    },
};

module.exports = { UpdateChecker };
