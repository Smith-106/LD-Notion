"use strict";

// export/text-classify.js — 文本清洗与分类推断共享原语（IMP-H23）。
// 从 BookmarkExporter 提取，供 export 与 bridge 层单向共享，消除 export -> bridge 逆向静态依赖。

const { AIService } = require("../ai/ai-service");

const normalizeText = (text, maxLen = 280) => {
    if (!text) return "";
    const normalized = String(text)
        .replace(/[\uFEFF\u200B-\u200D\u2060]/g, "")
        .replace(/\s+/g, " ")
        .trim();
    return normalized.substring(0, maxLen);
};

const inferCategoryHeuristic = (bookmark, insight, categories = []) => {
    const available = (categories || []).map((c) => String(c || "").trim()).filter(Boolean);
    if (available.length === 0) return "";

    const text = `${bookmark.folderPath || ""} ${bookmark.title || ""} ${insight.title || ""} ${insight.summary || ""} ${bookmark.url || ""}`.toLowerCase();

    for (const cat of available) {
        if (text.includes(cat.toLowerCase())) {
            return cat;
        }
    }

    const rules = [
        { keys: ["github", "gitlab", "repo", "docker", "k8s", "linux", "dev", "code", "programming", "技术", "开发", "编程"], hints: ["技术", "开发", "编程"] },
        { keys: ["news", "blog", "article", "文章", "博客", "资讯"], hints: ["分享", "资源"] },
        { keys: ["stack", "stackoverflow", "ask", "question", "qa", "问答", "问题"], hints: ["问答"] },
        { keys: ["life", "travel", "food", "movie", "music", "生活", "日常", "旅游", "美食"], hints: ["生活"] },
        { keys: ["resource", "docs", "tutorial", "guide", "文档", "教程", "手册", "资源"], hints: ["资源"] },
    ];

    for (const rule of rules) {
        if (!rule.keys.some((k) => text.includes(k))) continue;
        const matched = available.find((cat) => rule.hints.some((h) => cat.includes(h)));
        if (matched) return matched;
    }

    const fallback = available.find((cat) => cat.includes("其他"));
    return fallback || available[available.length - 1];
};

const generateAICategory = async (bookmark, insight, settings) => {
    const categories = Array.isArray(settings?.categories) ? settings.categories.filter(Boolean) : [];
    if (!settings?.aiApiKey || !settings?.aiService || categories.length === 0) return "";

    try {
        return await AIService.classify(
            insight.title || bookmark.title || "",
            insight.summary || "",
            categories,
            settings
        );
    } catch (error) {
        console.warn("[LD-Notion] AI 分类失败:", error);
        return "";
    }
};

// F-30: O(N) 线性 HTML 去标签扫描，彻底消除未闭合 <script>/<style> 上的多项式 ReDoS 回溯
const stripHtmlLinear = (html, maxLen = 500) => {
    const src = String(html || "").slice(0, 100000);
    if (!src) return "";
    const lower = src.toLowerCase();
    const len = src.length;
    let out = "";
    let i = 0;
    while (i < len) {
        const lt = src.indexOf("<", i);
        if (lt === -1) {
            out += src.slice(i);
            break;
        }
        if (lt > i) out += src.slice(i, lt);
        // 跳过 <script...>...</script> 与 <style...>...</style>（未闭合则直接截断至末尾）
        let skippedBlock = false;
        for (const tag of ["script", "style"]) {
            const prefix = `<${tag}`;
            if (lower.startsWith(prefix, lt)) {
                const nextCh = lower[lt + prefix.length] || "";
                if (!nextCh || /[\s/>]/.test(nextCh)) {
                    const closeTag = `</${tag}`;
                    const closeIdx = lower.indexOf(closeTag, lt + prefix.length);
                    if (closeIdx === -1) {
                        i = len;
                    } else {
                        const closeEnd = src.indexOf(">", closeIdx + closeTag.length);
                        i = closeEnd === -1 ? len : closeEnd + 1;
                    }
                    out += " ";
                    skippedBlock = true;
                    break;
                }
            }
        }
        if (skippedBlock) continue;
        // 线性跳过普通标签 <...>（跳过引号内 >）
        let quote = "";
        let gt = -1;
        for (let k = lt + 1; k < len; k++) {
            const ch = src[k];
            if (quote) {
                if (ch === quote) quote = "";
            } else if (ch === '"' || ch === "'") {
                quote = ch;
            } else if (ch === ">") {
                gt = k;
                break;
            }
        }
        if (gt === -1) {
            out += src.slice(lt);
            break;
        }
        out += " ";
        i = gt + 1;
    }
    return normalizeText(out, maxLen);
};

module.exports = { normalizeText, stripHtmlLinear, inferCategoryHeuristic, generateAICategory };
