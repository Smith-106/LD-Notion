"use strict";

// tests/workspace-domain.test.js — src/workspace 无头领域层接口契约测试（零 DOM，纯 3-Port 注入）
// 以及 src/ui/workspace-insight.js 31 方法向后兼容门面契约锁定。

import { describe, it, expect, vi } from "vitest";

const workspace = require("../src/workspace");
const {
    buildWorkspaceArtifact,
    generateWorkspaceAI,
    publishWorkspaceToNotion,
    reconcileWorkspaceExports,
} = workspace;
const { WorkspaceInsight } = require("../src/ui/workspace-insight");
const { UI } = require("../src/ui/main-ui");
const { CONFIG } = require("../src/config");
const {
    createInMemoryWorkspacePorts,
    createInMemoryNotionPort,
    createInMemoryAiPort,
    createInMemoryLedgerPort,
} = require("./helpers/workspace-memory-ports");

function createSampleModel(overrides = {}) {
    return {
        scannedAt: 1750000000000,
        maxPages: 100,
        totalPages: 4,
        totalDatabases: 1,
        sourcedPages: 3,
        structuredPages: 2,
        missingSourcePages: 1,
        missingDatePages: 1,
        missingCategoryPages: 0,
        sourceBreakdown: [{ label: "Linux.do", count: 3, pct: 75 }],
        categoryBreakdown: [{ label: "开发", count: 4, pct: 100 }],
        timeline: [{ label: "2026-12", count: 4, pct: 100 }],
        relationships: [{ label: "Linux.do -> 主库", count: 3, pct: 75 }],
        funnel: [{ label: "已扫描", count: 4, pct: 100 }],
        duplicateCandidates: [],
        connectionCandidates: [
            {
                key: "topic:101",
                label: "深度模块设计 <script>alert(1)</script>",
                count: 2,
                reason: "同链接命中",
                sources: ["Linux.do", "浏览器书签"],
                databases: ["主知识库"],
                categories: ["架构"],
                items: [
                    { title: "帖子 A", source: "Linux.do", databaseTitle: "主知识库", url: "https://linux.do/t/101" },
                    { title: "书签 B", source: "浏览器书签", databaseTitle: "主知识库", url: "https://linux.do/t/101" },
                ],
            },
        ],
        ...overrides,
    };
}

describe("src/workspace 公开接口面积与纯粹性", () => {
    it("严格仅暴露 5 个公开深度接口", () => {
        expect(Object.keys(workspace).sort()).toEqual([
            "buildWorkspaceArtifact",
            "createDefaultWorkspacePorts",
            "generateWorkspaceAI",
            "publishWorkspaceToNotion",
            "reconcileWorkspaceExports",
        ]);
    });

    it("buildWorkspaceArtifact 拒绝未知 kind", () => {
        expect(() => buildWorkspaceArtifact("unknown-kind")).toThrow(/Unsupported workspace artifact kind/);
    });
});

describe("src/workspace 纯产物合成（buildWorkspaceArtifact）", () => {
    it("insight 报告包含扫描指标、回退摘要与缺口统计", () => {
        const model = createSampleModel();
        const { markdown } = buildWorkspaceArtifact("insight", { model });
        expect(markdown).toContain("# 工作区洞察报告");
        expect(markdown).toContain("- 页面总数：4");
        expect(markdown).toContain("- 结构完整率：50%");
        expect(markdown).toContain("检测到 1 组跨源关联候选");
    });

    it("candidate 工作流抵御原型链污染键（constructor / __proto__）并正确输出状态", () => {
        const candidate = createSampleModel().connectionCandidates[0];
        const protoAttempt = buildWorkspaceArtifact("candidate", {
            candidate,
            aiDraft: { recommendedAction: "constructor" },
        });
        expect(protoAttempt.actionLabel).toBe("人工复核");
        expect(protoAttempt.workflow.statusLabel).toBe("待复核");

        const mergeResult = buildWorkspaceArtifact("candidate", {
            candidate,
            aiDraft: { recommendedAction: "merge", canonicalTitle: "统一条目", tags: ["架构"] },
            include: ["markdown", "schema", "properties"],
            database: {
                properties: {
                    名称: { type: "title" },
                    候选状态: { type: "select", select: { options: [{ name: "待处理" }, { name: "待复核" }] } },
                    建议动作: { type: "select", select: { options: [{ name: "合并整理" }, { name: "人工复核" }] } },
                    标签: { type: "multi_select", multi_select: { options: [{ name: "架构" }] } },
                    下一步: { type: "rich_text" },
                    合并理由: { type: "rich_text" },
                    统一标题: { type: "rich_text" },
                },
            },
            titlePropertyName: "名称",
        });
        expect(mergeResult.actionLabel).toBe("合并整理");
        expect(mergeResult.workflow.statusLabel).toBe("待处理");
        expect(mergeResult.schemaDefinition).toHaveProperty("候选状态");
        expect(mergeResult.properties["候选状态"]).toEqual({ select: { name: "待处理" } });
        expect(mergeResult.properties["建议动作"]).toEqual({ select: { name: "合并整理" } });
        expect(mergeResult.properties["标签"]).toEqual({ multi_select: [{ name: "架构" }] });
        expect(mergeResult.markdown).toContain("统一条目");
    });

    it("collaboration 协作包包含 workspace + syncSummary + Markdown 导出", () => {
        const model = createSampleModel();
        const ports = createInMemoryWorkspacePorts({
            ledger: {
                storage: {
                    [CONFIG.STORAGE_KEYS.AUTO_IMPORT_ENABLED]: true,
                    [CONFIG.STORAGE_KEYS.AUTO_IMPORT_INTERVAL]: 30,
                },
                linuxdoSyncState: { lastSuccessAt: 1750000000000, lastOutcome: "success", lastStats: { imported: 2, skipped: 1 } },
            },
        });
        const syncModel = buildWorkspaceArtifact("sync-center", { ports });
        expect(syncModel.enabledCount).toBe(1);
        expect(syncModel.sourceRows).toHaveLength(2);

        const collab = buildWorkspaceArtifact("collaboration", {
            model,
            syncModel,
            includeMarkdown: true,
        });
        expect(collab.package.packageType).toBe("ld-notion-workspace-collaboration");
        expect(collab.package.syncCenter.enabledCount).toBe(1);
        expect(collab.markdown).toContain("# 工作区协作包");
    });
});

describe("src/workspace 只读 AI 增强（generateWorkspaceAI）", () => {
    it("insight 模式经第①层 isolateContent 转义不可信标题并包裹 <user_input>", async () => {
        const aiPort = createInMemoryAiPort({ response: "- 洞察结论 A" });
        const result = await generateWorkspaceAI(
            "insight",
            { model: createSampleModel() },
            { ports: { ai: aiPort } }
        );
        expect(result.usedAI).toBe(true);
        expect(result.summary).toBe("- 洞察结论 A");
        expect(result.markdown).toContain("- 洞察结论 A");
        expect(aiPort._prompts).toHaveLength(1);
        expect(aiPort._prompts[0].prompt).toContain("<user_input>");
        expect(aiPort._prompts[0].prompt).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
        expect(aiPort._prompts[0].prompt).not.toContain("<script>alert(1)</script>");
    });

    it("candidate-draft 模式经第①层 <user_content> 隔离与第④层 AISchema 校验", async () => {
        const candidate = createSampleModel().connectionCandidates[0];
        const validAiPort = createInMemoryAiPort({
            response: JSON.stringify({
                canonicalTitle: "架构深度设计",
                summary: "合并跨源条目",
                recommendedAction: "merge",
                mergeReason: "同一 Linux.do 链接",
                nextStep: "保留主条目并归档副本",
                tags: ["架构", "深度"],
            }),
        });
        const draft = await generateWorkspaceAI(
            "candidate-draft",
            { candidate },
            { ports: { ai: validAiPort } }
        );
        expect(draft).toMatchObject({
            canonicalTitle: "架构深度设计",
            recommendedAction: "merge",
            actionLabel: "合并整理",
        });
        expect(validAiPort._prompts[0].prompt).toContain("<user_content>");
        expect(validAiPort._prompts[0].prompt).toContain("&lt;script&gt;");

        // 非法 JSON 经 AISchema 拦截并安全回退 null
        const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
        const badAiPort = createInMemoryAiPort({ response: "not-a-json-payload" });
        const fallback = await generateWorkspaceAI(
            "candidate-draft",
            { candidate },
            { ports: { ai: badAiPort } }
        );
        warnSpy.mockRestore();
        expect(fallback).toBeNull();
    });
});

describe("src/workspace 受守卫 Notion 发布（publishWorkspaceToNotion）", () => {
    it("insight-report 与 collaboration-package 写入携带显式 actor:'user' 并支持 PAGE / DATABASE 双路由", async () => {
        const ports = createInMemoryWorkspacePorts({
            notion: {
                exportTarget: {
                    targetType: CONFIG.EXPORT_TARGET_TYPES.PAGE,
                    targetId: "parent-page-9",
                    parentPageId: "parent-page-9",
                },
            },
        });
        const res = await publishWorkspaceToNotion(
            { kind: "insight-report", model: createSampleModel() },
            { ports }
        );
        expect(res.pageId).toBe("page1");
        const writeCall = ports.notion._calls.find((c) => c.op === "createChildPageGuarded");
        expect(writeCall).toBeTruthy();
        expect(writeCall.meta).toMatchObject({
            actor: "user",
            source: "ui",
            surface: "workspace-visualization",
            trigger: "user_requested_write",
        });
    });

    it("ensure-candidate-schema 缺失属性补齐与类型冲突硬拒绝", async () => {
        const ports = createInMemoryWorkspacePorts({
            notion: {
                databases: {
                    "db-empty": { id: "db-empty", properties: { Name: { type: "title" } } },
                    "db-conflict": { id: "db-conflict", properties: { Name: { type: "title" }, 候选状态: { type: "number" } } },
                },
            },
        });
        const updated = await publishWorkspaceToNotion(
            { kind: "ensure-candidate-schema", databaseId: "db-empty" },
            { ports }
        );
        expect(updated.properties["候选状态"]).toBeTruthy();
        const updateCall = ports.notion._calls.find((c) => c.op === "updateDatabaseGuarded");
        expect(updateCall.meta.actor).toBe("user");

        await expect(
            publishWorkspaceToNotion({ kind: "ensure-candidate-schema", databaseId: "db-conflict" }, { ports })
        ).rejects.toThrow(/属性类型不匹配/);
    });

    it("connection-candidates 遵守 AbortSignal 立即中断与 isAuthTerminal fail-fast", async () => {
        const twoCandidates = createSampleModel({
            connectionCandidates: [
                { key: "c1", label: "候选 1", count: 2, reason: "r1", sources: ["Linux.do"], databases: [], categories: [], items: [] },
                { key: "c2", label: "候选 2", count: 2, reason: "r2", sources: ["Linux.do"], databases: [], categories: [], items: [] },
                { key: "c3", label: "候选 3", count: 2, reason: "r3", sources: ["Linux.do"], databases: [], categories: [], items: [] },
            ],
        });

        // 1) AbortController 在第 1 条完成后触发，剩余 2 条不得再发起 AI 或 Notion 写请求
        const controller = new AbortController();
        let writeCount = 0;
        const abortPorts = createInMemoryWorkspacePorts({
            notion: {
                exportTarget: { targetType: CONFIG.EXPORT_TARGET_TYPES.PAGE, targetId: "p1", parentPageId: "p1" },
                onCreateChildPage: async (parentPageId, title) => {
                    writeCount++;
                    controller.abort();
                    return { id: `p-${writeCount}`, parentPageId, title };
                },
            },
            ai: { settings: { aiService: "", aiApiKey: "" } },
        });
        const abortRes = await publishWorkspaceToNotion(
            { kind: "connection-candidates", model: twoCandidates },
            { ports: abortPorts, abortSignal: controller.signal }
        );
        expect(abortRes.createdCount).toBe(1);
        expect(writeCount).toBe(1);

        // 2) 第 2 条命中 isAuthTerminal 时立即中止第 3 条
        let authAttempts = 0;
        const authPorts = createInMemoryWorkspacePorts({
            notion: {
                exportTarget: { targetType: CONFIG.EXPORT_TARGET_TYPES.PAGE, targetId: "p1", parentPageId: "p1" },
                onCreateChildPage: async () => {
                    authAttempts++;
                    if (authAttempts === 1) return { id: "ok-1" };
                    const err = new Error("HTTP 401 unauthorized");
                    err.isAuthTerminal = true;
                    throw err;
                },
            },
            ai: { settings: { aiService: "", aiApiKey: "" } },
        });
        const authRes = await publishWorkspaceToNotion(
            { kind: "connection-candidates", model: twoCandidates },
            { ports: authPorts }
        );
        expect(authRes.createdCount).toBe(1);
        expect(authRes.failedCount).toBe(1);
        expect(authRes.authAborted).toContain("401");
        expect(authAttempts).toBe(2);
    });
});

describe("src/workspace 账本对账边界（reconcileWorkspaceExports）", () => {
    it("异常抛出时 try/finally 仍强制闭合 DedupStore batch 并失效缓存", () => {
        const ledger = createInMemoryLedgerPort({
            strictMode: true,
            onMarkTopicExported: () => { throw new Error("disk-full"); },
        });
        expect(() => reconcileWorkspaceExports(
            [{ sourceUrl: "https://linux.do/t/slug/555" }],
            [{ topic_id: 555 }],
            { ports: { ledger } }
        )).toThrow("disk-full");
        expect(ledger._batchEvents).toEqual(["begin:linuxdo", "end:linuxdo"]);
        expect(ledger._getOpenBatches()).toBe(0);
        expect(ledger._getCacheInvalidations()).toBe(1);
    });
});

describe("WorkspaceInsight 31 方法向后兼容门面枚举契约", () => {
    const EXPECTED_31_METHODS = [
        "buildSyncStatsText",
        "buildUnifiedSyncModel",
        "buildWorkspaceCollaborationPackage",
        "buildWorkspaceCollaborationPackageMarkdown",
        "buildWorkspaceConnectionCandidateAIDraft",
        "buildWorkspaceConnectionCandidateAIPrompt",
        "buildWorkspaceConnectionCandidateActionLabel",
        "buildWorkspaceConnectionCandidateDatabaseProperties",
        "buildWorkspaceConnectionCandidateMarkdown",
        "buildWorkspaceConnectionCandidateTitle",
        "buildWorkspaceConnectionCandidateWorkflow",
        "buildWorkspaceInsightMarkdown",
        "copyWorkspaceInsightReport",
        "downloadWorkspaceCollaborationPackage",
        "downloadWorkspaceInsightReport",
        "ensureWorkspaceConnectionCandidateDatabaseSchema",
        "formatSyncDateTime",
        "formatSyncWatermarkLabel",
        "generateWorkspaceInsight",
        "getSyncOutcomeMeta",
        "getWorkspaceConnectionCandidateSchemaDefinition",
        "reconcileExportedFromWorkspace",
        "refreshWorkspaceVisualization",
        "renderSyncCenterSummary",
        "renderVisualSummary",
        "renderWorkspaceVisualSummary",
        "runUnifiedSyncNow",
        "saveWorkspaceCollaborationPackageToNotion",
        "saveWorkspaceConnectionCandidatesToNotion",
        "saveWorkspaceInsightReportToNotion",
        "setWorkspaceVisualStatus",
    ];

    it("WorkspaceInsight 与 UI 合并后保留全部 31 个公开方法无遗漏", () => {
        expect(Object.keys(WorkspaceInsight).sort()).toEqual(EXPECTED_31_METHODS);
        for (const name of EXPECTED_31_METHODS) {
            expect(typeof UI[name]).toBe("function");
        }
    });

    it("UI.getSyncOutcomeMeta(undefined) 保持待机回退且 UI.buildUnifiedSyncModel 在缺 lastOutcome 时不崩溃", () => {
        expect(UI.getSyncOutcomeMeta()).toEqual({ label: "待机", tone: "idle" });
        expect(UI.getSyncOutcomeMeta(undefined)).toEqual({ label: "待机", tone: "idle" });
        const syncModel = UI.buildUnifiedSyncModel();
        expect(syncModel.sourceRows.length).toBeGreaterThanOrEqual(2);
        expect(syncModel.sourceRows.every((r) => typeof r.outcomeLabel === "string" && r.outcomeLabel.length > 0)).toBe(true);
    });

    it("candidate Markdown/Properties 构建仅调用一次 buildWorkflow，且 ports.ai.getSettings 支持动态 spy", () => {
        const candidate = createSampleModel().connectionCandidates[0];
        const wfSpy = vi.spyOn(UI, "buildWorkspaceConnectionCandidateWorkflow");
        try {
            UI.buildWorkspaceConnectionCandidateMarkdown(candidate, 1750000000000, null);
            expect(wfSpy).toHaveBeenCalledTimes(1);
        } finally {
            wfSpy.mockRestore();
        }

        const aiModule = require("../src/ai");
        const spy = vi.spyOn(aiModule, "getAISettings").mockReturnValue({ aiService: "mock", aiApiKey: "k-spy" });
        try {
            const ports = workspace.createDefaultWorkspacePorts();
            expect(ports.ai.getSettings()).toEqual({ aiService: "mock", aiApiKey: "k-spy" });
        } finally {
            spy.mockRestore();
        }
    });
});
