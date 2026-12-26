"use strict";

const { CONFIG, MSG } = require("../config");
const { Utils } = require("../utils");
const { Storage } = require("../storage");
const { NotionAPI } = require("../api");
const { CredentialVault } = require("../auth");

// 事件总线解耦：security 不再直接 require("../ui")，改由 emit 通知 UI 层订阅响应。
// coordination/event-bus.js 零依赖，不引入新循环。
const { emit } = require("../coordination/event-bus");

const OperationGuard = {
    _getPermissionName: (level) => {
        return CONFIG.PERMISSION_NAMES[level] || `level_${level}`;
    },

    _inferActor: (context = {}) => {
        if (context.actor === "ai" || context.source === "ai-agent-loop" || context.source === "tool") {
            return "ai";
        }
        if (context.actor === "system" || context.source === "system") {
            return "system";
        }
        return "user";
    },

    _inferSource: (context = {}) => {
        return context.source || context.surface || context.origin || "ui";
    },

    _buildGuardSnapshot: (operation, decision, context = {}, extras = {}) => {
        const currentLevel = OperationGuard.getLevel();
        const requiredLevel = OperationGuard.OPERATION_LEVELS[operation];
        return {
            decision,
            permissionLevel: OperationGuard._getPermissionName(currentLevel),
            requiredLevel: requiredLevel === undefined ? "undefined" : OperationGuard._getPermissionName(requiredLevel),
            confirmation: extras.confirmation
                || (OperationGuard.isDangerous(operation) && OperationGuard.requiresConfirm() ? "required" : "not_required"),
        };
    },

    // 获取当前权限级别
    getLevel: () => {
        return Storage.get(CONFIG.STORAGE_KEYS.PERMISSION_LEVEL, CONFIG.DEFAULTS.permissionLevel);
    },

    // 设置权限级别
    setLevel: (level) => {
        if (!Number.isFinite(level) || !Number.isInteger(level) || level < 0 || level > 3) {
            throw new Error(`无效的权限级别: ${level}，应为 0-3 的整数`);
        }
        Storage.set(CONFIG.STORAGE_KEYS.PERMISSION_LEVEL, level);
    },

    // 是否需要确认
    requiresConfirm: () => {
        return Storage.get(CONFIG.STORAGE_KEYS.REQUIRE_CONFIRM, CONFIG.DEFAULTS.requireConfirm);
    },

    // v3.14.6 (XN-06/S-05): guard.denied 统一构造器 —— 6 处手写形态归一(actor/source/status 不再漂移);
    // phase: precheck(canExecute 非阻塞闸门) | execute(execute 内权限拒绝) | cancelled(确认取消);
    // 语义: denied 顶 status="denied"(非 failed); 确认取消独立事件 guard.cancelled
    auditDenied: (operation, context = {}, options = {}) => {
        const { phase = "precheck", reason = "", force = false } = options;
        const startedAt = Date.now();
        const isCancelled = phase === "cancelled";
        const actor = OperationGuard._inferActor(context);
        const source = OperationGuard._inferSource(context);
        const risk = OperationGuard._getPermissionName(OperationGuard.OPERATION_LEVELS[operation]) || "unknown";
        return OperationLog.add({
            audit_event: isCancelled ? "guard.cancelled" : "guard.denied",
            actor,
            source,
            guard: OperationGuard._buildGuardSnapshot(operation, "deny", context),
            operation: {
                name: operation,
                risk,
                trigger: context.trigger || "user_requested_write",
            },
            target: OperationLog.buildTarget(context),
            payload: OperationLog.buildPayload(context),
            result: {
                status: isCancelled ? "cancelled" : "denied",
                reason: reason || (isCancelled ? "user_cancelled_confirmation" : "权限不足"),
            },
            redaction: OperationLog.collectRedactionHints(context),
            operationName: operation,
            context: { ...context, phase },
            status: isCancelled ? "cancelled" : "denied",
            error: reason || (isCancelled ? "操作已取消" : "权限不足"),
            startTime: startedAt,
            endTime: Date.now(),
        }, { force });
    },

    // 操作所需的最低权限级别
    OPERATION_LEVELS: {
        // 只读操作
        search: 0,
        fetchPage: 0,
        fetchBlocks: 0,
        fetchDatabase: 0,
        queryDatabase: 0,
        getUsers: 0,
        getSelf: 0,
        getUser: 0,
        // 标准操作
        createDatabasePage: 1,
        updatePage: 1,
        updateBlock: 1,
        appendBlocks: 1,
        updatePageMarkdown: 1,
        updateDatabase: 1,
        // 高级操作
        movePage: 2,
        duplicatePage: 2,
        createDatabase: 2,
        replacePageMarkdown: 2,
        deletePage: 2,
        restorePage: 2,
        createComment: 1,
        agentTask: 2,
        // v3.14.7 (REV-03 UI-07): Obsidian 写入登记——此前裸调点(events.js/generic-ui.js 等)绕过 OperationGuard, 权限 0 只读
        // 级仍可写零审计。登记后 writeNote/writeImage 统一经 canExecute 闸门 + auditDenied。
        "obsidian.writeNote": 1,
        "obsidian.writeImage": 1,
        // v3.16.0: 发布当前页到 linux.do（Discourse POST /posts.json，需站点登录态；
        // 401/403/422 由 LinuxDoAPI.postJson 转为可行动错误，服务端为最终校验）
        "linuxdo.publish": 1,
        // 20260914: 浏览器书签整理写回(移动优先零删除; 可逆 move, 不入 DANGEROUS)
        "bookmarks.organize": 2,
        // 多端同步(F-SYNC-05, HIGH-1 共识: 必须 P0 静态注册,接线在后)
        "sync.state.pull": 0,      // 只读拉取 payload
        "sync.state.push": 1,      // 推送本地状态(写介质)
        "sync.medium.provision": 2, // 创建同步库(复用 createDatabase 语义)
        "sync.medium.reset": 3,    // 重置远程同步库(跨设备不可逆)
    },

    // 危险操作列表（需要额外确认；F-11: replacePageMarkdown 整页覆写纳入危险操作）
    DANGEROUS_OPERATIONS: ["deletePage", "replacePageMarkdown", "sync.medium.reset"],

    // 检查是否有权限执行操作（F-21: hasOwnProperty 隔离原型链属性）
    canExecute: (operation) => {
        const currentLevel = OperationGuard.getLevel();
        if (!Object.prototype.hasOwnProperty.call(OperationGuard.OPERATION_LEVELS, operation)) {
            console.warn(`[LD-Notion] OperationGuard: 操作 "${operation}" 未定义权限级别，默认拒绝`);
            return false;
        }
        return currentLevel >= OperationGuard.OPERATION_LEVELS[operation];
    },

    // 检查是否为危险操作
    isDangerous: (operation) => {
        return OperationGuard.DANGEROUS_OPERATIONS.includes(operation);
    },

    // F-21: 供非 execute 写路径（如 _ensureDatabaseProperties）补齐成功审计
    auditSuccess: (operation, context = {}) => {
        OperationLog.add({ audit_event: OperationLog.inferAuditEvent(operation, "success"), actor: OperationGuard._inferActor(context), source: OperationGuard._inferSource(context), operationName: operation, status: "success", context });
    },

    // 执行受保护的操作
    execute: async (operation, executor, context = {}) => {
        const actor = OperationGuard._inferActor(context);
        const source = OperationGuard._inferSource(context);
        const requiredLevelForOp = Object.prototype.hasOwnProperty.call(OperationGuard.OPERATION_LEVELS, operation)
            ? OperationGuard.OPERATION_LEVELS[operation]
            : undefined;
        const startedAt = Date.now();

        // 检查权限
        // qwen P1 共识: 权限判定与执行之间存在确认对话框 await(可长达数十秒),
        // 权限级别存于跨 tab GM 存储, 期间可能被下调 → 执行前必须复查(TOCTOU)。
        const buildDenial = () => {
            const requiredName = CONFIG.PERMISSION_NAMES[requiredLevelForOp];
            const denialReason = requiredLevelForOp === undefined
                ? `未定义权限级别: ${operation}`
                : `权限不足：需要"${requiredName}"及以上权限才能执行此操作。可在主面板「权限控制」中调整权限级别。`;
            OperationGuard.auditDenied(operation, context, { phase: "execute", reason: denialReason });
            const err = new Error(denialReason);
            err.isPermissionDenied = true;
            return err;
        };
        if (!OperationGuard.canExecute(operation)) {
            throw buildDenial();
        }
        const skipSystemConfirm = actor === "system" && context.nonInteractive === true && context.requireConfirm !== true;
        if (!skipSystemConfirm && ((OperationGuard.isDangerous(operation) && OperationGuard.requiresConfirm()) || context.requireConfirm === true)) {
            const isPermanent = false; // deleteBlock 已从危险操作登记移除(F-UI-20)
            const dangerous = OperationGuard.isDangerous(operation);
            const confirmed = await ConfirmationDialog.show({
                title: isPermanent ? "⚠️ 永久删除确认" : (dangerous ? "危险操作确认" : "操作确认"),
                message: isPermanent
                    ? `您即将永久删除块，此操作无法撤销！`
                    : (dangerous ? `您即将执行危险操作: ${operation}` : `您即将执行操作: ${operation}`),
                itemName: context.itemName || "未知项目",
                countdown: isPermanent ? 8 : 5, // 永久删除需要更长倒计时
                requireNameInput: true,
            });

            if (!confirmed) {
                // v3.14.6 (S-05/XN-06): 确认取消独立事件 guard.cancelled + status=cancelled
                OperationGuard.auditDenied(operation, context, { phase: "cancelled", reason: "user_cancelled_confirmation" });
                throw new Error("操作已取消");
            }

            // 确认期间权限可能被下调(跨 tab 设置同步) — 执行前复查
            if (!OperationGuard.canExecute(operation)) {
                throw buildDenial();
            }
        }

        OperationLog.add({
            audit_event: "guard.decision",
            actor,
            source,
            guard: OperationGuard._buildGuardSnapshot(operation, "allow", context),
            operation: {
                name: operation,
                risk: OperationGuard._getPermissionName(requiredLevelForOp),
                trigger: context.trigger || "user_requested_write",
            },
            target: OperationLog.buildTarget(context),
            payload: OperationLog.buildPayload(context),
            result: {
                status: "allow",
            },
            redaction: OperationLog.collectRedactionHints(context),
            operationName: operation,
            context,
            status: "success",
            startTime: startedAt,
            endTime: Date.now(),
        });

        // 记录操作开始
        const logEntry = {
            operationName: operation,
            context,
            startTime: startedAt,
            status: "pending",
        };

        try {
            const result = await executor();
            logEntry.status = "success";
            logEntry.endTime = Date.now();

            // 记录日志
            // P4 收敛(c10): 审计写入失败不得把已成功的写操作判为失败
            // (否则调用方收到错误且跳过下方撤销注册)
            try {
                OperationLog.add({
                    audit_event: OperationLog.inferAuditEvent(operation, "success"),
                    actor,
                    source,
                    guard: OperationGuard._buildGuardSnapshot(operation, "allow", context),
                    operation: {
                        name: operation,
                        risk: OperationGuard._getPermissionName(requiredLevelForOp),
                        trigger: context.trigger || "user_requested_write",
                    },
                    target: OperationLog.buildTarget(context),
                    payload: OperationLog.buildPayload(context),
                    result: {
                        status: "success",
                    },
                    redaction: OperationLog.collectRedactionHints(context),
                    ...logEntry,
                });
            } catch (auditError) {
                console.warn("[LD-Notion] 操作审计写入失败(写操作已成功):", auditError);
            }

            if (!skipSystemConfirm && OperationGuard.isDangerous(operation)) {
                if (operation === "deletePage") {
                    // deletePage 使用软删除（归档），可以恢复
                    // 撤销执行时经 Guard 复查(安全审计 hy3 LOW): 删除与撤销之间
                    // 权限若被下调, restorePage(level 2)仍须过闸, 禁止裸调绕过
                    UndoManager.register({
                        operation,
                        undoAction: () => OperationGuard.execute(
                            "restorePage",
                            () => NotionAPI.restorePage(context.pageId, context.apiKey),
                            { ...context, trigger: "user_undo" }
                        ),
                        description: `恢复页面: ${context.itemName || context.pageId}`,
                    });
                }
            }

            return result;
        } catch (error) {
            logEntry.status = "failed";
            logEntry.error = error.message;
            logEntry.endTime = Date.now();
            // P4 收敛(c10): 审计写入失败(配额/存储异常)不得掩盖原始业务错误 ——
            // 否则调用方收到审计错误, 错误分类与重试逻辑全部错位
            try {
                OperationLog.add({
                    audit_event: OperationLog.inferAuditEvent(operation, "failed"),
                    actor,
                    source,
                    guard: OperationGuard._buildGuardSnapshot(operation, "allow", context),
                    operation: {
                        name: operation,
                        risk: OperationGuard._getPermissionName(requiredLevelForOp),
                        trigger: context.trigger || "user_requested_write",
                    },
                    target: OperationLog.buildTarget(context),
                    payload: OperationLog.buildPayload(context),
                    result: {
                        status: "failed",
                        reason: error.message,
                    },
                    redaction: OperationLog.collectRedactionHints(context),
                    ...logEntry,
                });
                if (error && typeof error === "object") error._auditedByGuard = true;
            } catch (logError) {
                console.warn("[LD-Notion] 失败路径审计写入失败:", logError);
            }
            throw error;
        }
    },
};

const OperationLog = {
    AUDIT_EVENT_BY_OPERATION: Object.freeze({
        createDatabasePage: "write.page.created",
        createComment: "write.page.created",
        appendBlocks: "write.block.inserted",
        updateBlock: "write.block.inserted",
        updatePage: "write.property.updated",
        updatePageMarkdown: "write.property.updated",
        updateDatabase: "write.property.updated",
        createDatabase: "write.page.created",
        movePage: "write.property.updated",
        duplicatePage: "write.page.created",
        replacePageMarkdown: "write.block.inserted",
        deletePage: "page.archived",
        restorePage: "page.restored",
        undo: "write.property.updated",
        // 多端同步(HIGH-2/M-3 共识): 无映射则 inferAuditEvent 回退 import.*,语义错位
        "sync.state.pull": "sync.state.pulled",
        "sync.state.push": "sync.state.pushed",
        "sync.medium.provision": "sync.medium.provisioned",
        "sync.medium.reset": "sync.medium.reset",
        // v3.16.0: 发帖审计事件（失败回退 import.failed 会误导为导入失败）
        "linuxdo.publish": "linuxdo.post.published",
        // IMP-M18: 补齐已登记操作与账本对齐的审计事件映射，避免回退为 import.completed/failed
        "obsidian.writeNote": "obsidian.note.written",
        "obsidian.writeImage": "obsidian.image.written",
        "bookmarks.organize": "bookmarks.organized",
        agentTask: "ai.agent.executed",
        "ledger.align": "ledger.aligned",
    }),

    SENSITIVE_KEY_HINTS: Object.freeze([
        { pattern: /token/i, label: "token" },
        { pattern: /api[_-]?key/i, label: "apiKey" },
        { pattern: /secret/i, label: "clientSecret" },
        { pattern: /refresh/i, label: "refreshToken" },
        { pattern: /passphrase/i, label: "passphrase" },
    ]),

    // 获取是否启用日志
    isEnabled: () => {
        return Storage.get(CONFIG.STORAGE_KEYS.ENABLE_AUDIT_LOG, CONFIG.DEFAULTS.enableAuditLog);
    },

    createEventId: () => {
        const bytes = new Uint8Array(4);
        if (typeof crypto !== "undefined" && crypto.getRandomValues) {
            crypto.getRandomValues(bytes);
        }
        const randomPart = Array.from(bytes, b => b.toString(16).padStart(2, "0")).join("");
        return `evt_${Date.now().toString(36)}_${randomPart}`;
    },

    appendRedaction: (list, label) => {
        if (!label) return;
        if (!list.includes(label)) list.push(label);
    },

    collectRedactionHints: (context = {}) => {
        const redaction = [];
        Object.entries(context || {}).forEach(([key, value]) => {
            if (value == null || value === "") return;
            OperationLog.SENSITIVE_KEY_HINTS.forEach(({ pattern, label }) => {
                if (pattern.test(key)) OperationLog.appendRedaction(redaction, label);
            });
        });
        ["pageId", "databaseId", "blockId", "commentId", "targetId", "parentPageId", "folderId"].forEach((key) => {
            if (context?.[key]) OperationLog.appendRedaction(redaction, "target.id");
        });
        return redaction;
    },

    redactTargetId: (value, redaction = []) => {
        if (!value) return "";
        OperationLog.appendRedaction(redaction, "target.id");
        const normalized = String(value).trim();
        if (normalized.length <= 8) return "<redacted>";
        return `${normalized.slice(0, 4)}…${normalized.slice(-4)}`;
    },

    buildTarget: (context = {}, redaction = OperationLog.collectRedactionHints(context)) => {
        if (context.blockId) {
            return {
                type: "notion_block",
                id: OperationLog.redactTargetId(context.blockId, redaction),
                title: context.itemName || "",
            };
        }
        if (context.pageId || context.parentPageId) {
            return {
                type: "notion_page",
                id: OperationLog.redactTargetId(context.pageId || context.parentPageId, redaction),
                title: context.itemName || "",
            };
        }
        if (context.databaseId) {
            return {
                type: "notion_database",
                id: OperationLog.redactTargetId(context.databaseId, redaction),
                title: context.itemName || "",
            };
        }
        if (context.commentId) {
            return {
                type: "notion_comment",
                id: OperationLog.redactTargetId(context.commentId, redaction),
                title: context.itemName || "",
            };
        }
        // v3.16.0: linux.do 发帖审计目标（标题可含站外正文片段，仅记标题+话题/分类 ID，
        // 正文 raw 永不进审计——buildPayload 仅收摘要长度，避免正文落盘）
        if (context.linuxdoTopicId || context.linuxdoCategory) {
            return {
                type: "linuxdo_post",
                id: context.linuxdoTopicId ? String(context.linuxdoTopicId) : "",
                title: context.itemName || "",
                category: context.linuxdoCategory ? String(context.linuxdoCategory) : "",
            };
        }
        return context.itemName ? { type: "generic", title: context.itemName } : null;
    },

    buildPayload: (context = {}, redaction = OperationLog.collectRedactionHints(context)) => {
        const payload = {};
        if (context.query) payload.query = Utils.truncateText(String(context.query), 120);
        if (context.content) payload.contentPreview = Utils.truncateText(String(context.content), 120);
        if (context.description) payload.description = Utils.truncateText(String(context.description), 120);
        if (context.folderId) payload.folderId = OperationLog.redactTargetId(context.folderId, redaction);
        if (context.targetType) payload.targetType = context.targetType;
        if (context.blockCount != null) payload.blockCount = context.blockCount;
        if (Array.isArray(context.propertyNames)) payload.propertyNames = context.propertyNames.slice(0, 12);
        return Object.keys(payload).length > 0 ? payload : null;
    },

    inferAuditEvent: (operation, status = "success") => {
        const mapped = OperationLog.AUDIT_EVENT_BY_OPERATION[operation];
        if (mapped) return mapped;
        return status === "failed" ? "import.failed" : "import.completed";
    },

    normalizeAuditEntry: (entry = {}) => {
        const context = entry.context || {};
        const redaction = Array.isArray(entry.redaction)
            ? [...entry.redaction]
            : OperationLog.collectRedactionHints(context);
        const operationName = entry.operationName
            || (typeof entry.operation === "string" ? entry.operation : entry.operation?.name || "");
        return {
            audit_event: entry.audit_event || (operationName ? OperationLog.inferAuditEvent(operationName, entry.status) : "operation.logged"),
            event_id: entry.event_id || OperationLog.createEventId(),
            at: entry.at || new Date().toISOString(),
            actor: entry.actor || context.actor || "user",
            source: entry.source || context.source || "ui",
            guard: entry.guard || null,
            operation: typeof entry.operation === "string"
                ? {
                    name: entry.operation,
                    risk: "unknown",
                    trigger: context.trigger || "manual",
                }
                : entry.operation || (operationName ? {
                    name: operationName,
                    risk: "unknown",
                    trigger: context.trigger || "manual",
                } : null),
            target: entry.target === undefined ? OperationLog.buildTarget(context, redaction) : entry.target,
            payload: entry.payload === undefined ? OperationLog.buildPayload(context, redaction) : entry.payload,
            result: entry.result || {
                status: entry.status || "success",
                reason: entry.error || "",
            },
            redaction,
            id: entry.id || OperationLog.createEventId(),
            timestamp: entry.timestamp || new Date().toISOString(),
            operationName,
            status: entry.status || entry.result?.status || "success",
            error: entry.error || entry.result?.reason || "",
            context,
            startTime: entry.startTime || Date.now(),
            endTime: entry.endTime || entry.startTime || Date.now(),
        };
    },

    // 敏感字段脱敏：递归脱敏 context/payload 及错误文本，防嵌套对象与自由文本泄露凭据
    redactSensitiveFields: (entry) => {
        if (!entry || typeof entry !== "object") return entry;
        const redacted = { ...entry };
        const sensitiveKeys = (CredentialVault && CredentialVault.REDACT_IN_LOGS)
            ? CredentialVault.REDACT_IN_LOGS
            : new Set();
        const redactString = (value) => (
            CredentialVault && typeof CredentialVault.redactText === "function"
                ? CredentialVault.redactText(value)
                : String(value)
        );
        // F-20: 覆盖驼峰敏感键（obsKey/obsApiKey/obsUrl/aiBaseUrl 等）并深脱敏 result/target
        const sensitiveKeyRe = /api[_-]?key|obs(?:api)?key|obs[_-]?key|obs[_-]?url|ai[_-]?base[_-]?url|token|secret|passphrase|password|authorization|cookie|oauth[_-]?state/i;
        const redactValue = (val, depth = 0, seen = new WeakSet()) => {
            if (typeof val === "string") return redactString(val);
            if (!val || typeof val !== "object") return val;
            if (depth >= 6 || seen.has(val)) return "[Truncated]";
            seen.add(val);
            if (Array.isArray(val)) {
                return val.map((item) => redactValue(item, depth + 1, seen));
            }
            const out = {};
            for (const key of Object.keys(val)) {
                if (sensitiveKeys.has(key) || sensitiveKeyRe.test(key)) {
                    out[key] = "***REDACTED***";
                } else {
                    out[key] = redactValue(val[key], depth + 1, seen);
                }
            }
            return out;
        };

        // P4 收敛(c10 2/3): 必须深拷贝脱敏避免污染调用方对象（如撤销注册仍需原 context.apiKey）
        redacted.context = redactValue(entry.context || {});
        if (entry.payload && typeof entry.payload === "object") {
            redacted.payload = redactValue(entry.payload);
        }
        if (typeof entry.error === "string" && entry.error) {
            redacted.error = redactString(entry.error);
        }
        if (entry.result && typeof entry.result === "object") {
            redacted.result = redactValue(entry.result);
        }
        if (entry.target && typeof entry.target === "object") {
            redacted.target = redactValue(entry.target);
        }
        return redacted;
    },

    _batchDepth: 0,
    _batchBuffer: [],
    _BATCH_AUTO_FLUSH_SIZE: 20,

    // 获取持久化存储中的日志(不含未刷盘缓冲)
    _readPersisted: () => {
        const data = Storage.get(CONFIG.STORAGE_KEYS.OPERATION_LOG, "[]");
        try {
            const parsed = JSON.parse(data);
            return Array.isArray(parsed) ? parsed : [];
        } catch {
            return [];
        }
    },

    _mergeAndCapLogs: (incoming, existing) => {
        const seenIds = new Set();
        const union = [];
        for (const item of [...incoming, ...existing]) {
            const id = item && item.event_id ? String(item.event_id) : "";
            if (id) {
                if (seenIds.has(id)) continue;
                seenIds.add(id);
            }
            union.push(item);
        }
        if (union.length > CONFIG.API.MAX_LOG_ENTRIES) {
            union.length = CONFIG.API.MAX_LOG_ENTRIES;
        }
        return union;
    },

    // 获取所有日志(损坏存储兜底: JSON 解析成功但非数组时返回 [] ,
    // 否则 add 中 logs.unshift 抛 TypeError → OperationGuard 放行前崩溃, 全盘审计修复)
    getAll: () => {
        const persisted = OperationLog._readPersisted();
        if (OperationLog._batchBuffer.length === 0) {
            return persisted;
        }
        return OperationLog._mergeAndCapLogs(OperationLog._batchBuffer, persisted);
    },

    // 开启批量审计模式（引用计数支持嵌套；消除批量导出循环内逐条 JSON.parse/stringify O(N²)）
    beginBatch: () => {
        OperationLog._batchDepth += 1;
    },

    // 将批内缓存审计条目一次性 rebase 合并落盘并单次广播
    flushBatch: () => {
        if (OperationLog._batchBuffer.length === 0) return;
        const pending = OperationLog._batchBuffer;
        OperationLog._batchBuffer = [];
        try {
            const fresh = OperationLog.getAll();
            const union = OperationLog._mergeAndCapLogs(pending, fresh);
            Storage.set(CONFIG.STORAGE_KEYS.OPERATION_LOG, JSON.stringify(union));
            emit("oplog:changed", OperationLog.projectForBroadcast(union));
        } catch (error) {
            // 落盘异常时恢复未写条目避免审计丢失
            OperationLog._batchBuffer = [...pending, ...OperationLog._batchBuffer];
            throw error;
        }
    },

    // 结束批量审计模式（外层结束时刷盘，try/finally 保障深度复位）
    endBatch: () => {
        if (OperationLog._batchDepth <= 0) {
            OperationLog._batchDepth = 0;
            OperationLog.flushBatch();
            return;
        }
        OperationLog._batchDepth -= 1;
        if (OperationLog._batchDepth === 0) {
            OperationLog.flushBatch();
        }
    },

    // 添加日志条目
    add: (entry, options = {}) => {
        const { force = false } = options;
        const isMandatorySecurityEvent = entry?.audit_event === "guard.denied";
        if (!force && !isMandatorySecurityEvent && !OperationLog.isEnabled()) return;

        // REV-L03 & IMP-H16: 先完成归一化与脱敏；批模式缓存至 _batchBuffer，
        // 强制/安全拒绝事件或满 20 条立即刷盘，消除批量写循环的 O(N²) 存储抖动。
        const logEntry = OperationLog.redactSensitiveFields(OperationLog.normalizeAuditEntry(entry));
        if (OperationLog._batchDepth > 0) {
            OperationLog._batchBuffer.unshift(logEntry);
            if (force || isMandatorySecurityEvent || OperationLog._batchBuffer.length >= OperationLog._BATCH_AUTO_FLUSH_SIZE) {
                OperationLog.flushBatch();
            }
            return logEntry;
        }

        const fresh = OperationLog.getAll();
        const union = OperationLog._mergeAndCapLogs([logEntry], fresh);

        Storage.set(CONFIG.STORAGE_KEYS.OPERATION_LOG, JSON.stringify(union));

        // 触发UI更新（通过事件总线，消除 security→ui 循环依赖）
        // v3.14.6 (XN-07): 广播投影而非全量深拷贝 —— context/payload/error 原文不回传事件总线
        emit("oplog:changed", OperationLog.projectForBroadcast(union));

        return logEntry;
    },

    // v3.14.6 (XN-07): 广播投影 —— 仅安全字段子集(id/timestamp/operationName/actor/source/status/
    // audit_event/result:{status,reason 截断}); UI 渲染走 getAll 全量(已脱敏), 事件总线零敏感载荷
    projectForBroadcast: (logs = []) => {
        return logs.map((entry) => ({
            id: entry.id,
            timestamp: entry.timestamp || entry.at || entry.startTime,
            operationName: entry.operationName || entry.operation?.name || entry.audit_event,
            actor: entry.actor,
            source: entry.source,
            status: entry.result?.status || entry.status,
            audit_event: entry.audit_event,
            result: {
                status: entry.result?.status || entry.status,
                reason: (CredentialVault && typeof CredentialVault.redactText === "function"
                    ? CredentialVault.redactText(String(entry.result?.reason || ""))
                    : String(entry.result?.reason || "")).slice(0, 120),
            },
        }));
    },

    // 清空日志
    clear: () => {
        OperationLog._batchBuffer = [];
        Storage.set(CONFIG.STORAGE_KEYS.OPERATION_LOG, "[]");
        emit("oplog:changed", []);
    },

    // 获取最近N条日志
    getRecent: (count = 10) => {
        return OperationLog.getAll().slice(0, count);
    },

    // 格式化日志条目用于显示
    formatEntry: (entry) => {
        const time = new Date(entry.at || entry.timestamp).toLocaleString("zh-CN");
        const status = entry.result?.status || entry.status;
        const statusIcon = status === "success" || status === "allow"
            ? "✅"
            : (status === "failed" || status === "denied" || status === "cancelled")
                ? "❌"
                : "⏳";
        const duration = entry.endTime ? `${entry.endTime - entry.startTime}ms` : "-";
        return {
            time,
            statusIcon,
            operation: entry.audit_event || entry.operationName || entry.operation?.name || entry.operation,
            status,
            duration,
            error: entry.error || entry.result?.reason,
            context: entry.context,
        };
    },
};

const ConfirmationDialog = {
    dialogElement: null,
    _queue: [],
    _activeResolve: null,

    // 显示确认对话框
    // 支持 onConfirm/confirmText(三模型共识 F-UI-01):确认时调用 onConfirm 回调,
    // 按钮文案用 confirmText(默认「确认」),修复「重新导出/删除模板确认后零执行」瘫痪。
    // v3.14.8: 重入改为队列(不再 resolve(false) 伪取消); close() 会 resolve(false);
    // 名称确认提示用 textContent 展示原文, 比较也用 raw itemName。
    show: (options) => {
        return new Promise((resolve) => {
            if (ConfirmationDialog.dialogElement) {
                ConfirmationDialog._queue.push({ options, resolve });
                return;
            }
            ConfirmationDialog._present(options, resolve);
        });
    },

    _drainQueue: () => {
        if (ConfirmationDialog.dialogElement) return;
        const next = ConfirmationDialog._queue.shift();
        if (!next) return;
        ConfirmationDialog._present(next.options, next.resolve);
    },

    _present: (options, resolve) => {
            const {
                title = "确认操作",
                message = "确定要执行此操作吗？",
                itemName = "",
                countdown = 5,
                requireNameInput = false,
                confirmText = "确认",
                onConfirm = null,
            } = options || {};

            const escapeHtml = Utils.escapeHtml;
            const rawItemName = String(itemName || "");

            // 创建对话框
            const dialog = document.createElement("div");
            // v3.14.7 (REV-16 UI-18): ARIA——role=dialog + aria-modal, 屏幕阅读器可播报
            dialog.className = "ldb-confirm-overlay";
            dialog.setAttribute("role", "dialog");
            dialog.setAttribute("aria-modal", "true");
            dialog.setAttribute("aria-labelledby", "ldb-confirm-title");
            dialog.innerHTML = `
                <div class="ldb-confirm-dialog">
                    <div class="ldb-confirm-header">
                        <span class="ldb-confirm-icon" aria-hidden="true"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3"/><path d="M12 9v4"/><path d="M12 17h.01"/></svg></span>
                        <span class="ldb-confirm-title" id="ldb-confirm-title">${escapeHtml(title)}</span>
                    </div>
                    <div class="ldb-confirm-body">
                        <p class="ldb-confirm-message">${escapeHtml(message)}</p>
                        ${rawItemName ? `<p class="ldb-confirm-item">目标: <strong class="ldb-confirm-item-name"></strong></p>` : ""}
                        ${requireNameInput ? `
                            <div class="ldb-confirm-input-group">
                                <label for="ldb-confirm-name-input">请输入名称确认:</label>
                                <input type="text" class="ldb-confirm-input" id="ldb-confirm-name-input">
                                <div class="ldb-confirm-hint">请输入「<span class="ldb-confirm-hint-name"></span>」以确认操作</div>
                            </div>
                        ` : ""}
                    </div>
                    <div class="ldb-confirm-footer">
                        <div class="ldb-confirm-countdown-bar" id="ldb-confirm-countdown-bar">
                            <div class="ldb-confirm-countdown-fill" id="ldb-confirm-countdown-fill"></div>
                        </div>
                        <button class="ldb-btn ldb-btn-secondary" id="ldb-confirm-cancel">取消</button>
                        <button class="ldb-btn ldb-btn-danger" id="ldb-confirm-ok" disabled>
                            确认 (<span id="ldb-confirm-countdown">${Math.max(0, Math.floor(Number(countdown)) || 0)}</span>)
                        </button>
                    </div>
                </div>
            `;

            // 名称展示走 textContent(保留原文), 避免 escapeHtml 后与 raw 比较产生认知偏差
            const itemNameEl = dialog.querySelector(".ldb-confirm-item-name");
            if (itemNameEl) itemNameEl.textContent = rawItemName;
            const hintNameEl = dialog.querySelector(".ldb-confirm-hint-name");
            if (hintNameEl) hintNameEl.textContent = rawItemName;
            const nameInputEl = dialog.querySelector("#ldb-confirm-name-input");
            if (nameInputEl) nameInputEl.placeholder = rawItemName;

            const focusCtrl = createDialogFocusController(dialog, document);
            document.body.appendChild(dialog);
            const themedRoot = _getThemedRoot();
            const dialogPanel = dialog.querySelector(".ldb-confirm-dialog");
            if (themedRoot && dialogPanel) {
                dialogPanel.setAttribute("data-ldb-theme", themedRoot.getAttribute("data-ldb-theme"));
                if (typeof dialog.setAttribute === "function") dialog.setAttribute("data-ldb-theme", themedRoot.getAttribute("data-ldb-theme"));
            }
            ConfirmationDialog.dialogElement = dialog;
            ConfirmationDialog._activeResolve = resolve;

            const okBtn = dialog.querySelector("#ldb-confirm-ok");
            const cancelBtn = dialog.querySelector("#ldb-confirm-cancel");
            const countdownEl = dialog.querySelector("#ldb-confirm-countdown");
            const nameInput = nameInputEl;

            let remaining = Math.max(0, Math.floor(Number(countdown)) || 0);
            let canConfirm = !requireNameInput;
            let settled = false;
            let timer = null;

            const cleanup = (result) => {
                if (settled) return;
                settled = true;
                if (timer) clearInterval(timer);
                document.removeEventListener("keydown", keydownHandler);
                dialog.remove();
                focusCtrl.restoreFocus();
                if (ConfirmationDialog.dialogElement === dialog) {
                    ConfirmationDialog.dialogElement = null;
                }
                if (ConfirmationDialog._activeResolve === resolve) {
                    ConfirmationDialog._activeResolve = null;
                }
                resolve(result);
                ConfirmationDialog._drainQueue();
            };
            dialog._ldConfirmCleanup = cleanup;

            const finishCountdown = () => {
                if (timer) {
                    clearInterval(timer);
                    timer = null;
                }
                dialog._countdownTimer = null;
                // F-UI-01:按钮文案用 confirmText(默认「确认」)
                if (countdownEl && countdownEl.parentElement) {
                    countdownEl.parentElement.textContent = confirmText;
                }
                if (canConfirm) {
                    okBtn.disabled = false;
                }
            };

            // 倒计时进度条
            const countdownFill = dialog.querySelector("#ldb-confirm-countdown-fill");
            if (countdownFill) {
                if (remaining <= 0) {
                    countdownFill.style.width = "0%";
                    countdownFill.style.transition = "none";
                } else {
                    // 先复位 100% 并强制重排，确保下一帧线性倒计时过渡可靠生效
                    countdownFill.style.transition = "none";
                    countdownFill.style.width = "100%";
                    void countdownFill.offsetWidth;
                    requestAnimationFrame(() => {
                        countdownFill.style.transition = `width ${remaining}s linear`;
                        countdownFill.style.width = "0%";
                    });
                }
            }

            // 倒计时（0 秒立即可确认，避免空等一个 interval tick）
            if (remaining <= 0) {
                finishCountdown();
            } else {
                if (countdownEl) countdownEl.textContent = String(remaining);
                timer = setInterval(() => {
                    remaining--;
                    if (countdownEl) countdownEl.textContent = String(remaining);
                    if (remaining <= 0) {
                        finishCountdown();
                    }
                }, 1000);
                dialog._countdownTimer = timer;
            }

            // 名称输入验证——比较 raw itemName(非 HTML 转义串)
            if (nameInput) {
                nameInput.oninput = (e) => {
                    if (e && e.isTrusted === false) return;
                    canConfirm = nameInput.value.trim() === rawItemName;
                    if (remaining <= 0 && canConfirm) {
                        okBtn.disabled = false;
                    } else {
                        okBtn.disabled = true;
                    }
                };
                nameInput.focus();
            }

            // 取消按钮
            cancelBtn.onclick = () => {
                cleanup(false);
            };

            // 确认按钮（校验 isTrusted 及闭包内的倒计时/名称匹配状态，防止宿主脚本解除 disabled 伪造确认）
            okBtn.onclick = (e) => {
                if (e && e.isTrusted === false) return;
                if (remaining > 0 || !canConfirm || okBtn.disabled) return;
                cleanup(true);
                // F-UI-01:确认后执行调用方回调(重新导出/删除模板等),失败不吞错
                if (typeof onConfirm === "function") {
                    try {
                        onConfirm();
                    } catch (error) {
                        console.error("[LD-Notion] ConfirmationDialog onConfirm 执行失败:", error);
                    }
                }
            };

            // ESC 关闭 + Tab 焦点陷阱（WCAG 2.2 AA 模态对话规范）
            const keydownHandler = (e) => {
                focusCtrl.handleKeydown(e, () => cleanup(false));
            };
            document.addEventListener("keydown", keydownHandler);
            if (!nameInput) cancelBtn.focus();
    },

    // 关闭对话框(外部关闭视为取消, resolve false)
    close: () => {
        const dialog = ConfirmationDialog.dialogElement;
        if (!dialog) return;
        if (typeof dialog._ldConfirmCleanup === "function") {
            dialog._ldConfirmCleanup(false);
            return;
        }
        // 兜底:无 cleanup 句柄时仍清 DOM / timer
        if (dialog._countdownTimer) {
            clearInterval(dialog._countdownTimer);
        }
        dialog.remove();
        ConfirmationDialog.dialogElement = null;
        const resolve = ConfirmationDialog._activeResolve;
        ConfirmationDialog._activeResolve = null;
        if (typeof resolve === "function") resolve(false);
        ConfirmationDialog._drainQueue();
    },
};

const UndoManager = {
    pendingUndo: null,
    toastElement: null,
    timeoutId: null,
    _toastController: null,

    // 注册可撤销的操作
    register: (undoAction) => {
        UndoManager.clear();

        UndoManager.pendingUndo = {
            ...undoAction,
            registeredAt: Date.now(),
        };

        // 显示撤销提示并由 pauseController 统一托管倒计时（悬停/聚焦自动暂停）
        UndoManager.showToast(undoAction.description, () => {
            UndoManager.clear();
        });
    },

    _recordUndoAudit: (description, status, errorMsg) => {
        const entry = {
            audit_event: OperationLog.inferAuditEvent("undo", status),
            actor: "user",
            source: "undo-manager",
            operation: { name: "undo", risk: "standard", trigger: "user_requested_undo" },
            payload: { description: Utils.truncateText(description, 120) },
            result: errorMsg ? { status, reason: errorMsg } : { status },
            redaction: [],
            operationName: "undo",
            context: { description },
            startTime: Date.now(),
            endTime: Date.now(),
            status,
        };
        if (errorMsg) entry.error = errorMsg;
        OperationLog.add(entry);
    },

    // 执行撤销
    execute: async () => {
        const pending = UndoManager.pendingUndo;
        if (!pending) return false;
        UndoManager.pendingUndo = null;
        if (UndoManager._toastController) {
            UndoManager._toastController.cancel();
            UndoManager._toastController = null;
        }
        if (UndoManager.timeoutId) {
            clearTimeout(UndoManager.timeoutId);
            UndoManager.timeoutId = null;
        }

        const description = pending?.description || "";
        try {
            await pending.undoAction();
            if (UndoManager.pendingUndo === null) {
                UndoManager.hideToast();
                UndoManager.clear();
            }
            UndoManager._recordUndoAudit(description, "success");
            return true;
        } catch (error) {
            console.error("[LD-Notion] 撤销失败:", error);
            if (UndoManager.pendingUndo === null) UndoManager.hideToast();
            UndoManager._recordUndoAudit(description, "failed", error.message);
            return false;
        }
    },

    // 清除待撤销操作
    clear: () => {
        if (UndoManager._toastController) {
            UndoManager._toastController.cancel();
            UndoManager._toastController = null;
        }
        if (UndoManager.timeoutId) {
            clearTimeout(UndoManager.timeoutId);
            UndoManager.timeoutId = null;
        }
        UndoManager.pendingUndo = null;
        UndoManager.hideToast();
    },

    // 显示撤销提示 toast（M4: 补齐 role/aria-live/主题同步/悬停暂停）
    showToast: (message, onTimeout = null) => {
        UndoManager.hideToast();

        const toast = document.createElement("div");
        toast.className = "ldb-undo-toast";
        if (typeof toast.setAttribute === "function") {
            toast.setAttribute("role", "status");
            toast.setAttribute("aria-live", "polite");
            toast.setAttribute("aria-atomic", "true");
            const themedRoot = _getThemedRoot();
            if (themedRoot) toast.setAttribute("data-ldb-theme", themedRoot.getAttribute("data-ldb-theme"));
        }
        const escapedMsg = Utils.escapeHtml(message);
        toast.innerHTML = `
            <span class="ldb-undo-message">${escapedMsg}</span>
            <button class="ldb-undo-btn" id="ldb-undo-action">撤销</button>
            <div class="ldb-undo-progress">
                <div class="ldb-undo-progress-bar"></div>
            </div>
        `;

        document.body.appendChild(toast);
        UndoManager.toastElement = toast;
        if (UndoManager._toastController) {
            UndoManager._toastController.cancel();
        }
        UndoManager._toastController = attachToastPauseController(toast, {
            durationMs: CONFIG.API.UNDO_TIMEOUT,
            onTimeout,
        });
        UndoManager.timeoutId = UndoManager._toastController.getTimerId();

        // 绑定撤销按钮（通过事件总线通知 UI，消除 security→ui 循环依赖）
        const undoActionBtn = toast.querySelector("#ldb-undo-action");
        undoActionBtn.onclick = async (e) => {
            if (e && e.isTrusted === false) return;
            const btn = e?.currentTarget || undoActionBtn;
            // P4 收敛(c10 2/3 共识 dsf+glm): execute 先摘 pendingUndo 再 await ——
            // 在途重入会因 pendingUndo=null 返回 false 并误报「撤销失败」
            if (btn && btn.disabled) return;
            if (btn) btn.disabled = true;
            try {
                const success = await UndoManager.execute();
                if (success) {
                    emit("notify", { message: "撤销成功", type: "success" });
                } else {
                    emit("notify", { message: "撤销失败，请手动检查 Notion 中的变更", type: "error" });
                }
            } finally {
                if (btn) btn.disabled = false;
            }
        };

        // 动画显示
        requestAnimationFrame(() => {
            toast.classList.add("visible");
        });
    },

    // 隐藏撤销提示
    hideToast: () => {
        // qwen P1 共识: 单例 _hideTimeout 会被下一次 hideToast 清除, 使前一个 toast
        // 的移除定时器永久丢失而滞留 DOM — 定时器改为按 toast 元素存放。
        const toast = UndoManager.toastElement;
        if (!toast) return;
        if (toast._hideTimer) clearTimeout(toast._hideTimer);
        toast.classList.remove("visible");
        toast._hideTimer = setTimeout(() => {
            toast.remove();
            if (UndoManager.toastElement === toast) {
                UndoManager.toastElement = null;
            }
        }, 300);
    },

    // 检查是否有待撤销操作
    hasPending: () => {
        return UndoManager.pendingUndo !== null;
    },

    // 获取剩余撤销时间
    getRemainingTime: () => {
        if (!UndoManager.pendingUndo) return 0;
        if (UndoManager._toastController) {
            return UndoManager._toastController.getRemainingTime();
        }
        const elapsed = Date.now() - UndoManager.pendingUndo.registeredAt;
        return Math.max(0, CONFIG.API.UNDO_TIMEOUT - elapsed);
    },
};

const { createDialogFocusController, attachToastPauseController } = require("./ui-a11y-helpers");
const _getThemedRoot = () => document.querySelector("[data-ldb-theme]");

const { BatchTrace } = require("./BatchTrace");

// 无循环依赖注入：向 NotionAPI 提供 OperationGuard 访问器，使 _ensureDatabaseProperties 始终受权限守卫保护
if (NotionAPI && typeof NotionAPI === "object") {
    NotionAPI._operationGuardAccessor = () => OperationGuard;
}

module.exports = { OperationGuard, OperationLog, ConfirmationDialog, UndoManager, BatchTrace };
