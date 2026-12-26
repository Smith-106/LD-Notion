"use strict";
/**
 * scripts/arch-guard.js — 零依赖 O(N) 确定性架构边界静态护栏（ARCH-01 ~ ARCH-10）
 *
 * 用法:
 *   node scripts/arch-guard.js         # 校验当前仓库，违规时退出码 1
 *   const { analyzeArchitecture } = require("./scripts/arch-guard");
 */

const fs = require("fs");
const path = require("path");
const { lexJs } = require("./arch-lexer");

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
    "src/utils/backup-crypto.js",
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

// ARCH-05: 零 DOM 容忍纯域层 & 零面板选择器泄露服务层 & Bucket B 历史棘轮（同层新文件默认 0 容忍）
const PURE_ZERO_DOM_LAYERS = Object.freeze(new Set([
    "config", "errors", "storage", "sync", "sync-lock", "coordination", "adapter", "workspace",
]));
const ZERO_PANEL_SELECTOR_LAYERS = Object.freeze(new Set([
    "import", "bridge", "ai", "export", "extract", "utils",
]));
const BUCKET_B_LAYERS = Object.freeze(new Set(["security", "auth"]));
const BUCKET_B_DOM_RATCHET = Object.freeze({
    "src/security/index.js": 11,
    "src/auth/index.js": 7,
});

const WORKSPACE_ALLOWED_CALLERS = Object.freeze(new Set(["ui", "coordination", "main"]));
// ARCH-07 (M6): 全仓 Notion 写边界 —— 仅 API 原语层与已收束至 OperationGuard/GuardedWrite 的写入适配器允许调用 NotionAPI 写入方法
const ARCH07_AUTHORIZED_WRITE_FILES = Object.freeze(new Set([
    "src/api/index.js",
    "src/api/notion-upload.js",
    "src/api/chunked-write.js",
    "src/workspace/ports.js",
    "src/ai/index.js",
    "src/ai/ai-classifier.js",
    "src/ai/handlers/batch.js",
    "src/ai/handlers/content.js",
    "src/ai/handlers/pageCrud.js",
    "src/ai/tools/write-tools.js",
    "src/bridge/BookmarkAutoImporter.js",
    "src/bridge/BookmarkExporter.js",
    "src/export/index.js",
    "src/sync/SyncEngine.js",
    "src/sync/SyncLedger.js",
]));
const NOTION_WRITE_METHOD_RX = /\bNotionAPI\s*\.\s*(createChildPage|createPageObject|createDatabasePage|createPage|createPageInPage|createDatabase|createComment|updateDatabase|updatePage|updatePageMeta|updatePageMarkdown|updateBlock|appendBlocks|appendBlockChildren|appendPageMarkdown|deleteBlock|deletePage|archivePage|duplicatePage|uploadFileToNotion|uploadFileContent)\b/g;
const NOTION_WRITE_VERBS = Object.freeze(new Set(["POST", "PATCH", "DELETE"]));
const DOM_CALL_RX = /\bdocument\s*\.\s*(getElementById|querySelector|querySelectorAll|createElement|body|head|documentElement)\b/g;
const PANEL_SELECTOR_RX = /#(?:ldb|gclip)-[a-zA-Z0-9_-]*/g;
// ARCH-08 (M6 已归零): 全局文档级面板 ID 查询棘轮归零，严禁新增 document.querySelector/getElementById("#ldb-|#gclip-...")
const GLOBAL_PANEL_ID_QUERY_RATCHET = Object.freeze({});
const PANEL_ID_QUERY_ARG_RX = /(?:^|[\s,>+~])#(?:ldb|gclip)-[a-zA-Z0-9_-]*/;
const PANEL_ID_GETBYID_ARG_RX = /^(?:ldb|gclip)-[a-zA-Z0-9_-]*/;
// ARCH-09 (DISC-SEC-03): 禁止在 Notion `url` 属性写入口用弱 `/^https?:\/\//i` 代替 UrlValidator
const WEAK_HTTP_SCHEME_REGEX_RX = /^\/\^https\?:\\\/\\\/(?:[^/]*)\/[a-z]*$/;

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
    const joined = normalizeRelPath(path.posix.normalize(path.posix.join(fromDir, specifier))).replace(/\/+$/, "");
    const candidates = [joined, `${joined}.js`, `${joined}/index.js`];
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
                } else if (!allowedTargets || !allowedTargets.includes(toLayer)) {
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
        } else if (BUCKET_B_LAYERS.has(fromLayer)) {
            const domCalls = collectLineMatches(lexed.codeText, DOM_CALL_RX).length;
            let panelCount = 0;
            for (const lit of lexed.stringLiterals) {
                const matched = lit.value.match(PANEL_SELECTOR_RX);
                if (matched) panelCount += matched.length;
            }
            const totalDomTokens = domCalls + panelCount;
            const limit = Object.prototype.hasOwnProperty.call(BUCKET_B_DOM_RATCHET, file)
                ? BUCKET_B_DOM_RATCHET[file]
                : 0;
            if (totalDomTokens > limit) {
                violations.push({
                    rule: "ARCH-05",
                    file,
                    line: 1,
                    message: `${fromLayer} 层文件 DOM/面板耦合计数超出棘轮上限 ${limit}（当前 ${totalDomTokens}）`,
                });
            }
        }

        // ARCH-07 (M6 全仓化): 除已授权 API 原语/受守卫写入适配器外，全仓禁止裸调 NotionAPI 写入方法或写动词 request
        const tokens = lexed.tokens || [];
        if (!ARCH07_AUTHORIZED_WRITE_FILES.has(file)) {
            for (const hit of collectLineMatches(lexed.codeText, NOTION_WRITE_METHOD_RX)) {
                violations.push({
                    rule: "ARCH-07",
                    file,
                    line: hit.line,
                    message: fromLayer === "workspace"
                        ? `src/workspace 域内禁止绕过 notionPort 裸调 ${hit.match}`
                        : `非授权写模块禁止绕过 OperationGuard/GuardedWrite 裸调 ${hit.match}`,
                });
            }
            for (let t = 0; t + 4 < tokens.length; t++) {
                if (tokens[t].type !== "ident" || tokens[t].value !== "NotionAPI") continue;
                if (tokens[t + 1].type !== "punct" || tokens[t + 1].value !== ".") continue;
                if (tokens[t + 2].type !== "ident" || tokens[t + 2].value !== "request") continue;
                if (tokens[t + 3].type !== "punct" || tokens[t + 3].value !== "(") continue;
                const verbTok = tokens[t + 4];
                if (verbTok.type !== "string") continue;
                const verb = verbTok.value.toUpperCase();
                if (!NOTION_WRITE_VERBS.has(verb)) continue;
                // 放行 Notion 只读查询/检索 POST 端点（/databases/.../query 与 /search）
                const endpointTok = (t + 6 < tokens.length && tokens[t + 5].type === "punct" && tokens[t + 5].value === ",")
                    ? tokens[t + 6]
                    : null;
                const endpointStr = endpointTok && (endpointTok.type === "string" || endpointTok.type === "template-head" || endpointTok.type === "template-tail")
                    ? String(endpointTok.value || "")
                    : "";
                let isReadOnlyPost = false;
                if (verb === "POST") {
                    if (endpointStr === "/search" || endpointStr.endsWith("/query")) {
                        isReadOnlyPost = true;
                    } else if (endpointTok && endpointTok.type === "template-head") {
                        // 处理形如 `/databases/${encodeURIComponent(id)}/query` 的模板串尾段（跳过嵌套括号）
                        let depth = 0;
                        for (let k = t + 7; k < Math.min(tokens.length, t + 40); k++) {
                            const tk = tokens[k];
                            if (tk.type === "punct" && (tk.value === "(" || tk.value === "{")) depth++;
                            else if (tk.type === "punct" && (tk.value === ")" || tk.value === "}")) {
                                if (depth === 0) break;
                                depth--;
                            } else if (depth === 0 && tk.type === "punct" && tk.value === ",") {
                                break;
                            }
                            if (tk.type === "template-tail" && String(tk.value || "").endsWith("/query")) {
                                isReadOnlyPost = true;
                                break;
                            }
                        }
                    }
                }
                if (isReadOnlyPost) continue;
                violations.push({
                    rule: "ARCH-07",
                    file,
                    line: tokens[t].line,
                    message: `非授权写模块禁止裸调 NotionAPI.request("${verb}", ...) 绕过写边界守卫`,
                });
            }
        }

        // ARCH-08 (DISC-SEC-03): 禁止新增文档级 document.querySelector/getElementById 查询面板 ID（#ldb-/#gclip-）
        const globalPanelQueryHits = [];
        for (let t = 0; t + 4 < tokens.length; t++) {
            const t0 = tokens[t];
            const t1 = tokens[t + 1];
            const t2 = tokens[t + 2];
            const t3 = tokens[t + 3];
            const t4 = tokens[t + 4];
            if (t0.type !== "ident" || t0.value !== "document") continue;
            if (t1.type !== "punct" || t1.value !== ".") continue;
            if (t2.type !== "ident" || !["querySelector", "querySelectorAll", "getElementById"].includes(t2.value)) continue;
            if (t3.type !== "punct" || t3.value !== "(") continue;
            if (t4.type !== "string" && t4.type !== "template-head") continue;
            const matched = t2.value === "getElementById"
                ? PANEL_ID_GETBYID_ARG_RX.test(t4.value)
                : PANEL_ID_QUERY_ARG_RX.test(t4.value);
            if (matched) {
                globalPanelQueryHits.push({ line: t0.line, call: `document.${t2.value}("${t4.value}")` });
            }
        }
        const globalPanelLimit = Object.prototype.hasOwnProperty.call(GLOBAL_PANEL_ID_QUERY_RATCHET, file)
            ? GLOBAL_PANEL_ID_QUERY_RATCHET[file]
            : 0;
        if (globalPanelQueryHits.length > globalPanelLimit) {
            for (const hit of globalPanelQueryHits.slice(globalPanelLimit)) {
                violations.push({
                    rule: "ARCH-08",
                    file,
                    line: hit.line,
                    message: `禁止新增全局文档级面板 ID 查询 ${hit.call}（应绑定面板根节点 panel.querySelector，防 Light DOM 遮蔽）`,
                });
            }
        }

        // ARCH-09 (DISC-SEC-03): 禁止在 Notion `url` 属性写入点用弱 /^https?:\/\//i 替代 UrlValidator
        for (let t = 0; t < tokens.length; t++) {
            const tok = tokens[t];
            if (tok.type !== "regex" || !WEAK_HTTP_SCHEME_REGEX_RX.test(tok.value)) continue;
            const winStart = Math.max(0, t - 20);
            const winEnd = Math.min(tokens.length - 1, t + 20);
            let nearNotionUrlSink = false;
            for (let k = winStart; k + 2 <= winEnd; k++) {
                const a = tokens[k];
                const b = tokens[k + 1];
                const c = tokens[k + 2];
                // 形态 A: `{ url: ... }` Notion 属性对象写入
                if (a.type === "punct" && a.value === "{" && b.type === "ident" && b.value === "url" && c.type === "punct" && c.value === ":") {
                    nearNotionUrlSink = true;
                    break;
                }
                // 形态 B: `.type === "url"` Notion schema 属性判定
                if (a.type === "ident" && a.value === "type" && b.type === "punct" && b.value === "="
                    && k + 4 <= winEnd && tokens[k + 4].type === "string" && tokens[k + 4].value === "url") {
                    nearNotionUrlSink = true;
                    break;
                }
            }
            if (nearNotionUrlSink) {
                violations.push({
                    rule: "ARCH-09",
                    file,
                    line: tok.line,
                    message: `Notion url 属性写入点禁止使用弱正则 ${tok.value}，必须改用 UrlValidator.validatePageExternalUrl（或注入的 validateExternalUrl）`,
                });
            }
        }

        // ARCH-10 (M3b): src/ai/** 内所有 _textToBlocks / textToBlocks 写路径必须前置 AISchema.sanitizeAIMarkdown
        if (fromLayer === "ai" && file !== "src/ai/BlockConverter.js" && file !== "src/ai/index.js") {
            const sanitizedVars = new Set();
            for (let t = 0; t + 2 < tokens.length; t++) {
                // 识别 `varName = ...` 流敏感追踪：经 sanitizeAIMarkdown 标记为安全，否则清除脏状态
                if (tokens[t].type === "ident" && tokens[t + 1].type === "punct" && tokens[t + 1].value === "=") {
                    let rhsSanitized = false;
                    for (let k = t + 2; k < Math.min(tokens.length, t + 12); k++) {
                        if (tokens[k].type === "punct" && (tokens[k].value === ";" || tokens[k].value === ",")) break;
                        if (tokens[k].type === "ident" && tokens[k].value === "sanitizeAIMarkdown") {
                            rhsSanitized = true;
                            break;
                        }
                    }
                    if (rhsSanitized) {
                        sanitizedVars.add(tokens[t].value);
                    } else {
                        sanitizedVars.delete(tokens[t].value);
                    }
                }
                // 检测 `._textToBlocks(...)` 或 `.textToBlocks(...)` 调用
                if (
                    tokens[t].type === "punct" && tokens[t].value === "."
                    && tokens[t + 1].type === "ident" && (tokens[t + 1].value === "_textToBlocks" || tokens[t + 1].value === "textToBlocks")
                    && tokens[t + 2].type === "punct" && tokens[t + 2].value === "("
                ) {
                    // 放行 src/ai/handlers/content.js 转发壳 `_textToBlocks: (text) => { return BlockConverter.textToBlocks(text); }`
                    if (file === "src/ai/handlers/content.js" && t >= 1 && tokens[t - 1].type === "ident" && tokens[t - 1].value === "BlockConverter") {
                        continue;
                    }
                    // 收集括号内的实参 token
                    let depth = 1;
                    let argEnd = t + 3;
                    let inlineSanitized = false;
                    while (argEnd < tokens.length && depth > 0) {
                        const tk = tokens[argEnd];
                        if (tk.type === "punct" && tk.value === "(") depth++;
                        else if (tk.type === "punct" && tk.value === ")") depth--;
                        if (depth > 0 && tk.type === "ident" && tk.value === "sanitizeAIMarkdown") {
                            inlineSanitized = true;
                        }
                        argEnd++;
                    }
                    if (inlineSanitized) continue;
                    const argTokens = tokens.slice(t + 3, Math.max(t + 3, argEnd - 1));
                    const isSanitizedVar = argTokens.length === 1
                        && argTokens[0].type === "ident"
                        && sanitizedVars.has(argTokens[0].value);
                    if (!isSanitizedVar) {
                        violations.push({
                            rule: "ARCH-10",
                            file,
                            line: tokens[t + 1].line,
                            message: `src/ai 层调用 ${tokens[t + 1].value}(...) 前必须经 AISchema.sanitizeAIMarkdown(...) 消毒`,
                        });
                    }
                }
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
    GLOBAL_PANEL_ID_QUERY_RATCHET,
    ARCH07_AUTHORIZED_WRITE_FILES,
};
