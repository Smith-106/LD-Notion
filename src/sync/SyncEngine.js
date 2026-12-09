"use strict";

// SyncEngine — 多端同步调度编排(local-first: GM 存储为源, 同步只是投影)
// 流程: buildPayload(local) → push(全量行, 幂等 merge 语义) → pull(远端行)
//   → validateRemote(H-2/H-5) → merge → diffWinners → applyRemote(仅胜出项)
// 依赖注入(解耦测试): 全部经 deps 传入。
// Guard: push 走 execute("sync.state.push"), pull 走 canExecute 非阻塞 + guard.denied
//   (HIGH-1 已 P0 静态注册; 自动路径不弹 dialog)。

const { SyncConstants } = require("./constants");
const { SyncPayload } = require("./SyncPayload");
const { SyncSerializer } = require("./SyncSerializer");
const { SyncLedger } = require("./SyncLedger");
const { SyncConfig } = require("./SyncConfig");

const SyncEngine = {
    _deps: null,
    _timer: null,
    _pushTimer: null,
    _running: false,
    _applyingRemote: false,

    /**
     * 初始化(仅 flag on 且 SyncConfig.isEnabled() 时由 main.js 调用)
     * @param {Object} deps { Storage, SyncStateV2, DedupStore, NotionAPI, OperationGuard, OperationLog, apiKeyProvider }
     */
    init(deps) {
        SyncEngine._deps = deps;
        const { on } = require("../coordination/event-bus");
        // 本地状态变更 → 防抖 push（远端回写应用期间抑制回声推送）
        on("storage:state-committed", () => {
            if (SyncEngine._applyingRemote) return;
            SyncEngine._schedulePush();
        });
    },

    // P4 收敛(c11 2/3): 防抖 push 遇 _running 会被 busy 短路丢弃 —— 该次已提交状态不再投影。
    // 重排最多 3 次; 仍繁忙则告警并等下一次状态提交(避免永久定时器循环)。
    _schedulePush(delay = SyncConstants.DEBOUNCE_MS, attempt = 0) {
        if (SyncEngine._applyingRemote) return;
        if (SyncEngine._pushTimer) clearTimeout(SyncEngine._pushTimer);
        SyncEngine._pushTimer = setTimeout(async () => {
            SyncEngine._pushTimer = null;
            try {
                const result = await SyncEngine.push({ reason: "state-committed" });
                if (result?.outcome === "busy") {
                    if (attempt < 3) {
                        SyncEngine._schedulePush(delay, attempt + 1);
                    } else {
                        console.warn("[LD-Notion] 多端同步推送持续繁忙，本次变更待下次状态提交时投影");
                    }
                } else if (result?.outcome === "error") {
                    console.warn("[LD-Notion] 多端同步防抖推送失败:", result.error || "unknown");
                }
            } catch (err) {
                console.warn("[LD-Notion] 多端同步防抖推送异常:", err?.message || err);
            }
        }, delay);
    },

    _getDeps() {
        if (!SyncEngine._deps) throw new Error("SyncEngine 未初始化");
        return SyncEngine._deps;
    },

    /**
     * 收集本地状态 → payload(Serializer 过滤+哈希化)
     */
    async _buildLocalPayload() {
        const { Storage, SyncStateV2, DedupStore } = SyncEngine._getDeps();
        const deviceId = SyncConfig.getDeviceId();
        const mode = SyncConfig.getMode();

        // 去重集合(单一账本命名空间)
        const dedupSets = {};
        for (const src of Object.keys(SyncSerializer.WHITELIST.dedupSources)) {
            dedupSets[src] = DedupStore.getSeen(src) || {};
        }

        // watermark + epoch
        const watermarks = {};
        for (const src of SyncSerializer.WHITELIST.watermarkSources) {
            const st = SyncStateV2.getSourceState(src);
            if (st.watermark?.time) {
                watermarks[src] = { epoch: st.epoch || 0, time: st.watermark.time, ids: st.watermark.ids || [] };
            }
        }

        // settings(白名单键按存储键值从 Storage 读) + 每键 LWW 时间戳(值未变则复用)
        const settings = {};
        for (const key of Object.keys(SyncSerializer.WHITELIST.settings)) {
            const value = Storage.get(key, undefined);
            if (value !== undefined && value !== null) settings[key] = value;
        }

        const nextStamps = {};
        const payload = await SyncSerializer.buildPayload(
            { dedupSets, watermarks, settings, settingsStamps: SyncStateV2.getSettingsStamps() },
            { deviceId, now: Date.now(), mode, hashUrls: true, stampsOut: nextStamps }
        );
        // 推送失败也不回滚时间戳: 值未变时下轮仍复用同一时间戳(语义等价);
        // silent:true 避免在构建本地 payload 期间回流触发 storage:state-committed 推送风暴
        SyncStateV2.setSettingsStamps(nextStamps, { silent: true });
        SyncSerializer.assertNoBlacklisted(payload);
        return payload;
    },

    /**
     * push: 本地 payload 全量投影到介质(每源一行; 幂等 upsert)
     * @returns {Promise<{ok: boolean, outcome: string, error?: string}>}
     */
    async push({ reason = "manual" } = {}) {
        if (SyncEngine._running) return { ok: false, outcome: "busy" };
        // 2/3 共识(glm+qwen): push 缺运行期禁用闸门 —— 防抖回调(状态提交 5s 后)可能落在
        // 用户禁用同步之后, 仍把本地状态写入介质(与 pull 的禁用防御不对称)。
        if (!SyncConfig.isEnabled()) return { ok: false, outcome: "disabled" };
        const { OperationGuard, NotionAPI } = SyncEngine._getDeps();
        if (!OperationGuard.canExecute("sync.state.push")) {
            // v3.14.6 (XN-06): 统一构造器(phase=precheck, force 保审计可见)
            OperationGuard.auditDenied("sync.state.push", {
                reason, actor: "system", source: "sync-engine", trigger: "multi_device_sync",
            }, { phase: "precheck", reason: "权限不足: 多端同步推送需 level≥1", force: true });
            SyncConfig.setLastOutcome("denied");
            return { ok: false, outcome: "denied" };
        }

        SyncEngine._running = true;
        try {
            const payload = await SyncEngine._buildLocalPayload();
            const apiKey = SyncEngine._getApiKey();
            const databaseId = SyncConfig.getDatabaseId();
            if (!databaseId || !apiKey) {
                SyncConfig.setLastOutcome("not-configured");
                return { ok: false, outcome: "not-configured" };
            }
            await OperationGuard.execute("sync.state.push", async () => {
                // 行模型: 每源一行(dedup+watermark 合并), settings 一行
                // payload 保持完整嵌套结构 { dedup: {src: {key:ts}}, watermarks: {src: …}, settings: {…} },
                // 保证 pull 侧 merge 到同一键空间(diffWinners 按 sourceType 查本地账本)。
                // v3.14.4 修复: SyncLedger 单行 payload 硬限 2000 字符(Notion rich_text 上限, v1 不做多行分片),
                // 单源条目过多时按 ts 降序保留最新条目截断, 防止 push 抛错“行 payload 过大”;
                // 截断仅影响同步介质投影, 本地账本完整保留(容量上限 10000 兜底)。
                const rows = [];
                for (const [src, set] of Object.entries(payload.dedup)) {
                    rows.push({
                        kind: "dedup",
                        key: src,
                        version: payload.version || 0,
                        updatedAt: payload.updatedAt,
                        deviceId: payload.deviceId,
                        payload: {
                            dedup: { [src]: SyncEngine._truncateSetForRow(src, set) },
                            watermarks: payload.watermarks[src] ? { [src]: payload.watermarks[src] } : undefined,
                        },
                    });
                }
                for (const [src] of Object.entries(payload.watermarks)) {
                    if (!payload.dedup[src]) {
                        rows.push({
                            kind: "watermark",
                            key: src,
                            version: payload.version || 0,
                            updatedAt: payload.updatedAt,
                            deviceId: payload.deviceId,
                            payload: { watermarks: { [src]: payload.watermarks[src] } },
                        });
                    }
                }
                rows.push({
                    kind: "settings",
                    key: "settings",
                    version: payload.version || 0,
                    updatedAt: payload.updatedAt,
                    deviceId: payload.deviceId,
                    payload: { settings: payload.settings },
                });

                // 拉取现有行(按 kind:key 索引)
                const existing = await SyncLedger.pullRows({ NotionAPI, apiKey, databaseId, context: { reason } });
                const index = new Map();
                for (const row of existing) {
                    const parsed = SyncLedger.pageToRow(row);
                    if (parsed) index.set(`${parsed.kind}:${parsed.key}`, parsed);
                }

                // 陈旧行清理(主 agent 发现): 介质行 append-only, 某源停用 >90 天后其行内条目
                // 全部过期, 而 validateRemote 对过期 ts 整包拒绝(F-2 契约) → 所有设备 pull
                // 永久失败直到该源再次产出。此处仅当该源行内条目全部过期且本轮无新鲜投影时,
                // 用空集重写该行(不会覆盖他端的新鲜投影)。
                const tsFloor = Date.now() - SyncConstants.TS_PAST_TTL_MS;
                const staleRows = [];
                for (const [id, prior] of index) {
                    if (!id.startsWith("dedup:") || !prior.pageId) continue;
                    const src = id.slice("dedup:".length);
                    if (payload.dedup[src]) continue; // 本轮有新鲜条目 → 正常重写
                    const set = prior.payload?.dedup?.[src];
                    if (!set || typeof set !== "object") continue;
                    const entries = Object.entries(set);
                    if (entries.length === 0) continue;
                    const allExpired = entries.every(([, ts]) => !(Number(ts) >= tsFloor));
                    if (!allExpired) continue;
                    staleRows.push({
                        pageId: prior.pageId,
                        row: {
                            kind: "dedup",
                            key: src,
                            version: payload.version || 0,
                            updatedAt: payload.updatedAt,
                            deviceId: payload.deviceId,
                            payload: { dedup: { [src]: {} } },
                        },
                    });
                }

                // P4 收敛(c11 3/3 共识): push 前与介质既有行并集 —— 他端新 push 且本端尚未 pull 的
                // dedup 条目不得被整行覆写抹除(dedup 为单调账本, 与 dedupSets 投影/CC-05 rebase 同语义)。
                for (const row of rows) {
                    if (row.kind !== "dedup") continue;
                    const priorSet = index.get(`dedup:${row.key}`)?.payload?.dedup?.[row.key];
                    if (!priorSet || typeof priorSet !== "object") continue;
                    const merged = { ...(row.payload.dedup[row.key] || {}) };
                    for (const [k, ts] of Object.entries(priorSet)) {
                        const num = Number(ts);
                        // 过期条目不回推(否则整行永不进入 stale 清理, 介质无限膨胀)
                        if (!Number.isFinite(num) || num < tsFloor) continue;
                        const prev = Number(merged[k]);
                        if (!Number.isFinite(prev) || num > prev) merged[k] = num;
                    }
                    row.payload.dedup[row.key] = SyncEngine._truncateSetForRow(row.key, merged);
                }

                // v3.14.6 (DC-003): 行预算逐级截断 —— watermark ids/settings 行此前无预算,
                // 超 SyncLedger 2000 硬限整行失败; 现在构造后量长, 超限逐级裁剪
                const budgetedRows = SyncEngine._enforceRowBudget(rows);
                // P4 收敛(c11 2/3 共识 dsf+qwen): settings 分片残留清理 —— 字段被删/子片收缩后
                // 介质上旧分片仍被 pull 并集合并 → 已删字段复活。用空 settings 行覆盖非当前分片。
                const currentSettingsKeys = new Set(
                    budgetedRows.filter((r) => r.kind === "settings").map((r) => r.key)
                );
                for (const [id, prior] of index) {
                    if (!id.startsWith("settings:") || !prior.pageId) continue;
                    const key = id.slice("settings:".length);
                    if (currentSettingsKeys.has(key)) continue;
                    staleRows.push({
                        pageId: prior.pageId,
                        row: {
                            kind: "settings",
                            key,
                            version: payload.version || 0,
                            updatedAt: payload.updatedAt,
                            deviceId: payload.deviceId,
                            payload: { settings: {} },
                        },
                    });
                }
                for (const row of budgetedRows) {
                    const id = `${row.kind}:${row.key}`;
                    const prior = index.get(id);
                    if (prior && prior.pageId) {
                        await SyncLedger.pushRow({ NotionAPI, apiKey, databaseId, pageId: prior.pageId, row, context: { reason } });
                    } else {
                        await SyncLedger.createRow({ NotionAPI, apiKey, databaseId, row, context: { reason } });
                    }
                }
                for (const stale of staleRows) {
                    await SyncLedger.pushRow({ NotionAPI, apiKey, databaseId, pageId: stale.pageId, row: stale.row, context: { reason } });
                }
            }, { trigger: "multi_device_sync", reason });
            SyncConfig.setLastPushAt(Date.now());
            SyncConfig.setLastOutcome("success");
            return { ok: true, outcome: "success" };
        } catch (error) {
            const msg = String(error?.message || error);
            console.warn("[LD-Notion] 多端同步 push 失败:", msg);
            SyncConfig.setLastOutcome(`error:${msg.slice(0, 200)}`);
            return { ok: false, outcome: "error", error: msg };
        } finally {
            SyncEngine._running = false;
        }
    },

    _getApiKey() {
        // 测试/扩展可注入 apiKeyProvider; 默认回退 NotionOAuth(manual key/OAuth token)
        const deps = SyncEngine._getDeps();
        if (typeof deps.apiKeyProvider === "function") {
            const v = deps.apiKeyProvider();
            if (v) return v;
        }
        try {
            const { NotionOAuth } = require("../auth");
            return NotionOAuth?.getAccessToken?.() || "";
        } catch {
            return "";
        }
    },

    /**
     * v3.14.4: 单源 dedup set 截断以适配 SyncLedger 单行 2000 字符硬限。
     * 按 ts 降序保留最新条目; 触发截断时记审计事件。返回新对象(不 mutate 输入)。
     */
    _truncateSetForRow(src, set, budgetChars = 1900) {
        const probe = JSON.stringify(set || {});
        if (probe === undefined || probe.length <= budgetChars) return set;
        const entries = Object.entries(set || {});
        entries.sort((a, b) => (Number(b[1]) || 0) - (Number(a[1]) || 0));
        const picked = {};
        let size = 2; // "{}"
        let kept = 0;
        for (const [k, ts] of entries) {
            const inc = (kept > 0 ? 1 : 0) + JSON.stringify(k).length + 1 + String(Number(ts)).length;
            if (size + inc > budgetChars) break;
            picked[k] = Number(ts);
            size += inc;
            kept++;
        }
        try {
            const { OperationLog } = SyncEngine._getDeps();
            OperationLog.add({
                audit_event: "sync.row.truncated", actor: "system", source: "sync-engine",
                operationName: "sync.state.push", status: "success",
                context: { source: src, total: entries.length, kept, reason: "row payload 2000 char hard limit" },
            }, { force: true });
        } catch { /* 审计不可用不阻断 push */ }
        return picked;
    },

    /**
     * v3.14.6 (DC-003): 行预算逐级截断 —— 构造后量长, 超限逐级:
     * ① dedup 集按剩余预算(剔除 watermark 开销)进一步 ts 降序截断;
     * ② watermark ids 稳定序截断 + 审计;
     * ③ settings 按字段分片行(≤8 片, 每片 ≤1900)。
     * 返回新行数组(可能含拆分出的 settings 分片行)。
     */
    _enforceRowBudget(rows, budgetChars = 1900) {
        const out = [];
        for (const row of rows) {
            const raw = JSON.stringify(row.payload || {});
            if (raw.length <= budgetChars) {
                out.push(row);
                continue;
            }
            // ① dedup 集进一步按剩余预算截断(watermark 开销已占用预算)
            if (row.payload && row.payload.dedup) {
                const src = Object.keys(row.payload.dedup)[0];
                // glm P2 共识: 包装开销必须实测(旧常量 11 低估了 {"dedup":{"<src>":…}}
                // 与 ,"watermarks": 的真实开销 → 截断后行仍可超 1900, 无 ids 可截时
                // 整行被 SyncLedger 拒绝导致整个 push 失败。
                const overhead = JSON.stringify({
                    dedup: { [src]: {} },
                    watermarks: row.payload.watermarks || {},
                }).length;
                const remain = budgetChars - overhead;
                if (remain > 50) {
                    row.payload.dedup = { [src]: SyncEngine._truncateSetForRow(src, row.payload.dedup[src], remain) };
                }
            }
            // ② watermark ids 稳定序截断 + 审计(保留前缀, 确定性)
            if (JSON.stringify(row.payload || {}).length > budgetChars && row.payload && row.payload.watermarks) {
                for (const [src, wm] of Object.entries(row.payload.watermarks)) {
                    if (!Array.isArray(wm.ids) || wm.ids.length === 0) continue;
                    const before = wm.ids.length;
                    const base = JSON.stringify({ ...row.payload, watermarks: { [src]: { ...wm, ids: [] } } }).length;
                    let kept = 0;
                    const picked = [];
                    let size = base;
                    for (const id of wm.ids) {
                        const inc = (kept > 0 ? 1 : 0) + JSON.stringify(id).length;
                        if (size + inc > budgetChars) break;
                        picked.push(id);
                        size += inc;
                        kept++;
                    }
                    wm.ids = picked;
                    if (kept < before) {
                        try {
                            const { OperationLog } = SyncEngine._getDeps();
                            OperationLog.add({
                                audit_event: "sync.row.ids.truncated", actor: "system", source: "sync-engine",
                                operationName: "sync.state.push", status: "success",
                                context: { source: src, total: before, kept, reason: "watermark ids row budget" },
                            }, { force: true });
                        } catch { /* 审计不可用不阻断 push */ }
                    }
                }
            }
            // ③ settings 按字段分片(≤8 片, 每片 ≤1900; 单字段超限交由 SyncLedger 显式拒绝)
            if (JSON.stringify(row.payload || {}).length > budgetChars && row.payload && row.payload.settings) {
                const shards = SyncEngine._splitSettingsRow(row, budgetChars);
                if (shards.length > 0) {
                    out.push(...shards);
                    continue;
                }
            }
            // ④ 兑底(P4 收敛 c11): watermark/settings 均已裁剪仍超预算时, 丢弃该行 dedup 集 ——
            // 否则 SyncLedger 单行 2000 硬限会拒整行, 导致整个 push 失败。同步投影层 dedup 可
            // 从本地账本下轮重建(不影响本地永久保留)。
            if (JSON.stringify(row.payload || {}).length > budgetChars && row.payload && row.payload.dedup) {
                const src = Object.keys(row.payload.dedup)[0];
                row.payload.dedup = { [src]: {} };
                try {
                    const { OperationLog } = SyncEngine._getDeps();
                    OperationLog.add({
                        audit_event: "sync.row.dedup.dropped", actor: "system", source: "sync-engine",
                        operationName: "sync.state.push", status: "success",
                        context: { source: src, reason: "row budget exhausted" },
                    }, { force: true });
                } catch { /* 审计不可用不阻断 push */ }
            }
            out.push(row);
        }
        return out;
    },

    /**
     * v3.14.6 (DC-003) + P2 共识(2/3 dsf+glm): settings 行按字段拆分 —— 字段级 LWW 语义下
     * 拆行不影响 pull 侧 merge(SyncPayload.merge 按 key 并集), 每片 ≤ budgetChars。
     * 分片键必须与字段绑定(而非位置序号): 位置序号会让各端因值大小差异产生不同分片边界
     * 互相覆盖(字段从介质丢失后默认值回灌), 且分片数缩减后残留的高位行永不删除。
     * 现按字段名哈希稳定分桶(settings#<0-7>), 同一字段在任何设备都落入同一行;
     * 桶超预算时桶内再切子片(settings#<b>-<n>); 总片数仍封顶 8(超出并入末片)。
     */
    _splitSettingsRow(row, budgetChars = 1900) {
        const entries = Object.entries(row.payload.settings || {});
        if (entries.length <= 1) return []; // 单字段无法拆(超限交 SyncLedger 显式拒绝)
        const buckets = new Map();
        for (const [k, v] of entries) {
            const b = SyncEngine._settingsBucket(k);
            if (!buckets.has(b)) buckets.set(b, {});
            buckets.get(b)[k] = v;
        }
        const shards = [];
        const makeShard = (key, fields) => ({
            kind: "settings",
            key,
            version: row.version || 0,
            updatedAt: row.updatedAt || "",
            deviceId: row.deviceId || "",
            payload: { settings: fields },
        });
        for (const b of [...buckets.keys()].sort((x, y) => x - y)) {
            const fields = buckets.get(b);
            let cur = {};
            let sub = 0;
            const flush = () => {
                if (Object.keys(cur).length === 0) return;
                shards.push(makeShard(sub === 0 ? `settings#${b}` : `settings#${b}-${sub}`, cur));
                cur = {};
            };
            for (const [k, v] of Object.entries(fields)) {
                const inc = JSON.stringify({ settings: { ...cur, [k]: v } }).length;
                if (inc > budgetChars && Object.keys(cur).length > 0) {
                    flush();
                    sub++;
                }
                cur[k] = v;
            }
            flush();
        }
        // 总片数封顶 8: 溢出片并入末片(单行可超预算, 由 SyncLedger 显式拒绝, 不静默截断)
        if (shards.length > 8) {
            const overflow = shards.splice(8);
            const target = shards[7].payload.settings;
            for (const s of overflow) Object.assign(target, s.payload.settings);
        }
        return shards;
    },

    // 字段名 → 稳定桶号(FNV-1a 32bit % 8), 仅用于行分片, 与安全无关
    _settingsBucket(key) {
        let h = 0x811c9dc5;
        const s = String(key);
        for (let i = 0; i < s.length; i++) {
            h ^= s.charCodeAt(i);
            h = Math.imul(h, 0x01000193) >>> 0;
        }
        return h % 8;
    },

    /**
     * pull: 拉远端行 → 校验 → merge → applyRemote(仅胜出项)
     * @returns {Promise<{ok: boolean, outcome: string, applied: {dedupEntries: number, watermarkWinners: number, settingsWinners: number}, error?: string}>}
     */
    async pull({ reason = "manual" } = {}) {
        if (SyncEngine._running) return { ok: false, outcome: "busy" };
        // 全盘审计修复(find 6): 运行期禁用后仍拉取并 applyRemote(写去重/watermark/settings),
        // 违反用户禁用意图; 此处纵深防御(周期 loop 侧已停, 手动/防抖侧兜底)
        if (!SyncConfig.isEnabled()) return { ok: false, outcome: "disabled" };
        const { OperationGuard, OperationLog, NotionAPI, SyncStateV2, DedupStore } = SyncEngine._getDeps();
        // pull 是只读(L0), canExecute 非阻塞; denied 仍审计(M-4 force)
        if (!OperationGuard.canExecute("sync.state.pull")) {
            // v3.14.6 (XN-06): 统一构造器(phase=precheck)
            OperationGuard.auditDenied("sync.state.pull", {
                reason, actor: "system", source: "sync-engine",
            }, { phase: "precheck", reason: "权限不足: 拉取需 level≥0", force: true });
            SyncConfig.setLastOutcome("denied");
            return { ok: false, outcome: "denied" };
        }

        SyncEngine._running = true;
        try {
            const apiKey = SyncEngine._getApiKey();
            const databaseId = SyncConfig.getDatabaseId();
            if (!databaseId || !apiKey) {
                SyncConfig.setLastOutcome("not-configured");
                return { ok: false, outcome: "not-configured" };
            }

            const rows = await SyncLedger.pullRows({ NotionAPI, apiKey, databaseId, context: { reason } });
            // 行 → payload union(同 kind:key 去重, version 大者胜)
            let mergedRemote = { schemaVersion: SyncConstants.SCHEMA_VERSION, deviceId: "", updatedAt: "", version: 0, dedup: {}, watermarks: {}, settings: {} };
            let validRows = 0;
            let corruptRows = 0;
            let mergeSkipped = 0;
            for (const page of rows) {
                const row = SyncLedger.pageToRow(page);
                if (!row || !row.payload || typeof row.payload !== "object") {
                    corruptRows++;
                    console.warn("[LD-Notion] 多端同步跳过损坏介质行:", page?.id || "unknown");
                    continue;
                }
                validRows++;
                const rowPayload = {
                    schemaVersion: 1,
                    deviceId: row.deviceId || "",
                    updatedAt: row.updatedAt || "",
                    version: row.version || 0,
                    dedup: {},
                    watermarks: {},
                    settings: {},
                    ...row.payload,
                };
                try {
                    mergedRemote = SyncPayload.merge(mergedRemote, rowPayload);
                } catch (mergeErr) {
                    mergeSkipped++;
                    console.warn("[LD-Notion] 多端同步跳过合并失败行:", `${row.kind}:${row.key}`, mergeErr?.message || mergeErr);
                }
            }
            if (corruptRows > 0 || mergeSkipped > 0) {
                try {
                    OperationLog.add({
                        audit_event: "sync.row.skipped", actor: "system", source: "sync-engine",
                        operationName: "sync.state.pull", status: "warning",
                        context: { reason, corruptRows, mergeSkipped },
                    }, { force: true });
                } catch { /* 审计不可用不阻断 pull */ }
            }
            if (validRows === 0) {
                SyncConfig.setLastPullAt(Date.now());
                SyncConfig.setLastOutcome("empty");
                return { ok: true, outcome: "empty", applied: { dedupEntries: 0, watermarkWinners: 0, settingsWinners: 0 } };
            }

            // H-2 校验
            // P4 收敛(c11): 孤儿 settings 行(旧分片/字段被剔除)会带过期 updatedAt ——
            // validateRemote 对越界时间戳整包拒绝(F-2 契约), 一旦超过 90 天所有设备 pull 永久失败。
            // 越界项本就不可能赢得 LWW, 故先剔除(可审计), 再交 validateRemote 校验其余契约。
            const skewNow = Date.now();
            const skewMin = skewNow - SyncConstants.TS_PAST_TTL_MS;
            const skewMax = skewNow + SyncConstants.TS_FUTURE_SKEW_MS;
            let droppedStaleSettings = 0;
            for (const [key, entry] of Object.entries(mergedRemote.settings || {})) {
                const stamp = Date.parse(entry?.updatedAt);
                if (!Number.isFinite(stamp) || stamp < skewMin || stamp > skewMax) {
                    delete mergedRemote.settings[key];
                    droppedStaleSettings++;
                }
            }
            // P4 收敛(c11 2/3 共识 glm+qwen): dedup 过期 ts 与 settings 同处置 ——
            // 介质行条目全部老化超 90 天后 validateRemote 整包拒绝, 而 pull 无清理自愈 →
            // 所有设备周期 pull 持续失败直到某设备 push。过期条目按契约不可应用(本地 TTL 已剔除)。
            let droppedStaleDedup = 0;
            for (const set of Object.values(mergedRemote.dedup || {})) {
                if (!set || typeof set !== "object") continue;
                for (const [key, ts] of Object.entries(set)) {
                    const num = Number(ts);
                    if (!Number.isFinite(num) || num < skewMin || num > skewMax) {
                        delete set[key];
                        droppedStaleDedup++;
                    }
                }
            }
            if (droppedStaleSettings > 0 || droppedStaleDedup > 0) {
                try {
                    OperationLog.add({
                        audit_event: "sync.state.pulled", actor: "system", source: "sync-engine",
                        operationName: "sync.state.pull", status: "success",
                        context: { reason, droppedStaleSettings, droppedStaleDedup, note: "过期/越界同步项已剔除" },
                    }, { force: true });
                } catch { /* 审计不可用不阻断 pull */ }
            }
            const localEpochs = {};
            for (const src of SyncSerializer.WHITELIST.watermarkSources) {
                localEpochs[src] = SyncStateV2.getSourceState(src).epoch || 0;
            }
            const validation = SyncSerializer.validateRemote(mergedRemote, { now: Date.now(), localEpochs });
            if (!validation.ok) {
                OperationLog.add({
                    audit_event: "sync.state.pulled", actor: "system", source: "sync-engine",
                    operationName: "sync.state.pull", status: "failed",
                    error: validation.error,
                    result: { status: "failed", reason: validation.error },
                    context: { reason, error: validation.error },
                }, { force: true });
                console.warn("[LD-Notion] 多端同步 pull 远端数据校验拒绝:", validation.error);
                SyncConfig.setLastOutcome(`rejected:${validation.error}`);
                return { ok: false, outcome: "rejected", error: validation.error };
            }

            // 本地 payload
            const localPayload = await SyncEngine._buildLocalPayload();
            const winners = SyncPayload.diffWinners(localPayload, mergedRemote);

            // applyRemote(仅胜出项, 绝不全量覆盖)
            const applied = SyncEngine.applyRemote(winners, { SyncStateV2, DedupStore });
            SyncConfig.setLastPullAt(Date.now());
            // P4 收敛(c11): applyRemote 返回的是计数(数字) —— 原 .length 恒 undefined
            SyncConfig.setLastOutcome(`success(applied:${applied.dedupEntries}/${applied.watermarkWinners}/${applied.settingsWinners})`);
            return { ok: true, outcome: "success", applied };
        } catch (error) {
            const msg = String(error?.message || error);
            console.warn("[LD-Notion] 多端同步 pull 失败:", msg);
            SyncConfig.setLastOutcome(`error:${msg.slice(0, 200)}`);
            return { ok: false, outcome: "error", error: msg };
        } finally {
            SyncEngine._running = false;
        }
    },

    /**
     * applyRemote — 仅写 diffWinners 胜出项(去重 union 写回 + watermark 应用 + settings 应用)
     */
    applyRemote(winners, { SyncStateV2, DedupStore } = {}) {
        const deps = SyncEngine._getDeps();
        const State = SyncStateV2 || deps.SyncStateV2;
        const Dedup = DedupStore || deps.DedupStore;

        SyncEngine._applyingRemote = true;
        let dedupApplied = 0;
        let watermarkApplied = 0;
        let settingsApplied = 0;
        let permissionSkipped = 0;
        try {
            // ① dedup 胜出项 → 按源分批写回（beginBatch/endBatch 消除 O(N^2) 逐条序列化）
            const dedupBySource = new Map();
            for (const entry of winners.dedupEntries || []) {
                const src = entry?.source;
                if (!src) continue;
                if (!dedupBySource.has(src)) dedupBySource.set(src, []);
                dedupBySource.get(src).push(entry);
            }
            const hasBatchApi = typeof Dedup.beginBatch === "function" && typeof Dedup.endBatch === "function";
            for (const [src, entries] of dedupBySource.entries()) {
                if (hasBatchApi) Dedup.beginBatch(src);
                try {
                    for (const entry of entries) {
                        // v3.14.6 (DC-008): 传远端 ts 保留 TTL 起点(此前默认 now 使远端条目标记"新鲜")
                        Dedup.markSeen(entry.source, entry.key, entry.ts);
                        dedupApplied++;
                    }
                } finally {
                    if (hasBatchApi) Dedup.endBatch(src);
                }
            }

            // ② watermark 胜出项(epoch 校验在 validateRemote 已做; 应用时再防一次)
            for (const { source, watermark } of winners.watermarkWinners || []) {
                // P4 收敛(c11): 远端行可携带任意 source —— 非白名单源不得写入本地状态
                if (!SyncSerializer.WHITELIST.watermarkSources.includes(source)) continue;
                const local = State.getSourceState(source);
                const localEpoch = Number(local.epoch) || 0;
                const remoteEpoch = Number(watermark.epoch) || 0;
                if (remoteEpoch > localEpoch + SyncConstants.MAX_EPOCH_LEAD) continue;
                State.updateSourceState(source, {
                    watermark: { time: watermark.time, ids: watermark.ids || [] },
                    epoch: Math.max(localEpoch, remoteEpoch),
                    lastOutcome: "success",
                });
                watermarkApplied++;
            }

            // ③ settings 胜出项(高价值键 L2 确认, H-4: 首次应用需 confirmLevel)
            const { Storage, OperationGuard, OperationLog } = deps;
            for (const { key, entry } of winners.settingsWinners || []) {
                const def = SyncSerializer.WHITELIST.settings[key];
                if (!def) continue;
                // P4 收敛(c11): buildPayload 在 shared 模式剔除 personal 键 —— 应用侧必须对称,
                // 否则 shared 设备会被 personal 设备推送的个人设置(persona/AI 模板)覆盖
                if (def.scope === "personal" && SyncConfig.getMode() === "shared") continue;
                // F-22: 高价值键(confirmLevel>=2)除权限等级外，还必须经显式确认回调批准，防共享库静默劫持目标库
                if (def.confirmLevel) {
                    const hasLevel = OperationGuard.getLevel() >= def.confirmLevel;
                    const confirmed = typeof deps.confirmHighRiskSetting === "function"
                        && deps.confirmHighRiskSetting(key, entry.value) === true;
                    if (!hasLevel || !confirmed) {
                        permissionSkipped++;
                        continue;
                    }
                }
                const coerce = SyncSerializer._coerceSetting(entry.value, def.kind, def);
                if (coerce === undefined) continue;
                Storage.set(key, coerce);
                settingsApplied++;
            }
            if (permissionSkipped > 0) {
                console.warn(`[LD-Notion] 多端同步有 ${permissionSkipped} 项高价值设置因权限等级不足未应用`);
                try {
                    OperationLog?.add?.({
                        audit_event: "sync.settings.permission_skipped", actor: "system", source: "sync-engine",
                        operationName: "sync.state.pull", status: "warning",
                        context: { permissionSkipped, level: OperationGuard.getLevel() },
                    }, { force: true });
                } catch { /* 审计不可用不阻断 applyRemote */ }
            }
            // 在 _applyingRemote 置回 false 前同步刷盘，避免 queueMicrotask 延后触发 storage:state-committed 绕过回声抑制
            if (typeof State.forceFlush === "function") {
                State.forceFlush();
            }
        } finally {
            SyncEngine._applyingRemote = false;
        }

        // TTL 淘汰已由 DedupStore._saveSet 统一落盘(单点/批末双路径, 全盘审计修复:
        // 此前此处只改内存副本不写回 → 90 天记录永存 + 旧 ts 随 push 出介质致对端校验拒绝)

        return {
            dedupEntries: dedupApplied,
            watermarkWinners: watermarkApplied,
            settingsWinners: settingsApplied,
            permissionSkipped,
        };
    },

    /**
     * syncOnce: push + pull(顺序, 避免自触发)
     */
    async syncOnce({ reason = "manual" } = {}) {
        const pushResult = await SyncEngine.push({ reason });
        const pullResult = await SyncEngine.pull({ reason });
        return { push: pushResult, pull: pullResult };
    },

    /**
     * resetRemote: 清空介质(危险操作 L3 + 确认)
     */
    async resetRemote({ confirm = false } = {}) {
        if (!confirm) return { ok: false, outcome: "need-confirm" };
        const { OperationGuard, NotionAPI } = SyncEngine._getDeps();
        return OperationGuard.execute("sync.medium.reset", async () => {
            const apiKey = SyncEngine._getApiKey();
            const databaseId = SyncConfig.getDatabaseId();
            if (databaseId) {
                // F-34: 校验 databaseId 为安全路径段，阻断路径穿越或查询参数注入
                const safeDbId = typeof NotionAPI._validatePathId === "function"
                    ? NotionAPI._validatePathId(databaseId, "databaseId")
                    : (() => {
                        const s = String(databaseId).trim();
                        if (!/^[A-Za-z0-9_-]{1,128}$/.test(s)) throw new Error("非法 Notion databaseId");
                        return s;
                    })();
                await NotionAPI.request("PATCH", `/databases/${safeDbId}`, { archived: true }, apiKey);
            }
            SyncConfig.setDatabaseId("");
            SyncConfig.setLastOutcome("reset");
            return { ok: true, outcome: "reset" };
        }, { trigger: "multi_device_sync", actor: "user" });
    },

    getStatus() {
        return {
            enabled: SyncConfig.isEnabled(),
            mode: SyncConfig.getMode(),
            deviceId: SyncConfig.getDeviceId(),
            databaseId: SyncConfig.getDatabaseId(),
            lastPushAt: SyncConfig.getLastPushAt(),
            lastPullAt: SyncConfig.getLastPullAt(),
            lastOutcome: SyncConfig.getLastOutcome(),
        };
    },
};

module.exports = { SyncEngine };
