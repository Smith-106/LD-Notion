"use strict";
/**
 * LD-Notion 构建脚本
 * 使用 esbuild 将模块化源码打包为单个 .user.js 文件
 *
 * 用法: node build.js
 */

const esbuild = require("esbuild");
const fs = require("fs");
const path = require("path");

const USERSCRIPT_HEADER = `// ==UserScript==
// @name         LD-Notion Hub — AI 多源知识中枢
// @namespace    https://linux.do/
// @version      3.20.0
// @description  将 Linux.do 与 Notion 深度连接：AI 对话式助手管理 Notion 工作区，批量导出帖子到 Notion / Obsidian，知乎内容导出，浏览器书签导入，精细筛选，AI 自动分类与批量打标签
// @author       基于 flobby 和 JackLiii 的作品改编
// @license      MIT
// @updateURL    https://github.com/Smith-106/LD-Notion/releases/latest/download/LinuxDo-Bookmarks-to-Notion.user.js
// @downloadURL  https://github.com/Smith-106/LD-Notion/releases/latest/download/LinuxDo-Bookmarks-to-Notion.user.js
// @match        https://linux.do/*
// @match        https://*.linux.do/*
// @match        https://www.notion.so/*
// @match        https://notion.so/*
// @match        https://*.notion.so/*
// @match        https://smith-106.github.io/LD-Notion/*
// @match        https://www.zhihu.com/*
// @match        https://zhuanlan.zhihu.com/*
// (audit) broad include catch-all removed; supported sites use explicit @match above.
// Subdomain matches aligned with SiteDetector (*.linux.do / *.notion.so).
// Generic sites: add Tampermonkey user @match as needed; extension injects on-demand via activeTab + scripting; @exclude retained as defense-in-depth.
// @exclude      https://www.google.com/*
// @exclude      https://www.google.com.hk/*
// @exclude      https://www.baidu.com/*
// @exclude      https://www.bing.com/*
// @exclude      https://duckduckgo.com/*
// @exclude      https://mail.google.com/*
// @exclude      https://outlook.live.com/*
// @exclude      *://localhost/*
// @exclude      *://localhost:*/*
// @exclude      *://127.0.0.1/*
// @exclude      *://127.0.0.1:*/*
// @grant        GM_setValue
// @grant        GM_getValue
// @grant        GM_deleteValue
// @grant        GM_xmlhttpRequest
// @grant        GM_notification
// @grant        GM_addValueChangeListener
// @connect      api.notion.com
// @connect      linux.do
// @connect      *.amazonaws.com
// @connect      s3.amazonaws.com
// @connect      api.openai.com
// @connect      api.anthropic.com
// @connect      generativelanguage.googleapis.com
// @connect      api.github.com
// v3.17: GitHub 收藏源已移除,github.com @connect 删除(Device Flow 下线);
// api.github.com 保留, 仅供 UpdateChecker 自身更新检查(releases/latest)。
// @connect      zhihu.com
// @connect      zhuanlan.zhihu.com
// v3.14.6 (AUD-ARCH-13): Obsidian 本地导出需 127.0.0.1/localhost —— 缺白名单时
// userscript 形态 Obsidian 请求被 TM 拒绝(扩展 manifest 已含, 不动)
// @connect      127.0.0.1
// @connect      localhost
// v3.14.10: document-start so OAuth ?code&state are snapshotted before Notion SPA
// history.replaceState strips them (document-idle + 1.5MB parse lost the race).
// @run-at       document-start
// ==/UserScript==
`;

// --minify 标志：发布版压缩输出（PERF-003）。
// 默认不压缩便于 userscript 审查和调试；CI/发布流程传 --minify 生成压缩版。
const MINIFY = process.argv.includes("--minify");

async function build() {
    const outDir = path.join(__dirname, "dist");
    if (!fs.existsSync(outDir)) {
        fs.mkdirSync(outDir, { recursive: true });
    }

    const tempFile = path.join(outDir, "_bundle.tmp.js");

    // 第一步：使用 esbuild 打包
    await esbuild.build({
        entryPoints: [path.join(__dirname, "src", "main.js")],
        bundle: true,
        outfile: tempFile,
        format: "iife",
        target: ["chrome80"],
        // --minify 压缩空白与语法但保留标识符，确保 userscript-patcher、verify:equivalence 与 surfaces 冒烟兼容
        minifyWhitespace: MINIFY,
        minifySyntax: MINIFY,
        minifyIdentifiers: false,
        legalComments: "inline",
        treeShaking: false,
        // node 内置模块仅测试环境 fallback 使用(浏览器端 subtle 恒可用, 该分支永不执行),
        // external 保留 require("crypto") 字面量, 避免打包解析失败。
        external: ["crypto"],
        logLevel: "info",
    });

    // 第二步：读取打包结果
    let bundleContent = fs.readFileSync(tempFile, "utf8");

    // esbuild iife format 输出形如:
    //   "use strict";
    //   (() => {
    //     var __getOwnPropNames = ...
    //     ...code...
    //     main();
    //   })();
    //
    // 我们需要将其转换为与原始文件相同的格式:
    //   (function () {
    //       // [LD-NOTION-BUILD:USER_SCRIPT_BODY_START]
    //       "use strict";
    //       ...code...
    //       // [LD-NOTION-BUILD:USER_SCRIPT_BODY_END]
    //   })();

    // 移除 esbuild 在 IIFE 之前添加的 "use strict";（兼容普通与 --minify 压缩输出）
    const strictPrefixRe = /^"use strict";\r?\n?/;
    if (!strictPrefixRe.test(bundleContent)) {
        throw new Error("esbuild 输出缺少预期的 \"use strict\"; 前缀");
    }
    bundleContent = bundleContent.replace(strictPrefixRe, "");

    // 替换 esbuild 的箭头函数 IIFE 为传统 function IIFE（兼容 --minify 压缩形态）
    const iifeStartRe = /^\(\(\)\s*=>\s*\{\r?\n?/;
    const iifeEndRe = /\r?\n?\}\)\(\);\s*$/;
    if (!iifeStartRe.test(bundleContent) || !iifeEndRe.test(bundleContent)) {
        throw new Error("esbuild 输出不符合预期的箭头函数 IIFE 包装形态");
    }
    bundleContent = bundleContent.replace(
        iifeStartRe,
        "(function () {\n    // [LD-NOTION-BUILD:USER_SCRIPT_BODY_START]\n    \"use strict\";\n"
    );
    bundleContent = bundleContent.replace(
        iifeEndRe,
        "\n    // [LD-NOTION-BUILD:USER_SCRIPT_BODY_END]\n})();\n"
    );

    // 将法律注释形式的 BUILD 标记转换回标准单行锚点注释（兼容普通与 --minify 压缩输出，不受压缩器标识符重命名影响）
    const bridgeStartRe = /\/\*!\s*\[LD-NOTION-BUILD:BOOKMARK_BRIDGE_START\]\s*\*\//g;
    const bridgeEndRe = /\/\*!\s*\[LD-NOTION-BUILD:BOOKMARK_BRIDGE_END\]\s*\*\//g;
    if (!bridgeStartRe.test(bundleContent) || !bridgeEndRe.test(bundleContent)) {
        throw new Error("esbuild 输出缺少 BookmarkBridge 构建锚点占位符");
    }
    bundleContent = bundleContent.replace(bridgeStartRe, "\n// [LD-NOTION-BUILD:BOOKMARK_BRIDGE_START]\n");
    bundleContent = bundleContent.replace(bridgeEndRe, "\n// [LD-NOTION-BUILD:BOOKMARK_BRIDGE_END]\n");

    // 第三步：拼接 userscript 头 + IIFE 主体
    const finalContent = USERSCRIPT_HEADER + "\n" + bundleContent;

    // 第四步：写入最终输出（dist + 根目录同步，避免根产物与 dist 漂移）
    const outfile = path.join(outDir, "LinuxDo-Bookmarks-to-Notion.user.js");
    const rootOutfile = path.join(__dirname, "LinuxDo-Bookmarks-to-Notion.user.js");
    fs.writeFileSync(outfile, finalContent, "utf8");
    fs.writeFileSync(rootOutfile, finalContent, "utf8");

    // 清理临时文件
    fs.unlinkSync(tempFile);

    console.log(`Build complete: ${outfile}`);
    console.log(`Also wrote root: ${rootOutfile}`);
    console.log(`Output size: ${(fs.statSync(outfile).size / 1024).toFixed(1)} KB`);
}

build().catch((err) => {
    console.error("Build failed:", err);
    process.exit(1);
});
