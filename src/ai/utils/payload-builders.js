"use strict";

// ai/utils/payload-builders.js — Notion API payload 构建工具集（TASK-007）。
// 从 AIAssistant 提取的纯函数，不依赖 this 或其他 AIAssistant 方法。

const { Utils } = require("../../utils");
const { UrlValidator } = require("../../security/UrlValidator");

module.exports = {

/**
 * 构建页面图标 payload
 * @param {string} iconType - emoji|external
 * @param {string} iconValue - emoji 字符或 URL
 */
_buildPageIconPayload: (iconType, iconValue) => {
    if (!iconType || !iconValue) return null;
    if (iconType === "emoji") {
        return { type: "emoji", emoji: iconValue };
    }
    if (iconType === "external") {
        // P4 收敛(c04): 与 AIAssistant._buildPageIconPayload 同口径 ——
        // external URL 来自 AI 输出(注入面), 必须拒 javascript:/内网/169.254
        return UrlValidator.validatePageExternalUrl(String(iconValue).trim())
            ? { type: "external", external: { url: String(iconValue).trim() } }
            : null;
    }
    return null;
},

/**
 * 构建页面封面 payload
 * @param {string} coverUrl - 封面图片 URL
 */
_buildPageCoverPayload: (coverUrl) => {
    if (!coverUrl) return null;
    // P4 收敛(c04): 同类注入面 —— cover 外部 URL 同样校验
    return UrlValidator.validatePageExternalUrl(String(coverUrl).trim())
        ? { type: "external", external: { url: String(coverUrl).trim() } }
        : null;
},

/**
 * 构建属性值 payload（根据属性类型自动适配）
 * @param {string} type - rich_text|select|multi_select|number|checkbox|date|url|email|phone_number
 * @param {*} value - 属性值
 */
_buildPropertyValuePayload: (type, value) => {
    switch (type) {
        case "title":
            return { title: [{ type: "text", text: { content: String(value ?? "").slice(0, 2000) } }] };
        case "rich_text":
            return { rich_text: [{ type: "text", text: { content: String(value || "").slice(0, 2000) } }] };
        case "select": {
            const name = value !== undefined && value !== null ? String(value).trim().slice(0, 100) : "";
            return name ? { select: { name } } : { select: null };
        }
        case "multi_select":
            return {
                multi_select: (Array.isArray(value) ? value : [value])
                    .map(v => String(v || "").trim())
                    .filter(Boolean)
                    .map(v => ({ name: v.slice(0, 100) }))
            };
        case "number": {
            // P4 收敛(c04): Number("abc")→NaN 会被序列化为 null 静默清空属性 —— 与 schema.js 同口径拒非有限数
            if (value == null || value === "") return { number: null };
            const num = Number(value);
            return { number: Number.isFinite(num) && Math.abs(num) <= 1e15 ? num : null };
        }
        case "checkbox":
            // P4 收敛(c04 2/3): Boolean("false")===true —— 与 schema.js 同口径严格真值
            return { checkbox: value === true || value === 1 || String(value).trim().toLowerCase() === "true" };
        case "date":
            return value ? { date: { start: String(value).trim() } } : { date: null };
        case "url":
            // P4 收敛(c04 2/3): 与 schema.js S-07 同口径 —— 拒 javascript:/data:/内网/169.254
            return value && UrlValidator.validatePageExternalUrl(String(value).trim())
                ? { url: String(value).trim().slice(0, 2000) }
                : { url: null };
        case "email": {
            const email = value !== undefined && value !== null ? String(value).trim().slice(0, 2000) : "";
            return email ? { email } : { email: null };
        }
        case "phone_number": {
            const phone = value !== undefined && value !== null ? String(value).trim().slice(0, 2000) : "";
            return phone ? { phone_number: phone } : { phone_number: null };
        }
        default:
            return { rich_text: [{ type: "text", text: { content: String(value || "").slice(0, 2000) } }] };
    }
},

/**
 * 构建 block 更新 payload
 * @param {Object} block - Notion block 对象
 * @param {string} newContent - 新的文本内容
 */
_buildBlockUpdatePayload: (block, newContent) => {
    const type = block.type;
    if (!type) return null;

    // 保留原有样式，仅替换文本
    const existing = block[type] || {};
    const richText = existing.rich_text || [];
    const firstText = richText[0] || {};
    const annotations = firstText.annotations || {};

    return {
        [type]: {
            rich_text: [{
                type: "text",
                text: { content: newContent },
                annotations
            }]
        }
    };
}

};
