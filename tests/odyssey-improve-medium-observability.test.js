import { describe, it, expect, vi, afterEach } from "vitest";

describe("odyssey-improve Medium Observability fixes (IMP-M15..M19)", () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    describe("IMP-M15: BatchTrace auth-abort bulkSkipped count & BookmarkAutoImporter early trace init", () => {
        it("records exact bulkSkipped count on auth-abort and persists trace when setupDatabaseProperties fails early", async () => {
            const { BatchTrace } = require("../src/security/BatchTrace");
            const { BookmarkExporter } = require("../src/bridge/BookmarkExporter");
            const { BookmarkAutoImporter } = require("../src/bridge/BookmarkAutoImporter");
            const { NotionAPI } = require("../src/api");
            const { Storage, SyncState } = require("../src/storage");
            const { SyncLock } = require("../src/sync-lock");

            // 1. BatchTrace.record supports aggregate count
            const trace = BatchTrace.create({ operation: "exportBookmarks", itemTotal: 10 });
            BatchTrace.record(trace, { key: "bulk:7项未尝试", action: "export", status: "skipped", count: 7, reason: "认证中止整批" });
            expect(trace.counts.skipped).toBe(7);

            // 2. BookmarkAutoImporter persists trace even when setupDatabaseProperties throws early
            const persisted = [];
            vi.spyOn(BatchTrace, "persist").mockImplementation((t, status, extra) => {
                persisted.push({ t, status, extra });
                return t;
            });
            const { BookmarkBridge } = require("../src/bridge");
            vi.spyOn(BookmarkBridge, "isExtensionAvailable").mockReturnValue(true);
            vi.spyOn(BookmarkAutoImporter, "buildSettings").mockReturnValue({
                enabled: true,
                exportTargetType: "database",
                apiKey: "secret_k",
                databaseId: "db1",
            });
            BookmarkAutoImporter.lastRunAt = 0;
            BookmarkAutoImporter.isRunning = false;
            vi.spyOn(SyncLock, "acquireLease").mockResolvedValue({ owner: "o1", expiresAt: Date.now() + 60000 });
            vi.spyOn(SyncLock, "releaseLease").mockImplementation(() => {});
            vi.spyOn(SyncState, "updateBookmarkState").mockImplementation(() => {});
            vi.spyOn(BookmarkAutoImporter, "updateStatus").mockImplementation(() => {});
            vi.spyOn(BookmarkExporter, "setupDatabaseProperties").mockResolvedValue({
                success: false,
                error: "HTTP 401 unauthorized",
                isAuthTerminal: true,
                authCode: "unauthorized",
            });

            await BookmarkAutoImporter.run();
            expect(persisted.length).toBe(1);
            expect(persisted[0].status).toBe("failed");
            expect(persisted[0].t.errors[0]).toContain("数据库配置失败");
            expect(persisted[0].extra).toEqual({ created: 0, updated: 0, archived: 0, unchanged: 0, failed: 0, denied: 0 });
        });
    });

    describe("IMP-M16: SyncEngine corrupt row audit, top-level validation error & actual applied vs permissionSkipped counts", () => {
        it("audits corrupt/merge-failed rows, emits top-level error/result on validation reject, and reports real applied vs permissionSkipped", async () => {
            const { SyncEngine } = require("../src/sync/SyncEngine");
            const { SyncConfig } = require("../src/sync/SyncConfig");
            const { SyncLedger } = require("../src/sync/SyncLedger");
            const { SyncSerializer } = require("../src/sync/SyncSerializer");
            const { CONFIG } = require("../src/config");

            const auditEntries = [];
            const warns = [];
            vi.spyOn(console, "warn").mockImplementation((...a) => warns.push(a.join(" ")));
            vi.spyOn(SyncConfig, "isEnabled").mockReturnValue(true);
            vi.spyOn(SyncConfig, "getDatabaseId").mockReturnValue("db1");
            vi.spyOn(SyncConfig, "getMode").mockReturnValue("personal");
            vi.spyOn(SyncConfig, "setLastOutcome").mockImplementation(() => {});
            vi.spyOn(SyncConfig, "setLastPullAt").mockImplementation(() => {});

            const storageMap = new Map();
            SyncEngine._deps = {
                Storage: { get: (k, d) => (storageMap.has(k) ? storageMap.get(k) : d), set: (k, v) => storageMap.set(k, v) },
                SyncStateV2: {
                    getSourceState: () => ({ epoch: 0, watermark: null }),
                    updateSourceState: () => {},
                    getSettingsStamps: () => ({}),
                    setSettingsStamps: () => {},
                    forceFlush: () => {},
                },
                DedupStore: { getSeen: () => ({}), markSeen: () => {} },
                NotionAPI: {},
                OperationGuard: { canExecute: () => true, getLevel: () => 1 },
                OperationLog: { add: (e) => auditEntries.push(e) },
                apiKeyProvider: () => "secret_k",
            };
            SyncEngine._running = false;

            // 1. Corrupt row + validation rejection puts error & result.reason at top level
            vi.spyOn(SyncLedger, "pullRows").mockResolvedValue([
                { id: "bad-row", properties: {} },
                {
                    id: "valid-row",
                    properties: {
                        键: { title: [{ plain_text: "settings" }] },
                        类型: { rich_text: [{ plain_text: "settings" }] },
                        版本: { number: 1 },
                        更新时间: { rich_text: [{ plain_text: new Date().toISOString() }] },
                        设备: { rich_text: [{ plain_text: "dev1" }] },
                        数据: { rich_text: [{ plain_text: JSON.stringify({ settings: { [CONFIG.STORAGE_KEYS.THEME_PREFERENCE]: { value: "dark", updatedAt: new Date().toISOString() } } }) }] },
                    },
                },
            ]);
            vi.spyOn(SyncSerializer, "validateRemote").mockReturnValue({ ok: false, error: "bad_schema" });

            const pullRes = await SyncEngine.pull({ reason: "test" });
            expect(pullRes.outcome).toBe("rejected");
            expect(auditEntries.some((e) => e.audit_event === "sync.row.skipped" && e.context.corruptRows === 1)).toBe(true);
            const rejectedLog = auditEntries.find((e) => e.audit_event === "sync.state.pulled" && e.status === "failed");
            expect(rejectedLog.error).toBe("bad_schema");
            expect(rejectedLog.result).toEqual({ status: "failed", reason: "bad_schema" });
            expect(warns.some((w) => w.includes("[LD-Notion]"))).toBe(true);

            // 2. applyRemote counts actual applied vs permissionSkipped (confirmLevel=2 skipped at level 1)
            const applied = SyncEngine.applyRemote({
                dedupEntries: [{ source: "linuxdo", key: "1", ts: Date.now() }, { source: "", key: "bad", ts: Date.now() }],
                watermarkWinners: [{ source: "unknown_source", watermark: { epoch: 0, time: new Date().toISOString() } }],
                settingsWinners: [
                    { key: CONFIG.STORAGE_KEYS.NOTION_DATABASE_ID, entry: { value: "new-db" } },
                    { key: CONFIG.STORAGE_KEYS.THEME_PREFERENCE, entry: { value: "dark" } },
                ],
            });
            expect(applied).toEqual({ dedupEntries: 1, watermarkWinners: 0, settingsWinners: 1, permissionSkipped: 1 });
        });
    });

    describe("IMP-M17: refresh-cooldown ErrorModel transient classification, refreshError statusCode & main.js site routing", () => {
        it("classifies isRefreshCooldown as retryable transient, preserves refreshError statusCode, and routes main.js catch by site", async () => {
            const ErrorModel = require("../src/errors/ErrorModel");
            const { NotionAPI } = require("../src/api");
            const { NotionOAuth } = require("../src/auth");
            const fs = require("fs");

            // 1. ErrorModel classifies refresh-cooldown 401 as retryable transient (not terminal auth)
            const ux = ErrorModel.classifyError({ statusCode: 401, isRefreshCooldown: true, message: "续签冷却中" });
            expect(ux.kind).toBe("transient");
            expect(ux.retryable).toBe(true);

            // 2. NotionAPI tags cooldown error with isRefreshCooldown and preserves refreshError.statusCode
            vi.spyOn(NotionOAuth, "resolveRequestToken").mockReturnValue("secret_test_token");
            vi.spyOn(NotionOAuth, "canAutoRefresh").mockReturnValue(true);
            NotionAPI.configureTransport({
                request: async () => ({ status: 401, responseText: JSON.stringify({ message: "expired" }) }),
            });
            try {
                NotionAPI._refreshCooldownUntil = Date.now() + 60000;
                await expect(NotionAPI.request("GET", "/users/me", null, "tok")).rejects.toMatchObject({
                    statusCode: 401,
                    isRefreshCooldown: true,
                    ux: expect.objectContaining({ kind: "transient", retryable: true }),
                });

                NotionAPI._refreshCooldownUntil = null;
                const refreshErr = Object.assign(new Error("gateway 502"), { statusCode: 502 });
                vi.spyOn(NotionOAuth, "refreshAccessToken").mockRejectedValue(refreshErr);
                vi.spyOn(NotionOAuth, "isTerminalRefreshError").mockReturnValue(false);
                await expect(NotionAPI.request("GET", "/users/me", null, "tok")).rejects.toMatchObject({
                    statusCode: 502,
                });
            } finally {
                NotionAPI._refreshCooldownUntil = null;
                NotionAPI.resetTransport();
            }

            // 3. src/main.js routes catch error banner by site instead of unreachable else-if
            const mainSrc = fs.readFileSync("src/main.js", "utf8");
            expect(mainSrc).toContain("site === SiteDetector.SITES.ZHIHU || site === SiteDetector.SITES.GENERIC");
            expect(mainSrc).toContain("GenericUI.showStatus(errMsg");
        });
    });

    describe("IMP-M18: ledger.align structured OperationLog entry & AUDIT_EVENT_BY_OPERATION completeness", () => {
        it("maps obsidian/bookmarks/agentTask/ledger.align audit events and normalizes ledger.align entry without dropping payload", () => {
            const { OperationLog } = require("../src/security");
            const fs = require("fs");

            expect(OperationLog.AUDIT_EVENT_BY_OPERATION["obsidian.writeNote"]).toBe("obsidian.note.written");
            expect(OperationLog.AUDIT_EVENT_BY_OPERATION["obsidian.writeImage"]).toBe("obsidian.image.written");
            expect(OperationLog.AUDIT_EVENT_BY_OPERATION["bookmarks.organize"]).toBe("bookmarks.organized");
            expect(OperationLog.AUDIT_EVENT_BY_OPERATION.agentTask).toBe("ai.agent.executed");
            expect(OperationLog.AUDIT_EVENT_BY_OPERATION["ledger.align"]).toBe("ledger.aligned");
            expect(OperationLog.inferAuditEvent("obsidian.writeNote", "success")).toBe("obsidian.note.written");
            expect(OperationLog.inferAuditEvent("bookmarks.organize", "success")).toBe("bookmarks.organized");

            const normalized = OperationLog.normalizeAuditEntry({
                audit_event: "ledger.aligned",
                operationName: "ledger.align",
                actor: "user",
                source: "ui",
                context: { aligned: 3, keys: ["k1", "k2", "k3"] },
                payload: { aligned: 3, keys: ["k1", "k2", "k3"] },
            });
            expect(normalized.audit_event).toBe("ledger.aligned");
            expect(normalized.operationName).toBe("ledger.align");
            expect(normalized.context).toEqual({ aligned: 3, keys: ["k1", "k2", "k3"] });
            expect(normalized.payload).toEqual({ aligned: 3, keys: ["k1", "k2", "k3"] });

            const eventsSrc = fs.readFileSync("src/ui/events.js", "utf8");
            expect(eventsSrc).toContain('audit_event: "ledger.aligned"');
            expect(eventsSrc).toContain('operationName: "ledger.align"');
        });
    });

    describe("IMP-M19: _tryParseToolCall plain-text silence, AI retry context & [LD-Notion] console prefixes", () => {
        it("silences _tryParseToolCall warn for plain-text answers while warning on malformed JSON tool calls", () => {
            const { AIAssistant } = require("../src/ai");
            const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});

            expect(AIAssistant._tryParseToolCall("这是一个普通的纯文本最终回复。")).toBeNull();
            expect(warnSpy).not.toHaveBeenCalled();

            expect(AIAssistant._tryParseToolCall('{"tool": broken_json')).toBeNull();
            expect(warnSpy).toHaveBeenCalledWith("[LD-Notion] 工具调用解析失败:", expect.anything());
        });

        it("includes provider/model context in AIService._retryable final failure warning and unifies [LD-Notion] console prefixes", async () => {
            const { AIService } = require("../src/ai");
            const { OperationGuard } = require("../src/security");
            const EventBus = require("../src/coordination/event-bus");
            const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
            const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

            await expect(
                AIService._retryable(async () => {
                    throw new Error("502 Bad Gateway");
                }, 0, "OpenAI API/gpt-4o-mini")
            ).rejects.toThrow("502 Bad Gateway");
            expect(warnSpy).toHaveBeenCalledWith(
                "[LD-Notion] [OpenAI API/gpt-4o-mini] AI 请求最终失败（已重试）:",
                "502 Bad Gateway"
            );

            expect(OperationGuard.canExecute("unknown.op.m19")).toBe(false);
            expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining("[LD-Notion] OperationGuard:"));

            const boomHandler = () => { throw new Error("handler fail"); };
            EventBus.on("m19:boom", boomHandler);
            EventBus.emit("m19:boom");
            EventBus.off("m19:boom", boomHandler);
            expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining("[LD-Notion] [EventBus]"), expect.any(Error));
        });
    });
});
