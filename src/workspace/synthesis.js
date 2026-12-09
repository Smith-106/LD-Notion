"use strict";

// src/workspace/synthesis.js — 工作区确定性产物合成（Markdown 报告 / 协作包 / 跨源候选工作流 / Schema / DB 属性）
// 与只读 AI 增强引擎（Prompt Injection 第①层隔离 + 第④层 AISchema 校验）。
// 严格纯域模块：零 DOM、零直接外部层导入（外部 AI 能力统一经 aiPort 注入）。

const defaultIsolateContent = (content) => String(content ?? "").replace(/</g, "&lt;").replace(/>/g, "&gt;");
// F-28: 纯域内联 Markdown 元数据转义，阻断换行注入标题/列表及链接/HTML 注入
const mdInline = (value) => String(value ?? "").replace(/[\r\n]+/g, " ").replace(/[\\`*_\[\]<>]/g, "\\$&");
const mdInlineUrl = (value) => String(value ?? "").replace(/[\r\n\x00-\x1f\x7f]+/g, "").replace(/[<>[\]()]/g, (ch) => encodeURIComponent(ch));
const defaultGetViewPct = (count, total) => (total > 0 ? Math.round((count / total) * 100) : 0);
const defaultValidateExternalUrl = (raw) => {
    if (typeof raw !== "string" || !raw || /[\x00-\x1f\x7f]/.test(raw)) return false;
    let u;
    try { u = new URL(raw); } catch { return false; }
    if ((u.protocol !== "http:" && u.protocol !== "https:") || u.username || u.password) return false;
    const h = u.hostname.replace(/\.+$/, "").toLowerCase();
    if (!h || h === "localhost" || h.endsWith(".localhost") || h === "metadata.google.internal" || h === "metadata.goog" || h === "instance-data") return false;
    if (h.startsWith("[")) return false;
    if (!h.includes(".")) return false;
    const m = h.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
    if (m) {
        const [a, b] = [Number(m[1]), Number(m[2])];
        if (a === 0 || a === 10 || a === 127 || a >= 224 || (a === 100 && b >= 64 && b <= 127) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254)) return false;
    }
    return true;
};

function defaultBuildFallbackSummary(model) {
    const lines = [];
    const connections = Array.isArray(model?.connectionCandidates) ? model.connectionCandidates : [];
    const duplicates = Array.isArray(model?.duplicateCandidates) ? model.duplicateCandidates : [];
    if (connections.length > 0) {
        lines.push(`- 检测到 ${connections.length} 组跨源关联候选，优先适合作为统一知识条目的合并入口。`);
    } else {
        lines.push("- 当前还没有明显的跨源同标题或同链接候选，统一知识层更多依赖来源字段与分类字段补齐。");
    }
    if (model?.missingSourcePages > 0 || model?.missingDatePages > 0 || model?.missingCategoryPages > 0) {
        lines.push(`- 结构缺口仍然存在：未标记 ${model.missingSourcePages || 0}，缺时间 ${model.missingDatePages || 0}，未分类 ${model.missingCategoryPages || 0}。`);
    } else {
        lines.push("- 当前扫描范围内的来源、时间和分类字段已经全部齐备。");
    }
    if (duplicates.length > 0) {
        lines.push(`- 发现 ${duplicates.length} 组同标题重复候选，建议优先核对合并。`);
    }
    return lines.join("\n");
}

function cloneJson(value, fallback) {
    try {
        return JSON.parse(JSON.stringify(value));
    } catch {
        return fallback;
    }
}

function buildWorkspaceInsightMarkdown(model, options = {}) {
    const aiSummary = options.aiSummary || "";
    const getViewPct = typeof options.getViewPct === "function" ? options.getViewPct : defaultGetViewPct;
    const buildFallbackSummary = typeof options.buildFallbackSummary === "function"
        ? options.buildFallbackSummary
        : defaultBuildFallbackSummary;

    if (!model?.scannedAt) {
        return "# 工作区洞察报告\n\n尚未刷新工作区视图，暂无可分享的数据。";
    }

    const scannedAt = new Date(model.scannedAt).toLocaleString("zh-CN", { hour12: false });
    const structuredPct = getViewPct(model.structuredPages, model.totalPages);
    const sourceLines = (model.sourceBreakdown || []).length > 0
        ? model.sourceBreakdown.map((item) => `- ${mdInline(item.label)}：${item.count} 页（${item.pct}%）`)
        : ["- 暂无来源分布数据"];
    const categoryLines = (model.categoryBreakdown || []).length > 0
        ? model.categoryBreakdown.slice(0, 8).map((item) => `- ${mdInline(item.label)}：${item.count} 页（${item.pct}%）`)
        : ["- 暂无分类统计"];
    const timelineLines = (model.timeline || []).length > 0
        ? model.timeline.map((item) => `- ${mdInline(item.label)}：${item.count} 页`)
        : ["- 暂无时间线数据"];
    const relationshipLines = (model.relationships || []).length > 0
        ? model.relationships.slice(0, 8).map((item) => `- ${mdInline(item.label)}：${item.count} 页（${item.pct}%）`)
        : ["- 暂无来源关系数据"];
    const funnelLines = (model.funnel || []).length > 0
        ? model.funnel.map((item) => `- ${mdInline(item.label)}：${item.count} 页（${item.pct}%）`)
        : ["- 暂无漏斗数据"];
    const duplicateLines = (model.duplicateCandidates || []).length > 0
        ? model.duplicateCandidates.map((item) => `- ${mdInline(item.label)}：${item.count} 页，来源 ${mdInline(item.sources.join(" + ")) || "未标记"}`)
        : ["- 暂无同标题重复候选"];
    const connectionLines = (model.connectionCandidates || []).length > 0
        ? model.connectionCandidates.map((item) => `- ${mdInline(item.label)}：${item.count} 页，原因：${mdInline(item.reason)}`)
        : ["- 暂无跨源关联候选"];
    const summaryBlock = String(aiSummary || "").trim() || buildFallbackSummary(model);

    return [
        "# 工作区洞察报告",
        "",
        `- 扫描时间：${scannedAt}`,
        `- 页面总数：${model.totalPages}`,
        `- 覆盖数据库：${model.totalDatabases}`,
        `- 已识别来源：${model.sourcedPages}`,
        `- 结构完整率：${structuredPct}%`,
        "",
        "## 洞察摘要",
        summaryBlock,
        "",
        "## 导出漏斗",
        ...funnelLines,
        "",
        "## 来源分布",
        ...sourceLines,
        "",
        "## 分类分布",
        ...categoryLines,
        "",
        "## 全局时间线",
        ...timelineLines,
        "",
        "## 来源关系图",
        ...relationshipLines,
        "",
        "## 重复候选",
        ...duplicateLines,
        "",
        "## 跨源关联候选",
        ...connectionLines,
        "",
        "## 待补齐缺口",
        `- 未标记来源：${model.missingSourcePages}`,
        `- 缺少时间字段：${model.missingDatePages}`,
        `- 未完成分类：${model.missingCategoryPages}`,
    ].join("\n");
}

function buildWorkspaceCollaborationPackage(model, syncModel, options = {}) {
    if (!model?.scannedAt) {
        throw new Error("请先刷新工作区视图。");
    }

    const insightSummaryRaw = String(options.insightSummary || "").trim();
    const buildFallbackSummary = typeof options.buildFallbackSummary === "function"
        ? options.buildFallbackSummary
        : defaultBuildFallbackSummary;
    const buildInsightMarkdown = typeof options.buildInsightMarkdown === "function"
        ? options.buildInsightMarkdown
        : (m, s) => buildWorkspaceInsightMarkdown(m, { aiSummary: s, getViewPct: options.getViewPct, buildFallbackSummary });

    const markdown = options.insightMarkdown || buildInsightMarkdown(model, insightSummaryRaw);
    const generatedAt = options.updatedAt || Date.now();
    const summaryText = insightSummaryRaw || buildFallbackSummary(model);

    return {
        packageType: "ld-notion-workspace-collaboration",
        packageVersion: 1,
        generatedAt: new Date(generatedAt).toISOString(),
        workspace: {
            scannedAt: new Date(Number(model.scannedAt || generatedAt)).toISOString(),
            maxPages: Number(model.maxPages || 0),
            totalPages: Number(model.totalPages || 0),
            totalDatabases: Number(model.totalDatabases || 0),
            sourcedPages: Number(model.sourcedPages || 0),
            datedPages: Number(model.datedPages || 0),
            categorizedPages: Number(model.categorizedPages || 0),
            structuredPages: Number(model.structuredPages || 0),
            missingSourcePages: Number(model.missingSourcePages || 0),
            missingDatePages: Number(model.missingDatePages || 0),
            missingCategoryPages: Number(model.missingCategoryPages || 0),
            recognizedSources: cloneJson(model.recognizedSources || [], []),
            sourceBreakdown: cloneJson(model.sourceBreakdown || [], []),
            categoryBreakdown: cloneJson(model.categoryBreakdown || [], []),
            timeline: cloneJson(model.timeline || [], []),
            relationships: cloneJson(model.relationships || [], []),
            funnel: cloneJson(model.funnel || [], []),
            duplicateCandidates: cloneJson(model.duplicateCandidates || [], []),
            connectionCandidates: cloneJson(model.connectionCandidates || [], []),
        },
        insight: {
            summary: summaryText,
            markdown,
            updatedAt: new Date(generatedAt).toISOString(),
        },
        syncCenter: {
            enabledCount: Number(syncModel?.enabledCount || 0),
            runningCount: Number(syncModel?.runningCount || 0),
            issueCount: Number(syncModel?.issueCount || 0),
            latestSuccessSource: String(syncModel?.latestSuccessSource || "尚未建立"),
            latestSuccessLabel: String(syncModel?.latestSuccessLabel || "暂无成功记录"),
            sourceRows: cloneJson(syncModel?.sourceRows || [], []),
        },
    };
}

function buildWorkspaceCollaborationPackageMarkdown(collabPackage) {
    const candidateLines = Array.isArray(collabPackage?.workspace?.connectionCandidates) && collabPackage.workspace.connectionCandidates.length > 0
        ? collabPackage.workspace.connectionCandidates.map((item) => `- ${mdInline(item.label)}：${item.count} 条，原因 ${mdInline(item.reason)}`)
        : ["- 暂无跨源关联候选"];
    const duplicateLines = Array.isArray(collabPackage?.workspace?.duplicateCandidates) && collabPackage.workspace.duplicateCandidates.length > 0
        ? collabPackage.workspace.duplicateCandidates.map((item) => `- ${mdInline(item.label)}：${item.count} 条，来源 ${mdInline(Array.isArray(item.sources) ? item.sources.join(" + ") : "")}`)
        : ["- 暂无重复候选"];
    const syncLines = Array.isArray(collabPackage?.syncCenter?.sourceRows) && collabPackage.syncCenter.sourceRows.length > 0
        ? collabPackage.syncCenter.sourceRows.map((row) => `- ${mdInline(row.label)}：${mdInline(row.outcomeLabel)}，最近成功 ${mdInline(row.lastSuccessLabel)}，基线 ${mdInline(row.watermarkLabel)}`)
        : ["- 暂无同步中心摘要"];
    const payload = JSON.stringify(collabPackage, null, 2);

    return [
        "# 工作区协作包",
        "",
        `- 生成时间：${collabPackage?.generatedAt || ""}`,
        `- 页面总数：${collabPackage?.workspace?.totalPages || 0}`,
        `- 数据库总数：${collabPackage?.workspace?.totalDatabases || 0}`,
        `- 已启用同步来源：${collabPackage?.syncCenter?.enabledCount || 0}`,
        "",
        "## 协作摘要",
        collabPackage?.insight?.summary || "暂无协作摘要",
        "",
        "## 工作区洞察",
        collabPackage?.insight?.markdown || "暂无洞察内容",
        "",
        "## 统一候选概览",
        ...candidateLines,
        "",
        "## 重复候选概览",
        ...duplicateLines,
        "",
        "## 同步中心摘要",
        ...syncLines,
        "",
        "## 结构化协作包 JSON",
        "```json",
        payload,
        "```",
    ].join("\n");
}

function buildCandidateActionLabel(action) {
    const normalized = String(action || "").trim().toLowerCase();
    if (normalized === "merge") return "合并整理";
    if (normalized === "enrich") return "补充信息";
    if (normalized === "archive") return "暂缓归档";
    return "人工复核";
}

function buildCandidateWorkflow(candidate, aiDraft = null) {
    const normalized = String(aiDraft?.recommendedAction || "review").trim().toLowerCase();
    const presets = {
        merge: {
            actionLabel: "合并整理",
            actionNames: ["合并整理", "合并", "Merge"],
            statusLabel: "待处理",
            statusNames: ["待处理", "待合并", "待办", "未开始", "Not started", "Backlog", "Inbox", "To do"],
            defaultNextStep: "确认主条目后合并重复来源，并补充统一摘要。",
        },
        review: {
            actionLabel: "人工复核",
            actionNames: ["人工复核", "复核", "Review"],
            statusLabel: "待复核",
            statusNames: ["待复核", "待处理", "待办", "未开始", "Not started", "Backlog", "Inbox", "To do"],
            defaultNextStep: "人工确认这些来源是否属于同一知识条目。",
        },
        enrich: {
            actionLabel: "补充信息",
            actionNames: ["补充信息", "补充", "Enrich"],
            statusLabel: "待补充",
            statusNames: ["待补充", "待处理", "待办", "未开始", "Not started", "Backlog", "Inbox", "To do"],
            defaultNextStep: "先补充缺失来源上下文，再决定是否合并。",
        },
        archive: {
            actionLabel: "暂缓归档",
            actionNames: ["暂缓归档", "归档", "Archive"],
            statusLabel: "已搁置",
            statusNames: ["已搁置", "暂缓", "归档", "Not started", "Backlog"],
            defaultNextStep: "暂缓处理，保留候选以备后续复核。",
        },
    };

    // P4 收敛(c17): 原型链键守卫 —— 防止 AI 返回 constructor/__proto__ 命中 Object 原型成员
    const preset = Object.prototype.hasOwnProperty.call(presets, normalized) ? presets[normalized] : presets.review;
    return {
        recommendedAction: normalized || "review",
        actionLabel: preset.actionLabel,
        actionNames: preset.actionNames,
        statusLabel: preset.statusLabel,
        statusNames: preset.statusNames,
        nextStep: String(aiDraft?.nextStep || preset.defaultNextStep).trim().slice(0, 200),
        mergeReason: String(aiDraft?.mergeReason || `${candidate?.reason || "跨源候选"}，建议保留为统一知识条目的整理入口。`).trim().slice(0, 200),
    };
}

function buildCandidateAIPrompt(candidate, isolateContent = defaultIsolateContent) {
    const items = Array.isArray(candidate?.items) ? candidate.items : [];
    const safeIsolate = typeof isolateContent === "function" ? isolateContent : defaultIsolateContent;
    return [
        "你是知识整理助手。请基于以下跨源关联候选，输出一个适合写回 Notion 的统一知识条目整理建议。",
        "要求：",
        "1. 只返回 JSON，不要包含任何额外说明。",
        "2. canonicalTitle 使用中文，20 字以内，适合作为统一知识条目标题。",
        "3. summary 使用中文，80 字以内，概括这些候选的共同主题与价值。",
        "4. recommendedAction 只能是 merge、review、enrich、archive 之一。",
        "5. nextStep 使用一句中文，给出下一步整理动作。",
        "6. mergeReason 使用一句中文，说明为什么它们应该合并或关联。",
        "7. tags 返回 1-5 个短标签。",
        "",
        "JSON Schema:",
        "{\"canonicalTitle\":\"\",\"summary\":\"\",\"recommendedAction\":\"merge|review|enrich|archive\",\"nextStep\":\"\",\"mergeReason\":\"\",\"tags\":[\"\"]}",
        "",
        // 五层防御第①层：不可信 Notion 元数据统一经 isolateContent 隔离在 <user_content> 内
        `<user_content>\n${safeIsolate(JSON.stringify({
            label: candidate?.label || "",
            reason: candidate?.reason || "",
            count: Number(candidate?.count || items.length || 0),
            sources: Array.isArray(candidate?.sources) ? candidate.sources : [],
            url: candidate?.url || "",
            items: items.map((item) => ({
                title: item?.title || "",
                source: item?.source || "",
                parentLabel: item?.parentLabel || "",
                url: item?.url || "",
            })),
        }, null, 2))}\n</user_content>`,
    ].join("\n");
}

function buildCandidateTitle(candidate, index = 0, aiDraft = null) {
    const firstTitle = String(candidate?.items?.[0]?.title || "").trim();
    const fallbackLabel = String(candidate?.label || "").trim();
    const aiTitle = String(aiDraft?.canonicalTitle || "").trim();
    const baseTitle = aiTitle || firstTitle || fallbackLabel || `候选 ${index + 1}`;
    const reason = String(candidate?.reason || "").trim();
    const fullTitle = reason ? `统一候选 · ${baseTitle} · ${reason}` : `统一候选 · ${baseTitle}`;
    return fullTitle.slice(0, 200);
}

function buildCandidateMarkdown(candidate, savedAt = Date.now(), aiDraft = null, buildWorkflowFn = buildCandidateWorkflow) {
    const items = Array.isArray(candidate?.items) ? candidate.items : [];
    const sourceList = Array.isArray(candidate?.sources) ? candidate.sources.filter(Boolean) : [];
    const exportedAt = new Date(savedAt).toLocaleString("zh-CN", { hour12: false });
    const workflow = buildWorkflowFn(candidate, aiDraft);
    const lines = [
        "# 统一候选条目",
        "",
        `- 候选标签：${mdInline(candidate?.label || "未命名候选")}`,
        `- 原因：${mdInline(candidate?.reason || "未标记")}`,
        `- 来源组合：${mdInline(sourceList.join(" + ") || "未标记")}`,
        `- 候选数量：${items.length}`,
        `- 导出时间：${exportedAt}`,
    ];

    if (candidate?.url) lines.push(`- 候选链接：${mdInlineUrl(candidate.url)}`);
    if (candidate?.key) lines.push(`- 候选键：${mdInline(candidate.key)}`);

    lines.push("", "## 处理状态");
    lines.push(`- 当前状态：${mdInline(workflow.statusLabel)}`);
    lines.push(`- 建议动作：${mdInline(workflow.actionLabel)}`);
    lines.push(`- 下一步：${mdInline(workflow.nextStep)}`);
    lines.push(`- 合并理由：${mdInline(workflow.mergeReason)}`);

    if (aiDraft) {
        lines.push("", "## AI 整理建议");
        if (aiDraft.canonicalTitle) lines.push(`- 统一标题：${mdInline(aiDraft.canonicalTitle)}`);
        if (aiDraft.summary) lines.push(`- 摘要：${mdInline(aiDraft.summary)}`);
        if (Array.isArray(aiDraft.tags) && aiDraft.tags.length > 0) {
            lines.push(`- AI 标签：${mdInline(aiDraft.tags.join(" / "))}`);
        }
    }

    lines.push("", "## 候选条目明细");
    if (items.length === 0) {
        lines.push("- 当前候选没有可写入的条目明细。");
    } else {
        items.forEach((item, index) => {
            lines.push(`### 条目 ${index + 1}`);
            lines.push(`- 标题：${mdInline(item?.title || "未命名页面")}`);
            lines.push(`- 来源：${mdInline(item?.source || "未标记")}`);
            lines.push(`- 上级归属：${mdInline(item?.parentLabel || "未标记")}`);
            lines.push(`- 页面 ID：${mdInline(item?.id || "")}`);
            if (item?.url) lines.push(`- URL：${mdInlineUrl(item.url)}`);
            lines.push("");
        });
    }

    return lines.join("\n").trim();
}

function getCandidateSchemaDefinition() {
    const statusOptions = [
        "待处理", "待复核", "待补充", "待合并", "待办", "未开始", "已搁置", "暂缓", "归档",
    ].map((name) => ({ name }));
    const actionOptions = [
        "合并整理", "人工复核", "补充信息", "暂缓归档", "合并", "复核", "补充", "归档",
    ].map((name) => ({ name }));

    return {
        "来源": { typeName: "rich_text", schema: { rich_text: {} } },
        "来源类型": { typeName: "rich_text", schema: { rich_text: {} } },
        "分类": { typeName: "rich_text", schema: { rich_text: {} } },
        "标签": { typeName: "multi_select", schema: { multi_select: { options: [] } } },
        "链接": { typeName: "url", schema: { url: {} } },
        "描述": { typeName: "rich_text", schema: { rich_text: {} } },
        "摘要": { typeName: "rich_text", schema: { rich_text: {} } },
        "AI摘要": { typeName: "rich_text", schema: { rich_text: {} } },
        "状态": { typeName: "select", schema: { select: { options: statusOptions } } },
        "处理状态": { typeName: "select", schema: { select: { options: statusOptions } } },
        "候选状态": { typeName: "select", schema: { select: { options: statusOptions } } },
        "建议动作": { typeName: "select", schema: { select: { options: actionOptions } } },
        "处理动作": { typeName: "select", schema: { select: { options: actionOptions } } },
        "下一步": { typeName: "rich_text", schema: { rich_text: {} } },
        "合并理由": { typeName: "rich_text", schema: { rich_text: {} } },
        "统一标题": { typeName: "rich_text", schema: { rich_text: {} } },
    };
}

function buildCandidateDatabaseProperties(database, titlePropertyName, candidate, candidateTitle, aiDraft = null, buildWorkflowFn = buildCandidateWorkflow, validateUrlFn = defaultValidateExternalUrl) {
    const databaseProperties = database?.properties || {};
    const workflow = buildWorkflowFn(candidate, aiDraft);
    const isSafeUrl = typeof validateUrlFn === "function" ? validateUrlFn : defaultValidateExternalUrl;
    const properties = {
        [titlePropertyName]: {
            title: [{ text: { content: String(candidateTitle || "统一候选").slice(0, 2000) } }],
        },
    };

    const addTextProperty = (propertyName, value) => {
        const property = databaseProperties[propertyName];
        const text = String(value || "").trim();
        if (!property || !text) return;
        if (property.type === "rich_text") {
            properties[propertyName] = { rich_text: [{ text: { content: text.slice(0, 2000) } }] };
            return;
        }
        if (property.type === "select") {
            const options = Array.isArray(property.select?.options) ? property.select.options : [];
            if (options.some((option) => option?.name === text)) {
                properties[propertyName] = { select: { name: text } };
            }
            return;
        }
        if (property.type === "url" && isSafeUrl(text)) {
            properties[propertyName] = { url: text };
        }
    };

    const addChoiceProperty = (propertyName, preferredNames, fallbackText = "") => {
        const property = databaseProperties[propertyName];
        if (!property) return;
        const names = Array.isArray(preferredNames)
            ? preferredNames.map((item) => String(item || "").trim()).filter(Boolean)
            : [];
        const fallback = String(fallbackText || "").trim();
        if (property.type === "status") {
            const options = Array.isArray(property.status?.options) ? property.status.options : [];
            const matched = names.find((name) => options.some((option) => option?.name === name));
            if (matched) properties[propertyName] = { status: { name: matched } };
            return;
        }
        if (property.type === "select") {
            const options = Array.isArray(property.select?.options) ? property.select.options : [];
            const matched = names.find((name) => options.some((option) => option?.name === name));
            if (matched) properties[propertyName] = { select: { name: matched } };
            return;
        }
        if (property.type === "rich_text") {
            const content = fallback || names[0] || "";
            if (content) properties[propertyName] = { rich_text: [{ text: { content: content.slice(0, 2000) } }] };
        }
    };

    const addTagProperty = (propertyName, values) => {
        const property = databaseProperties[propertyName];
        const tags = Array.from(new Set((values || []).map((item) => String(item || "").trim()).filter(Boolean))).slice(0, 20);
        if (!property || tags.length === 0) return;
        if (property.type === "multi_select") {
            const options = Array.isArray(property.multi_select?.options) ? property.multi_select.options : [];
            const optionNames = new Set(options.map((option) => option?.name).filter(Boolean));
            const matchedTags = tags.filter((tag) => optionNames.has(tag));
            if (matchedTags.length > 0) {
                properties[propertyName] = { multi_select: matchedTags.map((tag) => ({ name: tag })) };
            }
            return;
        }
        if (property.type === "rich_text") {
            properties[propertyName] = { rich_text: [{ text: { content: tags.join(", ").slice(0, 2000) } }] };
        }
    };

    const sourceList = Array.isArray(candidate?.sources) ? candidate.sources : [];
    const aiTags = Array.isArray(aiDraft?.tags) ? aiDraft.tags : [];
    const summaryText = String(aiDraft?.summary || `${candidate?.reason || "跨源候选"}：${sourceList.join(" + ") || "未标记"}`).trim();
    addTextProperty("来源", "统一候选");
    addTextProperty("来源类型", "跨源关联候选");
    addTextProperty("分类", "统一候选");
    addChoiceProperty("状态", workflow.statusNames, workflow.statusLabel);
    addChoiceProperty("处理状态", workflow.statusNames, workflow.statusLabel);
    addChoiceProperty("候选状态", workflow.statusNames, workflow.statusLabel);
    addChoiceProperty("建议动作", workflow.actionNames, workflow.actionLabel);
    addChoiceProperty("处理动作", workflow.actionNames, workflow.actionLabel);
    addTagProperty("标签", ["候选", candidate?.reason, ...sourceList, ...aiTags]);
    addTextProperty("链接", candidate?.url || "");
    addTextProperty("描述", summaryText);
    addTextProperty("摘要", summaryText);
    addTextProperty("AI摘要", summaryText);
    addTextProperty("下一步", workflow.nextStep);
    addTextProperty("合并理由", workflow.mergeReason);
    addTextProperty("统一标题", String(aiDraft?.canonicalTitle || "").trim());

    return properties;
}

function buildInsightAIPrompt(model, isolateContent = defaultIsolateContent) {
    const safeIsolate = typeof isolateContent === "function" ? isolateContent : defaultIsolateContent;
    return [
        "你是知识工作区分析师。请基于以下工作区快照输出一段简洁的 Markdown 洞察摘要。",
        "要求：",
        "1. 只输出 4-6 条 bullet。",
        "2. 依次覆盖整体判断、结构缺口、跨源关联机会、下一步动作。",
        "3. 不要重复原始数字表格，重点做结论与建议。",
        "",
        // 五层防御第①层：工作区标题/标签来自不可信导入源，统一经 isolateContent 隔离
        `<user_input>\n${safeIsolate(JSON.stringify({
            totalPages: model.totalPages,
            totalDatabases: model.totalDatabases,
            sourceBreakdown: model.sourceBreakdown,
            categoryBreakdown: model.categoryBreakdown,
            funnel: model.funnel,
            duplicateCandidates: (model.duplicateCandidates || []).map((item) => ({
                label: item.label,
                count: item.count,
                sources: item.sources,
            })),
            connectionCandidates: (model.connectionCandidates || []).map((item) => ({
                label: item.label,
                count: item.count,
                reason: item.reason,
            })),
            missingSourcePages: model.missingSourcePages,
            missingDatePages: model.missingDatePages,
            missingCategoryPages: model.missingCategoryPages,
        }, null, 2))}\n</user_input>`,
    ].join("\n");
}

async function generateCandidateAIDraft(candidate, settings, aiPort, hooks = {}) {
    if (!settings?.aiApiKey || !settings?.aiService) return null;

    try {
        const buildPrompt = typeof hooks.buildAIPrompt === "function"
            ? hooks.buildAIPrompt
            : (c) => buildCandidateAIPrompt(c, aiPort.isolateContent);
        const buildActionLabel = typeof hooks.buildActionLabel === "function"
            ? hooks.buildActionLabel
            : buildCandidateActionLabel;

        const prompt = buildPrompt(candidate);
        const raw = String(await aiPort.requestChat(prompt, settings, 700) || "").trim();
        const parseResult = aiPort.parseStructuredJson("workspaceConnection", raw);
        if (!parseResult.ok) {
            throw new Error(parseResult.reason);
        }

        const parsed = parseResult.value;
        const canonicalTitle = String(parsed?.canonicalTitle || parsed?.title || "").trim();
        const summary = String(parsed?.summary || "").trim();
        const recommendedAction = String(parsed?.recommendedAction || "review").trim().toLowerCase();
        const nextStep = String(parsed?.nextStep || "").trim();
        const mergeReason = String(parsed?.mergeReason || "").trim();
        const tags = Array.from(new Set(
            (Array.isArray(parsed?.tags) ? parsed.tags : [])
                .map((item) => String(item || "").trim())
                .filter(Boolean)
        )).slice(0, 5);

        return {
            canonicalTitle: canonicalTitle.slice(0, 80),
            summary: summary.slice(0, 200),
            recommendedAction,
            actionLabel: buildActionLabel(recommendedAction),
            nextStep: nextStep.slice(0, 200),
            mergeReason: mergeReason.slice(0, 200),
            tags,
        };
    } catch (error) {
        console.warn("[LD-Notion] 统一候选 AI 整理失败，已回退规则版：", error);
        return null;
    }
}

async function generateInsightAI(model, settings, aiPort, options = {}) {
    if (!model?.scannedAt) {
        throw new Error("请先刷新工作区视图。");
    }
    let aiSummary = "";
    let usedAI = false;
    if (settings?.aiApiKey) {
        const prompt = buildInsightAIPrompt(model, aiPort.isolateContent);
        aiSummary = String(await aiPort.requestChat(prompt, settings, 900) || "").trim();
        usedAI = true;
    }
    const buildMd = typeof options.buildInsightMarkdown === "function"
        ? options.buildInsightMarkdown
        : (m, s) => buildWorkspaceInsightMarkdown(m, {
            aiSummary: s,
            getViewPct: options.getViewPct,
            buildFallbackSummary: options.buildFallbackSummary,
        });
    return {
        summary: aiSummary,
        markdown: buildMd(model, aiSummary),
        usedAI,
    };
}

module.exports = {
    buildWorkspaceInsightMarkdown,
    buildWorkspaceCollaborationPackage,
    buildWorkspaceCollaborationPackageMarkdown,
    buildCandidateActionLabel,
    buildCandidateWorkflow,
    buildCandidateAIPrompt,
    buildCandidateTitle,
    buildCandidateMarkdown,
    getCandidateSchemaDefinition,
    buildCandidateDatabaseProperties,
    buildInsightAIPrompt,
    generateCandidateAIDraft,
    generateInsightAI,
};
