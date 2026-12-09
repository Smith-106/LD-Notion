"use strict";

// src/workspace/publisher.js — 工作区受守卫 Notion 发布管线。
// 统一收敛协作包、洞察报告与跨源关联候选 3 路 Notion 写入，
// 强制所有写操作经由 notionPort 受守卫方法（含显式 actor:"user" 审计上下文），
// 从结构上杜绝绕过 OperationGuard 裸调 NotionAPI。

const synthesis = require("./synthesis");

const DEFAULT_EXPORT_TARGET_TYPES = Object.freeze({
    DATABASE: "database",
    PAGE: "page",
});
const DEFAULT_NO_NOTION_KEY_MSG = "请先配置 Notion 认证（OAuth 授权或手动 Token）。";

const USER_SURFACE_META = Object.freeze({
    actor: "user",
    source: "ui",
    surface: "workspace-visualization",
    trigger: "user_requested_write",
});

function findTitlePropertyName(database) {
    return Object.entries(database?.properties || {}).find(([_, prop]) => prop?.type === "title")?.[0] || null;
}

function resolveAuthAndTarget(context, notionPort) {
    const apiKey = context.apiKey != null
        ? String(context.apiKey)
        : notionPort.getAccessToken(context.liveApiKeyInput || "");
    if (!apiKey) {
        throw new Error(notionPort.noNotionKeyMessage || DEFAULT_NO_NOTION_KEY_MSG);
    }

    const exportState = context.exportState || notionPort.getExportTarget();
    if (!exportState?.targetId) {
        throw new Error("请先配置导出目标（数据库或父页面）。");
    }
    return { apiKey, exportState };
}

async function ensureCandidateDatabaseSchema(databaseId, apiKey, database, notionPort, hooks = {}) {
    const currentDatabase = database || await notionPort.fetchDatabase(databaseId, apiKey);
    const existingProps = currentDatabase?.properties || {};
    const requiredProperties = typeof hooks.getSchemaDefinition === "function"
        ? hooks.getSchemaDefinition()
        : synthesis.getCandidateSchemaDefinition();
    const propsToAdd = {};
    const typeConflicts = [];

    for (const [name, { typeName, schema }] of Object.entries(requiredProperties)) {
        const existingProp = existingProps[name];
        if (!existingProp) {
            propsToAdd[name] = schema;
            continue;
        }
        if (existingProp.type !== typeName) {
            typeConflicts.push({ name, expected: typeName, actual: existingProp.type });
        }
    }

    if (typeConflicts.length > 0) {
        const detail = typeConflicts
            .map((item) => `「${item.name}」期望 ${item.expected}，当前为 ${item.actual}`)
            .join("；");
        throw new Error(`统一候选目标数据库属性类型不匹配：${detail}`);
    }

    if (Object.keys(propsToAdd).length === 0) {
        return currentDatabase;
    }

    await notionPort.updateDatabaseGuarded(databaseId, propsToAdd, apiKey, {
        itemName: "统一候选 schema",
        databaseId,
        ...USER_SURFACE_META,
        propertyNames: Object.keys(propsToAdd),
    });

    return {
        ...currentDatabase,
        properties: {
            ...existingProps,
            ...Object.fromEntries(
                Object.entries(requiredProperties)
                    .filter(([name]) => propsToAdd[name])
                    .map(([name, { typeName, schema }]) => ([
                        name,
                        { type: typeName, ...schema },
                    ]))
            ),
        },
    };
}

async function writeTargetDocument(docSpec, exportState, apiKey, notionPort) {
    const contentBlocks = notionPort.textToBlocks(docSpec.markdown);
    let page = null;

    const targetTypes = notionPort.exportTargetTypes || DEFAULT_EXPORT_TARGET_TYPES;
    if (exportState.targetType === targetTypes.PAGE) {
        const parentPageId = exportState.parentPageId;
        page = await notionPort.createChildPageGuarded(
            parentPageId,
            docSpec.title,
            contentBlocks,
            apiKey,
            {
                itemName: docSpec.title,
                pageId: parentPageId,
                ...USER_SURFACE_META,
            }
        );
    } else {
        const databaseId = exportState.databaseId;
        const database = docSpec.database || await notionPort.fetchDatabase(databaseId, apiKey);
        const titlePropertyName = docSpec.titlePropertyName || findTitlePropertyName(database);
        if (!titlePropertyName) {
            throw new Error(docSpec.missingTitleError || "当前目标数据库缺少标题属性，无法保存文档。");
        }
        const properties = typeof docSpec.buildProperties === "function"
            ? docSpec.buildProperties(database, titlePropertyName)
            : {
                [titlePropertyName]: {
                    title: [{ text: { content: docSpec.title } }],
                },
            };
        page = await notionPort.createDatabasePageGuarded(
            databaseId,
            properties,
            contentBlocks,
            apiKey,
            {
                itemName: docSpec.title,
                databaseId,
                ...USER_SURFACE_META,
            }
        );
    }

    const pageId = notionPort.extractNotionId(page?.id);
    return { pageId, page };
}

async function publishSingleDocument(request, context, notionPort) {
    const { model, updatedAt } = request;
    if (!model?.scannedAt) {
        throw new Error("请先刷新工作区视图。");
    }
    const { apiKey, exportState } = resolveAuthAndTarget(context, notionPort);
    const isCollab = request.kind === "collaboration-package";
    const stamp = updatedAt || Date.now();
    const formattedTime = new Date(stamp).toLocaleString("zh-CN", { hour12: false });
    const title = isCollab ? `工作区协作包 ${formattedTime}` : `工作区洞察报告 ${formattedTime}`;
    const missingTitleError = isCollab
        ? "当前目标数据库缺少标题属性，无法保存协作包。"
        : "当前目标数据库缺少标题属性，无法保存报告。";

    const collabPackage = isCollab
        ? (request.collabPackage || synthesis.buildWorkspaceCollaborationPackage(model, request.syncModel, request))
        : null;
    const markdown = request.markdown
        || (isCollab
            ? synthesis.buildWorkspaceCollaborationPackageMarkdown(collabPackage)
            : synthesis.buildWorkspaceInsightMarkdown(model, request));

    const { pageId } = await writeTargetDocument(
        { title, markdown, missingTitleError },
        exportState,
        apiKey,
        notionPort
    );

    const result = {
        pageId,
        title,
        targetId: exportState.targetId,
        targetType: exportState.targetType,
        markdown,
    };
    if (isCollab) result.collabPackage = collabPackage;
    return result;
}

async function publishConnectionCandidates(request, context, notionPort, aiPort) {
    const { model, savedAt = Date.now() } = request;
    const abortSignal = context.abortSignal;
    const hooks = context.hooks || {};

    if (!model?.scannedAt) {
        throw new Error("请先刷新工作区视图。");
    }
    if (!Array.isArray(model.connectionCandidates) || model.connectionCandidates.length === 0) {
        throw new Error("当前没有可保存的跨源关联候选。");
    }

    const { apiKey, exportState } = resolveAuthAndTarget(context, notionPort);
    const createdPages = [];
    const failedCandidates = [];
    let authAborted = null;
    const aiSettings = context.aiSettings !== undefined ? context.aiSettings : aiPort.getSettings();
    let database = null;
    let titlePropertyName = null;

    const targetTypes = notionPort.exportTargetTypes || DEFAULT_EXPORT_TARGET_TYPES;
    if (exportState.targetType === targetTypes.DATABASE) {
        // F-29: 建表/查库前检查 AbortSignal，面板销毁后不再发起远端 Schema 变更
        if (!abortSignal?.aborted) {
            database = await notionPort.fetchDatabase(exportState.databaseId, apiKey);
            titlePropertyName = findTitlePropertyName(database);
            if (!titlePropertyName) {
                throw new Error("当前目标数据库缺少标题属性，无法保存统一候选。");
            }
            if (!abortSignal?.aborted) {
                database = typeof hooks.ensureDatabaseSchema === "function"
                    ? await hooks.ensureDatabaseSchema(exportState.databaseId, apiKey, database)
                    : await ensureCandidateDatabaseSchema(exportState.databaseId, apiKey, database, notionPort, hooks);
            }
        }
    }

    const buildAIDraft = typeof hooks.buildAIDraft === "function"
        ? hooks.buildAIDraft
        : (candidate, settings) => synthesis.generateCandidateAIDraft(candidate, settings, aiPort, hooks);
    const buildTitle = typeof hooks.buildTitle === "function"
        ? hooks.buildTitle
        : synthesis.buildCandidateTitle;
    const buildMarkdown = typeof hooks.buildMarkdown === "function"
        ? hooks.buildMarkdown
        : synthesis.buildCandidateMarkdown;
    const buildDatabaseProperties = typeof hooks.buildDatabaseProperties === "function"
        ? hooks.buildDatabaseProperties
        : synthesis.buildCandidateDatabaseProperties;

    for (let index = 0; index < model.connectionCandidates.length; index++) {
        // P4 收敛(c15): 面板销毁(_abortController.abort)后不得继续逐条 AI 调用 + Notion 写入
        if (abortSignal?.aborted) break;
        const candidate = model.connectionCandidates[index];
        const aiDraft = await buildAIDraft(candidate, aiSettings);
        // 二次中止守卫：AI 草稿请求期间若面板销毁，取消本次 Notion 写操作
        if (abortSignal?.aborted) break;
        const candidateTitle = buildTitle(candidate, index, aiDraft);
        const markdown = buildMarkdown(candidate, savedAt, aiDraft);

        try {
            const { pageId } = await writeTargetDocument(
                {
                    title: candidateTitle,
                    markdown,
                    database,
                    titlePropertyName,
                    buildProperties: (db, titleProp) => buildDatabaseProperties(
                        db, titleProp, candidate, candidateTitle, aiDraft, undefined, notionPort?.validateExternalUrl
                    ),
                },
                exportState,
                apiKey,
                notionPort
            );
            createdPages.push({
                id: pageId,
                title: candidateTitle,
                markdown,
                candidateKey: candidate?.key || "",
                aiDraft,
            });
        } catch (error) {
            failedCandidates.push({
                title: candidateTitle,
                error: error?.message || String(error),
            });
            // DISC-02 (PAT-SEM-01): 鉴权终态错误立即中止剩余候选，避免浪费后续 AI 与 Notion 请求
            if (error && error.isAuthTerminal) {
                authAborted = error;
                break;
            }
        }
    }

    if (createdPages.length === 0) {
        throw new Error(failedCandidates[0]?.error || "保存统一候选失败。");
    }

    return {
        createdCount: createdPages.length,
        failedCount: failedCandidates.length,
        candidateCount: model.connectionCandidates.length,
        targetId: exportState.targetId,
        targetType: exportState.targetType,
        pageIds: createdPages.map((page) => page.id),
        pages: createdPages,
        failures: failedCandidates,
        ...(authAborted ? { authAborted: authAborted.message || String(authAborted) } : {}),
    };
}

async function publishWorkspaceToNotion(request, context = {}, ports) {
    if (!request || typeof request !== "object") {
        throw new Error("publishWorkspaceToNotion requires a request object with kind");
    }
    if (request.kind === "ensure-candidate-schema") {
        return ensureCandidateDatabaseSchema(
            request.databaseId,
            request.apiKey ?? context.apiKey,
            request.database || null,
            ports.notion,
            context.hooks
        );
    }
    if (request.kind === "insight-report" || request.kind === "collaboration-package") {
        return publishSingleDocument(request, context, ports.notion);
    }
    if (request.kind === "connection-candidates") {
        return publishConnectionCandidates(request, context, ports.notion, ports.ai);
    }
    throw new Error(`Unsupported workspace publish kind: ${request.kind}`);
}

module.exports = {
    ensureCandidateDatabaseSchema,
    writeTargetDocument,
    publishWorkspaceToNotion,
};
