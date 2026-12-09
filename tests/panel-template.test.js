"use strict";

import { describe, it, expect } from "vitest";

const { renderPanel } = require("../src/ui/panel-template");

describe("panel-template renderPanel 直接契约单测 (IMP-L03)", () => {
    it("renders core tabs, ARIA landmarks, and key control IDs", () => {
        const html = renderPanel("AI 助手");
        expect(typeof html).toBe("string");
        expect(html.length).toBeGreaterThan(2000);

        // 4 个主 Tab + role/aria 属性
        for (const tab of ["bookmarks", "visuals", "ai", "settings"]) {
            expect(html).toContain(`data-tab="${tab}"`);
            expect(html).toContain(`id="ldb-tab-${tab}"`);
        }
        expect(html).toContain('role="tablist"');
        expect(html).toContain('role="tabpanel"');

        // 关键控件 ID（收藏 / AI / 设置 / 诊断 / 日志）
        for (const id of [
            "ldb-runtime-badge",
            "ldb-theme-toggle",
            "ldb-bookmark-count",
            "ldb-source-select-linuxdo",
            "ldb-chat-input",
            "ldb-obs-api-url",
            "ldb-self-check-btn",
            "ldb-copy-diagnostics-btn",
            "ldb-clear-linuxdo-dedup",
            "ldb-clear-bookmark-exported",
            "ldb-log-panel",
        ]) {
            expect(html).toContain(`id="${id}"`);
        }
    });

    it("escapes XSS payloads in personaName interpolation", () => {
        const payload = '<img src=x onerror="alert(1)">';
        const html = renderPanel(payload);
        expect(html).not.toContain(payload);
        expect(html).toContain("&lt;img src=x onerror=&quot;alert(1)&quot;&gt;");
    });

    it("contains no duplicate consecutive dividers and no removed GitHub controls", () => {
        const html = renderPanel("助手");
        expect(html).not.toMatch(/ldb-divider"><\/div>\s*(?:<!--(?:(?!-->)[\s\S])*-->\s*)*<div class="ldb-divider"><\/div>/);
        expect(html).not.toContain("ldb-source-select-github");
        expect(html).not.toContain("ldb-clear-github-exported");
    });
});
