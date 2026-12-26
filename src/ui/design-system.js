"use strict";

const { CONFIG } = require("../config");
const { Storage } = require("../storage");
const { StyleManager } = require("./style-manager");
const { Icons } = require("./icons");
const { CHAT_CSS } = require("./chat-styles");

const DesignSystem = {
    STYLE_IDS: {
        BASE: "ldb-ui-base",
        CHAT: "ldb-ui-chat",
        NOTION: "ldb-ui-notion",
        LINUX_DO: "ldb-ui-linux-do",
        GENERIC: "ldb-ui-generic",
    },

    // 主题与字号缩放管理
    _theme: "auto",
    _fontScale: 1,
    _mediaQuery: null,
    FONT_SCALE_MIN: 0.85, FONT_SCALE_MAX: 1.4, FONT_SCALE_DEFAULT: 1,
    FONT_SCALE_PRESETS: Object.freeze([
        { value: 0.9, label: "小" }, { value: 1, label: "标准" }, { value: 1.15, label: "大" }, { value: 1.3, label: "超大" },
    ]),
    normalizeFontScale: (raw) => {
        const n = Number.parseFloat(String(raw ?? ""));
        return Number.isFinite(n) ? Math.round(Math.min(DesignSystem.FONT_SCALE_MAX, Math.max(DesignSystem.FONT_SCALE_MIN, n)) * 100) / 100 : DesignSystem.FONT_SCALE_DEFAULT;
    },
    getFontScale: () => DesignSystem._fontScale,
    setFontScale: (scale) => {
        const next = DesignSystem.normalizeFontScale(scale);
        DesignSystem._fontScale = next;
        Storage.set(CONFIG.STORAGE_KEYS.FONT_SCALE, String(next));
        DesignSystem._applyFontScale();
        return next;
    },
    stepFontScale: (delta) => DesignSystem.setFontScale(DesignSystem._fontScale + Number(delta || 0)),
    cycleFontScale: () => {
        const next = DesignSystem.FONT_SCALE_PRESETS.find((p) => p.value > DesignSystem._fontScale + 0.01) || DesignSystem.FONT_SCALE_PRESETS[0];
        return DesignSystem.setFontScale(next.value);
    },
    _applyFontScale: () => {
        const scale = DesignSystem.normalizeFontScale(DesignSystem._fontScale);
        DesignSystem._fontScale = scale;
        const pct = Math.round(scale * 100);
        const matched = DesignSystem.FONT_SCALE_PRESETS.find((p) => Math.abs(p.value - scale) < 0.015);
        const label = matched ? `${pct}%（${matched.label}）` : `${pct}%`;
        document.querySelectorAll("[data-ldb-root]").forEach((el) => {
            if (el && el.style && typeof el.style.setProperty === "function") el.style.setProperty("--ldb-ui-font-scale", String(scale));
            if (typeof el.querySelector === "function") {
                const range = el.querySelector("#ldb-font-scale-range"); if (range) range.value = String(pct);
                const valEl = el.querySelector("#ldb-font-scale-value"); if (valEl) valEl.textContent = label;
            }
        });
        document.querySelectorAll(".ldb-font-btn").forEach((btn) => {
            btn.title = `字体大小：${label}，点击切换下一档`;
            if (typeof btn.setAttribute === "function") { btn.setAttribute("data-font-scale", String(scale)); btn.setAttribute("aria-label", btn.title); }
        });
        document.querySelectorAll("[data-ldb-font-preset]").forEach((btn) => {
            const pVal = Number.parseFloat(btn.getAttribute("data-ldb-font-preset") || "");
            const active = Number.isFinite(pVal) && Math.abs(pVal - scale) < 0.015;
            if (btn.classList) btn.classList.toggle("active", active);
            if (typeof btn.setAttribute === "function") btn.setAttribute("aria-pressed", String(active));
        });
    },
    bindFontControls: (root) => {
        const scope = root && typeof root.querySelectorAll === "function" ? root : document;
        scope.querySelectorAll(".ldb-font-btn").forEach((btn) => { btn.onclick = () => DesignSystem.cycleFontScale(); });
        const range = scope.querySelector("#ldb-font-scale-range"); if (range) range.oninput = (e) => DesignSystem.setFontScale(Number(e.target.value) / 100);
        const dec = scope.querySelector("#ldb-font-scale-dec"); if (dec) dec.onclick = () => DesignSystem.stepFontScale(-0.05);
        const inc = scope.querySelector("#ldb-font-scale-inc"); if (inc) inc.onclick = () => DesignSystem.stepFontScale(0.05);
        scope.querySelectorAll("[data-ldb-font-preset]").forEach((btn) => { btn.onclick = () => DesignSystem.setFontScale(Number(btn.getAttribute("data-ldb-font-preset"))); });
        DesignSystem._applyFontScale();
    },
    initTheme: () => {
        DesignSystem._theme = Storage.get(CONFIG.STORAGE_KEYS.THEME_PREFERENCE, CONFIG.DEFAULTS.themePreference);
        DesignSystem._fontScale = DesignSystem.normalizeFontScale(Storage.get(CONFIG.STORAGE_KEYS.FONT_SCALE, CONFIG.DEFAULTS.fontScale));
        DesignSystem._applyTheme();
        if (DesignSystem._mediaQuery) return;
        DesignSystem._mediaQuery = window.matchMedia("(prefers-color-scheme: dark)");
        DesignSystem._mediaQuery.addEventListener("change", () => {
            if (DesignSystem._theme === "auto") DesignSystem._applyTheme();
        });
    },
    setTheme: (theme) => {
        DesignSystem._theme = theme;
        Storage.set(CONFIG.STORAGE_KEYS.THEME_PREFERENCE, theme);
        DesignSystem._applyTheme();
    },
    applyTheme: () => { DesignSystem._applyTheme(); },

    getEffectiveTheme: () => {
        if (DesignSystem._theme === "auto") {
            return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
        }
        return DesignSystem._theme;
    },

    _applyTheme: () => {
        const effective = DesignSystem.getEffectiveTheme();
        document.querySelectorAll("[data-ldb-root]").forEach(el => {
            el.setAttribute("data-ldb-theme", effective);
        });
        DesignSystem._applyFontScale();
        // 同步所有主题切换按钮(F-UI-11:三态 auto→light→dark→auto，三态图标互斥；真实 DOM 渲染线性 SVG)
        document.querySelectorAll(".ldb-theme-btn").forEach(btn => {
            const isDomBtn = typeof btn.setAttribute === "function";
            if (DesignSystem._theme === "auto") {
                btn.title = "跟随系统(自动)，点击切换亮色";
                if (isDomBtn) {
                    btn.setAttribute("data-theme-mode", "auto");
                    btn.setAttribute("aria-label", btn.title);
                    btn.innerHTML = Icons.svg("contrast", 15);
                } else {
                    btn.textContent = "🌗";
                }
            } else if (DesignSystem._theme === "dark") {
                btn.title = "暗色模式，点击切换跟随系统(自动)";
                if (isDomBtn) {
                    btn.setAttribute("data-theme-mode", "dark");
                    btn.setAttribute("aria-label", btn.title);
                    btn.innerHTML = Icons.svg("moon", 15);
                } else {
                    btn.textContent = "🌙";
                }
            } else {
                btn.title = "亮色模式，点击切换暗色模式";
                if (isDomBtn) {
                    btn.setAttribute("data-theme-mode", "light");
                    btn.setAttribute("aria-label", btn.title);
                    btn.innerHTML = Icons.svg("sun", 15);
                } else {
                    btn.textContent = "☀️";
                }
            }
        });
    },

    toggleTheme: () => {
        // F-UI-11:三态循环 auto → light → dark → auto(auto 是默认值,一经点击不可丢失)
        const next = DesignSystem._theme === "auto"
            ? "light"
            : (DesignSystem._theme === "light" ? "dark" : "auto");
        DesignSystem.setTheme(next);
    },

    ensureBase: () => {
        StyleManager.injectOnce(DesignSystem.STYLE_IDS.BASE, DesignSystem.getBaseCSS());
    },
    ensureChat: () => {
        StyleManager.injectOnce(DesignSystem.STYLE_IDS.CHAT, DesignSystem.getChatCSS());
    },

    getBaseCSS: () => `
        /* LDB_UI_TOKENS */
        .ldb-panel,
        .ldb-notion-panel,
        .gclip-panel,
        .ldb-notion-float-btn,
        .ldb-mini-btn,
        .gclip-float-btn,
        .ldb-undo-toast,
        .ldb-confirm-overlay,
        .ldb-confirm-dialog {
            --ldb-ui-font: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif;
            --ldb-ui-font-mono: ui-monospace, SFMono-Regular, "SF Mono", Menlo, Consolas, monospace;
            --ldb-ui-radius: 12px;
            --ldb-ui-radius-md: 10px;
            --ldb-ui-radius-sm: 8px;
            --ldb-ui-radius-xs: 6px;
            --ldb-ui-radius-2xs: 5px;
            --ldb-ui-radius-pill: 999px;
            --ldb-ui-shadow: 0 12px 32px -4px rgba(15, 23, 42, 0.14), 0 4px 12px -2px rgba(15, 23, 42, 0.06), 0 0 0 1px rgba(15, 23, 42, 0.04);
            --ldb-ui-shadow-sm: 0 6px 16px -4px rgba(15, 23, 42, 0.14), 0 2px 6px -1px rgba(15, 23, 42, 0.06);
            --ldb-ui-shadow-xs: 0 1px 2px rgba(15, 23, 42, 0.08);
            --ldb-ui-badge-teal-border: rgba(15, 118, 110, 0.28);
            --ldb-ui-badge-teal-bg: rgba(15, 118, 110, 0.10);
            --ldb-ui-badge-blue-bg: rgba(79, 70, 229, 0.10);
            --ldb-ui-text: #111827;
            --ldb-ui-muted: #525866;
            --ldb-ui-border: rgba(17, 24, 39, 0.10);
            --ldb-ui-surface: rgba(255, 255, 255, 0.96);
            --ldb-ui-surface-2: rgba(249, 250, 251, 0.96);
            --ldb-ui-surface-3: rgba(243, 244, 246, 0.96);
            --ldb-ui-accent: #4f46e5;
            --ldb-ui-accent-2: #4338ca;
            --ldb-ui-on-accent: #ffffff;
            --ldb-ui-btn-bg: #4f46e5;
            --ldb-ui-btn-bg-hover: #4338ca;
            --ldb-ui-btn-text: #ffffff;
            --ldb-ui-accent-alpha-08: rgba(79, 70, 229, 0.08);
            --ldb-ui-accent-alpha-10: rgba(79, 70, 229, 0.10);
            --ldb-ui-accent-alpha-12: rgba(79, 70, 229, 0.12);
            --ldb-ui-accent-alpha-14: rgba(79, 70, 229, 0.14);
            --ldb-ui-accent-alpha-18: rgba(79, 70, 229, 0.18);
            --ldb-ui-accent-alpha-22: rgba(79, 70, 229, 0.22);
            --ldb-ui-accent-alpha-28: rgba(79, 70, 229, 0.28);
            --ldb-ui-accent-alpha-30: rgba(79, 70, 229, 0.30);
            --ldb-ui-accent-alpha-35: rgba(79, 70, 229, 0.35);
            --ldb-ui-accent-alpha-45: rgba(79, 70, 229, 0.45);
            --ldb-ui-success: #15803d;
            --ldb-ui-warning: #b45309;
            --ldb-ui-danger: #dc2626;
            --ldb-ui-warning-btn: #b45309;
            --ldb-ui-warning-btn-2: #92400e;
            --ldb-ui-on-warning: #ffffff;
            --ldb-ui-danger-btn: #dc2626;
            --ldb-ui-danger-btn-2: #b91c1c;
            --ldb-ui-on-danger: #ffffff;
            --ldb-ui-danger-alpha-06: rgba(220, 38, 38, 0.06);
            --ldb-ui-danger-alpha-12: rgba(220, 38, 38, 0.10);
            --ldb-ui-danger-alpha-12b: rgba(220, 38, 38, 0.10);
            --ldb-ui-danger-alpha-35: rgba(220, 38, 38, 0.32);
            --ldb-ui-success-alpha-06: rgba(21, 128, 61, 0.06);
            --ldb-ui-success-alpha-12: rgba(21, 128, 61, 0.10);
            --ldb-ui-success-alpha-35: rgba(21, 128, 61, 0.32);
            --ldb-ui-warning-alpha-12: rgba(180, 83, 9, 0.10);
            --ldb-ui-warning-alpha-35: rgba(180, 83, 9, 0.32);
            --ldb-ui-warning-alpha-40: rgba(180, 83, 9, 0.36);
            --ldb-ui-badge-teal: #0f766e;
            --ldb-ui-badge-blue: #4338ca;
            --ldb-ui-focus-ring: rgba(79, 70, 229, 0.34);
            --ldb-ui-backdrop: rgba(15, 23, 42, 0.36);
            --ldb-ui-backdrop-strong: rgba(15, 23, 42, 0.48);
            --ldb-ui-scrollbar-track: rgba(15, 23, 42, 0.03);
            --ldb-ui-white: #ffffff;
            --ldb-ui-spacing-3xs: 2px;
            --ldb-ui-spacing-xs: 4px;
            --ldb-ui-spacing-sm: 6px;
            --ldb-ui-spacing-md: 8px;
            --ldb-ui-spacing-lg: 10px;
            --ldb-ui-spacing-xl: 12px;
            --ldb-ui-spacing-2xl: 14px;
            --ldb-ui-spacing-3xl: 18px;
            --ldb-ui-font-scale: 1;
            --ldb-ui-font-size-xs: calc(12.5px * var(--ldb-ui-font-scale, 1));
            --ldb-ui-font-size-sm: calc(14px * var(--ldb-ui-font-scale, 1));
            --ldb-ui-font-size-md: calc(15px * var(--ldb-ui-font-scale, 1));
            --ldb-ui-font-size-lg: calc(16.5px * var(--ldb-ui-font-scale, 1));
            --ldb-ui-font-size-xl: calc(22px * var(--ldb-ui-font-scale, 1));
            --ldb-ui-font-size-2xl: calc(24px * var(--ldb-ui-font-scale, 1));
            --ldb-ui-z-index-panel: 2147483640;
            --ldb-ui-z-index-panel-top: 2147483641;
            --ldb-ui-z-index-overlay: 2147483646;
            --ldb-ui-z-index-float: 2147483647;
            --ldb-ui-ease-out: cubic-bezier(0.22, 1, 0.36, 1);
            --ldb-ui-ease-in: cubic-bezier(0.5, 0, 0.75, 0);
            --ldb-ui-duration-instant: 100ms;
            --ldb-ui-duration-fast: 150ms;
            --ldb-ui-duration-normal: 220ms;
            --ldb-ui-duration-slow: 360ms;
            --ldb-ui-duration-entrance: 260ms;
            --ldb-ui-neutral-overlay: 100, 116, 139;
            --ldb-ui-warning-bright: #d97706;
            --ldb-ui-success-bright: #16a34a;
            --ldb-ui-danger-bright: #dc2626;
            --ldb-ui-disabled-opacity: 0.54;
            --ldb-ui-disabled-cursor: not-allowed;
            color-scheme: light;
            font-family: var(--ldb-ui-font);
            -webkit-font-smoothing: antialiased;
            -moz-osx-font-smoothing: grayscale;
            font-feature-settings: "cv02", "cv03", "cv04", "cv11";
        }

        /* 暗色主题 — 通过 data-ldb-theme 属性触发 */
        [data-ldb-theme="dark"].ldb-panel,
        [data-ldb-theme="dark"].ldb-notion-panel,
        [data-ldb-theme="dark"].gclip-panel,
        [data-ldb-theme="dark"].ldb-notion-float-btn,
        [data-ldb-theme="dark"].ldb-mini-btn,
        [data-ldb-theme="dark"].gclip-float-btn,
        [data-ldb-theme="dark"].ldb-undo-toast,
        [data-ldb-theme="dark"].ldb-confirm-overlay,
        [data-ldb-theme="dark"].ldb-confirm-dialog,
        [data-ldb-theme="dark"] .ldb-panel,
        [data-ldb-theme="dark"] .ldb-notion-panel,
        [data-ldb-theme="dark"] .gclip-panel,
        [data-ldb-theme="dark"] .ldb-notion-float-btn,
        [data-ldb-theme="dark"] .ldb-mini-btn,
        [data-ldb-theme="dark"] .gclip-float-btn,
        [data-ldb-theme="dark"] .ldb-undo-toast,
        [data-ldb-theme="dark"] .ldb-confirm-overlay,
        [data-ldb-theme="dark"] .ldb-confirm-dialog {
            --ldb-ui-text: #f3f4f6;
            --ldb-ui-muted: #9ca3af;
            --ldb-ui-border: rgba(255, 255, 255, 0.10);
            --ldb-ui-surface: rgba(20, 21, 26, 0.96);
            --ldb-ui-surface-2: rgba(26, 28, 35, 0.96);
            --ldb-ui-surface-3: rgba(14, 15, 19, 0.94);
            --ldb-ui-accent: #818cf8;
            --ldb-ui-accent-2: #a5b4fc;
            --ldb-ui-on-accent: #0f172a;
            --ldb-ui-btn-bg: #4f46e5;
            --ldb-ui-btn-bg-hover: #5850ec;
            --ldb-ui-btn-text: #ffffff;
            --ldb-ui-accent-alpha-08: rgba(129, 140, 248, 0.09);
            --ldb-ui-accent-alpha-10: rgba(129, 140, 248, 0.12);
            --ldb-ui-accent-alpha-12: rgba(129, 140, 248, 0.14);
            --ldb-ui-accent-alpha-14: rgba(129, 140, 248, 0.16);
            --ldb-ui-accent-alpha-18: rgba(129, 140, 248, 0.20);
            --ldb-ui-accent-alpha-22: rgba(129, 140, 248, 0.25);
            --ldb-ui-accent-alpha-28: rgba(129, 140, 248, 0.30);
            --ldb-ui-accent-alpha-30: rgba(129, 140, 248, 0.32);
            --ldb-ui-accent-alpha-35: rgba(129, 140, 248, 0.38);
            --ldb-ui-accent-alpha-45: rgba(129, 140, 248, 0.48);
            --ldb-ui-badge-teal: #2dd4bf;
            --ldb-ui-badge-blue: #a5b4fc;
            --ldb-ui-badge-teal-bg: rgba(45, 212, 191, 0.12);
            --ldb-ui-badge-blue-bg: rgba(129, 140, 248, 0.14);
            --ldb-ui-success: #4ade80;
            --ldb-ui-warning: #fbbf24;
            --ldb-ui-danger: #f87171;
            --ldb-ui-focus-ring: rgba(129, 140, 248, 0.40);
            --ldb-ui-shadow: 0 18px 44px -4px rgba(0, 0, 0, 0.62), 0 6px 16px -2px rgba(0, 0, 0, 0.38), 0 0 0 1px rgba(255, 255, 255, 0.06);
            --ldb-ui-shadow-sm: 0 8px 22px -4px rgba(0, 0, 0, 0.52), 0 2px 6px rgba(0, 0, 0, 0.30);
            --ldb-ui-backdrop: rgba(0, 0, 0, 0.52);
            --ldb-ui-backdrop-strong: rgba(0, 0, 0, 0.66);
            --ldb-ui-scrollbar-track: rgba(255, 255, 255, 0.04);
            --ldb-ui-neutral-overlay: 148, 163, 184;
            color-scheme: dark;
        }

        @media (prefers-color-scheme: dark) {
            .ldb-panel:not([data-ldb-theme]),
            .ldb-notion-panel:not([data-ldb-theme]),
            .gclip-panel:not([data-ldb-theme]),
            .ldb-notion-float-btn:not([data-ldb-theme]),
            .ldb-mini-btn:not([data-ldb-theme]),
            .gclip-float-btn:not([data-ldb-theme]),
            .ldb-confirm-overlay:not([data-ldb-theme]),
            .ldb-confirm-dialog:not([data-ldb-theme]),
            .ldb-undo-toast:not([data-ldb-theme]) {
                --ldb-ui-text: #f3f4f6;
                --ldb-ui-muted: #9ca3af;
                --ldb-ui-border: rgba(255, 255, 255, 0.10);
                --ldb-ui-surface: rgba(20, 21, 26, 0.96);
                --ldb-ui-surface-2: rgba(26, 28, 35, 0.96);
                --ldb-ui-surface-3: rgba(14, 15, 19, 0.94);
                --ldb-ui-accent: #818cf8;
                --ldb-ui-accent-2: #a5b4fc;
                --ldb-ui-on-accent: #0f172a;
                --ldb-ui-btn-bg: #4f46e5;
                --ldb-ui-btn-bg-hover: #5850ec;
                --ldb-ui-btn-text: #ffffff;
                --ldb-ui-accent-alpha-08: rgba(129, 140, 248, 0.09);
                --ldb-ui-accent-alpha-10: rgba(129, 140, 248, 0.12);
                --ldb-ui-accent-alpha-12: rgba(129, 140, 248, 0.14);
                --ldb-ui-accent-alpha-14: rgba(129, 140, 248, 0.16);
                --ldb-ui-accent-alpha-18: rgba(129, 140, 248, 0.20);
                --ldb-ui-accent-alpha-22: rgba(129, 140, 248, 0.25);
                --ldb-ui-accent-alpha-28: rgba(129, 140, 248, 0.30);
                --ldb-ui-accent-alpha-30: rgba(129, 140, 248, 0.32);
                --ldb-ui-accent-alpha-35: rgba(129, 140, 248, 0.38);
                --ldb-ui-accent-alpha-45: rgba(129, 140, 248, 0.48);
                --ldb-ui-badge-teal: #2dd4bf;
                --ldb-ui-badge-blue: #a5b4fc;
                --ldb-ui-badge-teal-bg: rgba(45, 212, 191, 0.12);
                --ldb-ui-badge-blue-bg: rgba(129, 140, 248, 0.14);
                --ldb-ui-success: #4ade80;
                --ldb-ui-warning: #fbbf24;
                --ldb-ui-danger: #f87171;
                --ldb-ui-focus-ring: rgba(129, 140, 248, 0.40);
                --ldb-ui-shadow: 0 18px 44px -4px rgba(0, 0, 0, 0.62), 0 6px 16px -2px rgba(0, 0, 0, 0.38), 0 0 0 1px rgba(255, 255, 255, 0.06);
                --ldb-ui-shadow-sm: 0 8px 22px -4px rgba(0, 0, 0, 0.52), 0 2px 6px rgba(0, 0, 0, 0.30);
                --ldb-ui-backdrop: rgba(0, 0, 0, 0.52);
                --ldb-ui-backdrop-strong: rgba(0, 0, 0, 0.66);
                --ldb-ui-scrollbar-track: rgba(255, 255, 255, 0.04);
                --ldb-ui-neutral-overlay: 148, 163, 184;
                color-scheme: dark;
            }
        }

        .ldb-panel,
        .ldb-notion-panel,
        .gclip-panel,
        .ldb-undo-toast {
            color: var(--ldb-ui-text);
        }

        /* 统一 SVG 线性图标对齐 */
        .ldb-svg-icon {
            display: inline-block;
            vertical-align: -0.15em;
            flex-shrink: 0;
        }
        .ldb-arrow {
            display: inline-flex;
            align-items: center;
            justify-content: center;
            color: var(--ldb-ui-muted);
            transition: transform var(--ldb-ui-duration-fast) var(--ldb-ui-ease-out), color var(--ldb-ui-duration-fast) var(--ldb-ui-ease-out);
        }
        [aria-expanded="true"] > .ldb-arrow {
            transform: rotate(90deg);
            color: var(--ldb-ui-text);
        }

        /* 主题化选区与光标 */
        .ldb-panel ::selection,
        .ldb-notion-panel ::selection,
        .gclip-panel ::selection,
        .ldb-confirm-dialog ::selection {
            background: var(--ldb-ui-accent-alpha-22);
            color: var(--ldb-ui-text);
        }

        /* UndoManager 撤销 toast */
        .ldb-undo-toast {
            position: fixed;
            right: 24px;
            bottom: 24px;
            z-index: var(--ldb-ui-z-index-float);
            display: flex;
            align-items: center;
            gap: 10px;
            background: var(--ldb-ui-surface);
            border: 1px solid var(--ldb-ui-border);
            border-radius: var(--ldb-ui-radius-md);
            box-shadow: var(--ldb-ui-shadow);
            backdrop-filter: blur(14px);
            padding: 12px 15px 15px;
            max-width: min(448px, calc(100vw - 48px));
            overflow: hidden;
            isolation: isolate;
            opacity: 0;
            transform: translateY(10px) scale(0.98);
            transition: opacity var(--ldb-ui-duration-normal) var(--ldb-ui-ease-out), transform var(--ldb-ui-duration-normal) var(--ldb-ui-ease-out);
            pointer-events: none;
        }
        .ldb-undo-toast.visible {
            opacity: 1;
            transform: translateY(0) scale(1);
            pointer-events: auto;
        }
        .ldb-undo-message {
            flex: 1;
            font-size: var(--ldb-ui-font-size-sm);
            line-height: 1.45;
            color: var(--ldb-ui-text);
        }
        .ldb-undo-btn {
            flex-shrink: 0; padding: 5px 12px; border-radius: var(--ldb-ui-radius-xs);
            border: 1px solid transparent; background: var(--ldb-ui-btn-bg); color: var(--ldb-ui-btn-text);
            cursor: pointer; font-size: var(--ldb-ui-font-size-sm); font-weight: 600;
            transition: background var(--ldb-ui-duration-fast) var(--ldb-ui-ease-out);
        }
        .ldb-undo-btn:hover { background: var(--ldb-ui-btn-bg-hover); }
        .ldb-undo-progress { position: absolute; left: 0; right: 0; bottom: 0; height: 3px; background: var(--ldb-ui-border); }
        .ldb-undo-progress-bar { height: 100%; background: var(--ldb-ui-accent); animation: ldb-undo-countdown 5s linear forwards; }
        @keyframes ldb-undo-countdown {
            from { width: 100%; }
            to { width: 0%; }
        }

        .ldb-panel *,
        .ldb-notion-panel *,
        .gclip-panel *,
        .ldb-undo-toast * {
            box-sizing: border-box;
        }

        .ldb-panel a,
        .ldb-notion-panel a,
        .gclip-panel a {
            color: var(--ldb-ui-accent);
            text-decoration: none;
            text-underline-offset: 2px;
        }
        .ldb-panel a:hover,
        .ldb-notion-panel a:hover,
        .gclip-panel a:hover {
            text-decoration: underline;
        }

        .ldb-panel button,
        .ldb-notion-panel button,
        .gclip-panel button,
        .ldb-notion-float-btn,
        .ldb-mini-btn,
        .gclip-float-btn {
            font-family: inherit;
        }

        /* Odyssey Review F5: pointer 拖拽表面禁用浏览器触摸手势 */
        .ldb-header,
        .ldb-notion-header,
        .ldb-notion-float-btn,
        .gclip-float-btn,
        .ldb-resize-handle {
            touch-action: none;
        }

        .ldb-panel input,
        .ldb-panel select,
        .ldb-panel textarea,
        .ldb-notion-panel input,
        .ldb-notion-panel select,
        .ldb-notion-panel textarea,
        .gclip-panel input,
        .gclip-panel select,
        .gclip-panel textarea {
            font-family: inherit;
            font-size: var(--ldb-ui-font-size-md);
            color: var(--ldb-ui-text);
            caret-color: var(--ldb-ui-accent);
            background: var(--ldb-ui-surface-2);
            border: 1px solid var(--ldb-ui-border);
            border-radius: var(--ldb-ui-radius-sm);
            padding: 8px 11px;
            outline: 2px solid transparent;
            transition: border-color var(--ldb-ui-duration-fast) var(--ldb-ui-ease-out), background var(--ldb-ui-duration-fast) var(--ldb-ui-ease-out), box-shadow var(--ldb-ui-duration-fast) var(--ldb-ui-ease-out);
        }
        .ldb-panel select,
        .ldb-notion-panel select,
        .gclip-panel select {
            padding-right: 28px;
        }

        .ldb-panel input:hover:not(:disabled),
        .ldb-panel select:hover:not(:disabled),
        .ldb-panel textarea:hover:not(:disabled),
        .ldb-notion-panel input:hover:not(:disabled),
        .ldb-notion-panel select:hover:not(:disabled),
        .ldb-notion-panel textarea:hover:not(:disabled),
        .gclip-panel input:hover:not(:disabled),
        .gclip-panel select:hover:not(:disabled),
        .gclip-panel textarea:hover:not(:disabled) {
            border-color: color-mix(in srgb, rgb(var(--ldb-ui-neutral-overlay)), transparent 62%);
        }

        .ldb-panel input[type="checkbox"],
        .ldb-panel input[type="radio"],
        .ldb-notion-panel input[type="checkbox"],
        .ldb-notion-panel input[type="radio"],
        .gclip-panel input[type="checkbox"],
        .gclip-panel input[type="radio"] {
            padding: 0;
            accent-color: var(--ldb-ui-accent);
            cursor: pointer;
        }

        .ldb-panel input::placeholder,
        .ldb-panel textarea::placeholder,
        .ldb-notion-panel input::placeholder,
        .ldb-notion-panel textarea::placeholder,
        .gclip-panel input::placeholder,
        .gclip-panel textarea::placeholder {
            color: var(--ldb-ui-muted);
            opacity: 0.78;
        }

        .ldb-panel button:focus-visible,
        .ldb-panel input:focus-visible,
        .ldb-panel select:focus-visible,
        .ldb-panel textarea:focus-visible,
        .ldb-panel [tabindex]:focus-visible,
        .ldb-notion-panel button:focus-visible,
        .ldb-notion-panel input:focus-visible,
        .ldb-notion-panel select:focus-visible,
        .ldb-notion-panel textarea:focus-visible,
        .gclip-panel button:focus-visible,
        .gclip-panel input:focus-visible,
        .gclip-panel select:focus-visible,
        .gclip-panel textarea:focus-visible,
        .ldb-confirm-dialog button:focus-visible,
        .ldb-confirm-dialog input:focus-visible,
        .ldb-undo-toast button:focus-visible,
        .ldb-notion-float-btn:focus-visible,
        .ldb-mini-btn:focus-visible,
        .gclip-float-btn:focus-visible {
            outline: 2px solid transparent;
            outline-offset: 2px;
            box-shadow: 0 0 0 3px var(--ldb-ui-focus-ring);
        }
        @media (forced-colors: active) {
            .ldb-panel :focus-visible,
            .ldb-notion-panel :focus-visible,
            .gclip-panel :focus-visible,
            .ldb-confirm-dialog :focus-visible,
            .ldb-undo-toast :focus-visible,
            .ldb-notion-float-btn:focus-visible,
            .ldb-mini-btn:focus-visible,
            .gclip-float-btn:focus-visible {
                outline: 2px solid Highlight;
                outline-offset: 2px;
            }
        }

        .ldb-panel,
        .ldb-notion-panel,
        .gclip-panel {
            background: var(--ldb-ui-surface);
            border: 1px solid var(--ldb-ui-border);
            border-radius: var(--ldb-ui-radius);
            box-shadow: var(--ldb-ui-shadow);
            backdrop-filter: blur(16px) saturate(135%);
        }

        .ldb-header,
        .ldb-notion-header,
        .gclip-panel-header {
            display: flex;
            justify-content: space-between;
            align-items: center;
            gap: 10px;
            padding: 11px 14px;
            background: var(--ldb-ui-surface-2);
            border-bottom: 1px solid var(--ldb-ui-border);
        }

        .ldb-header h3,
        .ldb-notion-header h3,
        .gclip-panel-header .gclip-title {
            margin: 0;
            display: inline-flex;
            align-items: center;
            gap: 7px;
            font-size: calc(16px * var(--ldb-ui-font-scale, 1));
            font-weight: 650;
            color: var(--ldb-ui-text);
            letter-spacing: -0.01em;
        }

        .ldb-brand-mark {
            width: 24px;
            height: 24px;
            border-radius: var(--ldb-ui-radius-xs);
            background: var(--ldb-ui-accent-alpha-12);
            color: var(--ldb-ui-accent);
            display: inline-flex;
            align-items: center;
            justify-content: center;
            flex-shrink: 0;
        }

        .ldb-theme-btn,
        .ldb-font-btn,
        .ldb-header-btn,
        .ldb-notion-header-btn,
        .gclip-panel-header .close-btn {
            width: 30px; height: 30px; min-width: 30px; min-height: 30px;
            border-radius: var(--ldb-ui-radius-xs); border: 1px solid transparent; background: transparent;
            transition: background var(--ldb-ui-duration-fast) var(--ldb-ui-ease-out), border-color var(--ldb-ui-duration-fast) var(--ldb-ui-ease-out), color var(--ldb-ui-duration-fast) var(--ldb-ui-ease-out);
            color: var(--ldb-ui-muted); cursor: pointer; user-select: none;
            display: inline-flex; align-items: center; justify-content: center; padding: 0; line-height: 1;
        }
        .ldb-theme-btn:hover,
        .ldb-font-btn:hover,
        .ldb-header-btn:hover,
        .ldb-notion-header-btn:hover,
        .gclip-panel-header .close-btn:hover {
            background: var(--ldb-ui-surface-3); border-color: var(--ldb-ui-border); color: var(--ldb-ui-text);
        }

        .ldb-btn,
        .gclip-btn {
            display: inline-flex; align-items: center; justify-content: center; gap: 6px;
            border: 1px solid transparent; background: var(--ldb-ui-btn-bg); color: var(--ldb-ui-btn-text);
            border-radius: var(--ldb-ui-radius-sm); padding: 8px 13px; font-size: var(--ldb-ui-font-size-md);
            line-height: 1.35; cursor: pointer; user-select: none; font-weight: 600; box-shadow: var(--ldb-ui-shadow-xs);
            transition: background var(--ldb-ui-duration-fast) var(--ldb-ui-ease-out), border-color var(--ldb-ui-duration-fast) var(--ldb-ui-ease-out), transform var(--ldb-ui-duration-instant) var(--ldb-ui-ease-out), box-shadow var(--ldb-ui-duration-fast) var(--ldb-ui-ease-out);
        }
        .ldb-btn:not(:disabled):hover,
        .gclip-btn:not(:disabled):hover {
            background: var(--ldb-ui-btn-bg-hover); box-shadow: 0 2px 8px var(--ldb-ui-accent-alpha-22);
        }

        .ldb-btn:not(:disabled):active,
        .gclip-btn:not(:disabled):active {
            transform: scale(0.98);
        }

        .ldb-btn:disabled,
        .gclip-btn:disabled {
            opacity: var(--ldb-ui-disabled-opacity);
            cursor: var(--ldb-ui-disabled-cursor);
            box-shadow: none;
        }

        .ldb-btn-secondary,
        .gclip-btn-secondary {
            border: 1px solid var(--ldb-ui-border);
            background: var(--ldb-ui-surface-2);
            color: var(--ldb-ui-text);
            font-weight: 550;
            box-shadow: none;
        }

        .ldb-btn-secondary:not(:disabled):hover,
        .gclip-btn-secondary:not(:disabled):hover {
            background: var(--ldb-ui-surface-3);
            border-color: color-mix(in srgb, rgb(var(--ldb-ui-neutral-overlay)), transparent 65%);
            box-shadow: none;
        }

        .ldb-btn-secondary:not(:disabled):active,
        .gclip-btn-secondary:not(:disabled):active {
            background: color-mix(in srgb, rgb(var(--ldb-ui-neutral-overlay)), transparent 82%);
            transform: scale(0.98);
        }

        .ldb-btn-warning {
            border: 1px solid transparent;
            background: var(--ldb-ui-warning-btn);
            color: var(--ldb-ui-on-warning);
        }

        .ldb-btn-warning:not(:disabled):hover {
            background: var(--ldb-ui-warning-btn-2);
            box-shadow: none;
        }

        .ldb-btn-danger {
            border: 1px solid transparent;
            background: var(--ldb-ui-danger-btn);
            color: var(--ldb-ui-on-danger);
        }

        .ldb-btn-danger:not(:disabled):hover {
            background: var(--ldb-ui-danger-btn-2);
            box-shadow: none;
        }

        .ldb-section-title {
            display: inline-flex;
            align-items: center;
            gap: 6px;
            font-size: var(--ldb-ui-font-size-md);
            font-weight: 650;
            letter-spacing: -0.01em;
            margin-bottom: 10px;
            color: var(--ldb-ui-text);
        }

        .ldb-flex-1 { flex: 1; }
        .ldb-mt-8 { margin-top: 8px; }
        .ldb-mt-12 { margin-top: 12px; }
        .ldb-mb-8 { margin-bottom: 8px; }
        .ldb-flex-gap { display: flex; gap: 8px; }
        .ldb-nowrap-badge { padding: 6px 10px; white-space: nowrap; }
        .ldb-hint { font-size: calc(13.5px * var(--ldb-ui-font-scale, 1)); color: var(--ldb-ui-muted); line-height: 1.5; }
        .ldb-section-divider { margin-top: 12px; padding-top: 12px; border-top: 1px solid var(--ldb-ui-border); }
        .ldb-flex-center-gap { display: flex; align-items: center; gap: 8px; }
        .ldb-inline-row { display: flex; align-items: center; gap: 8px; margin-bottom: 8px; }
        .ldb-setting-row { margin-bottom: 8px; }
        .ldb-setting-row label { font-size: var(--ldb-ui-font-size-sm); color: var(--ldb-ui-text); }
        .ldb-check-label { display: flex; align-items: center; gap: 6px; cursor: pointer; font-size: var(--ldb-ui-font-size-sm); color: var(--ldb-ui-text); }
        .ldb-checkbox-group { display: flex; flex-wrap: wrap; gap: 12px; align-items: center; }
        .ldb-checkbox-item { display: inline-flex; align-items: center; gap: 6px; cursor: pointer; font-size: var(--ldb-ui-font-size-sm); color: var(--ldb-ui-text); }
        .ldb-sub-group { padding: 10px; border-radius: var(--ldb-ui-radius-sm); border: 1px solid var(--ldb-ui-border); background: var(--ldb-ui-surface-2); margin-bottom: 10px; }
        .ldb-sub-group-title { font-size: calc(13.5px * var(--ldb-ui-font-scale, 1)); font-weight: 650; color: var(--ldb-ui-text); opacity: 0.88; letter-spacing: 0.01em; margin-bottom: 8px; }

        .ldb-section {
            padding: 10px 0;
        }

        .ldb-body,
        .ldb-notion-body,
        .gclip-panel-body {
            padding: 14px;
        }

        .ldb-input-group,
        .gclip-field,
        .ldb-form-group {
            margin-bottom: 12px;
        }

        .ldb-label,
        .gclip-field label,
        .ldb-form-group label {
            display: block;
            margin-bottom: 6px;
            font-size: var(--ldb-ui-font-size-sm);
            font-weight: 600;
            color: var(--ldb-ui-muted);
        }

        .ldb-input,
        .ldb-select {
            width: 100%;
        }

        .ldb-tip {
            margin-top: 6px;
            font-size: calc(13px * var(--ldb-ui-font-scale, 1));
            line-height: 1.55;
            color: var(--ldb-ui-muted);
        }

        .ldb-tip code {
            font-family: var(--ldb-ui-font-mono); font-size: var(--ldb-ui-font-size-xs); padding: 1px 5px;
            border-radius: 4px; background: var(--ldb-ui-surface-3); word-break: break-all;
        }
        .ldb-help-details { margin-top: 6px; }
        .ldb-help-details > summary {
            font-size: calc(13px * var(--ldb-ui-font-scale, 1)); color: var(--ldb-ui-muted); cursor: pointer; user-select: none;
            padding: 4px 0; list-style-position: inside;
        }
        .ldb-help-details > summary:hover { color: var(--ldb-ui-text); }
        .ldb-help-details[open] > .ldb-tip {
            margin-top: 6px; padding: 8px 10px; border-radius: var(--ldb-ui-radius-xs);
            border: 1px solid var(--ldb-ui-border); background: var(--ldb-ui-surface-2);
        }

        .ldb-divider {
            height: 1px;
            background: var(--ldb-ui-border);
            margin: 12px 0;
        }

        .ldb-status {
            display: flex;
            align-items: flex-start;
            justify-content: space-between;
            gap: 10px;
            padding: 9px 12px;
            border-radius: var(--ldb-ui-radius-sm);
            border: 1px solid var(--ldb-ui-border);
            background: var(--ldb-ui-surface-2);
            color: var(--ldb-ui-text);
            font-size: var(--ldb-ui-font-size-sm);
            line-height: 1.5;
            margin-top: 8px;
        }

        .ldb-status.success {
            border-color: var(--ldb-ui-success-alpha-35);
            background: var(--ldb-ui-success-alpha-12);
        }
        .ldb-status.error {
            border-color: var(--ldb-ui-danger-alpha-35);
            background: var(--ldb-ui-danger-alpha-12b);
        }
        .ldb-status.warning {
            border-color: var(--ldb-ui-warning-alpha-40);
            background: var(--ldb-ui-warning-alpha-12);
        }
        .ldb-status.info {
            border-color: var(--ldb-ui-accent-alpha-30);
            background: var(--ldb-ui-accent-alpha-10);
        }

        /* 就地状态文本 */
        .ldb-status-text {
            font-weight: 500;
        }
        .ldb-status-text--danger { color: var(--ldb-ui-danger); }
        .ldb-status-text--success { color: var(--ldb-ui-success); }
        .ldb-status-text--warning { color: var(--ldb-ui-warning); }
        .ldb-status-text--accent { color: var(--ldb-ui-accent); }
        .ldb-status-text--muted { color: var(--ldb-ui-muted); }

        .ldb-status-close {
            width: 24px;
            height: 24px;
            border-radius: var(--ldb-ui-radius-xs);
            border: 1px solid transparent;
            background: transparent;
            color: var(--ldb-ui-muted);
            cursor: pointer;
            flex: 0 0 auto;
            display: inline-flex;
            align-items: center;
            justify-content: center;
            line-height: 1;
            transition: background var(--ldb-ui-duration-fast) var(--ldb-ui-ease-out), color var(--ldb-ui-duration-fast) var(--ldb-ui-ease-out);
        }

        .ldb-status-close:hover {
            background: var(--ldb-ui-surface-3);
            color: var(--ldb-ui-text);
        }

        @media (pointer: coarse) {
            .ldb-panel .ldb-theme-btn,
            .ldb-notion-panel .ldb-theme-btn,
            .ldb-font-btn,
            .ldb-header-btn,
            .ldb-notion-header-btn,
            .gclip-panel-header .close-btn,
            .ldb-status-close {
                width: 40px;
                height: 40px;
                min-width: 40px;
                min-height: 40px;
            }
        }

        @media (prefers-reduced-motion: reduce) {
            .ldb-panel,
            .ldb-notion-panel,
            .gclip-panel,
            .ldb-undo-toast,
            .ldb-confirm-overlay,
            .ldb-confirm-dialog,
            .ldb-panel *,
            .ldb-notion-panel *,
            .gclip-panel *,
            .ldb-notion-float-btn,
            .ldb-mini-btn,
            .gclip-float-btn,
            .ldb-spin,
            .ldb-arrow,
            .ldb-btn,
            .ldb-btn-secondary,
            .ldb-btn-warning,
            .ldb-btn-danger,
            .gclip-btn,
            .gclip-btn-secondary,
            .ldb-chat-chip,
            .ldb-source-option,
            .ldb-tab,
            .ldb-toggle-slider,
            .ldb-toggle-slider::before,
            .ldb-progress-fill,
            .ldb-status,
            .ldb-status-close,
            .ldb-typing-dots,
            .ldb-typing-dots span {
                transition: none !important;
                animation: none !important;
                scroll-behavior: auto !important;
            }
        }

        @keyframes ldb-modal-in {
            from { opacity: 0; transform: translateY(6px) scale(0.98); }
            to { opacity: 1; transform: translateY(0) scale(1); }
        }

        /* ConfirmationDialog 全屏遮罩 + 居中卡片 */
        .ldb-confirm-overlay {
            position: fixed;
            inset: 0;
            z-index: var(--ldb-ui-z-index-panel-top);
            display: flex;
            align-items: center;
            justify-content: center;
            background: var(--ldb-ui-backdrop-strong);
            backdrop-filter: blur(4px);
        }
        .ldb-confirm-dialog {
            position: relative; background: var(--ldb-ui-surface); color: var(--ldb-ui-text);
            border: 1px solid var(--ldb-ui-border); border-radius: var(--ldb-ui-radius);
            box-shadow: var(--ldb-ui-shadow); max-width: clamp(420px, calc(480px * var(--ldb-ui-font-scale, 1)), calc(100vw - 48px)); width: calc(100vw - 48px);
            max-height: 80vh; overflow-y: auto; overflow-x: hidden; padding: 18px 20px 20px;
            box-sizing: border-box; animation: ldb-modal-in var(--ldb-ui-duration-normal) var(--ldb-ui-ease-out);
        }
        .ldb-confirm-header {
            display: flex;
            align-items: center;
            gap: 10px;
            margin-bottom: 10px;
        }
        .ldb-confirm-icon {
            width: 30px;
            height: 30px;
            border-radius: var(--ldb-ui-radius-sm);
            background: var(--ldb-ui-warning-alpha-12);
            color: var(--ldb-ui-warning);
            display: inline-flex;
            align-items: center;
            justify-content: center;
            flex-shrink: 0;
        }
        .ldb-confirm-title {
            font-weight: 650;
            font-size: var(--ldb-ui-font-size-lg);
            letter-spacing: -0.01em;
        }
        .ldb-confirm-body {
            margin-bottom: 16px;
            font-size: var(--ldb-ui-font-size-md);
            color: var(--ldb-ui-muted);
        }
        .ldb-confirm-message {
            margin: 0 0 8px;
            line-height: 1.55;
            color: var(--ldb-ui-text);
        }
        .ldb-confirm-item {
            margin: 6px 0 0;
            padding: 8px 10px;
            border-radius: var(--ldb-ui-radius-xs);
            border: 1px solid var(--ldb-ui-border);
            background: var(--ldb-ui-surface-2);
            font-size: var(--ldb-ui-font-size-sm);
            color: var(--ldb-ui-muted);
        }
        .ldb-confirm-item-name {
            color: var(--ldb-ui-text);
            word-break: break-all;
        }
        .ldb-confirm-hint {
            font-size: var(--ldb-ui-font-size-xs);
            color: var(--ldb-ui-muted);
            margin-top: 5px;
        }
        .ldb-confirm-input-group {
            margin-top: 10px;
        }
        .ldb-confirm-input-group label {
            display: block;
            margin-bottom: 5px;
            font-size: var(--ldb-ui-font-size-sm);
            font-weight: 600;
            color: var(--ldb-ui-text);
        }
        .ldb-confirm-input {
            width: 100%;
            box-sizing: border-box;
            padding: 7px 10px;
            border: 1px solid var(--ldb-ui-border);
            border-radius: var(--ldb-ui-radius-sm);
            background: var(--ldb-ui-surface-2);
            color: var(--ldb-ui-text);
        }
        .ldb-confirm-footer { display: flex; align-items: center; justify-content: flex-end; gap: 8px; }
        .ldb-confirm-countdown-bar {
            position: absolute; left: 0; right: 0; bottom: 0; height: 3px;
            background: var(--ldb-ui-border); overflow: hidden;
        }
        .ldb-confirm-countdown-fill { width: 100%; height: 100%; background: var(--ldb-ui-danger-btn); transition: width 1s linear; }
        .ldb-confirm-dialog .ldb-btn {
            padding: 7px 15px; border-radius: var(--ldb-ui-radius-sm);
            border: 1px solid var(--ldb-ui-border); cursor: pointer; font-size: var(--ldb-ui-font-size-sm); box-shadow: none;
        }
        .ldb-confirm-dialog .ldb-btn-secondary { background: var(--ldb-ui-surface-2); color: var(--ldb-ui-text); }
        .ldb-confirm-dialog .ldb-btn-secondary:hover { background: var(--ldb-ui-surface-3); }
        .ldb-confirm-dialog .ldb-btn-danger { background: var(--ldb-ui-danger-btn); color: var(--ldb-ui-on-danger); border-color: transparent; }
        .ldb-confirm-dialog .ldb-btn-danger:not(:disabled):hover { background: var(--ldb-ui-danger-btn-2); }
        .ldb-confirm-dialog .ldb-btn:disabled {
            background: var(--ldb-ui-surface-3); color: var(--ldb-ui-muted); border-color: var(--ldb-ui-border);
            opacity: 1; cursor: not-allowed;
        }
        .ldb-onboarding-card {
            margin: 0 0 12px;
            padding: 12px;
            border-radius: var(--ldb-ui-radius-md);
            border: 1px solid var(--ldb-ui-accent-alpha-28);
            background: var(--ldb-ui-accent-alpha-08);
            font-size: var(--ldb-ui-font-size-sm);
        }
        .ldb-onboarding-header {
            display: flex;
            justify-content: space-between;
            align-items: center;
            gap: 8px;
            margin-bottom: 8px;
            font-weight: 650;
            color: var(--ldb-ui-text);
        }
        .ldb-onboarding-step {
            display: flex;
            align-items: flex-start;
            gap: 8px;
            margin: 5px 0;
            line-height: 1.48;
            color: var(--ldb-ui-text);
        }
        .ldb-onboarding-step-badge {
            width: 20px;
            height: 20px;
            border-radius: var(--ldb-ui-radius-pill);
            border: 1px solid var(--ldb-ui-border);
            background: var(--ldb-ui-surface);
            color: var(--ldb-ui-muted);
            font-size: calc(12px * var(--ldb-ui-font-scale, 1));
            font-weight: 650;
            font-variant-numeric: tabular-nums;
            display: inline-flex;
            align-items: center;
            justify-content: center;
            flex-shrink: 0;
            margin-top: 1px;
        }
        .ldb-onboarding-step.done {
            color: var(--ldb-ui-success);
        }
        .ldb-onboarding-step.done .ldb-onboarding-step-badge {
            border-color: var(--ldb-ui-success-alpha-35);
            background: var(--ldb-ui-success-alpha-12);
            color: var(--ldb-ui-success);
        }
        .ldb-chat-stop-btn {
            height: 38px;
            padding: 0 12px;
            border-radius: var(--ldb-ui-radius-sm);
            font-size: var(--ldb-ui-font-size-sm);
            white-space: nowrap;
        }
        .ldb-report-group {
            margin-bottom: 8px;
            padding: 8px 10px;
            border-radius: var(--ldb-ui-radius-sm);
            border: 1px solid var(--ldb-ui-border);
            background: var(--ldb-ui-surface-2);
        }
        .ldb-report-group-title {
            font-size: var(--ldb-ui-font-size-xs);
            font-weight: 650;
            margin-bottom: 5px;
            color: var(--ldb-ui-text);
        }
    `,

    getChatCSS: () => CHAT_CSS,
};

module.exports = { DesignSystem };
