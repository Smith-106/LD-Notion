"use strict";

const { CONFIG } = require("../config");
const { Utils } = require("../utils");
const { Storage, SyncState, DedupStore } = require("../storage");
const { NotionOAuth } = require("../auth");
const { NotionAPI } = require("../api");
const { SyncLock } = require("../sync-lock");

const { BookmarkBridge } = require("./BookmarkBridge");
const { BookmarkExporter } = require("./BookmarkExporter");
const { emit } = require("../coordination/event-bus");

const BookmarkAutoImporter = {
    isRunning: false,
    timerId: null,
    initTimerId: null,
    deferredWhileHidden: false,
    visibilityListenerBound: false,
    lastRunAt: 0,
    minimumRunGapMs: 60 * 1000,

    updateStatus: (text) => {
        emit("bookmark-auto-import:status", { text });
    },

    buildSettings: () => ({
        apiKey: NotionOAuth.getAccessToken(),
        databaseId: Storage.get(CONFIG.STORAGE_KEYS.NOTION_DATABASE_ID, ""),
        exportTargetType: Storage.get(CONFIG.STORAGE_KEYS.EXPORT_TARGET_TYPE, CONFIG.DEFAULTS.exportTargetType),
        aiApiKey: Storage.get(CONFIG.STORAGE_KEYS.AI_API_KEY, ""),
        aiService: Storage.get(CONFIG.STORAGE_KEYS.AI_SERVICE, CONFIG.DEFAULTS.aiService),
        aiModel: Storage.get(CONFIG.STORAGE_KEYS.AI_MODEL, ""),
        aiBaseUrl: Storage.get(CONFIG.STORAGE_KEYS.AI_BASE_URL, ""),
        categories: Utils.parseAICategories(
            Storage.get(CONFIG.STORAGE_KEYS.AI_CATEGORIES, CONFIG.DEFAULTS.aiCategories)
        ),
    }),

    canStart: () => {
        if (!Storage.get(CONFIG.STORAGE_KEYS.BOOKMARK_AUTO_IMPORT_ENABLED, false)) return false;
        if (!BookmarkBridge.isExtensionAvailable()) return false;
        const settings = BookmarkAutoImporter.buildSettings();
        return settings.exportTargetType === "database" && !!(settings.apiKey && settings.databaseId);
    },

    ensureVisibilityListener: () => {
        if (BookmarkAutoImporter.visibilityListenerBound) return;
        document.addEventListener("visibilitychange", () => {
            if (!document.hidden && BookmarkAutoImporter.deferredWhileHidden) {
                BookmarkAutoImporter.deferredWhileHidden = false;
                Utils.runWhenBrowserIdle(() => {
                    // dsf P1 共识: 回调排队期间可能已被禁用, 执行前复核
                    if (!Storage.get(CONFIG.STORAGE_KEYS.BOOKMARK_AUTO_IMPORT_ENABLED, false)) return;
                    BookmarkAutoImporter.run();
                });
            }
        });
        BookmarkAutoImporter.visibilityListenerBound = true;
    },

    stopPolling: () => {
        // 清理 init 的 3s 延迟启动: 否则禁用后延迟回调仍会 run + 复活轮询(qwen P1 共识发现)
        if (BookmarkAutoImporter.initTimerId) {
            clearTimeout(BookmarkAutoImporter.initTimerId);
            BookmarkAutoImporter.initTimerId = null;
        }
        // 重置 hidden 推迟标记: 否则禁用后切回可见仍会经 visibilitychange 补跑同步
        BookmarkAutoImporter.deferredWhileHidden = false;
        if (BookmarkAutoImporter.timerId) {
            clearInterval(BookmarkAutoImporter.timerId);
            BookmarkAutoImporter.timerId = null;
        }
        const { SyncScheduler } = require("../adapter/SyncScheduler");
        SyncScheduler.stop("bookmark");
    },

    startPolling: (intervalMinutes) => {
        BookmarkAutoImporter.stopPolling();
        if (intervalMinutes > 0) {
            const { SyncScheduler } = require("../adapter/SyncScheduler");
            SyncScheduler.start("bookmark", intervalMinutes);
        }
    },

    normalizeBookmark: (bookmark = {}) => ({
        id: String(bookmark.id || "").trim(),
        title: String(bookmark.title || bookmark.url || "无标题书签").trim(),
        url: String(bookmark.url || "").trim(),
        folderPath: String(bookmark.folderPath || "").trim(),
        dateAdded: SyncState.normalizeTime(bookmark.dateAdded),
    }),

    buildSnapshotEntry: (bookmark, pageId = "") => {
        const normalized = BookmarkAutoImporter.normalizeBookmark(bookmark);
        return {
            ...normalized,
            pageId: String(pageId || "").trim(),
        };
    },

    // 自动同步写入审计（CWE-862 审计完整性，C1）。
    // 自动同步是系统级 actor 批量写/删 Notion，不经 OperationGuard.execute（会弹
    // ConfirmationDialog 阻塞批量），但必须留 OperationLog 审计痕迹——成功/失败都记，
    // 谁在何时建/更/归档了哪些页面可事后追溯。与归档 canExecute 闸门（3.7.7）互补：
    // 闸门管权限，审计管可观测性。
    // actor/source 经 context 注入以支持用户触发路径复用（ISS-20260724-011：导出路径
    // 传 actor="user"/source="bookmark-export"）；未传时保持自动同步默认值，
    // 向后兼容现有调用方。
    _auditAutoSync: (operation, status, context = {}) => {
        try {
            const { OperationLog } = require("../security");
            OperationLog.add({
                audit_event: OperationLog.inferAuditEvent(operation, status),
                actor: context.actor || "system",
                source: context.source || "bookmark-auto-sync",
                operationName: operation,
                status,
                context,
            });
        } catch (e) {
            console.warn("[LD-Notion] 自动同步审计写入失败:", e);
        }
    },

    getPageRichText: (page, propertyName) => {
        const richText = page?.properties?.[propertyName]?.rich_text;
        if (!Array.isArray(richText)) return "";
        return richText.map((item) => item?.plain_text || item?.text?.content || "").join("").trim();
    },

    getPageUrl: (page, propertyName) => String(page?.properties?.[propertyName]?.url || "").trim(),

    getPageDate: (page, propertyName) => SyncState.normalizeTime(page?.properties?.[propertyName]?.date?.start || ""),

    extractPageMeta: (page) => ({
        pageId: String(page?.id || "").trim(),
        bookmarkId: BookmarkAutoImporter.getPageRichText(page, "书签ID"),
        url: BookmarkAutoImporter.getPageUrl(page, "链接"),
        title: Utils.getPageTitle(page, "").trim(),
        folderPath: BookmarkAutoImporter.getPageRichText(page, "书签路径"),
        dateAdded: BookmarkAutoImporter.getPageDate(page, "收藏时间"),
        archived: !!page?.archived,
    }),

    fetchTrackedPages: async (databaseId, apiKey) => {
        const filter = {
            and: [
                { property: "来源", rich_text: { equals: "浏览器书签" } },
                { property: "来源类型", rich_text: { equals: "书签" } },
            ],
        };
        const pages = [];
        const seenCursors = new Set();
        const MAX_TRACKED_PAGES = 100;
        let cursor = null;
        let pageCount = 0;
        try {
            do {
                const response = await NotionAPI.queryDatabase(databaseId, filter, null, cursor, apiKey);
                pages.push(...(response?.results || []));
                pageCount++;
                const nextCursor = response?.has_more ? response.next_cursor : null;
                if (!nextCursor || seenCursors.has(nextCursor)) {
                    cursor = null;
                } else {
                    seenCursors.add(nextCursor);
                    cursor = nextCursor;
                }
            } while (cursor && pageCount < MAX_TRACKED_PAGES);
        } catch (error) {
            // 20260914: 手建库缺「来源/来源类型」属性时 Notion 查询 400(validation_error) ——
            // 返回空索引自举: 首轮导出经 Exporter 自动补建 schema, 后续轮次过滤恢复;
            // 硬失败反而永久阻断自动导入。非属性类错误原样上抛。
            if (/could not find property|validation/i.test(String(error?.message || ""))) return [];
            throw error;
        }
        return pages
            .map((page) => BookmarkAutoImporter.extractPageMeta(page))
            // F8 共识(归档复活): archived 页必须保留于索引中,
            // 否则用户在 Notion 归档的页面被当作不存在 → 下一轮自动同步重建页面。
            // 是否重建由 processBookmark 的 archived 分支决定。
            .filter((page) => page.pageId);
    },

    buildPageIndex: (pages = []) => {
        const byBookmarkId = new Map();
        const byUrl = new Map();
        const byPageId = new Map();
        for (const page of (pages || [])) {
            if (page.pageId) byPageId.set(page.pageId, page);
            if (page.bookmarkId && !byBookmarkId.has(page.bookmarkId)) {
                byBookmarkId.set(page.bookmarkId, page);
            }
            if (page.url && !byUrl.has(page.url)) {
                byUrl.set(page.url, page);
            }
        }
        return { byBookmarkId, byUrl, byPageId };
    },

    buildMinimalProperties: (bookmark) => {
        const { UrlValidator } = require("../security/UrlValidator");
        const normalized = BookmarkAutoImporter.normalizeBookmark(bookmark);
        const title = BookmarkExporter.normalizeText(normalized.title || "无标题书签", 2000) || "无标题书签";
        const bookmarkId = BookmarkExporter.normalizeText(normalized.id, 200);
        const safeUrl = UrlValidator.validatePageExternalUrl(normalized.url) ? normalized.url : null;
        const properties = {
            "标题": { title: [{ text: { content: title } }] },
            "链接": { url: safeUrl },
            "书签ID": { rich_text: bookmarkId ? [{ text: { content: bookmarkId } }] : [] },
            "来源": { rich_text: [{ text: { content: "浏览器书签" } }] },
            "来源类型": { rich_text: [{ text: { content: "书签" } }] },
            "书签路径": { rich_text: [{ text: { content: normalized.folderPath.substring(0, 2000) } }] },
        };
        if (normalized.dateAdded) properties["收藏时间"] = { date: { start: normalized.dateAdded } };
        return properties;
    },

    needsFullRefresh: (bookmark, snapshotEntry, pageMeta) => {
        if (!pageMeta) return true;
        if (!snapshotEntry) return false;
        return String(snapshotEntry.url || "") !== String(bookmark.url || "");
    },

    // P4 收敛(c06): 同 URL 不同 ID 的两书签共用一页(F9) —— 页面 书签ID 只属于先建页者。
    // 若该 id 仍在本次书签集中且 URL 相同, 则为共享页(记 unchanged); 否则视为接管(走 needsUpdate)。
    isSharedWithLiveBookmark: (bookmark, pageMeta, currentBookmarks = []) => {
        const owner = String(pageMeta?.bookmarkId || "").trim();
        if (!owner || owner === String(bookmark.id || "").trim()) return false;
        const url = String(bookmark.url || "").trim();
        if (currentBookmarks instanceof Map) {
            const ownerBookmark = currentBookmarks.get(owner);
            return Boolean(ownerBookmark && String(ownerBookmark.url || "").trim() === url);
        }
        return Array.isArray(currentBookmarks)
            && currentBookmarks.some((b) => String(b.id || "").trim() === owner && String(b.url || "").trim() === url);
    },

    needsUpdate: (bookmark, snapshotEntry, pageMeta) => {
        if (!pageMeta) return true;
        if (pageMeta.bookmarkId !== String(bookmark.id || "").trim()) return true;
        if (pageMeta.url !== String(bookmark.url || "").trim()) return true;
        if (!snapshotEntry) return false;
        if (String(snapshotEntry.title || "") !== String(bookmark.title || "").trim()) return true;
        if (String(snapshotEntry.folderPath || "") !== String(bookmark.folderPath || "").trim()) return true;
        return SyncState.normalizeTime(snapshotEntry.dateAdded) !== SyncState.normalizeTime(bookmark.dateAdded);
    },

    loadCurrentBookmarks: async () => {
        const tree = await BookmarkBridge.getBookmarkTree();
        const flattened = BookmarkExporter.flattenTree(tree);
        const unique = new Map();
        for (const rawBookmark of (flattened || [])) {
            const normalized = BookmarkAutoImporter.normalizeBookmark(rawBookmark);
            if (!normalized.id || !normalized.url) continue;
            unique.set(normalized.id, {
                ...rawBookmark,
                ...normalized,
                dateAdded: normalized.dateAdded || null,
            });
        }
        return Array.from(unique.values());
    },


    init: () => {
        if (!BookmarkAutoImporter.canStart()) return;
        BookmarkAutoImporter.ensureVisibilityListener();
        if (BookmarkAutoImporter.initTimerId) clearTimeout(BookmarkAutoImporter.initTimerId);
        BookmarkAutoImporter.initTimerId = setTimeout(() => {
            BookmarkAutoImporter.initTimerId = null;
            // 延迟窗口内可能已被禁用(stopPolling 已清理时此路不达; 双保险防竞态)
            if (!Storage.get(CONFIG.STORAGE_KEYS.BOOKMARK_AUTO_IMPORT_ENABLED, false)) return;
            Utils.runWhenBrowserIdle(() => {
                // glm P1 共识: idle 回调排队期间可能已被禁用(外层检查只覆盖 3s 延迟窗口)
                if (!Storage.get(CONFIG.STORAGE_KEYS.BOOKMARK_AUTO_IMPORT_ENABLED, false)) return;
                BookmarkAutoImporter.run();
            });
            const interval = Storage.get(
                CONFIG.STORAGE_KEYS.BOOKMARK_AUTO_IMPORT_INTERVAL,
                CONFIG.DEFAULTS.bookmarkAutoImportInterval
            );
            if (interval > 0) BookmarkAutoImporter.startPolling(interval);
        }, 3000);
    },
};

BookmarkAutoImporter.run = async () => {
    if (document.hidden) {
        BookmarkAutoImporter.deferredWhileHidden = true;
        return;
    }
    if (BookmarkAutoImporter.isRunning) return;
    if (SyncLock.isExporting) return;

    const settings = BookmarkAutoImporter.buildSettings();
    if (!BookmarkBridge.isExtensionAvailable()) {
        BookmarkAutoImporter.updateStatus("请先安装并启用书签桥接扩展");
        return { importedCount: 0, failedCount: 0, errors: ["请先安装并启用书签桥接扩展"] };
    }
    if (settings.exportTargetType !== "database") {
        BookmarkAutoImporter.updateStatus("浏览器书签自动同步仅支持导出到 Notion 数据库");
        return { importedCount: 0, failedCount: 0, errors: ["浏览器书签自动同步仅支持导出到 Notion 数据库"] };
    }
    if (!settings.apiKey || !settings.databaseId) {
        BookmarkAutoImporter.updateStatus("请先配置 Notion API Key 和数据库 ID");
        return { importedCount: 0, failedCount: 0, errors: ["请先配置 Notion API Key 和数据库 ID"] };
    }

    const now = Date.now();
    if (now - BookmarkAutoImporter.lastRunAt < BookmarkAutoImporter.minimumRunGapMs) return;
    BookmarkAutoImporter.lastRunAt = now;
    BookmarkAutoImporter.isRunning = true;
    // v3.14.6 (CC-04): 跨 tab 租约 —— 双 tab 同刻 run 仅一方建页; TTL 兜底防崩溃锁泄漏
    // 三模型共识(P1): acquireLease 抛错必须复位 isRunning, 否则自动同步永久瘫痪
    let lease = null;
    try {
        lease = await SyncLock.acquireLease(CONFIG.STORAGE_KEYS.AUTO_SYNC_LEASE);
    } catch (error) {
        BookmarkAutoImporter.isRunning = false;
        // qwen P1 共识: isExporting 在租约成功后才置位(下方), 此路径从未持有 ——
        // 无条件清 false 会误释放并发导出已置位的互斥(与 AutoImporter 同型)
        console.error("[LD-Notion] 浏览器书签自动同步获取租约失败:", error);
        BookmarkAutoImporter.updateStatus("❌ 获取同步租约失败，本轮跳过");
        return;
    }
    if (!lease) {
        BookmarkAutoImporter.isRunning = false;
        BookmarkAutoImporter.updateStatus("⏸ 其他标签页正在同步浏览器书签，本轮跳过");
        return;
    }
    // v3.14.6 (CC-03): 占用导出互斥(租约获证后), 防手动/AI/自动并发交错; finally 复位
    // P4 收敛(c06): 记录本 run 是否由自己置位 —— await 租约期间并发导出可能已置位,
    // finally 无条件清零会误清其互斥(与 releaseLease/acquireLease 失败路径同口径)
    const exportMutexAcquired = SyncLock.isExporting !== true;
    SyncLock.isExporting = true;
    // 持有期间每 30s 续约(少于 180s TTL, 防中途过期被抢占)
    // S1: 续约失配(租约被其他 tab 抢占)置 leaseLost 中止本轮, 防双持有并发同步
    let leaseLost = false;
    const renewTimer = setInterval(() => {
        // dsf P1 共识: 续约抛错必须视为失租, 否则异常逃逸且 leaseLost 永不置位
        let renewed;
        try {
            renewed = SyncLock.renewLease(CONFIG.STORAGE_KEYS.AUTO_SYNC_LEASE, lease);
        } catch (renewError) {
            console.warn("[LD-Notion] 浏览器书签自动同步续约失败:", renewError);
            renewed = false;
        }
        if (!renewed) {
            leaseLost = true;
            clearInterval(renewTimer);
        }
    }, 30000);
    const attemptAt = Date.now();
    // ISS-20260728-018 (OBS-002): 自动同步批量结构化 trace —— 聚合 lastStats + 状态 + 耗时,
    // 泛化 AgentTrace 模式到非 AI 业务路径(GM FIFO rotate)。批级观测,与逐项 OperationLog 互补。
    // try/catch 块外声明,catch 路径也可 persist(成功/异常均落盘)。
    const { BatchTrace } = require("../security");
    // IMP-M15: 提前初始化 batchTrace 与累计计数，确保前置建库/加载异常时也落盘 trace 并保留已有进度计数
    const batchTrace = BatchTrace.create({
        operation: "bookmark-auto-sync",
        source: "bookmark-auto-sync",
        actor: "system",
        itemTotal: 0,
    });
    let created = 0;
    let updated = 0;
    let archived = 0;
    let unchanged = 0;
    let failed = 0;
    const failedErrors = [];
    // v3.14.17 (P0-4): 权限不足跳过独立计数——与 failed 区分,聚合提示而非静默丢弃
    let deniedCount = 0;

    try {
        SyncState.updateBookmarkState({
            lastAttemptAt: attemptAt,
            lastOutcome: "running",
            lastError: "",
            lastStats: {},
        });
        BookmarkAutoImporter.updateStatus("📧 正在同步浏览器书签...");

        // v3.14.6 (AUD-ARCH-10): 移除冗余 SyncCoordinator.sync 预拉取 —— 结果仅查 error、
        // newItems 弃用, 随后自行全量对账(冗余拉取+过滤语义旁路); 过滤由 DedupStore 落账承担
        const setupResult = await BookmarkExporter.setupDatabaseProperties(settings.databaseId, settings.apiKey);
        if (!setupResult.success) {
            // v3.14.13 (M3): 透传认证终态标记 + authCode——token 失效最常见的首触点
            // (GET /databases 401)此前被包装成普通 Error, 外层 catch 的 authCode 分支恒不可达。
            const setupError = new Error(`数据库配置失败: ${setupResult.error}`);
            if (setupResult.isAuthTerminal === true) {
                setupError.isAuthTerminal = true;
                setupError.authCode = setupResult.authCode || "unauthorized";
            }
            throw setupError;
        }

        const previousState = SyncState.getBookmarkState();
        const previousSnapshot = previousState?.snapshot && typeof previousState.snapshot === "object"
            ? previousState.snapshot
            : {};
        const currentBookmarks = await BookmarkAutoImporter.loadCurrentBookmarks();
        const currentMap = new Map(currentBookmarks.map((bookmark) => [String(bookmark.id), bookmark]));
        const trackedPages = await BookmarkAutoImporter.fetchTrackedPages(settings.databaseId, settings.apiKey);
        // pageIndex 是页面对象索引（byBookmarkId/byUrl/byPageId），非遍历序号。
        // 此前命名 index 与 processBookmark/processDeleted 的 itemIndex 参数混淆，
        // 导致 delay 条件 `index < length-1` 引用对象（NaN）恒 false、REQUEST_DELAY 失效（ISS 修正）。
        const pageIndex = BookmarkAutoImporter.buildPageIndex(trackedPages);
        // v3.14.6 (CC-08): 批次内同 URL 先行声明 —— F9 的 byUrl 检查在并发批次内双方均查空,
        // 同批两个同 URL 书签可双建页; 声明(url → {bookmarkId, promise})同步登记,
        // 后续项 await 先建者的 pageId 共用页面(处理完批次清空)
        const pendingUrlClaim = new Map();
        const nextSnapshot = {};
        const delay = Storage.get(CONFIG.STORAGE_KEYS.REQUEST_DELAY, CONFIG.DEFAULTS.requestDelay);
        const enrichContext = { aiUsedCount: 0, aiMaxItems: 20 };

        batchTrace.itemTotal = currentBookmarks.length;

        // 分批并发处理（每批 3 个，避免 Notion API 速率限制）
        const CONCURRENCY = 3;
        // v3.14.6 (DC-004): run 级 batch —— markItemSeen 落账缓存化, 结束单次 flush(写侧 O(N²)→O(N));
        // try/finally 保证异常路径也 flush
        const { DedupStore } = require("../storage");
        const { OperationLog: OpLogBatch } = require("../security");
        DedupStore.beginBatch("bookmark");
        OpLogBatch.beginBatch();
        try {
        // F7 共识(watermark 只按成功项推进): 失败项不推进 → 下轮保留重试机会。
        const successfulIds = new Set();
        // v3.14.13 (P1-3): 认证终态错误 fail-fast——逐项重试只会重复注定失败的请求
        // (401 风暴), 检测到 isAuthTerminal 标记即中止整批, 保留用户可见状态待修复 token。
        let authAborted = false;
        let authAbortError = null;
        const processInBatches = async (items, processor) => {
            for (let i = 0; i < items.length && !authAborted && !leaseLost; i += CONCURRENCY) {
                const batch = items.slice(i, i + CONCURRENCY);
                const results = await Promise.allSettled(batch.map((item) => processor(item, i + batch.indexOf(item))));
                for (const result of results) {
                    if (result.status === "rejected") {
                        if (result.reason && result.reason.isAuthTerminal === true) {
                            authAborted = true;
                            authAbortError = result.reason;
                            break;
                        }
                        console.error("[LD-Notion] 批量处理失败:", result.reason);
                    }
                }
            }
        };

        const processBookmark = async (bookmark, itemIndex) => {
            // S1: 租约已失(他 tab 接管)则不再开工新项, 缩小双持有写窗口
            if (leaseLost) return;
            const bookmarkId = String(bookmark.id);
            const snapshotEntry = previousSnapshot[bookmarkId] || null;
            let pageMeta = pageIndex.byBookmarkId.get(bookmarkId)
                || pageIndex.byUrl.get(bookmark.url)
                || (snapshotEntry?.pageId ? pageIndex.byPageId.get(snapshotEntry.pageId) : null);
            // v3.14.6 (CC-08): 本项声明回调(创建失败/完成时决议, 防 await 方悬挂)
            let claimResolve = null;
            // P4 收敛(c06): 失败审计操作名随分支变化(默认建页, 更新分支改 updatePage)
            let auditOp = "createDatabasePage";

            let performedNetwork = false;
            try {
                // v3.14.13 (P1-3): 每项开工前重读 token——buildSettings 快照在 OAuth 续签后
                // 失效, 快照整轮复用导致后续项 401+续签风暴(对齐 export/index.js:886 模式)。
                settings.apiKey = NotionOAuth.getAccessToken("");
                // F8 共识(归档复活): 命中已归档页时跳过重建(用户主动归档 = 删除意图),
                // 不创建新页、不更新,保留 snapshot 避免下轮再次命中。
                if (pageMeta?.archived) {
                    unchanged++;
                    successfulIds.add(bookmarkId);
                    nextSnapshot[bookmarkId] = BookmarkAutoImporter.buildSnapshotEntry(bookmark, pageMeta.pageId);
                    return;
                }
                if (!pageMeta) {
                    // v3.14.6 (CC-08): 批次内声明命中检查(先于 F9, 并发双方均建页前)
                    const claim = bookmark.url ? pendingUrlClaim.get(bookmark.url) : null;
                    if (claim && claim.bookmarkId !== bookmarkId) {
                        const claimedPageId = await claim.promise;
                        if (claimedPageId) {
                            unchanged++;
                            successfulIds.add(bookmarkId);
                            nextSnapshot[bookmarkId] = BookmarkAutoImporter.buildSnapshotEntry(bookmark, claimedPageId);
                            return;
                        }
                    }
                    // F9 共识(同 URL 并发竞态): 批次内先完成者已回填 byUrl 索引,
                    // 同 URL 不同 id 的第二书签不再建页(避免 id 乒乓双页),记 unchanged 并共用页面。
                    const rivalByUrl = bookmark.url ? pageIndex.byUrl.get(bookmark.url) : null;
                    if (rivalByUrl && rivalByUrl.bookmarkId !== bookmarkId && rivalByUrl.pageId) {
                        unchanged++;
                        successfulIds.add(bookmarkId);
                        nextSnapshot[bookmarkId] = BookmarkAutoImporter.buildSnapshotEntry(bookmark, rivalByUrl.pageId);
                        return;
                    }
                    // v3.14.6 (CC-08): 同步登记声明(首个 await 之前), 同批后续项命中即共享
                    if (bookmark.url) {
                        const claimPromise = new Promise((resolve) => { claimResolve = resolve; });
                        pendingUrlClaim.set(bookmark.url, { bookmarkId, promise: claimPromise });
                    }
                    BookmarkAutoImporter.updateStatus(`📄 正在新增书签 (${itemIndex + 1}/${currentBookmarks.length}): ${bookmark.title}`);
                    // createDatabasePage 是 level 1 写操作，自动同步不可裸调 NotionAPI（C1 审计完整性）。
                    // canExecute 非阻塞（只查 permissionLevel，不弹 dialog），权限不足跳过并记审计。
                    const { OperationGuard } = require("../security");
                    if (!OperationGuard.canExecute("createDatabasePage")) {
                        BookmarkAutoImporter._auditAutoSync("createDatabasePage", "denied",
                            { bookmarkId, itemName: bookmark.title, reason: "权限不足：自动同步建页需 level≥1" });
                        deniedCount++;
                        // F1: 声明已登记必须决议(null), 否则同批同 URL await 方永久悬挂(run 卡死)
                        if (claimResolve) claimResolve(null);
                        if (snapshotEntry) nextSnapshot[bookmarkId] = snapshotEntry;
                        return;
                    }
                    performedNetwork = true;
                    const enriched = await BookmarkExporter.enrichBookmark(bookmark, settings, enrichContext);
                    const page = await NotionAPI.request("POST", "/pages", {
                        parent: { database_id: settings.databaseId },
                        properties: BookmarkExporter.buildProperties(enriched),
                    }, settings.apiKey);
                    pageMeta = {
                        pageId: String(page?.id || "").trim(),
                        bookmarkId,
                        url: bookmark.url,
                        title: bookmark.title,
                        folderPath: bookmark.folderPath,
                        dateAdded: SyncState.normalizeTime(bookmark.dateAdded),
                    };
                    // v3.14.6 (CC-08): 建页成功后决议声明, 批次内同 URL 后续项共享此页
                    if (claimResolve) claimResolve(pageMeta.pageId);
                    BookmarkAutoImporter._auditAutoSync("createDatabasePage", "success",
                        { pageId: pageMeta.pageId, bookmarkId, itemName: bookmark.title, databaseId: settings.databaseId });
                    // F10 共识(自动不污染手动): 仅新创建页才写入手动导入去重集合;
                    // updated/unchanged 分支不标记 → 用户清除手动记录后不会被下一轮自动同步重新填满。
                    BookmarkExporter.markExported(bookmark.url);
                    // F6 落账补全(全盘审计 find 8) & IMP-H23: 直接调用 DedupStore.markSeen 落账，
                    // 消除 bridge -> adapter 循环依赖边且与 SyncCoordinator.markItemSeen 语义完全等价。
                    DedupStore.markSeen("bookmark", `bookmark:${bookmarkId}`);
                    created++;
                    successfulIds.add(bookmarkId);
                } else if (!BookmarkAutoImporter.isSharedWithLiveBookmark(bookmark, pageMeta, currentMap)
                    && BookmarkAutoImporter.needsUpdate(bookmark, snapshotEntry, pageMeta)) {
                    BookmarkAutoImporter.updateStatus(`📧 正在更新书签 (${itemIndex + 1}/${currentBookmarks.length}): ${bookmark.title}`);
                    auditOp = "updatePage";
                    // updatePage 是 level 1 写操作，同样过 canExecute 闸门 + 审计（C1）。
                    const { OperationGuard } = require("../security");
                    if (!OperationGuard.canExecute("updatePage")) {
                        BookmarkAutoImporter._auditAutoSync("updatePage", "denied",
                            { pageId: pageMeta.pageId, bookmarkId, itemName: bookmark.title, reason: "权限不足：自动同步更新需 level≥1" });
                        deniedCount++;
                        nextSnapshot[bookmarkId] = snapshotEntry || BookmarkAutoImporter.buildSnapshotEntry(bookmark, pageMeta.pageId);
                        return;
                    }
                    performedNetwork = true;
                    const properties = BookmarkAutoImporter.needsFullRefresh(bookmark, snapshotEntry, pageMeta)
                        ? BookmarkExporter.buildProperties(await BookmarkExporter.enrichBookmark(bookmark, settings, enrichContext))
                        : BookmarkAutoImporter.buildMinimalProperties(bookmark);
                    await NotionAPI.updatePage(pageMeta.pageId, properties, settings.apiKey);
                    BookmarkAutoImporter._auditAutoSync("updatePage", "success",
                        { pageId: pageMeta.pageId, bookmarkId, itemName: bookmark.title });
                    updated++;
                    successfulIds.add(bookmarkId);
                } else {
                    unchanged++;
                    successfulIds.add(bookmarkId);
                }

                const pageId = pageMeta?.pageId || snapshotEntry?.pageId || "";
                const syncedMeta = {
                    pageId,
                    bookmarkId,
                    url: bookmark.url,
                    title: bookmark.title,
                    folderPath: bookmark.folderPath,
                    dateAdded: SyncState.normalizeTime(bookmark.dateAdded),
                };
                if (pageId) pageIndex.byPageId.set(pageId, syncedMeta);
                pageIndex.byBookmarkId.set(bookmarkId, syncedMeta);
                if (syncedMeta.url) pageIndex.byUrl.set(syncedMeta.url, syncedMeta);
                nextSnapshot[bookmarkId] = BookmarkAutoImporter.buildSnapshotEntry(bookmark, pageId);
            } catch (error) {
                // v3.14.6 (CC-08): 失败决议 null, 防同批 await 方悬挂
                if (claimResolve) claimResolve(null);
                // v3.14.13 (P1-3): 认证终态错误(401/403)不吞——抛原 error 让 processInBatches
                // fail-fast 中止整批, 避免剩余项重复注定失败的请求(仅信 isAuthTerminal 标记,
                // 消息子串会误杀瞬态续签失败, 对齐 export/index.js:810 模式); 原 error 携带
                // authCode 供外层 catch 按场景分支文案。
                if (error && error.isAuthTerminal === true) {
                    throw error;
                }
                console.error(`[LD-Notion] 浏览器书签自动同步失败: ${bookmark.title || bookmark.url}`, error);
                // P4 收敛(c06): 共用 catch 的审计操作名须与分支一致——否则更新失败被记成建页失败
                BookmarkAutoImporter._auditAutoSync(auditOp, "failed",
                    { bookmarkId, itemName: bookmark.title || bookmark.url, reason: String(error?.message || error) });
                failed++;
                if (failedErrors.length < 20) {
                    failedErrors.push(String(error?.message || error));
                }
                if (snapshotEntry) {
                    nextSnapshot[bookmarkId] = snapshotEntry;
                }
            }

            if (performedNetwork && delay > 0 && itemIndex < currentBookmarks.length - 1) {
                await Utils.sleep(delay);
            }
        };

        await processInBatches(currentBookmarks, processBookmark);
        // v3.14.6 (CC-08): 批次完成清空声明(索引已回填, 声明使命结束)
        pendingUrlClaim.clear();
        // 三模型共识(P1 数据丢失): 同轮「删除旧书签 + 新增同 URL 书签」时, 新书签经 byUrl
        // 接管旧页, 旧 id 的归档会连带归档该页 → 新书签快照指向 archived 页, 下轮 F8
        // 命中 archived 分支永久跳过(静默丢数据)。归档前排除已被当前项接管的页面。
        const claimedPageIds = new Set();
        for (const b of currentBookmarks) {
            const entry = nextSnapshot[String(b.id)];
            if (entry?.pageId) claimedPageIds.add(entry.pageId);
        }
        // 批量回写已导出映射（DISCOVER P3 同类修复）：processBookmark 内 markExported 仅 mutate 内存缓存，
        // 批次全部完成后单次 flush，写侧从 O(N²)→O(N)。flush 内有 if(cache) 守卫，未 mutate 的缓存为 null 不写。
        // v3.14.13 (H1): 必须在 fail-fast 抛错前落盘——已成功项的导出事实(不可再生)仅存内存,
        // 页面重载后丢失 → 手动导出去重失效 → 重复建页(与 BookmarkExporter.js:694 中止先行 flush 约定对齐)。
        BookmarkExporter.flushExported();
        // v3.14.13 (P1-3): fail-fast 后抛原错误(带 authCode), 外层 catch 按场景分支文案,
        // 用户可见「token 无效」而非静默成功。
        if (authAborted) {
            throw authAbortError;
        }
        if (leaseLost) {
            throw new Error("同步租约已被其他标签页接管，本轮浏览器书签自动同步中止");
        }

        const prevKeys = Object.keys(previousSnapshot);
        // F-04 防雪崩归档保护：历史非空(>=3)但当前书签树为空时拒绝整库归档，防桥接异常或伪造空树误删
        if (prevKeys.length >= 3 && currentBookmarks.length === 0) {
            throw new Error("检测到书签树异常为空（防雪崩保护已中止本轮归档，保留已有快照与页面）");
        }
        const deletedIds = prevKeys.filter((bookmarkId) => !currentMap.has(bookmarkId));

        const processDeleted = async (bookmarkId, itemIndex) => {
            // S1: 租约已失(他 tab 接管)则不再开工新项, 缩小双持有写窗口
            if (leaseLost) return;
            const snapshotEntry = previousSnapshot[bookmarkId];
            const pageMeta = (snapshotEntry?.pageId ? pageIndex.byPageId.get(snapshotEntry.pageId) : null)
                || pageIndex.byBookmarkId.get(bookmarkId)
                || (snapshotEntry?.url ? pageIndex.byUrl.get(snapshotEntry.url) : null);

            if (!pageMeta?.pageId) {
                archived++;
                return;
            }
            // 页面已被本轮新书签接管(同 URL): 只移除旧 id 快照, 绝不归档他人在用的页面
            if (claimedPageIds.has(pageMeta.pageId)) {
                return;
            }

            try {
                // v3.14.13 (P1-3): 归档阶段每项开工前重读 token(OAuth 续签后快照失效),
                // 与 processBookmark 对齐——过期快照直发 401 后重读可自愈, 不再整轮复用失效值。
                settings.apiKey = NotionOAuth.getAccessToken("");
                const itemLabel = snapshotEntry?.title || snapshotEntry?.url || bookmarkId;
                BookmarkAutoImporter.updateStatus(`🗃️ 正在归档已删除书签 (${itemIndex + 1}/${deletedIds.length}): ${itemLabel}`);
                // deletePage 是 level 2 危险操作（DANGEROUS_OPERATIONS），自动同步循环不可绕过
                // OperationGuard 裸调 NotionAPI.deletePage（CWE-862/639 授权绕过）。
                // 此处不调用 OperationGuard.execute（会弹 ConfirmationDialog 阻塞批量循环），
                // 但必须过 canExecute 权限闸门：权限不足则跳过归档并记审计，绝不裸调。
                // lazy require 避免加载期环（security→api，运行时整张图已加载）。
                const { OperationGuard, OperationLog } = require("../security");
                if (!OperationGuard.canExecute("deletePage")) {
                    // v3.14.6 (XN-06): 统一构造器(phase=precheck)
                    OperationGuard.auditDenied("deletePage", {
                        pageId: pageMeta.pageId,
                        bookmarkId,
                        itemName: itemLabel,
                        actor: "system",
                        source: "bookmark-auto-sync",
                        trigger: "auto_sync_archive",
                    }, { phase: "precheck", reason: "权限不足：自动归档需 level≥2" });
                    // L3: 与 create/update 口径对齐 —— 权限跳过计入 deniedCount 而非 failed,
                    // 下轮重试语义不变, 用户可见「N 项因权限不足跳过」而非误报「失败」
                    deniedCount++;
                    nextSnapshot[bookmarkId] = snapshotEntry;
                    return;
                }
                await NotionAPI.deletePage(pageMeta.pageId, settings.apiKey);
                BookmarkAutoImporter._auditAutoSync("deletePage", "success",
                    { pageId: pageMeta.pageId, bookmarkId, itemName: snapshotEntry?.title || snapshotEntry?.url || bookmarkId });
                archived++;
            } catch (error) {
                // v3.14.13 (M4): 认证终态错误向上抛——processInBatches 的 rejected 检查捕获后
                // authAborted → 中止归档批次, 删除项不再逐项 401 风暴(与 processBookmark 对齐)。
                if (error && error.isAuthTerminal === true) throw error;
                console.error(`[LD-Notion] 浏览器书签归档失败: ${snapshotEntry?.title || snapshotEntry?.url || bookmarkId}`, error);
                BookmarkAutoImporter._auditAutoSync("deletePage", "failed",
                    { pageId: pageMeta?.pageId, bookmarkId, itemName: snapshotEntry?.title || snapshotEntry?.url || bookmarkId, reason: String(error?.message || error) });
                failed++;
                if (failedErrors.length < 20) {
                    failedErrors.push(String(error?.message || error));
                }
                nextSnapshot[bookmarkId] = snapshotEntry;
            }

            if (delay > 0 && itemIndex < deletedIds.length - 1) {
                await Utils.sleep(delay);
            }
        };

        await processInBatches(deletedIds, (id, idx) => processDeleted(id, idx));

        // P4 收敛(c06): 归档阶段同样可能触发认证终态错误/失租 —— 不检查会落盘快照并报「同步完成」,
        // 静默掩盖 token 失效(与建改阶段 581/586 同口径)。未归档项仍保留在 nextSnapshot, 下轮重试。
        if (authAborted) {
            throw authAbortError;
        }
        if (leaseLost) {
            throw new Error("同步租约已被其他标签页接管，本轮浏览器书签自动同步中止");
        }

        SyncState.updateBookmarkState({
            snapshot: nextSnapshot,
            // F7 共识: watermark 仅由成功项推进(created/updated/unchanged),
            // 失败项保留在增量窗口内下轮重试。
            watermark: SyncState.buildWatermark(
                currentBookmarks.filter((b) => successfulIds.has(String(b.id))),
                (bookmark) => bookmark.dateAdded,
                (bookmark) => bookmark.id
            ),
            lastAttemptAt: attemptAt,
            lastSuccessAt: (created + updated + archived) > 0
                ? Date.now()
                : (failed === 0 ? Date.now() : previousState.lastSuccessAt || 0),
            lastOutcome: failed > 0 ? "partial" : "success",
            lastError: failed > 0 ? (failedErrors[0] || `部分失败 (${failed} 项)`) : "",
            lastStats: {
                created,
                updated,
                archived,
                unchanged,
                failed,
                // F3: P0-4 的 deniedCount 须同落持久化, 否则同步中心读态丢失 denied 计数
                denied: deniedCount,
            },
        });

        // ISS-20260728-018 (OBS-002): 批量 trace 落盘 —— 聚合 created/updated/archived/
        // unchanged/failed/denied 细分计数 + 批级状态。per-item 明细由逐项 OperationLog 承担,
        // 本 trace 记批级结构(与 AI 路径 AgentTrace 对等的业务侧观测)。
        BatchTrace.persist(batchTrace, failed > 0 ? "partial" : "completed", {
            created, updated, archived, unchanged, failed, denied: deniedCount,
        });

        if (created === 0 && updated === 0 && archived === 0 && failed === 0 && deniedCount === 0) {
            BookmarkAutoImporter.updateStatus(`✅ 浏览器书签已同步，无新增变更 (${new Date().toLocaleTimeString()})`);
            return { importedCount: 0, failedCount: 0, errors: [] };
        }

        // v3.14.17 (P0-4): 权限不足聚合提示——不再静默丢弃(仅审计日志可见)
        const deniedMsg = deniedCount > 0 ? `，${deniedCount} 项因权限不足跳过（可在设置中提升权限级别）` : "";
        BookmarkAutoImporter.updateStatus(
            `✅ 浏览器书签自动同步完成: 新增 ${created}，更新 ${updated}，归档 ${archived}，无变更 ${unchanged}`
            + `${failed > 0 ? `，失败 ${failed}` : ""}${deniedMsg}`
            + ` (${new Date().toLocaleTimeString()})`
        );

        if ((created + updated + archived) > 0 && typeof GM_notification === "function") {
            GM_notification({
                title: "浏览器书签自动同步完成",
                text: `新增 ${created}，更新 ${updated}，归档 ${archived}${failed > 0 ? `，失败 ${failed}` : ""}${deniedMsg}`,
                timeout: 5000,
            });
        }
        // odyssey-debug 20260913: errors 契约对齐(debug-notes-017)
        return {
            importedCount: created + updated + archived,
            failedCount: failed,
            isAuthTerminal: false,
            errors: failedErrors,
        };
        } finally {
            // v3.14.6 (DC-004) & IMP-H16: 结束 batch —— 异常路径也单次 flush
            try { OpLogBatch.endBatch(); } catch (e) { console.warn("[LD-Notion] OperationLog.endBatch 异常:", e); }
            DedupStore.endBatch("bookmark");
        }
    } catch (error) {
        console.error("[LD-Notion] 浏览器书签自动同步出错:", error);
        // ISS-20260728-018 (OBS-002) & IMP-M15: 异常路径同样落盘 trace 并透传已累计计数
        if (batchTrace) {
            BatchTrace.recordError(batchTrace, error);
            BatchTrace.persist(batchTrace, "failed", {
                created, updated, archived, unchanged, failed, denied: deniedCount,
            });
        }
        SyncState.updateBookmarkState({
            lastAttemptAt: attemptAt,
            lastOutcome: "error",
            lastError: error?.message || String(error),
            lastStats: (created || updated || archived || unchanged || failed || deniedCount)
                ? { created, updated, archived, unchanged, failed, denied: deniedCount }
                : {},
        });
        // v3.14.13 (三模型共识): 按 authCode 分支——用户看到裸 401 文案无法区分场景
        const authCode = String(error?.authCode || "").toLowerCase();
        let statusText = `❌ 浏览器书签自动同步出错: ${error.message}`;
        if (authCode === "empty_token") {
            statusText = "❌ 浏览器书签自动同步出错: 未读取到已保存的 API Key，请重新保存（或重新 OAuth 一键授权）";
        } else if (authCode === "unauthorized" || authCode === "invalid_bearer_token") {
            statusText = "❌ 浏览器书签自动同步出错: Notion 拒绝了该 API Key（可能已失效或复制不完整），请重新复制保存或重新 OAuth 授权";
        }
        BookmarkAutoImporter.updateStatus(statusText);
        // odyssey-debug 20260913: 吞错面收敛 — 经 errors 上抛供按钮红显，并透传认证终态标记防止调度器无效重试
        const isAuthTerminal = Boolean(
            error?.isAuthTerminal === true
            || authCode === "empty_token"
            || authCode === "unauthorized"
            || authCode === "invalid_bearer_token"
        );
        return { importedCount: 0, failedCount: 0, isAuthTerminal, errors: [statusText.replace(/^❌\s*/, "")] };
    } finally {
        clearInterval(renewTimer);
        SyncLock.releaseLease(CONFIG.STORAGE_KEYS.AUTO_SYNC_LEASE, lease);
        // v3.14.6 (CC-03): 复位互斥(仅当本次由自己置位)
        if (exportMutexAcquired) SyncLock.isExporting = false;
        BookmarkAutoImporter.isRunning = false;
        // 20260914: 补 emit bookmarks:updated —— 收藏列表唯一自动重渲染触发是 bookmarks:updated
        // (main-ui.js 订阅链), 仅发 sync:center-summary-updated 时计数/徽标冻结
        emit("bookmarks:updated");
        emit("sync:center-summary-updated");
    }
};

// 反转依赖自注册到 SyncScheduler（消除 adapter <-> bridge 跨层环；Thunk 保留 spy 可拦截性）
require("../adapter/SyncScheduler").SyncScheduler.registerRunner("bookmark", () => BookmarkAutoImporter.run());

module.exports = { BookmarkAutoImporter };
