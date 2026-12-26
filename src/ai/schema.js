"use strict";

// AI 输出 schema 校验层（ISS-20260723-009, CWE-94）。
// AI 返回的属性名/值/URL 直接写入 Notion，prompt injection 可经 AI 输出写入恶意 URL
// 或异常属性。本模块统一校验 AI 输出，复用 UrlValidator 保持 URL 安全原语单一来源，
// 并提供 parseAIJson 统一入口（正则提取+JSON.parse+按 name 路由校验），消除 7 个消费点
// 的重复三段式，为 ai/index.js 拆分（ISS-20260723-010）预留接缝。

const { UrlValidator } = require("../security/UrlValidator");

const AISchema = {
    // 长度上限
    MAX_PROP_NAME: 64,
    MAX_TITLE: 2000,
    MAX_RICH_TEXT: 2000,
    MAX_SELECT_NAME: 100,
    MAX_EMOJI: 32,
    MAX_NUMBER: 1e15,

    // 属性名白名单：中英数字 + 下划线/连字符/空格
    PROP_NAME_RE: /^[一-龥a-zA-Z0-9 _\-]+$/,

    // Notion 保留/系统属性名（不可作 AI 生成的自定义属性，避免与系统字段冲突）
    NOTION_RESERVED_NAMES: new Set([
        "title", "created_time", "last_edited_time", "created_by", "last_edited_by",
        "url", "path", "Name",
    ]),

    // P4 收敛(c03): 原型链危险键 —— 作为普通对象下标赋值会走 setter/污染原型而非自有属性
    FORBIDDEN_PROP_NAMES: new Set(["__proto__", "constructor", "prototype"]),

    // 合法属性类型白名单
    ALLOWED_PROPERTY_TYPES: new Set([
        "title", "rich_text", "number", "select", "multi_select",
        "checkbox", "date", "url", "email", "phone_number", "status",
    ]),

    // _normalizeNotionProperties 对象值允许的 Notion 属性类型键（拒 relation/people/files 等系统字段）
    ALLOWED_OBJECT_VALUE_TYPES: new Set([
        "title", "rich_text", "number", "select", "multi_select",
        "checkbox", "date", "url", "email", "phone_number", "status",
    ]),

    // ISO 8601 日期正则（简化：YYYY-MM-DD 或带时间）
    ISO_DATE_RE: /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2})?(\.\d+)?(Z|[+-]\d{2}:?\d{2})?)?$/,

    // 校验 AI 返回的页面外部 URL（icon/cover）。转发 UrlValidator.validatePageExternalUrl。
    validatePageExternalUrl: (url) => {
        return UrlValidator.validatePageExternalUrl(url);
    },

    // 校验属性名：严格 string + 白名单 + 截断 + 拒 Notion/原型保留名（F-25 阻断 ["__proto__"] 数组绕过）。
    validatePropertyName: (name) => {
        if (typeof name !== "string") return "";
        let n = name.trim();
        if (!n) return "";
        if (n.length > AISchema.MAX_PROP_NAME) n = n.slice(0, AISchema.MAX_PROP_NAME);
        if (!AISchema.PROP_NAME_RE.test(n)) return "";
        if (AISchema.NOTION_RESERVED_NAMES.has(n)) return "";
        if (AISchema.FORBIDDEN_PROP_NAMES.has(n)) return "";
        return n;
    },

    // 校验属性类型。返回 { valid, type } 或 { valid: false }。
    validatePropertyType: (type) => {
        const t = String(type || "").trim();
        if (AISchema.ALLOWED_PROPERTY_TYPES.has(t)) return { valid: true, type: t };
        return { valid: false };
    },

    // 校验属性值（按 type）。返回规范化值或 null（非法/应跳过）。
    validatePropertyValue: (val, type) => {
        if (val === undefined || val === null) return null;
        switch (type) {
            case "title":
            case "rich_text":
                return String(val).slice(0, type === "title" ? AISchema.MAX_TITLE : AISchema.MAX_RICH_TEXT);
            case "select":
            case "status":
                return String(val).trim().slice(0, AISchema.MAX_SELECT_NAME);
            case "multi_select": {
                const arr = Array.isArray(val) ? val : [val];
                return arr.slice(0, 30).map((v) => String(v || "").trim()).filter(Boolean)
                    .map((v) => v.slice(0, AISchema.MAX_SELECT_NAME));
            }
            case "number": {
                const n = Number(val);
                if (!isFinite(n) || Math.abs(n) > AISchema.MAX_NUMBER) return null;
                return n;
            }
            case "checkbox":
                // P4 共识(dsf): Boolean("false")===true —— 字符串假值会被写成 true
                return val === true || val === 1 || String(val).trim().toLowerCase() === "true";
            case "date":
                return AISchema.ISO_DATE_RE.test(String(val).trim()) ? String(val).trim() : null;
            case "url":
                // v3.14.6 (S-07): url 属性必须 http(s) 公网 —— 拒 javascript:/data:/ftp: 写入
                return UrlValidator.validatePageExternalUrl(String(val).trim())
                    ? String(val).trim().slice(0, AISchema.MAX_RICH_TEXT)
                    : null;
            case "email":
            case "phone_number":
                return String(val).trim().slice(0, AISchema.MAX_RICH_TEXT);
            default:
                return String(val).slice(0, AISchema.MAX_RICH_TEXT);
        }
    },

    // 校验 emoji（icon）。长度 + 拒控制字符。
    validateEmoji: (emoji) => {
        const e = String(emoji || "").trim();
        if (!e) return "";
        // P4 共识(dsf+glm): 控制字符过滤必须在前 —— 原实现超长分支先 return 截断值, 绕过过滤
        if (/[\x00-\x1f\x7f]/.test(e)) return "";
        if (e.length > AISchema.MAX_EMOJI) return e.slice(0, AISchema.MAX_EMOJI);
        return e;
    },

    // 规范化 _normalizeNotionProperties 的对象值：仅允许 ALLOWED_OBJECT_VALUE_TYPES 顶层键，
    // 拒 relation/people/files/created_by/created_time/last_edited_time 等系统/关联字段，
    // 并深层清洗 rich_text/title（移除 mention/equation 及非法 link/href URL）与标量类型。
    // 返回清洗后的对象或 null（应跳过）。
    sanitizeObjectValue: (value) => {
        if (!value || typeof value !== "object" || Array.isArray(value)) return null;
        const sanitizeRichTextArray = (items, maxLen) => {
            if (!Array.isArray(items)) return null;
            const out = [];
            for (const item of items) {
                if (out.length >= 50) break;
                if (!item || typeof item !== "object" || Array.isArray(item)) continue;
                if (item.mention || item.equation) continue;
                if (item.type !== undefined && item.type !== "text") continue;
                if (typeof item.text === "string" && item.type === undefined && item.href === undefined) {
                    out.push({ text: item.text.slice(0, maxLen) });
                    continue;
                }
                const rawText = item.text && typeof item.text === "object" ? item.text : null;
                if (!rawText || typeof rawText.content !== "string") continue;
                const cleanText = { content: rawText.content.slice(0, maxLen) };
                if (rawText.link && typeof rawText.link === "object" && typeof rawText.link.url === "string") {
                    const candidateUrl = rawText.link.url.trim();
                    if (UrlValidator.validatePageExternalUrl(candidateUrl)) {
                        cleanText.link = { url: candidateUrl.slice(0, AISchema.MAX_RICH_TEXT) };
                    }
                }
                const cleanItem = { type: "text", text: cleanText };
                if (typeof item.href === "string") {
                    const candidateHref = item.href.trim();
                    if (UrlValidator.validatePageExternalUrl(candidateHref)) {
                        cleanItem.href = candidateHref.slice(0, AISchema.MAX_RICH_TEXT);
                    }
                }
                if (item.annotations && typeof item.annotations === "object" && !Array.isArray(item.annotations)) {
                    const cleanAnn = {};
                    for (const flag of ["bold", "italic", "strikethrough", "underline", "code"]) {
                        if (typeof item.annotations[flag] === "boolean") cleanAnn[flag] = item.annotations[flag];
                    }
                    if (typeof item.annotations.color === "string" && item.annotations.color.length <= 32) {
                        cleanAnn.color = item.annotations.color;
                    }
                    if (Object.keys(cleanAnn).length > 0) cleanItem.annotations = cleanAnn;
                }
                out.push(cleanItem);
            }
            return out.length > 0 ? out : null;
        };

        const cleaned = {};
        let hasValid = false;
        for (const key of Object.keys(value)) {
            if (!AISchema.ALLOWED_OBJECT_VALUE_TYPES.has(key)) continue;
            const raw = value[key];
            if (key === "rich_text" || key === "title") {
                const sanitized = sanitizeRichTextArray(raw, key === "title" ? AISchema.MAX_TITLE : AISchema.MAX_RICH_TEXT);
                if (sanitized) { cleaned[key] = sanitized; hasValid = true; }
            } else if (key === "number") {
                if (typeof raw === "number" && isFinite(raw) && Math.abs(raw) <= AISchema.MAX_NUMBER) {
                    cleaned[key] = raw; hasValid = true;
                }
            } else if (key === "checkbox") {
                if (typeof raw === "boolean") { cleaned[key] = raw; hasValid = true; }
            } else if (key === "select" || key === "status") {
                if (raw && typeof raw === "object" && typeof raw.name === "string" && raw.name.trim()) {
                    cleaned[key] = { name: raw.name.trim().slice(0, AISchema.MAX_SELECT_NAME) };
                    hasValid = true;
                }
            } else if (key === "multi_select") {
                if (Array.isArray(raw)) {
                    const opts = raw
                        .filter((o) => o && typeof o === "object" && typeof o.name === "string" && o.name.trim())
                        .slice(0, 30)
                        .map((o) => ({ name: o.name.trim().slice(0, AISchema.MAX_SELECT_NAME) }));
                    if (opts.length > 0) { cleaned[key] = opts; hasValid = true; }
                }
            } else if (key === "date") {
                if (raw && typeof raw === "object" && typeof raw.start === "string" && AISchema.ISO_DATE_RE.test(raw.start.trim())) {
                    const d = { start: raw.start.trim() };
                    if (typeof raw.end === "string" && AISchema.ISO_DATE_RE.test(raw.end.trim())) d.end = raw.end.trim();
                    cleaned[key] = d; hasValid = true;
                }
            } else if (key === "url" || key === "email" || key === "phone_number") {
                const validated = AISchema.validatePropertyValue(raw, key);
                if (validated !== null && validated !== "") {
                    cleaned[key] = validated; hasValid = true;
                }
            }
        }
        return hasValid ? cleaned : null;
    },

    // 校验 extractToDatabase 结构：properties/entries 均为 Array、properties[i].name/type 非空 string。
    // 返回 { ok: true } 或 { ok: false, reason }。
    validateExtractToDatabaseSchema: (data) => {
        if (!data || typeof data !== "object") return { ok: false, reason: "AI 返回的数据不是对象" };
        if (!Array.isArray(data.properties)) return { ok: false, reason: "AI 返回的 properties 不是数组" };
        if (!Array.isArray(data.entries)) return { ok: false, reason: "AI 返回的 entries 不是数组" };
        if (data.entries.length === 0) return { ok: false, reason: "未能从页面中提取到有效条目" };
        if (data.properties.length > 30) return { ok: false, reason: "AI 返回的属性数量超过上限（最多 30 个）" };
        if (data.entries.length > 50) return { ok: false, reason: "AI 返回的条目数量超过上限（最多 50 条）" };
        for (const prop of data.properties) {
            if (!prop || typeof prop.name !== "string" || !prop.name.trim() ||
                typeof prop.type !== "string" || !prop.type.trim()) {
                return { ok: false, reason: "AI 返回的属性结构无效（name/type 缺失）" };
            }
        }
        // P4 收敛(c04): entries 项类型也必须校验 —— 消费侧逐条解引用, null 会崩
        for (const entry of data.entries) {
            if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
                return { ok: false, reason: "AI 返回的条目结构无效（应为对象）" };
            }
        }
        return { ok: true };
    },

    // 校验 bookmark AI 摘要结构：title/summary 均为 string（防 AI 返回非字符串注入，
    // CWE-94，ISS-010 W8 SEC-009）。返回 { ok: true } 或 { ok: false, reason }。
    // 长度上限由消费侧 normalizeText 截断，此处只校验类型。
    validateBookmarkSummarySchema: (data) => {
        if (!data || typeof data !== "object" || Array.isArray(data)) return { ok: false, reason: "AI 返回的摘要不是对象" };
        if (data.title !== undefined && typeof data.title !== "string") {
            return { ok: false, reason: "AI 返回的 title 不是字符串" };
        }
        if (data.summary !== undefined && typeof data.summary !== "string") {
            return { ok: false, reason: "AI 返回的 summary 不是字符串" };
        }
        return { ok: true };
    },

    // 校验 editPlan 结构（ISS-013 Handlers.js:933 迁移接缝）。
    // mode 为 string（可选）；content_updates 若存在须为 Array 且每项含 old_str/new_str 字符串。
    // 字段级空值保护由消费点已做（hasValidContentUpdates），此处只校验顶层结构 + 可选字段类型。
    validateEditPlanSchema: (data) => {
        if (!data || typeof data !== "object" || Array.isArray(data)) return { ok: false, reason: "AI 返回的编辑计划不是对象" };
        if (data.mode !== undefined && typeof data.mode !== "string") return { ok: false, reason: "AI 返回的 mode 不是字符串" };
        if (data.content_updates !== undefined) {
            if (!Array.isArray(data.content_updates)) return { ok: false, reason: "AI 返回的 content_updates 不是数组" };
            for (const u of data.content_updates) {
                if (!u || typeof u.old_str !== "string" || typeof u.new_str !== "string") {
                    return { ok: false, reason: "AI 返回的 content_updates 项缺少 old_str/new_str" };
                }
            }
        }
        return { ok: true };
    },

    // 校验 generatePages 结构（ISS-013 Handlers.js:1874 迁移接缝）。
    // children 须为非空 Array 且每项为对象（title/icon/description 字段级校验由消费点 validatePropertyValue/validateEmoji 做）。
    validateGeneratePagesSchema: (data) => {
        if (!data || typeof data !== "object" || Array.isArray(data)) return { ok: false, reason: "AI 返回的页面结构不是对象" };
        if (!Array.isArray(data.children) || data.children.length === 0) return { ok: false, reason: "AI 未能规划出有效的子页面结构" };
        if (data.children.length > 50) return { ok: false, reason: "AI 规划的子页面数量超过上限（最多 50 个）" };
        for (const c of data.children) {
            if (!c || typeof c !== "object" || Array.isArray(c)) return { ok: false, reason: "AI 返回的子页面项不是对象" };
        }
        return { ok: true };
    },

    // 校验 agentPlan 结构（F-11: 步数上限 <=10、强校验 intent/params、禁止嵌套 compound/agent_task）
    validateAgentPlanSchema: (data) => {
        if (!data || typeof data !== "object" || Array.isArray(data)) return { ok: false, reason: "AI 返回的执行计划不是对象" };
        if (!Array.isArray(data.plan) || data.plan.length === 0) return { ok: false, reason: "AI 未能分解出有效的执行步骤" };
        if (data.plan.length > 10) return { ok: false, reason: "AI 返回的执行步骤超过上限（最多 10 步）" };
        for (const s of data.plan) {
            if (!s || typeof s !== "object" || Array.isArray(s) || typeof s.explanation !== "string") {
                return { ok: false, reason: "AI 返回的执行步骤缺少 explanation" };
            }
            if (typeof s.intent !== "string" || !s.intent.trim()) {
                return { ok: false, reason: "AI 返回的执行步骤缺少有效的 intent" };
            }
            if (s.intent === "compound" || s.intent === "agent_task") {
                return { ok: false, reason: `禁止在 Agent 计划中嵌套 ${s.intent} 步骤` };
            }
            if (s.params !== undefined && (!s.params || typeof s.params !== "object" || Array.isArray(s.params))) {
                return { ok: false, reason: "AI 返回的执行步骤 params 必须为对象" };
            }
        }
        if (data.explanation !== undefined && typeof data.explanation !== "string") return { ok: false, reason: "AI 返回的 explanation 不是字符串" };
        return { ok: true };
    },

    // F-26: 净化 AI 生成写入 Notion 的 Markdown（零点击图片外带信标剥离 + 链接/引用定义/自动链接协议与 SSRF 校验）
    // 按围栏代码块（``` / ~~~）分段跳过，块内采用单遍栈预计算括号匹配 + 线性扫描（严格 O(N) 无回溯风险），
    // 阻断嵌套方括号、跨行目标、引用式图片及 !![x](a)(url) 二次拼接复活。
    sanitizeAIMarkdown: (markdown) => {
        if (typeof markdown !== "string" || !markdown) return String(markdown ?? "");

        const sanitizePlainLabel = (raw) => String(raw || "")
            .replace(/[\[\]!<>]/g, "")
            .replace(/\s+/g, " ")
            .trim();

        const formatFilteredImage = (rawAlt) => {
            const label = sanitizePlainLabel(rawAlt);
            return label ? `（图片已过滤：${label}）` : "（图片已过滤）";
        };

        const findCodeSpans = (text) => {
            const spans = [];
            let i = 0;
            while (i < text.length) {
                if (text[i] === "\\" && i + 1 < text.length) {
                    i += 2;
                    continue;
                }
                if (text[i] === "`") {
                    let ticks = 1;
                    while (i + ticks < text.length && text[i + ticks] === "`") ticks++;
                    const marker = "`".repeat(ticks);
                    // 安全边界：行内代码跨度仅限单行内配对（多行代码由外层 CommonMark §4.5 围栏保护），
                    // 阻断攻击者用跨行反引号配对吞并中间段落的恶意图片/链接逃逸消毒
                    const lineEnd = text.indexOf("\n", i + ticks);
                    const limit = lineEnd === -1 ? text.length : lineEnd;
                    let searchFrom = i + ticks;
                    let closeIdx = -1;
                    while (searchFrom < limit) {
                        const hit = text.indexOf(marker, searchFrom);
                        if (hit === -1 || hit + ticks > limit) break;
                        const beforeOk = hit === 0 || text[hit - 1] !== "`";
                        const afterOk = text[hit + ticks] !== "`";
                        if (beforeOk && afterOk) {
                            closeIdx = hit;
                            break;
                        }
                        searchFrom = hit + 1;
                    }
                    if (closeIdx !== -1) {
                        spans.push([i, closeIdx + ticks]);
                        i = closeIdx + ticks;
                        continue;
                    }
                    i += ticks;
                    continue;
                }
                i++;
            }
            return spans;
        };

        const extractUrlToken = (rawTarget) => {
            const target = String(rawTarget || "").trim();
            if (!target) return "";
            if (target.startsWith("<")) {
                const m = target.match(/^<([^>\r\n]+)>/);
                return m ? m[1].trim() : "";
            }
            return target.split(/\s+/)[0] || "";
        };

        const normalizeRefKey = (raw) => String(raw || "").trim().replace(/\s+/g, " ").toLowerCase();

        const sanitizeChunk = (text, imageRefs, linkRefs, depth = 0) => {
            if (!text) return text;
            // fail-closed: 超出递归层数上限时剥离整段深层嵌套，绝不原样放行未消毒文本
            if (depth > 8) return "（深层嵌套已过滤）";
            const codeSpans = findCodeSpans(text);
            const codeStartMap = new Map();
            for (const [s, e] of codeSpans) codeStartMap.set(s, e);

            // 单遍栈预计算 `[` -> `]`（跳过行内代码跨度）与 `(` -> `)`（严格 O(N)，且不应用 codeStartMap：
            // CommonMark §6.5 规定链接目标 `(...)` 内不解析反引号代码跨度，防目标内反引号吞并闭合 `)`）
            const bracketMatch = new Map();
            const bracketStack = [];
            for (let i = 0; i < text.length; ) {
                const spanEnd = codeStartMap.get(i);
                if (spanEnd !== undefined) { i = spanEnd; continue; }
                const ch = text[i];
                if (ch === "\\" && i + 1 < text.length) { i += 2; continue; }
                if (ch === "[") {
                    bracketStack.push(i);
                } else if (ch === "]" && bracketStack.length > 0) {
                    bracketMatch.set(bracketStack.pop(), i);
                }
                i++;
            }

            const parenMatch = new Map();
            const parenStack = [];
            let inAngleInParen = false;
            for (let i = 0; i < text.length; i++) {
                const ch = text[i];
                if (ch === "\\" && i + 1 < text.length) { i++; continue; }
                if (ch === "\n") inAngleInParen = false;
                if (ch === "<" && parenStack.length > 0 && !inAngleInParen && (i === 0 || /[\s(]/.test(text[i - 1]))) {
                    inAngleInParen = true;
                } else if (ch === ">" && inAngleInParen) {
                    inAngleInParen = false;
                } else if (!inAngleInParen) {
                    if (ch === "(") {
                        parenStack.push(i);
                    } else if (ch === ")" && parenStack.length > 0) {
                        parenMatch.set(parenStack.pop(), i);
                    }
                }
            }

            let out = "";
            let i = 0;
            while (i < text.length) {
                const spanEnd = codeStartMap.get(i);
                if (spanEnd !== undefined) {
                    out += text.slice(i, spanEnd);
                    i = spanEnd;
                    continue;
                }
                if (text[i] === "\\" && i + 1 < text.length) {
                    out += text.slice(i, i + 2);
                    i += 2;
                    continue;
                }

                // 尖括号自动链接 <scheme:...>
                if (text[i] === "<") {
                    const closeGt = text.indexOf(">", i + 1);
                    if (closeGt !== -1) {
                        const inner = text.slice(i + 1, closeGt);
                        if (/^[a-zA-Z][a-zA-Z0-9+.-]*:[^\s<>]+$/.test(inner)) {
                            if (!UrlValidator.validatePageExternalUrl(inner)) {
                                out += "（链接已过滤）";
                            } else {
                                try {
                                    out += `<${new URL(inner).href}>`;
                                } catch {
                                    out += "（链接已过滤）";
                                }
                            }
                            i = closeGt + 1;
                            continue;
                        }
                    }
                }

                const isImage = text[i] === "!" && text[i + 1] === "[";
                const openBracket = isImage ? i + 1 : (text[i] === "[" ? i : -1);
                if (openBracket !== -1 && bracketMatch.has(openBracket)) {
                    const closeBracket = bracketMatch.get(openBracket);
                    const innerLabel = text.slice(openBracket + 1, closeBracket);
                    const afterIdx = closeBracket + 1;

                    // Case A: 行内目标 (...)，支持跨行与嵌套圆括号
                    if (afterIdx < text.length && text[afterIdx] === "(" && parenMatch.has(afterIdx)) {
                        const closeParen = parenMatch.get(afterIdx);
                        if (isImage) {
                            out += formatFilteredImage(innerLabel);
                            i = closeParen + 1;
                            continue;
                        }
                        const rawTarget = text.slice(afterIdx + 1, closeParen);
                        const urlToken = extractUrlToken(rawTarget);
                        const cleanLabel = sanitizeChunk(innerLabel, imageRefs, linkRefs, depth + 1);
                        if (!urlToken || !UrlValidator.validatePageExternalUrl(urlToken)) {
                            out += cleanLabel;
                        } else {
                            try {
                                const normalized = new URL(urlToken).href;
                                // 防守不变式：禁止未转义 `!` 后直接紧跟 `[`（阻断残余 `!` 复活活图片）
                                if (out.endsWith("!") && !out.endsWith("\\!")) {
                                    out = out.slice(0, -1) + "\\!";
                                }
                                out += `[${cleanLabel}](${normalized})`;
                            } catch {
                                out += cleanLabel;
                            }
                        }
                        i = closeParen + 1;
                        continue;
                    }

                    // Case B: 引用式图片 ![alt][ref] / ![alt][] / 简写 ![alt]（或未闭合括号图片）
                    if (isImage) {
                        let refEnd = closeBracket;
                        let refKey = normalizeRefKey(innerLabel);
                        if (afterIdx < text.length && text[afterIdx] === "[" && bracketMatch.has(afterIdx)) {
                            const refClose = bracketMatch.get(afterIdx);
                            const explicitRef = text.slice(afterIdx + 1, refClose);
                            if (explicitRef.trim()) refKey = normalizeRefKey(explicitRef);
                            refEnd = refClose;
                        }
                        if (refKey) imageRefs.add(refKey);
                        out += formatFilteredImage(innerLabel);
                        i = refEnd + 1;
                        continue;
                    }

                    // Case C: 普通引用式链接 [label][ref] 或简写 [ref]（记录合法链接引用）
                    if (afterIdx < text.length && text[afterIdx] === "[" && bracketMatch.has(afterIdx)) {
                        const refClose = bracketMatch.get(afterIdx);
                        const explicitRef = text.slice(afterIdx + 1, refClose);
                        const refKey = normalizeRefKey(explicitRef.trim() ? explicitRef : innerLabel);
                        if (refKey && refKey.length <= 120) linkRefs.add(refKey);
                    } else if (afterIdx < text.length && text[afterIdx] !== ":") {
                        const refKey = normalizeRefKey(innerLabel);
                        if (refKey && refKey.length <= 120) linkRefs.add(refKey);
                    }
                } else if (isImage) {
                    // 未闭合 `![` 转义 `!`，阻止与内层 `[x](url)` 组合复活图片
                    out += "\\![";
                    i += 2;
                    continue;
                }

                out += text[i];
                i++;
            }
            return out;
        };

        const sanitizeRefDefinitions = (chunk, imageRefs, linkRefs) => {
            const chunkLines = chunk.split("\n");
            const outLines = [];
            for (let i = 0; i < chunkLines.length; i++) {
                const line = chunkLines[i];
                const defHead = line.match(/^(\s{0,3})\[([^\]]+)\]:[ \t]*(.*)$/);
                if (defHead) {
                    const indent = defHead[1];
                    const refId = defHead[2];
                    const refKey = normalizeRefKey(refId);
                    let rest = defHead[3].trim();
                    let consumedNext = false;
                    if (!rest && i + 1 < chunkLines.length) {
                        const nextTrimmed = chunkLines[i + 1].trim();
                        if (nextTrimmed && !/^\[[^\]]+\]:/.test(nextTrimmed)) {
                            rest = nextTrimmed;
                            consumedNext = true;
                        }
                    }
                    if (rest) {
                        const urlToken = extractUrlToken(rest);
                        if (imageRefs.has(refKey) && !linkRefs.has(refKey)) {
                            outLines.push(`${indent}（图片引用定义已过滤）`);
                            if (consumedNext) i++;
                            continue;
                        }
                        if (!urlToken || !UrlValidator.validatePageExternalUrl(urlToken)) {
                            outLines.push(`${indent}（链接定义已过滤）`);
                            if (consumedNext) i++;
                            continue;
                        }
                        try {
                            const normalized = new URL(urlToken).href;
                            outLines.push(`${indent}[${refId}]: ${normalized}`);
                            if (consumedNext) i++;
                            continue;
                        } catch {
                            outLines.push(`${indent}（链接定义已过滤）`);
                            if (consumedNext) i++;
                            continue;
                        }
                    }
                }
                outLines.push(line);
            }
            return outLines.join("\n");
        };

        // CommonMark §2.2: 入口统一将 CRLF / 孤立 CR 归一为 LF，阻断混合换行导致闭围栏失配绕过与 Windows CRLF 代码块误伤
        const lines = markdown.replace(/\r\n?/g, "\n").split("\n");
        const segments = [];
        let fence = null;
        let curLines = [];
        let curIsFence = false;
        const flushSegment = () => {
            if (curLines.length > 0) {
                segments.push({ isFence: curIsFence, text: curLines.join("\n") });
                curLines = [];
            }
        };
        for (let i = 0; i < lines.length; i++) {
            // CommonMark §4.5: 围栏仅允许 0-3 个前导空格，且反引号围栏的 info string 禁止包含反引号
            const fenceMatch = lines[i].match(/^ {0,3}(`{3,}|~{3,})(.*)$/);
            if (fenceMatch) {
                const ch = fenceMatch[1][0];
                const len = fenceMatch[1].length;
                const rest = fenceMatch[2] || "";
                if (!fence) {
                    if (ch === "`" && rest.includes("`")) {
                        curLines.push(lines[i]);
                        continue;
                    }
                    flushSegment();
                    fence = { ch, len };
                    curIsFence = true;
                    curLines.push(lines[i]);
                    continue;
                } else if (fence.ch === ch && len >= fence.len && /^[ \t]*$/.test(rest)) {
                    curLines.push(lines[i]);
                    flushSegment();
                    fence = null;
                    curIsFence = false;
                    continue;
                }
            }
            curLines.push(lines[i]);
        }
        flushSegment();

        const imageRefs = new Set();
        const linkRefs = new Set();
        const pass1 = segments.map((seg) => (
            seg.isFence ? seg : { isFence: false, text: sanitizeChunk(seg.text, imageRefs, linkRefs, 0) }
        ));
        return pass1
            .map((seg) => (seg.isFence ? seg.text : sanitizeRefDefinitions(seg.text, imageRefs, linkRefs)))
            .join("\n");
    },

    sanitizeEditUpdates: (updates) => {
        if (!Array.isArray(updates)) return [];
        return updates.map((u) => (u && typeof u === "object"
            ? { ...u, new_str: typeof u.new_str === "string" ? AISchema.sanitizeAIMarkdown(u.new_str) : u.new_str }
            : u));
    },

    // 校验 intent 结构（ISS-013 index.js:1899 迁移接缝）。
    // intent 须为 string（白名单强校验仍由消费点 _resolveIntentExecutor 做，schema 只防 AI 返回非字符串/非对象注入）。
    // steps 若存在须为 Array（长度截断由消费点做）。
    validateIntentSchema: (data) => {
        if (!data || typeof data !== "object" || Array.isArray(data)) return { ok: false, reason: "AI 返回的意图不是对象" };
        if (typeof data.intent !== "string") return { ok: false, reason: "AI 返回的 intent 不是字符串" };
        if (data.steps !== undefined && !Array.isArray(data.steps)) return { ok: false, reason: "AI 返回的 steps 不是数组" };
        if (data.explanation !== undefined && typeof data.explanation !== "string") return { ok: false, reason: "AI 返回的 explanation 不是字符串" };
        return { ok: true };
    },

    // 校验 workspaceConnection 结构（跨源关联候选 AI 草稿）。
    // recommendedAction 白名单；其余字段类型/长度由消费点再截断。
    ALLOWED_WORKSPACE_ACTIONS: new Set(["merge", "review", "enrich", "archive"]),
    validateWorkspaceConnectionSchema: (data) => {
        if (!data || typeof data !== "object" || Array.isArray(data)) {
            return { ok: false, reason: "AI 返回的跨源关联建议不是对象" };
        }
        if (data.canonicalTitle !== undefined && typeof data.canonicalTitle !== "string") {
            return { ok: false, reason: "AI 返回的 canonicalTitle 不是字符串" };
        }
        if (data.title !== undefined && typeof data.title !== "string") {
            return { ok: false, reason: "AI 返回的 title 不是字符串" };
        }
        if (data.summary !== undefined && typeof data.summary !== "string") {
            return { ok: false, reason: "AI 返回的 summary 不是字符串" };
        }
        if (data.recommendedAction !== undefined) {
            if (typeof data.recommendedAction !== "string") {
                return { ok: false, reason: "AI 返回的 recommendedAction 不是字符串" };
            }
            const action = data.recommendedAction.trim().toLowerCase();
            if (action && !AISchema.ALLOWED_WORKSPACE_ACTIONS.has(action)) {
                return { ok: false, reason: "AI 返回的 recommendedAction 不在白名单" };
            }
        }
        if (data.nextStep !== undefined && typeof data.nextStep !== "string") {
            return { ok: false, reason: "AI 返回的 nextStep 不是字符串" };
        }
        if (data.mergeReason !== undefined && typeof data.mergeReason !== "string") {
            return { ok: false, reason: "AI 返回的 mergeReason 不是字符串" };
        }
        if (data.tags !== undefined) {
            if (!Array.isArray(data.tags)) return { ok: false, reason: "AI 返回的 tags 不是数组" };
            for (const tag of data.tags) {
                if (typeof tag !== "string") return { ok: false, reason: "AI 返回的 tags 项不是字符串" };
            }
        }
        return { ok: true };
    },

    // 校验 Agent 工具调用对象（toolCall）：拒绝缺失/非字符串/原型链键 tool、非对象/原型污染 args、非字符串 thought。
    validateToolCallSchema: (data) => {
        if (!data || typeof data !== "object" || Array.isArray(data)) {
            return { ok: false, reason: "AI 返回的 toolCall 不是对象" };
        }
        if (typeof data.tool !== "string" || !data.tool.trim() || data.tool.length > 64) {
            return { ok: false, reason: "AI 返回的 toolCall 缺少有效的 tool 字符串" };
        }
        if (AISchema.FORBIDDEN_PROP_NAMES.has(data.tool.trim())) {
            return { ok: false, reason: "AI 返回的 toolCall 使用了禁止的原型键" };
        }
        if (data.args !== undefined) {
            if (!data.args || typeof data.args !== "object" || Array.isArray(data.args)) {
                return { ok: false, reason: "AI 返回的 toolCall.args 必须是普通对象" };
            }
            const argKeys = Object.keys(data.args);
            if (argKeys.length > 64) {
                return { ok: false, reason: "AI 返回的 toolCall.args 参数数量过多" };
            }
            for (const key of argKeys) {
                if (AISchema.FORBIDDEN_PROP_NAMES.has(key)) {
                    return { ok: false, reason: "AI 返回的 toolCall.args 包含禁止的原型键" };
                }
            }
        }
        if (data.thought !== undefined && typeof data.thought !== "string") {
            return { ok: false, reason: "AI 返回的 toolCall.thought 不是字符串" };
        }
        return { ok: true };
    },

    // 平衡括号 JSON 对象扫描器（替代贪婪 /\{[\s\S]*\}/）：
    // 严格追踪 JSON 字符串与转义字符，防止跨多个 JSON 块误吞或字符串内括号破坏配对。
    extractBalancedJsonObject: (rawText) => {
        const text = String(rawText || "");
        let sawOpenBrace = false;
        let lastParseError = null;
        for (let start = 0; start < text.length; start++) {
            if (text[start] !== "{") continue;
            sawOpenBrace = true;
            let depth = 0;
            let inString = false;
            let escaped = false;
            for (let i = start; i < text.length; i++) {
                const ch = text[i];
                if (inString) {
                    if (escaped) {
                        escaped = false;
                    } else if (ch === "\\") {
                        escaped = true;
                    } else if (ch === "\"") {
                        inString = false;
                    }
                    continue;
                }
                if (ch === "\"") {
                    inString = true;
                } else if (ch === "{") {
                    depth++;
                } else if (ch === "}") {
                    depth--;
                    if (depth === 0) {
                        const candidate = text.slice(start, i + 1);
                        try {
                            return { ok: true, value: JSON.parse(candidate), raw: candidate };
                        } catch (error) {
                            lastParseError = error;
                            break;
                        }
                    }
                }
            }
        }
        if (!sawOpenBrace) {
            return { ok: false, reason: "AI 响应中未找到 JSON" };
        }
        return {
            ok: false,
            reason: `AI 返回的 JSON 格式无效: ${lastParseError ? lastParseError.message : "括号未闭合"}`,
        };
    },

    // 统一 AI JSON 解析入口：平衡括号提取 + JSON.parse + 按 name 路由校验。
    // name ∈ {"extractToDatabase"|"generatePages"|"editPlan"|"intent"|"agentPlan"|"toolCall"|"bookmarkSummary"|"workspaceConnection"}。
    // 返回 { ok: true, value } 或 { ok: false, reason }。
    parseAIJson: (name, rawText) => {
        if (!rawText) return { ok: false, reason: "AI 响应为空" };
        if (typeof rawText !== "string") return { ok: false, reason: "AI 响应不是字符串" };
        const extracted = AISchema.extractBalancedJsonObject(rawText);
        if (!extracted.ok) return extracted;
        const parsed = extracted.value;
        const validators = {
            extractToDatabase: AISchema.validateExtractToDatabaseSchema,
            bookmarkSummary: AISchema.validateBookmarkSummarySchema,
            editPlan: AISchema.validateEditPlanSchema,
            generatePages: AISchema.validateGeneratePagesSchema,
            agentPlan: AISchema.validateAgentPlanSchema,
            intent: AISchema.validateIntentSchema,
            toolCall: AISchema.validateToolCallSchema,
            workspaceConnection: AISchema.validateWorkspaceConnectionSchema,
        };
        const validator = validators[name];
        if (validator) {
            const r = validator(parsed);
            if (!r.ok) return r;
        }
        return { ok: true, value: parsed };
    },
};

module.exports = { AISchema };
