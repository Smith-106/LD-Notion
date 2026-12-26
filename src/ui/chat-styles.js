"use strict";

// chat-styles.js — AI 对话区域样式（提取自 design-system.js 以控制单文件行数，仍经 DesignSystem.getChatCSS() 注入并接受全量对比度与令牌校验）

const CHAT_CSS = `
        /* LDB_UI_CHAT */
        .ldb-panel .ldb-chat-container {
            height: clamp(350px, 54vh, 520px);
            overflow-y: auto;
            background: var(--ldb-ui-surface-3);
            border: 1px solid var(--ldb-ui-border);
            border-radius: var(--ldb-ui-radius-md);
            padding: 14px 12px;
            margin-bottom: 10px;
            scroll-behavior: smooth;
        }
        .ldb-notion-panel .ldb-chat-container {
            height: 300px;
            overflow-y: auto;
            background: var(--ldb-ui-surface-3);
            border: 1px solid var(--ldb-ui-border);
            border-radius: var(--ldb-ui-radius-md);
            padding: 14px 12px;
            margin-bottom: 10px;
            scroll-behavior: smooth;
        }

        .ldb-panel .ldb-chat-container::-webkit-scrollbar,
        .ldb-notion-panel .ldb-chat-container::-webkit-scrollbar {
            width: 5px;
        }
        .ldb-panel .ldb-chat-container::-webkit-scrollbar-track,
        .ldb-notion-panel .ldb-chat-container::-webkit-scrollbar-track {
            background: var(--ldb-ui-scrollbar-track);
            border-radius: 999px;
        }
        .ldb-panel .ldb-chat-container::-webkit-scrollbar-thumb,
        .ldb-notion-panel .ldb-chat-container::-webkit-scrollbar-thumb {
            background: color-mix(in srgb, rgb(var(--ldb-ui-neutral-overlay)), transparent 68%);
            border-radius: 999px;
        }

        .ldb-panel .ldb-chat-welcome,
        .ldb-notion-panel .ldb-chat-welcome {
            display: flex;
            flex-direction: column;
            align-items: center;
            justify-content: center;
            min-height: 100%;
            text-align: center;
            color: var(--ldb-ui-muted);
            gap: 10px;
            padding: 12px 6px;
        }

        .ldb-panel .ldb-chat-welcome-icon,
        .ldb-notion-panel .ldb-chat-welcome-icon {
            width: 42px;
            height: 42px;
            border-radius: var(--ldb-ui-radius-md);
            background: var(--ldb-ui-accent-alpha-12);
            border: 1px solid var(--ldb-ui-accent-alpha-22);
            color: var(--ldb-ui-accent);
            display: inline-flex;
            align-items: center;
            justify-content: center;
        }

        .ldb-panel .ldb-chat-welcome-title,
        .ldb-notion-panel .ldb-chat-welcome-title {
            font-size: var(--ldb-ui-font-size-lg);
            font-weight: 650;
            color: var(--ldb-ui-text);
            letter-spacing: -0.01em;
        }

        .ldb-panel .ldb-chat-welcome-text,
        .ldb-notion-panel .ldb-chat-welcome-text {
            font-size: var(--ldb-ui-font-size-sm);
            line-height: 1.58;
            max-width: 336px;
            color: var(--ldb-ui-muted);
        }

        .ldb-panel .ldb-chat-welcome-text small,
        .ldb-notion-panel .ldb-chat-welcome-text small {
            display: block;
            margin-top: 4px;
            font-size: calc(13.5px * var(--ldb-ui-font-scale, 1));
            color: var(--ldb-ui-muted);
        }

        .ldb-panel .ldb-chat-chips,
        .ldb-notion-panel .ldb-chat-chips {
            display: flex;
            flex-wrap: wrap;
            gap: 6px;
            margin-top: 4px;
            justify-content: center;
        }

        .ldb-panel .ldb-chat-chip,
        .ldb-notion-panel .ldb-chat-chip {
            display: inline-flex;
            align-items: center;
            gap: 6px;
            padding: 6px 11px;
            background: var(--ldb-ui-surface);
            border: 1px solid var(--ldb-ui-border);
            border-radius: var(--ldb-ui-radius-pill);
            color: var(--ldb-ui-text);
            font-size: calc(13.5px * var(--ldb-ui-font-scale, 1));
            font-weight: 500;
            cursor: pointer;
            transition: background var(--ldb-ui-duration-fast) var(--ldb-ui-ease-out), border-color var(--ldb-ui-duration-fast) var(--ldb-ui-ease-out), color var(--ldb-ui-duration-fast) var(--ldb-ui-ease-out), transform var(--ldb-ui-duration-instant) var(--ldb-ui-ease-out);
        }

        .ldb-panel .ldb-chat-chip svg,
        .ldb-notion-panel .ldb-chat-chip svg {
            color: var(--ldb-ui-muted);
            flex-shrink: 0;
            transition: color var(--ldb-ui-duration-fast) var(--ldb-ui-ease-out);
        }

        .ldb-panel .ldb-chat-chip:hover,
        .ldb-notion-panel .ldb-chat-chip:hover {
            background: var(--ldb-ui-accent-alpha-10);
            border-color: var(--ldb-ui-accent-alpha-30);
            color: var(--ldb-ui-accent);
        }

        .ldb-panel .ldb-chat-chip:hover svg,
        .ldb-notion-panel .ldb-chat-chip:hover svg {
            color: var(--ldb-ui-accent);
        }

        .ldb-panel .ldb-chat-chip:active,
        .ldb-notion-panel .ldb-chat-chip:active {
            transform: scale(0.97);
            background: var(--ldb-ui-accent-alpha-18);
        }

        .ldb-panel .ldb-chat-message,
        .ldb-notion-panel .ldb-chat-message {
            margin-bottom: 10px;
            display: flex;
            flex-direction: column;
        }

        .ldb-panel .ldb-chat-message:last-child,
        .ldb-notion-panel .ldb-chat-message:last-child {
            margin-bottom: 0;
        }

        .ldb-panel .ldb-chat-message.user,
        .ldb-notion-panel .ldb-chat-message.user {
            align-items: flex-end;
        }

        .ldb-panel .ldb-chat-message.assistant,
        .ldb-notion-panel .ldb-chat-message.assistant {
            align-items: flex-start;
        }

        .ldb-panel .ldb-chat-bubble,
        .ldb-notion-panel .ldb-chat-bubble {
            max-width: 88%;
            padding: 10px 14px;
            border-radius: 12px;
            font-size: var(--ldb-ui-font-size-md);
            line-height: 1.62;
            word-break: break-word;
            overflow-wrap: anywhere;
            border: 1px solid transparent;
        }

        .ldb-panel .ldb-chat-bubble.user,
        .ldb-notion-panel .ldb-chat-bubble.user {
            background: var(--ldb-ui-btn-bg);
            color: var(--ldb-ui-btn-text);
            border-color: transparent;
            border-bottom-right-radius: 4px;
            box-shadow: var(--ldb-ui-shadow-xs);
        }

        .ldb-panel .ldb-chat-bubble.assistant,
        .ldb-notion-panel .ldb-chat-bubble.assistant {
            background: var(--ldb-ui-surface-2);
            color: var(--ldb-ui-text);
            border: 1px solid color-mix(in srgb, rgb(var(--ldb-ui-neutral-overlay)), transparent 74%);
            border-bottom-left-radius: 4px;
        }

        .ldb-panel .ldb-chat-bubble.error,
        .ldb-notion-panel .ldb-chat-bubble.error {
            border-color: var(--ldb-ui-danger-alpha-35);
            background: var(--ldb-ui-danger-alpha-06);
        }

        .ldb-panel .ldb-chat-bubble code,
        .ldb-notion-panel .ldb-chat-bubble code {
            font-family: var(--ldb-ui-font-mono);
            font-size: calc(13.5px * var(--ldb-ui-font-scale, 1));
            padding: 1px 5px;
            border-radius: var(--ldb-ui-radius-2xs);
            background: color-mix(in srgb, rgb(var(--ldb-ui-neutral-overlay)), transparent 84%);
            box-decoration-break: clone;
            -webkit-box-decoration-break: clone;
        }

        .ldb-panel .ldb-chat-bubble.user code,
        .ldb-notion-panel .ldb-chat-bubble.user code {
            background: color-mix(in srgb, var(--ldb-ui-btn-text) 18%, transparent);
        }

        .ldb-panel .ldb-chat-codeblock,
        .ldb-notion-panel .ldb-chat-codeblock {
            margin: 6px 0;
            padding: 10px 12px;
            border-radius: var(--ldb-ui-radius-xs);
            border: 1px solid color-mix(in srgb, rgb(var(--ldb-ui-neutral-overlay)), transparent 70%);
            background: var(--ldb-ui-surface-3);
            font-family: var(--ldb-ui-font-mono);
            font-size: calc(13.5px * var(--ldb-ui-font-scale, 1));
            line-height: 1.55;
            overflow-x: auto;
            white-space: pre;
        }

        .ldb-panel .ldb-chat-codeblock code,
        .ldb-notion-panel .ldb-chat-codeblock code {
            padding: 0;
            background: transparent;
        }

        .ldb-panel .ldb-chat-bubble.processing,
        .ldb-notion-panel .ldb-chat-bubble.processing {
            color: var(--ldb-ui-muted);
        }

        .ldb-panel .ldb-chat-bubble.processing .ldb-typing-dots,
        .ldb-notion-panel .ldb-chat-bubble.processing .ldb-typing-dots {
            display: inline-flex;
            gap: 4px;
            margin-left: 6px;
            vertical-align: middle;
        }

        .ldb-panel .ldb-chat-bubble.processing .ldb-typing-dots span,
        .ldb-notion-panel .ldb-chat-bubble.processing .ldb-typing-dots span {
            width: 5px;
            height: 5px;
            border-radius: 50%;
            background: var(--ldb-ui-accent);
            display: inline-block;
            animation: ldb-typing 1.1s infinite ease-in-out;
        }

        .ldb-panel .ldb-chat-bubble.processing .ldb-typing-dots span:nth-child(2),
        .ldb-notion-panel .ldb-chat-bubble.processing .ldb-typing-dots span:nth-child(2) {
            animation-delay: 0.18s;
        }
        .ldb-panel .ldb-chat-bubble.processing .ldb-typing-dots span:nth-child(3),
        .ldb-notion-panel .ldb-chat-bubble.processing .ldb-typing-dots span:nth-child(3) {
            animation-delay: 0.36s;
        }

        @keyframes ldb-typing {
            0%, 80%, 100% { transform: translateY(0); opacity: 0.45; }
            40% { transform: translateY(-3px); opacity: 1; }
        }

        @keyframes ldb-spin {
            from { transform: rotate(0deg); }
            to { transform: rotate(360deg); }
        }

        .ldb-spin {
            display: inline-flex;
            align-items: center;
            justify-content: center;
            animation: ldb-spin 0.8s linear infinite;
        }

        .ldb-panel .ldb-chat-input-container,
        .ldb-notion-panel .ldb-chat-input-container {
            display: flex;
            gap: 6px;
            align-items: flex-end;
            padding: 6px;
            border-radius: var(--ldb-ui-radius-md);
            border: 1px solid var(--ldb-ui-border);
            background: var(--ldb-ui-surface-2);
            transition: border-color var(--ldb-ui-duration-fast) var(--ldb-ui-ease-out), box-shadow var(--ldb-ui-duration-fast) var(--ldb-ui-ease-out);
        }

        .ldb-panel .ldb-chat-input-container:focus-within,
        .ldb-notion-panel .ldb-chat-input-container:focus-within {
            border-color: var(--ldb-ui-accent);
            box-shadow: 0 0 0 3px var(--ldb-ui-accent-alpha-12);
        }

        .ldb-panel .ldb-chat-input,
        .ldb-notion-panel .ldb-chat-input {
            flex: 1;
            resize: none;
            min-height: calc(54px * var(--ldb-ui-font-scale, 1));
            max-height: calc(116px * var(--ldb-ui-font-scale, 1));
            line-height: 1.48;
            border: none;
            background: transparent;
            padding: 7px 9px;
            font-size: calc(14.5px * var(--ldb-ui-font-scale, 1));
            box-shadow: none;
        }

        .ldb-panel .ldb-chat-input:focus-visible,
        .ldb-notion-panel .ldb-chat-input:focus-visible {
            box-shadow: none;
        }

        .ldb-panel .ldb-chat-send-btn,
        .ldb-notion-panel .ldb-chat-send-btn {
            display: inline-flex;
            align-items: center;
            justify-content: center;
            gap: 5px;
            min-height: calc(38px * var(--ldb-ui-font-scale, 1));
            padding: 8px 14px;
            border-radius: var(--ldb-ui-radius-sm);
            border: 1px solid transparent;
            background: var(--ldb-ui-btn-bg);
            color: var(--ldb-ui-btn-text);
            cursor: pointer;
            user-select: none;
            font-size: var(--ldb-ui-font-size-sm);
            font-weight: 600;
            white-space: nowrap;
            transition: background var(--ldb-ui-duration-fast) var(--ldb-ui-ease-out), transform var(--ldb-ui-duration-instant) var(--ldb-ui-ease-out);
        }

        .ldb-panel .ldb-chat-send-btn:not(:disabled):hover,
        .ldb-notion-panel .ldb-chat-send-btn:not(:disabled):hover {
            background: var(--ldb-ui-btn-bg-hover);
        }

        .ldb-panel .ldb-chat-send-btn:not(:disabled):active,
        .ldb-notion-panel .ldb-chat-send-btn:not(:disabled):active {
            transform: scale(0.97);
        }

        .ldb-panel .ldb-chat-send-btn:disabled,
        .ldb-notion-panel .ldb-chat-send-btn:disabled {
            opacity: var(--ldb-ui-disabled-opacity);
            cursor: var(--ldb-ui-disabled-cursor);
        }

        .ldb-panel .ldb-chat-actions,
        .ldb-notion-panel .ldb-chat-actions {
            display: flex;
            flex-wrap: wrap;
            align-items: center;
            gap: 6px;
            margin-top: 8px;
        }

        .ldb-panel .ldb-chat-action-btn,
        .ldb-notion-panel .ldb-chat-action-btn {
            display: inline-flex;
            align-items: center;
            gap: 5px;
            padding: 6px 10px;
            border-radius: var(--ldb-ui-radius-xs);
            border: 1px solid var(--ldb-ui-border);
            background: var(--ldb-ui-surface-2);
            color: var(--ldb-ui-muted);
            cursor: pointer;
            user-select: none;
            font-size: calc(13px * var(--ldb-ui-font-scale, 1));
            font-weight: 500;
            transition: background var(--ldb-ui-duration-fast) var(--ldb-ui-ease-out), color var(--ldb-ui-duration-fast) var(--ldb-ui-ease-out), border-color var(--ldb-ui-duration-fast) var(--ldb-ui-ease-out);
        }

        .ldb-panel .ldb-chat-action-btn:hover,
        .ldb-notion-panel .ldb-chat-action-btn:hover {
            background: var(--ldb-ui-surface-3);
            color: var(--ldb-ui-text);
            border-color: color-mix(in srgb, rgb(var(--ldb-ui-neutral-overlay)), transparent 65%);
        }
`;

module.exports = { CHAT_CSS };
