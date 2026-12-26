"use strict";

// LinuxDo (Discourse) 平台数据抓取 API。
// ISS-20260723-010 W3 (ARCH-005): 从 src/export/index.js 迁回 extract 层。
// 原定义在 export 层（src/export/index.js:408-592）造成 adapter→export 逆向依赖
// （src/adapter/LinuxDoAdapter.js:4 require("../export")），与正交分层冲突。
// 此处仅含纯平台抓取方法（_getUsername/fetchJson/fetchBookmarks/fetchAllPosts 等），
// 不含导出编排（Exporter.exportBookmarks/pause/resume 留 export 层，它们操作 Exporter 状态机）。
// 依赖：CONFIG/Utils/Storage/SyncState + userscript 运行时（window/document/fetch，与 ZhihuAPI 同模式）。

const { CONFIG } = require("../config");
const { Utils } = require("../utils");
const { Storage, SyncState } = require("../storage");

const LinuxDoAPI = {
    // IMP-H22: 委托统一权威选择器实现 Utils.getCurrentLinuxDoUsername，消除双份漂移
    _getUsername: () => Utils.getCurrentLinuxDoUsername(),

    getRequestOpts: () => {
        const csrf = document.querySelector('meta[name="csrf-token"]')?.content;
        // 对齐 LDStatusPro 可用实现: Discourse 登录态 API 必须显式携带站点鉴权头。
        // 原生 fetch 同源默认 credentials=same-origin, 但 Tampermonkey 沙箱/GM 上下文下
        // cookie 可能不被携带 → bookmarks.json 等登录态接口 403/401 → "无法导出帖子"。
        // 故此处与 LDStatusPro 同口径显式声明 credentials:include + Accept +
        // X-Requested-With + Discourse-Present/Logged-In(见 收藏页面源码/源码.txt 实证)。
        const headers = {
            "Accept": "application/json, text/javascript, */*; q=0.01",
            "X-Requested-With": "XMLHttpRequest",
            "Discourse-Present": "true",
            "Discourse-Logged-In": "true",
        };
        if (csrf) headers["X-CSRF-Token"] = csrf;
        return { headers, credentials: "include" };
    },

    _categoryMapCache: new Map(),

    _parseRetryAfterMs: (retryAfterHeader) => {
        if (!retryAfterHeader) return null;
        const raw = String(retryAfterHeader).trim();
        if (!raw) return null;
        const sec = Number(raw);
        if (Number.isFinite(sec) && sec >= 0) {
            return Math.min(60, Math.max(1, Math.ceil(sec))) * 1000;
        }
        const targetMs = Date.parse(raw);
        if (Number.isFinite(targetMs)) {
            const deltaSec = Math.ceil((targetMs - Date.now()) / 1000);
            return Math.min(60, Math.max(1, deltaSec)) * 1000;
        }
        return null;
    },

    _attachPaginationMeta: (arr, meta) => {
        const normalized = {
            truncated: Boolean(meta?.truncated),
            totalFetched: Number(meta?.totalFetched || arr.length),
            nextCursor: meta?.nextCursor ?? null,
        };
        Object.defineProperties(arr, {
            _truncated: { value: normalized.truncated, enumerable: false, configurable: true },
            _totalFetched: { value: normalized.totalFetched, enumerable: false, configurable: true },
            _nextCursor: { value: normalized.nextCursor, enumerable: false, configurable: true },
            _meta: { value: normalized, enumerable: false, configurable: true },
        });
        return arr;
    },

    _resolveCategoryNameFromApi: async (categoryId) => {
        const safeId = /^\d+$/.test(String(categoryId ?? "")) ? String(categoryId) : "";
        if (!safeId) return "";
        const origin = window.location?.origin || "";
        if (!origin) return "";
        let originMap = LinuxDoAPI._categoryMapCache.get(origin);
        if (!originMap) {
            originMap = new Map();
            try {
                const data = await LinuxDoAPI.fetchJson(`${origin}/categories.json`, 0);
                const list = data?.category_list?.categories || [];
                const collect = (items) => {
                    for (const item of items) {
                        if (item?.id != null && item?.name) {
                            originMap.set(String(item.id), String(item.name).trim());
                        }
                        if (Array.isArray(item?.subcategory_list)) {
                            collect(item.subcategory_list);
                        }
                    }
                };
                collect(list);
                LinuxDoAPI._categoryMapCache.set(origin, originMap);
            } catch {
                return "";
            }
        }
        return originMap.get(safeId) || "";
    },

    fetchJson: async (url, retries = 2) => {
        let lastErr = null;
        const opts = LinuxDoAPI.getRequestOpts();

        for (let i = 0; i <= retries; i++) {
            const ctrl = new AbortController();
            const timer = setTimeout(() => ctrl.abort(), 15000);
            try {
                const res = await fetch(url, { ...opts, signal: ctrl.signal });
                if (!res.ok) {
                    const err = new Error(`HTTP ${res.status}`);
                    err.status = res.status;
                    if (res.status === 429) {
                        const headerVal = typeof res.headers?.get === "function"
                            ? res.headers.get("retry-after")
                            : (res.headers?.["retry-after"] || res.headers?.["Retry-After"] || null);
                        const retryAfterMs = LinuxDoAPI._parseRetryAfterMs(headerVal);
                        if (retryAfterMs !== null) err.retryAfterMs = retryAfterMs;
                    }
                    throw err;
                }
                return await res.json();
            } catch (e) {
                lastErr = e;
                const msg = String(e && e.message || e || "");
                if (/\bHTTP\s+40[0134]\b/.test(msg)) throw e;
                if (i < retries) {
                    const delayMs = Number.isFinite(e?.retryAfterMs) && e.retryAfterMs > 0
                        ? e.retryAfterMs
                        : (1000 * Math.pow(2, i));
                    await Utils.sleep(delayMs);
                }
            } finally {
                clearTimeout(timer);
            }
        }
        throw lastErr || new Error("fetchJson failed");
    },

    // 获取收藏列表(新版 Discourse serializer 字段: id/title/fancy_title/topic_id/
    // bookmarkable_id/bookmarkable_type/bookmarkable_url/excerpt/bumped_at/slug).
    // Post 收藏时 bookmarkable_id=postId 而 topic_id=话题 ID —— 下游 exportTopic 必须用
    // resolveTopicId 取话题 ID(否则 /t/{postId}.json 404 → 单帖导出失败)。
    fetchBookmarks: async (username, page = 0) => {
        const url = `${window.location.origin}/u/${encodeURIComponent(username)}/bookmarks.json?page=${page}`;
        const data = await LinuxDoAPI.fetchJson(url);
        return data;
    },

    // —— Discourse 写操作（发布当前页到 linux.do） ——
    // v3.16.0: 此前 LinuxDoAPI 仅含 GET 抓取，发布链路无 POST 回写能力。
    // 新话题 POST /posts.json {title, raw, category?, archetype}；回复 POST /posts.json
    // {topic_id, raw}。同源登录态（credentials:include + CSRF 头）复用 getRequestOpts。
    // 401/403（未登录/无权限）与 422（服务端校验：标题过短/正文超限/分类非法）转为可行动
    // 错误原文透出；429 走短路抛错（服务端限流由用户稍后重试，避免批量重试放大）。
    postJson: async (path, payload, retries = 1) => {
        const opts = LinuxDoAPI.getRequestOpts();
        const url = `${window.location.origin}${path}`;
        let lastErr = null;
        for (let i = 0; i <= retries; i++) {
            const ctrl = new AbortController();
            const timer = setTimeout(() => ctrl.abort(), 15000);
            try {
                const res = await fetch(url, {
                    ...opts,
                    method: "POST",
                    headers: { ...opts.headers, "Content-Type": "application/json; charset=utf-8" },
                    body: JSON.stringify(payload),
                    signal: ctrl.signal,
                });
                if (res.status === 401) throw new Error("HTTP 401：未登录或登录态失效，请先在 linux.do 登录后重试");
                if (res.status === 403) throw new Error("HTTP 403：无发帖权限（账号等级/分类权限不足）");
                if (res.status === 429) throw new Error("HTTP 429：发帖过于频繁，请稍后再试");
                if (res.status === 422) {
                    let detail = "";
                    try {
                        const body = await res.json();
                        const errs = body?.errors || body?.error || body?.message;
                        detail = Array.isArray(errs) ? errs.join("；") : String(errs || "");
                    } catch (_) { /* 422 正文解析失败则用通用文案 */ }
                    throw new Error(`发帖被站点拒绝(422)${detail ? `：${detail.slice(0, 300)}` : "：标题过短/正文超限/分类非法，请调整后重试"}`);
                }
                if (!res.ok) throw new Error(`HTTP ${res.status}`);
                return await res.json();
            } catch (e) {
                lastErr = e;
                const msg = String(e && e.message || e || "");
                // 401/403/422/429 为服务端确定性结论，退避重试无意义
                if (/\bHTTP\s+40[13]\b/.test(msg) || /HTTP 40[13]/.test(msg) || /\bHTTP\s+429\b/.test(msg) || /\(422\)/.test(msg)) throw e;
                if (i < retries) await Utils.sleep(1000 * Math.pow(2, i));
            } finally {
                clearTimeout(timer);
            }
        }
        throw lastErr || new Error("postJson failed");
    },

    // F-37: 校验当前页面为 HTTPS linux.do 源，禁止在明文 HTTP 或非 linux.do 站点执行发帖/回复
    _isSecureLinuxDoOrigin: () => {
        const loc = window.location || {};
        const host = String(loc.hostname || "").toLowerCase();
        if (host !== "linux.do" && !host.endsWith(".linux.do")) return false;
        const proto = String(loc.protocol || "").toLowerCase();
        if (proto && proto !== "https:") return false;
        const origin = String(loc.origin || "").toLowerCase();
        if (origin && !origin.startsWith("https://")) return false;
        return true;
    },

    // 发布新话题：params 经 PageFileExporter.buildPublishParams 组装（纯函数已校验）。
    // 仅在 HTTPS linux.do 域名下执行（跨站/降级 HTTP 调用被拒绝，防用户在任意站点误发或明文传输）。
    createTopic: async (params = {}) => {
        if (!LinuxDoAPI._isSecureLinuxDoOrigin()) {
            throw new Error("发布话题仅可在 linux.do 站点执行");
        }
        const title = String(params.title || "").trim();
        const raw = String(params.raw || "").trim();
        if (!title || !raw) throw new Error("标题与正文不能为空");
        const body = { title: title.slice(0, 255), raw, archetype: "regular" };
        if (params.category) body.category = params.category;
        const data = await LinuxDoAPI.postJson("/posts.json", body);
        const topicId = data?.topic_id;
        return { topicId: topicId ? String(topicId) : "", slug: data?.topic_slug || "", postId: data?.id ?? null, raw: data };
    },

    // 回复既有话题：params 经 PageFileExporter.buildPublishParams(mode="reply") 组装。
    // 仅在 HTTPS linux.do 域名下执行。
    replyToTopic: async (params = {}) => {
        if (!LinuxDoAPI._isSecureLinuxDoOrigin()) {
            throw new Error("回复话题仅可在 linux.do 站点执行");
        }
        const topicId = String(params.topic_id || "").trim();
        const raw = String(params.raw || "").trim();
        if (!/^\d+$/.test(topicId)) throw new Error("回复需填写数字话题 ID");
        if (!raw) throw new Error("回复正文不能为空");
        const data = await LinuxDoAPI.postJson("/posts.json", { topic_id: topicId, raw });
        return { topicId, postId: data?.id ?? null, raw: data };
    },

    // 从 bookmark 项解析话题 ID: topic_id 优先(Post/Topic 收藏均有) → bookmarkable_url
    // 尾段数字(/t/slug/123 或 /t/123/45 取话题段) → Topic 收藏的 bookmarkable_id。
    // Post 收藏 bookmarkable_id 为 postId, 不可直接作为话题 ID(旧实现误用致 404)。
    resolveTopicId: (bookmark) => {
        const direct = bookmark?.topic_id;
        if (direct !== undefined && direct !== null && String(direct) !== '') return String(direct);
        const rawUrl = bookmark?.bookmarkable_url || bookmark?.url || '';
        if (rawUrl) {
            try {
                const path = new URL(String(rawUrl), window.location.origin).pathname;
                const segs = path.split('/').filter(Boolean);
                const tIndex = segs.indexOf('t');
                if (tIndex >= 0) {
                    const numeric = segs.slice(tIndex + 1).find((seg) => /^\d+$/.test(seg));
                    if (numeric) return numeric;
                }
            } catch { /* 相对 URL 解析失败则走 Topic 回退 */ }
        }
        if (String(bookmark?.bookmarkable_type || '').toLowerCase() === 'topic' && bookmark?.bookmarkable_id) {
            return String(bookmark.bookmarkable_id);
        }
        return String(bookmark?.bookmarkable_id || bookmark?.id || '');
    },

    getBookmarkId: (bookmark) => LinuxDoAPI.resolveTopicId(bookmark),

    getBookmarkSyncTime: (bookmark) => bookmark?.created_at || bookmark?.bookmarked_at || bookmark?.updated_at || "",

    // 获取所有收藏
    fetchAllBookmarks: async (username, onProgress, options = {}) => {
        const allBookmarks = [];
        const seenMoreUrls = new Set();
        const rawMax = Number(options?.maxPages);
        const maxPages = Number.isFinite(rawMax) && rawMax > 0 ? Math.min(Math.floor(rawMax), 500) : 100;
        let page = 0;
        let hasMore = true;
        let truncated = false;
        let lastMoreUrl = null;

        while (hasMore && page < maxPages) {
            const data = await LinuxDoAPI.fetchBookmarks(username, page);
            const bookmarks = data.user_bookmark_list?.bookmarks || [];

            if (bookmarks.length === 0) {
                hasMore = false;
            } else {
                allBookmarks.push(...bookmarks);
                page++;
                if (onProgress) onProgress(allBookmarks.length);

                const moreUrl = data.user_bookmark_list?.more_bookmarks_url;
                if (moreUrl == null) {
                    hasMore = false;
                } else if (seenMoreUrls.has(String(moreUrl))) {
                    truncated = true;
                    lastMoreUrl = String(moreUrl);
                    hasMore = false;
                } else {
                    seenMoreUrls.add(String(moreUrl));
                    lastMoreUrl = String(moreUrl);
                    hasMore = true;
                    if (page >= maxPages) {
                        truncated = true;
                    }
                }
                if (hasMore && page < maxPages) {
                    const delay = Storage.get(CONFIG.STORAGE_KEYS.REQUEST_DELAY, CONFIG.DEFAULTS.requestDelay);
                    await Utils.sleep(delay);
                }
            }
        }

        return LinuxDoAPI._attachPaginationMeta(allBookmarks, {
            truncated,
            totalFetched: allBookmarks.length,
            nextCursor: truncated ? (lastMoreUrl || page) : null,
        });
    },

    fetchBookmarksSince: async (username, watermark, onProgress, options = {}) => {
        const newBookmarks = [];
        const seenMoreUrls = new Set();
        const rawMax = Number(options?.maxPages);
        const maxPages = Number.isFinite(rawMax) && rawMax > 0 ? Math.min(Math.floor(rawMax), 500) : 100;
        let page = 0;
        let hasMore = true;
        let truncated = false;
        let lastMoreUrl = null;

        while (hasMore && page < maxPages) {
            const data = await LinuxDoAPI.fetchBookmarks(username, page);
            const bookmarks = data.user_bookmark_list?.bookmarks || [];

            if (bookmarks.length === 0) {
                hasMore = false;
                continue;
            }

            const batch = SyncState.filterOrderedItems(
                bookmarks,
                watermark,
                LinuxDoAPI.getBookmarkSyncTime,
                LinuxDoAPI.getBookmarkId
            );
            newBookmarks.push(...batch);

            if (onProgress) onProgress(newBookmarks.length);
            if (batch.length < bookmarks.length) break;

            const moreUrl = data.user_bookmark_list?.more_bookmarks_url;
            page++;
            if (moreUrl == null) {
                hasMore = false;
            } else if (seenMoreUrls.has(String(moreUrl))) {
                truncated = true;
                lastMoreUrl = String(moreUrl);
                hasMore = false;
            } else {
                seenMoreUrls.add(String(moreUrl));
                lastMoreUrl = String(moreUrl);
                hasMore = true;
                if (page >= maxPages) {
                    truncated = true;
                }
            }
            if (hasMore && page < maxPages) {
                const delay = Storage.get(CONFIG.STORAGE_KEYS.REQUEST_DELAY, CONFIG.DEFAULTS.requestDelay);
                await Utils.sleep(delay);
            }
        }

        return LinuxDoAPI._attachPaginationMeta(newBookmarks, {
            truncated,
            totalFetched: newBookmarks.length,
            nextCursor: truncated ? (lastMoreUrl || page) : null,
        });
    },

    // 获取帖子详情
    fetchTopicDetail: async (topicId) => {
        const url = `${window.location.origin}/t/${topicId}.json`;
        return await LinuxDoAPI.fetchJson(url);
    },

    // 获取帖子所有楼层(含 403 登录态诊断: 未登录/cookie 缺失时 Discourse 返回 403,
    // 原实现仅抛 HTTP 403, 用户看到"导出失败"无从下手; 此处给出可行动提示)。
    fetchAllPosts: async (topicId, onProgress) => {
        const opts = LinuxDoAPI.getRequestOpts();
        const failHint = '可能未登录或登录态失效: 请确认已在 linux.do 登录后重试';

        // 获取所有帖子 ID
        let idData;
        try {
            idData = await LinuxDoAPI.fetchJson(
                `${window.location.origin}/t/${topicId}/post_ids.json?post_number=0&limit=99999`
            );
        } catch (e) {
            if (/\bHTTP\s+40[13]\b/.test(String(e?.message || e))) {
                throw new Error(`获取帖子列表失败(${e.message}), ${failHint}`);
            }
            throw e;
        }
        let postIds = idData.post_ids || [];

        // 获取主题详情
        const mainData = await LinuxDoAPI.fetchJson(`${window.location.origin}/t/${topicId}.json`);
        const mainFirstPost = mainData.post_stream?.posts?.[0];
        if (mainFirstPost && !postIds.includes(mainFirstPost.id)) {
            postIds.unshift(mainFirstPost.id);
        }

        const opUsername = mainData?.details?.created_by?.username || mainData?.post_stream?.posts?.[0]?.username || "";

        const topic = {
            topicId: String(topicId),
            title: mainData?.title || "",
            category: mainData?.category_id ? `分类ID: ${mainData.category_id}` : "",
            categoryName: "",
            tags: mainData?.tags || [],
            url: `${window.location.origin}/t/${topicId}`,
            opUsername: opUsername,
            createdAt: mainData?.created_at || "",
            postsCount: mainData?.posts_count || 0,
            likeCount: mainData?.like_count || 0,
            views: mainData?.views || 0,
        };

        // 尝试获取分类名称：优先使用 Discourse API（mainData 字段 / /categories.json 缓存），最后回退活 DOM
        const safeCategoryId = /^\d+$/.test(String(mainData?.category_id ?? "")) ? String(mainData.category_id) : "";
        const apiCategoryName = String(mainData?.category_name || mainData?.category?.name || "").trim()
            || (safeCategoryId ? await LinuxDoAPI._resolveCategoryNameFromApi(safeCategoryId) : "");
        if (apiCategoryName) {
            topic.categoryName = apiCategoryName;
        } else if (safeCategoryId && typeof document !== "undefined" && typeof document.querySelector === "function") {
            const categoryBadge = document.querySelector(`.badge-category[data-category-id="${safeCategoryId}"]`);
            if (categoryBadge) {
                topic.categoryName = categoryBadge.textContent.trim();
            }
        }

        // 分批获取帖子详情
        let allPosts = [];
        for (let i = 0; i < postIds.length; i += 200) {
            const chunk = postIds.slice(i, i + 200);
            const q = chunk.map((id) => `post_ids[]=${encodeURIComponent(id)}`).join("&");
            const data = await LinuxDoAPI.fetchJson(
                `${window.location.origin}/t/${topicId}/posts.json?${q}&include_suggested=false`
            );
            const posts = data.post_stream?.posts || [];
            allPosts = allPosts.concat(posts);

            if (onProgress) onProgress(Math.min(i + 200, postIds.length), postIds.length);
        }

        allPosts.sort((a, b) => a.post_number - b.post_number);
        return { topic, posts: allPosts };
    },
};

module.exports = { LinuxDoAPI };
