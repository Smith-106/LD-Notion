"use strict";

// src/workspace/index.js — 工作区无头领域层唯一公开入口（Strict Public Facade，共 5 个深度导出）。
// 跨层调用方（src/ui/*、测试等）仅允许导入本文件，禁止深导内部实现子文件（由 ARCH-02 静态护栏锁定）。

const synthesis = require("./synthesis");
const syncModel = require("./sync-model");
const reconciler = require("./reconciler");
const publisher = require("./publisher");
const { createDefaultWorkspacePorts } = require("./ports");

function resolvePorts(options) {
    if (options?.ports) {
        const hasAll = options.ports.notion && options.ports.ai && options.ports.ledger;
        return hasAll ? options.ports : createDefaultWorkspacePorts(options.ports);
    }
    return createDefaultWorkspacePorts();
}

/**
 * 1) 同步纯产物合成入口（0 I/O，0 副作用）
 * @param {"insight"|"collaboration"|"candidate"|"sync-center"} kind
 * @param {object} [input]
 */
function buildWorkspaceArtifact(kind, input = {}) {
    if (kind === "insight") {
        const markdown = synthesis.buildWorkspaceInsightMarkdown(input.model, {
            aiSummary: input.aiSummary || "",
            getViewPct: input.getViewPct,
            buildFallbackSummary: input.buildFallbackSummary,
        });
        return { markdown };
    }

    if (kind === "collaboration") {
        const pkg = input.collabPackage || synthesis.buildWorkspaceCollaborationPackage(
            input.model,
            input.syncModel,
            {
                insightSummary: input.insightSummary || "",
                insightMarkdown: input.insightMarkdown || "",
                updatedAt: input.updatedAt,
                getViewPct: input.getViewPct,
                buildFallbackSummary: input.buildFallbackSummary,
                buildInsightMarkdown: input.buildInsightMarkdown,
            }
        );
        return input.includeMarkdown
            ? { package: pkg, markdown: synthesis.buildWorkspaceCollaborationPackageMarkdown(pkg) }
            : { package: pkg };
    }

    if (kind === "candidate") {
        const include = new Set(Array.isArray(input.include) ? input.include : []);
        const actionLabel = synthesis.buildCandidateActionLabel(
            input.action !== undefined ? input.action : input.aiDraft?.recommendedAction
        );
        const workflowFn = input.hooks?.buildWorkflow || synthesis.buildCandidateWorkflow;
        const workflow = workflowFn(input.candidate, input.aiDraft || null);
        const reuseWorkflow = () => workflow;
        const result = {
            actionLabel,
            workflow,
            title: synthesis.buildCandidateTitle(input.candidate, input.index || 0, input.aiDraft || null),
        };
        if (include.has("prompt")) {
            const ports = input.ports?.ai ? input.ports : (input.isolateContent ? null : createDefaultWorkspacePorts());
            const isolateFn = input.isolateContent || ports?.ai?.isolateContent;
            result.prompt = synthesis.buildCandidateAIPrompt(input.candidate, isolateFn);
        }
        if (include.has("markdown")) {
            result.markdown = synthesis.buildCandidateMarkdown(input.candidate, input.savedAt, input.aiDraft || null, reuseWorkflow);
        }
        if (include.has("schema")) {
            result.schemaDefinition = synthesis.getCandidateSchemaDefinition();
        }
        if (include.has("properties")) {
            const ports = input.ports?.notion ? input.ports : createDefaultWorkspacePorts();
            result.properties = synthesis.buildCandidateDatabaseProperties(
                input.database,
                input.titlePropertyName,
                input.candidate,
                input.candidateTitle || result.title,
                input.aiDraft || null,
                reuseWorkflow,
                ports?.notion?.validateExternalUrl
            );
        }
        return result;
    }

    if (kind === "sync-center") {
        if (input.format) {
            const out = {};
            if (input.format.dateTime) out.dateTime = syncModel.formatSyncDateTime(...input.format.dateTime);
            if (input.format.watermark) out.watermark = syncModel.formatSyncWatermarkLabel(...input.format.watermark);
            if (Object.prototype.hasOwnProperty.call(input.format, "outcome")) {
                out.outcomeMeta = syncModel.getSyncOutcomeMeta(input.format.outcome);
            }
            if (input.format.stats) out.statsText = syncModel.buildSyncStatsText(...input.format.stats);
            return out;
        }
        const ports = resolvePorts(input);
        return syncModel.buildUnifiedSyncModel(input, ports.ledger);
    }

    throw new Error(`Unsupported workspace artifact kind: ${kind}`);
}

/**
 * 2) 异步只读 AI 增强入口（Prompt Injection 第①层隔离 + 第④层 Schema 校验）
 * @param {"insight"|"candidate-draft"} kind
 * @param {object} input
 * @param {object} [options]
 */
async function generateWorkspaceAI(kind, input = {}, options = {}) {
    const ports = resolvePorts(options);
    const settings = options.settings !== undefined ? options.settings : ports.ai.getSettings();

    if (kind === "insight") {
        return synthesis.generateInsightAI(input.model, settings, ports.ai, {
            buildInsightMarkdown: options.hooks?.buildInsightMarkdown,
            getViewPct: options.hooks?.getViewPct,
            buildFallbackSummary: options.hooks?.buildFallbackSummary,
        });
    }

    if (kind === "candidate-draft") {
        return synthesis.generateCandidateAIDraft(input.candidate, settings, ports.ai, options.hooks || {});
    }

    throw new Error(`Unsupported workspace AI kind: ${kind}`);
}

/**
 * 3) 异步受守卫 Notion 持久化入口（统一 Page/DB 写入、Schema 补齐、AbortSignal 与 isAuthTerminal fail-fast）
 * @param {object} request
 * @param {object} [context]
 */
async function publishWorkspaceToNotion(request, context = {}) {
    const ports = resolvePorts(context);
    return publisher.publishWorkspaceToNotion(request, context, ports);
}

/**
 * 4) 同步工作区导出账本对账回填入口（DedupStore batch 原子纪律 + URL 归一化）
 * @param {Array} records
 * @param {Array} localBookmarks
 * @param {object} [options]
 */
function reconcileWorkspaceExports(records = [], localBookmarks = [], options = {}) {
    const ports = resolvePorts(options);
    return reconciler.reconcileWorkspaceExports(records, localBookmarks, options, ports.ledger);
}

module.exports = {
    buildWorkspaceArtifact,
    generateWorkspaceAI,
    publishWorkspaceToNotion,
    reconcileWorkspaceExports,
    createDefaultWorkspacePorts,
};
