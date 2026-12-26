"use strict";
/**
 * scripts/verify-e2e.js — M5 真实无头 Chromium 双形态 E2E 门禁（fail-loudly，严禁静默跳过）
 */

const fs = require("fs");
const path = require("path");
const { spawnSync } = require("child_process");

const ROOT = path.resolve(__dirname, "..");

function fail(message) {
    console.error(`[verify:e2e] FAIL: ${message}`);
    process.exit(1);
}

function main() {
    let playwrightPkg;
    try {
        playwrightPkg = require("@playwright/test");
    } catch (err) {
        fail(`未安装 @playwright/test devDependency (${err.message})。请执行: npm install -D @playwright/test && npx playwright install chromium`);
    }

    const execPath = playwrightPkg.chromium && typeof playwrightPkg.chromium.executablePath === "function"
        ? playwrightPkg.chromium.executablePath()
        : "";

    if (!execPath || !fs.existsSync(execPath)) {
        fail(
            `未检测到 Playwright Chromium 二进制 (${execPath || "empty path"})。`
            + "请执行 `npx playwright install chromium` 安装后再运行 `npm run verify:e2e`（门禁严禁静默跳过）。"
        );
    }

    const userscriptPath = path.join(ROOT, "LinuxDo-Bookmarks-to-Notion.user.js");
    const extManifestPath = path.join(ROOT, "chrome-extension-full", "manifest.json");
    if (!fs.existsSync(userscriptPath)) {
        fail(`缺少单文件产物 ${userscriptPath}，请先运行 npm run build`);
    }
    if (!fs.existsSync(extManifestPath)) {
        fail(`缺少扩展产物 ${extManifestPath}，请先运行 npm run build:extension`);
    }

    const cliPath = path.join(ROOT, "node_modules", "@playwright", "test", "cli.js");
    if (!fs.existsSync(cliPath)) {
        fail(`未找到 Playwright CLI: ${cliPath}`);
    }

    console.log(`[verify:e2e] Chromium binary ready: ${execPath}`);
    const extraArgs = process.argv.slice(2);
    const res = spawnSync(
        process.execPath,
        [cliPath, "test", "--config", path.join(ROOT, "playwright.config.js"), ...extraArgs],
        { cwd: ROOT, stdio: "inherit", env: process.env }
    );

    if (res.error) {
        fail(`Playwright 进程启动失败: ${res.error.message}`);
    }
    if (res.status !== 0) {
        process.exit(res.status || 1);
    }
    console.log("[verify:e2e] PASS: All headless Chromium dual-form E2E tests passed.");
}

if (require.main === module) {
    main();
}

module.exports = { main };
