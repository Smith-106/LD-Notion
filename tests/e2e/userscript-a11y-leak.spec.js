"use strict";

const fs = require("fs");
const path = require("path");
const { test, expect } = require("@playwright/test");

const ROOT = path.resolve(__dirname, "../..");
const USERSCRIPT_PATH = path.join(ROOT, "LinuxDo-Bookmarks-to-Notion.user.js");
const PKG_VERSION = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8")).version;

function loadUserscriptWithE2EHook() {
    const raw = fs.readFileSync(USERSCRIPT_PATH, "utf8");
    const anchor = "\n  main();\n    // [LD-NOTION-BUILD:USER_SCRIPT_BODY_END]";
    if (!raw.includes(anchor)) {
        throw new Error("Userscript bundle missing expected main() anchor before USER_SCRIPT_BODY_END");
    }
    const replacement = [
        "",
        "  globalThis.__LD_E2E__ = { UI, ConfirmationDialog, NotionOAuth, Storage, CONFIG, SyncState, UndoManager };",
        "  main();",
        "    // [LD-NOTION-BUILD:USER_SCRIPT_BODY_END]",
    ].join("\n");
    return raw.replace(anchor, replacement);
}

function createGmShimInitScript(seedStore = {}, xhrResponseMap = {}) {
    return ({ seed, xhrMap, version }) => {
        const store = Object.assign({}, seed || {});
        const listeners = new Map();
        let nextListenerId = 1;

        window.__GM_STORE__ = store;
        window.__GM_NOTIFICATIONS__ = [];
        window.__GM_XHR_CALLS__ = [];

        window.GM_info = {
            scriptHandler: "Tampermonkey",
            script: { name: "LD-Notion", version: version || "0.0.0" },
        };
        window.GM_getValue = (key, defaultValue) => (
            Object.prototype.hasOwnProperty.call(store, key) ? store[key] : defaultValue
        );
        window.GM_setValue = (key, value) => {
            const oldValue = store[key];
            store[key] = value;
            for (const entry of listeners.values()) {
                if (entry.key === key) {
                    try { entry.cb(key, oldValue, value, false); } catch (_) { /* ignore */ }
                }
            }
        };
        window.GM_deleteValue = (key) => {
            const oldValue = store[key];
            delete store[key];
            for (const entry of listeners.values()) {
                if (entry.key === key) {
                    try { entry.cb(key, oldValue, undefined, false); } catch (_) { /* ignore */ }
                }
            }
        };
        window.GM_listValues = () => Object.keys(store);
        window.GM_addStyle = (css) => {
            const style = document.createElement("style");
            style.textContent = String(css || "");
            (document.head || document.documentElement).appendChild(style);
            return style;
        };
        window.GM_addValueChangeListener = (key, cb) => {
            const id = nextListenerId++;
            listeners.set(id, { key, cb });
            return id;
        };
        window.GM_removeValueChangeListener = (id) => {
            listeners.delete(id);
        };
        window.GM_notification = (opts) => {
            window.__GM_NOTIFICATIONS__.push(opts);
        };
        window.GM_xmlhttpRequest = (opts = {}) => {
            const url = String(opts.url || "");
            window.__GM_XHR_CALLS__.push({ url, method: opts.method || "GET" });
            let matched = null;
            for (const [needle, payload] of Object.entries(xhrMap || {})) {
                if (url.includes(needle)) {
                    matched = payload;
                    break;
                }
            }
            const status = matched && typeof matched.status === "number" ? matched.status : 200;
            const body = matched && matched.body !== undefined
                ? (typeof matched.body === "string" ? matched.body : JSON.stringify(matched.body))
                : "{}";
            const headers = (matched && matched.headers) || "content-type: application/json\r\n";
            const timer = setTimeout(() => {
                if (typeof opts.onload === "function") {
                    opts.onload({ status, responseText: body, responseHeaders: headers });
                }
            }, 5);
            return {
                abort: () => {
                    clearTimeout(timer);
                    if (typeof opts.onabort === "function") opts.onabort();
                },
            };
        };

        // 透明追踪 window 与 document 活跃事件监听器数量（用于 50x 零泄漏验证）
        const activeTargetListeners = new Map();
        activeTargetListeners.set(window, new Map());
        activeTargetListeners.set(document, new Map());

        const normalizeCapture = (options) => (
            typeof options === "boolean" ? options : Boolean(options && options.capture)
        );
        const origAdd = EventTarget.prototype.addEventListener;
        const origRemove = EventTarget.prototype.removeEventListener;

        EventTarget.prototype.addEventListener = function patchedAdd(type, listener, options) {
            const bucket = activeTargetListeners.get(this);
            if (bucket && listener) {
                const capture = normalizeCapture(options);
                const mapKey = `${type}:${capture ? 1 : 0}`;
                let set = bucket.get(mapKey);
                if (!set) {
                    set = new Set();
                    bucket.set(mapKey, set);
                }
                set.add(listener);
            }
            return origAdd.call(this, type, listener, options);
        };

        EventTarget.prototype.removeEventListener = function patchedRemove(type, listener, options) {
            const bucket = activeTargetListeners.get(this);
            if (bucket && listener) {
                const capture = normalizeCapture(options);
                const mapKey = `${type}:${capture ? 1 : 0}`;
                const set = bucket.get(mapKey);
                if (set) set.delete(listener);
            }
            return origRemove.call(this, type, listener, options);
        };

        window.__E2E_COUNT_LISTENERS__ = (targetName) => {
            const target = targetName === "window" ? window : document;
            const bucket = activeTargetListeners.get(target);
            let total = 0;
            for (const set of bucket.values()) total += set.size;
            return total;
        };
    };
}

test.describe("Userscript Dual-Form E2E (WCAG forced-colors, Focus Trap, OAuth/4-Source Reconcile, 50x Leak)", () => {
    const userscriptSource = loadUserscriptWithE2EHook();

    test("forced-colors: active preserves visible focus outlines across panel interactive controls", async ({ page }) => {
        await page.route("https://linux.do/**", (route) => route.fulfill({
            status: 200,
            contentType: "text/html; charset=utf-8",
            body: "<!doctype html><html><head><title>Linux.do E2E</title></head><body><main>Forum</main></body></html>",
        }));
        await page.addInitScript(createGmShimInitScript(), { version: PKG_VERSION, seed: {
            ldb_auto_update_enabled: false,
            ldb_auto_import_enabled: false,
            ldb_bookmark_auto_import_enabled: false,
            ldb_panel_minimized: false,
            ldb_ext_install_prompt_shown: true,
        }, xhrMap: {} });

        await page.emulateMedia({ forcedColors: "active" });
        await page.goto("https://linux.do/", { waitUntil: "domcontentloaded" });
        await page.addScriptTag({ content: userscriptSource });
        await page.waitForSelector(".ldb-panel", { state: "visible" });

        // 通过真实键盘 Tab 在面板内部交互控件之间导航并验证每个焦点环可见
        await page.locator("#ldb-theme-toggle").focus();
        const inspected = [];
        for (let i = 0; i < 8; i++) {
            await page.keyboard.press("Tab");
            const info = await page.evaluate(() => {
                const el = document.activeElement;
                if (!el || !el.closest(".ldb-panel")) return null;
                const style = window.getComputedStyle(el);
                return {
                    tag: el.tagName,
                    id: el.id || "",
                    cls: String(el.className || ""),
                    outlineStyle: style.outlineStyle,
                    outlineWidth: parseFloat(style.outlineWidth) || 0,
                };
            });
            if (info) inspected.push(info);
        }

        expect(inspected.length).toBeGreaterThanOrEqual(4);
        for (const item of inspected) {
            expect(item.outlineStyle, `Element ${item.tag}#${item.id}.${item.cls} lost focus outline under forced-colors`).not.toBe("none");
            expect(item.outlineWidth, `Element ${item.tag}#${item.id}.${item.cls} outlineWidth < 1px`).toBeGreaterThanOrEqual(1);
        }

        // 专门验证 .ldb-toggle-section 在 forced-colors: active 下键盘聚焦焦点环可见
        await page.locator('.ldb-tab[data-tab="settings"]').click();
        const toggleVisible = await page.locator("#ldb-ai-settings-toggle").isVisible();
        expect(toggleVisible).toBe(true);
        await page.locator("#ldb-ai-settings-toggle").focus();
        await page.keyboard.press("Shift+Tab");
        await page.keyboard.press("Tab");
        const toggleFocus = await page.evaluate(() => {
            const el = document.activeElement;
            const style = el ? window.getComputedStyle(el) : null;
            return {
                id: el ? el.id : "",
                outlineStyle: style ? style.outlineStyle : "none",
                outlineWidth: style ? (parseFloat(style.outlineWidth) || 0) : 0,
            };
        });
        expect(toggleFocus.id).toBe("ldb-ai-settings-toggle");
        expect(toggleFocus.outlineStyle).not.toBe("none");
        expect(toggleFocus.outlineWidth).toBeGreaterThanOrEqual(1);
    });

    test("ConfirmationDialog traps Tab/Shift+Tab focus and restores trigger focus on Escape", async ({ page }) => {
        await page.route("https://linux.do/**", (route) => route.fulfill({
            status: 200,
            contentType: "text/html; charset=utf-8",
            body: "<!doctype html><html><head><title>Linux.do E2E</title></head><body><main>Forum</main></body></html>",
        }));
        await page.addInitScript(createGmShimInitScript(), { version: PKG_VERSION, seed: {
            ldb_auto_update_enabled: false,
            ldb_auto_import_enabled: false,
            ldb_bookmark_auto_import_enabled: false,
            ldb_panel_minimized: false,
            ldb_ext_install_prompt_shown: true,
            ldb_active_tab: "ai",
        }, xhrMap: {} });

        await page.goto("https://linux.do/", { waitUntil: "domcontentloaded" });
        await page.addScriptTag({ content: userscriptSource });
        await page.waitForSelector(".ldb-panel", { state: "visible" });

        // 聚焦 AI Tab 内的 #ldb-chat-clear 触发器并点击打开确认弹窗
        const clearBtn = page.locator("#ldb-chat-clear");
        await expect(clearBtn).toBeVisible();
        await clearBtn.focus();
        await clearBtn.click();

        const overlay = page.locator(".ldb-confirm-overlay");
        const dialog = page.locator(".ldb-confirm-dialog");
        await expect(dialog).toBeVisible();
        await expect(overlay).toHaveAttribute("role", "dialog");
        await expect(overlay).toHaveAttribute("aria-modal", "true");

        // Tab 与 Shift+Tab 连续按压均必须被困在 .ldb-confirm-dialog 内部
        for (let i = 0; i < 6; i++) {
            await page.keyboard.press("Tab");
            const inside = await page.evaluate(() => Boolean(document.activeElement && document.activeElement.closest(".ldb-confirm-dialog")));
            expect(inside, `Tab step ${i} escaped ConfirmationDialog`).toBe(true);
        }
        for (let i = 0; i < 6; i++) {
            await page.keyboard.press("Shift+Tab");
            const inside = await page.evaluate(() => Boolean(document.activeElement && document.activeElement.closest(".ldb-confirm-dialog")));
            expect(inside, `Shift+Tab step ${i} escaped ConfirmationDialog`).toBe(true);
        }

        // Escape 关闭弹窗并将焦点还原至原始触发按钮 #ldb-chat-clear
        await page.keyboard.press("Escape");
        await expect(page.locator(".ldb-confirm-overlay")).toHaveCount(0);
        const restoredId = await page.evaluate(() => (document.activeElement ? document.activeElement.id : ""));
        expect(restoredId).toBe("ldb-chat-clear");
    });

    test("OAuth callback snapshot & 4-source workspace export reconciliation work end-to-end in Chromium", async ({ page }) => {
        const callbackBase = "https://smith-106.github.io/LD-Notion/oauth-callback";
        await page.route("https://smith-106.github.io/**", (route) => route.fulfill({
            status: 200,
            contentType: "text/html; charset=utf-8",
            body: "<!doctype html><html><head><title>OAuth Callback</title></head><body>Callback Page</body></html>",
        }));

        const oauthSeed = {
            ldb_auto_update_enabled: false,
            ldb_auto_import_enabled: false,
            ldb_bookmark_auto_import_enabled: false,
            ldb_notion_oauth_client_id: "e2e_client_id",
            ldb_notion_oauth_client_secret: "e2e_client_secret",
            ldb_notion_oauth_redirect_uri: callbackBase,
            ldb_notion_oauth_state: JSON.stringify({
                state: "e2e_csrf_state_999",
                redirectUri: callbackBase,
                createdAt: Date.now(),
            }),
        };
        const oauthXhrMap = {
            "/v1/oauth/token": {
                status: 200,
                body: {
                    access_token: "ntn_e2e_access_token",
                    refresh_token: "ntn_e2e_refresh_token",
                    workspace_name: "E2E Notion HQ",
                    workspace_id: "ws_e2e_hq",
                    bot_id: "bot_e2e_hq",
                },
            },
            "/v1/search": {
                status: 200,
                body: { results: [], has_more: false },
            },
        };

        await page.addInitScript(createGmShimInitScript(), { version: PKG_VERSION, seed: oauthSeed, xhrMap: oauthXhrMap });
        await page.goto(`${callbackBase}?code=e2e_code_777&state=e2e_csrf_state_999`, { waitUntil: "domcontentloaded" });
        await page.addScriptTag({ content: userscriptSource });

        await page.waitForFunction(() => window.__GM_STORE__ && window.__GM_STORE__.ldb_notion_api_key === "ntn_e2e_access_token", null, { timeout: 10000 });
        const oauthResult = await page.evaluate(() => {
            const meta = JSON.parse(window.__GM_STORE__.ldb_notion_oauth_meta || "{}");
            return {
                authMode: window.__GM_STORE__.ldb_notion_auth_mode,
                accessToken: window.__GM_STORE__.ldb_notion_api_key,
                refreshToken: window.__GM_STORE__.ldb_notion_oauth_refresh_token,
                workspaceName: meta.workspaceName || "",
                pendingState: window.__GM_STORE__.ldb_notion_oauth_state || "",
                search: window.location.search,
            };
        });
        expect(oauthResult.authMode).toBe("oauth");
        expect(oauthResult.refreshToken).toBe("ntn_e2e_refresh_token");
        expect(oauthResult.workspaceName).toBe("E2E Notion HQ");
        expect(oauthResult.pendingState).toBe("");
        expect(oauthResult.search).not.toContain("code=");
        expect(oauthResult.search).not.toContain("state=");

        // Part B: 4 源工作区对账（linuxdo / bookmark / zhihu / generic）
        await page.route("https://linux.do/**", (route) => route.fulfill({
            status: 200,
            contentType: "text/html; charset=utf-8",
            body: "<!doctype html><html><head><title>Linux.do Reconcile</title></head><body><main>Forum</main></body></html>",
        }));
        const reconcilePage = await page.context().newPage();
        await reconcilePage.route("https://linux.do/**", (route) => route.fulfill({
            status: 200,
            contentType: "text/html; charset=utf-8",
            body: "<!doctype html><html><head><title>Linux.do Reconcile</title></head><body><main>Forum</main></body></html>",
        }));
        await reconcilePage.addInitScript(createGmShimInitScript(), {
            version: PKG_VERSION,
            seed: {
                ldb_auto_update_enabled: false,
                ldb_auto_import_enabled: false,
                ldb_bookmark_auto_import_enabled: false,
                ldb_linuxdo_dedup_mode: "strict",
                ldb_panel_minimized: false,
                ldb_ext_install_prompt_shown: true,
            },
            xhrMap: {},
        });
        await reconcilePage.goto("https://linux.do/", { waitUntil: "domcontentloaded" });
        await reconcilePage.addScriptTag({ content: userscriptSource });
        await reconcilePage.waitForSelector(".ldb-panel", { state: "visible" });

        const reconcileOutcome = await reconcilePage.evaluate(() => {
            const { UI, Storage, CONFIG } = window.__LD_E2E__;
            UI.visualSnapshots = { linuxdo: [] };
            UI.bookmarks = [
                { source: "linuxdo", topic_id: 424242, title: "Topic 424242" },
                { source: "bookmark", url: "https://example.org/docs/guide", title: "Docs Guide" },
                { source: "zhihu", url: "https://zhuanlan.zhihu.com/p/987654321", title: "Zhihu Column" },
                { source: "generic", url: "https://blog.example.net/post/arch", title: "Arch Post" },
            ];
            const records = [
                { sourceUrl: "https://linux.do/t/some-slug/424242/3" },
                { sourceUrl: "https://example.org/docs/guide/" },
                { sourceUrl: "https://zhuanlan.zhihu.com/p/987654321/" },
                { sourceUrl: "https://blog.example.net/post/arch/" },
            ];
            const matched = UI.reconcileExportedFromWorkspace(records, { silentUi: true });
            const serializedStore = JSON.stringify(window.__GM_STORE__);
            const bmMap = JSON.parse(Storage.get(CONFIG.STORAGE_KEYS.BOOKMARK_EXPORTED, "{}"));
            return {
                matched,
                linuxdoExported: Storage.isTopicExported("424242"),
                bookmarkExportedKeys: Object.keys(bmMap),
                hasZhihuLedger: serializedStore.includes("zhihu:https://zhuanlan.zhihu.com/p/987654321"),
                hasGenericLedger: serializedStore.includes("generic:https://blog.example.net/post/arch"),
            };
        });

        expect(reconcileOutcome.matched).toBe(4);
        expect(reconcileOutcome.linuxdoExported).toBe(true);
        expect(reconcileOutcome.bookmarkExportedKeys.some((k) => k.includes("example.org/docs/guide"))).toBe(true);
        expect(reconcileOutcome.hasZhihuLedger).toBe(true);
        expect(reconcileOutcome.hasGenericLedger).toBe(true);
        await reconcilePage.close();
    });

    test("50x UI mount/destroy cycles leak zero DOM nodes, zero bus handlers, and zero document/window listeners", async ({ page }) => {
        await page.route("https://linux.do/**", (route) => route.fulfill({
            status: 200,
            contentType: "text/html; charset=utf-8",
            body: "<!doctype html><html><head><title>Linux.do Leak Check</title></head><body><main>Forum</main></body></html>",
        }));
        await page.addInitScript(createGmShimInitScript(), {
            version: PKG_VERSION,
            seed: {
                ldb_auto_update_enabled: false,
                ldb_auto_import_enabled: false,
                ldb_bookmark_auto_import_enabled: false,
                ldb_panel_minimized: false,
                ldb_ext_install_prompt_shown: true,
            },
            xhrMap: {},
        });

        await page.goto("https://linux.do/", { waitUntil: "domcontentloaded" });
        await page.addScriptTag({ content: userscriptSource });
        await page.waitForSelector(".ldb-panel", { state: "visible" });

        const leakMetrics = await page.evaluate(() => {
            const { UI } = window.__LD_E2E__;
            const snapshot = () => ({
                panels: document.querySelectorAll(".ldb-panel").length,
                miniBtns: document.querySelectorAll(".ldb-mini-btn").length,
                bodyChildren: document.body.children.length,
                docListeners: window.__E2E_COUNT_LISTENERS__("document"),
                winListeners: window.__E2E_COUNT_LISTENERS__("window"),
                busHandlers: Array.isArray(UI._busHandlers) ? UI._busHandlers.length : 0,
            });

            // 预热 1 轮确保一次性全局样式与静态注册就位
            UI.destroy();
            UI.init();
            const baseline = snapshot();

            for (let i = 0; i < 50; i++) {
                UI.destroy();
                UI.init();
            }
            const after50 = snapshot();
            return { baseline, after50 };
        });

        expect(leakMetrics.baseline.panels).toBe(1);
        expect(leakMetrics.after50.panels).toBe(1);
        expect(leakMetrics.after50.miniBtns).toBe(1);
        expect(leakMetrics.after50.bodyChildren).toBe(leakMetrics.baseline.bodyChildren);
        expect(leakMetrics.after50.docListeners).toBe(leakMetrics.baseline.docListeners);
        expect(leakMetrics.after50.winListeners).toBe(leakMetrics.baseline.winListeners);
        expect(leakMetrics.after50.busHandlers).toBe(leakMetrics.baseline.busHandlers);
    });
});
