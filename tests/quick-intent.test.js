"use strict";

import { describe, it, expect } from "vitest";

const { QUICK_INTENT_PATTERNS, QUICK_INTENT_RULES } = require("../src/ai/quick-intent");
const { AIAssistant } = require("../src/ai");

describe("quick-intent 全量 20 条规则直接单测 (IMP-L03)", () => {
    it("exports frozen patterns and 20 strictly descending priority rules", () => {
        expect(Object.isFrozen(QUICK_INTENT_PATTERNS)).toBe(true);
        expect(Object.isFrozen(QUICK_INTENT_RULES)).toBe(true);
        expect(QUICK_INTENT_RULES).toHaveLength(20);
        for (let i = 1; i < QUICK_INTENT_RULES.length; i++) {
            expect(QUICK_INTENT_RULES[i - 1].priority).toBeGreaterThan(QUICK_INTENT_RULES[i].priority);
        }
    });

    const cases = [
        // 1. comment.reply
        ["回复 comment_abc123：收到，马上跟进", "create_comment", { comment_id: "abc123", content: "收到，马上跟进" }],
        // 2. comment.detail
        ["查看 comment_xyz789 详情", "get_comment", { comment_id: "xyz789" }],
        // 3. page.restore
        ['恢复页面“周报模板”', "restore_page", { page_name: "周报模板" }],
        // 4. page.archive
        ['归档“过期笔记”', "archive_page", { page_name: "过期笔记" }],
        // 5. page.unlock
        ['取消锁定“发布规范”', "update_page", { page_name: "发布规范", is_locked: false }],
        // 6. page.lock
        ['锁定“架构决策”', "update_page", { page_name: "架构决策", is_locked: true }],
        // 7. page.icon
        ['给“学习计划”设置图标 🚀', "update_page", { page_name: "学习计划", icon_emoji: "🚀" }],
        // 8. page.cover
        ['修改“项目主页”封面 https://images.example.com/cover.png', "update_page", { page_name: "项目主页", cover_url: "https://images.example.com/cover.png" }],
        // 9. page.markdown
        ['读取“产品文档”markdown 原文', "fetch_page_markdown", { page_name: "产品文档" }],
        // 10. page.comments
        ['查看“评审记录”的评论', "get_comments", { page_name: "评审记录" }],
        // 11. database.schema
        ['查看数据库“书签库”的 schema 结构', "get_database_schema", { database_name: "书签库" }],
        // 12. database.detail
        ['查看数据库“任务表”详情', "fetch_notion_object", { reference: "任务表", type: "database" }],
        // 13. page.append
        ['在页面“会议纪要”追加“下周跟进测试”', "append_block_children", { page_name: "会议纪要", content: "下周跟进测试", insert_position: "end" }],
        // 14. block.update
        ['把 block_12345678 改成“最新段落内容”', "update_block_content", { block_id: "12345678", content: "最新段落内容" }],
        // 15a. block.append (end)
        ['向 block_87654321 追加“补充说明”', "append_block_children", { block_id: "87654321", content: "补充说明", insert_position: "end", after_block_id: undefined }],
        // 15b. block.append (after_block)
        ['在 block_87654321 后插入“紧跟内容”', "append_block_children", { block_id: "87654321", content: "紧跟内容", insert_position: "after_block", after_block_id: "87654321" }],
        // 16. page.blocks
        ['查看页面“设计文档”的块结构', "fetch_page_blocks", { page_name: "设计文档" }],
        // 17a. block.blocks (with blockId)
        ['查看 block_abcdef12 块结构', "fetch_page_blocks", { block_id: "abcdef12" }],
        // 17b. block.blocks (no quoted page name)
        ['查看当前子块结构', "fetch_page_blocks", {}],
        // 18. notion.url.object
        ['读取 https://www.notion.so/workspace/Page-1234567890abcdef1234567890abcdef 对象详情', "fetch_notion_object", { reference: "https://www.notion.so/workspace/Page-1234567890abcdef1234567890abcdef" }],
        // 19. notion.id.object
        ['查看 1234567890abcdef1234567890abcdef 详情', "fetch_notion_object", { reference: "1234567890abcdef1234567890abcdef" }],
        // 20. page.detail
        ['查看“年度目标”详情', "fetch_notion_object", { reference: "年度目标", type: "page" }],
    ];

    it.each(cases)("matches %s -> %s", (input, expectedIntent, expectedParams) => {
        const res = AIAssistant.quickParseIntent(input);
        expect(res).not.toBeNull();
        expect(res.intent).toBe(expectedIntent);
        expect(res.params).toEqual(expectedParams);
    });

    it("returns null for unmatched free-form questions and rejected database combinations", () => {
        expect(AIAssistant.quickParseIntent("帮我总结今天的工作重点")).toBeNull();
        expect(AIAssistant.quickParseIntent('读取数据库“书签库”的 markdown')).toBeNull();
        expect(AIAssistant.quickParseIntent('查看数据库“书签库”的评论')).toBeNull();
        expect(AIAssistant.quickParseIntent('查看数据库“书签库”的块结构')).toBeNull();
        expect(AIAssistant.quickParseIntent("回复 comment_abc123")).toBeNull();
    });
});
