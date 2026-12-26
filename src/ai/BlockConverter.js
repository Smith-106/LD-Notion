"use strict";

// BlockConverter — markdown/文本 与 Notion block 之间的双向转换（M3b 增强）。
// 支持标题、分割线、引用、有序/无序列表、任务列表(to_do)、代码块、Markdown 表格(table)
// 以及行内富文本注解（**粗体**、*斜体*、`行内代码`、经 UrlValidator 校验的安全 [链接](url)）。
// 纯数据转换，无 ChatState/外部状态依赖。

const { UrlValidator } = require("../security/UrlValidator");
const { normalizeLanguage, splitLongText } = require("../api/constants");

const INLINE_TOKEN_RE = /(`[^`\n]+`|\*\*[^*\n]+?\*\*|\*[^*\n]+?\*|\[([^\]\n]+)\]\(([^)\s]+)\))/g;
const TABLE_SEPARATOR_RE = /^\s*\|?(?:\s*:?-{3,}:?\s*\|)+\s*:?-{3,}:?\s*\|?\s*$/;

function buildRichTextChunks(content, annotations = null, linkUrl = null) {
    const baseChunks = splitLongText(content);
    const hasAnnotations = annotations && Object.keys(annotations).length > 0;
    if (!hasAnnotations && !linkUrl) return baseChunks;
    return baseChunks.map((chunk) => {
        const next = {
            type: "text",
            text: { content: chunk.text.content },
        };
        if (linkUrl) {
            next.text.link = { url: linkUrl };
        }
        if (hasAnnotations) {
            next.annotations = { ...annotations };
        }
        return next;
    });
}

function parseInlineRichText(rawText) {
    const text = String(rawText ?? "");
    if (!text) return splitLongText("");
    if (!/[`*\[]/.test(text)) {
        return splitLongText(text);
    }

    const segments = [];
    let lastIndex = 0;
    INLINE_TOKEN_RE.lastIndex = 0;
    let match;

    while ((match = INLINE_TOKEN_RE.exec(text)) !== null) {
        if (match.index > lastIndex) {
            segments.push(...buildRichTextChunks(text.slice(lastIndex, match.index)));
        }
        const token = match[0];
        if (token.startsWith("`") && token.endsWith("`")) {
            segments.push(...buildRichTextChunks(token.slice(1, -1), { code: true }));
        } else if (token.startsWith("**") && token.endsWith("**")) {
            segments.push(...buildRichTextChunks(token.slice(2, -2), { bold: true }));
        } else if (token.startsWith("*") && token.endsWith("*")) {
            segments.push(...buildRichTextChunks(token.slice(1, -1), { italic: true }));
        } else if (match[2] !== undefined && match[3] !== undefined) {
            const label = match[2];
            const url = match[3].trim();
            if (UrlValidator.validatePageExternalUrl(url)) {
                segments.push(...buildRichTextChunks(label, null, url));
            } else {
                segments.push(...buildRichTextChunks(label));
            }
        }
        lastIndex = INLINE_TOKEN_RE.lastIndex;
    }

    if (lastIndex < text.length) {
        segments.push(...buildRichTextChunks(text.slice(lastIndex)));
    }
    return segments.length > 0 ? segments : splitLongText(text);
}

function splitTableRow(line) {
    let trimmed = String(line || "").trim();
    if (trimmed.startsWith("|")) trimmed = trimmed.slice(1);
    if (trimmed.endsWith("|")) trimmed = trimmed.slice(0, -1);
    return trimmed.split("|").map((cell) => cell.trim());
}

function isTableRowLine(line) {
    const trimmed = String(line || "").trim();
    return trimmed.includes("|") && !trimmed.startsWith("```");
}

function buildTableBlock(headerCells, bodyRows) {
    const width = Math.max(1, headerCells.length);
    const normalizeRow = (cells) => {
        const padded = [];
        for (let c = 0; c < width; c++) {
            const cellText = c < cells.length ? cells[c] : "";
            padded.push(parseInlineRichText(cellText));
        }
        return {
            type: "table_row",
            table_row: { cells: padded },
        };
    };
    return {
        type: "table",
        table: {
            table_width: width,
            has_column_header: true,
            has_row_header: false,
            children: [
                normalizeRow(headerCells),
                ...bodyRows.map((row) => normalizeRow(row)),
            ],
        },
    };
}

const BlockConverter = {
    parseInlineRichText,

    // markdown 文本 → Notion blocks 数组
    textToBlocks: (text) => {
        const blocks = [];
        const lines = String(text ?? "").split("\n");
        let inCodeBlock = false;
        let codeLines = [];
        let codeLang = "plain text";

        for (let i = 0; i < lines.length; i++) {
            const line = lines[i];

            // 代码块处理
            if (line.startsWith("```")) {
                if (inCodeBlock) {
                    const code = codeLines.join("\n");
                    blocks.push({
                        type: "code",
                        code: { rich_text: splitLongText(code), language: codeLang },
                    });
                    codeLines = [];
                    inCodeBlock = false;
                } else {
                    inCodeBlock = true;
                    codeLang = normalizeLanguage(line.slice(3).trim());
                }
                continue;
            }

            if (inCodeBlock) {
                codeLines.push(line);
                continue;
            }

            // 空行跳过
            if (!line.trim()) continue;

            // Markdown 表格（表头行 + 分隔行 + 数据行）
            if (
                i + 1 < lines.length
                && isTableRowLine(line)
                && TABLE_SEPARATOR_RE.test(lines[i + 1])
            ) {
                const headerCells = splitTableRow(line);
                const bodyRows = [];
                let j = i + 2;
                while (j < lines.length && lines[j].trim() && isTableRowLine(lines[j])) {
                    bodyRows.push(splitTableRow(lines[j]));
                    j++;
                }
                blocks.push(buildTableBlock(headerCells, bodyRows));
                i = j - 1;
                continue;
            }

            // 标题
            if (line.startsWith("### ")) {
                blocks.push({ type: "heading_3", heading_3: { rich_text: parseInlineRichText(line.slice(4)) } });
            } else if (line.startsWith("## ")) {
                blocks.push({ type: "heading_2", heading_2: { rich_text: parseInlineRichText(line.slice(3)) } });
            } else if (line.startsWith("# ")) {
                blocks.push({ type: "heading_1", heading_1: { rich_text: parseInlineRichText(line.slice(2)) } });
            }
            // 分割线
            else if (line.trim() === "---" || line.trim() === "***") {
                blocks.push({ type: "divider", divider: {} });
            }
            // 引用
            else if (line.startsWith("> ")) {
                blocks.push({ type: "quote", quote: { rich_text: parseInlineRichText(line.slice(2)) } });
            }
            // 任务列表 to_do（须在普通无序列表之前判定）
            else if (/^[-*]\s+\[([ xX])\]\s*(.*)$/.test(line)) {
                const todoMatch = line.match(/^[-*]\s+\[([ xX])\]\s*(.*)$/);
                const checked = todoMatch[1].toLowerCase() === "x";
                blocks.push({
                    type: "to_do",
                    to_do: { rich_text: parseInlineRichText(todoMatch[2]), checked },
                });
            }
            // 无序列表
            else if (/^[-*]\s/.test(line)) {
                blocks.push({ type: "bulleted_list_item", bulleted_list_item: { rich_text: parseInlineRichText(line.replace(/^[-*]\s/, "")) } });
            }
            // 有序列表
            else if (/^\d+\.\s/.test(line)) {
                blocks.push({ type: "numbered_list_item", numbered_list_item: { rich_text: parseInlineRichText(line.replace(/^\d+\.\s/, "")) } });
            }
            // 普通段落
            else {
                blocks.push({ type: "paragraph", paragraph: { rich_text: parseInlineRichText(line) } });
            }
        }

        // 处理未闭合的代码块
        if (inCodeBlock && codeLines.length > 0) {
            const code = codeLines.join("\n");
            blocks.push({
                type: "code",
                code: { rich_text: splitLongText(code), language: codeLang },
            });
        }

        return blocks;
    },

    // Notion block + 新内容 → 更新 payload（按 block 类型分发）
    buildBlockUpdatePayload: (block, content, options = {}) => {
        if (!block || !block.type) {
            throw new Error("无法识别块类型");
        }

        const rawContent = String(content || "");
        const richText = splitLongText(rawContent);
        const type = block.type;
        const current = block[type] || {};

        switch (type) {
            case "paragraph":
            case "heading_1":
            case "heading_2":
            case "heading_3":
            case "bulleted_list_item":
            case "numbered_list_item":
            case "quote":
            case "toggle":
                return {
                    [type]: {
                        ...current,
                        rich_text: richText,
                        color: options.color || current.color,
                    },
                };
            case "to_do":
                return {
                    to_do: {
                        ...current,
                        rich_text: richText,
                        checked: typeof options.checked === "boolean" ? options.checked : !!current.checked,
                        color: options.color || current.color,
                    },
                };
            case "callout":
                return {
                    callout: {
                        ...current,
                        rich_text: richText,
                        icon: options.icon || current.icon,
                        color: options.color || current.color,
                    },
                };
            case "code":
                return {
                    code: {
                        ...current,
                        rich_text: richText,
                        caption: Array.isArray(current.caption) ? current.caption : [],
                        language: current.language || "plain text",
                    },
                };
            case "template":
                return {
                    template: {
                        ...current,
                        rich_text: richText,
                    },
                };
            case "equation":
                return {
                    equation: {
                        ...current,
                        expression: rawContent,
                    },
                };
            case "bookmark":
                if (!UrlValidator.validatePageExternalUrl(rawContent)) {
                    throw new Error("bookmark 块仅支持 http/https 公网 URL。");
                }
                return {
                    bookmark: {
                        ...current,
                        url: rawContent,
                        caption: Array.isArray(current.caption) ? current.caption : [],
                    },
                };
            case "embed":
                if (!UrlValidator.validatePageExternalUrl(rawContent)) {
                    throw new Error("embed 块仅支持 http/https 公网 URL。");
                }
                return {
                    embed: {
                        ...current,
                        url: rawContent,
                        caption: Array.isArray(current.caption) ? current.caption : [],
                    },
                };
            case "link_preview":
                throw new Error("link_preview 块是 Notion API 的只读返回类型，不能直接更新；请改用 bookmark 或 embed 块。");
            case "table_row":
                throw new Error("table_row 块当前无法通过单一 content 参数安全更新单元格；请改用页面 Markdown 编辑或重新插入表格行。");
            default:
                throw new Error(`暂不支持更新块类型「${type}」`);
        }
    },
};

module.exports = { BlockConverter };
