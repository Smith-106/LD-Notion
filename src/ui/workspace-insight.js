"use strict";

// src/ui/workspace-insight.js — 工作区视图/同步中心 UI 门面与 31 方法向后兼容转发壳。
// 领域逻辑（产物合成、AI 洞察/草稿、受守卫 Notion 发布、导出账本对账、同步模型）已下沉至 src/workspace/。

const { CONFIG, MSG } = require("../config");
const { Utils } = require("../utils");
const { Storage, SyncState } = require("../storage");
const { NotionOAuth } = require("../auth");
const { ConfirmationDialog } = require("../security");
const { WorkspaceService } = require("../extract");
const { AutoImporter } = require("../import");
const { BookmarkAutoImporter } = require("../bridge");
const { ChatUI } = require("./ai-chat-ui");
const {
    buildWorkspaceArtifact,
    generateWorkspaceAI,
    publishWorkspaceToNotion,
    reconcileWorkspaceExports,
} = require("../workspace");

// 惰性获取 UI 避免与 main-ui.js 形成加载期环
let _UI = null;
const UI = () => {
    if (!_UI) _UI = require("./main-ui").UI;
    return _UI;
};

// 动态属性查找 Thunk 集合：保持单测 vi.spyOn(UI, "...") 与 legacy harness 覆写 100% 可拦截
const createUIHooks = () => ({
    getViewPct: (c, t) => UI().getViewPct(c, t),
    buildFallbackSummary: (m) => UI().buildWorkspaceInsightFallbackSummary(m),
    buildInsightMarkdown: (m, s) => UI().buildWorkspaceInsightMarkdown(m, s),
    buildActionLabel: (a) => UI().buildWorkspaceConnectionCandidateActionLabel(a),
    buildWorkflow: (c, d) => UI().buildWorkspaceConnectionCandidateWorkflow(c, d),
    buildAIPrompt: (c) => UI().buildWorkspaceConnectionCandidateAIPrompt(c),
    buildAIDraft: (c, s) => UI().buildWorkspaceConnectionCandidateAIDraft(c, s),
    buildTitle: (c, i, d) => UI().buildWorkspaceConnectionCandidateTitle(c, i, d),
    buildMarkdown: (c, t, d) => UI().buildWorkspaceConnectionCandidateMarkdown(c, t, d),
    buildDatabaseProperties: (db, tp, c, ct, d) => UI().buildWorkspaceConnectionCandidateDatabaseProperties(db, tp, c, ct, d),
    getSchemaDefinition: () => UI().getWorkspaceConnectionCandidateSchemaDefinition(),
    ensureDatabaseSchema: (dbId, key, db) => UI().ensureWorkspaceConnectionCandidateDatabaseSchema(dbId, key, db),
    formatSyncDateTime: (ts, empty) => UI().formatSyncDateTime(ts, empty),
    formatSyncWatermarkLabel: (wm, empty) => UI().formatSyncWatermarkLabel(wm, empty),
    getSyncOutcomeMeta: (o) => UI().getSyncOutcomeMeta(o),
    buildSyncStatsText: (k, s) => UI().buildSyncStatsText(k, s),
});

const renderEmptyBox = (title, text) => `
    <div class="ldb-view-empty">
        <div class="ldb-view-empty-title">${Utils.escapeHtml(title)}</div>
        <div class="ldb-view-empty-text">${Utils.escapeHtml(text)}</div>
    </div>
`;

const renderLinkRows = (items, emptyText, getLeft, getRight) => (
    items.length > 0
        ? `<div class="ldb-view-link-graph">${items.map((item) => `
            <div class="ldb-view-link-row">
                <div class="ldb-view-link-path">${Utils.escapeHtml(getLeft(item))}</div>
                <div class="ldb-view-link-count">${Utils.escapeHtml(getRight(item))}</div>
            </div>
        `).join("")}</div>`
        : `<div class="ldb-view-empty-text">${Utils.escapeHtml(emptyText)}</div>`
);

const renderTimelineRows = (items, emptyText, getWidthPct, getValueText) => (
    items.length > 0
        ? `<div class="ldb-view-timeline">${items.map((item) => `
            <div class="ldb-view-timeline-item">
                <div class="ldb-view-timeline-label">${Utils.escapeHtml(String(item.label || ""))}</div>
                <div class="ldb-view-bar-track"><div class="ldb-view-bar-fill" style="width: ${getWidthPct(item)}%;"></div></div>
                <div class="ldb-view-timeline-value">${Utils.escapeHtml(String(getValueText(item)))}</div>
            </div>
        `).join("")}</div>`
        : `<div class="ldb-view-empty-text">${Utils.escapeHtml(emptyText)}</div>`
);

const withButtonBusy = async (btn, busyText, idleText, fn) => {
    if (btn) { btn.disabled = true; btn.textContent = busyText; }
    try { return await fn(); } finally {
        if (btn) { btn.disabled = false; btn.textContent = idleText; }
    }
};

const triggerBlobDownload = ({ content, mimeType, filename, unsupportedMessage, successMessage }) => {
    const objectUrlApi = (typeof window !== "undefined" && window.URL && typeof window.URL.createObjectURL === "function")
        ? window.URL
        : (typeof URL !== "undefined" && typeof URL.createObjectURL === "function" ? URL : null);
    if (!objectUrlApi) {
        throw new Error(unsupportedMessage);
    }

    const blob = new Blob([content], { type: mimeType });
    const href = objectUrlApi.createObjectURL(blob);
    try {
        const link = document.createElement("a");
        link.href = href;
        link.download = filename;
        link.style.display = "none";
        document.body.appendChild(link);
        link.click();
        if (typeof link.remove === "function") link.remove();
        UI().showStatus(successMessage, "success");
    } catch (error) {
        throw new Error(error?.message || String(error));
    } finally {
        if (typeof objectUrlApi.revokeObjectURL === "function") {
            setTimeout(() => objectUrlApi.revokeObjectURL(href), 0);
        }
    }
};

const WorkspaceInsight = {
    // ── C2: 产物合成与 AI 草稿转发 ──────────────────────────────────────────
    buildWorkspaceInsightMarkdown: (model = UI().buildWorkspaceVisualizationModel(), aiSummary = UI().workspaceInsightSummary || "") => (
        buildWorkspaceArtifact("insight", {
            model,
            aiSummary,
            getViewPct: (c, t) => UI().getViewPct(c, t),
            buildFallbackSummary: (m) => UI().buildWorkspaceInsightFallbackSummary(m),
        }).markdown
    ),

    buildWorkspaceConnectionCandidateActionLabel: (action) => buildWorkspaceArtifact("candidate", { action }).actionLabel,

    buildWorkspaceConnectionCandidateWorkflow: (candidate, aiDraft = null) => buildWorkspaceArtifact("candidate", { candidate, aiDraft }).workflow,

    buildWorkspaceConnectionCandidateAIPrompt: (candidate) => buildWorkspaceArtifact("candidate", { candidate, include: ["prompt"] }).prompt,

    buildWorkspaceConnectionCandidateAIDraft: async (candidate, settings) => generateWorkspaceAI("candidate-draft", { candidate }, { settings, hooks: createUIHooks() }),

    buildWorkspaceConnectionCandidateTitle: (candidate, index = 0, aiDraft = null) => buildWorkspaceArtifact("candidate", { candidate, index, aiDraft }).title,

    buildWorkspaceConnectionCandidateMarkdown: (candidate, savedAt = Date.now(), aiDraft = null) => buildWorkspaceArtifact("candidate", { candidate, savedAt, aiDraft, include: ["markdown"], hooks: createUIHooks() }).markdown,

    buildWorkspaceConnectionCandidateDatabaseProperties: (database, titlePropertyName, candidate, candidateTitle, aiDraft = null) => buildWorkspaceArtifact("candidate", { database, titlePropertyName, candidate, candidateTitle, aiDraft, include: ["properties"], hooks: createUIHooks() }).properties,

    getWorkspaceConnectionCandidateSchemaDefinition: () => buildWorkspaceArtifact("candidate", { include: ["schema"] }).schemaDefinition,

    ensureWorkspaceConnectionCandidateDatabaseSchema: async (databaseId, apiKey, database = null) => publishWorkspaceToNotion({ kind: "ensure-candidate-schema", databaseId, apiKey, database }, { apiKey, hooks: createUIHooks() }),

    // ── C4: 同步中心模型转发 + DOM 渲染 / 一键触发 ───────────────────────────
    formatSyncDateTime: (timestamp, emptyText = "未记录") => buildWorkspaceArtifact("sync-center", { format: { dateTime: [timestamp, emptyText] } }).dateTime,

    formatSyncWatermarkLabel: (watermark, emptyText = "未建立") => buildWorkspaceArtifact("sync-center", { format: { watermark: [watermark, emptyText] } }).watermark,

    getSyncOutcomeMeta: (outcome) => buildWorkspaceArtifact("sync-center", { format: { outcome } }).outcomeMeta,

    buildSyncStatsText: (sourceKey, stats = {}) => buildWorkspaceArtifact("sync-center", { format: { stats: [sourceKey, stats] } }).statsText,

    buildUnifiedSyncModel: () => buildWorkspaceArtifact("sync-center", { hooks: createUIHooks() }),

    renderSyncCenterSummary: () => {
        const container = UI().refs?.viewSyncSummary;
        if (!container) return;

        const model = UI().buildUnifiedSyncModel();
        if (!model.sourceRows.length) {
            container.innerHTML = renderEmptyBox(
                "统一同步中心还没有来源",
                "启用自动同步后，这里会聚合展示各来源的轮询状态和增量基线。"
            );
            return;
        }

        const sourceCards = model.sourceRows.map((row) => {
            const highlights = [row.intervalLabel, row.outcomeLabel]
                .map((text) => `<span class="ldb-view-pill">${Utils.escapeHtml(text)}</span>`)
                .join("");
            const errorMarkup = row.lastError
                ? `<div class="ldb-view-empty-text" style="margin-top: var(--ldb-ui-spacing-md); color: var(--ldb-ui-danger);">最近异常：${Utils.escapeHtml(row.lastError)}</div>`
                : "";
            const resetMarkup = `<button type="button" class="ldb-btn ldb-btn-secondary ldb-btn-small" data-reset-baseline="${Utils.escapeHtml(row.key)}" style="margin-top: var(--ldb-ui-spacing-md);">重置基线</button>`;
            const detailRows = renderLinkRows(
                [
                    ["最近成功", row.lastSuccessLabel],
                    ["最近尝试", row.lastAttemptLabel],
                    ["增量基线", row.watermarkLabel],
                    ["最近统计", row.statsLabel],
                ],
                "",
                (pair) => pair[0],
                (pair) => pair[1]
            );
            return `
                <div class="ldb-view-card full">
                    <div class="ldb-view-card-title">${Utils.escapeHtml(row.label)}</div>
                    <div class="ldb-view-metric-value">${Utils.escapeHtml(row.outcomeLabel)}</div>
                    <div class="ldb-view-metric-meta">${Utils.escapeHtml(row.scheduleLabel)}</div>
                    <div class="ldb-view-highlight">${highlights}</div>
                    ${detailRows}
                    <div class="ldb-view-empty-text" style="margin-top: var(--ldb-ui-spacing-md);">${Utils.escapeHtml(row.detailLabel)}</div>
                    ${errorMarkup}
                    ${resetMarkup}
                </div>
            `;
        }).join("");

        container.innerHTML = `
            <div class="ldb-view-grid">
                <div class="ldb-view-card">
                    <div class="ldb-view-card-title">已启用来源</div>
                    <div class="ldb-view-metric-value">${model.enabledCount}</div>
                    <div class="ldb-view-metric-meta">共 ${model.sourceRows.length} 条多源同步链</div>
                </div>
                <div class="ldb-view-card">
                    <div class="ldb-view-card-title">最近成功</div>
                    <div class="ldb-view-metric-value">${Utils.escapeHtml(model.latestSuccessSource)}</div>
                    <div class="ldb-view-metric-meta">${Utils.escapeHtml(model.latestSuccessLabel)}</div>
                </div>
                <div class="ldb-view-card full">
                    <div class="ldb-view-card-title">运行中 / 需关注</div>
                    <div class="ldb-view-metric-value">${model.runningCount} / ${model.issueCount}</div>
                    <div class="ldb-view-metric-meta">运行中来源 / 部分成功或失败来源</div>
                </div>
                ${sourceCards}
            </div>
        `;

        container.querySelectorAll("[data-reset-baseline]").forEach((btn) => {
            btn.onclick = () => {
                const sourceKey = btn.getAttribute("data-reset-baseline");
                ConfirmationDialog.show({
                    title: `重置「${sourceKey}」增量基线`,
                    message: `确定重置「${sourceKey}」的增量同步基线吗？\n重置后下次同步将重新全量扫描。`,
                    confirmText: "重置基线",
                    onConfirm: () => {
                        SyncState.resetSourceState(sourceKey === "bookmarks" ? "bookmark" : sourceKey);
                        WorkspaceInsight.renderSyncCenterSummary();
                        UI().showStatus(`已重置「${sourceKey}」增量基线，下次同步将全量扫描`, "success");
                    },
                });
            };
        });
    },

    runUnifiedSyncNow: async () => {
        const btn = UI().refs?.viewSyncNowBtn;
        const tasks = [];
        if (Storage.get(CONFIG.STORAGE_KEYS.AUTO_IMPORT_ENABLED, CONFIG.DEFAULTS.autoImportEnabled)) {
            tasks.push({ label: "Linux.do", run: () => AutoImporter.run() });
        }
        if (Storage.get(CONFIG.STORAGE_KEYS.BOOKMARK_AUTO_IMPORT_ENABLED, CONFIG.DEFAULTS.bookmarkAutoImportEnabled)) {
            tasks.push({ label: "浏览器书签", run: () => BookmarkAutoImporter.run() });
        }
        if (tasks.length === 0) {
            throw new Error("至少先启用一个自动同步来源。");
        }

        return withButtonBusy(btn, "同步中...", "立即同步全部", async () => {
            const syncErrors = [];
            for (const task of tasks) {
                try {
                    const res = await task.run();
                    const resErrors = Array.isArray(res?.errors) ? res.errors.filter(Boolean) : [];
                    if (resErrors.length > 0) {
                        syncErrors.push({ source: task.label, error: resErrors.join("; ") });
                    } else if (Number(res?.failedCount) > 0) {
                        syncErrors.push({ source: task.label, error: `${res.failedCount} 项同步失败` });
                    }
                } catch (error) {
                    syncErrors.push({ source: task.label, error: error.message });
                }
            }
            UI().renderSyncCenterSummary();
            const model = UI().buildUnifiedSyncModel();
            const successCount = tasks.length - syncErrors.length;
            if (syncErrors.length > 0) {
                UI().showStatus(
                    `统一同步完成：${successCount}/${tasks.length} 个源成功（${syncErrors.map((e) => e.source).join("、")} 失败），当前需关注来源 ${model.issueCount} 个。`,
                    successCount > 0 ? "info" : "error"
                );
                console.warn("[LD-Notion] Sync partial failures:", syncErrors);
            } else {
                UI().showStatus(
                    `统一同步完成：已执行 ${tasks.map((t) => t.label).join("、")}，当前需关注来源 ${model.issueCount} 个。`,
                    model.issueCount > 0 ? "error" : "success"
                );
            }
            return model;
        });
    },

    // ── C3 & C5: 工作区状态、对账回填、视图刷新与渲染 ─────────────────────────
    setWorkspaceVisualStatus: (message, tone = "") => {
        const statusEl = UI().refs?.viewWorkspaceStatus;
        if (!statusEl) return;
        statusEl.textContent = message || "尚未刷新工作区视图。";
        if (statusEl.dataset) {
            if (tone) statusEl.dataset.tone = tone;
            else delete statusEl.dataset.tone;
        }
    },

    reconcileExportedFromWorkspace: (records = [], options = {}) => {
        const ui = UI();
        const combined = ui.getCombinedVisualBookmarks();
        const activeList = Array.isArray(ui.bookmarks) ? ui.bookmarks : [];
        const seenKeys = new Set(combined.map((b) => ui.getBookmarkKey(b)));
        const bookmarks = combined.concat(activeList.filter((b) => !seenKeys.has(ui.getBookmarkKey(b))));
        const { matched } = reconcileWorkspaceExports(records, bookmarks, {
            normalizeUrl: (u) => ui.normalizeWorkspaceInsightUrl(u),
        });
        if (matched > 0 && !options?.silentUi) {
            ui.recomputeExportStats();
            if (ui.refs?.bookmarkList) ui.renderBookmarkList({ skipStats: true });
            else ui.updateSelectCount();
        }
        return matched;
    },

    refreshWorkspaceVisualization: async (apiKey = NotionOAuth.getAccessToken(UI().refs?.apiKeyInput?.value.trim())) => {
        if (!apiKey) {
            UI().setWorkspaceVisualStatus(MSG.NO_NOTION_KEY, "error");
            throw new Error(MSG.NO_NOTION_KEY);
        }
        // P3 3/3 共识: 并发刷新请求序号守卫，旧扫描晚到不得覆盖新快照或按钮状态
        const epoch = (UI()._workspaceRefreshEpoch || 0) + 1;
        UI()._workspaceRefreshEpoch = epoch;
        const isStale = () => epoch !== UI()._workspaceRefreshEpoch;

        const maxPages = parseInt(UI().refs?.workspaceMaxPagesSelect?.value, 10)
            || parseInt(Storage.get(CONFIG.STORAGE_KEYS.WORKSPACE_MAX_PAGES, CONFIG.DEFAULTS.workspaceMaxPages), 10)
            || 0;
        const refreshBtn = UI().refs?.viewRefreshWorkspaceBtn;
        if (refreshBtn) {
            refreshBtn.disabled = true;
            refreshBtn.textContent = "扫描中...";
        }
        UI().setWorkspaceVisualStatus("正在扫描工作区数据库...", "");

        try {
            const { databases } = await WorkspaceService.refreshWorkspaceSnapshot(apiKey, {
                includePages: false,
                maxPages,
                onProgress: (progress) => {
                    if (isStale()) return;
                    if (progress.phase === "databases") {
                        UI().setWorkspaceVisualStatus(`正在扫描工作区数据库... 已加载 ${progress.loaded} 个数据库`, "");
                    }
                },
                onWorkspaceData: (partialData) => {
                    if (isStale()) return;
                    UI().updateWorkspaceSelect(partialData);
                    UI().updateAITargetDbOptions(partialData.databases || []);
                },
            });

            if (isStale()) return;
            UI().setWorkspaceVisualStatus("数据库已就绪，正在分析页面属性...", "");

            let progressHasMore = false;
            const pageObjects = await WorkspaceService.fetchWorkspacePageObjects(apiKey, {
                maxPages,
                phase: "workspace_visual_pages",
                onProgress: (progress) => {
                    if (isStale()) return;
                    progressHasMore = Boolean(progress?.hasMore);
                    UI().setWorkspaceVisualStatus(`正在分析页面属性... 已扫描 ${progress.loaded} 个页面`, "");
                },
            });

            if (isStale()) return;
            const pagesTruncated = Boolean(pageObjects?._truncated) || progressHasMore;
            const databasesMap = new Map(databases.map((d) => [d.id, d]));
            const pages = [];
            const records = [];
            pageObjects.forEach((page) => {
                const summary = UI().mapWorkspacePageSummary(page);
                if (summary.id) {
                    pages.push(summary);
                    records.push(UI().extractWorkspaceVisualRecord(page, databasesMap));
                }
            });
            const finalWorkspaceData = WorkspaceService.persistWorkspaceData(apiKey, { databases, pages });
            const reconciled = WorkspaceInsight.reconcileExportedFromWorkspace(records, { silentUi: true });

            UI().updateWorkspaceSelect(finalWorkspaceData);
            UI().updateAITargetDbOptions(finalWorkspaceData.databases || []);
            UI().workspaceVisualSnapshot = {
                databases,
                pages,
                records,
                scannedAt: Date.now(),
                maxPages,
                truncated: pagesTruncated,
            };
            const model = UI().buildWorkspaceVisualizationModel(UI().workspaceVisualSnapshot);
            UI().workspaceInsightSummary = "";
            UI().workspaceInsightMarkdown = UI().buildWorkspaceInsightMarkdown(model, "");
            UI().workspaceInsightUpdatedAt = Date.now();
            UI().renderWorkspaceVisualSummary(model);
            if (typeof UI().recomputeExportStatusFromNotion === "function") {
                try { UI().recomputeExportStatusFromNotion(); } catch { /* ignore */ }
            }

            UI().setWorkspaceVisualStatus(
                reconciled > 0
                    ? `已扫描 ${model.totalPages} 个页面，覆盖 ${model.totalDatabases} 个数据库；并在工作区中识别到 ${reconciled} 项已导出的内容，已同步更新导出状态。`
                    : `已扫描 ${model.totalPages} 个页面，覆盖 ${model.totalDatabases} 个数据库。`,
                "success"
            );
            return model;
        } catch (error) {
            if (!isStale()) {
                UI().setWorkspaceVisualStatus(`工作区视图刷新失败：${error.message}`, "error");
            }
            throw error;
        } finally {
            if (refreshBtn && !isStale()) {
                refreshBtn.disabled = false;
                refreshBtn.textContent = "刷新工作区视图";
            }
        }
    },

    renderWorkspaceVisualSummary: (precomputedModel = null) => {
        const container = UI().refs?.viewWorkspaceSummary;
        if (!container) return;

        const model = precomputedModel || UI().buildWorkspaceVisualizationModel();
        if (!model.scannedAt) {
            container.innerHTML = renderEmptyBox(
                "工作区总览还没有数据",
                "点击上方按钮后，会扫描当前工作区数据库里的页面属性，生成全局时间线、来源关系图和导出漏斗。"
            );
            return;
        }
        if (model.totalPages === 0) {
            container.innerHTML = renderEmptyBox(
                "本次扫描没有可统计页面",
                "已完成工作区扫描，但当前范围内没有可用于聚合的页面属性。"
            );
            return;
        }

        const timelineMarkup = renderTimelineRows(
            model.timeline,
            "当前工作区页面里还没有可解析的时间字段。",
            (item) => Math.max(8, item.pct || UI().getViewPct(item.count, model.totalPages)),
            (item) => `${item.count} 页`
        );

        const relationshipMarkup = renderLinkRows(
            model.relationships,
            "当前工作区页面里还没有可展示的来源关系。",
            (item) => item.label,
            (item) => `${item.count} 页 · ${item.pct}%`
        );
        const funnelMarkup = model.funnel.length > 0
            ? `<div class="ldb-view-funnel">${model.funnel.map((item) => `
                <div class="ldb-view-funnel-row">
                    <div class="ldb-view-funnel-label">${Utils.escapeHtml(item.label)}</div>
                    <div class="ldb-view-funnel-value">${item.count} 页 · ${item.pct}%</div>
                </div>
            `).join("")}</div>`
            : `<div class="ldb-view-empty-text">当前没有可展示的漏斗数据。</div>`;

        const highlights = [
            `未标记 ${model.missingSourcePages}`,
            `缺时间 ${model.missingDatePages}`,
            `未分类 ${model.missingCategoryPages}`,
        ].map((text) => `<span class="ldb-view-pill">${Utils.escapeHtml(text)}</span>`).join("");

        const duplicateMarkup = renderLinkRows(
            model.duplicateCandidates,
            "当前还没有识别到明显的同标题重复候选。",
            (item) => item.label,
            (item) => `${item.count} 页 · ${item.sources.join(" + ") || "未标记"}`
        );
        const connectionMarkup = renderLinkRows(
            model.connectionCandidates,
            "当前还没有跨源关联候选，继续补齐来源字段后会更容易发现统一条目。",
            (item) => item.label,
            (item) => `${item.count} 页 · ${item.reason}`
        );
        const insightSummary = String(UI().workspaceInsightSummary || "").trim();
        const reportPreview = Utils.escapeHtml(
            UI().workspaceInsightMarkdown || UI().buildWorkspaceInsightMarkdown(model, insightSummary)
        );

        container.innerHTML = `
            <div class="ldb-view-grid">
                <div class="ldb-view-card">
                    <div class="ldb-view-card-title">已扫描页面</div>
                    <div class="ldb-view-metric-value">${model.totalPages}</div>
                    <div class="ldb-view-metric-meta">覆盖 ${model.totalDatabases} 个数据库</div>
                </div>
                <div class="ldb-view-card">
                    <div class="ldb-view-card-title">结构完整</div>
                    <div class="ldb-view-metric-value">${model.structuredPages}</div>
                    <div class="ldb-view-metric-meta">来源、时间、分类三项齐备</div>
                </div>
                <div class="ldb-view-card full">
                    <div class="ldb-view-card-title">全局时间线</div>
                    ${timelineMarkup}
                    ${highlights ? `<div class="ldb-view-highlight">${highlights}</div>` : ""}
                </div>
                <div class="ldb-view-card full">
                    <div class="ldb-view-card-title">来源关系图</div>
                    ${relationshipMarkup}
                </div>
                <div class="ldb-view-card full">
                    <div class="ldb-view-card-title">导出漏斗</div>
                    ${funnelMarkup}
                </div>
                <div class="ldb-view-card full">
                    <div class="ldb-view-card-title">重复候选</div>
                    ${duplicateMarkup}
                </div>
                <div class="ldb-view-card full">
                    <div class="ldb-view-card-title">跨源关联候选</div>
                    ${connectionMarkup}
                </div>
                <div class="ldb-view-card full">
                    <div class="ldb-view-card-title">洞察摘要</div>
                    <div class="ldb-view-empty-text">${ChatUI.safeMarkdown(insightSummary || UI().buildWorkspaceInsightFallbackSummary(model))}</div>
                </div>
                <div class="ldb-view-card full">
                    <div class="ldb-view-card-title">Markdown 报告预览</div>
                    <div class="ldb-view-report-preview">${reportPreview}</div>
                </div>
            </div>
        `;
    },

    // ── C1 & C2: 协作包、复制/下载、Notion 发布与 AI 洞察 ─────────────────────
    buildWorkspaceCollaborationPackage: (
        model = UI().buildWorkspaceVisualizationModel(),
        syncModel = UI().buildUnifiedSyncModel()
    ) => (
        buildWorkspaceArtifact("collaboration", {
            model,
            syncModel,
            insightSummary: UI().workspaceInsightSummary || "",
            insightMarkdown: UI().workspaceInsightMarkdown || "",
            updatedAt: UI().workspaceInsightUpdatedAt || Date.now(),
            getViewPct: (c, t) => UI().getViewPct(c, t),
            buildFallbackSummary: (m) => UI().buildWorkspaceInsightFallbackSummary(m),
            buildInsightMarkdown: (m, s) => UI().buildWorkspaceInsightMarkdown(m, s),
        }).package
    ),

    buildWorkspaceCollaborationPackageMarkdown: (collabPackage = UI().buildWorkspaceCollaborationPackage()) => (
        buildWorkspaceArtifact("collaboration", { collabPackage, includeMarkdown: true }).markdown
    ),

    copyWorkspaceInsightReport: async () => {
        const model = UI().buildWorkspaceVisualizationModel();
        if (!model?.scannedAt) throw new Error("请先刷新工作区视图。");

        const markdown = UI().workspaceInsightMarkdown || UI().buildWorkspaceInsightMarkdown(model);
        try {
            await UI().copyTextToClipboard(markdown);
            UI().workspaceInsightMarkdown = markdown;
            UI().workspaceInsightUpdatedAt = Date.now();
            UI().showStatus("工作区洞察报告已复制。", "success");
        } catch (error) {
            throw new Error(error?.message || String(error));
        }
    },

    downloadWorkspaceInsightReport: async () => {
        const model = UI().buildWorkspaceVisualizationModel();
        if (!model?.scannedAt) throw new Error("请先刷新工作区视图。");

        const markdown = UI().workspaceInsightMarkdown || UI().buildWorkspaceInsightMarkdown(model);
        const stamp = new Date(UI().workspaceInsightUpdatedAt || Date.now()).toISOString().replace(/[:.]/g, "-");
        const filename = `ld-notion-workspace-insight-${stamp}.md`;
        triggerBlobDownload({
            content: markdown,
            mimeType: "text/markdown;charset=utf-8",
            filename,
            unsupportedMessage: "当前环境不支持报告下载。",
            successMessage: "工作区洞察报告已开始下载。",
        });
        UI().workspaceInsightMarkdown = markdown;
        UI().workspaceInsightUpdatedAt = Date.now();
        return { filename, markdown };
    },

    downloadWorkspaceCollaborationPackage: async () => {
        const model = UI().buildWorkspaceVisualizationModel();
        const collabPackage = UI().buildWorkspaceCollaborationPackage(model, UI().buildUnifiedSyncModel());
        const stamp = new Date(UI().workspaceInsightUpdatedAt || Date.now()).toISOString().replace(/[:.]/g, "-");
        const filename = `ld-notion-workspace-collaboration-${stamp}.json`;
        const payload = JSON.stringify(collabPackage, null, 2);
        triggerBlobDownload({
            content: payload,
            mimeType: "application/json;charset=utf-8",
            filename,
            unsupportedMessage: "当前环境不支持协作包下载。",
            successMessage: "工作区协作包已开始下载。",
        });
        UI().workspaceInsightUpdatedAt = Date.now();
        return { filename, payload, collabPackage };
    },

    saveWorkspaceCollaborationPackageToNotion: async () => {
        const model = UI().buildWorkspaceVisualizationModel();
        if (!model?.scannedAt) throw new Error("请先刷新工作区视图。");
        const collabPackage = UI().buildWorkspaceCollaborationPackage(model, UI().buildUnifiedSyncModel());
        const markdown = UI().buildWorkspaceCollaborationPackageMarkdown(collabPackage);
        const result = await publishWorkspaceToNotion(
            {
                kind: "collaboration-package",
                model,
                collabPackage,
                markdown,
                updatedAt: UI().workspaceInsightUpdatedAt || Date.now(),
            },
            { liveApiKeyInput: UI().refs?.apiKeyInput?.value.trim() }
        );
        UI().workspaceInsightUpdatedAt = Date.now();
        const targetLabel = result.targetType === CONFIG.EXPORT_TARGET_TYPES.PAGE ? "父页面" : "数据库";
        UI().setWorkspaceVisualStatus(`工作区协作包已保存到 Notion（${targetLabel}）。`, "success");
        UI().showStatus("工作区协作包已保存到 Notion。", "success");
        return result;
    },

    saveWorkspaceInsightReportToNotion: async () => {
        const model = UI().buildWorkspaceVisualizationModel();
        if (!model?.scannedAt) throw new Error("请先刷新工作区视图。");
        const markdown = UI().workspaceInsightMarkdown || UI().buildWorkspaceInsightMarkdown(model);
        const result = await publishWorkspaceToNotion(
            {
                kind: "insight-report",
                model,
                markdown,
                updatedAt: UI().workspaceInsightUpdatedAt || Date.now(),
            },
            { liveApiKeyInput: UI().refs?.apiKeyInput?.value.trim() }
        );
        UI().workspaceInsightMarkdown = markdown;
        UI().workspaceInsightUpdatedAt = Date.now();
        const targetLabel = result.targetType === CONFIG.EXPORT_TARGET_TYPES.PAGE ? "父页面" : "数据库";
        UI().setWorkspaceVisualStatus(`工作区洞察报告已保存到 Notion（${targetLabel}）。`, "success");
        UI().showStatus("工作区洞察报告已保存到 Notion。", "success");
        return result;
    },

    saveWorkspaceConnectionCandidatesToNotion: async () => {
        const model = UI().buildWorkspaceVisualizationModel();
        // P4 收敛(c15): 先捕获 signal —— destroy 会 abort 后置 _abortController = null
        const abortSignal = UI()._abortController?.signal;
        const result = await publishWorkspaceToNotion(
            { kind: "connection-candidates", model, savedAt: Date.now() },
            {
                abortSignal,
                liveApiKeyInput: UI().refs?.apiKeyInput?.value.trim(),
                hooks: createUIHooks(),
            }
        );
        const targetLabel = result.targetType === CONFIG.EXPORT_TARGET_TYPES.PAGE ? "父页面" : "数据库";
        const statusMessage = result.failedCount > 0
            ? `统一候选已部分保存到 Notion（${targetLabel}）：成功 ${result.createdCount} 条，失败 ${result.failedCount} 条${result.authAborted ? "（鉴权失效提前中止）" : ""}。`
            : `统一候选已保存到 Notion（${targetLabel}）：共 ${result.createdCount} 条。`;
        const tone = result.failedCount > 0 ? "error" : "success";
        UI().setWorkspaceVisualStatus(statusMessage, tone);
        UI().showStatus(statusMessage, tone);
        return result;
    },

    generateWorkspaceInsight: async () => {
        const model = UI().buildWorkspaceVisualizationModel();
        if (!model?.scannedAt) throw new Error("请先刷新工作区视图。");

        return withButtonBusy(UI().refs?.viewGenerateWorkspaceInsightBtn, "生成中...", "生成洞察", async () => {
            try {
                const { summary, markdown } = await generateWorkspaceAI("insight", { model }, { hooks: createUIHooks() });
                UI().workspaceInsightSummary = summary;
                UI().workspaceInsightMarkdown = markdown;
                UI().workspaceInsightUpdatedAt = Date.now();
                UI().renderWorkspaceVisualSummary();
                UI().setWorkspaceVisualStatus("已生成工作区洞察报告，可直接复制分享。", "success");
                return UI().workspaceInsightMarkdown;
            } catch (error) {
                UI().workspaceInsightSummary = "";
                UI().workspaceInsightMarkdown = UI().buildWorkspaceInsightMarkdown(model, "");
                UI().workspaceInsightUpdatedAt = Date.now();
                UI().renderWorkspaceVisualSummary();
                UI().setWorkspaceVisualStatus(`洞察生成失败，已回退为规则报告：${error.message}`, "error");
                throw error;
            }
        });
    },

    renderVisualSummary: () => {
        const container = UI().refs?.viewSummary;
        if (!container) return;

        const subtitle = UI().refs?.viewSubtitle;
        const model = UI().buildVisualizationModel();
        if (subtitle) {
            subtitle.textContent = model.loadedSources.length > 0
                ? `这里继续展示本轮已加载的 ${model.loadedSources.join(" + ")} 列表摘要；工作区总览需要点击上方按钮单独刷新。`
                : "这里继续展示当前已加载的 Linux.do 列表摘要，不会主动读取 Notion 工作区。";
        }
        if (model.total === 0) {
            container.innerHTML = renderEmptyBox(
                "视图还没有数据",
                "先加载 Linux.do 收藏，这里会展示来源分布、导出状态和时间线摘要。"
            );
            return;
        }

        const renderBarRows = (rows) => rows.length > 0
            ? `<div class="ldb-view-bars">${rows.map((row) => `
                <div class="ldb-view-bar-row">
                    <div class="ldb-view-bar-label">${Utils.escapeHtml(row.label)}</div>
                    <div class="ldb-view-bar-track"><div class="ldb-view-bar-fill" style="width: ${row.pct > 0 ? Math.max(8, row.pct) : 0}%;"></div></div>
                    <div class="ldb-view-bar-value">${row.count} · ${row.pct}%</div>
                </div>
            `).join("")}</div>`
            : `<div class="ldb-view-empty-text">暂无可展示的数据。</div>`;

        const statusRows = [
            { label: "已导出", count: model.exported, pct: UI().getViewPct(model.exported, model.total) },
            { label: "待导出", count: model.pending, pct: UI().getViewPct(model.pending, model.total) },
            { label: "当前已选", count: model.selected, pct: UI().getViewPct(model.selected, model.total) },
        ];
        const timelineMarkup = renderTimelineRows(
            model.timeline,
            "当前数据里没有可解析的时间字段。",
            (item) => (item.count > 0 ? Math.max(8, UI().getViewPct(item.count, model.total)) : 0),
            (item) => `${item.count} 项 / 已导出 ${item.exported}`
        );
        const typeHighlights = model.typeBreakdown.slice(0, 4)
            .map((item) => `<span class="ldb-view-pill">${Utils.escapeHtml(item.label)} ${item.count}</span>`)
            .join("");

        container.innerHTML = `
            <div class="ldb-view-grid">
                <div class="ldb-view-card">
                    <div class="ldb-view-card-title">已加载条目</div>
                    <div class="ldb-view-metric-value">${model.total}</div>
                    <div class="ldb-view-metric-meta">来自 ${Math.max(1, model.loadedSources.length)} 个已加载来源</div>
                </div>
                <div class="ldb-view-card">
                    <div class="ldb-view-card-title">当前选择</div>
                    <div class="ldb-view-metric-value">${model.selected}</div>
                    <div class="ldb-view-metric-meta">用于当前面板的批量导出选择</div>
                </div>
                <div class="ldb-view-card full">
                    <div class="ldb-view-card-title">来源分布</div>
                    ${renderBarRows(model.sourceBreakdown)}
                    ${typeHighlights ? `<div class="ldb-view-highlight">${typeHighlights}</div>` : ""}
                </div>
                <div class="ldb-view-card full">
                    <div class="ldb-view-card-title">导出状态</div>
                    ${renderBarRows(statusRows)}
                </div>
                <div class="ldb-view-card full">
                    <div class="ldb-view-card-title">时间线</div>
                    ${timelineMarkup}
                </div>
            </div>
        `;
    },
};

module.exports = { WorkspaceInsight };
