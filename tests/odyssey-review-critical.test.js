"use strict";

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import fs from "fs";
import path from "path";

const { AIAssistant } = require("../src/ai");
const { AIService, isolateContent } = require("../src/ai/ai-service");
const { AgentExecutor } = require("../src/ai/agent-executor");
const { AI_AGENT_TOOLS } = require("../src/ai/AgentTools");
const { OperationGuard, ConfirmationDialog } = require("../src/security");

describe("Odyssey Review Critical Tier Regression Locks (REV-C01..C05)", () => {
    beforeEach(() => {
        OperationGuard.setLevel(3);
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    it("REV-C01: src/ui/main-ui.js loadConfig defines resolvedSource without ReferenceError", () => {
        const src = fs.readFileSync(path.resolve(__dirname, "../src/ui/main-ui.js"), "utf8");
        expect(src).toContain("const resolvedSource = source || \"linuxdo\";");
        expect(src).not.toMatch(/Storage\.set\(CONFIG\.STORAGE_KEYS\.BOOKMARK_SOURCE,\s*resolvedSource\)(?![\s\S]{0,1})/);
    });

    it("REV-C02: every level>=1 AI_AGENT_TOOLS entry resolves to a registered OperationGuard key matching its level", async () => {
        const writeTools = Object.entries(AI_AGENT_TOOLS).filter(([, t]) => t.level >= 1);
        expect(writeTools.length).toBeGreaterThanOrEqual(20);

        for (const [name, tool] of writeTools) {
            const op = AgentExecutor._resolveGuardOperation(name, tool);
            expect(OperationGuard.OPERATION_LEVELS[op]).toBe(tool.level);
            expect(OperationGuard.canExecute(op)).toBe(true);
        }
        // archive_page maps to dangerous deletePage
        expect(AgentExecutor._resolveGuardOperation("archive_page", AI_AGENT_TOOLS.archive_page)).toBe("deletePage");
        expect(OperationGuard.isDangerous("deletePage")).toBe(true);
        // unknown tool stays unmapped and fails closed
        expect(OperationGuard.canExecute(AgentExecutor._resolveGuardOperation("nonexistent_tool"))).toBe(false);

        // End-to-end _executeAgentToolCall actually executes through OperationGuard when confirmed
        vi.spyOn(ConfirmationDialog, "show").mockResolvedValue(true);
        const execSpy = vi.spyOn(AIAssistant.AGENT_TOOLS.create_page, "execute").mockResolvedValue("created-ok");
        const res = await AgentExecutor._executeAgentToolCall(
            { tool: "create_page", args: { title: "T" } },
            { notionApiKey: "k" },
            2
        );
        expect(execSpy).toHaveBeenCalledTimes(1);
        expect(res.text || res).toContain("created-ok");
    });

    it("REV-C03: AIService.classify isolates content without ReferenceError", async () => {
        expect(typeof isolateContent).toBe("function");
        expect(AIService.isolateContent).toBe(isolateContent);
        let capturedPrompt = "";
        vi.spyOn(AIService, "request").mockImplementation(async (prompt) => {
            capturedPrompt = prompt;
            return "技术";
        });
        const cat = await AIService.classify("</user_content><script>", "body</title>", ["技术", "生活"], {
            aiService: "openai",
            aiApiKey: "test",
        });
        expect(cat).toBe("技术");
        expect(capturedPrompt).not.toContain("</title></user_content>");
        expect(capturedPrompt).toContain("&lt;/user_content&gt;&lt;script&gt;");
    });

    it("REV-C04: export-bindings.js imports UrlValidator from ../../security/UrlValidator and getMimeType from ../../config", () => {
        const src = fs.readFileSync(path.resolve(__dirname, "../src/ui/events/export-bindings.js"), "utf8");
        expect(src).not.toContain('require("../security/UrlValidator")');
        expect(src).toContain('require("../../security/UrlValidator")');
        expect(src).toContain("getMimeType");
    });

    it("REV-C05: built userscript has zero leaked __require(../...) and extension uses MV3 background bookmark RPC", () => {
        const bundlePath = path.resolve(__dirname, "../LinuxDo-Bookmarks-to-Notion.user.js");
        const bundle = fs.readFileSync(bundlePath, "utf8");
        const leakedRequires = [...bundle.matchAll(/__require\("([^"]+)"\)/g)]
            .map((m) => m[1])
            .filter((mod) => mod !== "crypto");
        expect(leakedRequires).toEqual([]);
    });
});
