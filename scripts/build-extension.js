"use strict";
/**
 * LD-Notion 构建脚本
 * 从油猴脚本生成 Chrome 扩展版本
 *
 * 用法: node scripts/build-extension.js
 */

const fs = require("fs");
const path = require("path");

const {
    BUILD_ANCHORS,
    GENERATED_SECTION_MARKERS,
    assertContains,
    extractUserscriptIifeBody,
    extractUserscriptVersion,
    findAnchoredRegion,
    patchBookmarkBridgeForExtension,
    validatePatchedBuildAssumptions,
} = require("./extension/userscript-patcher");
const {
    buildGmShim,
    buildContentScript,
} = require("./extension/content-runtime");
const {
    buildBackgroundScript,
    buildPopupHtml,
    buildPopupScript,
    generateIcon,
} = require("./extension/extension-surfaces");

const DEFAULT_MANIFEST_PROFILE = "bounded_hosts";

const MANIFEST_SHARED_DEFAULTS = Object.freeze({
    name: "LD-Notion — Notion AI 助手 & 多源收藏管理",
    description: "将 Linux.do、浏览器书签与 Notion 深度连接：AI 对话式助手、批量导出收藏、跨源智能搜索与推荐",
    permissions: Object.freeze([
        "storage",
        "bookmarks",
        "notifications",
        "activeTab",
        "scripting"
    ]),
    // M2: 收窄自动注入边界，仅核心支持站点在 document_start 注入；通用网页通过 activeTab + scripting 按需注入
    contentScriptMatches: Object.freeze([
        "https://linux.do/*",
        "https://*.linux.do/*",
        "https://www.notion.so/*",
        "https://notion.so/*",
        "https://*.notion.so/*",
        "https://smith-106.github.io/LD-Notion/*",
        "https://www.zhihu.com/*",
        "https://zhuanlan.zhihu.com/*"
    ]),
    contentScriptExcludeMatches: Object.freeze([
        "https://www.google.com/*",
        "https://www.google.com.hk/*",
        "https://www.baidu.com/*",
        "https://www.bing.com/*",
        "https://duckduckgo.com/*",
        "https://mail.google.com/*",
        "https://outlook.live.com/*",
        "*://localhost/*",
        "*://127.0.0.1/*"
    ]),
    action: Object.freeze({
        default_popup: "popup.html",
        default_title: "LD-Notion"
    }),
    backgroundServiceWorker: "background.js",
    icons: Object.freeze({
        48: "icon48.png",
        128: "icon128.png"
    }),
});

const BASE_HOST_PERMISSIONS = Object.freeze([
    "https://api.notion.com/*",
    "https://linux.do/*",
    "https://*.linux.do/*",
    "https://*.amazonaws.com/*",
    "https://s3.amazonaws.com/*",
    "https://api.openai.com/*",
    "https://api.anthropic.com/*",
    "https://generativelanguage.googleapis.com/*",
    "https://api.github.com/*",
    "https://zhihu.com/*",
    "https://*.zhihu.com/*",
    // M2: 补齐知乎图片 CDN 主机权限，修复扩展态知乎图片抓取被拒
    "https://*.zhimg.com/*",
    // v3.17: GitHub 收藏源已移除,github.com host 权限删除(Device Flow 下线);
    // api.github.com 保留, 仅供 UpdateChecker 自身更新检查。
    // Obsidian Local REST API(全盘审计修复): background 白名单允许 localhost/127.0.0.1
    // 但 manifest 缺 host_permissions → MV3 SW fetch 无授权, Obsidian 导出失败
    "http://127.0.0.1/*",
    "https://127.0.0.1/*",
    "http://localhost/*",
    "https://localhost/*",
]);

const OPTIONAL_HOST_PERMISSIONS = Object.freeze([
    "https://*/*",
]);

const MANIFEST_PROFILE_PRESETS = Object.freeze({
    default: Object.freeze({
        hostPermissions: BASE_HOST_PERMISSIONS,
    }),
    bounded_hosts: Object.freeze({
        hostPermissions: BASE_HOST_PERMISSIONS,
    }),
});

function resolveBuildPaths({ src, outDir } = {}) {
    // v3.14.6 (AUD-ARCH-07): 双形态同源 —— 扩展消费根 userscript 主体, sync/ 剪枝状态
    // 随 main.js 编译期字面量开关(默认 false)整体带入扩展, 无需二次取值; 显式取值点:
    // 启用多端同步时改 src/main.js 开关 → 重建 userscript → 本脚本自动继承。
    const resolvedSrc = src || process.env.LD_NOTION_BUILD_SRC || path.resolve(__dirname, "..", "LinuxDo-Bookmarks-to-Notion.user.js");
    const resolvedOutDir = outDir || process.env.LD_NOTION_BUILD_OUT_DIR || path.resolve(__dirname, "..", "chrome-extension-full");
    return {
        src: path.resolve(resolvedSrc),
        outDir: path.resolve(resolvedOutDir),
    };
}

function resolveManifestProfile(profileName) {
    const resolvedName = profileName || process.env.LD_NOTION_MANIFEST_PROFILE || DEFAULT_MANIFEST_PROFILE;
    const profile = MANIFEST_PROFILE_PRESETS[resolvedName];
    if (!profile) {
        throw new Error(`未知 manifest profile: ${resolvedName}`);
    }
    return {
        name: resolvedName,
        config: profile,
    };
}

function buildManifest({ version, profile } = {}) {
    const { config } = resolveManifestProfile(profile);
    return {
        manifest_version: 3,
        name: MANIFEST_SHARED_DEFAULTS.name,
        version: version || "0.0.0",
        description: MANIFEST_SHARED_DEFAULTS.description,
        permissions: [...MANIFEST_SHARED_DEFAULTS.permissions],
        host_permissions: [...config.hostPermissions],
        optional_host_permissions: [...OPTIONAL_HOST_PERMISSIONS],
        content_security_policy: {
            extension_pages: "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"
        },
        action: { ...MANIFEST_SHARED_DEFAULTS.action },
        background: {
            service_worker: MANIFEST_SHARED_DEFAULTS.backgroundServiceWorker
        },
        content_scripts: [
            {
                matches: [...MANIFEST_SHARED_DEFAULTS.contentScriptMatches],
                exclude_matches: [...MANIFEST_SHARED_DEFAULTS.contentScriptExcludeMatches],
                js: ["content.js"],
                run_at: "document_start"
            }
        ],
        icons: { ...MANIFEST_SHARED_DEFAULTS.icons }
    };
}

function buildExtension({ src, outDir, source, manifestProfile } = {}) {
    const paths = resolveBuildPaths({ src, outDir });
    const resolvedSource = typeof source === "string" ? source : fs.readFileSync(paths.src, "utf8");
    const iifeBody = extractUserscriptIifeBody(resolvedSource);
    const { code: patchedBody, patchedMethods } = patchBookmarkBridgeForExtension(iifeBody);
    validatePatchedBuildAssumptions({ source: resolvedSource, patchedBody });

    if (!fs.existsSync(paths.outDir)) {
        fs.mkdirSync(paths.outDir, { recursive: true });
    }

    const gmShim = buildGmShim(extractUserscriptVersion(resolvedSource));
    const contentScript = buildContentScript({ gmShim, patchedBody });

    const backgroundJs = buildBackgroundScript();
    const popupHtml = buildPopupHtml();
    const popupJs = buildPopupScript();
    const { name: manifestProfileName } = resolveManifestProfile(manifestProfile);
    const manifest = buildManifest({ version: extractUserscriptVersion(resolvedSource), profile: manifestProfileName });

    validatePatchedBuildAssumptions({ contentScript, backgroundScript: backgroundJs, popupHtml, popupScript: popupJs, manifest });

    fs.writeFileSync(path.join(paths.outDir, "content.js"), contentScript, "utf8");
    fs.writeFileSync(path.join(paths.outDir, "background.js"), backgroundJs, "utf8");
    fs.writeFileSync(path.join(paths.outDir, "popup.html"), popupHtml, "utf8");
    fs.writeFileSync(path.join(paths.outDir, "popup.js"), popupJs, "utf8");
    fs.writeFileSync(path.join(paths.outDir, "manifest.json"), JSON.stringify(manifest, null, 2), "utf8");

    console.log(`🔧 BookmarkBridge 扩展补丁已应用: ${patchedMethods.join(", ")}`);
    console.log("ℹ️  书签 API 已通过 BookmarkBridge 补丁 + manifest permissions 直接获取");

    ["icon48.png", "icon128.png"].forEach((iconName) => {
        const size = parseInt(iconName.match(/\d+/)[0], 10);
        const png = generateIcon(size);
        fs.writeFileSync(path.join(paths.outDir, iconName), png);
        console.log(`🎨 生成图标: ${iconName} (${png.length} bytes)`);
    });

    const contentSize = Buffer.byteLength(contentScript, "utf8");
    console.log("\n✅ Chrome 扩展构建完成");
    console.log(`   📁 输出目录: ${paths.outDir}`);
    console.log(`   📄 content.js: ${(contentSize / 1024).toFixed(1)} KB`);
    console.log("   📄 background.js: Service Worker (CORS 代理)");
    console.log("   📄 manifest.json: Manifest V3");
    console.log("\n   安装方式:");
    console.log("   1. 打开 chrome://extensions/");
    console.log("   2. 开启「开发者模式」");
    console.log("   3. 点击「加载已解压的扩展程序」");
    console.log(`   4. 选择 ${paths.outDir}`);

    return {
        outDir: paths.outDir,
        manifestProfile: manifestProfileName,
        patchedMethods,
        contentPath: path.join(paths.outDir, "content.js"),
        manifestPath: path.join(paths.outDir, "manifest.json"),
    };
}

module.exports = {
    BUILD_ANCHORS,
    DEFAULT_MANIFEST_PROFILE,
    GENERATED_SECTION_MARKERS,
    MANIFEST_PROFILE_PRESETS,
    assertContains,
    buildBackgroundScript,
    buildContentScript,
    buildExtension,
    buildGmShim,
    buildManifest,
    buildPopupHtml,
    buildPopupScript,
    extractUserscriptIifeBody,
    extractUserscriptVersion,
    findAnchoredRegion,
    patchBookmarkBridgeForExtension,
    resolveBuildPaths,
    resolveManifestProfile,
    validatePatchedBuildAssumptions,
};

if (require.main === module) {
    // 支持 --src 参数指定源文件路径
    const srcArg = process.argv.find((a, i) => i > 0 && process.argv[i - 1] === "--src");
    try {
        buildExtension({ src: srcArg || undefined });
    } catch (error) {
        console.error(`❌ ${error.message}`);
        process.exit(1);
    }
}
