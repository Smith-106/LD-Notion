"use strict";
/**
 * scripts/arch-guard.js — 零依赖 O(N) 确定性架构边界静态护栏（ARCH-01 ~ ARCH-07）
 *
 * 用法:
 *   node scripts/arch-guard.js         # 校验当前仓库，违规时退出码 1
 *   const { analyzeArchitecture } = require("./scripts/arch-guard");
 */

const fs = require("fs");
const path = require("path");

const PROJECT_ROOT = path.resolve(__dirname, "..");

const GLOBAL_HARD_LOC_LIMIT = 1500;
const DEFAULT_FILE_LOC_LIMIT = 800;

// 仅允许既有 16 个 801-1500 LOC 历史文件保留当前行高棘轮（只降不升）；所有新文件与已深化文件硬限 <= 800 LOC
const LEGACY_LOC_RATCHET = Object.freeze({
    "src/ui/main-ui.js": 1468,
    "src/ai/index.js": 1443,
    "src/ui/events.js": 1418,
    "src/ui/generic-ui.js": 1227,
    "src/ui/notion-site-ui.js": 1214,
    "src/auth/index.js": 1179,
    "src/security/index.js": 1157,
    "src/ui/design-system.js": 1132,
    "src/api/DOMToNotion.js": 1111,
    "src/export/index.js": 1098,
    "src/api/index.js": 1082,
    "src/ai/handlers/content.js": 986,
    "src/ui/styles.js": 929,
    "src/ai/tools/read-tools.js": 883,
    "src/bridge/BookmarkAutoImporter.js": 847,
    "src/ai/tools/write-tools.js": 835,
});

// ARCH-01: 允许的跨层依赖矩阵（显式白名单；任何未授权逆向/越层边即违规）
const ALLOWED_LAYER_DEPS = Object.freeze({
    config: Object.freeze([]),
    errors: Object.freeze([]),
    "sync-lock": Object.freeze(["config", "utils"]),
    utils: Object.freeze(["config", "storage"]),
    coordination: Object.freeze(["config", "utils", "storage", "auth", "api", "security", "extract", "export", "ai"]),
    storage: Object.freeze(["config", "utils", "coordination"]),
    auth: Object.freeze(["config", "utils", "storage", "coordination", "errors", "sync-lock"]),
    api: Object.freeze(["config", "utils", "storage", "auth", "coordination", "errors", "security"]),
    security: Object.freeze(["config", "utils", "storage", "auth", "api", "coordination", "errors"]),
    extract: Object.freeze(["config", "utils", "storage", "auth", "api", "security", "coordination", "errors"]),
    export: Object.freeze(["config", "utils", "storage", "auth", "api", "security", "extract", "ai", "coordination", "errors", "sync-lock"]),
    adapter: Object.freeze(["config", "utils", "storage", "auth", "api", "security", "extract", "export", "bridge", "coordination", "errors", "sync-lock"]),
    bridge: Object.freeze(["config", "utils", "storage", "auth", "api", "security", "extract", "export", "adapter", "ai", "coordination", "errors", "sync-lock"]),
    import: Object.freeze(["config", "utils", "storage", "auth", "api", "security", "extract", "export", "adapter", "coordination", "errors", "sync-lock"]),
    ai: Object.freeze(["config", "utils", "storage", "auth", "api", "security", "extract", "export", "bridge", "coordination", "errors", "sync-lock"]),
    workspace: Object.freeze(["config", "utils", "storage", "auth", "api", "security", "extract", "ai", "coordination", "errors"]),
    sync: Object.freeze(["config", "utils", "storage", "auth", "coordination", "errors", "sync-lock"]),
    ui: Object.freeze(["config", "utils", "storage", "auth", "api", "security", "extract", "export", "import", "bridge", "adapter", "ai", "workspace", "coordination", "errors", "sync-lock"]),
    main: Object.freeze(["config", "utils", "storage", "auth", "api", "security", "extract", "export", "import", "bridge", "adapter", "ai", "workspace", "coordination", "errors", "sync", "sync-lock", "ui"]),
});

// ARCH-02: 跨层非 barrel 公开接缝白名单（src/workspace/* 内部文件严格禁止跨层深导）
const PUBLIC_SEAM_WHITELIST = Object.freeze(new Set([
    "src/sync-lock.js",
    "src/coordination/event-bus.js",
    "src/coordination/UICommandService.js",
    "src/security/UrlValidator.js",
    "src/security/guarded-write.js",
    "src/errors/ErrorModel.js",
    "src/utils/sha256.js",
    "src/storage/SyncState.js",
    "src/storage/DedupStore.js",
    "src/api/constants.js",
    "src/auth/target-discovery.js",
    "src/ai/ai-service.js",
    "src/ai/schema.js",
    "src/export/text-classify.js",
    "src/adapter/SyncScheduler.js",
    "src/bridge/BookmarkBridge.js",
    "src/bridge/BookmarkExporter.js",
]));

// ARCH-05: 零 DOM 容忍纯域层 & 零面板选择器泄露服务层 & Bucket B 历史棘轮
const PURE_ZERO_DOM_LAYERS = Object.freeze(new Set([
    "config", "errors", "storage", "sync", "sync-lock", "coordination", "adapter", "workspace",
]));
const ZERO_PANEL_SELECTOR_LAYERS = Object.freeze(new Set([
    "import", "bridge", "ai",
]));
const BUCKET_B_DOM_RATCHET = Object.freeze({
    "src/security/index.js": 13,
    "src/auth/index.js": 8,
});

const WORKSPACE_ALLOWED_CALLERS = Object.freeze(new Set(["ui", "coordination", "main"]));
const NOTION_WRITE_METHOD_RX = /\bNotionAPI\s*\.\s*(createChildPage|createPageObject|createDatabasePage|updateDatabase|updatePage|appendBlocks|deleteBlock|archivePage)\b/g;
const DOM_CALL_RX = /\bdocument\s*\.\s*(getElementById|querySelector|querySelectorAll|createElement|body|head|documentElement)\b/g;
const PANEL_SELECTOR_RX = /#(?:ldb|gclip)-[a-zA-Z0-9_-]+/g;

function normalizeRelPath(p) {
    return String(p || "").replace(/\\/g, "/").replace(/^\.\//, "");
}

function getLayer(relPath) {
    const norm = normalizeRelPath(relPath);
    if (norm === "src/main.js") return "main";
    if (norm === "src/sync-lock.js") return "sync-lock";
    const parts = norm.split("/");
    if (parts[0] === "src" && parts.length >= 2) return parts[1];
    return parts[0] || "";
}

function isIdentChar(code) {
    return (
        (code >= 48 && code <= 57) || // 0-9
        (code >= 65 && code <= 90) || // A-Z
        (code >= 97 && code <= 122) || // a-z
        code === 95 || // _
        code === 36 // $
    );
}

function isIdentStart(code) {
    return (
        (code >= 65 && code <= 90) ||
        (code >= 97 && code <= 122) ||
        code === 95 ||
        code === 36
    );
}

function isRegexAllowedAfterToken(prevToken) {
    if (!prevToken) return true;
    const t = prevToken.value;
    if (prevToken.type === "punct") {
        return !([")", "]", "}", "++", "--"].includes(t));
    }
    if (prevToken.type === "ident") {
        return ["return", "throw", "case", "in", "of", "typeof", "void", "delete", "new", "yield", "await", "else", "do"].includes(t);
    }
    return false;
}

/**
 * 单遍 O(N) 词法扫描器：
 * - codeText: 剥离注释、字符串字面量、模板文本段与正则字面量（保留换行以维持 1-based 行号）
 * - stringLiterals: 仅保留真实代码中的字符串/模板文本段（排除注释与正则）
 * - requires: 精确提取所有 require(...) 调用，区分静态字面量与动态表达式
 */
function lexJs(source) {
    const n = source.length;
    const codeChars = new Array(n);
    const tokens = [];
    const stringLiterals = [];
    let line = 1;
    let i = 0;
    const templateBraceStack = [];

    const pushBlank = (from, to) => {
        for (let k = from; k < to; k++) {
            codeChars[k] = source.charCodeAt(k) === 10 ? "\n" : " ";
        }
    };

    const readTemplateSegment = (startIdx) => {
        let j = startIdx;
        let seg = "";
        const segLine = line;
        while (j < n) {
            const ch = source.charCodeAt(j);
            if (ch === 92) { // \
                if (j + 1 < n) {
                    if (source.charCodeAt(j + 1) === 10) line++;
                    seg += source.slice(j, j + 2);
                    j += 2;
                    continue;
                }
            }
            if (ch === 96) { // `
                pushBlank(startIdx, j + 1);
                if (seg) stringLiterals.push({ value: seg, line: segLine, isPlainTemplate: true });
                return { nextIndex: j + 1, ended: true, rawValue: seg, startLine: segLine };
            }
            if (ch === 36 && j + 1 < n && source.charCodeAt(j + 1) === 123) { // ${
                pushBlank(startIdx, j);
                codeChars[j] = " ";
                codeChars[j + 1] = " ";
                if (seg) stringLiterals.push({ value: seg, line: segLine, isPlainTemplate: false });
                templateBraceStack.push(1);
                return { nextIndex: j + 2, ended: false, rawValue: seg, startLine: segLine };
            }
            if (ch === 10) line++;
            seg += source[j];
            j++;
        }
        pushBlank(startIdx, n);
        if (seg) stringLiterals.push({ value: seg, line: segLine, isPlainTemplate: false });
        return { nextIndex: n, ended: true, rawValue: seg, startLine: segLine };
    };

    while (i < n) {
        const ch = source.charCodeAt(i);
        const next = i + 1 < n ? source.charCodeAt(i + 1) : 0;

        if (ch === 10) {
            codeChars[i] = "\n";
            line++;
            i++;
            continue;
        }
        if (ch === 32 || ch === 9 || ch === 13 || ch === 12) {
            codeChars[i] = " ";
            i++;
            continue;
        }

        // 行注释 //
        if (ch === 47 && next === 47) {
            const start = i;
            i += 2;
            while (i < n && source.charCodeAt(i) !== 10) i++;
            pushBlank(start, i);
            continue;
        }

        // 块注释 /* ... */
        if (ch === 47 && next === 42) {
            const start = i;
            i += 2;
            while (i < n) {
                if (source.charCodeAt(i) === 10) line++;
                if (source.charCodeAt(i) === 42 && i + 1 < n && source.charCodeAt(i + 1) === 47) {
                    i += 2;
                    break;
                }
                i++;
            }
            pushBlank(start, i);
            continue;
        }

        // 正则字面量 /.../flags
        if (ch === 47 && isRegexAllowedAfterToken(tokens[tokens.length - 1])) {
            const start = i;
            const startLine = line;
            i++;
            let inClass = false;
            while (i < n) {
                const c = source.charCodeAt(i);
                if (c === 92) { i += 2; continue; }
                if (c === 91) inClass = true;
                else if (c === 93) inClass = false;
                else if (c === 47 && !inClass) {
                    i++;
                    while (i < n && isIdentChar(source.charCodeAt(i))) i++;
                    break;
                } else if (c === 10) {
                    line++;
                    break;
                }
                i++;
            }
            pushBlank(start, i);
            tokens.push({ type: "regex", value: "", line: startLine });
            continue;
        }

        // 单/双引号字符串
        if (ch === 39 || ch === 34) {
            const quote = ch;
            const start = i;
            const startLine = line;
            i++;
            let val = "";
            while (i < n) {
                const c = source.charCodeAt(i);
                if (c === 92) {
                    if (i + 1 < n) {
                        if (source.charCodeAt(i + 1) === 10) line++;
                        val += source.slice(i, i + 2);
                        i += 2;
                        continue;
                    }
                }
                if (c === quote) {
                    i++;
                    break;
                }
                if (c === 10) line++;
                val += source[i];
                i++;
            }
            pushBlank(start, i);
            stringLiterals.push({ value: val, line: startLine });
            tokens.push({ type: "string", value: val, line: startLine });
            continue;
        }

        // 模板字面量 `...`
        if (ch === 96) {
            const startLine = line;
            codeChars[i] = " ";
            const res = readTemplateSegment(i + 1);
            i = res.nextIndex;
            tokens.push({
                type: res.ended ? "string" : "template-head",
                value: res.rawValue,
                line: startLine,
            });
            continue;
        }

        // 模板插值内花括号配对
        if (templateBraceStack.length > 0) {
            if (ch === 123) { // {
                templateBraceStack[templateBraceStack.length - 1]++;
            } else if (ch === 125) { // }
                templateBraceStack[templateBraceStack.length - 1]--;
                if (templateBraceStack[templateBraceStack.length - 1] === 0) {
                    templateBraceStack.pop();
                    codeChars[i] = " ";
                    const res = readTemplateSegment(i + 1);
                    i = res.nextIndex;
                    tokens.push({ type: "template-tail", value: res.rawValue, line });
                    continue;
                }
            }
        }

        // 标识符
        if (isIdentStart(ch)) {
            const start = i;
            codeChars[i] = source[i];
            i++;
            while (i < n && isIdentChar(source.charCodeAt(i))) {
                codeChars[i] = source[i];
                i++;
            }
            tokens.push({ type: "ident", value: source.slice(start, i), line });
            continue;
        }

        // 数字
        if (ch >= 48 && ch <= 57) {
            const start = i;
            codeChars[i] = source[i];
            i++;
            while (i < n && (isIdentChar(source.charCodeAt(i)) || source.charCodeAt(i) === 46)) {
                codeChars[i] = source[i];
                i++;
            }
            tokens.push({ type: "number", value: source.slice(start, i), line });
            continue;
        }

        // 双字符自增/自减（辅助正则判定）
        if ((ch === 43 && next === 43) || (ch === 45 && next === 45)) {
            codeChars[i] = source[i];
            codeChars[i + 1] = source[i + 1];
            tokens.push({ type: "punct", value: source.slice(i, i + 2), line });
            i += 2;
            continue;
        }

        codeChars[i] = source[i];
        tokens.push({ type: "punct", value: source[i], line });
        i++;
    }

    // 提取所有 require(...) 调用
    const requires = [];
    for (let t = 0; t < tokens.length; t++) {
        const tok = tokens[t];
        if (tok.type !== "ident" || tok.value !== "require") continue;
        const prev = t > 0 ? tokens[t - 1] : null;
        if (prev && ((prev.type === "punct" && prev.value === ".") || (prev.type === "ident" && prev.value === "function"))) {
            continue;
        }
        const nextTok = tokens[t + 1];
        if (!nextTok || nextTok.type !== "punct" || nextTok.value !== "(") continue;

        const argTok = tokens[t + 2];
        const closeTok = tokens[t + 3];
        if (argTok && argTok.type === "string" && closeTok && closeTok.type === "punct" && closeTok.value === ")") {
            requires.push({ specifier: argTok.value, isStatic: true, line: tok.line });
        } else {
            requires.push({ specifier: argTok ? argTok.value : "<expr>", isStatic: false, line: tok.line });
        }
    }

    return {
        codeText: codeChars.join(""),
        stringLiterals,
        requires,
        lineCount: line,
    };
}

function walkJsFiles(rootDir, subdir, acc = []) {
    const absDir = path.join(rootDir, subdir);
    if (!fs.existsSync(absDir)) return acc;
    for (const entry of fs.readdirSync(absDir, { withFileTypes: true })) {
        const rel = normalizeRelPath(path.join(subdir, entry.name));
        if (entry.isDirectory()) {
            walkJsFiles(rootDir, rel, acc);
        } else if (entry.name.endsWith(".js")) {
            acc.push(rel);
        }
    }
    return acc;
}

function resolveRelativeTarget(fromFile, specifier, allFilesSet) {
    if (!specifier || !specifier.startsWith(".")) return null;
    const fromDir = path.posix.dirname(normalizeRelPath(fromFile));
    const joined = normalizeRelPath(path.posix.normalize(path.posix.join(fromDir, specifier)));
    const candidates = [
        joined,
        `${joined}.js`,
        `${joined}/index.js`,
    ];
    for (const c of candidates) {
        if (allFilesSet.has(c)) return c;
    }
    return null;
}

function findCrossLayerCycles(adjacency) {
    let index = 0;
    const indices = new Map();
    const lowlink = new Map();
    const onStack = new Set();
    const stack = [];
    const crossLayerSccs = [];

    function strongConnect(v) {
        indices.set(v, index);
        lowlink.set(v, index);
        index++;
        stack.push(v);
        onStack.add(v);

        for (const w of (adjacency.get(v) || [])) {
            if (!indices.has(w)) {
                strongConnect(w);
                lowlink.set(v, Math.min(lowlink.get(v), lowlink.get(w)));
            } else if (onStack.has(w)) {
                lowlink.set(v, Math.min(lowlink.get(v), indices.get(w)));
            }
        }

        if (lowlink.get(v) === indices.get(v)) {
            const comp = [];
            let w;
            do {
                w = stack.pop();
                onStack.delete(w);
                comp.push(w);
            } while (w !== v);

            if (comp.length > 1) {
                const layers = new Set(comp.map(getLayer));
                if (layers.size > 1) {
                    crossLayerSccs.push({
                        files: comp.sort(),
                        layers: Array.from(layers).sort(),
                    });
                }
            }
        }
    }

    for (const node of adjacency.keys()) {
        if (!indices.has(node)) strongConnect(node);
    }
    return crossLayerSccs;
}

function collectLineMatches(text, regex) {
    const hits = [];
    regex.lastIndex = 0;
    let match;
    while ((match = regex.exec(text)) !== null) {
        let lineNum = 1;
        for (let k = 0; k < match.index; k++) {
            if (text.charCodeAt(k) === 10) lineNum++;
        }
        hits.push({ match: match[0], line: lineNum });
    }
    return hits;
}

/**
 * 分析架构边界规则（支持磁盘读取与虚拟 filesMap 覆盖，供负向变异测试直接调用）。
 */
function analyzeArchitecture({ rootDir = PROJECT_ROOT, filesMap = null, overlayFiles = null } = {}) {
    const startMs = Date.now();
    const sources = new Map();

    if (filesMap instanceof Map) {
        for (const [k, v] of filesMap.entries()) sources.set(normalizeRelPath(k), String(v));
    } else if (filesMap && typeof filesMap === "object") {
        for (const [k, v] of Object.entries(filesMap)) sources.set(normalizeRelPath(k), String(v));
    } else {
        const diskFiles = [...walkJsFiles(rootDir, "src"), ...walkJsFiles(rootDir, "scripts")].sort();
        for (const rel of diskFiles) {
            sources.set(rel, fs.readFileSync(path.join(rootDir, rel), "utf8"));
        }
    }

    if (overlayFiles && typeof overlayFiles === "object") {
        for (const [k, v] of Object.entries(overlayFiles)) {
            const norm = normalizeRelPath(k);
            if (v === null || v === undefined) sources.delete(norm);
            else sources.set(norm, String(v));
        }
    }

    const allFilesSet = new Set(sources.keys());
    const violations = [];
    const adjacency = new Map();
    const srcFiles = Array.from(sources.keys()).filter((f) => f.startsWith("src/")).sort();
    const scriptFiles = Array.from(sources.keys()).filter((f) => f.startsWith("scripts/")).sort();

    for (const f of srcFiles) adjacency.set(f, new Set());

    // ARCH-04: 扫描 src/ 与 scripts/ 行数上限与棘轮
    for (const file of [...srcFiles, ...scriptFiles]) {
        const content = sources.get(file);
        const loc = content.split(/\r?\n/).length;
        if (loc > GLOBAL_HARD_LOC_LIMIT) {
            violations.push({
                rule: "ARCH-04",
                file,
                line: loc,
                message: `超过全局硬上限 ${GLOBAL_HARD_LOC_LIMIT} LOC（当前 ${loc} LOC）`,
            });
            continue;
        }
        const limit = Object.prototype.hasOwnProperty.call(LEGACY_LOC_RATCHET, file)
            ? LEGACY_LOC_RATCHET[file]
            : DEFAULT_FILE_LOC_LIMIT;
        if (loc > limit) {
            violations.push({
                rule: "ARCH-04",
                file,
                line: loc,
                message: `超过模块 LOC 上限 ${limit}（当前 ${loc} LOC）`,
            });
        }
    }

    // 逐文件词法扫描 src/**/*.js，校验 ARCH-01/02/03/05/06/07
    for (const file of srcFiles) {
        const content = sources.get(file);
        const lexed = lexJs(content);
        const fromLayer = getLayer(file);
        const allowedTargets = ALLOWED_LAYER_DEPS[fromLayer];

        // ARCH-06 + ARCH-01 + ARCH-02 + ARCH-03 (imports)
        for (const req of lexed.requires) {
            if (!req.isStatic) {
                violations.push({
                    rule: "ARCH-06",
                    file,
                    line: req.line,
                    message: `禁止动态/计算式 require(${req.specifier}) 绕过静态边界检查`,
                });
                continue;
            }

            if (!req.specifier.startsWith(".")) continue;
            const target = resolveRelativeTarget(file, req.specifier, allFilesSet);
            if (!target || !target.startsWith("src/")) continue;

            adjacency.get(file).add(target);
            const toLayer = getLayer(target);
            const isCrossLayer = fromLayer !== toLayer;

            // ARCH-03: src/workspace/** 内部除 ports.js 外禁止导入任何外部层
            if (fromLayer === "workspace" && isCrossLayer && file !== "src/workspace/ports.js") {
                violations.push({
                    rule: "ARCH-03",
                    file,
                    line: req.line,
                    message: `src/workspace 域内文件禁止直接导入外部层 ${target}（外部依赖必须经 src/workspace/ports.js 注入）`,
                });
            }

            // ARCH-03: 仅 ui/coordination/main 允许消费 src/workspace
            if (toLayer === "workspace" && isCrossLayer && !WORKSPACE_ALLOWED_CALLERS.has(fromLayer)) {
                violations.push({
                    rule: "ARCH-03",
                    file,
                    line: req.line,
                    message: `层 ${fromLayer} 禁止导入 src/workspace（仅允许 ui / coordination / main）`,
                });
            }

            // ARCH-01: 层依赖方向矩阵
            if (isCrossLayer) {
                if (target === "src/main.js") {
                    violations.push({
                        rule: "ARCH-01",
                        file,
                        line: req.line,
                        message: `禁止逆向依赖组合根 src/main.js`,
                    });
                } else if (toLayer === "ui" && fromLayer !== "main") {
                    violations.push({
                        rule: "ARCH-01",
                        file,
                        line: req.line,
                        message: `非 UI 层 ${fromLayer} 禁止逆向依赖 UI 层 (${target})`,
                    });
                } else if (toLayer === "sync" && fromLayer !== "main") {
                    violations.push({
                        rule: "ARCH-01",
                        file,
                        line: req.line,
                        message: `仅组合根 src/main.js 允许导入 sync 层 (${target})`,
                    });
                } else if (fromLayer === "api" && target === "src/security/index.js") {
                    violations.push({
                        rule: "ARCH-01",
                        file,
                        line: req.line,
                        message: `api 层禁止依赖 src/security/index.js（仅允许消费安全纯工具 UrlValidator）`,
                    });
                } else if (allowedTargets && !allowedTargets.includes(toLayer)) {
                    violations.push({
                        rule: "ARCH-01",
                        file,
                        line: req.line,
                        message: `未授权跨层依赖 ${fromLayer} -> ${toLayer} (${target})`,
                    });
                }

                // ARCH-02: 跨层导入必须经 barrel index.js 或显式白名单公开接缝
                const isBarrel = target.endsWith("/index.js");
                if (!isBarrel && !PUBLIC_SEAM_WHITELIST.has(target)) {
                    violations.push({
                        rule: "ARCH-02",
                        file,
                        line: req.line,
                        message: `跨层深导未公开内部文件 ${target}（应改走层 barrel index.js 或公开接缝）`,
                    });
                }
            }
        }

        // ARCH-05: 非 UI 层 DOM 与面板选择器守卫
        if (PURE_ZERO_DOM_LAYERS.has(fromLayer)) {
            for (const hit of collectLineMatches(lexed.codeText, DOM_CALL_RX)) {
                violations.push({
                    rule: "ARCH-05",
                    file,
                    line: hit.line,
                    message: `纯无头域层 ${fromLayer} 禁止访问 DOM (${hit.match})`,
                });
            }
            for (const lit of lexed.stringLiterals) {
                if (PANEL_SELECTOR_RX.test(lit.value)) {
                    PANEL_SELECTOR_RX.lastIndex = 0;
                    violations.push({
                        rule: "ARCH-05",
                        file,
                        line: lit.line,
                        message: `纯无头域层 ${fromLayer} 禁止引用面板选择器 (${lit.value.match(PANEL_SELECTOR_RX)?.[0]})`,
                    });
                }
                PANEL_SELECTOR_RX.lastIndex = 0;
            }
        } else if (ZERO_PANEL_SELECTOR_LAYERS.has(fromLayer)) {
            for (const lit of lexed.stringLiterals) {
                const matched = lit.value.match(PANEL_SELECTOR_RX);
                if (matched) {
                    violations.push({
                        rule: "ARCH-05",
                        file,
                        line: lit.line,
                        message: `非 UI 服务层 ${fromLayer} 禁止耦合 UI 面板选择器 (${matched[0]})，应改经 EventBus/回调解耦`,
                    });
                }
            }
        } else if (Object.prototype.hasOwnProperty.call(BUCKET_B_DOM_RATCHET, file)) {
            const domCalls = collectLineMatches(lexed.codeText, DOM_CALL_RX).length;
            let panelCount = 0;
            for (const lit of lexed.stringLiterals) {
                const matched = lit.value.match(PANEL_SELECTOR_RX);
                if (matched) panelCount += matched.length;
            }
            const totalDomTokens = domCalls + panelCount;
            const limit = BUCKET_B_DOM_RATCHET[file];
            if (totalDomTokens > limit) {
                violations.push({
                    rule: "ARCH-05",
                    file,
                    line: 1,
                    message: `Bucket B 历史文件 DOM/面板耦合计数超出棘轮上限 ${limit}（当前 ${totalDomTokens}）`,
                });
            }
        }

        // ARCH-07: src/workspace/** 除 ports.js 外禁止裸调 NotionAPI 写入方法
        if (fromLayer === "workspace" && file !== "src/workspace/ports.js") {
            for (const hit of collectLineMatches(lexed.codeText, NOTION_WRITE_METHOD_RX)) {
                violations.push({
                    rule: "ARCH-07",
                    file,
                    line: hit.line,
                    message: `src/workspace 域内禁止绕过 notionPort 裸调 ${hit.match}`,
                });
            }
        }
    }

    // ARCH-03: 跨层文件环检查（Tarjan SCC）
    const crossLayerCycles = findCrossLayerCycles(adjacency);
    for (const cycle of crossLayerCycles) {
        violations.push({
            rule: "ARCH-03",
            file: cycle.files[0],
            line: 1,
            message: `检测到跨层循环依赖环 [${cycle.layers.join(" <-> ")}]: ${cycle.files.join(" -> ")}`,
        });
    }

    return {
        ok: violations.length === 0,
        violations,
        stats: {
            srcFiles: srcFiles.length,
            scriptFiles: scriptFiles.length,
            crossLayerCycles: crossLayerCycles.length,
            elapsedMs: Date.now() - startMs,
        },
    };
}

if (require.main === module) {
    const report = analyzeArchitecture();
    if (report.ok) {
        console.log(
            `[PASS] arch-guard: 0 violations (${report.stats.srcFiles} src + ${report.stats.scriptFiles} scripts, ` +
            `${report.stats.crossLayerCycles} cross-layer cycles, ${report.stats.elapsedMs}ms)`
        );
        process.exit(0);
    } else {
        console.error(`[FAIL] arch-guard: ${report.violations.length} violation(s) found:`);
        for (const v of report.violations) {
            console.error(`  - [${v.rule}] ${v.file}:${v.line} — ${v.message}`);
        }
        process.exit(1);
    }
}

module.exports = {
    analyzeArchitecture,
    lexJs,
    getLayer,
    GLOBAL_HARD_LOC_LIMIT,
    DEFAULT_FILE_LOC_LIMIT,
    LEGACY_LOC_RATCHET,
    ALLOWED_LAYER_DEPS,
    PUBLIC_SEAM_WHITELIST,
    BUCKET_B_DOM_RATCHET,
};
