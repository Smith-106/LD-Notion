"use strict";

const { CONFIG, MSG, getFileCategory } = require("../config");
const { Utils } = require("../utils");
const { Storage, SyncState, DedupStore } = require("../storage");
const { CredentialVault, NotionOAuth, TargetState } = require("../auth");
const { NotionAPI, DOMToNotion, HTMLToMarkdown, ObsidianAPI, SiteDetector, EMOJI_MAP } = require("../api");
const { OperationGuard, UndoManager, OperationLog } = require("../security");
const { UrlValidator } = require("../security/UrlValidator");
const { normalizeText, inferCategoryHeuristic, generateAICategory } = require("./text-classify");
const { ZhihuAPI, GenericExtractor } = require("../extract");
const { GuardedWrite } = require("../security/guarded-write");
const { SyncLock } = require("../sync-lock");

const GenericExporter = {
    resolveUnifiedSource: (meta = {}) => {
        const explicitSource = GenericExporter.normalizeSourceLabel(meta.source || "");
        if (explicitSource) return explicitSource;
        const siteDerived = GenericExporter.normalizeSourceLabel(meta.siteName || "");
        return siteDerived === "知乎" ? "知乎" : "通用页面";
    },

    normalizeSourceLabel: (value) => {
        const raw = normalizeText(String(value || "").trim(), 100);
        if (!raw) return "";
        const lower = raw.toLowerCase();
        if (lower.includes("zhihu") || raw.includes("知乎")) return "知乎";
        return raw;
    },

    normalizeSourceTypeLabel: (value, source = "") => {
        const raw = normalizeText(String(value || "").trim(), 40);
        if (!raw) {
            if (source === "知乎") return "网页";
            return "网页";
        }

        const lower = raw.toLowerCase();
        if (["answer", "回答"].includes(lower) || raw.includes("回答")) return "回答";
        if (["question", "问题", "问答"].includes(lower) || raw.includes("问题") || raw.includes("问答")) return "问题";
        if (["article", "column_article", "文章", "专栏文章"].includes(lower) || raw.includes("文章")) return "文章";
        if (["web", "webpage", "web page", "page", "网页"].includes(lower) || raw.includes("网页")) return "网页";
        return raw;
    },

    stripHtml: (html) => normalizeText(
        String(html || "")
            .replace(/<script[\s\S]*?<\/script>/gi, " ")
            .replace(/<style[\s\S]*?<\/style>/gi, " ")
            .replace(/<[^>]+>/g, " ")
            .replace(/\s+/g, " "),
        500
    ),

    extractSummaryText: (meta = {}) => {
        const chunks = [
            meta.description,
            meta.detail,
            meta.html,
            ...(Array.isArray(meta.answers) ? meta.answers.map((answer) => answer?.html || "") : []),
        ];

        for (const chunk of chunks) {
            const text = GenericExporter.stripHtml(chunk);
            if (text) return text;
        }
        return "";
    },

    inferTags: (meta = {}) => {
        const tags = [];
        const source = GenericExporter.normalizeSourceLabel(meta.source || meta.siteName || "");
        const sourceType = GenericExporter.normalizeSourceTypeLabel(meta.sourceType || "", source);

        try {
            const host = new URL(meta.url || "").hostname.replace(/^www\./, "");
            if (host) tags.push(host);
        } catch {
            // ignore invalid URL in tag inference
        }

        if (source) tags.push(source);
        if (sourceType) tags.push(sourceType);
        if (meta.siteName && meta.siteName !== source) {
            tags.push(normalizeText(meta.siteName, 60));
        }

        const uniq = [];
        for (const tag of tags) {
            const clean = normalizeText(tag, 80);
            if (!clean || uniq.includes(clean)) continue;
            uniq.push(clean);
            if (uniq.length >= 8) break;
        }
        return uniq;
    },

    enrichMeta: async (meta = {}, settings = {}) => {
        const source = GenericExporter.resolveUnifiedSource(meta);
        const siteName = normalizeText(meta.siteName || "", 100) || source;
        const sourceType = GenericExporter.normalizeSourceTypeLabel(meta.sourceType || "", source);
        const description = GenericExporter.extractSummaryText(meta);

        const enriched = {
            ...meta,
            title: normalizeText(meta.title || "无标题", 200) || "无标题",
            // Canonicalize clipper URL (strip hash + tracking query) so DedupStore / Notion 链接 share one key
            url: Utils.normalizeDedupUrl(String(meta.url || (typeof location !== "undefined" ? location.href : "") || "").trim()),
            author: normalizeText(meta.author || "", 100),
            publishDate: normalizeText(meta.publishDate || "", 40),
            siteName,
            source,
            sourceType,
            description,
        };

        const insight = {
            title: enriched.title,
            summary: enriched.description || "",
            siteName: enriched.siteName || enriched.source || "",
        };
        const bookmarkLike = {
            title: enriched.title,
            url: enriched.url,
            folderPath: `${enriched.source} ${enriched.sourceType}`.trim(),
        };

        let inferredCategory = inferCategoryHeuristic(
            bookmarkLike,
            insight,
            settings?.categories || []
        );
        const canUseAI = !!(
            settings?.aiApiKey
            && settings?.aiService
            && Array.isArray(settings?.categories)
            && settings.categories.length > 0
        );
        if (canUseAI) {
            const aiCategory = await generateAICategory(bookmarkLike, insight, settings);
            if (aiCategory) inferredCategory = aiCategory;
        }

        return {
            ...enriched,
            inferredCategory,
            inferredTags: GenericExporter.inferTags(enriched),
        };
    },

    // 链接属性安全校验 —— 仅 http(s) 公网(拒内网/169.254/非 http 协议)
    // 与 BookmarkExporter(hy3 LOW) 对称: exporter 写入侧统一防线
    _safeUrl: (url) => {
        const raw = String(url || "").trim();
        if (!raw) return null;
        const { UrlValidator } = require("../security/UrlValidator");
        return UrlValidator.validatePageExternalUrl(raw) ? raw.slice(0, 2000) : null;
    },

    // 构建通用网页的 Notion 属性
    buildProperties: (meta) => {
        const source = GenericExporter.resolveUnifiedSource(meta);
        const sourceType = GenericExporter.normalizeSourceTypeLabel(meta.sourceType || "", source);
        const props = {
            "标题": {
                title: [{ text: { content: meta.title || "无标题" } }]
            },
            "链接": {
                // U1(uibackend review): 仅 http(s) 公网才写入 url 属性; javascript:/data:/内网 置 null
                url: GenericExporter._safeUrl(meta.url)
            },
            "来源": {
                rich_text: [{ text: { content: source } }]
            },
            "来源类型": {
                rich_text: [{ text: { content: sourceType } }]
            },
            "作者": {
                rich_text: [{ text: { content: meta.author || "" } }]
            },
        };
        if (meta.publishDate) {
            props["发布日期"] = { date: { start: meta.publishDate } };
        }
        if (meta.description) {
            props["摘要"] = {
                rich_text: [{ text: { content: meta.description.substring(0, 2000) } }]
            };
        }
        if (meta.inferredCategory) {
            props["分类"] = {
                rich_text: [{ text: { content: normalizeText(meta.inferredCategory, 300) } }]
            };
        }
        const tags = Array.isArray(meta.inferredTags) ? meta.inferredTags : [];
        if (tags.length > 0) {
            props["标签"] = {
                multi_select: tags
                    .map((tag) => normalizeText(tag, 100))
                    .filter(Boolean)
                    .map((name) => ({ name }))
                    .slice(0, 8)
            };
        }
        return props;
    },

    // Clipper（知乎/通用页）去重：与 ZhihuAdapter/GenericAdapter.getDedupKey 同构。
    // 此前 GenericUI.doExport 成功后不 markSeen → 连点/重导出必建重复 Notion 页。
    resolveClipperDedup: (meta = {}) => {
        // P4 收敛(c08): 与 ZhihuAdapter/GenericAdapter.getDedupKey 同构 —— 必须过 normalizeDedupUrl,
        // 否则 hash/跟踪参数变体得到不同 dedupKey(与适配器路径不一致 → 重复建页)
        const url = Utils.normalizeDedupUrl(String(meta.url || (typeof location !== "undefined" ? location.href : "") || "").trim());
        const site = SiteDetector.detect();
        if (site === SiteDetector.SITES.ZHIHU || GenericExporter.resolveUnifiedSource(meta) === "知乎") {
            return { sourceType: "zhihu", dedupKey: url ? `zhihu:${url}` : "" };
        }
        return { sourceType: "generic", dedupKey: url ? `generic:${url}` : "" };
    },

    isClipperExported: (meta = {}) => {
        const { DedupStore } = require("../storage");
        const { sourceType, dedupKey } = GenericExporter.resolveClipperDedup(meta);
        if (!dedupKey) return false;
        return DedupStore.isDuplicate(sourceType, dedupKey);
    },

    // ISS-20260914-001: Clipper(知乎/通用页)远端对账 —— 远端「链接」索引是 ground truth。
    // 与 BookmarkExporter 同构,但 dedupKey 为 `zhihu:<normUrl>`/`generic:<normUrl>`
    // 形式(非裸 URL),故单独抽 URL 段与远端集合比对,不硬套 URL 索引模板。
    // 返回值三态:
    //   { remote: Set }            → 远端可达, exported 字段以远端为准(本地账本 hit 被覆盖)
    //   { remote: null, exported } → 远端不可达, 降级本地 DedupStore.isDuplicate(旧语义,防查询故障误放行)
    checkClipperRemote: async (apiKey, databaseId, meta = {}) => {
        const { sourceType, dedupKey } = GenericExporter.resolveClipperDedup(meta);
        if (!dedupKey || !apiKey || !databaseId) return { remote: null, exported: GenericExporter.isClipperExported(meta), dedupKey };
        // dedupKey = `zhihu:<normUrl>` —— 抽冒号后 URL 段,远端 norm 口径(trim+去尾斜杠)对齐。
        const urlPart = dedupKey.slice(dedupKey.indexOf(":") + 1);
        const normRemote = (u) => String(u || "").trim().replace(/\/+$/, "");
        const key = normRemote(urlPart);
        let remoteUrls = null;
        try {
            remoteUrls = await NotionAPI.collectDatabaseUrls(apiKey, databaseId, key ? { targetUrl: key } : undefined);
        } catch (_) { remoteUrls = null; }
        if (!remoteUrls) {
            // 远端不可达 → 降级本地账本(与 collectDatabaseUrls 失败路径一致的旧语义)
            return { remote: null, exported: GenericExporter.isClipperExported(meta), dedupKey };
        }
        // O(1) 优先命中已归一或单尾斜杠 URL，仅未命中时回退全集归一扫描
        const exported = key
            ? (remoteUrls.has(key) || remoteUrls.has(key + "/") || [...remoteUrls].some((u) => normRemote(u) === key))
            : false;
        return { remote: remoteUrls, exported, dedupKey };
    },

    markClipperExported: (meta = {}) => {
        const { DedupStore } = require("../storage");
        const { sourceType, dedupKey } = GenericExporter.resolveClipperDedup(meta);
        if (!dedupKey) return;
        DedupStore.markSeen(sourceType, dedupKey);
    },

    // 导出当前页面
    exportCurrentPage: async (settings) => {
        let meta, blocks;

        // 知乎页面使用专用提取器
        if (SiteDetector.detect() === SiteDetector.SITES.ZHIHU) {
            const content = ZhihuAPI.extractContent();
            if (content) {
                meta = {
                    title: content.title,
                    url: content.url,
                    source: "知乎",
                    siteName: "知乎",
                    sourceType: content.type === "answer"
                        ? "回答"
                        : (content.type === "question" ? "问题" : "文章"),
                    author: content.author,
                    description: GenericExporter.extractSummaryText(content),
                    detail: content.detail || "",
                    html: content.html || "",
                    answers: content.answers || [],
                };
                blocks = ZhihuAPI.htmlToBlocks(content.html || "");
                // 问题详情
                if (content.type === "question" && content.detail) {
                    const detailBlocks = ZhihuAPI.htmlToBlocks(content.detail);
                    if (detailBlocks.length > 0) {
                        blocks.push({
                            type: "callout",
                            callout: {
                                icon: { type: "emoji", emoji: "❓" },
                                rich_text: [{ type: "text", text: { content: "问题描述" } }],
                            },
                        });
                        blocks.push(...detailBlocks);
                    }
                }
                if (content.type === "question" && content.answers) {
                    for (const ans of content.answers) {
                        const ansBlocks = ZhihuAPI.htmlToBlocks(ans.html || "");
                        blocks.push({
                            type: "divider",
                            divider: {},
                        });
                        blocks.push({
                            type: "callout",
                            callout: {
                                icon: { type: "emoji", emoji: "👤" },
                                rich_text: [{ type: "text", text: { content: `${ans.author} · 👍 ${ans.voteCount}` } }],
                            },
                        });
                        blocks.push(...ansBlocks);
                    }
                }
            } else {
                // 降级到通用提取
                meta = GenericExtractor.extractMeta();
                const contentEl = GenericExtractor.extractContent();
                blocks = GenericExtractor.toNotionBlocks(contentEl, settings.imgMode || CONFIG.DEFAULTS.imgMode);
            }
        } else if (SiteDetector.detect() === SiteDetector.SITES.LINUX_DO) {
            // P4 收敛(c08): Discourse 主题 URL 为 /t/slug/12345 —— 旧正则取到 slug,
            // 后续 /t/{slug}/post_ids.json 等接口 404/非 JSON。
            // 取 /t/ 之后首个纯数字段(/t/12345、/t/slug/12345、/t/12345/7 均取主题 ID)。
            const pathSegments = window.location.pathname.split("/").filter(Boolean);
            const tIndex = pathSegments.indexOf("t");
            const numericTopicId = tIndex >= 0
                ? pathSegments.slice(tIndex + 1).find((seg) => /^\d+$/.test(seg))
                : null;
            const topicId = numericTopicId || window.location.pathname.match(/\/t\/([^/]+)/)?.[1] || "";
            if (topicId) {
                const { topic, posts } = await LinuxDoAPI.fetchAllPosts(topicId);
                const filteredPosts = Exporter.filterPosts(posts, topic, settings);
                meta = {
                    title: topic.title || "无标题",
                    url: topic.url || window.location.href,
                    source: "Linux.do",
                    siteName: "Linux.do",
                    sourceType: "帖子",
                    author: topic.opUsername || "",
                    description: topic.title || "",
                    detail: "",
                    html: "",
                    answers: filteredPosts.map((post) => ({
                        author: post.name || post.username || "匿名",
                        username: post.username || "",
                        html: post.cooked || "",
                        voteCount: post.like_count || 0,
                        postNumber: post.post_number || 0,
                        createdAt: post.created_at || "",
                    })),
                };
                blocks = Exporter.buildContentBlocks(filteredPosts, topic, settings);
            } else {
                meta = GenericExtractor.extractMeta();
                const contentEl = GenericExtractor.extractContent();
                blocks = GenericExtractor.toNotionBlocks(contentEl, settings.imgMode || CONFIG.DEFAULTS.imgMode);
            }
        } else {
            meta = GenericExtractor.extractMeta();
            const contentEl = GenericExtractor.extractContent();
            blocks = GenericExtractor.toNotionBlocks(contentEl, settings.imgMode || CONFIG.DEFAULTS.imgMode);
        }

        meta = await GenericExporter.enrichMeta(meta, settings);

        // 确保有内容
        if (!blocks || blocks.length === 0) {
            blocks = [{
                type: "paragraph",
                paragraph: { rich_text: [{ type: "text", text: { content: meta.url } }] },
            }];
        }

        // 添加来源信息头
        // P4 收敛(c08-glm): 截断上界按最终 content 计 —— 原 slice(0, 2000) 未扣 4 字符前缀,
        // 拼接后 2004 超 Notion rich_text 单文本 2000 上限 → 整页导出被 400 拒绝
        const sourcePrefix = "来源: ";
        blocks.unshift({
            type: "callout",
            callout: {
                icon: { type: "emoji", emoji: "🔗" },
                // P4 收敛(c08): 与属性侧同口径截断 —— 超 rich_text 2000 上限会让整页导出被 Notion 拒
                rich_text: [{
                    type: "text",
                    text: { content: `${sourcePrefix}${String(meta.url || "").trim().slice(0, 2000 - sourcePrefix.length)}` },
                }],
            },
        });

        // 处理图片上传（须先经 OperationGuard 权限前置校验，禁止只读模式先上传文件再拒绝建页）
        if (settings.imgMode === "upload") {
            if (!OperationGuard.canExecute("createDatabasePage")) {
                OperationGuard.auditDenied("createDatabasePage", {
                    itemName: meta.title,
                    trigger: "user_requested_write",
                    ...(settings.exportTargetType === CONFIG.EXPORT_TARGET_TYPES.PAGE
                        ? { pageId: settings.parentPageId }
                        : { databaseId: settings.databaseId }),
                }, {
                    phase: "precheck",
                    reason: "权限不足：当前权限级别不允许上传媒体并创建 Notion 页面（需标准及以上权限）",
                });
                throw new Error("权限不足：当前权限级别不允许上传媒体并创建 Notion 页面（需标准及以上权限）");
            }
            await Exporter.processImageUploads(blocks, settings.apiKey, null);
        }

        let page;
        if (settings.exportTargetType === CONFIG.EXPORT_TARGET_TYPES.PAGE) {
            page = await GuardedWrite._executeGuardedPageWrite("createDatabasePage",
                { id: settings.parentPageId, name: meta.title },
                () => NotionAPI.createChildPage(
                    settings.parentPageId,
                    meta.title,
                    blocks,
                    settings.apiKey
                ),
                settings,
                { itemName: meta.title, pageId: settings.parentPageId, actor: "user", source: "exporter", trigger: "export" }
            );
        } else {
            const properties = GenericExporter.buildProperties(meta);
            page = await GuardedWrite._executeGuardedDatabaseWrite("createDatabasePage",
                settings.databaseId,
                () => NotionAPI.createDatabasePage(
                    settings.databaseId,
                    properties,
                    blocks,
                    settings.apiKey
                ),
                settings,
                { itemName: meta.title, actor: "user", source: "exporter", trigger: "export" }
            );
        }

        return { page, meta };
    },

    // 自动设置通用数据库属性（统一委托 NotionAPI._ensureDatabaseProperties）
    setupDatabaseProperties: async (databaseId, apiKey) => {
        const requiredProperties = {
            "标题": { typeName: "title", schema: { title: {} } },
            "链接": { typeName: "url", schema: { url: {} } },
            "来源": { typeName: "rich_text", schema: { rich_text: {} } },
            "来源类型": { typeName: "rich_text", schema: { rich_text: {} } },
            "作者": { typeName: "rich_text", schema: { rich_text: {} } },
            "发布日期": { typeName: "date", schema: { date: {} } },
            "摘要": { typeName: "rich_text", schema: { rich_text: {} } },
            "分类": { typeName: "rich_text", schema: { rich_text: {} } },
            "标签": { typeName: "multi_select", schema: { multi_select: { options: [] } } },
        };
        return NotionAPI._ensureDatabaseProperties(databaseId, apiKey, requiredProperties, {
            guard: OperationGuard,
            source: "generic-export",
            alreadyConfiguredMessage: "属性已正确配置",
        });
    },
};

// ISS-20260723-010 W3 (ARCH-005): LinuxDoAPI 定义已迁回 extract 层（src/extract/LinuxDoAPI.js），
// 消除 adapter→export 逆向依赖。此处从 extract re-export 保持消费点契约不变（7 处
// require("../export") 取 LinuxDoAPI 零改动，符合 review spec「分层重构验证：源码分层
// 与 esbuild 工厂内联正交」——源码层 export 不再定义该对象，分层目标即达成）。
const { LinuxDoAPI } = require("../extract");

const Exporter = {

    // 筛选帖子
    filterPosts: (posts, topic, settings) => {
        const wantUsers = (settings.filterUsers || "").split(/[,;，；\s]+/).filter(Boolean).map(u => u.toLowerCase());
        const includeKws = (settings.filterInclude || "").split(/[,;，；\s]+/).filter(Boolean).map(k => k.toLowerCase());
        const excludeKws = (settings.filterExclude || "").split(/[,;，；\s]+/).filter(Boolean).map(k => k.toLowerCase());
        const minLen = settings.filterMinLen || 0;

        return posts.filter((post) => {
            const postNum = post.post_number;

            if (postNum < settings.rangeStart || postNum > settings.rangeEnd) return false;
            if (settings.onlyFirst && postNum !== 1) return false;
            if (settings.onlyOp && post.username !== topic.opUsername) return false;

            // 用户过滤
            if (wantUsers.length && !wantUsers.includes((post.username || "").toLowerCase())) return false;

            // 图片筛选
            if (settings.imgFilter === "only_img" && !(post.cooked || "").includes("<img")) return false;
            if (settings.imgFilter === "no_img" && (post.cooked || "").includes("<img")) return false;

            // 文本内容检查（关键词 + 最少字数）
            if (includeKws.length || excludeKws.length || minLen > 0) {
                const parser = new DOMParser();
                const doc = parser.parseFromString(post.cooked || "", "text/html");
                const plainText = (doc.body.textContent || "").trim();

                if (minLen > 0 && plainText.length < minLen) return false;
                if (includeKws.length && !includeKws.some(k => plainText.toLowerCase().includes(k))) return false;
                if (excludeKws.length && excludeKws.some(k => plainText.toLowerCase().includes(k))) return false;
            }

            return true;
        });
    },

    // 构建 Notion 页面属性
    buildProperties: (topic, bookmark) => {
        return {
            "标题": {
                title: [{ text: { content: topic.title || "无标题" } }]
            },
            "链接": {
                url: topic.url
            },
            "分类": {
                rich_text: [{ text: { content: topic.categoryName || topic.category || "" } }]
            },
            "标签": {
                multi_select: (topic.tags || []).map(tag => ({
                    name: typeof tag === 'string' ? tag : (tag.name || '')
                })).filter(t => t.name)
            },
            "作者": {
                rich_text: [{ text: { content: topic.opUsername || "" } }]
            },
            "收藏时间": bookmark?.created_at ? {
                date: { start: bookmark.created_at.split("T")[0] }
            } : undefined,
            "帖子数": {
                number: topic.postsCount || 0
            },
            "浏览数": {
                number: topic.views || 0
            },
            "点赞数": {
                number: topic.likeCount || 0
            },
        };
    },

    // 构建帖子内容 blocks
    buildContentBlocks: (posts, topic, settings) => {
        const blocks = [];

        // 添加帖子元数据 callout（类似 frontmatter）
        const metaLines = [
            { label: "原始链接", value: topic.url, link: true },
            { label: "主题 ID", value: String(topic.topicId || topic.topic_id || "") },
            { label: "楼主", value: `@${topic.opUsername || "未知"}` },
            { label: "分类", value: topic.categoryName || topic.category || "无" },
            { label: "标签", value: (topic.tags || []).join(", ") || "无" },
            { label: "导出时间", value: new Date().toLocaleString("zh-CN") },
            { label: "楼层数", value: String(posts.length) },
        ];
        const metaRichText = [];
        metaLines.forEach((line, i) => {
            if (i > 0) metaRichText.push({ type: "text", text: { content: "\n" } });
            metaRichText.push({ type: "text", text: { content: `${line.label}: ` }, annotations: { bold: true } });
            if (line.link && line.value) {
                metaRichText.push({ type: "text", text: { content: line.value, link: { url: line.value } } });
            } else {
                metaRichText.push({ type: "text", text: { content: line.value || "无" } });
            }
        });
        blocks.push({
            type: "callout",
            callout: {
                icon: { type: "emoji", emoji: "📋" },
                rich_text: metaRichText,
            },
        });

        // 处理每个楼层
        for (const post of posts) {
            const isOp = post.username === topic.opUsername;
            const dateStr = Utils.formatDate(post.created_at);
            const emoji = isOp ? "🏠" : "💬";

            let title = `#${post.post_number} ${post.name || post.username || "匿名"}`;
            if (isOp) title += " 楼主";
            if (dateStr) title += ` · ${dateStr}`;

            // 转换帖子内容
            const contentBlocks = DOMToNotion.cookedToBlocks(post.cooked, settings.imgMode);

            // 创建 callout 包裹
            const children = [];

            // 添加回复信息
            if (post.reply_to_post_number) {
                children.push({
                    type: "paragraph",
                    paragraph: {
                        rich_text: [{ type: "text", text: { content: `↩️ 回复 #${post.reply_to_post_number}楼` } }],
                    },
                });
            }

            children.push(...contentBlocks);

            // 跳过空楼层
            if (children.length === 0) {
                children.push({
                    type: "paragraph",
                    paragraph: {
                        rich_text: [{ type: "text", text: { content: "（内容为空或无法解析）" } }],
                    },
                });
            }

            // 拆分超过 100 个子 block 的内容
            const maxChildren = 100;
            for (let i = 0; i < children.length; i += maxChildren) {
                const chunk = children.slice(i, i + maxChildren);
                const isFirst = i === 0;
                const partNum = Math.floor(i / maxChildren) + 1;
                const totalParts = Math.ceil(children.length / maxChildren);

                blocks.push({
                    type: "callout",
                    callout: {
                        icon: { type: "emoji", emoji: isFirst ? emoji : "📎" },
                        rich_text: [{
                            type: "text",
                            text: {
                                content: isFirst ? title : `#${post.post_number}楼 续（${partNum}/${totalParts}）`
                            }
                        }],
                        children: chunk,
                    },
                });
            }
        }

        return blocks;
    },

    // 处理文件上传（图片、视频、音频、附件）
    // 支持 URL 去重 + 受控并发 + 递归子 block
    processImageUploads: async (blocks, apiKey, onProgress, _fileUrlCache) => {
        const fileUrlCache = _fileUrlCache || new Map();
        const pendingBlocks = [];

        // 收集所有待上传 block（递归）
        const collectPending = (items) => {
            for (const block of (items || [])) {
                if (block._needsUpload && block._originalUrl) {
                    pendingBlocks.push(block);
                }
                // 递归子容器
                const containers = Exporter._getChildContainers(block);
                for (const c of containers) {
                    collectPending(c.children);
                }
            }
        };
        collectPending(blocks);

        if (pendingBlocks.length === 0) return;

        // 收集去重后的唯一 URL
        const uniqueUrls = [...new Set(pendingBlocks.map(b => b._originalUrl))];
        let uploaded = 0;

        // 受控并发上传 (最多 3 个并行)
        const CONCURRENCY = 3;
        const uploadWithRetry = async (url) => {
            try {
                const result = await NotionAPI.uploadFileToNotion(url, apiKey);
                fileUrlCache.set(url, result);
            } catch (e) {
                // 三模型共识(c05_qwen:1): 认证终态(401/invalid token)不得走外链降级 —— 该 token
                // 下后续每个待传文件都注定 401, 继续批量只会重复无效请求并把"鉴权失效"伪装成
                // "外链回退成功"; 上抛给批次循环的 isAuthTerminalError fail-fast(与 AUD-ARCH-11 同口径)
                if (Exporter.isAuthTerminalError(e)) throw e;
                console.warn("[LD-Notion] 文件上传失败:", String(url || "").replace(/[?#].*$/, ""), e.message);
                // IMP-M01: 标记安全拦截（含 302 重定向 SSRF），回退阶段严禁降级写入 external.url
                fileUrlCache.set(url, e?.code === "SECURITY_URL_REJECTED" ? { blocked: true } : null);
            }
            uploaded++;
            if (onProgress) onProgress(uploaded, uniqueUrls.length);
        };

        for (let i = 0; i < uniqueUrls.length; i += CONCURRENCY) {
            const batch = uniqueUrls.slice(i, i + CONCURRENCY);
            let didNetworkWork = false;
            await Promise.all(batch.map(url => {
                if (fileUrlCache.has(url)) {
                    uploaded++;
                    if (onProgress) onProgress(uploaded, uniqueUrls.length);
                    return Promise.resolve();
                }
                didNetworkWork = true;
                return uploadWithRetry(url);
            }));
            // 仅当该批实际发生了网络上传时才 sleep（PERF-006）：
            // 全缓存命中时跳过 sleep，重新导出已缓存上传的帖子不再付 ceil(N/3)×300ms 延迟。
            if (didNetworkWork && i + CONCURRENCY < uniqueUrls.length) {
                await Utils.sleep(300);
            }
        }

        // 批量替换 block 引用
        const applyUploadedRefs = (items) => {
            for (const block of (items || [])) {
                if (block._needsUpload && block._originalUrl) {
                    const uploadResult = fileUrlCache.get(block._originalUrl);
                    // P4 收敛(c08): caption 必须在覆盖 block[blockKey] 之前捕获——覆盖后原属性已丢
                    const originalCaption = block._fileType === "file" ? block.file?.caption : null;
                    if (uploadResult?.fileId) {
                        const blockType = uploadResult.blockType || block._fileType || "image";
                        const blockKey = blockType === "image" ? "image" : blockType === "video" ? "video" : blockType === "audio" ? "audio" : "file";
                        block[blockKey] = { type: "file_upload", file_upload: { id: uploadResult.fileId } };
                        // 清理其他类型的 block 属性
                        ["image", "file", "video", "audio"].forEach(k => {
                            if (k !== blockKey) delete block[k];
                        });
                        if (blockKey === "file" && originalCaption) {
                            block[blockKey].caption = originalCaption;
                        }
                        block.type = blockKey;
                        block._uploaded = true;
                    } else if (uploadResult?.blocked || !UrlValidator.validatePageExternalUrl(String(block._originalUrl || "").trim())) {
                        // IMP-M01: SSRF/安全校验拦截的资源降级为纯文本占位段落，不把危险 URL 写入 external.url
                        ["image", "file", "video", "audio"].forEach((k) => delete block[k]);
                        block.type = "paragraph";
                        block.paragraph = {
                            rich_text: [{ type: "text", text: { content: "[外部资源已拦截：URL 未通过安全校验]" } }],
                        };
                    } else {
                        // 上传失败，回退到外链
                        const fallbackKey = block._fileType || "image";
                        const cleanPath = String(block._originalUrl || "").split(/[?#]/)[0];
                        const lastSeg = cleanPath.split("/").pop() || "";
                        const ext = lastSeg.includes(".") ? lastSeg.split(".").pop().toLowerCase() : "";
                        const category = ext ? getFileCategory(ext) : "";
                        const fallbackBlockKey = (fallbackKey === "video" || fallbackKey === "audio")
                            ? fallbackKey
                            : (category === "video" ? "video" : category === "audio" ? "audio" : (fallbackKey === "file" ? "file" : "image"));
                        block[fallbackBlockKey] = {
                            type: "external",
                            external: { url: block._originalUrl },
                        };
                        if (fallbackKey === "file" && originalCaption) {
                            block[fallbackBlockKey].caption = originalCaption;
                        }
                        ["image", "file", "video", "audio"].forEach(k => {
                            if (k !== fallbackBlockKey) delete block[k];
                        });
                        block.type = fallbackBlockKey;
                    }
                    delete block._needsUpload;
                    delete block._originalUrl;
                    delete block._uploaded;
                    delete block._fileType;
                    delete block._fileName;
                }
                // 递归子容器
                const containers = Exporter._getChildContainers(block);
                for (const c of containers) {
                    applyUploadedRefs(c.children);
                }
            }
        };
        applyUploadedRefs(blocks);
    },

    _getChildContainers: (block) => {
        const containers = [];
        if (block.callout?.children) containers.push(block.callout);
        if (block.quote?.children) containers.push(block.quote);
        if (block.synced_block?.children) containers.push(block.synced_block);
        if (block.column_list?.children) containers.push(block.column_list);
        // P4 收敛(c08): column 容器缺失 —— 列内块(图片/文件)既不收集上传也不做引用替换
        if (block.column?.children) containers.push(block.column);
        if (block.toggle?.children) containers.push(block.toggle);
        return containers;
    },

    // 导出单个帖子
    exportTopic: async (bookmark, settings, onProgress) => {
        const topicId = LinuxDoAPI.resolveTopicId(bookmark);
        if (!topicId) {
            throw new Error(`无法解析话题 ID(收藏项缺少 topic_id/bookmarkable_url): ${bookmark?.title || bookmark?.name || bookmark?.fancy_title || "未知标题"}`);
        }

        onProgress?.({ stage: "fetch", message: "获取帖子数据..." });

        // 获取帖子详情
        const { topic, posts } = await LinuxDoAPI.fetchAllPosts(topicId, (current, total) => {
            onProgress?.({ stage: "fetch", message: `获取楼层 ${current}/${total}` });
        });

        // 筛选帖子
        const filteredPosts = Exporter.filterPosts(posts, topic, settings);

        onProgress?.({ stage: "convert", message: "转换内容格式..." });

        // 构建内容
        const blocks = Exporter.buildContentBlocks(filteredPosts, topic, settings);

        // 处理图片上传（须先经 OperationGuard 权限前置校验，禁止只读模式先上传文件再拒绝建页）
        if (settings.imgMode === "upload") {
            if (!OperationGuard.canExecute("createDatabasePage")) {
                OperationGuard.auditDenied("createDatabasePage", {
                    itemName: topic.title,
                    trigger: "user_requested_write",
                    ...(settings.exportTargetType === CONFIG.EXPORT_TARGET_TYPES.PAGE
                        ? { pageId: settings.parentPageId }
                        : { databaseId: settings.databaseId }),
                }, {
                    phase: "precheck",
                    reason: "权限不足：当前权限级别不允许上传媒体并创建 Notion 页面（需标准及以上权限）",
                });
                throw new Error("权限不足：当前权限级别不允许上传媒体并创建 Notion 页面（需标准及以上权限）");
            }
            onProgress?.({ stage: "upload", message: "上传图片..." });
            await Exporter.processImageUploads(blocks, settings.apiKey, (current, total) => {
                onProgress?.({ stage: "upload", message: `上传图片 ${current}/${total}` });
            });
        }

        onProgress?.({ stage: "create", message: "创建 Notion 页面..." });

        let page;

        // 根据导出目标类型创建页面
        if (settings.exportTargetType === CONFIG.EXPORT_TARGET_TYPES.PAGE) {
            // 创建为子页面
            page = await GuardedWrite._executeGuardedPageWrite("createDatabasePage",
                { id: settings.parentPageId, name: topic.title },
                () => NotionAPI.createChildPage(
                    settings.parentPageId,
                    topic.title,
                    blocks,
                    settings.apiKey
                ),
                settings,
                { itemName: topic.title, pageId: settings.parentPageId, actor: "user", source: "exporter", trigger: "export" }
            );
        } else {
            // 创建为数据库条目（默认行为）
            const properties = Exporter.buildProperties(topic, bookmark);
            page = await GuardedWrite._executeGuardedDatabaseWrite("createDatabasePage",
                settings.databaseId,
                () => NotionAPI.createDatabasePage(
                    settings.databaseId,
                    properties,
                    blocks,
                    settings.apiKey
                ),
                settings,
                { itemName: topic.title, actor: "user", source: "exporter", trigger: "export" }
            );
        }

        // 标记为已导出
        Storage.markTopicExported(topicId);

        return page;
    },

    // 批量导出 (支持暂停/继续)
    isPaused: false,
    isCancelled: false,
    currentIndex: 0,

    pause: () => { Exporter.isPaused = true; },
    resume: () => { Exporter.isPaused = false; },
    cancel: () => { Exporter.isCancelled = true; Exporter.isPaused = false; },
    reset: () => { Exporter.isPaused = false; Exporter.isCancelled = false; Exporter.currentIndex = 0; },

    // 批量导出:认证终态错误(不可续签的 401)标记检测——系统性失败应中止批次而非逐项重试
    // v3.14.7 (AUD-ARCH-11 回归修复): 仅信 error.isAuthTerminal 标记, 不再用消息子串匹配——
    // api 层对瞬态续签失败(网络/超时/429/5xx)不带标记只设 60s 冷却, 消息前缀与终态相同,
    // 子串匹配会把一次网络抖动误判为认证终态而中止整批(用户报「几分钟后全部失败」主因)。
    isAuthTerminalError: (error) => !!(error && error.isAuthTerminal === true),

    // 认证中止时的剩余项收集:与取消路径同构,但保留原因说明供 UI 报告展示
    // 经 resolveTopicId 统一话题 ID 口径(Post 收藏 bookmarkable_id 为 postId 不可直用)。
    _collectSkippedFrom: (bookmarks, remaining) => remaining.map((i) => {
        const b = bookmarks[i];
        const topicId = LinuxDoAPI.resolveTopicId(b);
        return {
            topicId,
            title: b.title || b.fancy_title || b.name || `帖子 ${topicId}`,
        };
    }),

    // 报告/跳过项统一话题 ID 口径 + 新版 serializer 标题回退(fancy_title)。
    _bookmarkReportOf: (b) => {
        const topicId = LinuxDoAPI.resolveTopicId(b);
        return {
            topicId,
            title: b.title || b.fancy_title || b.name || `帖子 ${topicId}`,
        };
    },

    exportBookmarks: async (bookmarks, settings, onProgress, startIndex = 0) => {
        // v3.14.6 (CC-12): 重入守卫 —— 双击/UI+AI 并发时仅一方执行, 其余返回 skipped 全量映射
        if (SyncLock.isExporting) {
            return {
                success: [],
                failed: [],
                skipped: bookmarks.slice(startIndex).map((b) => Exporter._bookmarkReportOf(b)),
                message: "已有导出进行中，已跳过本次请求",
            };
        }
        // v3.14.18 (D2/CC-04 补全): 跨 tab 租约 —— 与自动同步(Bookmark AutoImporter)共用
        // AUTO_SYNC_LEASE 全局互斥键: 另一 tab 的手动导出/自动同步持有时本轮全量 skipped;
        // TTL 兜底防崩溃锁泄漏。此前仅同 tab isExporting(CC-12), 跨 tab 双写 Notion 防线缺口。
        // qwen P1 共识: reset 必须在取租约之前 —— 取租约 await 期间用户点取消, 原顺序
        // 会把它清除导致取消被忽略。
        // P4 收敛(c08): 互斥置位必须在同一同步段内完成 —— 原实现把 isExporting = true 放在
        // 租约 await 之后, 与入口检查相隔一次 await, 同 tab 快速双击时两次调用都能通过检查;
        // 随后并发 acquireLease 的写-复读仲裁存在 TOCTOU 残留(后写者复读到自己) → 同 tab
        // 双 worker 并发写 Notion。JS 单线程下检查与置位之间无交错点。
        SyncLock.isExporting = true;
        let activeLease = null;
        let activeRenewTimer = null;
        let batchStarted = false;
        const results = { success: [], failed: [], skipped: [] };
        const remaining = [];
        try {
            Exporter.reset();
            const lease = await SyncLock.acquireLease(CONFIG.STORAGE_KEYS.AUTO_SYNC_LEASE);
            activeLease = lease;
            if (!lease) {
                return {
                    success: [],
                    failed: [],
                    skipped: bookmarks.slice(startIndex).map((b) => Exporter._bookmarkReportOf(b)),
                    message: "其他标签页正在导出/同步，已跳过本次请求",
                };
            }
            // isExporting 已在入口同步置位(见上), 此处不再重复设置
            // 持有期间每 30s 续约(< 180s TTL); 续约失配(被他 tab 抢占)置 leaseLost 中止批次,
            // 绝不双持有并发写(S1 owner 复核语义, 与 BookmarkAutoImporter CC-04 同构)
            let leaseLost = false;
            const renewTimer = setInterval(() => {
                // dsf P1 共识: 续约抛错必须视为失租, 否则异常逃逸且 leaseLost 永不置位
                let renewed;
                try {
                    renewed = SyncLock.renewLease(CONFIG.STORAGE_KEYS.AUTO_SYNC_LEASE, lease);
                } catch (renewError) {
                    console.warn("[LD-Notion] 导出续约失败:", renewError);
                    renewed = false;
                }
                if (!renewed) {
                    leaseLost = true;
                    clearInterval(renewTimer);
                }
            }, 30000);
            activeRenewTimer = renewTimer;
            Exporter.currentIndex = startIndex;
            const concurrency = settings.concurrency || 1;
            const delay = Storage.get(CONFIG.STORAGE_KEYS.REQUEST_DELAY, CONFIG.DEFAULTS.requestDelay);

            // 显式任务队列，避免共享 nextIndex++ 的非原子更新风险
            for (let i = startIndex; i < bookmarks.length; i++) remaining.push(i);
            let completedCount = 0;

            const worker = async () => {
                // glm P1 共识(3/3): 失租中止必须在暂停循环内也生效 —— 原实现仅在暂停退出后
                // 检查, 暂停期间失租则 worker 永困轮询、Promise.all 不返回、isExporting 永为 true
                const abortIfLeaseLost = () => {
                    if (!leaseLost) return false;
                    Exporter.cancel();
                    results.leaseLost = true;
                    return true;
                };
                while (true) {
                    // 检查暂停
                    while (Exporter.isPaused) {
                        await Utils.sleep(200);
                        if (Exporter.isCancelled) return;
                        if (abortIfLeaseLost()) return;
                    }
                    if (Exporter.isCancelled) return;

                    // 租约被他 tab 抢占: 中止批次(剩余项入 skipped), 不与他 tab 双持有并发写
                    if (abortIfLeaseLost()) return;

                    // 取任务（shift 在单线程事件循环下是原子的）
                    const i = remaining.shift();
                    if (i === undefined) return;

                    const bookmark = bookmarks[i];
                    const topicId = LinuxDoAPI.resolveTopicId(bookmark);
                    const title = bookmark.title || bookmark.fancy_title || bookmark.name || `帖子 ${topicId}`;
                    const taskNum = i - startIndex + 1;

                    try {
                        onProgress?.({
                            current: taskNum,
                            total: bookmarks.length,
                            title: title,
                            stage: "start",
                            isPaused: Exporter.isPaused,
                        });
                    } catch (progressError) {
                        console.warn("[LD-Notion] onProgress 回调异常:", progressError);
                    }

                    try {
                        // v3.14.7 (AUD-ARCH-11 残余修复): 每项开工前重解析 apiKey——
                        // 导出开始时捕获的 settings.apiKey 快照在 OAuth 续签后失效(getAccessToken
                        // liveValue 优先遮蔽 Storage 新 token), 导致每项 401+续签风暴。
                        // OAuth 用户 liveApiKey 为空 → 每项读 Storage 最新 token; 手动覆盖用户
                        // liveApiKey 非空 → 保持其覆盖语义不变。
                        if (!settings.liveApiKey) {
                            settings.apiKey = NotionOAuth.getAccessToken("");
                        }
                        await Exporter.exportTopic(bookmark, settings, (detail) => {
                            try {
                                onProgress?.({
                                    current: taskNum,
                                    total: bookmarks.length,
                                    title: title,
                                    isPaused: Exporter.isPaused,
                                    ...detail,
                                });
                            } catch (progressError) {
                                console.warn("[LD-Notion] onProgress 回调异常:", progressError);
                            }
                        });
                        results.success.push({ topicId, title, url: `https://linux.do/t/${topicId}` });
                    } catch (error) {
                        console.error(`[LD-Notion] 导出失败: ${title}`, error);
                        // v3.14.17 (P0-1): 透传 ux 分类供报告区展示可行动建议(字符串 message 之外附加,兼容旧消费方)
                        results.failed.push({ topicId, title, error: error.message, ux: error.ux || undefined });
                        // 认证终态 fail-fast(v3.14.5):token 无效且无法续签时,
                        // 剩余项逐个请求只会重复注定失败的 401(此前 464 项全部报
                        // "API token is invalid")。中止批次,剩余项进 skipped 供重试。
                        if (Exporter.isAuthTerminalError(error)) {
                            Exporter.cancel();
                            results.authAborted = {
                                reason: error.message,
                                at: completedCount + startIndex,
                                // v3.14.12 (三模型共识): 透传 authCode 供 UI 分支文案
                                authCode: error.authCode || "unauthorized",
                            };
                            return;
                        }
                    }

                    completedCount++;
                    Exporter.currentIndex = completedCount + startIndex;
                    // 批量导出每 20 条周期性刷盘一次，兼顾崩溃安全与 O(N) 存储吞吐
                    if (completedCount % 20 === 0) {
                        DedupStore.flushBatch("linuxdo");
                    }

                    // 请求间隔
                    if (delay > 0 && remaining.length > 0 && !Exporter.isCancelled) {
                        await Utils.sleep(delay);
                    }
                }
            };

            // 启动 N 个 worker（外层开启 DedupStore 批量模式避免逐条 JSON 序列化 O(N*M)）
            const workerCount = Math.min(concurrency, bookmarks.length - startIndex);
            const workers = [];
            DedupStore.beginBatch("linuxdo");
            batchStarted = true;
            for (let w = 0; w < workerCount; w++) {
                workers.push(worker());
                // 错开启动避免同时请求
                if (w < workerCount - 1) await Utils.sleep(100);
            }
            await Promise.all(workers);
        } finally {
            if (batchStarted) {
                try { DedupStore.endBatch("linuxdo"); } catch (e) { console.warn("[LD-Notion] DedupStore.endBatch 异常:", e); }
            }
            if (activeRenewTimer !== null) {
                clearInterval(activeRenewTimer);
            }
            if (activeLease) {
                const lease = activeLease;
                try { SyncLock.releaseLease(CONFIG.STORAGE_KEYS.AUTO_SYNC_LEASE, lease); } catch (e) { console.warn("[LD-Notion] releaseLease 异常:", e); }
            }
            SyncLock.isExporting = false;
        }

        // 取消/中止时收集剩余为 skipped(经共享收集器, 与认证中止语义同构)
        if (Exporter.isCancelled && remaining.length > 0) {
            results.skipped.push(...Exporter._collectSkippedFrom(bookmarks, remaining));
        }
        return results;
    },
};

const { PageFileExporter } = require("./page-file");

module.exports = { GenericExporter, LinuxDoAPI, Exporter, PageFileExporter };
