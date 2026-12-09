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

module.exports = { normalizeText, inferCategoryHeuristic, generateAICategory };
