"use strict";

// ai/utils/result-helpers.js — 结果处理工具集（TASK-007）。
// 从 AIAssistant 提取的纯函数。

module.exports = {

/**
 * 构建结构化结果文本
 * @param {Object} result - 结构化结果对象
 */
_buildStructuredResultText: (result) => {
    if (!result) return "";
    if (Object.prototype.hasOwnProperty.call(result, "details")) {
        const parts = [];
        if (result.title) parts.push(`**${result.title}**`);
        if (result.summary) parts.push(result.summary);
        if (result.details) parts.push(result.details);
        return parts.join("\n\n");
    }
    const { title, summary = "", fields = [], bullets = [] } = result;
    const lines = [];
    if (title) lines.push(`**${title}**`);
    if (summary) lines.push(summary);
    if (Array.isArray(fields) && fields.length > 0) {
        fields.forEach(({ label, value }) => {
            lines.push(`- ${label}: ${value}`);
        });
    }
    if (Array.isArray(bullets) && bullets.length > 0) {
        bullets.forEach((item) => lines.push(`- ${item}`));
    }
    return lines.join("\n").trim();
},

/**
 * 判断是否为结构化结果
 * @param {*} result - 任意结果
 */
_isStructuredResult: (result) => {
    return !!(
        result
        && typeof result === "object"
        && !Array.isArray(result)
        && (result.type === "assistant_result" || result.__structured === true)
    );
},

/**
 * 推断结构化结果状态（同时支持结果对象与助手回复文本）
 * @param {Object|string} result - 结构化结果对象或文本
 */
_inferStructuredResultStatus: (result) => {
    if (typeof result === "string") {
        const raw = result.trim();
        if (!raw) return "success";
        if (/^(❌|错误[:：])/u.test(raw)) return "error";
        if (/^(没有找到|未找到|工作区中没有|数据库中没有|页面或块.+没有|暂无)/u.test(raw)) return "empty";
        return "success";
    }
    if (!result) return "unknown";
    if (typeof result === "object" && typeof result.status === "string" && result.status) return result.status;
    if (result.success === true) return "success";
    if (result.success === false) return "error";
    if (result.error) return "error";
    return "success";
}

};
