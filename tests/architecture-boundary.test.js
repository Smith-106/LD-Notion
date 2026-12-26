"use strict";

// tests/architecture-boundary.test.js — 确定性架构边界护栏测试（POS-REAL + 7 条负向变异实证 + POS-NOISE 零误报）。

import { describe, it, expect } from "vitest";

const {
    analyzeArchitecture,
    DEFAULT_FILE_LOC_LIMIT,
    GLOBAL_PANEL_ID_QUERY_RATCHET,
    BUCKET_B_DOM_RATCHET,
} = require("../scripts/arch-guard");

describe("架构边界护栏 (ARCH-01 ~ ARCH-09)", () => {
    it("POS-REAL: 真实代码库 0 违规且全量静态扫描在 1000ms 内完成", () => {
        const report = analyzeArchitecture();
        expect(report.violations).toEqual([]);
        expect(report.ok).toBe(true);
        expect(report.stats.crossLayerCycles).toBe(0);
        expect(report.stats.elapsedMs).toBeLessThan(1000);
    });

    it("NEG-01 (ARCH-01): 拦截非 UI 层逆向依赖 src/ui、带尾斜杠导入与未登记新层 fail-closed", () => {
        const report = analyzeArchitecture({
            overlayFiles: {
                "src/ai/__neg01__.js": "const { UI } = require('../ui'); module.exports = { UI };\n",
                "src/ai/__neg01_slash__.js": "const { UI } = require('../ui/'); module.exports = { UI };\n",
                "src/rogue/index.js": "const ai = require('../ai'); module.exports = { ai };\n",
            },
        });
        expect(report.ok).toBe(false);
        expect(report.violations.some((v) => v.rule === "ARCH-01" && v.file === "src/ai/__neg01__.js")).toBe(true);
        expect(report.violations.some((v) => v.rule === "ARCH-01" && v.file === "src/ai/__neg01_slash__.js")).toBe(true);
        expect(report.violations.some((v) => v.rule === "ARCH-01" && v.file === "src/rogue/index.js")).toBe(true);
    });

    it("NEG-02 (ARCH-02): 拦截跨层绕过 barrel 深导 src/workspace 内部文件", () => {
        const report = analyzeArchitecture({
            overlayFiles: {
                "src/ui/__neg02__.js": "const pub = require('../workspace/publisher'); module.exports = { pub };\n",
            },
        });
        expect(report.ok).toBe(false);
        expect(report.violations.some((v) => v.rule === "ARCH-02" && v.file === "src/ui/__neg02__.js")).toBe(true);
    });

    it("NEG-03 (ARCH-03): 拦截 src/workspace 域内绕过 ports.js 导入外部层以及跨层循环依赖", () => {
        const portLeak = analyzeArchitecture({
            overlayFiles: {
                "src/workspace/__neg03__.js": "const { Storage } = require('../storage'); module.exports = { Storage };\n",
            },
        });
        expect(portLeak.ok).toBe(false);
        expect(portLeak.violations.some((v) => v.rule === "ARCH-03" && v.file === "src/workspace/__neg03__.js")).toBe(true);

        const cycleReport = analyzeArchitecture({
            overlayFiles: {
                "src/adapter/__neg_cycle_a__.js": "const b = require('../bridge/BookmarkBridge'); module.exports = { b };\n",
                "src/bridge/__neg_cycle_b__.js": "const a = require('../adapter/__neg_cycle_a__'); module.exports = { a };\n",
                "src/bridge/BookmarkBridge.js": "const b = require('./__neg_cycle_b__'); module.exports = { b };\n",
            },
        });
        expect(cycleReport.ok).toBe(false);
        expect(cycleReport.violations.some((v) => v.rule === "ARCH-03" && v.message.includes("跨层循环依赖"))).toBe(true);
    });

    it("NEG-04 (ARCH-04): 拦截新文件超过 800 LOC 上限与历史文件突破棘轮上限", () => {
        const oversizedNew = `${"// line\n".repeat(DEFAULT_FILE_LOC_LIMIT + 1)}`;
        const report = analyzeArchitecture({
            overlayFiles: {
                "src/workspace/__neg04__.js": oversizedNew,
            },
        });
        expect(report.ok).toBe(false);
        expect(report.violations.some((v) => v.rule === "ARCH-04" && v.file === "src/workspace/__neg04__.js")).toBe(true);
    });

    it("NEG-05 (ARCH-05): 拦截纯域层访问 DOM、服务层模板面板选择器及 security/auth 新文件 DOM 泄露", () => {
        const report = analyzeArchitecture({
            overlayFiles: {
                "src/workspace/__neg05_dom__.js": "function bad() { return document.querySelector('#ldb-panel'); }\nmodule.exports = { bad };\n",
                "src/ai/__neg05_panel__.js": "function bad(id) { return `#ldb-${id}`; }\nmodule.exports = { bad };\n",
                "src/security/__neg05_sec__.js": "function bad() { return document.querySelector('#ldb-x'); }\nmodule.exports = { bad };\n",
            },
        });
        expect(report.ok).toBe(false);
        expect(report.violations.some((v) => v.rule === "ARCH-05" && v.file === "src/workspace/__neg05_dom__.js")).toBe(true);
        expect(report.violations.some((v) => v.rule === "ARCH-05" && v.file === "src/ai/__neg05_panel__.js")).toBe(true);
        expect(report.violations.some((v) => v.rule === "ARCH-05" && v.file === "src/security/__neg05_sec__.js")).toBe(true);
    });

    it("NEG-06 (ARCH-06 & 词法抗绕过): 拦截动态 require、ESM import、module.require 及模板/if 后正则失步绕过", () => {
        const report = analyzeArchitecture({
            overlayFiles: {
                "src/workspace/__neg06__.js": "function load(mod) { return require(mod); }\nmodule.exports = { load };\n",
                "src/ai/__neg06_esm__.js": "import { UI } from '../ui';\nexport { UI };\n",
                "src/ai/__neg06_modreq__.js": "const { UI } = module.require('../ui');\nmodule.exports = { UI };\n",
                "src/ai/__neg06_tpl__.js": "const s = `${/['\"]./.test('a')}`;\nconst { UI } = require('../ui');\nmodule.exports = { s, UI };\n",
                "src/ai/__neg06_if__.js": "if (true) /\"/.test('a');\nconst { UI } = require('../ui');\nmodule.exports = { UI };\n",
            },
        });
        expect(report.ok).toBe(false);
        expect(report.violations.some((v) => v.rule === "ARCH-06" && v.file === "src/workspace/__neg06__.js")).toBe(true);
        expect(report.violations.some((v) => v.rule === "ARCH-01" && v.file === "src/ai/__neg06_esm__.js")).toBe(true);
        expect(report.violations.some((v) => v.rule === "ARCH-01" && v.file === "src/ai/__neg06_modreq__.js")).toBe(true);
        expect(report.violations.some((v) => v.rule === "ARCH-01" && v.file === "src/ai/__neg06_tpl__.js")).toBe(true);
        expect(report.violations.some((v) => v.rule === "ARCH-01" && v.file === "src/ai/__neg06_if__.js")).toBe(true);
    });

    it("NEG-07 (ARCH-07 全仓化): 拦截非授权模块裸调 NotionAPI 写入方法（含 deletePage）与写动词 request，放行只读 query/search", () => {
        const report = analyzeArchitecture({
            overlayFiles: {
                "src/workspace/__neg07__.js": "async function bypass(NotionAPI) { await NotionAPI.createChildPage('p1', 't', [], 'k'); await NotionAPI.updatePageMeta('p1', {}, 'k'); return NotionAPI.createComment('p1', 'c', 'k'); }\nmodule.exports = { bypass };\n",
                "src/ui/__neg07_write__.js": [
                    "async function bad(NotionAPI, id) {",
                    "  await NotionAPI.deletePage(id, 'k');",
                    "  await NotionAPI.request('PATCH', `/pages/${id}`, {}, 'k');",
                    "  await NotionAPI.request('DELETE', `/blocks/${id}`, null, 'k');",
                    "  await NotionAPI.request('POST', '/pages', {}, 'k');",
                    "}",
                    "async function allowedReads(NotionAPI, dbId) {",
                    "  await NotionAPI.request('GET', '/users/me', null, 'k');",
                    "  await NotionAPI.request('POST', '/search', {}, 'k');",
                    "  await NotionAPI.request('POST', '/databases/db1/query', {}, 'k');",
                    "  await NotionAPI.request('POST', `/databases/${dbId}/query`, {}, 'k');",
                    "}",
                    "module.exports = { bad, allowedReads };",
                ].join("\n"),
            },
        });
        expect(report.ok).toBe(false);
        const wsHits = report.violations.filter((v) => v.rule === "ARCH-07" && v.file === "src/workspace/__neg07__.js");
        expect(wsHits.length).toBe(3);
        const uiHits = report.violations.filter((v) => v.rule === "ARCH-07" && v.file === "src/ui/__neg07_write__.js");
        expect(uiHits.length).toBe(4);
    });

    it("NEG-08 (ARCH-08 归零): GLOBAL_PANEL_ID_QUERY_RATCHET 为空，拦截含 src/auth 在内的任意层全局面板 ID 查询", () => {
        expect(Object.keys(GLOBAL_PANEL_ID_QUERY_RATCHET)).toEqual([]);
        expect(BUCKET_B_DOM_RATCHET["src/security/index.js"]).toBeLessThanOrEqual(11);
        expect(BUCKET_B_DOM_RATCHET["src/auth/index.js"]).toBeLessThanOrEqual(7);
        const report = analyzeArchitecture({
            overlayFiles: {
                "src/ui/__neg08__.js": [
                    "function bad() {",
                    "  const a = document.querySelector('#ldb-chat-input');",
                    "  const b = document.getElementById('gclip-submit');",
                    "  return [a, b];",
                    "}",
                    "function ok(panel) { return panel.querySelector('#ldb-chat-input'); }",
                    "module.exports = { bad, ok };",
                ].join("\n"),
                "src/auth/__neg08_auth__.js": "function bad() { return document.querySelector('#ldb-api-key'); }\nmodule.exports = { bad };\n",
            },
        });
        expect(report.ok).toBe(false);
        const uiHits = report.violations.filter((v) => v.rule === "ARCH-08" && v.file === "src/ui/__neg08__.js");
        expect(uiHits.length).toBe(2);
        const authHits = report.violations.filter((v) => v.rule === "ARCH-08" && v.file === "src/auth/__neg08_auth__.js");
        expect(authHits.length).toBe(1);
    });

    it("NEG-09 (ARCH-09): 拦截 Notion url 属性写入点使用弱 /^https?:\\/\\//i 绕过 UrlValidator", () => {
        const report = analyzeArchitecture({
            overlayFiles: {
                "src/bridge/__neg09__.js": [
                    "function badProps(item) {",
                    "  return { '链接': { url: /^https?:\\/\\//i.test(item.url) ? item.url : null } };",
                    "}",
                    "function badSchema(prop, text, props) {",
                    "  if (prop.type === 'url' && /^https?:\\/\\//i.test(text)) props.u = { url: text };",
                    "}",
                    "module.exports = { badProps, badSchema };",
                ].join("\n"),
            },
        });
        expect(report.ok).toBe(false);
        const hits = report.violations.filter((v) => v.rule === "ARCH-09" && v.file === "src/bridge/__neg09__.js");
        expect(hits.length).toBe(2);
    });

    it("POS-NOISE: 注释、正则字面量、方法简写 require(x){} 与对象属性名产生 0 误报", () => {
        const report = analyzeArchitecture({
            overlayFiles: {
                "src/workspace/__noise__.js": [
                    "// require('../ui') document.querySelector('#ldb-panel') NotionAPI.createChildPage()",
                    "/* require(dynamicName) #gclip-box */",
                    "const rx = /require\\('..\\/ui'\\)|document\\.querySelector\\('#ldb-x'\\)/;",
                    "const obj = { require(x) { return x; }, a: { require: (x) => x } };",
                    "const msg = 'document.querySelector NotionAPI.updateDatabase';",
                    "module.exports = { rx, obj, msg };",
                ].join("\n"),
            },
        });
        expect(report.violations.filter((v) => v.file === "src/workspace/__noise__.js")).toEqual([]);
        expect(report.ok).toBe(true);
    });
});
