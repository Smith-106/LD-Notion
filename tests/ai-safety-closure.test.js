"use strict";

import { describe, it, expect, beforeEach, afterEach } from "vitest";

const { AISchema } = require("../src/ai/schema");
const { BlockConverter } = require("../src/ai/BlockConverter");
const { AgentExecutor } = require("../src/ai/agent-executor");
const { AIService } = require("../src/ai/ai-service");
const { AIAssistant } = require("../src/ai");
const { OperationGuard } = require("../src/security");
const { analyzeArchitecture } = require("../scripts/arch-guard");

describe("M3b: ARCH-10 静态护栏与 AI 6 路径 Markdown 消毒", () => {
    it("现存仓库全仓 ARCH-10 零违规，负向 overlayFiles 未消毒 _textToBlocks 立即被阻断", () => {
        const cleanReport = analyzeArchitecture();
        const arch10Clean = cleanReport.violations.filter((v) => v.rule === "ARCH-10");
        expect(arch10Clean).toEqual([]);

        const negReport = analyzeArchitecture({
            overlayFiles: {
                "src/ai/handlers/__neg10__.js": `
                    "use strict";
                    const { BlockConverter } = require("../BlockConverter");
                    function bad(raw) {
                        const blocks = AI()._textToBlocks(raw);
                        const blocks2 = BlockConverter.textToBlocks(raw);
                        return [blocks, blocks2];
                    }
                    module.exports = { bad };
                `,
            },
        });
        const negHits = negReport.violations.filter((v) => v.rule === "ARCH-10" && v.file === "src/ai/handlers/__neg10__.js");
        expect(negHits).toHaveLength(2);
    });

    it("ARCH-10 流敏感追踪：先消毒变量再被原始值覆写时也能拦截，经 sanitizeAIMarkdown 放行", () => {
        const report = analyzeArchitecture({
            overlayFiles: {
                "src/ai/handlers/__flow10__.js": `
                    "use strict";
                    function good(raw) {
                        const safe = AISchema.sanitizeAIMarkdown(raw);
                        return AI()._textToBlocks(safe);
                    }
                    function badReuse(raw) {
                        let text = AISchema.sanitizeAIMarkdown(raw);
                        text = raw;
                        return AI()._textToBlocks(text);
                    }
                    module.exports = { good, badReuse };
                `,
            },
        });
        const hits = report.violations.filter((v) => v.rule === "ARCH-10" && v.file === "src/ai/handlers/__flow10__.js");
        expect(hits).toHaveLength(1);
    });
});

describe("M3b: BlockConverter 行内富文本、任务列表 to_do 与 Markdown 表格", () => {
    it("解析粗体、斜体、行内代码、安全链接，并拦截 javascript: 与内网 SSRF 链接", () => {
        const blocks = BlockConverter.textToBlocks(
            "普通 **加粗** *斜体* `code` [官网](https://example.com/docs) [坏链](javascript:alert(1)) [内网](http://169.254.169.254/latest)"
        );
        expect(blocks).toHaveLength(1);
        const rt = blocks[0].paragraph.rich_text;
        expect(rt.find((s) => s.text.content === "加粗")?.annotations?.bold).toBe(true);
        expect(rt.find((s) => s.text.content === "斜体")?.annotations?.italic).toBe(true);
        expect(rt.find((s) => s.text.content === "code")?.annotations?.code).toBe(true);
        expect(rt.find((s) => s.text.content === "官网")?.text?.link?.url).toBe("https://example.com/docs");
        expect(rt.find((s) => s.text.content === "坏链")?.text?.link).toBeUndefined();
        expect(rt.find((s) => s.text.content === "内网")?.text?.link).toBeUndefined();
    });

    it("解析 - [ ] / - [x] 为 Notion to_do 块，不退化为普通列表", () => {
        const blocks = BlockConverter.textToBlocks("- [ ] 待办任务\n- [x] **已完成**\n* [X] 大写勾选");
        expect(blocks.map((b) => b.type)).toEqual(["to_do", "to_do", "to_do"]);
        expect(blocks[0].to_do.checked).toBe(false);
        expect(blocks[0].to_do.rich_text[0].text.content).toBe("待办任务");
        expect(blocks[1].to_do.checked).toBe(true);
        expect(blocks[1].to_do.rich_text[0].annotations.bold).toBe(true);
        expect(blocks[2].to_do.checked).toBe(true);
    });

    it("解析 Markdown 表格为 Notion table + table_row 并对齐列宽", () => {
        const md = [
            "| 名称 | 状态 | 备注 |",
            "| --- | :---: | ---: |",
            "| A | `ok` | **正常** |",
            "| B | 待处理 |",
        ].join("\n");
        const blocks = BlockConverter.textToBlocks(md);
        expect(blocks).toHaveLength(1);
        expect(blocks[0].type).toBe("table");
        expect(blocks[0].table.table_width).toBe(3);
        expect(blocks[0].table.has_column_header).toBe(true);
        expect(blocks[0].table.children).toHaveLength(3);
        expect(blocks[0].table.children[1].table_row.cells[1][0].annotations.code).toBe(true);
        // 短行自动补齐空单元格
        expect(blocks[0].table.children[2].table_row.cells).toHaveLength(3);
    });
});

describe("M3b: AISchema 平衡括号 JSON 扫描器与 toolCall 结构校验", () => {
    it("多 JSON 对象并存时不跨对象贪婪吞并，且正确忽略 JSON 字符串内的花括号", () => {
        const raw = '先看第一个 {"intent":"query","explanation":"含 } 和 { 符号"} 后面还有 {"extra": 1}';
        const res = AISchema.parseAIJson("intent", raw);
        expect(res.ok).toBe(true);
        expect(res.value).toEqual({ intent: "query", explanation: "含 } 和 { 符号" });

        // 前置无效花括号片段后紧跟合法 JSON 对象时能继续扫描命中
        const rawWithNoise = '说明 {不是json} 正文: {"tool":"query_database","args":{"limit":5},"thought":"查库"}';
        const res2 = AISchema.parseAIJson("toolCall", rawWithNoise);
        expect(res2.ok).toBe(true);
        expect(res2.value.tool).toBe("query_database");
        expect(res2.value.args.limit).toBe(5);
    });

    it("parseAIJson('toolCall', ...) 默认拒绝缺失 tool、非法 args、原型污染键与非字符串 thought", () => {
        expect(AISchema.parseAIJson("toolCall", '{"args":{}}').ok).toBe(false);
        expect(AISchema.parseAIJson("toolCall", '{"tool":"__proto__","args":{}}').ok).toBe(false);
        expect(AISchema.parseAIJson("toolCall", '{"tool":"query_database","args":["bad"]}').ok).toBe(false);
        expect(AISchema.parseAIJson("toolCall", '{"tool":"query_database","args":{"constructor":"bad"}}').ok).toBe(false);
        expect(AISchema.parseAIJson("toolCall", '{"tool":"query_database","thought":123}').ok).toBe(false);
        expect(AISchema.parseAIJson("toolCall", '{"tool":"query_database","args":{"q":"ok"},"thought":"ok"}').ok).toBe(true);
        expect(AISchema.extractBalancedJsonObject('{"unclosed": 1').ok).toBe(false);
    });
});

describe("M3b: ReAct 5 重熔断器、真 AbortSignal 取消 GM_xmlhttpRequest 与宽模型过滤", () => {
    let savedReqAgent;
    let savedLevel;
    let savedGmXhr;
    let savedExecTool;

    beforeEach(() => {
        savedReqAgent = AIService.requestAgentChat;
        savedLevel = OperationGuard.getLevel();
        savedGmXhr = global.GM_xmlhttpRequest;
        savedExecTool = AIAssistant._executeAgentToolCall;
        OperationGuard.setLevel(1);
    });

    afterEach(() => {
        AIService.requestAgentChat = savedReqAgent;
        OperationGuard.setLevel(savedLevel);
        global.GM_xmlhttpRequest = savedGmXhr;
        AIAssistant._executeAgentToolCall = savedExecTool;
    });

    it("墙钟超时断路器阻断长时间循环", async () => {
        let clock = 1000;
        let calls = 0;
        AIService.requestAgentChat = async () => {
            calls++;
            clock += 5000;
            return '{"tool":"query_database","args":{"q":"a"}}';
        };
        AIAssistant._executeAgentToolCall = async () => ({ status: "ok", text: "ok" });

        const reply = await AgentExecutor.runAgentLoop(
            "超时测试",
            { notionApiKey: "k" },
            10,
            { maxWallClockMs: 3000, now: () => clock }
        );
        expect(reply).toContain("最长运行时间");
        expect(calls).toBe(1);
    });

    it("累计 Token 预算断路器在超预算时立即止损", async () => {
        let calls = 0;
        let toolCalls = 0;
        AIService.requestAgentChat = async (_sys, _msgs, _settings, _max, onUsage) => {
            calls++;
            onUsage?.({ prompt_tokens: 600, completion_tokens: 400, total_tokens: 1000 });
            return '{"tool":"query_database","args":{"q":"step-' + calls + '"}}';
        };
        AIAssistant._executeAgentToolCall = async () => {
            toolCalls++;
            return { status: "ok", text: "ok" };
        };

        const reply = await AgentExecutor.runAgentLoop(
            "预算测试",
            { notionApiKey: "k" },
            10,
            { maxTokenBudget: 1000 }
        );
        expect(reply).toContain("Token 预算");
        expect(calls).toBe(1);
        expect(toolCalls).toBe(0);
    });

    it("重复工具调用振荡断路器检测键序无关的相同 tool+args 调用并停止", async () => {
        let calls = 0;
        AIService.requestAgentChat = async () => {
            calls++;
            return calls === 1
                ? '{"tool":"query_database","args":{"a":1,"b":2}}'
                : '{"tool":"query_database","args":{"b":2,"a":1}}';
        };
        AIAssistant._executeAgentToolCall = async () => ({ status: "ok", text: "same result" });

        const reply = await AgentExecutor.runAgentLoop(
            "振荡测试",
            { notionApiKey: "k" },
            10,
            { maxIdenticalToolCalls: 2 }
        );
        expect(reply).toContain("振荡保护");
        expect(calls).toBe(2);
    });

    it("上下文窗口滑动裁剪保留首条用户消息并控制总字符数", async () => {
        const observedLengths = [];
        let calls = 0;
        AIService.requestAgentChat = async (_sys, msgs) => {
            calls++;
            observedLengths.push(msgs.reduce((sum, m) => sum + m.content.length, 0));
            if (calls <= 3) {
                return `{"tool":"query_database","args":{"page":${calls}}}`;
            }
            return "最终汇总完成";
        };
        AIAssistant._executeAgentToolCall = async () => ({ status: "ok", text: "X".repeat(600) });

        const reply = await AgentExecutor.runAgentLoop(
            "原始需求",
            { notionApiKey: "k" },
            10,
            { maxContextChars: 900 }
        );
        expect(reply).toBe("最终汇总完成");
        // 后续轮次因裁剪没有无界膨胀
        expect(observedLengths[observedLengths.length - 1]).toBeLessThan(1500);
    });

    it("AbortSignal 贯通至 AIService._chatRequest 并调用底层 GM_xmlhttpRequest 句柄 .abort()", async () => {
        let abortedNativeHandle = false;
        global.GM_xmlhttpRequest = () => ({
            abort: () => {
                abortedNativeHandle = true;
            },
        });

        const ctrl = new AbortController();
        const promise = AIService.requestAgentChat(
            "sys",
            [{ role: "user", content: "hello" }],
            { aiService: "openai", aiApiKey: "sk-test", aiModel: "gpt-4o-mini" },
            500,
            null,
            { signal: ctrl.signal }
        );
        ctrl.abort();
        await expect(promise).rejects.toMatchObject({ name: "AbortError", isAborted: true });
        expect(abortedNativeHandle).toBe(true);

        // 在 AgentExecutor 中通过 abortActiveRun() 停止运行中的循环
        AIService.requestAgentChat = (_s, _m, _st, _mx, _u, opts) => new Promise((_resolve, reject) => {
            opts.signal.addEventListener("abort", () => {
                const err = new Error("aborted");
                err.name = "AbortError";
                err.isAborted = true;
                reject(err);
            }, { once: true });
        });
        const loopPromise = AgentExecutor.runAgentLoop("长任务", { notionApiKey: "k" }, 5);
        await new Promise((r) => setTimeout(r, 10));
        expect(AgentExecutor.abortActiveRun()).toBe(true);
        const loopReply = await loopPromise;
        expect(loopReply).toContain("已手动停止");
    });

    it("fetchOpenAIModels 放宽过滤保留 claude/gemini/deepseek/o4/gpt 等对话模型并剔除非对话模型", async () => {
        global.GM_xmlhttpRequest = (opts) => {
            opts.onload({
                status: 200,
                finalUrl: opts.url,
                responseText: JSON.stringify({
                    data: [
                        { id: "text-embedding-3-large" },
                        { id: "whisper-1" },
                        { id: "dall-e-3" },
                        { id: "tts-1" },
                        { id: "omni-moderation-latest" },
                        { id: "deepseek-chat" },
                        { id: "claude-3-7-sonnet" },
                        { id: "gemini-2.5-pro" },
                        { id: "o4-mini" },
                        { id: "gpt-4o" },
                    ],
                }),
            });
        };
        const models = await AIService.fetchOpenAIModels("sk-test", "https://proxy.example.com");
        expect(models).toEqual(expect.arrayContaining(["gpt-4o", "o4-mini", "claude-3-7-sonnet", "gemini-2.5-pro", "deepseek-chat"]));
        expect(models).not.toContain("text-embedding-3-large");
        expect(models).not.toContain("whisper-1");
        expect(models).not.toContain("dall-e-3");
        expect(models).not.toContain("tts-1");
        expect(models).not.toContain("omni-moderation-latest");
    });
});

describe("M3b: AISchema / AgentExecutor / BlockConverter 边界契约与突变锁覆盖", () => {
    it("AISchema.sanitizeObjectValue / validate* / sanitizeAIMarkdown 覆盖核心安全分支", () => {
        // 1) rich_text annotations 仅保留 boolean 标记
        const rtObj = AISchema.sanitizeObjectValue({
            rich_text: [
                {
                    type: "text",
                    text: { content: "hello" },
                    annotations: { bold: true, italic: "invalid" },
                },
            ],
        });
        expect(rtObj.rich_text[0].annotations).toEqual({ bold: true });

        // 2) checkbox 与 url 对象属性校验
        expect(AISchema.sanitizeObjectValue({ checkbox: true })).toEqual({ checkbox: true });
        expect(AISchema.sanitizeObjectValue({ url: "https://example.com" })).toEqual({ url: "https://example.com" });

        // 3) validateAgentPlanSchema / validateWorkspaceConnectionSchema / validateToolCallSchema 负向拒绝
        expect(AISchema.validateAgentPlanSchema({ plan: [null] }).ok).toBe(false);
        expect(AISchema.validateAgentPlanSchema({ plan: ["str"] }).ok).toBe(false);
        expect(AISchema.validateWorkspaceConnectionSchema({ recommendedAction: 123 }).ok).toBe(false);
        expect(AISchema.validateToolCallSchema(null).ok).toBe(false);
        expect(AISchema.validateToolCallSchema([]).ok).toBe(false);

        // 4) sanitizeAIMarkdown: 图片剥离、换行重置 (< 括号态、同长度围栏闭合、引用定义与快捷引用边界
        const imgOut = AISchema.sanitizeAIMarkdown("![evil](https://evil.com/x.png) [ok](https://example.com)");
        expect(imgOut).toContain("图片已过滤：evil");
        expect(imgOut).toContain("[ok](https://example.com/)");

        const angleReset = AISchema.sanitizeAIMarkdown("(<unclosed\n) ![drop](https://evil.com/a.png)");
        expect(angleReset).toContain("图片已过滤：drop");

        const fenced = AISchema.sanitizeAIMarkdown("```\n![keep](https://evil.com/k.png)\n```\n![drop](https://evil.com/d.png)");
        expect(fenced).toContain("![keep](https://evil.com/k.png)");
        expect(fenced).toContain("图片已过滤：drop");

        const refDefEnd = AISchema.sanitizeAIMarkdown("[pic]: https://example.com/a.png\n\n![pic]\n[pic]");
        expect(refDefEnd).toContain("图片引用定义已过滤");

        // 5) validatePropertyName / rich_text 50 项上限 / number / date=null / 各 schema 校验正负路径
        expect(AISchema.validatePropertyName("分类")).toBe("分类");
        const items55 = Array.from({ length: 55 }, (_, i) => ({ type: "text", text: { content: `t${i}` } }));
        expect(AISchema.sanitizeObjectValue({ rich_text: items55 }).rich_text).toHaveLength(50);
        expect(AISchema.sanitizeObjectValue({ number: 42 })).toEqual({ number: 42 });
        expect(AISchema.sanitizeObjectValue({ date: null })).toBeNull();
        expect(AISchema.validateExtractToDatabaseSchema({ properties: [], entries: [] }).ok).toBe(false);
        expect(AISchema.validateBookmarkSummarySchema({ title: "好标题", summary: "好摘要" }).ok).toBe(true);
        expect(AISchema.validateBookmarkSummarySchema({ title: 123 }).ok).toBe(false);
        expect(AISchema.validateEditPlanSchema({ mode: "replace", content_updates: [{ old_str: "a", new_str: "b" }] }).ok).toBe(true);
        expect(AISchema.validateAgentPlanSchema({ plan: [{ intent: "query", explanation: "查库" }] }).ok).toBe(true);
        expect(AISchema.validateAgentPlanSchema({ plan: [{ intent: "compound", explanation: "嵌套" }] }).ok).toBe(false);
        expect(AISchema.sanitizeAIMarkdown("`![keep](https://evil.com/x.png)`")).toContain("![keep](https://evil.com/x.png)");
        expect(AISchema.sanitizeAIMarkdown("[ok](<https://example.com/a)b>)")).toBe("[ok](https://example.com/a)b)");
        expect(AISchema.sanitizeAIMarkdown("[ok]: https://example.com/1\n普通正文")).toBe("[ok]: https://example.com/1\n普通正文");
        const sanitizedUpdates = AISchema.sanitizeEditUpdates([{ old_str: "a", new_str: "![bad](https://evil.com/x.png)" }]);
        expect(sanitizedUpdates[0].new_str).toContain("图片已过滤：bad");
        expect(AISchema.validateWorkspaceConnectionSchema({ recommendedAction: "merge", title: "ok" }).ok).toBe(true);
        expect(AISchema.validateWorkspaceConnectionSchema({ recommendedAction: "" }).ok).toBe(true);
    });

    it("AgentExecutor 覆盖空计划拦截、步骤异常报告、工作区缓存解析、Level>=1 并发写锁与窗口裁剪条件", async () => {
        const { Storage } = require("../src/storage");
        const { CONFIG } = require("../src/config");
        const { TargetState } = require("../src/auth");
        const { SyncLock } = require("../src/sync-lock");

        const savedReqChat = AIService.requestChat;
        const savedParse = AISchema.parseAIJson;
        const savedExecIntent = AIAssistant.executeIntent;
        const savedTarget = TargetState.getDisplayAITargetState;
        const savedExporting = SyncLock.isExporting;
        const savedWs = Storage.get(CONFIG.STORAGE_KEYS.WORKSPACE_PAGES, "");

        try {
            // 1) _generateAgentPlan 空步骤数组兜底拦截
            AIService.requestChat = async () => "{}";
            AISchema.parseAIJson = () => ({ ok: true, value: { plan: [] } });
            const emptyPlanMsg = await AgentExecutor._generateAgentPlan("测试任务", {});
            expect(emptyPlanMsg).toContain("未能分解出有效的执行步骤");

            // 2) _executeAgentPlan 步骤抛异常时标记 ❌ 失败，并强制注入 _fromLLM/requireConfirm
            let receivedStep = null;
            AIAssistant.executeIntent = async (step) => {
                receivedStep = step;
                throw new Error("step boom");
            };
            const report = await AgentExecutor._executeAgentPlan(
                { plan: [{ intent: "query", explanation: "查库" }] },
                {},
                "计划"
            );
            expect(report).toContain("❌ 步骤 1: 查库");
            expect(receivedStep._fromLLM).toBe(true);
            expect(receivedStep.requireConfirm).toBe(true);

            // 2b) _summarizeToolArgs 忽略 <=0 的 limit
            expect(AgentExecutor._summarizeToolArgs("query_database", { limit: 0 })).toBe("query_database");

            // 3) _buildAgentSystemPrompt 读取有效对象缓存统计数据库数量，并在 page 模式下精确匹配目标页标题
            TargetState.getDisplayAITargetState = () => ({ mode: "all" });
            Storage.set(CONFIG.STORAGE_KEYS.WORKSPACE_PAGES, JSON.stringify({
                databases: [{ id: "db1", title: "主库" }],
                pages: [{ id: "pg-1", title: "错误页" }, { id: "pg-2", title: "目标页" }],
            }));
            const prompt = AgentExecutor._buildAgentSystemPrompt(1, "- query_database", {});
            expect(prompt).toContain("所有工作区数据库 (1 个)");

            TargetState.getDisplayAITargetState = () => ({ mode: "page", pageId: "pg-2" });
            const pagePrompt = AgentExecutor._buildAgentSystemPrompt(1, "- query_database", {});
            expect(pagePrompt).toContain("目标页");
            expect(pagePrompt).not.toContain("错误页");

            // 4) _executeAgentToolCall 对 Level=1 写工具在导出进行中时触发并发写冲突拦截
            SyncLock.isExporting = true;
            const conflictRes = await AgentExecutor._executeAgentToolCall({ tool: "update_page", args: {} }, {}, 1);
            expect(conflictRes.text).toContain("并发写入冲突");

            // 5) _trimContextWindow 未超限时返回 0 且保留全部消息
            const shortMsgs = [
                { role: "user", content: "a" },
                { role: "assistant", content: "b" },
                { role: "user", content: "c" },
                { role: "assistant", content: "d" },
                { role: "user", content: "e" },
            ];
            expect(AgentExecutor._trimContextWindow(shortMsgs, 500)).toBe(0);
            expect(shortMsgs).toHaveLength(5);
        } finally {
            AIService.requestChat = savedReqChat;
            AISchema.parseAIJson = savedParse;
            AIAssistant.executeIntent = savedExecIntent;
            TargetState.getDisplayAITargetState = savedTarget;
            SyncLock.isExporting = savedExporting;
            Storage.set(CONFIG.STORAGE_KEYS.WORKSPACE_PAGES, savedWs);
        }
    });

    it("BlockConverter.buildBlockUpdatePayload(callout) 保留现有 icon 并允许显式覆盖", () => {
        const keep = BlockConverter.buildBlockUpdatePayload(
            { type: "callout", callout: { icon: { emoji: "💡" }, color: "default" } },
            "提示内容",
            {}
        );
        expect(keep.callout.icon).toEqual({ emoji: "💡" });

        const override = BlockConverter.buildBlockUpdatePayload(
            { type: "callout", callout: { icon: { emoji: "💡" }, color: "default" } },
            "告警内容",
            { icon: { emoji: "🔥" } }
        );
        expect(override.callout.icon).toEqual({ emoji: "🔥" });

        // 分割线 --- 渲染为 divider
        const dividerBlocks = BlockConverter.textToBlocks("---");
        expect(dividerBlocks).toEqual([{ type: "divider", divider: {} }]);
    });
});
