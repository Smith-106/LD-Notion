"use strict";

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import vm from "vm";

const ErrorModel = require("../src/errors/ErrorModel");
const { DesignSystem } = require("../src/ui/design-system");
const { StyleManager } = require("../src/ui/style-manager");
const { Storage } = require("../src/storage");
const { CONFIG, MSG } = require("../src/config");
const { NotionOAuth } = require("../src/auth");
const { ConfirmationDialog, UndoManager } = require("../src/security");
const { renderPanel } = require("../src/ui/panel-template");
const { buildReportHtml, renderOnboardingChecklist, groupFailedItems } = require("../src/ui/report-onboarding");
const { UI } = require("../src/ui/main-ui");
const { ChatUI } = require("../src/ui/ai-chat-ui");
const { Icons } = require("../src/ui/icons");
const { AIAssistant, ChatState } = require("../src/ai");
const { runVerification: verifyContrastTokens, contrastRatio } = require("../scripts/verify-contrast-tokens");
const { buildPopupHtml, buildPopupScript, buildGmShim, buildContentScript } = require("../scripts/build-extension");

describe("M4: WCAG 2.2 AA 对比度、令牌清零与 forced-colors 门禁", () => {
    it("verify-contrast-tokens 全量校验通过（>=4.5:1、零原始色值、零硬编码 z-index、无裸 outline:none）", () => {
        const res = verifyContrastTokens();
        expect(res.errors).toEqual([]);
        expect(res.ok).toBe(true);
    });

    it("contrastRatio 数学计算符合 W3C 相对亮度定义", () => {
        expect(contrastRatio("#000000", "#ffffff")).toBeCloseTo(21, 1);
        expect(contrastRatio("#0f172a", "#60a5fa")).toBeGreaterThanOrEqual(7.0);
        expect(contrastRatio("#0f172a", "#c4b5fd")).toBeGreaterThanOrEqual(9.0);
        expect(contrastRatio("#fdfdff", "#2563eb")).toBeGreaterThanOrEqual(4.5);
        expect(contrastRatio("#fdfdff", "#b45309")).toBeGreaterThanOrEqual(4.5);
        expect(contrastRatio("#fdfdff", "#dc2626")).toBeGreaterThanOrEqual(4.5);
    });

    it("NotionOAuth.getStatus 返回语义令牌色值而非低对比硬编码 hex", () => {
        const st = NotionOAuth.getStatus();
        expect(st.color).toMatch(/^var\(--ldb-ui-/);
    });
});

describe("M4: DesignSystem 主题三态图标去歧义与全分支覆盖", () => {
    let darkMatches;
    let mediaChangeCb;
    let fakeRoot;
    let fakeBtn;
    let origQuerySelectorAll;

    beforeEach(() => {
        darkMatches = false;
        mediaChangeCb = null;
        DesignSystem._mediaQuery = null;
        DesignSystem._theme = "auto";
        Storage.remove(CONFIG.STORAGE_KEYS.THEME_PREFERENCE);

        fakeRoot = {
            attrs: {},
            setAttribute(k, v) { this.attrs[k] = v; },
            getAttribute(k) { return this.attrs[k]; },
        };
        fakeBtn = { textContent: "", title: "" };

        window.matchMedia = vi.fn(() => ({
            get matches() { return darkMatches; },
            addEventListener: (_ev, cb) => { mediaChangeCb = cb; },
            removeEventListener: vi.fn(),
        }));

        origQuerySelectorAll = document.querySelectorAll;
        document.querySelectorAll = (selector) => {
            if (selector === "[data-ldb-root]") return [fakeRoot];
            if (selector === ".ldb-theme-btn") return [fakeBtn];
            return [];
        };
    });

    afterEach(() => {
        document.querySelectorAll = origQuerySelectorAll;
        DesignSystem._mediaQuery = null;
        Storage.remove(CONFIG.STORAGE_KEYS.THEME_PREFERENCE);
    });

    it("三态循环 auto → light → dark → auto 拥有互斥图标与准确提示文案", () => {
        DesignSystem.initTheme();
        expect(DesignSystem._theme).toBe("auto");
        expect(fakeRoot.attrs["data-ldb-theme"]).toBe("light");
        expect(fakeBtn.textContent).toBe("🌗");
        expect(fakeBtn.title).toContain("自动");

        DesignSystem.toggleTheme();
        expect(DesignSystem._theme).toBe("light");
        expect(fakeRoot.attrs["data-ldb-theme"]).toBe("light");
        expect(fakeBtn.textContent).toBe("☀️");
        expect(fakeBtn.title).toContain("亮色");

        DesignSystem.toggleTheme();
        expect(DesignSystem._theme).toBe("dark");
        expect(fakeRoot.attrs["data-ldb-theme"]).toBe("dark");
        expect(fakeBtn.textContent).toBe("🌙");
        expect(fakeBtn.title).toContain("暗色");

        DesignSystem.toggleTheme();
        expect(DesignSystem._theme).toBe("auto");
        expect(fakeBtn.textContent).toBe("🌗");
    });

    it("auto 模式跟随系统 prefers-color-scheme 变化，显式 dark/light 模式不受系统变化覆盖", () => {
        darkMatches = true;
        DesignSystem.initTheme();
        expect(DesignSystem.getEffectiveTheme()).toBe("dark");
        expect(fakeRoot.attrs["data-ldb-theme"]).toBe("dark");

        darkMatches = false;
        mediaChangeCb();
        expect(fakeRoot.attrs["data-ldb-theme"]).toBe("light");

        DesignSystem.setTheme("dark");
        expect(Storage.get(CONFIG.STORAGE_KEYS.THEME_PREFERENCE)).toBe("dark");
        expect(DesignSystem.getEffectiveTheme()).toBe("dark");
        darkMatches = false;
        mediaChangeCb();
        expect(fakeRoot.attrs["data-ldb-theme"]).toBe("dark");

        DesignSystem.applyTheme();
        expect(fakeRoot.attrs["data-ldb-theme"]).toBe("dark");
    });

    it("ensureBase 与 ensureChat 注入对应 STYLE_ID", () => {
        const injectSpy = vi.spyOn(StyleManager, "injectOnce").mockImplementation(() => {});
        DesignSystem.ensureBase();
        DesignSystem.ensureChat();
        expect(injectSpy).toHaveBeenCalledWith(DesignSystem.STYLE_IDS.BASE, expect.stringContaining("--ldb-ui-on-accent"));
        expect(injectSpy).toHaveBeenCalledWith(DesignSystem.STYLE_IDS.CHAT, expect.stringContaining(".ldb-chat-container"));
        injectSpy.mockRestore();
    });
});

describe("M4: ErrorModel 边界条件与变异锁定", () => {
    it("覆盖续签冷却、status 回退、authCode 细分、400/409、429 计数、TimeoutError、statusCode=0 与 500 边界", () => {
        const cd = ErrorModel.classifyError({ isRefreshCooldown: true, statusCode: 401 });
        expect(cd.kind).toBe("transient");
        expect(cd.retryable).toBe(true);

        // 非布尔 true 不触发冷却分支
        expect(ErrorModel.classifyError({ isRefreshCooldown: 1, statusCode: 401 }).kind).toBe("auth");

        // status 字段兜底
        expect(ErrorModel.classifyError({ status: 403 }).kind).toBe("permission");

        // authCode 细粒度 action 区分
        const emptyUx = ErrorModel.classifyError({ statusCode: 401, authCode: "empty_token" });
        const fmtUx = ErrorModel.classifyError({ statusCode: 401, authCode: "format_suspect" });
        const invalidUx = ErrorModel.classifyError({ statusCode: 401, authCode: "invalid_bearer_token" });
        const unauthUx = ErrorModel.classifyError({ statusCode: 401, authCode: "unauthorized" });
        const clientUx = ErrorModel.classifyError({ statusCode: 401, authCode: "invalid_client" });
        const generic401 = ErrorModel.classifyError({ statusCode: 401 });
        expect(emptyUx.action).toContain("粘贴");
        expect(fmtUx.action).toContain("Copy");
        expect(invalidUx.action).toContain("失效");
        expect(unauthUx.action).toBe(invalidUx.action);
        expect(clientUx.action).toBe(invalidUx.action);
        expect(generic401.action).not.toBe(emptyUx.action);
        expect(generic401.action).not.toBe(fmtUx.action);

        // 429 retryCount 0 vs >0
        const rl0 = ErrorModel.classifyError({ statusCode: 429, retryCount: 0 });
        const rl2 = ErrorModel.classifyError({ statusCode: 429, retryCount: 2 });
        expect(rl0.action).not.toContain("自动重试");
        expect(rl2.action).toContain("2");

        // 400 vs 409 action 区分
        const s400 = ErrorModel.classifyError({ statusCode: 400 });
        const s409 = ErrorModel.classifyError({ statusCode: 409 });
        expect(s400.action).not.toBe(s409.action);
        expect(s409.action).toContain("属性类型");

        // TimeoutError name 检测与网络 statusCode === 0 检测
        expect(ErrorModel.classifyError({ name: "TimeoutError", message: "boom" }).kind).toBe("timeout");
        expect(ErrorModel.classifyError({ message: "网络连接中断" }).kind).toBe("timeout");
        const net = ErrorModel.classifyError({ statusCode: 0, message: "ECONNREFUSED" });
        expect(net.kind).toBe("network");
        expect(net.retryable).toBe(true);

        // 499 vs 500 边界
        expect(ErrorModel.classifyError({ statusCode: 499 }).kind).toBe("unknown");
        expect(ErrorModel.classifyError({ statusCode: 500 }).kind).toBe("server");
        expect(ErrorModel.classifyError(null).kind).toBe("unknown");
    });

    it("summarize 尊重已有 ux 并在缺失 message 时回退「未知错误」", () => {
        const pre = { message: "自定义故障", ux: { kind: "custom", retryable: false, action: "手动修复" } };
        expect(ErrorModel.summarize(pre)).toBe("自定义故障（手动修复）");
        const noMsg = ErrorModel.summarize({ statusCode: 403 });
        expect(noMsg).toContain("未知错误");
        expect(noMsg).toContain("权限");
    });
});

describe("M4: ConfirmationDialog 焦点陷阱/还原与 UndoManager 无障碍+悬停暂停", () => {
    function createMockNode(id, tag = "div") {
        const listeners = {};
        const attrs = {};
        const classes = new Set();
        return {
            id,
            tagName: tag.toUpperCase(),
            style: {},
            disabled: false,
            isConnected: true,
            value: "",
            textContent: "",
            innerHTML: "",
            _listeners: listeners,
            _attrs: attrs,
            focusCount: 0,
            setAttribute(k, v) { attrs[k] = String(v); },
            getAttribute(k) { return attrs[k] ?? null; },
            addEventListener(ev, fn) { (listeners[ev] = listeners[ev] || []).push(fn); },
            removeEventListener(ev, fn) {
                listeners[ev] = (listeners[ev] || []).filter((h) => h !== fn);
            },
            dispatch(ev, payload = {}) {
                (listeners[ev] || []).forEach((fn) => fn(payload));
            },
            focus() {
                this.focusCount++;
                document.activeElement = this;
            },
            remove() { this.isConnected = false; },
            classList: {
                add(c) { classes.add(c); },
                remove(c) { classes.delete(c); },
                contains(c) { return classes.has(c); },
            },
        };
    }

    let origCreateElement;
    let origAppendChild;
    let origQuerySelector;
    let origAddDocListener;
    let origRemoveDocListener;
    let origActiveElement;
    let origRaf;
    let docKeydownHandlers;

    beforeEach(() => {
        origCreateElement = document.createElement;
        origAppendChild = document.body.appendChild;
        origQuerySelector = document.querySelector;
        origAddDocListener = document.addEventListener;
        origRemoveDocListener = document.removeEventListener;
        origActiveElement = document.activeElement;
        origRaf = globalThis.requestAnimationFrame;
        globalThis.requestAnimationFrame = (cb) => { if (typeof cb === "function") cb(); return 1; };
        docKeydownHandlers = [];

        document.addEventListener = (ev, fn) => {
            if (ev === "keydown") docKeydownHandlers.push(fn);
        };
        document.removeEventListener = (ev, fn) => {
            if (ev === "keydown") docKeydownHandlers = docKeydownHandlers.filter((h) => h !== fn);
        };
        document.body.appendChild = vi.fn();
        document.querySelector = (sel) => {
            if (sel === "[data-ldb-theme]") {
                return { getAttribute: () => "dark" };
            }
            return null;
        };

        ConfirmationDialog.dialogElement = null;
        ConfirmationDialog._queue = [];
        ConfirmationDialog._activeResolve = null;
        UndoManager.clear();
    });

    afterEach(() => {
        if (ConfirmationDialog.dialogElement) ConfirmationDialog.close();
        UndoManager.clear();
        document.createElement = origCreateElement;
        document.body.appendChild = origAppendChild;
        document.querySelector = origQuerySelector;
        document.addEventListener = origAddDocListener;
        document.removeEventListener = origRemoveDocListener;
        document.activeElement = origActiveElement;
        if (origRaf === undefined) delete globalThis.requestAnimationFrame;
        else globalThis.requestAnimationFrame = origRaf;
        vi.useRealTimers();
    });

    it("ConfirmationDialog 绑定 <label for>、循环 Tab 焦点陷阱并在关闭后还原焦点", async () => {
        const triggerBtn = createMockNode("trigger-btn", "button");
        document.activeElement = triggerBtn;

        const nameInput = createMockNode("ldb-confirm-name-input", "input");
        const cancelBtn = createMockNode("ldb-confirm-cancel", "button");
        const okBtn = createMockNode("ldb-confirm-ok", "button");
        okBtn.disabled = false;
        const panelEl = createMockNode("panel-inner", "div");
        const countdownEl = createMockNode("ldb-confirm-countdown", "span");
        countdownEl.parentElement = okBtn;

        let capturedInnerHtml = "";
        const dialogNode = createMockNode("dialog-overlay", "div");
        Object.defineProperty(dialogNode, "innerHTML", {
            get: () => capturedInnerHtml,
            set: (v) => { capturedInnerHtml = v; },
        });
        dialogNode.querySelector = (sel) => ({
            "#ldb-confirm-name-input": nameInput,
            "#ldb-confirm-cancel": cancelBtn,
            "#ldb-confirm-ok": okBtn,
            "#ldb-confirm-countdown": countdownEl,
            ".ldb-confirm-dialog": panelEl,
        })[sel] || null;
        dialogNode.querySelectorAll = () => [nameInput, cancelBtn, okBtn];
        document.createElement = () => dialogNode;

        const promise = ConfirmationDialog.show({
            title: "删除确认",
            message: "将永久归档",
            itemName: "Demo",
            requireNameInput: true,
            countdown: 0,
        });

        expect(capturedInnerHtml).toContain('<label for="ldb-confirm-name-input">');
        expect(panelEl.getAttribute("data-ldb-theme")).toBe("dark");
        expect(document.activeElement).toBe(nameInput);

        // Shift+Tab 从首个可聚焦元素循环到末尾
        let prevented = false;
        docKeydownHandlers.forEach((h) => h({ key: "Tab", shiftKey: true, preventDefault: () => { prevented = true; } }));
        expect(prevented).toBe(true);
        expect(document.activeElement).toBe(okBtn);

        // Tab 从末尾元素循环回首个元素
        prevented = false;
        docKeydownHandlers.forEach((h) => h({ key: "Tab", shiftKey: false, preventDefault: () => { prevented = true; } }));
        expect(prevented).toBe(true);
        expect(document.activeElement).toBe(nameInput);

        // Escape 关闭并还原焦点到原触发按钮
        docKeydownHandlers.forEach((h) => h({ key: "Escape" }));
        await expect(promise).resolves.toBe(false);
        expect(triggerBtn.focusCount).toBe(1);
    });

    it("UndoManager.showToast 设置 ARIA 语义、同步主题，并在 mouseenter/mouseleave 时暂停/恢复倒计时", () => {
        vi.useFakeTimers();
        const barEl = createMockNode("bar", "div");
        const undoBtn = createMockNode("ldb-undo-action", "button");
        const toastNode = createMockNode("toast", "div");
        toastNode.querySelector = (sel) => ({
            "#ldb-undo-action": undoBtn,
            ".ldb-undo-progress-bar": barEl,
        })[sel] || null;
        document.createElement = () => toastNode;

        UndoManager.register({ description: "已归档测试项", undoAction: vi.fn() });

        expect(toastNode.getAttribute("role")).toBe("status");
        expect(toastNode.getAttribute("aria-live")).toBe("polite");
        expect(toastNode.getAttribute("aria-atomic")).toBe("true");
        expect(toastNode.getAttribute("data-ldb-theme")).toBe("dark");

        // 经过 2s 后悬停暂停
        vi.advanceTimersByTime(2000);
        toastNode.dispatch("mouseenter");
        expect(barEl.style.animationPlayState).toBe("paused");
        const remainingPaused = UndoManager.getRemainingTime();
        expect(remainingPaused).toBeGreaterThanOrEqual(2900);

        // 悬停期间推进 10s 不应过期清空
        vi.advanceTimersByTime(10000);
        expect(UndoManager.hasPending()).toBe(true);

        // 移出恢复倒计时并在剩余时间后自动清空
        toastNode.dispatch("mouseleave");
        expect(barEl.style.animationPlayState).toBe("running");
        vi.advanceTimersByTime(remainingPaused + 50);
        expect(UndoManager.hasPending()).toBe(false);
    });
});

describe("M4: panel-template 表单无障碍关联、aria-live 与 20 步上限", () => {
    it("全部 <label> 均已关联控件（for 指向有效 id 或包裹控件），且无 24 步失配", () => {
        const html = renderPanel("测试助手");
        const idMatches = new Set(Array.from(html.matchAll(/\bid="([^"]+)"/g), (m) => m[1]));
        const labelRegex = /<label\b([^>]*)>([\s\S]*?)<\/label>/g;
        let m;
        let labelCount = 0;
        while ((m = labelRegex.exec(html)) !== null) {
            labelCount++;
            const attrs = m[1];
            const inner = m[2];
            const forMatch = attrs.match(/\bfor="([^"]+)"/);
            const wrapsControl = /<(input|select|textarea)\b/i.test(inner);
            expect(Boolean(forMatch) || wrapsControl, `未关联 label: ${m[0]}`).toBe(true);
            if (forMatch) {
                expect(idMatches.has(forMatch[1]), `label[for="${forMatch[1]}"] 目标 ID 不存在`).toBe(true);
            }
        }
        expect(labelCount).toBeGreaterThanOrEqual(30);

        // 动态状态容器均含 aria-live="polite"
        for (const id of [
            "ldb-bookmark-auto-import-status",
            "ldb-auto-import-status",
            "ldb-update-check-status",
            "ldb-oauth-status",
            "ldb-config-status",
            "ldb-ai-test-status",
            "ldb-self-check-result",
            "ldb-ai-traces-result",
        ]) {
            expect(html).toMatch(new RegExp(`id="${id}"[^>]*aria-live="polite"`));
        }

        // Agent 步数上限与 agent-executor 20 步对齐
        expect(html).toContain('<option value="20">20 步 (极限)</option>');
        expect(html).not.toContain('24 步');

        // 首次配置检查清单、Stop 按钮与初始 roving tabindex
        expect(html).toContain('id="ldb-onboarding-checklist"');
        expect(html).toContain('id="ldb-chat-stop"');
        expect(html).toContain('data-tab="bookmarks" role="tab" aria-selected="true" tabindex="0"');
        expect(html).toContain('data-tab="settings" role="tab" aria-selected="false" tabindex="-1"');
    });
});

describe("M4: 首次引导清单、分组可恢复报告、键盘复制、一键重试与 AI Stop", () => {
    it("renderOnboardingChecklist 在未配置、仅鉴权无库、已完成与已关闭状态下正确渲染", () => {
        const container = {
            style: {},
            innerHTML: "",
            querySelector: () => null,
        };
        const shown1 = renderOnboardingChecklist({
            container,
            hasAuth: true,
            isOAuth: true,
            hasTarget: false,
            hasVisibleDatabases: false,
            hasExportedAny: false,
        });
        expect(shown1).toBe(true);
        expect(container.style.display).toBe("block");
        expect(container.innerHTML).toContain(MSG.WORKSPACE_NO_DATABASES_HINT.replace(/^。/, ""));

        // 三步全完成时自动隐藏
        const shownDone = renderOnboardingChecklist({
            container,
            hasAuth: true,
            hasTarget: true,
            hasExportedAny: true,
        });
        expect(shownDone).toBe(false);
        expect(container.style.display).toBe("none");

        // 手动关闭后保持隐藏
        const shownDismissed = renderOnboardingChecklist({
            container,
            dismissed: true,
            hasAuth: false,
        });
        expect(shownDismissed).toBe(false);
    });

    it("buildReportHtml 按 ErrorModel 分组并输出键盘可聚焦错误项与一键重试按钮", () => {
        const failed = [
            { id: "1", title: "条目A", error: "rate limited", statusCode: 429 },
            { id: "2", title: "条目B", error: "not found", statusCode: 404 },
            { id: "3", title: "条目C", error: "rate limited again", statusCode: 429 },
        ];
        const groups = groupFailedItems(failed);
        expect(groups.map((g) => g.kind)).toEqual(["rate_limit", "not_found"]);
        expect(groups[0].items).toHaveLength(2);

        const html = buildReportHtml({ success: [], failed, skipped: [] });
        expect(html).toContain('data-error-kind="rate_limit"');
        expect(html).toContain('data-error-kind="not_found"');
        expect(html).toContain('class="ldb-btn ldb-btn-secondary ldb-retry-failed-btn"');
        expect(html).toContain('tabindex="0" role="button"');
    });

    it("UI.retryFailedExport 仅勾选失败项并重新触发导出按钮", () => {
        const exportClick = vi.fn();
        UI.bookmarks = [
            { id: "101", title: "成功项", url: "https://linux.do/t/101" },
            { id: "102", title: "失败项", url: "https://linux.do/t/102" },
        ];
        UI.getBookmarkKey = (b) => `linuxdo:${b.id}`;
        UI.updateSelectCount = vi.fn();
        UI.refs = {
            bookmarkList: { querySelectorAll: () => [] },
            exportBtn: { disabled: true, click: exportClick },
        };

        const count = UI.retryFailedExport([{ id: "102", title: "失败项" }]);
        expect(count).toBe(1);
        expect(Array.from(UI.selectedBookmarks)).toEqual(["linuxdo:102"]);
        expect(UI.refs.exportBtn.disabled).toBe(false);
        expect(exportClick).toHaveBeenCalledTimes(1);
    });

    it("ChatUI 发送期间展示 #ldb-chat-stop 并在点击时调用 AIAssistant.abortActiveRun()", async () => {
        let resolveHandle;
        const abortSpy = vi.spyOn(AIAssistant, "abortActiveRun").mockImplementation(() => true);
        const handleSpy = vi.spyOn(AIAssistant, "handleMessage").mockImplementation(() => new Promise((r) => {
            resolveHandle = r;
        }));
        const isErrSpy = vi.spyOn(AIAssistant, "_isErrorResult").mockReturnValue(false);

        const inputEl = { value: "帮我总结", disabled: false, style: {}, focus: vi.fn() };
        const sendBtn = { disabled: false, onclick: null };
        const stopBtn = { disabled: false, style: { display: "none" }, onclick: null };
        const root = {
            querySelector: (sel) => ({
                "#ldb-chat-input": inputEl,
                "#ldb-chat-send": sendBtn,
                "#ldb-chat-stop": stopBtn,
            })[sel] || null,
        };
        ChatState.messages = [];
        ChatState.isProcessing = false;
        ChatUI.setRoot(root);
        ChatUI.bindEvents();

        const runPromise = ChatUI.sendMessage();
        expect(stopBtn.style.display).toBe("inline-flex");
        expect(sendBtn.disabled).toBe(true);

        stopBtn.onclick({ isTrusted: true });
        expect(abortSpy).toHaveBeenCalledTimes(1);

        resolveHandle("已中止");
        await runPromise;
        expect(stopBtn.style.display).toBe("none");
        expect(sendBtn.disabled).toBe(false);

        abortSpy.mockRestore();
        handleSpy.mockRestore();
        isErrSpy.mockRestore();
    });
});

describe("M4: Extension Popup 主题令牌、OAuth 识别与跨页握手对等", () => {
    it("popup.html 使用 --ldb-ui-* 令牌、暗色主题与 forced-colors 焦点保护", () => {
        const html = buildPopupHtml();
        expect(html).toContain("--ldb-ui-surface");
        expect(html).toContain(':root[data-ldb-theme="dark"]');
        expect(html).toContain("@media (forced-colors: active)");
        expect(html).toContain('aria-live="polite"');
    });

    it("popup.js 识别 OAuth 授权状态、同步主题并通过持久化意图 + onUpdated 握手替代盲等 setTimeout(900)", async () => {
        const popupCode = buildPopupScript();
        expect(popupCode).not.toContain("900");

        const listeners = {};
        const storageWrites = [];
        const sentMessages = [];
        let tabUpdatedHandler = null;
        const closeFn = vi.fn();
        const rootAttrs = {};

        const els = {};
        const makeEl = (id) => {
            els[id] = {
                id,
                textContent: "",
                classes: new Set(),
                classList: { add(c) { els[id].classes.add(c); } },
                addEventListener: (ev, fn) => { listeners[`${id}:${ev}`] = fn; },
            };
            return els[id];
        };

        const sandbox = {
            URL,
            Date,
            console,
            setTimeout: () => 123,
            clearTimeout: vi.fn(),
            window: { close: closeFn },
            document: {
                documentElement: {
                    setAttribute: (k, v) => { rootAttrs[k] = v; },
                    removeAttribute: (k) => { delete rootAttrs[k]; },
                },
                addEventListener: (ev, fn) => { listeners[`doc:${ev}`] = fn; },
                getElementById: (id) => els[id] || makeEl(id),
            },
            chrome: {
                storage: {
                    local: {
                        get: async () => ({
                            ldb_notion_auth_mode: "oauth",
                            ldb_notion_oauth_access_token: "at_live",
                            ldb_notion_oauth_refresh_token: "rt_live",
                            ldb_notion_oauth_workspace_name: "TeamWS",
                            ldb_theme_preference: "dark",
                        }),
                        set: (obj) => storageWrites.push(obj),
                    },
                },
                bookmarks: { getTree: async () => [] },
                tabs: {
                    query: (_q, cb) => cb([{ id: 5, url: "https://example.com/news" }]),
                    sendMessage: (tabId, msg, cb) => { sentMessages.push({ tabId, msg }); if (cb) cb(); },
                    create: (_opts, cb) => cb({ id: 88 }),
                    onUpdated: {
                        addListener: (fn) => { tabUpdatedHandler = fn; },
                        removeListener: vi.fn(),
                    },
                },
            },
        };

        vm.createContext(sandbox);
        vm.runInContext(popupCode, sandbox);
        await listeners["doc:DOMContentLoaded"]();

        // 1. 主题同步与 OAuth 状态识别
        expect(rootAttrs["data-ldb-theme"]).toBe("dark");
        expect(els["notion-dot"].classes.has("ok")).toBe(true);
        expect(els["notion-status"].textContent).toContain("OAuth 已授权");

        // 2. 非 linux.do 页面点击导入书签：先持久化意图，再等待 tab complete 握手投递
        listeners["import-bookmarks:click"]();
        expect(storageWrites.length).toBe(1);
        expect(storageWrites[0].ldb_pending_popup_action.action).toBe("import-bookmarks");
        expect(sentMessages).toEqual([]);
        expect(typeof tabUpdatedHandler).toBe("function");

        // 模拟目标 Tab 加载完成
        tabUpdatedHandler(88, { status: "complete" });
        expect(sentMessages).toHaveLength(1);
        expect(sentMessages[0].tabId).toBe(88);
        expect(sentMessages[0].msg.type).toBe("LD_NOTION_IMPORT_BOOKMARKS");
        expect(closeFn).toHaveBeenCalledTimes(1);
    });

    it("content-runtime 启动时消费持久化 ldb_pending_popup_action 并按 actionId 去重", async () => {
        const shim = buildGmShim("3.18.0");
        const content = buildContentScript({ gmShim: shim, patchedBody: "" });
        const removedKeys = [];
        let messageListener = null;
        const handled = [];

        const sandbox = {
            console,
            Date,
            Object,
            Array,
            String,
            Number,
            Boolean,
            Promise,
            setTimeout,
            clearTimeout,
            location: { protocol: "https:", hostname: "linux.do", href: "https://linux.do/" },
            window: { addEventListener: () => {}, dispatchEvent: () => {}, location: { origin: "https://linux.do" } },
            document: { addEventListener: () => {} },
            chrome: {
                storage: {
                    local: {
                        get: (_k, cb) => cb({
                            ldb_pending_popup_action: {
                                action: "import-bookmarks",
                                actionId: "act-42",
                                ts: Date.now(),
                            },
                        }),
                        set: (_o, cb) => cb && cb(),
                        remove: (k) => removedKeys.push(k),
                    },
                    onChanged: { addListener: () => {} },
                },
                runtime: {
                    id: "ext-1",
                    onMessage: { addListener: (fn) => { messageListener = fn; } },
                },
            },
        };
        sandbox.globalThis = sandbox;
        sandbox.__LD_NOTION_HANDLE_POPUP_ACTION__ = (detail) => handled.push(detail);

        vm.createContext(sandbox);
        vm.runInContext(content, sandbox);
        await new Promise((r) => setTimeout(r, 15));

        expect(removedKeys).toContain("ldb_pending_popup_action");
        expect(handled).toEqual([{ action: "import-bookmarks" }]);

        // 同 actionId 的晚到 onMessage 不得重复触发
        const sendResp = vi.fn();
        messageListener({ type: "LD_NOTION_IMPORT_BOOKMARKS", actionId: "act-42" }, { id: "ext-1" }, sendResp);
        expect(handled).toHaveLength(1);
        expect(sendResp).toHaveBeenCalledWith({ ok: true });
    });
});

describe("UI 美化升级：统一 SVG 图标、真实 DOM 主题图标与 ChatUI Markdown 排版", () => {
    it("Icons.svg 与 Icons.chevron 输出统一线性 SVG 且标记 aria-hidden", () => {
        const icon = Icons.svg("sparkles", 16, "custom-cls");
        expect(icon).toContain('<svg class="ldb-svg-icon custom-cls" width="16" height="16"');
        expect(icon).toContain('aria-hidden="true"');
        expect(icon).toContain('stroke="currentColor"');
        const chevron = Icons.chevron("test-arrow");
        expect(chevron).toContain('class="ldb-arrow" id="test-arrow"');
        expect(chevron).toContain("<svg");
    });

    it("DesignSystem 在真实 DOM 按钮上渲染 SVG 主题图标并写入 data-theme-mode 与 aria-label", () => {
        const attrs = {};
        const realLikeBtn = {
            innerHTML: "",
            textContent: "",
            title: "",
            setAttribute(k, v) { attrs[k] = v; },
            getAttribute(k) { return attrs[k]; },
        };
        const fakeRoot = {
            attrs: {},
            setAttribute(k, v) { this.attrs[k] = v; },
        };
        const origQsa = document.querySelectorAll;
        const origMm = window.matchMedia;
        window.matchMedia = vi.fn(() => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
        document.querySelectorAll = (sel) => {
            if (sel === "[data-ldb-root]") return [fakeRoot];
            if (sel === ".ldb-theme-btn") return [realLikeBtn];
            return [];
        };
        try {
            DesignSystem._mediaQuery = null;
            DesignSystem.setTheme("auto");
            expect(realLikeBtn.innerHTML).toContain("<svg");
            expect(attrs["data-theme-mode"]).toBe("auto");
            expect(attrs["aria-label"]).toContain("自动");
            const autoSvg = realLikeBtn.innerHTML;

            DesignSystem.setTheme("light");
            expect(attrs["data-theme-mode"]).toBe("light");
            expect(realLikeBtn.innerHTML).not.toBe(autoSvg);

            DesignSystem.setTheme("dark");
            expect(attrs["data-theme-mode"]).toBe("dark");
            expect(realLikeBtn.innerHTML).not.toBe(autoSvg);
        } finally {
            document.querySelectorAll = origQsa;
            window.matchMedia = origMm;
            DesignSystem._mediaQuery = null;
            Storage.remove(CONFIG.STORAGE_KEYS.THEME_PREFERENCE);
        }
    });

    it("ChatUI.safeMarkdown 支持围栏代码块、行内代码与加粗，同时严格防 XSS", () => {
        const md = [
            "请参考 **配置示例** 与 `npm test`：",
            "```js",
            "const x = '<script>alert(1)</script>';",
            "```",
            '<img src=x onerror="alert(2)">',
        ].join("\n");
        const html = ChatUI.safeMarkdown(md);
        expect(html).toContain("<strong>配置示例</strong>");
        expect(html).toContain("<code>npm test</code>");
        expect(html).toContain('<pre class="ldb-chat-codeblock"><code>');
        expect(html).not.toContain("<script>");
        expect(html).not.toContain("<img");
        expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
        expect(html).toContain("&lt;img src=x onerror=&quot;alert(2)&quot;&gt;");
    });

    it("DesignSystem 可调字号支持钳制、步进、预设循环、持久化与 DOM 控件同步", () => {
        Storage.remove(CONFIG.STORAGE_KEYS.FONT_SCALE);
        expect(DesignSystem.normalizeFontScale("0.2")).toBe(DesignSystem.FONT_SCALE_MIN);
        expect(DesignSystem.normalizeFontScale("3.5")).toBe(DesignSystem.FONT_SCALE_MAX);
        expect(DesignSystem.normalizeFontScale("not-a-number")).toBe(DesignSystem.FONT_SCALE_DEFAULT);

        const cssProps = {};
        const fontBtn = { title: "", attrs: {}, setAttribute(k, v) { this.attrs[k] = v; } };
        const rangeEl = { value: "100" };
        const valueEl = { textContent: "" };
        const decBtn = {};
        const incBtn = {};
        const presetBtns = [0.9, 1, 1.15, 1.3].map((v) => ({
            attrs: { "data-ldb-font-preset": String(v) },
            active: false,
            getAttribute(k) { return this.attrs[k]; },
            setAttribute(k, val) { this.attrs[k] = val; },
            classList: { toggle(cls, on) { if (cls === "active") this._active = on; } },
        }));
        const rootEl = {
            setAttribute: () => {},
            style: { setProperty: (k, v) => { cssProps[k] = v; } },
            querySelectorAll: (sel) => {
                if (sel === ".ldb-font-btn") return [fontBtn];
                if (sel === "[data-ldb-font-preset]") return presetBtns;
                return [];
            },
            querySelector: (sel) => {
                if (sel === "#ldb-font-scale-range") return rangeEl;
                if (sel === "#ldb-font-scale-value") return valueEl;
                if (sel === "#ldb-font-scale-dec") return decBtn;
                if (sel === "#ldb-font-scale-inc") return incBtn;
                return null;
            },
        };
        const origQsa = document.querySelectorAll;
        document.querySelectorAll = (sel) => {
            if (sel === "[data-ldb-root]") return [rootEl];
            if (sel === ".ldb-font-btn") return [fontBtn];
            if (sel === "[data-ldb-font-preset]") return presetBtns;
            return [];
        };
        try {
            DesignSystem.setFontScale(1);
            DesignSystem.bindFontControls(rootEl);
            expect(cssProps["--ldb-ui-font-scale"]).toBe("1");
            expect(valueEl.textContent).toBe("100%（标准）");

            // 顶栏按钮预设循环：1 -> 1.15 -> 1.3 -> 0.9 -> 1
            fontBtn.onclick();
            expect(DesignSystem.getFontScale()).toBe(1.15);
            expect(Storage.get(CONFIG.STORAGE_KEYS.FONT_SCALE)).toBe("1.15");
            expect(cssProps["--ldb-ui-font-scale"]).toBe("1.15");
            expect(rangeEl.value).toBe("115");

            fontBtn.onclick();
            expect(DesignSystem.getFontScale()).toBe(1.3);
            fontBtn.onclick();
            expect(DesignSystem.getFontScale()).toBe(0.9);
            fontBtn.onclick();
            expect(DesignSystem.getFontScale()).toBe(1);

            // A+ / A- 步进与滑块联动
            incBtn.onclick();
            expect(DesignSystem.getFontScale()).toBe(1.05);
            decBtn.onclick();
            expect(DesignSystem.getFontScale()).toBe(1);
            rangeEl.oninput({ target: { value: "125" } });
            expect(DesignSystem.getFontScale()).toBe(1.25);
            expect(valueEl.textContent).toBe("125%");
            presetBtns[3].onclick();
            expect(DesignSystem.getFontScale()).toBe(1.3);
            expect(presetBtns[3].attrs["aria-pressed"]).toBe("true");
        } finally {
            document.querySelectorAll = origQsa;
            DesignSystem.setFontScale(1);
            Storage.remove(CONFIG.STORAGE_KEYS.FONT_SCALE);
        }
    });
});
