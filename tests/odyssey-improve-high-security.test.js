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
});
