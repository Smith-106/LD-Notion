"use strict";
/**
 * src/ui/report-onboarding.js — M4 首次配置与 OAuth 就绪清单 + 可恢复错误聚合报告渲染器
 *
 * 严格遵循非改版原则：复用既有 --ldb-ui-* 令牌与面板结构，统一消费 ErrorModel。
 */

const { MSG } = require("../config");
const { Utils } = require("../utils");
const ErrorModel = require("../errors/ErrorModel");
const { Icons } = require("./icons");

const ERROR_KIND_LABELS = Object.freeze({
    auth: "认证凭据问题",
    permission: "权限不足 / 未连接目标",
    rate_limit: "Notion API 限流",
    not_found: "目标不存在或未共享",
    schema: "数据库属性结构不匹配",
    timeout: "请求超时或中断",
    network: "网络连接异常",
    server: "Notion 服务端临时故障",
    transient: "OAuth 令牌续签冷却中",
    unknown: "其他错误",
});

function inferErrorUx(item) {
    if (item && item.ux && item.ux.kind && item.ux.action) {
        return item.ux;
    }
    const synthetic = {
        message: String(item?.error || item?.message || ""),
        statusCode: item?.statusCode || item?.status || 0,
        authCode: item?.authCode || "",
        isAuthTerminal: item?.isAuthTerminal === true,
        isRefreshCooldown: item?.isRefreshCooldown === true,
    };
    return ErrorModel.classifyError(synthetic);
}

function groupFailedItems(failed) {
    const groups = new Map();
    for (const item of failed || []) {
        const ux = inferErrorUx(item);
        const kind = ux.kind || "unknown";
        if (!groups.has(kind)) {
            groups.set(kind, {
                kind,
                label: ERROR_KIND_LABELS[kind] || ERROR_KIND_LABELS.unknown,
                action: ux.action || "",
                retryable: ux.retryable !== false,
                items: [],
            });
        }
        groups.get(kind).items.push(item);
    }
    return Array.from(groups.values());
}

function buildReportHtml(results, options = {}) {
    const { success = [], failed = [], skipped = [] } = results || {};
    const { hasOAuthClientId = false } = options;

    let html = '<div class="ldb-report">';
    html += `<div class="ldb-report-title">${Icons.svg("barChart", 14)}<span>导出报告</span></div>`;

    const authAborted = results?.authAborted
        || (results?.aborted === true ? { reason: "认证失败" } : null);
    let reauthorizeBtnHtml = "";
    if (authAborted && hasOAuthClientId) {
        reauthorizeBtnHtml = `<button type="button" class="ldb-btn ldb-btn-primary ldb-btn-small ldb-reauthorize-btn" style="margin-top:8px;">${Icons.svg("refresh", 12)}重新授权</button>`;
    }
    if (authAborted) {
        const authCode = String(authAborted.authCode || "").toLowerCase();
        let authTitle = "已中止导出：Notion 认证失败（API token 无效且无法自动续签）";
        let authHint = "请检查 Notion API Key 或重新 OAuth 一键授权后，再次点击导出即可续传剩余项。";
        if (authCode === "empty_token") {
            authTitle = "已中止导出：未读取到已保存的 Notion API Key";
            authHint = "请到设置页重新粘贴保存 API Key（secret_/ntn_ 开头），或重新 OAuth 一键授权。";
        } else if (authCode === "format_suspect") {
            authTitle = "已中止导出：Notion API Key 格式异常";
            authHint = "Key 应以 secret_ 或 ntn_ 开头；疑似复制不完整或误贴其他凭证，请从 Notion 集成页面用 Copy 按钮重新复制。";
        } else if (authCode === "invalid_bearer_token" || authCode === "unauthorized") {
            authTitle = "已中止导出：Notion 拒绝了该 API Key";
            authHint = "Key 可能已失效（集成被删除/轮换）或复制不完整。请到 Notion Integrations 重新复制（勿含空格/换行），或重新 OAuth 一键授权。";
        }
        html += `<div class="ldb-report-item failed" style="display:block;padding:10px 12px;margin-bottom:8px;border-radius:8px;border:1px solid var(--ldb-ui-danger-alpha-35);background:var(--ldb-ui-danger-alpha-12);">
            <div class="ldb-flex-center-gap" style="font-weight:600;color:var(--ldb-ui-danger);">${Icons.svg("xCircle", 14)}<span>${authTitle}</span></div>
            <div style="margin-top:4px;font-size:var(--ldb-ui-font-size-sm);color:var(--ldb-ui-muted);">${Utils.escapeHtml(Utils.truncateText(String(authAborted.reason || ""), 160))}</div>
            <div style="margin-top:4px;font-size:var(--ldb-ui-font-size-sm);color:var(--ldb-ui-muted);">${authHint}</div>
            ${reauthorizeBtnHtml}
        </div>`;
    }

    if (success.length > 0) {
        html += '<div class="ldb-report-section">';
        html += `<div class="ldb-report-section-title"><span style="color:var(--ldb-ui-success);">${Icons.svg("checkCircle", 14)}</span><span>成功 (${success.length})</span></div>`;
        success.slice(0, 10).forEach((item) => {
            const safeUrl = /^https?:\/\//i.test(String(item.url || "")) ? item.url : "";
            html += `<div class="ldb-report-item success">
                ${safeUrl
                    ? `<a href="${Utils.escapeHtml(safeUrl)}" target="_blank" rel="noopener noreferrer">${Utils.escapeHtml(Utils.truncateText(item.title, 40))}</a>`
                    : `<span>${Utils.escapeHtml(Utils.truncateText(item.title, 40))}</span>`}
            </div>`;
        });
        if (success.length > 10) {
            html += `<div class="ldb-report-item success"><span>...</span> 还有 ${success.length - 10} 个</div>`;
        }
        html += "</div>";
    }

    if (failed.length > 0) {
        const groups = groupFailedItems(failed);
        html += '<div class="ldb-report-section">';
        html += `<div class="ldb-report-section-title" style="justify-content:space-between;">
            <span class="ldb-flex-center-gap"><span style="color:var(--ldb-ui-danger);">${Icons.svg("xCircle", 14)}</span><span>失败 (${failed.length})</span></span>
            <button type="button" class="ldb-btn ldb-btn-secondary ldb-retry-failed-btn" style="padding:5px 11px;font-size:var(--ldb-ui-font-size-sm);">${Icons.svg("refresh", 13)}重试失败项 (${failed.length})</button>
        </div>`;

        let renderedCount = 0;
        for (const group of groups) {
            html += `<div class="ldb-report-group" data-error-kind="${Utils.escapeHtml(group.kind)}">`;
            html += `<div class="ldb-report-group-title">${Utils.escapeHtml(group.label)} (${group.items.length})</div>`;
            if (!authAborted && group.action) {
                html += `<div class="ldb-report-item" style="color: var(--ldb-ui-accent);padding:6px 10px;margin-bottom:6px;border-radius:6px;background:var(--ldb-ui-accent-alpha-10);">${Icons.svg("info", 13)}<span>建议：${Utils.escapeHtml(Utils.truncateText(group.action, 220))}</span></div>`;
            }
            for (const item of group.items) {
                if (renderedCount >= 20) break;
                renderedCount++;
                const fullTitle = item.title || "";
                const fullError = item.error || "";
                html += `<div class="ldb-report-item failed" title="${Utils.escapeHtml(fullTitle)}">
                    <span style="color:var(--ldb-ui-danger);">${Icons.svg("close", 12)}</span>
                    <span>${Utils.escapeHtml(Utils.truncateText(fullTitle, 35))}</span>
                </div>`;
                html += `<div class="ldb-report-error" tabindex="0" role="button" aria-label="点击或按回车复制完整错误" data-err="${Utils.escapeHtml(fullError)}" title="点击或按回车复制完整错误" style="cursor:pointer;">${Utils.escapeHtml(Utils.truncateText(fullError, 120))}</div>`;
            }
            html += "</div>";
            if (renderedCount >= 20) break;
        }
        if (failed.length > 20) {
            html += `<div class="ldb-report-item failed"><span>...</span> 还有 ${failed.length - 20} 个失败项</div>`;
        }
        html += "</div>";
    }

    if (skipped && skipped.length > 0) {
        html += '<div class="ldb-report-section">';
        html += `<div class="ldb-report-section-title">${Icons.svg("skipForward", 13)}<span>已跳过 (${skipped.length})</span></div>`;
        html += `<div class="ldb-report-item" style="color: var(--ldb-ui-muted);">
            <span>${authAborted ? "认证中止后未尝试" : "由于取消操作"}，${skipped.length} 个收藏未导出</span>
        </div>`;
        html += "</div>";
    }

    html += "</div>";
    return html;
}

function renderOnboardingChecklist(ctx = {}) {
    const {
        container,
        dismissed = false,
        hasAuth = false,
        isOAuth = false,
        hasTarget = false,
        hasVisibleDatabases = false,
        hasExportedAny = false,
        onOpenSettings = null,
        onLoadBookmarks = null,
        onDismiss = null,
    } = ctx;

    if (!container) return false;
    const allDone = Boolean(hasAuth && hasTarget && hasExportedAny);
    if (dismissed || allDone) {
        container.style.display = "none";
        container.innerHTML = "";
        return false;
    }

    const step2Hint = hasAuth && !hasTarget && !hasVisibleDatabases
        ? `<div class="ldb-hint" style="margin-top:2px;">${Utils.escapeHtml(MSG.WORKSPACE_NO_DATABASES_HINT.replace(/^。/, ""))}</div>`
        : "";

    const stepBadge = (done, num) => `<span class="ldb-onboarding-step-badge">${done ? Icons.svg("check", 11) : num}</span>`;
    container.style.display = "block";
    container.innerHTML = `
        <div class="ldb-onboarding-header">
            <span class="ldb-flex-center-gap">${Icons.svg("compass", 14)}<span>首次配置检查清单（3 步就绪）</span></span>
            <button type="button" class="ldb-btn ldb-btn-secondary" id="ldb-onboarding-dismiss" style="padding:4px 10px;font-size:var(--ldb-ui-font-size-xs);">不再显示</button>
        </div>
        <div class="ldb-onboarding-step ${hasAuth ? "done" : ""}" data-step="1">
            ${stepBadge(hasAuth, "1")}
            <div>${hasAuth ? (isOAuth ? "已通过 Notion OAuth 完成授权" : "已配置 Notion API Key") : "前往「设置」填写 API Key 或完成公开 OAuth 一键授权"}</div>
        </div>
        <div class="ldb-onboarding-step ${hasTarget ? "done" : ""}" data-step="2">
            ${stepBadge(hasTarget, "2")}
            <div>
                <div>${hasTarget ? "已选定导出数据库 / 页面目标" : "在「设置」刷新工作区并选定目标数据库 / 页面"}</div>
                ${step2Hint}
            </div>
        </div>
        <div class="ldb-onboarding-step ${hasExportedAny ? "done" : ""}" data-step="3">
            ${stepBadge(hasExportedAny, "3")}
            <div>${hasExportedAny ? "已完成首条导出验证" : "点击下方「加载收藏列表」并试导出 1 条验证连通性"}</div>
        </div>
        <div class="ldb-flex-gap ldb-mt-8">
            ${!hasAuth || !hasTarget ? `<button type="button" class="ldb-btn ldb-btn-secondary ldb-btn-small" id="ldb-onboarding-goto-settings">${Icons.svg("settings", 12)}前往设置</button>` : ""}
            ${hasAuth && hasTarget && !hasExportedAny ? `<button type="button" class="ldb-btn ldb-btn-primary ldb-btn-small" id="ldb-onboarding-load-trial">${Icons.svg("refresh", 12)}加载并试导出</button>` : ""}
        </div>
    `;

    const dismissBtn = container.querySelector("#ldb-onboarding-dismiss");
    if (dismissBtn && typeof onDismiss === "function") {
        dismissBtn.onclick = () => onDismiss();
    }
    const settingsBtn = container.querySelector("#ldb-onboarding-goto-settings");
    if (settingsBtn && typeof onOpenSettings === "function") {
        settingsBtn.onclick = () => onOpenSettings();
    }
    const loadBtn = container.querySelector("#ldb-onboarding-load-trial");
    if (loadBtn && typeof onLoadBookmarks === "function") {
        loadBtn.onclick = () => onLoadBookmarks();
    }
    return true;
}

module.exports = {
    ERROR_KIND_LABELS,
    inferErrorUx,
    groupFailedItems,
    buildReportHtml,
    renderOnboardingChecklist,
};
