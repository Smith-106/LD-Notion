"use strict";

const { CONFIG } = require("../config");
const { Utils } = require("../utils");
const { Storage } = require("../storage");
const { NotionAPI, DOMToNotion } = require("../api");
// ISS-20260723-010 W3 (ARCH-005): LinuxDoAPI 从 export 层迁回 extract 层，消除 adapter→export 逆向依赖。
const { LinuxDoAPI } = require("./LinuxDoAPI");

const ZhihuAPI = {
    detectPage: () => {
        // F-37: 严格解析 URL 并锚定 HTTPS + zhihu.com 主机名，阻止查询串/路径中嵌入 zhihu.com 伪造识别
        let parsed;
        try {
            parsed = new URL(String(location.href || ""));
        } catch {
            return null;
        }
        const host = parsed.hostname.toLowerCase();
        if (parsed.protocol !== "https:" || (host !== "zhihu.com" && !host.endsWith(".zhihu.com"))) {
            return null;
        }
        const pathname = parsed.pathname;
        if (/^\/question\/\d+\/answer\/\d+/.test(pathname)) return "answer";
        if (/^\/question\/\d+/.test(pathname)) return "question";
        if (/^\/p\/\d+/.test(pathname)) return "article";
        if (/^\/column\/[^/]+\/p\/\d+/.test(pathname)) return "column_article";
        return null;
    },

    extractContent: () => {
        const pageType = ZhihuAPI.detectPage();
        if (!pageType) return null;

        if (pageType === "answer") return ZhihuAPI._extractAnswer();
        if (pageType === "question") return ZhihuAPI._extractQuestion();
        if (pageType === "article" || pageType === "column_article") return ZhihuAPI._extractArticle();
        return null;
    },

    _extractAnswer: () => {
        const answerEl = document.querySelector(".AnswerItem .RichContent-inner")
            || document.querySelector(".Post-RichTextContainer");
        if (!answerEl) return null;

        const questionEl = document.querySelector(".QuestionHeader-title");
        const authorEl = document.querySelector(".AuthorInfo-name .UserLink-link");
        const voteEl = document.querySelector(".VoteButton--up") || document.querySelector(".TopstoryNumber");

        return {
            type: "answer",
            title: questionEl?.textContent?.trim() || "知乎回答",
            author: authorEl?.textContent?.trim() || "匿名",
            url: location.href,
            html: answerEl.innerHTML,
            voteCount: ZhihuAPI._parseVoteCount(voteEl?.textContent),
        };
    },

    _extractQuestion: () => {
        const questionEl = document.querySelector(".QuestionHeader-title");
        if (!questionEl) return null;

        const detailEl = document.querySelector(".QuestionHeader-detail");
        const answerEls = document.querySelectorAll(".AnswerItem");

        const answers = Array.from(answerEls).slice(0, 20).map((el, i) => {
            const contentEl = el.querySelector(".RichContent-inner");
            const authorEl = el.querySelector(".AuthorInfo-name .UserLink-link");
            const voteEl = el.querySelector(".VoteButton--up");
            return {
                answerIndex: i,
                author: authorEl?.textContent?.trim() || "匿名",
                html: contentEl?.innerHTML || "",
                voteCount: ZhihuAPI._parseVoteCount(voteEl?.textContent),
            };
        });

        return {
            type: "question",
            title: questionEl.textContent.trim(),
            url: location.href,
            detail: detailEl?.innerHTML || "",
            answers,
        };
    },

    _extractArticle: () => {
        const articleEl = document.querySelector(".Post-RichTextContainer")
            || document.querySelector(".RichText");
        if (!articleEl) return null;

        const titleEl = document.querySelector(".Post-Title") || document.querySelector(".ArticleHeader-title");
        const authorEl = document.querySelector(".AuthorInfo-name .UserLink-link");

        return {
            type: "article",
            title: titleEl?.textContent?.trim() || "知乎文章",
            author: authorEl?.textContent?.trim() || "未知",
            url: location.href,
            html: articleEl.innerHTML,
        };
    },

    _parseVoteCount: (text) => {
        if (text === null || text === undefined) return 0;
        const raw = String(text).trim();
        if (!raw) return 0;
        const unitMatch = raw.match(/(\d[\d,]*(?:\.\d+)?)\s*(万|w|千|k|m|亿)/i);
        if (unitMatch) {
            const num = parseFloat(unitMatch[1].replace(/,/g, ""));
            if (!Number.isFinite(num)) return 0;
            const unit = unitMatch[2].toLowerCase();
            const multiplier = unit === "亿" ? 1e8
                : (unit === "万" || unit === "w") ? 1e4
                    : unit === "m" ? 1e6
                        : 1e3;
            return Math.round(num * multiplier);
        }
        const match = raw.match(/(\d[\d,]*)/);
        return match ? parseInt(match[1].replace(/,/g, ""), 10) : 0;
    },

    htmlToBlocks: (html, imgMode) => {
        return DOMToNotion.cookedToBlocks(html, imgMode);
    },
};

const GenericExtractor = {
    // 提取页面元数据
    extractMeta: () => {
        const getMeta = (name) => {
            const el = document.querySelector(
                `meta[property="${name}"], meta[name="${name}"]`
            );
            return el?.getAttribute("content") || "";
        };

        // 标题：og:title > document.title > h1
        const title =
            getMeta("og:title") ||
            document.title ||
            document.querySelector("h1")?.textContent?.trim() ||
            "无标题";

        // 作者
        const author =
            getMeta("author") ||
            getMeta("article:author") ||
            document.querySelector('[rel="author"], .author, .byline, [itemprop="author"]')?.textContent?.trim() ||
            "";

        // 发布日期
        const rawDate =
            getMeta("article:published_time") ||
            getMeta("datePublished") ||
            document.querySelector("time[datetime]")?.getAttribute("datetime") ||
            getMeta("date") ||
            "";
        let publishDate = "";
        if (rawDate) {
            const d = new Date(rawDate);
            if (!isNaN(d.getTime())) publishDate = d.toISOString().split("T")[0];
        }

        // 站点名称
        const siteName =
            getMeta("og:site_name") ||
            window.location.hostname.replace(/^www\./, "");

        // 摘要
        const description =
            getMeta("og:description") ||
            getMeta("description") ||
            "";

        return {
            title: title.substring(0, 200),
            url: window.location.href,
            author: author.substring(0, 100),
            publishDate,
            siteName: siteName.substring(0, 100),
            description: description.substring(0, 500),
        };
    },

    // 智能提取正文内容 DOM 节点（基于文本密度 + 链接密度惩罚综合评分，避免误选侧边栏/推荐卡片）
    extractContent: () => {
        const skipRe = /(nav|sidebar|footer|header|menu|comment|widget|ad|banner|recommend|related|promo)/;
        const contentClassRe = /(post-content|article-content|entry-content|post-body|article-body|markdown-body|prose|rich-text)/;

        const scoreContainer = (el, baseBonus = 0) => {
            if (!el) return -Infinity;
            const tag = String(el.tagName || "").toLowerCase();
            const id = String(el.id || "").toLowerCase();
            const cls = typeof el.className === "string" ? el.className.toLowerCase() : "";
            if (skipRe.test(id) || skipRe.test(cls) || /^(nav|footer|header|aside)$/.test(tag)) {
                return -Infinity;
            }
            const text = String(el.textContent || "").trim();
            if (!text) return -Infinity;
            const textLen = text.length;
            const pCount = typeof el.querySelectorAll === "function" ? el.querySelectorAll("p").length : 0;
            let linkTextLen = 0;
            if (typeof el.querySelectorAll === "function") {
                for (const a of el.querySelectorAll("a")) {
                    linkTextLen += String(a?.textContent || "").trim().length;
                }
            }
            const linkDensity = textLen > 0 ? Math.min(1, linkTextLen / textLen) : 0;
            const densityMultiplier = 1 - linkDensity * 0.75;
            const semanticBonus = baseBonus + (contentClassRe.test(cls) || contentClassRe.test(id) ? 160 : 0);
            return (textLen * 0.4 + pCount * 90 + semanticBonus) * densityMultiplier;
        };

        const seen = new Set();
        const scoredCandidates = [];
        const addCandidates = (selector, bonus) => {
            if (typeof document.querySelectorAll !== "function") return;
            for (const el of document.querySelectorAll(selector)) {
                if (!el || seen.has(el)) continue;
                seen.add(el);
                const score = scoreContainer(el, bonus);
                if (Number.isFinite(score) && score > 0) {
                    scoredCandidates.push({ el, score, len: String(el.textContent || "").trim().length });
                }
            }
        };

        addCandidates("article", 140);
        addCandidates('[role="main"], main', 120);
        addCandidates(
            ".post-content, .article-content, .entry-content, .content, .post-body, .article-body, #content, #article, #post-content, .markdown-body, .prose, .rich-text",
            100
        );
        addCandidates("div, section", 0);

        if (scoredCandidates.length > 0) {
            scoredCandidates.sort((a, b) => b.score - a.score);
            const top = scoredCandidates[0];
            if (top.len >= 40 || scoredCandidates.length === 1) {
                return top.el;
            }
        }

        const fallbackArticle = document.querySelector("article") || document.querySelector('[role="main"], main');
        if (fallbackArticle) return fallbackArticle;

        const clone = document.body.cloneNode(true);
        clone.querySelectorAll('[class*="gclip-"], [class*="ldb-"], [id*="ldb-"]').forEach(el => el.remove());
        return clone;
    },

    // 将提取的 DOM 转为 Notion blocks（复用 DOMToNotion）
    toNotionBlocks: (contentEl, imgMode) => {
        return DOMToNotion.cookedToBlocks(contentEl.innerHTML, imgMode);
    },
};

const WorkspaceService = {
    _inflightRequests: new Map(),

    _requestSearchItems: async (apiKey, objectType, maxPages = 0, onProgress = null, phase = "") => {
        const results = [];
        const seenCursors = new Set();
        const hardMaxPages = maxPages > 0 ? maxPages : 200;
        let cursor = undefined;
        let pageCount = 0;
        let truncated = false;
        do {
            const response = await NotionAPI.search("", { property: "object", value: objectType }, apiKey, cursor);
            const batch = response.results || [];
            if (batch.length > 0) results.push(...batch);
            const nextCursor = response.has_more ? response.next_cursor : undefined;
            if (nextCursor && seenCursors.has(nextCursor)) {
                truncated = true;
                cursor = undefined;
            } else {
                cursor = nextCursor;
                if (cursor) seenCursors.add(cursor);
            }
            pageCount++;
            if (cursor && pageCount >= hardMaxPages) {
                truncated = true;
            }
            if (onProgress) {
                onProgress({
                    phase,
                    loaded: results.length,
                    hasMore: !!cursor,
                    pageCount,
                });
            }
        } while (cursor && pageCount < hardMaxPages);
        const meta = {
            truncated,
            totalFetched: results.length,
            nextCursor: truncated ? (cursor || null) : null,
        };
        Object.defineProperties(results, {
            _truncated: { value: meta.truncated, enumerable: false, configurable: true },
            _totalFetched: { value: meta.totalFetched, enumerable: false, configurable: true },
            _nextCursor: { value: meta.nextCursor, enumerable: false, configurable: true },
            _meta: { value: meta, enumerable: false, configurable: true },
        });
        return results;
    },

    fetchWorkspace: async (apiKey, options = {}) => {
        if (!apiKey) {
            return { databases: [], pages: [], truncated: false, totalFetched: 0, nextCursor: null };
        }

        const includePages = options.includePages !== false;
        const maxPages = Number.isFinite(options.maxPages)
            ? options.maxPages
            : (parseInt(Storage.get(CONFIG.STORAGE_KEYS.WORKSPACE_MAX_PAGES, CONFIG.DEFAULTS.workspaceMaxPages), 10) || 0);
        const requestKey = `${Utils.apiKeyHash(apiKey)}:${maxPages}:${includePages ? "all" : "db"}`;

        if (WorkspaceService._inflightRequests.has(requestKey)) {
            const inflight = WorkspaceService._inflightRequests.get(requestKey);
            if (typeof options.onProgress === "function") inflight.progressListeners.add(options.onProgress);
            return inflight.promise;
        }

        const progressListeners = new Set();
        if (typeof options.onProgress === "function") progressListeners.add(options.onProgress);
        const reportProgress = (payload) => {
            for (const listener of progressListeners) {
                try {
                    listener(payload);
                } catch (error) {
                    console.warn("[LD-Notion] 工作区进度回调异常:", error);
                }
            }
        };

        const requestPromise = (async () => {
            const dbResults = await WorkspaceService._requestSearchItems(
                apiKey,
                "database",
                maxPages,
                reportProgress,
                "databases"
            );
            const databases = dbResults.map(db => ({
                id: db.id?.replace(/-/g, "") || "",
                title: db.title?.[0]?.plain_text || "无标题数据库",
                type: "database",
                url: db.url || "",
            })).filter(item => item.id);

            const dbTruncated = Boolean(dbResults._truncated);
            if (!includePages) {
                return {
                    databases,
                    pages: [],
                    truncated: dbTruncated,
                    databasesTruncated: dbTruncated,
                    pagesTruncated: false,
                    totalFetched: dbResults.length,
                    nextCursor: dbResults._nextCursor || null,
                };
            }

            const pageResults = await WorkspaceService._requestSearchItems(
                apiKey,
                "page",
                maxPages,
                reportProgress,
                "pages"
            );
            const pages = pageResults.map(page => ({
                id: page.id?.replace(/-/g, "") || "",
                title: Utils.getPageTitle(page),
                type: "page",
                url: page.url || "",
                parent: page.parent?.type || "",
                parentId: (page.parent?.database_id || page.parent?.page_id || "").replace(/-/g, ""),
            })).filter(item => item.id);

            const pageTruncated = Boolean(pageResults._truncated);
            return {
                databases,
                pages,
                truncated: dbTruncated || pageTruncated,
                databasesTruncated: dbTruncated,
                pagesTruncated: pageTruncated,
                totalFetched: dbResults.length + pageResults.length,
                nextCursor: pageResults._nextCursor || dbResults._nextCursor || null,
            };
        })();

        WorkspaceService._inflightRequests.set(requestKey, { promise: requestPromise, progressListeners });
        try {
            return await requestPromise;
        } finally {
            WorkspaceService._inflightRequests.delete(requestKey);
        }
    },

    fetchWorkspaceStaged: async (apiKey, options = {}) => {
        if (!apiKey) {
            return { databases: [], pages: [], truncated: false, totalFetched: 0, nextCursor: null };
        }

        const includePages = options.includePages !== false;
        const maxPages = Number.isFinite(options.maxPages)
            ? options.maxPages
            : (parseInt(Storage.get(CONFIG.STORAGE_KEYS.WORKSPACE_MAX_PAGES, CONFIG.DEFAULTS.workspaceMaxPages), 10) || 0);

        const databasesRaw = await WorkspaceService._requestSearchItems(
            apiKey,
            "database",
            maxPages,
            options.onProgress,
            "databases"
        );
        const databases = databasesRaw.map(db => ({
            id: db.id?.replace(/-/g, "") || "",
            title: db.title?.[0]?.plain_text || "无标题数据库",
            type: "database",
            url: db.url || "",
        })).filter(item => item.id);
        const dbTruncated = Boolean(databasesRaw._truncated);
        const dbStagePayload = {
            databases,
            pages: [],
            truncated: dbTruncated,
            databasesTruncated: dbTruncated,
            pagesTruncated: false,
            totalFetched: databasesRaw.length,
            nextCursor: databasesRaw._nextCursor || null,
        };

        options.onPhaseComplete?.("databases", dbStagePayload);

        if (!includePages) {
            return dbStagePayload;
        }

        const pagesRaw = await WorkspaceService._requestSearchItems(
            apiKey,
            "page",
            maxPages,
            options.onProgress,
            "pages"
        );
        const pages = pagesRaw.map(page => ({
            id: page.id?.replace(/-/g, "") || "",
            title: Utils.getPageTitle(page),
            type: "page",
            url: page.url || "",
            parent: page.parent?.type || "",
            parentId: (page.parent?.database_id || page.parent?.page_id || "").replace(/-/g, ""),
        })).filter(item => item.id);

        const pageTruncated = Boolean(pagesRaw._truncated);
        const finalWorkspace = {
            databases,
            pages,
            truncated: dbTruncated || pageTruncated,
            databasesTruncated: dbTruncated,
            pagesTruncated: pageTruncated,
            totalFetched: databasesRaw.length + pagesRaw.length,
            nextCursor: pagesRaw._nextCursor || databasesRaw._nextCursor || null,
        };
        options.onPhaseComplete?.("pages", finalWorkspace);
        return finalWorkspace;
    },

    fetchWorkspacePageObjects: async (apiKey, options = {}) => {
        if (!apiKey) {
            return [];
        }

        const maxPages = Number.isFinite(options.maxPages)
            ? options.maxPages
            : (parseInt(Storage.get(CONFIG.STORAGE_KEYS.WORKSPACE_MAX_PAGES, CONFIG.DEFAULTS.workspaceMaxPages), 10) || 0);

        return await WorkspaceService._requestSearchItems(
            apiKey,
            "page",
            maxPages,
            options.onProgress,
            options.phase || "workspace_visual_pages"
        );
    },

    buildWorkspaceData: (apiKey, workspace = {}) => ({
        apiKeyHash: apiKey ? Utils.apiKeyHash(apiKey) : "",
        databases: Array.isArray(workspace.databases) ? workspace.databases : [],
        pages: Array.isArray(workspace.pages) ? workspace.pages : [],
        timestamp: Date.now(),
    }),

    persistWorkspaceData: (apiKey, workspace = {}) => {
        const workspaceData = WorkspaceService.buildWorkspaceData(apiKey, workspace);
        Storage.set(CONFIG.STORAGE_KEYS.WORKSPACE_PAGES, JSON.stringify(workspaceData));
        return workspaceData;
    },

    // 统一工作区刷新边界，负责后端读取、缓存持久化与 staged 回调。
    refreshWorkspaceSnapshot: async (apiKey, options = {}) => {
        if (!apiKey) {
            return { databases: [], pages: [], workspaceData: WorkspaceService.buildWorkspaceData("", {}) };
        }

        const includePages = options.includePages !== false;
        const notifyWorkspaceData = typeof options.onWorkspaceData === "function"
            ? options.onWorkspaceData
            : null;
        let finalPhaseHandled = false;
        let lastWorkspaceData = null;

        const workspace = await WorkspaceService.fetchWorkspaceStaged(apiKey, {
            includePages,
            maxPages: options.maxPages,
            onProgress: options.onProgress,
            onPhaseComplete: (phase, partialWorkspace) => {
                // P4 收敛(c08): databases 阶段落盘的 pages:[] 会摧毁上次完整快照 ——
                // 若后续 pages 阶段失败, 读缓存的目标选择/可视化将得到空页面列表。
                // 同 apiKey 时保留旧页面列表, 仅更新 databases。
                let toPersist = partialWorkspace;
                if (phase === "databases" && includePages) {
                    try {
                        const cached = JSON.parse(Storage.get(CONFIG.STORAGE_KEYS.WORKSPACE_PAGES, "{}"));
                        const sameKey = cached?.apiKeyHash && cached.apiKeyHash === Utils.apiKeyHash(apiKey);
                        if (sameKey && Array.isArray(cached.pages) && cached.pages.length > 0) {
                            toPersist = { databases: partialWorkspace.databases, pages: cached.pages };
                        }
                    } catch { /* 缓存损坏则按原样落盘 */ }
                }
                lastWorkspaceData = WorkspaceService.persistWorkspaceData(apiKey, toPersist);
                finalPhaseHandled = phase === "pages" || (!includePages && phase === "databases");
                notifyWorkspaceData?.(lastWorkspaceData, { phase, isFinal: finalPhaseHandled });
                options.onPhaseComplete?.(phase, partialWorkspace, lastWorkspaceData);
            },
        });

        if (!finalPhaseHandled) {
            lastWorkspaceData = WorkspaceService.persistWorkspaceData(apiKey, workspace);
            const finalPhase = includePages ? "pages" : "databases";
            notifyWorkspaceData?.(lastWorkspaceData, { phase: finalPhase, isFinal: true });
            options.onPhaseComplete?.(finalPhase, workspace, lastWorkspaceData);
        }

        return {
            databases: workspace.databases || [],
            pages: workspace.pages || [],
            workspaceData: lastWorkspaceData || WorkspaceService.buildWorkspaceData(apiKey, workspace),
        };
    },
};

module.exports = { ZhihuAPI, GenericExtractor, WorkspaceService, LinuxDoAPI };
// UICommandService 已迁至 src/coordination/UICommandService.js（ISS-20260718-008），
// extract 层不再承担 UI 命令分发协调职责。

