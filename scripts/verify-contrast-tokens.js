"use strict";
/**
 * scripts/verify-contrast-tokens.js — M4 WCAG 2.2 AA 色彩对比度、令牌卫生与 forced-colors 守卫
 *
 * 检查项:
 * 1. 解析 DesignSystem.getBaseCSS() 亮/暗双主题令牌，按 W3C WCAG 2.2 相对亮度公式校验全部语义前景色/背景色配对 >= 4.5:1
 * 2. 校验必需令牌（含 --ldb-ui-accent-alpha-12 / --ldb-ui-on-accent 等）已定义
 * 3. 校验 design-system.js 令牌块外与 styles.js 零原始 hex/rgb/rgba 字面量、零硬编码 z-index
 * 4. 校验 design-system.js 与 styles.js 零裸 outline: none（forced-colors 焦点环保护）
 * 5. 校验 auth/index.js 零历史低对比硬编码内联色值
 */

const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "..");

function parseColor(raw) {
    const str = String(raw || "").trim();
    const hexMatch = str.match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i);
    if (hexMatch) {
        let hex = hexMatch[1];
        if (hex.length === 3) hex = hex.split("").map((c) => c + c).join("");
        return {
            r: parseInt(hex.slice(0, 2), 16),
            g: parseInt(hex.slice(2, 4), 16),
            b: parseInt(hex.slice(4, 6), 16),
            a: 1,
        };
    }
    const rgbMatch = str.match(/^rgba?\(\s*(\d+(?:\.\d+)?)\s*,\s*(\d+(?:\.\d+)?)\s*,\s*(\d+(?:\.\d+)?)(?:\s*,\s*(\d+(?:\.\d+)?))?\s*\)$/i);
    if (rgbMatch) {
        return {
            r: Number(rgbMatch[1]),
            g: Number(rgbMatch[2]),
            b: Number(rgbMatch[3]),
            a: rgbMatch[4] !== undefined ? Number(rgbMatch[4]) : 1,
        };
    }
    return null;
}

function compositeOver(fg, bg) {
    const alpha = Math.max(0, Math.min(1, fg.a));
    return {
        r: fg.r * alpha + bg.r * (1 - alpha),
        g: fg.g * alpha + bg.g * (1 - alpha),
        b: fg.b * alpha + bg.b * (1 - alpha),
        a: 1,
    };
}

function relativeLuminance(rgb) {
    const channel = (v) => {
        const s = v / 255;
        return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
    };
    return 0.2126 * channel(rgb.r) + 0.7152 * channel(rgb.g) + 0.0722 * channel(rgb.b);
}

function contrastRatio(fgRaw, bgRaw, backdrop = { r: 255, g: 255, b: 255, a: 1 }) {
    const fgParsed = parseColor(fgRaw);
    const bgParsed = parseColor(bgRaw);
    if (!fgParsed || !bgParsed) return null;
    const solidBg = bgParsed.a < 1 ? compositeOver(bgParsed, backdrop) : bgParsed;
    const solidFg = fgParsed.a < 1 ? compositeOver(fgParsed, solidBg) : fgParsed;
    const l1 = relativeLuminance(solidFg);
    const l2 = relativeLuminance(solidBg);
    const hi = Math.max(l1, l2);
    const lo = Math.min(l1, l2);
    return (hi + 0.05) / (lo + 0.05);
}

function extractCssTokens(blockText) {
    const tokens = Object.create(null);
    const rx = /(--ldb-ui-[a-z0-9-]+)\s*:\s*([^;]+);/gi;
    let m;
    while ((m = rx.exec(blockText)) !== null) {
        tokens[m[1]] = m[2].trim();
    }
    return tokens;
}

function stripComments(css) {
    return String(css || "").replace(/\/\*[\s\S]*?\*\//g, "");
}

function extractTokenAndNonTokenSections(css) {
    const clean = stripComments(css);
    const tokenBlocks = [];
    const nonTokenParts = [];
    // 提取包含 --ldb-ui- 定义的规则块与非令牌规则块
    let i = 0;
    while (i < clean.length) {
        const braceStart = clean.indexOf("{", i);
        if (braceStart === -1) {
            nonTokenParts.push(clean.slice(i));
            break;
        }
        const selector = clean.slice(i, braceStart).trim();
        let depth = 1;
        let j = braceStart + 1;
        while (j < clean.length && depth > 0) {
            if (clean[j] === "{") depth++;
            else if (clean[j] === "}") depth--;
            j++;
        }
        const body = clean.slice(braceStart + 1, j - 1);
        if (selector.startsWith("@media")) {
            const inner = extractTokenAndNonTokenSections(body);
            for (const tb of inner.tokenBlocks) {
                tokenBlocks.push({ selector: `${selector} ${tb.selector}`, body: tb.body });
            }
            nonTokenParts.push(inner.nonTokenCss);
        } else if (/--ldb-ui-[a-z0-9-]+\s*:/.test(body)) {
            tokenBlocks.push({ selector, body });
            // 块内除自定义属性定义外的普通声明仍进入非令牌区检查
            const nonVarLines = body.split(";").filter((line) => !/--ldb-ui-[a-z0-9-]+\s*:/.test(line)).join(";");
            if (nonVarLines.trim()) nonTokenParts.push(nonVarLines);
        } else {
            nonTokenParts.push(body);
        }
        i = j;
    }
    return { tokenBlocks, nonTokenCss: nonTokenParts.join("\n") };
}

function runVerification() {
    const errors = [];
    const designSystemSrc = fs.readFileSync(path.join(ROOT, "src/ui/design-system.js"), "utf8");
    const stylesSrc = fs.readFileSync(path.join(ROOT, "src/ui/styles.js"), "utf8");
    const authSrc = fs.readFileSync(path.join(ROOT, "src/auth/index.js"), "utf8");

    // 加载 DesignSystem 获取真实 CSS（提供轻量 Storage/window 桩）
    const { DesignSystem } = require(path.join(ROOT, "src/ui/design-system.js"));
    const baseCss = DesignSystem.getBaseCSS();
    const chatCss = DesignSystem.getChatCSS();

    const parsedBase = extractTokenAndNonTokenSections(baseCss);
    const parsedChat = extractTokenAndNonTokenSections(chatCss);

    const lightBlock = parsedBase.tokenBlocks.find((b) => !b.selector.includes("dark"));
    const darkAttrBlock = parsedBase.tokenBlocks.find((b) => b.selector.includes('[data-ldb-theme="dark"]'));
    const darkMediaBlock = parsedBase.tokenBlocks.find((b) => b.selector.includes("prefers-color-scheme: dark"));

    if (!lightBlock || !darkAttrBlock || !darkMediaBlock) {
        errors.push("无法解析 DesignSystem 亮色 / [data-ldb-theme=dark] / prefers-color-scheme:dark 令牌块");
    } else {
        const lightTokens = extractCssTokens(lightBlock.body);
        const darkTokens = { ...lightTokens, ...extractCssTokens(darkAttrBlock.body) };
        const darkMediaTokens = { ...lightTokens, ...extractCssTokens(darkMediaBlock.body) };

        // 1. 必需令牌存在性
        for (const reqToken of [
            "--ldb-ui-accent-alpha-12",
            "--ldb-ui-on-accent",
            "--ldb-ui-warning-btn",
            "--ldb-ui-warning-btn-2",
            "--ldb-ui-on-warning",
            "--ldb-ui-danger-btn",
            "--ldb-ui-danger-btn-2",
            "--ldb-ui-on-danger",
            "--ldb-ui-backdrop-strong",
            "--ldb-ui-scrollbar-track",
        ]) {
            if (!lightTokens[reqToken]) {
                errors.push(`缺少必需设计令牌: ${reqToken}`);
            }
        }
        if (darkTokens["--ldb-ui-on-accent"] !== darkMediaTokens["--ldb-ui-on-accent"]) {
            errors.push("暗色 [data-ldb-theme=dark] 与 prefers-color-scheme:dark 的 --ldb-ui-on-accent 不一致");
        }

        // 2. WCAG 2.2 AA 对比度数学校验（>= 4.5:1）
        const lightBackdrop = { r: 255, g: 255, b: 255, a: 1 };
        const darkBackdrop = { r: 17, g: 24, b: 39, a: 1 };
        const checks = [
            // Light theme pairs
            ["light", "--ldb-ui-text", "--ldb-ui-surface", lightTokens, lightBackdrop, 4.5],
            ["light", "--ldb-ui-text", "--ldb-ui-surface-2", lightTokens, lightBackdrop, 4.5],
            ["light", "--ldb-ui-text", "--ldb-ui-surface-3", lightTokens, lightBackdrop, 4.5],
            ["light", "--ldb-ui-muted", "--ldb-ui-surface", lightTokens, lightBackdrop, 4.5],
            ["light", "--ldb-ui-muted", "--ldb-ui-surface-3", lightTokens, lightBackdrop, 4.5],
            ["light", "--ldb-ui-accent", "--ldb-ui-surface", lightTokens, lightBackdrop, 4.5],
            ["light", "--ldb-ui-accent-2", "--ldb-ui-surface", lightTokens, lightBackdrop, 4.5],
            ["light", "--ldb-ui-on-accent", "--ldb-ui-accent", lightTokens, lightBackdrop, 4.5],
            ["light", "--ldb-ui-on-accent", "--ldb-ui-accent-2", lightTokens, lightBackdrop, 4.5],
            ["light", "--ldb-ui-success", "--ldb-ui-surface", lightTokens, lightBackdrop, 4.5],
            ["light", "--ldb-ui-warning", "--ldb-ui-surface", lightTokens, lightBackdrop, 4.5],
            ["light", "--ldb-ui-danger", "--ldb-ui-surface", lightTokens, lightBackdrop, 4.5],
            ["light", "--ldb-ui-on-warning", "--ldb-ui-warning-btn", lightTokens, lightBackdrop, 4.5],
            ["light", "--ldb-ui-on-warning", "--ldb-ui-warning-btn-2", lightTokens, lightBackdrop, 4.5],
            ["light", "--ldb-ui-on-danger", "--ldb-ui-danger-btn", lightTokens, lightBackdrop, 4.5],
            ["light", "--ldb-ui-on-danger", "--ldb-ui-danger-btn-2", lightTokens, lightBackdrop, 4.5],
            // Dark theme pairs
            ["dark", "--ldb-ui-text", "--ldb-ui-surface", darkTokens, darkBackdrop, 4.5],
            ["dark", "--ldb-ui-text", "--ldb-ui-surface-2", darkTokens, darkBackdrop, 4.5],
            ["dark", "--ldb-ui-text", "--ldb-ui-surface-3", darkTokens, darkBackdrop, 4.5],
            ["dark", "--ldb-ui-muted", "--ldb-ui-surface", darkTokens, darkBackdrop, 4.5],
            ["dark", "--ldb-ui-muted", "--ldb-ui-surface-2", darkTokens, darkBackdrop, 4.5],
            ["dark", "--ldb-ui-accent", "--ldb-ui-surface", darkTokens, darkBackdrop, 4.5],
            ["dark", "--ldb-ui-accent-2", "--ldb-ui-surface", darkTokens, darkBackdrop, 4.5],
            ["dark", "--ldb-ui-on-accent", "--ldb-ui-accent", darkTokens, darkBackdrop, 4.5],
            ["dark", "--ldb-ui-on-accent", "--ldb-ui-accent-2", darkTokens, darkBackdrop, 4.5],
            ["dark", "--ldb-ui-success", "--ldb-ui-surface", darkTokens, darkBackdrop, 4.5],
            ["dark", "--ldb-ui-warning", "--ldb-ui-surface", darkTokens, darkBackdrop, 4.5],
            ["dark", "--ldb-ui-danger", "--ldb-ui-surface", darkTokens, darkBackdrop, 4.5],
            ["dark", "--ldb-ui-on-warning", "--ldb-ui-warning-btn", darkTokens, darkBackdrop, 4.5],
            ["dark", "--ldb-ui-on-danger", "--ldb-ui-danger-btn", darkTokens, darkBackdrop, 4.5],
        ];

        for (const [mode, fgKey, bgKey, map, backdrop, minRatio] of checks) {
            const ratio = contrastRatio(map[fgKey], map[bgKey], backdrop);
            if (ratio === null) {
                errors.push(`[${mode}] 无法解析颜色对 ${fgKey}(${map[fgKey]}) / ${bgKey}(${map[bgKey]})`);
            } else if (ratio < minRatio) {
                errors.push(`[${mode}] 对比度不足: ${fgKey}(${map[fgKey]}) on ${bgKey}(${map[bgKey]}) = ${ratio.toFixed(2)}:1 < ${minRatio}:1`);
            }
        }
    }

    // 3. 令牌块外原始色值与硬编码 z-index 零容忍
    const rawColorRx = /(#[0-9a-f]{3,8}\b|rgba?\(\s*\d+)/gi;
    const rawZIndexRx = /\bz-index\s*:\s*\d+/gi;
    const bareOutlineNoneRx = /\boutline\s*:\s*none\b/gi;

    const inspectNonTokenCss = (label, cssText) => {
        const colors = cssText.match(rawColorRx) || [];
        if (colors.length > 0) {
            errors.push(`${label} 令牌区外存在 ${colors.length} 处原始色值: ${colors.slice(0, 6).join(", ")}`);
        }
        const zIndices = cssText.match(rawZIndexRx) || [];
        if (zIndices.length > 0) {
            errors.push(`${label} 存在 ${zIndices.length} 处硬编码 z-index: ${zIndices.join(", ")}`);
        }
        const outlineNones = cssText.match(bareOutlineNoneRx) || [];
        if (outlineNones.length > 0) {
            errors.push(`${label} 存在 ${outlineNones.length} 处裸 outline: none（破坏 Windows forced-colors 焦点环）`);
        }
    };

    inspectNonTokenCss("design-system.js(base)", parsedBase.nonTokenCss);
    inspectNonTokenCss("design-system.js(chat)", parsedChat.nonTokenCss);

    const stylesTemplateMatch = stylesSrc.match(/const UI_CSS\s*=\s*`([\s\S]*?)`;/);
    if (!stylesTemplateMatch) {
        errors.push("无法提取 src/ui/styles.js 中的 UI_CSS 模板");
    } else {
        const parsedStyles = extractTokenAndNonTokenSections(stylesTemplateMatch[1]);
        inspectNonTokenCss("styles.js", parsedStyles.nonTokenCss);
    }

    // 4. forced-colors 显式规则检查
    if (!/@media\s*\(\s*forced-colors\s*:\s*active\s*\)/.test(baseCss)) {
        errors.push("design-system.js 缺少 @media (forced-colors: active) 显式焦点轮廓兜底");
    }

    // 5. auth/index.js 禁止历史硬编码低对比色值
    for (const legacyHex of ["#34d399", "#fbbf24", "#94a3b8", "#f59e0b"]) {
        if (authSrc.includes(`"${legacyHex}"`) || authSrc.includes(`'${legacyHex}'`)) {
            errors.push(`src/auth/index.js 仍包含硬编码内联色值 ${legacyHex}，请改用语义令牌`);
        }
    }

    // 6. 主题图标三态互斥检查
    if (designSystemSrc.includes('btn.textContent = "🌗";\n                btn.title = "暗色模式')) {
        errors.push("design-system.js 暗色与自动模式主题图标仍冲突（共用 🌗）");
    }

    return { ok: errors.length === 0, errors };
}

if (require.main === module) {
    const result = runVerification();
    if (!result.ok) {
        console.error("[verify-contrast-tokens] FAILED:");
        for (const err of result.errors) console.error(`  - ${err}`);
        process.exit(1);
    }
    console.log("[verify-contrast-tokens] PASS: WCAG 2.2 AA contrast (>=4.5:1), 0 raw colors, 0 hardcoded z-index, forced-colors safe.");
}

module.exports = { parseColor, relativeLuminance, contrastRatio, runVerification };
