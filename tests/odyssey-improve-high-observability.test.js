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

    describe("IMP-H09: CredentialVault.redactText & OperationLog recursive redaction", () => {
        it("redacts Gemini AIza keys, Basic auth headers, short secret_ tokens, and sensitive URL query params", () => {
            const { CredentialVault } = require("../src/auth/credential-vault");
            const raw = "key=AIzaSyAbCdEfGhIjKlMnOpQrStUvWxYz123456 auth=Basic dXNlcjpwYXNzMTIzNDU= notion=secret_abc12345 url=https://example.com/cb?access_token=tok_xyz987&code=oauth_code_1&ok=1";
            const out = CredentialVault.redactText(raw);

            expect(out).not.toContain("AIzaSyAbCdEfGhIjKlMnOpQrStUvWxYz123456");
            expect(out).not.toContain("dXNlcjpwYXNzMTIzNDU=");
            expect(out).not.toContain("secret_abc12345");
            expect(out).not.toContain("tok_xyz987");
            expect(out).not.toContain("oauth_code_1");
            expect(out).toContain("ok=1");
        });

        it("recursively redacts nested context/payload/error/result.reason without mutating original caller context", () => {
            const { OperationLog } = require("../src/security");
            const origContext = {
                apiKey: "ntn_123456789012345678901234",
                nested: {
                    geminiKey: "AIzaSyAbCdEfGhIjKlMnOpQrStUvWxYz123456",
                    authorization: "Bearer eyJhbGciOiJIUzI1NiJ9",
                },
            };
            const entry = {
                operationName: "testOp",
                context: origContext,
                payload: { inner: { secret: "my-secret", url: "https://a.com/?api_key=leak999" } },
                error: "failed with Basic dXNlcjpwYXNzMTIzNDU=",
                result: { status: "failed", reason: "token=secret_xyz987654" },
                target: { title: "doc?token=my_secret_tok" },
            };
            const redacted = OperationLog.redactSensitiveFields(entry);

            expect(redacted.context.apiKey).toBe("***REDACTED***");
            expect(redacted.context.nested.geminiKey).toBe("***REDACTED***");
            expect(redacted.context.nested.authorization).toBe("***REDACTED***");
            expect(redacted.payload.inner.secret).toBe("***REDACTED***");
            expect(redacted.payload.inner.url).not.toContain("leak999");
            expect(redacted.error).not.toContain("dXNlcjpwYXNzMTIzNDU=");
            expect(redacted.result.reason).not.toContain("secret_xyz987654");
            expect(redacted.target.title).not.toContain("my_secret_tok");
            // 原始调用方对象不得被污染
            expect(origContext.apiKey).toBe("ntn_123456789012345678901234");
            expect(origContext.nested.geminiKey).toBe("AIzaSyAbCdEfGhIjKlMnOpQrStUvWxYz123456");

            const broadcast = OperationLog.projectForBroadcast([entry]);
            expect(broadcast[0].result.reason).not.toContain("secret_xyz987654");
        });
    });

    describe("IMP-H10: UI.copyDiagnostics reads SyncStateV2, strips URL query/hash, and redacts sensitive text", () => {
        const origLocation = global.location;
        const origNavigator = global.navigator;
        const origDocument = global.document;

        afterEach(() => {
            global.location = origLocation;
            global.navigator = origNavigator;
            global.document = origDocument;
        });

        it("exports parsed sync state, strips query/hash from url, and redacts credentials in update_checker output", async () => {
            const { UI } = require("../src/ui/main-ui");
            const { SyncState, Storage } = require("../src/storage");
            const { CONFIG } = require("../src/config");

            global.location = {
                href: "https://linux.do/u/alice?code=oauth_secret_123#access_token=tok_leak",
                origin: "https://linux.do",
                pathname: "/u/alice",
            };
            global.navigator = { userAgent: "Vitest-UA" };
            global.document = { querySelector: () => null };

            SyncState.updateLinuxDoState({ lastOutcome: "success", lastSuccessAt: Date.now() });
            SyncState.updateBookmarkState({ lastOutcome: "partial", lastSuccessAt: Date.now() });
            Storage.set(CONFIG.STORAGE_KEYS.UPDATE_LAST_RESULT, "err token=secret_leaked123456");

            let copied = "";
            vi.spyOn(UI, "copyTextToClipboard").mockImplementation(async (txt) => { copied = txt; });
            vi.spyOn(UI, "showStatus").mockImplementation(() => {});

            await UI.copyDiagnostics();

            expect(copied).toContain("url=https://linux.do/u/alice\n");
            expect(copied).not.toContain("oauth_secret_123");
            expect(copied).not.toContain("tok_leak");
            expect(copied).not.toContain("secret_leaked123456");
            expect(copied).toContain("sync_state=linuxdo=success,bookmark=partial");
        });
    });

    describe("IMP-H11: mutation verification scripts validate subprocess exit/hash and baseline", () => {
        it("verify-mutation-equivalence --hash outputs 64-hex sha256 and guards non-zero exit", () => {
            const fs = require("fs");
            const { execFileSync } = require("child_process");
            const srcEq = fs.readFileSync("scripts/verify-mutation-equivalence.js", "utf8");
            expect(srcEq).toContain("/^[0-9a-f]{64}$/");
            expect(srcEq).toContain("r.error || r.status !== 0");

            const hash = execFileSync(process.execPath, ["scripts/verify-mutation-equivalence.js", "--hash"], { encoding: "utf8" }).trim();
            expect(hash).toMatch(/^[0-9a-f]{64}$/);
        });

        it("verify-mutation checks unmutated baseline and treats spawn error/signal as ERROR instead of KILLED", () => {
            const fs = require("fs");
            const srcMut = fs.readFileSync("scripts/verify-mutation.js", "utf8");
            expect(srcMut).toContain("if (r.error || r.signal)");
            expect(srcMut).toContain("const baseline = runTests(opts.tests)");
            expect(srcMut).toContain("if (totals.ERROR > 0)");
        });
    });
});
