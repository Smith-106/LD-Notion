"use strict";

// guarded-write.js — 统一受守卫写操作封装（归属 security 层，消除 export → ai 跨层耦合）。
const { OperationGuard } = require("./index");

const GuardedWrite = {

    _activeContextStack: [],

    withActorContext: async (actorContext, fn) => {
        if (!actorContext || typeof actorContext !== "object") {
            return await fn();
        }
        GuardedWrite._activeContextStack.push(actorContext);
        try {
            return await fn();
        } finally {
            const idx = GuardedWrite._activeContextStack.lastIndexOf(actorContext);
            if (idx !== -1) {
                GuardedWrite._activeContextStack.splice(idx, 1);
            }
        }
    },

    _resolveGuardApiKey: (settingsOrApiKey, fallbackApiKey) => {
        if (typeof settingsOrApiKey === "string" && settingsOrApiKey) {
            return settingsOrApiKey;
        }
        if (settingsOrApiKey?.notionApiKey) {
            return settingsOrApiKey.notionApiKey;
        }
        if (settingsOrApiKey?.apiKey) {
            return settingsOrApiKey.apiKey;
        }
        return fallbackApiKey;
    },

    _buildGuardContext: (context = {}, settingsOrApiKey) => {
        const active = GuardedWrite._activeContextStack.length > 0
            ? GuardedWrite._activeContextStack[GuardedWrite._activeContextStack.length - 1]
            : null;
        // F-21: 异步并发跨 actor 隔离 —— 显式声明了不同 actor（如 user/system 并发撞上 AI 调用栈）时不继承栈顶上下文
        const canInheritActive = !!(active && (!context.actor || !active.actor || context.actor === active.actor));
        const guardContext = canInheritActive ? { ...active, ...context } : { ...context };
        const apiKey = GuardedWrite._resolveGuardApiKey(settingsOrApiKey, guardContext.apiKey);
        if (apiKey) {
            guardContext.apiKey = apiKey;
        }
        if (!guardContext.itemName && guardContext.pageId) {
            guardContext.itemName = guardContext.pageId;
        }
        return guardContext;
    },

    _executeGuardedWrite: async (operation, executor, context = {}, settingsOrApiKey) => {
        return await OperationGuard.execute(
            operation,
            executor,
            GuardedWrite._buildGuardContext(context, settingsOrApiKey)
        );
    },

    _executeGuardedPageWrite: async (operation, target, executor, settingsOrApiKey, context = {}) => {
        const pageId = context.pageId || target?.id || "";
        const itemName = context.itemName || target?.name || target?.id || pageId || "未知页面";
        return await GuardedWrite._executeGuardedWrite(
            operation,
            executor,
            { ...context, itemName, pageId },
            settingsOrApiKey
        );
    },

    _executeGuardedDatabaseWrite: async (operation, databaseId, executor, settingsOrApiKey, context = {}) => {
        return await GuardedWrite._executeGuardedWrite(
            operation,
            executor,
            {
                ...context,
                itemName: context.itemName || databaseId,
                databaseId: context.databaseId || databaseId,
            },
            settingsOrApiKey
        );
    },
};

module.exports = { GuardedWrite };
