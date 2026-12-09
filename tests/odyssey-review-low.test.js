"use strict";

import { describe, it, expect, afterEach, vi } from "vitest";
import fs from "fs";
import path from "path";

const { CONFIG } = require("../src/config");
const { Storage } = require("../src/storage");
const { OperationGuard, OperationLog } = require("../src/security");
const { AIService } = require("../src/ai/ai-service");
const { DOMToNotion } = require("../src/api");
const { WorkspaceVisual } = require("../src/ui/workspace-visual");

const ROOT = path.resolve(__dirname, "..");

describe("Odyssey Review Low Tier 回归测试 (REV-L01..REV-L06)", () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it("REV-L01: AIService._chatRequest 上报 Gemini usageMetadata 到 onUsage", async () => {
        const origGm = globalThis.GM_xmlhttpRequest;
        globalThis.GM_xmlhttpRequest = ({ onload }) => {
            onload({
                status: 200,
                responseText: JSON.stringify({
                    candidates: [{ content: { parts: [{ text: "hello" }] } }],
                    usageMetadata: { promptTokenCount: 12, candidatesTokenCount: 8, totalTokenCount: 20 },
                }),
            });
        };
        try {
            let captured = null;
            const out = await AIService._chatRequest(
                "https://generativelanguage.googleapis.com/v1beta/models/test",
                {},
                {},
                (r) => r.candidates[0].content.parts[0].text,
                "Gemini",
                5000,
                (u) => { captured = u; }
            );
            expect(out).toBe("hello");
            expect(captured).toEqual({ promptTokenCount: 12, candidatesTokenCount: 8, totalTokenCount: 20 });
        } finally {
            globalThis.GM_xmlhttpRequest = origGm;
        }
    });

    it("REV-L02: Obsidian 写入走 OperationGuard.execute 产生完整成功/拒绝审计轨迹", async () => {
        const genericSrc = fs.readFileSync(path.join(ROOT, "src", "ui", "generic-ui.js"), "utf8");
        const exportSrc = fs.readFileSync(path.join(ROOT, "src", "ui", "events", "export-bindings.js"), "utf8");
        expect(genericSrc).toContain('OperationGuard.execute(\n                    "obsidian.writeNote"');
        expect(exportSrc).toContain('"obsidian.writeImage"');
        expect(exportSrc).toContain('"obsidian.writeNote"');

        const store = new Map();
        store.set(CONFIG.STORAGE_KEYS.PERMISSION_LEVEL, 1);
        store.set(CONFIG.STORAGE_KEYS.ENABLE_AUDIT_LOG, true);
        vi.spyOn(Storage, "get").mockImplementation((k, def) => (store.has(k) ? store.get(k) : def));
        vi.spyOn(Storage, "set").mockImplementation((k, v) => { store.set(k, v); });

        const res = await OperationGuard.execute("obsidian.writeNote", async () => ({ ok: true }), { itemName: "Demo" });
        expect(res).toEqual({ ok: true });
        const logs = JSON.parse(store.get(CONFIG.STORAGE_KEYS.OPERATION_LOG) || "[]");
        expect(logs.some((e) => e.operationName === "obsidian.writeNote" && e.status === "success")).toBe(true);
    });

    it("REV-L03: OperationLog.add 仅调用一次 OperationLog.getAll()，消除双读开销", () => {
        const store = new Map();
        store.set(CONFIG.STORAGE_KEYS.ENABLE_AUDIT_LOG, true);
        vi.spyOn(Storage, "get").mockImplementation((k, def) => (store.has(k) ? store.get(k) : def));
        vi.spyOn(Storage, "set").mockImplementation((k, v) => { store.set(k, v); });
        const getAllSpy = vi.spyOn(OperationLog, "getAll");

        OperationLog.add({ event_id: "ev-single-read", audit_event: "write.page.created" });
        expect(getAllSpy).toHaveBeenCalledTimes(1);
    });

    it("REV-L04: DOMToNotion._cookTable 先截断超大行列再调用 serializeRichText", () => {
        const origNode = globalThis.Node;
        globalThis.Node = Object.assign(function Node() {}, { TEXT_NODE: 3, ELEMENT_NODE: 1, COMMENT_NODE: 8 });
        try {
            const mkEl = (tag, children = []) => ({
                nodeType: 1,
                tagName: tag.toUpperCase(),
                childNodes: children,
                children: children.filter((c) => c.nodeType === 1),
                getAttribute: () => null,
                querySelector: () => null,
                querySelectorAll: () => [],
                classList: { contains: () => false },
            });
            const mkTd = (txt) => mkEl("td", [{ nodeType: 3, nodeValue: txt, textContent: txt }]);
            // 构造 120 行 × 1 列，以及首行 120 列
            const firstRow = mkEl("tr", Array.from({ length: 120 }, (_, i) => mkTd(`c${i}`)));
            const otherRows = Array.from({ length: 119 }, (_, i) => mkEl("tr", [mkTd(`r${i}`)]));
            const tbody = mkEl("tbody", [firstRow, ...otherRows]);
            const table = mkEl("table", [tbody]);

            const serSpy = vi.spyOn(DOMToNotion, "serializeRichText");
            const blocks = [];
            DOMToNotion._cookTable(table, blocks, "external");

            // 最多仅序列化 99 行：第 1 行 99 列 + 其余 98 行 × 1 列 = 197 次（远少于未截断的 239 次）
            expect(serSpy.mock.calls.length).toBe(197);
            expect(blocks.length).toBe(1);
            expect(blocks[0].table.children.length).toBe(100);
            expect(blocks[0].table.table_width).toBe(100);
        } finally {
            if (origNode === undefined) delete globalThis.Node;
            else globalThis.Node = origNode;
        }
    });

    it("REV-L05: 清理废弃 GitHub/RSS 默认值并收紧 GitHub 来源启发式", () => {
        expect(CONFIG.DEFAULTS.githubAutoImportEnabled).toBeUndefined();
        expect(CONFIG.DEFAULTS.githubAutoImportInterval).toBeUndefined();
        expect(CONFIG.DEFAULTS.githubImportTypes).toBeUndefined();
        expect(CONFIG.DEFAULTS.syncIntervalGithub).toBeUndefined();

        // 仅含通用字段「更新时间」的页面不应被误归类为 GitHub
        const inferred = WorkspaceVisual.inferWorkspaceVisualSource(
            { properties: { 更新时间: { type: "date", date: { start: "2026-01-01" } } } },
            []
        );
        expect(inferred.source).not.toBe("GitHub");
    });

    it("REV-L06: events.js 中 set_export_target_state 具备 .catch 错误处理", () => {
        const eventsSrc = fs.readFileSync(path.join(ROOT, "src", "ui", "events.js"), "utf8");
        expect(eventsSrc).not.toMatch(/void\s+UICommandService\.execute\("set_export_target_state"/);
        expect(eventsSrc).toContain("保存导出目标失败");
        expect(eventsSrc).toContain("保存父页面 ID 失败");
    });
});
