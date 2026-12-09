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
    return result && typeof result === "object" && !Array.isArray(result) && result.__structured === true;
},

/**
 * 推断结构化结果状态
 * @param {Object} result - 结构化结果对象
 */
_inferStructuredResultStatus: (result) => {
    if (!result) return "unknown";
    if (result.success === true) return "success";
    if (result.success === false) return "error";
    if (result.error) return "error";
    return "success";
}

};
