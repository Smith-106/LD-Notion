import { describe, it, expect, afterEach, vi } from "vitest";

function makeMockElement(id = "") {
    const attrs = Object.create(null);
    return {
        id,
        className: "",
        value: "",
        checked: false,
        disabled: false,
        textContent: "",
        placeholder: "",
        innerHTML: "",
        style: {},
        dataset: {},
        parentElement: { textContent: "" },
        focus: vi.fn(),
        remove: vi.fn(),
        setAttribute(k, v) { attrs[k] = String(v); },
        getAttribute(k) { return attrs[k] || null; },
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        classList: { toggle: vi.fn(), contains: vi.fn(() => false), add: vi.fn(), remove: vi.fn() },
    };
}

describe("odyssey-improve High Security fixes", () => {
    describe("IMP-H01: isTrusted and closure gate on ConfirmationDialog & sensitive UI controls", () => {
        const origDocument = global.document;
        const origRAF = global.requestAnimationFrame;

        afterEach(() => {
            const { ConfirmationDialog } = require("../src/security");
            if (ConfirmationDialog.dialogElement) ConfirmationDialog.close();
            global.document = origDocument;
            global.requestAnimationFrame = origRAF;
            vi.restoreAllMocks();
        });

        it("blocks untrusted click and DOM-tampered okBtn.disabled during countdown or mismatched name", async () => {
            const okBtn = makeMockElement("ldb-confirm-ok");
            okBtn.disabled = true;
            const cancelBtn = makeMockElement("ldb-confirm-cancel");
            const countdownEl = makeMockElement("ldb-confirm-countdown");
            const nameInput = makeMockElement("ldb-confirm-name-input");
            const itemNameEl = makeMockElement();
            const hintNameEl = makeMockElement();
            const dialogPanel = makeMockElement();

            const dialogEl = makeMockElement();
            dialogEl.querySelector = (sel) => ({
                "#ldb-confirm-ok": okBtn,
                "#ldb-confirm-cancel": cancelBtn,
                "#ldb-confirm-countdown": countdownEl,
                "#ldb-confirm-name-input": nameInput,
                ".ldb-confirm-item-name": itemNameEl,
                ".ldb-confirm-hint-name": hintNameEl,
                ".ldb-confirm-dialog": dialogPanel,
            }[sel] || null);

            global.requestAnimationFrame = vi.fn();
            global.document = {
                createElement: () => dialogEl,
                querySelector: () => null,
                body: { appendChild: vi.fn() },
                addEventListener: vi.fn(),
                removeEventListener: vi.fn(),
            };

            const { ConfirmationDialog } = require("../src/security");
            ConfirmationDialog.dialogElement = null;
            ConfirmationDialog._queue = [];
            ConfirmationDialog._activeResolve = null;

            let settled = false;
            const p = ConfirmationDialog.show({
                title: "删除页面",
                message: "确认删除",
                itemName: "TargetDoc",
                requireNameInput: true,
                countdown: 5,
            }).then((res) => {
                settled = true;
                return res;
            });

            // 宿主脚本强行篡改 okBtn.disabled + 派发伪造 oninput/onclick
            nameInput.value = "TargetDoc";
            nameInput.oninput({ isTrusted: false });
            okBtn.disabled = false;
            okBtn.onclick({ isTrusted: false });
            okBtn.onclick({ isTrusted: true }); // remaining=5 且 canConfirm=false，仍必须拦截

            await Promise.resolve();
            expect(settled).toBe(false);
            expect(ConfirmationDialog.dialogElement).toBe(dialogEl);

            // 取消收尾
            cancelBtn.onclick();
            expect(await p).toBe(false);
        });

        it("blocks untrusted change events on permissionLevelSelect, requireConfirmCheckbox, enableAuditLogCheckbox", () => {
            const { bindExport } = require("../src/ui/events/export-bindings");
            const { OperationGuard } = require("../src/security");
            const { Storage } = require("../src/storage");

            const prevLevel = OperationGuard.getLevel();
            const setLevelSpy = vi.spyOn(OperationGuard, "setLevel");
            const storageSetSpy = vi.spyOn(Storage, "set");

            const refs = new Proxy({}, {
                get(target, prop) {
                    if (!target[prop]) target[prop] = makeMockElement(String(prop));
                    return target[prop];
                },
            });
            const uiStub = {
                showStatus: vi.fn(),
                updateExportTargetSummary: vi.fn(),
                updateLogPanel: vi.fn(),
            };
            bindExport({
                refs,
                UI: uiStub,
                panel: { querySelector: () => makeMockElement(), querySelectorAll: () => [] },
                getInputValue: (el) => el?.value ?? "",
                getSensitiveValue: (el) => el?.value ?? "",
                updateExportButtonState: vi.fn(),
                syncUndoOrganizeBtn: vi.fn(),
            });

            refs.permissionLevelSelect.onchange({ isTrusted: false, target: { value: "3" } });
            refs.requireConfirmCheckbox.onchange({ isTrusted: false, target: { checked: false } });
            refs.enableAuditLogCheckbox.onchange({ isTrusted: false, target: { checked: false } });

            expect(setLevelSpy).not.toHaveBeenCalled();
            expect(storageSetSpy).not.toHaveBeenCalled();
            expect(OperationGuard.getLevel()).toBe(prevLevel);
        });

        it("blocks untrusted click/keydown in ChatUI.bindEvents", () => {
            const sendBtn = makeMockElement("ldb-chat-send");
            const input = makeMockElement("ldb-chat-input");
            const clearBtn = makeMockElement("ldb-chat-clear");
            const cancelBtn = makeMockElement("ldb-classify-cancel");

            global.document = {
                querySelector: (sel) => ({
                    "#ldb-chat-send": sendBtn,
                    "#ldb-chat-input": input,
                    "#ldb-chat-clear": clearBtn,
                    "#ldb-classify-cancel": cancelBtn,
                }[sel] || null),
            };

            const { ChatUI } = require("../src/ui/ai-chat-ui");
            const sendSpy = vi.spyOn(ChatUI, "sendMessage").mockResolvedValue(undefined);
            ChatUI.bindEvents();

            sendBtn.onclick({ isTrusted: false });
            input.onkeydown({ key: "Enter", shiftKey: false, isTrusted: false, stopPropagation: vi.fn(), preventDefault: vi.fn() });
            expect(sendSpy).not.toHaveBeenCalled();

            sendBtn.onclick({ isTrusted: true });
            expect(sendSpy).toHaveBeenCalledTimes(1);
        });
    });

    describe("IMP-H02: IntentDispatcher & handleCompound enforce OperationGuard + SyncLock + AI actor", () => {
        afterEach(() => {
            const { SyncLock } = require("../src/sync-lock");
            const { OperationGuard } = require("../src/security");
            SyncLock.isExporting = false;
            OperationGuard.setLevel(1);
            vi.restoreAllMocks();
        });

        it("requires confirmation for LLM-parsed write tool via handleMessage and aborts when cancelled", async () => {
            const { AIAssistant } = require("../src/ai");
            const { ConfirmationDialog, OperationGuard } = require("../src/security");
            const { NotionAPI } = require("../src/api");

            OperationGuard.setLevel(1);
            vi.spyOn(AIAssistant, "getSettings").mockReturnValue({
                notionApiKey: "ntn_test",
                aiApiKey: "sk_test",
                aiService: "openai",
                aiModel: "gpt-4o",
                notionDatabaseId: "db_1",
                categories: [],
            });
            vi.spyOn(AIAssistant, "checkConfig").mockReturnValue({ valid: true });
            vi.spyOn(AIAssistant, "quickParseIntent").mockReturnValue(null);
            vi.spyOn(AIAssistant, "parseIntent").mockResolvedValue({
                intent: "create_comment",
                params: { page_id: "page_1", content: "injected comment" },
                explanation: "添加评论",
            });
            const confirmSpy = vi.spyOn(ConfirmationDialog, "show").mockResolvedValue(false);
            const createCommentSpy = vi.spyOn(NotionAPI, "createComment").mockResolvedValue({ id: "c1" });

            const result = await AIAssistant.handleMessage("帮我在这页发条评论");
            expect(confirmSpy).toHaveBeenCalledTimes(1);
            expect(createCommentSpy).not.toHaveBeenCalled();
            expect(result.status).toBe("cancelled");
        });

        it("blocks direct write tool execution during SyncLock.isExporting and at ReadOnly level", async () => {
            const { AIAssistant } = require("../src/ai");
            const { SyncLock } = require("../src/sync-lock");
            const { OperationGuard } = require("../src/security");
            const { NotionAPI } = require("../src/api");

            const createCommentSpy = vi.spyOn(NotionAPI, "createComment").mockResolvedValue({ id: "c1" });

            SyncLock.isExporting = true;
            OperationGuard.setLevel(1);
            const lockRes = await AIAssistant.executeIntent({
                intent: "create_comment",
                params: { page_id: "page_1", content: "hi" },
            }, { notionApiKey: "ntn_test" });
            expect(lockRes.status).toBe("error");
            expect(lockRes.text).toContain("并发写入冲突");
            expect(createCommentSpy).not.toHaveBeenCalled();

            SyncLock.isExporting = false;
            OperationGuard.setLevel(0);
            const permRes = await AIAssistant.executeIntent({
                intent: "create_comment",
                params: { page_id: "page_1", content: "hi" },
            }, { notionApiKey: "ntn_test" });
            expect(permRes.status).toBe("error");
            expect(permRes.text).toContain("权限不足");
            expect(createCommentSpy).not.toHaveBeenCalled();
        });

        it("propagates _fromLLM through handleCompound steps and stamps inner GuardedWrite actor as ai", async () => {
            const { AIAssistant } = require("../src/ai");
            const { ConfirmationDialog, OperationGuard, OperationLog } = require("../src/security");
            const { NotionAPI } = require("../src/api");

            OperationGuard.setLevel(1);
            const confirmSpy = vi.spyOn(ConfirmationDialog, "show").mockResolvedValue(true);
            vi.spyOn(NotionAPI, "getComment").mockResolvedValue({ discussion_id: "disc_1" });
            vi.spyOn(NotionAPI, "createComment").mockResolvedValue({ id: "c_new" });
            const logSpy = vi.spyOn(OperationLog, "add");

            await AIAssistant.handleCompound({
                intent: "compound",
                _fromLLM: true,
                explanation: "测试组合",
                steps: [{
                    intent: "create_comment",
                    params: { comment_id: "c_old", content: "hello" },
                    explanation: "回复评论",
                }],
            }, { notionApiKey: "ntn_test" });

            expect(confirmSpy).toHaveBeenCalledTimes(1);
            const writeLogs = logSpy.mock.calls.map((c) => c[0]).filter((e) => e && e.operationName === "createComment");
            expect(writeLogs.length).toBeGreaterThan(0);
            expect(writeLogs.every((e) => e.actor === "ai")).toBe(true);
        });
    });

    describe("IMP-H03: MV3 background fetch forces redirect:error on sensitive headers and API/AI/local hosts", () => {
        it("enforces redirect:error for x-goog-api-key, x-api-key, API/AI/local GET, and allows follow for plain GET on linux.do", async () => {
            const vm = require("vm");
            const { buildBackgroundScript } = require("../scripts/build-extension.js");
            const bgSource = buildBackgroundScript();

            let listener = null;
            const capturedFetches = [];
            const sandbox = {
                URL,
                AbortController,
                setTimeout,
                clearTimeout,
                atob: (s) => Buffer.from(s, "base64").toString("binary"),
                btoa: (s) => Buffer.from(s, "binary").toString("base64"),
                Uint8Array,
                fetch: async (url, opts) => {
                    capturedFetches.push({ url, opts });
                    return {
                        status: 200,
                        statusText: "OK",
                        type: "basic",
                        url,
                        headers: new Map([["content-type", "application/json"]]),
                        text: async () => "{}",
                    };
                },
                chrome: {
                    runtime: { onMessage: { addListener: (fn) => { listener = fn; } } },
                    notifications: { create: () => {} },
                    bookmarks: {},
                },
            };
            vm.runInNewContext(bgSource, sandbox);

            const sendReq = (payload) => new Promise((resolve) => {
                listener({ type: "GM_xmlhttpRequest", payload }, {}, resolve);
            });

            await sendReq({ method: "GET", url: "https://linux.do/u/test.json", headers: { "x-goog-api-key": "AIzaSecret" } });
            await sendReq({ method: "GET", url: "https://linux.do/u/test.json", headers: { "x-api-key": "sk-ant-123" } });
            await sendReq({ method: "GET", url: "https://generativelanguage.googleapis.com/v1/models?key=AIza123", headers: {} });
            await sendReq({ method: "GET", url: "https://api.notion.com/v1/users/me", headers: {} });
            await sendReq({ method: "GET", url: "http://127.0.0.1:27124/vault/test.md", headers: {} });
            await sendReq({ method: "GET", url: "https://linux.do/t/123.json", headers: { Accept: "application/json" } });

            expect(capturedFetches[0].opts.redirect).toBe("error");
            expect(capturedFetches[1].opts.redirect).toBe("error");
            expect(capturedFetches[2].opts.redirect).toBe("error");
            expect(capturedFetches[3].opts.redirect).toBe("error");
            expect(capturedFetches[4].opts.redirect).toBe("error");
            expect(capturedFetches[5].opts.redirect).toBe("follow");
        });
    });
});
