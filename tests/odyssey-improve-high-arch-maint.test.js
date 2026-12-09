import { describe, it, expect, afterEach, vi } from "vitest";

describe("odyssey-improve High Architecture & Maintainability fixes", () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    describe("IMP-H17: single source of truth for file types/MIME/MULTI_PART_THRESHOLD across config and notion-upload", () => {
        it("shares identical function references and rejects dangerous executable extensions", () => {
            const cfg = require("../src/config");
            const upload = require("../src/api/notion-upload");

            expect(upload.isSupportedFileType).toBe(cfg.isSupportedFileType);
            expect(upload.getFileCategory).toBe(cfg.getFileCategory);
            expect(upload.getMimeType).toBe(cfg.getMimeType);
            expect(upload.MULTI_PART_THRESHOLD).toBe(cfg.MULTI_PART_THRESHOLD);

            expect(upload.isSupportedFileType("avif")).toBe(true);
            expect(upload.isSupportedFileType("exe")).toBe(false);
            expect(upload.isSupportedFileType("js")).toBe(false);
            expect(upload.isSupportedFileType("ps1")).toBe(false);
            expect(upload.getMimeType("constructor")).toBe("application/octet-stream");
        });
    });

    describe("IMP-H18: unified splitLongText, normalizeLanguage, and result helpers", () => {
        it("shares splitLongText & normalizeLanguage between DOMToNotion and BlockConverter with 100-item cap", () => {
            const { normalizeLanguage, splitLongText } = require("../src/api/constants");
            const { BlockConverter } = require("../src/ai/BlockConverter");

            expect(normalizeLanguage("bash")).toBe("shell");
            expect(normalizeLanguage("dockerfile")).toBe("docker");
            expect(normalizeLanguage("mermaid")).toBe("mermaid");
            expect(normalizeLanguage("constructor")).toBe("plain text");
            expect(normalizeLanguage(123)).toBe("plain text");

            const huge = "x".repeat(250000);
            const blocks = BlockConverter.textToBlocks(huge);
            expect(blocks).toHaveLength(1);
            expect(blocks[0].paragraph.rich_text.length).toBeLessThanOrEqual(100);
            expect(blocks[0].paragraph.rich_text.at(-1).text.content).toContain("已截断");

            const plainChunks = splitLongText("abc");
            expect(plainChunks[0]).toEqual({ type: "text", text: { content: "abc" } });
            const annotatedChunks = splitLongText("abc", { bold: true });
            expect(annotatedChunks[0]).toEqual({ type: "text", text: { content: "abc" }, annotations: { bold: true } });
        });

        it("reconciles result-helpers and AIAssistant structured result contracts", () => {
            const R = require("../src/ai/utils/result-helpers");
            const { AIAssistant } = require("../src/ai");

            expect(R._isStructuredResult({ type: "assistant_result" })).toBe(true);
            expect(R._isStructuredResult({ __structured: true })).toBe(true);
            expect(AIAssistant._isStructuredResult({ type: "assistant_result" })).toBe(true);
            expect(R._inferStructuredResultStatus("❌ 失败")).toBe("error");
            expect(R._inferStructuredResultStatus("未找到页面")).toBe("empty");
            expect(R._inferStructuredResultStatus(null)).toBe("unknown");
            expect(AIAssistant._inferStructuredResultStatus("错误：异常")).toBe("error");
        });
    });

    describe("IMP-H19: retired CredentialVault leftover key does not produce misleading vault-locked hints", () => {
        it("returns plain configured placeholder even when legacy ldb_credential_vault exists", () => {
            const { CONFIG } = require("../src/config");
            const { Storage } = require("../src/storage");
            const { CredentialVault, NotionOAuth } = require("../src/auth");

            const prevVault = Storage.getRaw(CONFIG.STORAGE_KEYS.CREDENTIAL_VAULT, "");
            const prevKey = Storage.getRaw(CONFIG.STORAGE_KEYS.AI_API_KEY, "");
            try {
                Storage.setRaw(CONFIG.STORAGE_KEYS.CREDENTIAL_VAULT, JSON.stringify({ version: 1, keys: ["ai_api_key"] }));
                Storage.setRaw(CONFIG.STORAGE_KEYS.AI_API_KEY, "sk-test-value");
                expect(CredentialVault.SENSITIVE_KEYS.size).toBe(0);
                expect(CredentialVault.getFieldPlaceholder(CONFIG.STORAGE_KEYS.AI_API_KEY, "输入 Key")).toBe("已配置（输入新值可更新）");
                expect(() => NotionOAuth.startAuthorization()).toThrow("请先填写");
            } finally {
                if (prevVault) Storage.setRaw(CONFIG.STORAGE_KEYS.CREDENTIAL_VAULT, prevVault);
                else Storage.remove(CONFIG.STORAGE_KEYS.CREDENTIAL_VAULT);
                if (prevKey) Storage.setRaw(CONFIG.STORAGE_KEYS.AI_API_KEY, prevKey);
                else Storage.remove(CONFIG.STORAGE_KEYS.AI_API_KEY);
            }
        });
    });
});
