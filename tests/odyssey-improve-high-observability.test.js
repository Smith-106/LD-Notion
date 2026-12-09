import { describe, it, expect, afterEach, vi } from "vitest";

describe("odyssey-improve High Observability fixes", () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    describe("IMP-H08: AgentTrace preview extraction, tool-error recording, and UI trace renderer fields", () => {
        it("records preview from summary/text when message is absent", () => {
            const { AgentTrace } = require("../src/ai/AgentTrace");
            const trace = AgentTrace.create("测试问题");
            AgentTrace.recordResult(trace, { tool: "search_workspace" }, { status: "success", summary: "命中 3 页", text: "详细文本" }, 1);
            AgentTrace.recordResult(trace, { tool: "get_page" }, { status: "error", text: "错误: 找不到页面" }, 2);

            expect(trace.results[0].preview).toBe("命中 3 页");
            expect(trace.results[1].preview).toBe("错误: 找不到页面");
        });

        it("records tool execution errors into trace.errors during runAgentLoop", async () => {
            const { AIAssistant, AIService, AgentTrace } = require("../src/ai");
            const { OperationGuard } = require("../src/security");
            AgentTrace.clear();
            OperationGuard.setLevel(0);

            try {
                vi.spyOn(AIService, "requestAgentChat")
                    .mockResolvedValueOnce(JSON.stringify({ tool: "create_comment", args: { content: "hi" }, thought: "test" }))
                    .mockResolvedValueOnce("权限不足，已说明原因");

                await AIAssistant.runAgentLoop("帮我评论一下", {
                    notionApiKey: "ntn_test",
                    aiApiKey: "sk_test",
                    aiService: "openai",
                    aiModel: "gpt-4o",
                }, 3);

                const traces = AgentTrace.list();
                expect(traces.length).toBe(1);
                expect(traces[0].errors.length).toBe(1);
                expect(traces[0].errors[0]).toContain("create_comment");
                expect(traces[0].results[0].preview).toContain("权限不足");
            } finally {
                OperationGuard.setLevel(1);
            }
        });
    });
});
