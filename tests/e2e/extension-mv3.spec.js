"use strict";

const fs = require("fs");
const os = require("os");
const path = require("path");
const { test, expect, chromium } = require("@playwright/test");

const ROOT = path.resolve(__dirname, "../..");
const EXT_DIR = path.join(ROOT, "chrome-extension-full");

async function launchExtensionContext() {
    const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "ld-notion-mv3-e2e-"));
    const context = await chromium.launchPersistentContext(userDataDir, {
        headless: true,
        channel: "chromium",
        args: [
            `--disable-extensions-except=${EXT_DIR}`,
            `--load-extension=${EXT_DIR}`,
            "--no-first-run",
            "--no-default-browser-check",
        ],
    });
    let [serviceWorker] = context.serviceWorkers();
    if (!serviceWorker) {
        serviceWorker = await context.waitForEvent("serviceworker", { timeout: 15000 });
    }
    const extensionId = new URL(serviceWorker.url()).host;
    return { context, serviceWorker, extensionId, userDataDir };
}

test.describe("Chrome MV3 Extension Dual-Form E2E (chrome-extension-full/)", () => {
    test("popup OAuth status, theme sync, forced-colors focus, cross-page bookmark handshake, and narrowed host injection", async () => {
        const { context, serviceWorker, extensionId, userDataDir } = await launchExtensionContext();
        try {
            // 全量离线拦截外部站点，杜绝测试依赖外网
            await context.route("https://linux.do/**", (route) => route.fulfill({
                status: 200,
                contentType: "text/html; charset=utf-8",
                body: "<!doctype html><html><head><title>Linux.do MV3 E2E</title></head><body><main>Offline Linux.do</main></body></html>",
            }));
            await context.route("https://example.com/**", (route) => route.fulfill({
                status: 200,
                contentType: "text/html; charset=utf-8",
                body: "<!doctype html><html><head><title>Unsupported Site</title></head><body><p>Generic Site</p></body></html>",
            }));

            // 1. 打开 MV3 popup.html 验证默认未配置态与书签权限可用
            const popupPage = await context.newPage();
            await popupPage.goto(`chrome-extension://${extensionId}/popup.html`, { waitUntil: "domcontentloaded" });
            await expect(popupPage.locator("#notion-status")).toHaveText("未配置");
            await expect(popupPage.locator("#notion-dot")).toHaveClass(/err/);
            await expect(popupPage.locator("#bookmark-dot")).toHaveClass(/ok/);

            // 2. 使用真实 NotionOAuth 键空间写入 OAuth 授权态与暗色主题偏好，重载 popup 验证双形态状态与令牌同步
            await popupPage.evaluate(async () => {
                await chrome.storage.local.set({
                    ldb_notion_auth_mode: "oauth",
                    ldb_notion_api_key: "ntn_mv3_e2e_access",
                    ldb_notion_oauth_refresh_token: "ntn_mv3_e2e_refresh",
                    ldb_notion_oauth_meta: JSON.stringify({ workspaceName: "MV3-HQ", workspaceId: "ws_mv3" }),
                    ldb_theme_preference: "dark",
                    ldb_auto_update_enabled: false,
                    ldb_auto_import_enabled: false,
                    ldb_bookmark_auto_import_enabled: false,
                    ldb_panel_minimized: false,
                });
            });
            await popupPage.reload({ waitUntil: "domcontentloaded" });

            await expect(popupPage.locator("html")).toHaveAttribute("data-ldb-theme", "dark");
            await expect(popupPage.locator("#notion-dot")).toHaveClass(/ok/);
            await expect(popupPage.locator("#notion-status")).toContainText("OAuth 已授权");
            await expect(popupPage.locator("#notion-status")).toContainText("MV3-HQ");

            // 3. 在 popup 中启用 forced-colors: active 并用键盘 Tab 连续导航，验证多个按钮焦点环均可见
            await popupPage.emulateMedia({ forcedColors: "active" });
            const focusedIds = [];
            for (let i = 0; i < 4; i++) {
                await popupPage.keyboard.press("Tab");
                const focusInfo = await popupPage.evaluate(() => {
                    const el = document.activeElement;
                    const style = el ? window.getComputedStyle(el) : null;
                    return {
                        id: el ? el.id : "",
                        outlineStyle: style ? style.outlineStyle : "none",
                        outlineWidth: style ? (parseFloat(style.outlineWidth) || 0) : 0,
                    };
                });
                expect(focusInfo.outlineStyle, `popup #${focusInfo.id} lost focus outline`).not.toBe("none");
                expect(focusInfo.outlineWidth, `popup #${focusInfo.id} outlineWidth < 1px`).toBeGreaterThanOrEqual(1);
                focusedIds.push(focusInfo.id);
            }
            expect(focusedIds).toContain("popup-font-toggle");
            expect(focusedIds).toContain("import-bookmarks");

            // 4. 在非 linux.do 页（popup 页）点击导入书签 → 打开 linux.do 新标签页并经持久化意图+握手传递至 content.js
            const [linuxDoPage] = await Promise.all([
                context.waitForEvent("page", { timeout: 15000 }),
                popupPage.locator("#import-bookmarks").click(),
            ]);
            await linuxDoPage.waitForLoadState("domcontentloaded");
            expect(linuxDoPage.url()).toContain("https://linux.do");

            // 验证 MV3 content.js 在受支持站点 https://linux.do 自动挂载 .ldb-panel
            await linuxDoPage.waitForSelector(".ldb-panel", { state: "visible", timeout: 15000 });
            // 验证跨页意图被目标页消费（持久化待执行动作已清空且 AI 聊天面板收到书签导入命令）
            await expect(linuxDoPage.locator("#ldb-chat-messages")).toContainText("导入浏览器书签", { timeout: 15000 });
            const remainingPending = await serviceWorker.evaluate(async () => {
                const res = await chrome.storage.local.get(["ldb_pending_popup_action"]);
                return res.ldb_pending_popup_action || null;
            });
            expect(remainingPending).toBeNull();

            // 5. 验证收窄 content_scripts.matches 生效：非受支持第三方域名默认 0 注入
            const genericPage = await context.newPage();
            await genericPage.goto("https://example.com/", { waitUntil: "domcontentloaded" });
            await genericPage.waitForTimeout(400);
            const injectedCount = await genericPage.evaluate(() => (
                document.querySelectorAll(".ldb-panel, .ldb-mini-btn, #gclip-float-btn, [data-ldb-root]").length
            ));
            expect(injectedCount).toBe(0);
        } finally {
            await context.close();
            fs.rmSync(userDataDir, { recursive: true, force: true });
        }
    });
});
