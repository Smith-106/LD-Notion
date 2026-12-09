"use strict";

// ai/utils/block-helpers.js — Block 处理工具集（TASK-007）。
// 从 AIAssistant 提取的纯函数。

module.exports = {

/**
 * 提取 block 的纯文本内容
 * @param {Object} block - Notion block 对象
 */
_extractBlockPlainText: (block) => {
    if (!block || !block.type) return "";
    const content = block[block.type];
    if (!content || typeof content !== "object") return "";
    const collect = (arr) => Array.isArray(arr)
        ? arr.map(item => item?.plain_text || item?.text?.content || "").join("")
        : "";
    const richText = collect(content.rich_text);
    if (richText) return richText;
    const titleText = collect(content.title);
    if (titleText) return titleText;
    const captionText = collect(content.caption);
    if (captionText) return captionText;
    if (typeof content.expression === "string") return content.expression;
    if (typeof content.url === "string") return content.url;
    return "";
},

/**
 * 递归收集 block 树（包括子 block）
 * @param {Array} blocks - Notion blocks 数组
 * @param {Function} fetchChildren - 获取子 block 的函数 (blockId) => Promise<blocks[]>
 */
_collectBlockTree: async (blocks, fetchChildren) => {
    const result = [];
    for (const block of blocks) {
        const node = { ...block };
        if (block.has_children && fetchChildren) {
            node.children = await fetchChildren(block.id);
        }
        result.push(node);
    }
    return result;
}

};
