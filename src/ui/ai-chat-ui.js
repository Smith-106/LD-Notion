"use strict";

// ai-chat-ui.js — AI 对话面板 UI (M3 波次4: 提取自 ai/index.js 消 ISS-016 层级倒置)。
// AI_WELCOME_ENTRY_POINTS + AIWelcomeUI + ChatUI 本属 UI 层却滞留 ai/index —— 迁至 src/ui/。
// 回边(ChatState/AIAssistant/AIClassifier 仍属 ai/index)经 lazy accessor require("../ai") 解循环,
// 与 deps.js 同一缓解口径(运行时 require,非加载期环)。

const { CONFIG } = require("../config");
const { Utils } = require("../utils");
const { Storage } = require("../storage");
const { ConfirmationDialog } = require("../security");
const { on } = require("../coordination/event-bus");
const { Icons } = require("./icons");

// lazy accessor —— 回边模块运行时获取(此时 ai/index 已加载完毕)。
let _ai = null; const AI = () => (_ai || (_ai = require("../ai")));
const ChatState = () => AI().ChatState;
const AIAssistant = () => AI().AIAssistant;
const AIClassifier = () => AI().AIClassifier;

const AI_WELCOME_ENTRY_POINTS = Object.freeze({
    subtitle: "稳定支持：数据库 / 页面检索、跨源搜索、批量分类、书签导入、页面摘要；更多能力看「帮助」",
    inputPlaceholder: "输入指令，如「列出数据库」「导入书签」…",
    chips: Object.freeze([
        { command: "帮助", label: "帮助", icon: "helpCircle" },
        { command: "列出所有数据库", label: "数据库", icon: "database" },
        { command: "在工作区搜索所有页面", label: "页面", icon: "fileText" },
        { command: "跨源搜索最近收藏的帖子", label: "跨源搜索", icon: "search" },
        { command: "自动分类所有未分类的帖子", label: "分类", icon: "tag" },
        { command: "导入浏览器书签", label: "书签", icon: "bookmark" },
    ]),
});

const AIWelcomeUI = {
    render: (personaName) => {
        const chips = AI_WELCOME_ENTRY_POINTS.chips
            .map((chip) => `<button class="ldb-chat-chip" data-cmd="${Utils.escapeHtml(chip.command)}">${Icons.svg(chip.icon || "sparkles", 12)}<span>${Utils.escapeHtml(chip.label)}</span></button>`)
            .join("");
        return `
            <div class="ldb-chat-welcome">
                <div class="ldb-chat-welcome-icon">${Icons.svg("sparkles", 20)}</div>
                <div class="ldb-chat-welcome-title">你好！我是 ${Utils.escapeHtml(personaName)}</div>
                <div class="ldb-chat-welcome-text">
                    <small>${Utils.escapeHtml(AI_WELCOME_ENTRY_POINTS.subtitle)}</small>
                </div>
                <div class="ldb-chat-chips">
                    ${chips}
                </div>
            </div>
        `;
    },

    getInputPlaceholder: () => AI_WELCOME_ENTRY_POINTS.inputPlaceholder,
};

// ===========================================
const ChatUI = {
    _root: null,

    // F-10: 面板挂载后严格限定在面板根容器内查询，消除文档级 document.querySelector("#ldb-chat-*") DOM 遮蔽面；
    // 仅在无已挂载容器（如纯单测环境）时回退 document.querySelector
    _q: (selector) => {
        const root = ChatUI._root;
        if (root && root.isConnected !== false && typeof root.querySelector === "function") {
            return root.querySelector(selector);
        }
        return typeof document !== "undefined" && typeof document.querySelector === "function"
            ? document.querySelector(selector)
            : null;
    },

    // HTML 转义函数，防止 XSS 攻击
    escapeHtml: (text) => {
        const div = document.createElement('div');
        div.textContent = text;
        return div.innerHTML;
    },

    // 安全的 Markdown 渲染（先全量 HTML 转义，再将有限安全语法转为无属性/固定类名标签）
    safeMarkdown: (text) => {
        const escaped = Utils.escapeHtml(String(text ?? ""));
        const slots = [];
        const stash = (html) => {
            const idx = slots.length;
            slots.push(html);
            return `\u0000LDBSLOT${idx}\u0000`;
        };
        let rendered = escaped.replace(/```[a-zA-Z0-9_-]*\n?([\s\S]*?)```/g, (_m, code) => {
            const trimmed = String(code || "").replace(/^\n+|\n+$/g, "");
            return stash(`<pre class="ldb-chat-codeblock"><code>${trimmed}</code></pre>`);
        });
        rendered = rendered.replace(/`([^`\n]+)`/g, (_m, code) => stash(`<code>${code}</code>`));
        rendered = rendered
            .replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>")
            .replace(/\n/g, "<br>");
        return rendered.replace(/\u0000LDBSLOT(\d+)\u0000/g, (_m, i) => slots[Number(i)] || "");
    },

    // 增量更新最后一个气泡 DOM（PERF-006）。
    // 返回 true 表示已成功 patch，false 表示需要回退到全量 renderMessages。
    _patchLastBubble: () => {
        const container = ChatUI._q("#ldb-chat-messages");
        if (!container) return false;
        const bubbles = container.querySelectorAll(".ldb-chat-message");
        if (bubbles.length !== ChatState().messages.length) return false;
        const lastMsg = ChatState().messages[ChatState().messages.length - 1];
        const lastBubble = bubbles[bubbles.length - 1]?.querySelector(".ldb-chat-bubble");
        if (!lastBubble) return false;

        const statusClass = lastMsg.status === "processing" ? "processing" : (lastMsg.status === "error" ? "error" : "");
        const content = lastMsg.status === "processing"
            ? '思考中<span class="ldb-typing-dots"><span></span><span></span><span></span></span>'
            : ChatUI.safeMarkdown(AIAssistant()._resultToText(lastMsg.content));
        const nextClassName = `ldb-chat-bubble ${lastMsg.role === "user" ? "user" : "assistant"} ${statusClass}`.trim();

        // IMP-M10: 连续 processing 更新若气泡类与内容未变化，跳过 innerHTML 重写与 scrollHeight 强制回流
        if (lastBubble.className === nextClassName && lastBubble.innerHTML === content) {
            return true;
        }
        lastBubble.className = nextClassName;
        lastBubble.innerHTML = content;
        container.scrollTop = container.scrollHeight;
        return true;
    },

    // 渲染消息列表
    renderMessages: () => {
        const container = ChatUI._q("#ldb-chat-messages");
        if (!container) return;

        if (ChatState().messages.length === 0) {
            const personaName = Storage.get(CONFIG.STORAGE_KEYS.AGENT_PERSONA_NAME, CONFIG.DEFAULTS.agentPersonaName);
            container.innerHTML = AIWelcomeUI.render(personaName);
            // 绑定 chip 点击：校验 e.isTrusted 并直传闭包内静态命令，不再经共享 DOM 输入框中转（F-10）
            container.querySelectorAll(".ldb-chat-chip").forEach((chip, index) => {
                const staticCmd = AI_WELCOME_ENTRY_POINTS.chips[index]?.command || "";
                chip.onclick = (e) => {
                    if (e && e.isTrusted === false) return;
                    if (!staticCmd) return;
                    ChatUI.sendMessage(staticCmd);
                };
            });
            return;
        }

        container.innerHTML = ChatState().messages.map(msg => {
            const isUser = msg.role === "user";
            const statusClass = msg.status === "processing" ? "processing" : (msg.status === "error" ? "error" : "");

            // processing 状态使用预设动画，不经过 Markdown 渲染
            const content = msg.status === "processing"
                ? '思考中<span class="ldb-typing-dots"><span></span><span></span><span></span></span>'
                : ChatUI.safeMarkdown(AIAssistant()._resultToText(msg.content));

            return `
                <div class="ldb-chat-message ${isUser ? 'user' : 'assistant'}">
                    <div class="ldb-chat-bubble ${isUser ? 'user' : 'assistant'} ${statusClass}">
                        ${content}
                    </div>
                </div>
            `;
        }).join('');

        // 滚动到底部
        container.scrollTop = container.scrollHeight;
    },

    // 发送消息（F-10: 支持显式直传静态指令 explicitMessage；M4: 接入 Stop 按钮直连 M3 AbortSignal）
    sendMessage: async (explicitMessage) => {
        const input = ChatUI._q("#ldb-chat-input");
        const sendBtn = ChatUI._q("#ldb-chat-send");
        const stopBtn = ChatUI._q("#ldb-chat-stop");
        const hasExplicit = typeof explicitMessage === "string" && explicitMessage.trim().length > 0;
        if (!hasExplicit && !input) return;

        const message = hasExplicit ? explicitMessage.trim() : input.value.trim();
        if (!message || ChatState().isProcessing) return;

        // 禁用输入区域并展示停止按钮
        if (input) input.disabled = true;
        if (sendBtn) sendBtn.disabled = true;
        if (stopBtn) {
            stopBtn.style.display = "inline-flex";
            stopBtn.disabled = false;
        }

        try {
            if (!hasExplicit && input) {
                input.value = "";
                if (input.style) input.style.height = "auto";
            }

            // 添加用户消息
            ChatState().addMessage("user", message);

            // 添加 AI 回复占位
            ChatState().isProcessing = true;
            ChatState().addMessage("assistant", "思考中...", "processing");

            const response = await AIAssistant().handleMessage(message);
            ChatState().updateLastMessage(response, AIAssistant()._isErrorResult(response) ? "error" : "complete");
        } catch (error) {
            console.error("[LD-Notion] AI 处理失败:", error);
            const ErrorModel = require("../errors/ErrorModel");
            try {
                ChatState().updateLastMessage(`❌ 处理失败: ${ErrorModel.summarize(error)}`, "error");
            } catch (updateError) {
                console.error("[LD-Notion] 更新失败消息也出错:", updateError);
            }
        } finally {
            ChatState().isProcessing = false;
            if (stopBtn) {
                stopBtn.style.display = "none";
                stopBtn.disabled = false;
            }
            if (input) input.disabled = false;
            if (sendBtn) sendBtn.disabled = false;
            if (input) input.focus();
        }
    },

    // 绑定事件
    bindEvents: () => {
        // 发送按钮
        const sendBtn = ChatUI._q("#ldb-chat-send");
        if (sendBtn) {
            sendBtn.onclick = (e) => {
                if (e && e.isTrusted === false) return;
                return ChatUI.sendMessage();
            };
        }

        // M4: Stop 按钮直连 M3 AgentExecutor.abortActiveRun() (AbortSignal)
        const stopBtn = ChatUI._q("#ldb-chat-stop");
        if (stopBtn) {
            stopBtn.onclick = (e) => {
                if (e && e.isTrusted === false) return;
                stopBtn.disabled = true;
                if (typeof AIAssistant().abortActiveRun === "function") {
                    AIAssistant().abortActiveRun();
                }
            };
        }

        // Enter 发送
        const input = ChatUI._q("#ldb-chat-input");
        if (input) {
            input.onkeydown = (e) => {
                // 阻止事件冒泡到 Notion
                e.stopPropagation();
                if (e.key === "Enter" && !e.shiftKey) {
                    if (e.isTrusted === false) return;
                    e.preventDefault();
                    ChatUI.sendMessage();
                }
            };

            // 阻止粘贴、复制、剪切等事件冒泡到 Notion
            input.onpaste = (e) => e.stopPropagation();
            input.oncopy = (e) => e.stopPropagation();
            input.oncut = (e) => e.stopPropagation();
            input.oninput = (e) => {
                e.stopPropagation();
                // textarea 自动增高
                input.style.height = "auto";
                input.style.height = Math.min(input.scrollHeight, 80) + "px";
            };
            input.onkeyup = (e) => e.stopPropagation();
            input.onkeypress = (e) => e.stopPropagation();
        }

        // 清空对话
        const clearBtn = ChatUI._q("#ldb-chat-clear");
        if (clearBtn) {
            clearBtn.onclick = async (e) => {
                if (e && e.isTrusted === false) return;
                // v3.14.7 (REV-19 UI-02): 原生 confirm 遗留 → ConfirmationDialog 统一(其余危险操作已全迁移)
                const confirmed = await ConfirmationDialog.show({
                    title: "清空对话历史",
                    message: "确定要清空对话历史吗？",
                    countdown: 3,
                });
                if (confirmed) {
                    ChatState().clear();
                }
            };
        }

        // F-03/F-10 修复：批量分类暂停/取消控制（补齐 e.isTrusted 守卫）
        const classifyPauseBtn = ChatUI._q("#ldb-classify-pause");
        if (classifyPauseBtn) {
            classifyPauseBtn.onclick = (e) => {
                if (e && e.isTrusted === false) return;
                if (AIClassifier().isPaused) {
                    AIClassifier().resume();
                    classifyPauseBtn.textContent = "⏸️ 暂停分类";
                } else {
                    AIClassifier().pause();
                    classifyPauseBtn.textContent = "▶️ 继续分类";
                }
            };
        }
        const classifyCancelBtn = ChatUI._q("#ldb-classify-cancel");
        if (classifyCancelBtn) {
            classifyCancelBtn.onclick = async (e) => {
                if (e && e.isTrusted === false) return;
                // v3.14.7 (REV-19 UI-02): 原生 confirm 遗留 → ConfirmationDialog 统一
                const confirmed = await ConfirmationDialog.show({
                    title: "取消批量分类",
                    message: "确定要取消批量分类吗？已完成的部分不会丢失。",
                    countdown: 3,
                });
                if (confirmed) {
                    AIClassifier().cancel();
                }
            };
        }
    },

    // 绑定面板根容器（F-10: 供 MainUI / NotionSiteUI 显式限定 DOM 查询范围）
    setRoot: (root) => {
        if (root && typeof root.querySelector === "function") {
            ChatUI._root = root;
        }
    },

    // 初始化（支持传入面板根容器 root 防止文档级 DOM 遮蔽）
    init: (root) => {
        ChatUI.setRoot(root);
        ChatState().load();
        ChatUI.renderMessages();
        ChatUI.bindEvents();
    },
};

// 订阅 ChatState 状态变更事件，彻底断开 ai -> ui 运行时自由变量耦合
on("chat:state-changed", (payload) => {
    if (payload && payload.mode === "patch") {
        if (!ChatUI._patchLastBubble()) {
            ChatUI.renderMessages();
        }
        return;
    }
    ChatUI.renderMessages();
});

// 订阅 AIClassifier.reset 事件（Linux.do 与 Notion.so 双站均通过 ai-chat-ui 加载生效）
on("classifier:reset", () => {
    const pauseBtn = ChatUI._q("#ldb-classify-pause");
    if (pauseBtn) pauseBtn.textContent = "⏸️ 暂停分类";
});

module.exports = { AI_WELCOME_ENTRY_POINTS, AIWelcomeUI, ChatUI };
