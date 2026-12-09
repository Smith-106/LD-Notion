"use strict";

const { CONFIG } = require("../config");
const { Storage } = require("../storage");
const { AdapterRegistry } = require("./AdapterRegistry");
const { SyncCoordinator, ensureAdaptersRegistered } = require("./SyncCoordinator");
const { SyncStateV2 } = require("../storage/SyncState");

/**
 * 源类型到配置键的映射
 */
const SOURCE_INTERVAL_KEYS = {
    linuxdo: CONFIG.STORAGE_KEYS.SYNC_INTERVAL_LINUXDO,
    bookmark: CONFIG.STORAGE_KEYS.SYNC_INTERVAL_BOOKMARKS,
// v3.17: GitHub 收藏源已移除 —— 历史 github-* 键保留在 CONFIG(历史存储兼容),
// 此处不再映射, 残留定时/状态走默认间隔与 isEnabled=false 静默跳过。
};

const SOURCE_INTERVAL_DEFAULTS = {
    linuxdo: CONFIG.DEFAULTS.syncIntervalLinuxdo,
    bookmark: CONFIG.DEFAULTS.syncIntervalBookmarks,
};

// 源类型到自动导入启用键的映射
const SOURCE_ENABLED_KEYS = {
    linuxdo: CONFIG.STORAGE_KEYS.AUTO_IMPORT_ENABLED,
    bookmark: CONFIG.STORAGE_KEYS.BOOKMARK_AUTO_IMPORT_ENABLED,
};

// 重试退避策略: 初始 5 分钟, 二次 15 分钟, 后续 60 分钟
const RETRY_DELAYS = [5 * 60 * 1000, 15 * 60 * 1000, 60 * 60 * 1000];
// 最大重试次数熔断（REL-003）：超过上限后放弃重试，避免源持续失败时每 60min 永不停止重试。
// 上限取 RETRY_DELAYS 长度 + 2（约 5 次），达上限后归零计数，待下次正常 interval 周期再试。
const MAX_RETRIES = RETRY_DELAYS.length + 2;

// 源类型到完整同步 runner 的映射(F-UI-02 修复 + IoC 依赖反转):
// 定时路径必须走各 AutoImporter.run()(fetch + 写 Notion + 推进水位),
// 而非 SyncCoordinator.sync(仅拉取+去重+推进水位,不写 Notion → 增量永久丢失)。
// 由 import/bridge 模块加载期经 SyncScheduler.registerRunner() 注入，彻底消除 adapter <-> import/bridge 跨层环。
const SOURCE_RUNNERS = Object.create(null);
const FORBIDDEN_RUNNER_KEYS = new Set(["__proto__", "constructor", "prototype"]);

/**
 * SyncScheduler — 统一的定时同步调度器
 * 管理每个源的 setInterval 定时器和指数退避重试
 */
const SyncScheduler = {
    _timers: new Map(),    // sourceType → intervalId
    _retries: new Map(),   // sourceType → retryTimeoutId
    _retryCounts: new Map(), // sourceType → retry count
    _epochs: new Map(),    // sourceType → epoch (v3.14.6 CC-07: 取消在途)
    _inFlight: new Set(),  // sourceType → 在途互斥(三模型共识 P1: 调度级串行)
    _intervals: new Map(), // sourceType → 生效间隔(分钟, 含显式传入值)
    _anchors: new Map(),   // sourceType → 定时器锚点(ms)

    /**
     * 注册源的完整同步 runner（由 import/bridge 模块自注册，消除反向 require 环）
     * @param {string} sourceType
     * @param {Function} runner
     */
    registerRunner(sourceType, runner) {
        const key = String(sourceType || "").trim();
        if (!key || FORBIDDEN_RUNNER_KEYS.has(key) || typeof runner !== "function") {
            throw new Error("SyncScheduler.registerRunner requires a safe sourceType and function runner");
        }
        SOURCE_RUNNERS[key] = runner;
    },

    hasRunner(sourceType) {
        return Object.prototype.hasOwnProperty.call(SOURCE_RUNNERS, sourceType)
            && typeof SOURCE_RUNNERS[sourceType] === "function";
    },

    /**
     * 获取源的同步间隔 (分钟)
     * @param {string} sourceType
     */
    getIntervalMinutes(sourceType) {
        // P4 收敛(c01): 原型链键(toString/constructor/__proto__)会命中继承属性 —— 必须自有属性校验
        const hasOwn = (map, key) => Object.prototype.hasOwnProperty.call(map, key);
        const key = hasOwn(SOURCE_INTERVAL_KEYS, sourceType) ? SOURCE_INTERVAL_KEYS[sourceType] : undefined;
        const rawDef = hasOwn(SOURCE_INTERVAL_DEFAULTS, sourceType) ? SOURCE_INTERVAL_DEFAULTS[sourceType] : 30;
        const def = Number.isFinite(rawDef) ? rawDef : 30;
        if (!key) return def;
        // 0 是有效值(仅手动同步): 不能被 || def 吞掉而回退默认间隔(dsf P1 共识)
        const raw = Number(Storage.getRaw(key, def));
        return Number.isFinite(raw) && raw >= 0 ? raw : def;
    },

    /**
     * 检查源是否启用了自动同步
     * @param {string} sourceType
     * @returns {boolean}
     */
    isEnabled(sourceType) {
        // P4 收敛(c01): 同 getIntervalMinutes —— 原型键不得命中继承属性
        const key = Object.prototype.hasOwnProperty.call(SOURCE_ENABLED_KEYS, sourceType)
            ? SOURCE_ENABLED_KEYS[sourceType]
            : undefined;
        if (!key) return false;
        return !!Storage.getRaw(key, false);
    },

    /**
     * 启动单个源的定时同步
     * @param {string} sourceType
     * @param {number} [intervalMinutes] 显式间隔(分钟),优先于存储键(F-UI-03 修复:
     *   UI 写入的 *_AUTO_IMPORT_INTERVAL 经 startPolling 传入,不再被默认值覆盖)
     */
    start(sourceType, intervalMinutes) {
        this.stop(sourceType);
        // v3.14.6 (CC-07): 递增 epoch, 使此前在途 _doSync 完成时判旧丢弃
        this._epochs.set(sourceType, (this._epochs.get(sourceType) || 0) + 1);
        // dsf P1 共识: 显式传入的 0(仅手动)必须优先于存储/默认值, 不得回退启动定时器
        const intervalMin = Number.isFinite(intervalMinutes)
            ? intervalMinutes
            : this.getIntervalMinutes(sourceType);
        if (intervalMin <= 0) return; // 0 = 仅手动同步

        // P4 收敛(c01 2/3): 记录生效间隔与锚点 —— getStatus 原先只读存储键, 显式 intervalMinutes 启动时显示错误
        this._intervals.set(sourceType, intervalMin);
        this._anchors.set(sourceType, Date.now());

        const intervalMs = Math.min(intervalMin * 60 * 1000, 2147483647);
        const runSync = () => {
            // qwen P1 共识: requestIdleCallback 排队到执行之间若发生 stop()/start()(epoch 变化),
            // 已排队回调仍会执行一次完整同步(写 Notion), 绕过「已停止」意图 — 执行前复核 epoch
            const epoch = this._epochs.get(sourceType) || 0;
            const fire = () => {
                if (epoch !== (this._epochs.get(sourceType) || 0)) return; // 已停止: 丢弃本次调度
                this._doSync(sourceType);
            };
            if (typeof globalThis.requestIdleCallback === "function") {
                // P4 收敛(c01): 无 timeout 时后台标签页可能长时间不执行 idle 回调 → 自动同步停摆
                globalThis.requestIdleCallback(fire, { timeout: 10000 });
            } else {
                fire();
            }
        };

        const timerId = globalThis.setInterval(runSync, intervalMs);
        this._timers.set(sourceType, timerId);
    },

    /**
     * 停止单个源的定时同步
     * @param {string} sourceType
     */
    stop(sourceType) {
        // v3.14.6 (CC-07): 递增 epoch 使在途 _doSync 完成时判旧丢弃结果/不调度重试
        this._epochs.set(sourceType, (this._epochs.get(sourceType) || 0) + 1);
        const timerId = this._timers.get(sourceType);
        if (timerId != null) {
            globalThis.clearInterval(timerId);
            this._timers.delete(sourceType);
        }
        this._cancelRetry(sourceType);
        this._intervals.delete(sourceType);
        this._anchors.delete(sourceType);
        // qwen P1 共识: 停止后重置失败计数, 否则重启后首次失败可能直接命中熔断跳过重试
        this._retryCounts.set(sourceType, 0);
    },

    /**
     * 启动所有已启用源的定时同步
     */
    startAll() {
        ensureAdaptersRegistered();
        for (const sourceType of AdapterRegistry.listAdapters()) {
            if (this.isEnabled(sourceType)) {
                this.start(sourceType);
            }
        }
    },

    /**
     * 停止所有源的定时同步
     */
    stopAll() {
        for (const sourceType of this._timers.keys()) {
            this.stop(sourceType);
        }
    },

    /**
     * 获取源的调度状态
     * @param {string} sourceType
     * @returns {{intervalMinutes: number, lastSyncAt: number, lastOutcome: string, nextSyncAt: number|null}}
     */
    getStatus(sourceType) {
        const state = SyncStateV2.getSourceState(sourceType);
        // P4 收敛(c01 2/3): 优先使用 start() 时记录的生效间隔, 否则与真实定时器不符
        const intervalMin = this._intervals.has(sourceType)
            ? this._intervals.get(sourceType)
            : this.getIntervalMinutes(sourceType);
        const isRunning = this._timers.has(sourceType);
        const anchor = this._anchors.get(sourceType);
        const periodMs = intervalMin * 60 * 1000;
        let nextSyncAt = null;
        if (isRunning && anchor && periodMs > 0) {
            const elapsed = Date.now() - anchor;
            nextSyncAt = anchor + (Math.floor(elapsed / periodMs) + 1) * periodMs;
        }
        return {
            intervalMinutes: intervalMin,
            lastSyncAt: state.lastSuccessAt || 0,
            lastOutcome: state.lastOutcome || "idle",
            nextSyncAt,
        };
    },

    /**
     * 执行一次同步并处理重试
     * @param {string} sourceType
     */
    async _doSync(sourceType) {
        // 三模型共识(P1): 调度级在途互斥 —— runner 级 isRunning 只能挡住写操作,
        // 挡不住重叠调度对 _retryCounts/_cancelRetry 的交错(空跑会取消他轮重试并归零计数)
        if (this._inFlight.has(sourceType)) return;
        this._inFlight.add(sourceType);
        try {
            await this._doSyncOnce(sourceType);
        } finally {
            this._inFlight.delete(sourceType);
        }
    },

    async _doSyncOnce(sourceType) {
        // v3.14.6 (CC-07): 捕获启动 epoch, 完成时与当前不符则丢弃(停止后不再调度重试/复位计数)
        const epoch = this._epochs.get(sourceType) || 0;
        try {
            // F-UI-02 修复:定时路径走完整同步 runner(写 Notion + 推进水位),
            // 与手动路径一致;SyncCoordinator 保留给手动全量同步。
            const runner = Object.prototype.hasOwnProperty.call(SOURCE_RUNNERS, sourceType)
                ? SOURCE_RUNNERS[sourceType]
                : undefined;
            if (typeof runner === "function") {
                const runnerRes = await runner();
                if (epoch !== (this._epochs.get(sourceType) || 0)) return; // 已停止: 丢弃
                const isAuthTerminal = Boolean(runnerRes && runnerRes.isAuthTerminal === true);
                const hasRunnerError = Boolean(
                    runnerRes && (
                        runnerRes.error
                        || (Array.isArray(runnerRes.errors) && runnerRes.errors.length > 0)
                        || Number(runnerRes.failedCount) > 0
                    )
                );
                if (isAuthTerminal) {
                    // 认证终态错误无需退避重试，停止当前重试计时待用户重新配置凭证
                    this._cancelRetry(sourceType);
                } else if (hasRunnerError) {
                    this._scheduleRetry(sourceType);
                } else {
                    // qwen P1 共识: 成功后取消已排定的重试定时器, 否则稍后仍会触发一次多余同步
                    this._cancelRetry(sourceType);
                    this._retryCounts.set(sourceType, 0);
                }
                return;
            }
            // F-UI-02 安全护栏：托管自动导入源若尚未注册完整 runner，绝不穿透到仅推进水位的 SyncCoordinator.sync
            if (Object.prototype.hasOwnProperty.call(SOURCE_ENABLED_KEYS, sourceType)) {
                console.warn(`[LD-Notion] sync runner not registered for managed source: ${sourceType}`);
                return;
            }
            const result = await SyncCoordinator.sync(sourceType);
            if (epoch !== (this._epochs.get(sourceType) || 0)) return; // 已停止: 丢弃
            if (result.error) {
                this._scheduleRetry(sourceType);
            } else {
                this._cancelRetry(sourceType);
                this._retryCounts.set(sourceType, 0);
            }
        } catch (error) {
            console.warn("[LD-Notion] sync unexpected error:", sourceType, error);
            if (epoch !== (this._epochs.get(sourceType) || 0)) return; // 已停止: 丢弃
            this._scheduleRetry(sourceType);
        }
    },

    /**
     * 调度错误重试 (指数退避)
     * @param {string} sourceType
     */
    _scheduleRetry(sourceType) {
        this._cancelRetry(sourceType);
        const count = (this._retryCounts.get(sourceType) || 0) + 1;
        // 熔断（REL-003）：达上限放弃重试，归零计数，源持续失败不再每 60min 无限重试。
        if (count > MAX_RETRIES) {
            console.warn(`[LD-Notion] sync 放弃重试 (已达上限 ${MAX_RETRIES} 次):`, sourceType);
            this._retryCounts.set(sourceType, 0);
            return;
        }
        this._retryCounts.set(sourceType, count);
        const delay = RETRY_DELAYS[Math.min(count - 1, RETRY_DELAYS.length - 1)];
        // P4 收敛(c01): 陈旧重试回调 —— stop()/start() 后已排队的重试仍会触发一次完整同步
        const epoch = this._epochs.get(sourceType) || 0;
        const retryId = globalThis.setTimeout(() => {
            if (epoch !== (this._epochs.get(sourceType) || 0)) return;
            this._doSync(sourceType);
        }, delay);
        this._retries.set(sourceType, retryId);
    },

    /**
     * 取消重试计时器
     * @param {string} sourceType
     */
    _cancelRetry(sourceType) {
        const retryId = this._retries.get(sourceType);
        if (retryId != null) {
            globalThis.clearTimeout(retryId);
            this._retries.delete(sourceType);
        }
    },
};

module.exports = { SyncScheduler };
