"use strict";

const UI_CSS = `
            .ldb-panel {
                position: fixed; top: 72px; right: 20px; width: clamp(380px, calc(424px * var(--ldb-ui-font-scale, 1)), min(540px, calc(100vw - 32px)));
                max-width: calc(100vw - 32px); max-height: 90vh; max-height: 90dvh;
                z-index: var(--ldb-ui-z-index-panel);
                display: flex; flex-direction: column; overflow: hidden;
            }
            .ldb-header { cursor: move; border-top-left-radius: var(--ldb-ui-radius); border-top-right-radius: var(--ldb-ui-radius); }
            .ldb-header-btns { display: flex; align-items: center; gap: 4px; }
            .ldb-runtime-badge {
                margin-left: 2px; padding: 2px 8px; border-radius: var(--ldb-ui-radius-pill);
                font-size: calc(12px * var(--ldb-ui-font-scale, 1)); font-weight: 600; line-height: 1.5; letter-spacing: 0.01em;
                border: 1px solid var(--ldb-ui-border); background: var(--ldb-ui-surface-3);
                color: var(--ldb-ui-muted); vertical-align: middle;
            }
            .ldb-runtime-badge.mode-userscript { color: var(--ldb-ui-badge-teal); border-color: var(--ldb-ui-badge-teal-border); background: var(--ldb-ui-badge-teal-bg); }
            .ldb-runtime-badge.mode-extension { color: var(--ldb-ui-badge-blue); border-color: var(--ldb-ui-focus-ring); background: var(--ldb-ui-badge-blue-bg); }
            .ldb-highlight {
                border-color: var(--ldb-ui-accent) !important;
                box-shadow: 0 0 0 3px var(--ldb-ui-focus-ring);
                transition: box-shadow 0.25s var(--ldb-ui-ease-out), border-color 0.25s var(--ldb-ui-ease-out);
            }
            .ldb-body { overflow-y: auto; padding: 14px; flex: 1; min-height: 0; }
            .ldb-body::-webkit-scrollbar { width: 6px; }
            .ldb-body::-webkit-scrollbar-track { background: transparent; }
            .ldb-body::-webkit-scrollbar-thumb { background: color-mix(in srgb, rgb(var(--ldb-ui-neutral-overlay)), transparent 74%); border-radius: var(--ldb-ui-radius-pill); }
            .ldb-body::-webkit-scrollbar-thumb:hover { background: color-mix(in srgb, rgb(var(--ldb-ui-neutral-overlay)), transparent 58%); }

            .ldb-mini-btn {
                position: fixed; right: 20px; bottom: 80px; width: 48px; height: 48px;
                border-radius: var(--ldb-ui-radius-pill); border: 1px solid transparent;
                background: var(--ldb-ui-btn-bg); color: var(--ldb-ui-btn-text);
                font-size: var(--ldb-ui-font-size-xl); cursor: pointer;
                box-shadow: var(--ldb-ui-shadow-sm); z-index: var(--ldb-ui-z-index-panel-top);
                display: none; align-items: center; justify-content: center; user-select: none;
                transition: transform var(--ldb-ui-duration-fast) var(--ldb-ui-ease-out), box-shadow var(--ldb-ui-duration-fast) var(--ldb-ui-ease-out), background var(--ldb-ui-duration-fast) var(--ldb-ui-ease-out);
            }
            .ldb-mini-btn:hover { background: var(--ldb-ui-btn-bg-hover); transform: translateY(-2px); box-shadow: var(--ldb-ui-shadow); }
            .ldb-mini-btn:active { transform: translateY(0) scale(0.96); }

            .ldb-section { padding: 8px 0; }
            .ldb-btn-group { display: flex; flex-wrap: wrap; gap: 8px; }
            .ldb-btn-primary { /* alias for .ldb-btn */ }
            .ldb-btn-small { padding: 6px 11px; border-radius: var(--ldb-ui-radius-xs); font-size: var(--ldb-ui-font-size-sm); }
            .ldb-link { color: var(--ldb-ui-accent); }
            .ldb-checkbox-group { display: flex; flex-wrap: wrap; gap: 12px; align-items: center; }
            .ldb-checkbox-item {
                display: inline-flex; align-items: center; gap: 6px;
                font-size: var(--ldb-ui-font-size-sm); color: var(--ldb-ui-text);
                user-select: none; cursor: pointer;
            }
            .ldb-checkbox-item input[type="checkbox"],
            .ldb-checkbox-item input[type="radio"] { accent-color: var(--ldb-ui-accent); }
            .ldb-range-group { display: flex; align-items: center; gap: 8px; }
            .ldb-range-group input { width: 96px; font-variant-numeric: tabular-nums; }
            .ldb-range-group span { font-size: var(--ldb-ui-font-size-sm); color: var(--ldb-ui-muted); }
            .ldb-auth-section-muted { opacity: 0.52; transition: opacity var(--ldb-ui-duration-fast) var(--ldb-ui-ease-out); }
            .ldb-auth-section-active { opacity: 1; }

            .ldb-toggle-section {
                display: flex; justify-content: space-between; align-items: center; gap: 10px;
                padding: 9px 12px; border: 1px solid var(--ldb-ui-border); border-radius: var(--ldb-ui-radius-sm);
                background: var(--ldb-ui-surface-2); font-size: var(--ldb-ui-font-size-md); font-weight: 600;
                color: var(--ldb-ui-text); cursor: pointer; user-select: none;
                transition: background var(--ldb-ui-duration-fast) var(--ldb-ui-ease-out), border-color var(--ldb-ui-duration-fast) var(--ldb-ui-ease-out);
            }
            .ldb-toggle-section:hover { background: var(--ldb-ui-surface-3); border-color: color-mix(in srgb, rgb(var(--ldb-ui-neutral-overlay)), transparent 65%); }
            .ldb-toggle-section:active { background: color-mix(in srgb, rgb(var(--ldb-ui-neutral-overlay)), transparent 84%); }
            .ldb-toggle-section:focus-visible { outline: 2px solid transparent; outline-offset: 2px; box-shadow: 0 0 0 3px var(--ldb-ui-focus-ring); }
            .ldb-toggle-content { padding: 10px 2px 4px; }
            .ldb-toggle-content.collapsed { display: none; }

            .ldb-source-option-group { display: grid; grid-template-columns: 1fr; gap: 8px; margin-bottom: 4px; }
            .ldb-source-option {
                border: 1px solid var(--ldb-ui-border); background: var(--ldb-ui-surface-2);
                color: var(--ldb-ui-text); font-size: var(--ldb-ui-font-size-sm); font-weight: 600;
                border-radius: var(--ldb-ui-radius-sm); padding: 8px 12px; cursor: pointer;
                transition: border-color var(--ldb-ui-duration-fast) var(--ldb-ui-ease-out), background var(--ldb-ui-duration-fast) var(--ldb-ui-ease-out), color var(--ldb-ui-duration-fast) var(--ldb-ui-ease-out);
                text-align: center; text-decoration: none; font-family: inherit;
            }
            .ldb-source-option:hover { border-color: var(--ldb-ui-accent-alpha-35); background: var(--ldb-ui-accent-alpha-08); }
            .ldb-source-option.active { border-color: var(--ldb-ui-accent); background: var(--ldb-ui-accent-alpha-12); color: var(--ldb-ui-accent); }

            .ldb-toggle-switch { position: relative; display: inline-block; width: 38px; height: 22px; flex-shrink: 0; }
            .ldb-toggle-switch input { opacity: 0; width: 0; height: 0; }
            .ldb-toggle-slider {
                position: absolute; cursor: pointer; inset: 0;
                background: color-mix(in srgb, rgb(var(--ldb-ui-neutral-overlay)), transparent 70%);
                border: 1px solid var(--ldb-ui-border); border-radius: var(--ldb-ui-radius-pill);
                transition: background var(--ldb-ui-duration-fast) var(--ldb-ui-ease-out), border-color var(--ldb-ui-duration-fast) var(--ldb-ui-ease-out);
            }
            .ldb-toggle-switch input:focus-visible + .ldb-toggle-slider { box-shadow: 0 0 0 3px var(--ldb-ui-focus-ring); outline: 2px solid transparent; outline-offset: 2px; }
            .ldb-toggle-slider:before {
                position: absolute; content: ""; height: 16px; width: 16px; left: 2px; top: 50%;
                transform: translateY(-50%); background: var(--ldb-ui-white); border-radius: 50%;
                box-shadow: var(--ldb-ui-shadow-xs); transition: transform var(--ldb-ui-duration-fast) var(--ldb-ui-ease-out);
            }
            .ldb-toggle-switch input:checked + .ldb-toggle-slider { background: var(--ldb-ui-accent); border-color: var(--ldb-ui-accent); }
            .ldb-toggle-switch input:checked + .ldb-toggle-slider:before { transform: translateY(-50%) translateX(16px); }

            .ldb-progress {
                padding: 12px; border: 1px solid var(--ldb-ui-border); border-radius: var(--ldb-ui-radius-md);
                background: var(--ldb-ui-surface-2); margin-top: 8px;
            }
            .ldb-progress-bar { height: 6px; background: var(--ldb-ui-surface-3); border-radius: var(--ldb-ui-radius-pill); overflow: hidden; }
            .ldb-progress-fill { height: 100%; background: var(--ldb-ui-accent); border-radius: var(--ldb-ui-radius-pill); transition: width var(--ldb-ui-duration-slow) var(--ldb-ui-ease-out); }
            .ldb-progress-text {
                margin-top: 8px; font-size: var(--ldb-ui-font-size-sm); font-variant-numeric: tabular-nums;
                color: var(--ldb-ui-muted); display: flex; justify-content: space-between; gap: 10px;
            }

            .ldb-report { margin-top: 12px; padding: 12px; border: 1px solid var(--ldb-ui-border); border-radius: var(--ldb-ui-radius-md); background: var(--ldb-ui-surface-2); }
            .ldb-report-title { display: inline-flex; align-items: center; gap: 6px; font-size: var(--ldb-ui-font-size-md); font-weight: 650; margin-bottom: 10px; color: var(--ldb-ui-text); }
            .ldb-report-section { margin-bottom: 10px; }
            .ldb-report-section:last-child { margin-bottom: 0; }
            .ldb-report-section-title { display: flex; align-items: center; gap: 6px; font-size: var(--ldb-ui-font-size-sm); font-weight: 600; margin-bottom: 6px; color: var(--ldb-ui-text); }
            .ldb-report-item { display: flex; align-items: center; gap: 8px; padding: 6px 8px; font-size: var(--ldb-ui-font-size-sm); border-radius: var(--ldb-ui-radius-xs); margin-bottom: 3px; }
            .ldb-report-item.success { background: var(--ldb-ui-success-alpha-06); }
            .ldb-report-item.failed { background: var(--ldb-ui-danger-alpha-06); }
            .ldb-report-item a { color: var(--ldb-ui-accent); text-decoration: none; }
            .ldb-report-item a:hover { text-decoration: underline; }
            .ldb-report-error { font-size: var(--ldb-ui-font-size-xs); font-family: var(--ldb-ui-font-mono); color: var(--ldb-ui-danger); padding: 2px 8px 6px 24px; opacity: 0.9; word-break: break-word; }

            .ldb-bookmarks-info {
                display: flex; align-items: center; justify-content: space-between; gap: 12px;
                padding: 12px 14px; border: 1px solid var(--ldb-ui-border); border-radius: var(--ldb-ui-radius-md);
                background: var(--ldb-ui-surface-2);
            }
            .ldb-bookmarks-count { font-size: calc(28px * var(--ldb-ui-font-scale, 1)); font-weight: 750; letter-spacing: -0.02em; font-variant-numeric: tabular-nums; line-height: 1.1; color: var(--ldb-ui-text); }
            .ldb-bookmarks-label { font-size: var(--ldb-ui-font-size-sm); color: var(--ldb-ui-muted); text-align: right; }

            .ldb-select-all {
                display: flex; align-items: center; justify-content: space-between; gap: 8px;
                padding: 8px 10px; border: 1px solid var(--ldb-ui-border); border-bottom: none;
                border-radius: var(--ldb-ui-radius-md) var(--ldb-ui-radius-md) 0 0;
                background: var(--ldb-ui-surface-2); font-size: var(--ldb-ui-font-size-sm);
            }
            .ldb-select-all label { display: inline-flex; align-items: center; gap: 6px; cursor: pointer; font-weight: 550; color: var(--ldb-ui-text); }
            .ldb-select-count { font-size: var(--ldb-ui-font-size-xs); font-variant-numeric: tabular-nums; color: var(--ldb-ui-muted); }

            .ldb-bookmark-list {
                margin-bottom: 10px; border: 1px solid var(--ldb-ui-border);
                border-radius: 0 0 var(--ldb-ui-radius-md) var(--ldb-ui-radius-md);
                overflow: hidden; background: var(--ldb-ui-surface); max-height: 260px; overflow-y: auto;
            }
            .ldb-bookmark-list::-webkit-scrollbar { width: 5px; }
            .ldb-bookmark-list::-webkit-scrollbar-thumb { background: color-mix(in srgb, rgb(var(--ldb-ui-neutral-overlay)), transparent 72%); border-radius: var(--ldb-ui-radius-pill); }
            .ldb-bookmark-item {
                display: flex; align-items: center; gap: 8px; padding: 8px 10px;
                border-bottom: 1px solid var(--ldb-ui-border); cursor: pointer;
                transition: background var(--ldb-ui-duration-instant) var(--ldb-ui-ease-out);
            }
            .ldb-bookmark-item:hover { background: var(--ldb-ui-surface-2); }
            .ldb-bookmark-item:last-child { border-bottom: none; }
            .ldb-bookmark-item input[type="checkbox"] { flex-shrink: 0; }
            .ldb-bookmark-item .title { flex: 1; min-width: 0; font-size: var(--ldb-ui-font-size-sm); font-weight: 550; line-height: 1.45; color: var(--ldb-ui-text); overflow-wrap: anywhere; }
            .ldb-bookmark-item .status {
                flex-shrink: 0; padding: 2px 8px; border-radius: var(--ldb-ui-radius-pill);
                font-size: calc(12px * var(--ldb-ui-font-scale, 1)); font-weight: 600; line-height: 1.4; color: var(--ldb-ui-muted); background: var(--ldb-ui-surface-3);
            }
            .ldb-bookmark-item .status.exported { color: var(--ldb-ui-success); background: var(--ldb-ui-success-alpha-12); }
            .ldb-bookmark-item .status.pending { color: var(--ldb-ui-warning); background: var(--ldb-ui-warning-alpha-12); }

            .ldb-view-header { margin-bottom: 10px; display: flex; flex-direction: column; gap: 8px; }
            .ldb-view-actions { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
            .ldb-view-action-btn { padding: 6px 11px; font-size: calc(13px * var(--ldb-ui-font-scale, 1)); white-space: nowrap; }
            .ldb-actions-more { position: relative; }
            .ldb-actions-more > summary { list-style: none; }
            .ldb-actions-more > summary::-webkit-details-marker { display: none; }
            .ldb-actions-more-menu {
                display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 6px;
                margin-top: 8px; padding: 8px; border-radius: var(--ldb-ui-radius-sm);
                border: 1px solid var(--ldb-ui-border); background: var(--ldb-ui-surface-2);
            }
            .ldb-actions-more[open] { width: 100%; }
            .ldb-view-status { margin-bottom: 10px; font-size: var(--ldb-ui-font-size-sm); color: var(--ldb-ui-muted); }
            .ldb-view-status[data-tone="success"] { color: var(--ldb-ui-success); }
            .ldb-view-status[data-tone="error"] { color: var(--ldb-ui-danger); }
            .ldb-view-summary { display: flex; flex-direction: column; gap: 10px; }
            .ldb-view-subsection { margin-top: 14px; padding-top: 14px; border-top: 1px solid var(--ldb-ui-border); }
            .ldb-view-section-title { margin-bottom: 8px; font-size: var(--ldb-ui-font-size-sm); font-weight: 650; color: var(--ldb-ui-text); }
            .ldb-view-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; }
            .ldb-view-card { border: 1px solid var(--ldb-ui-border); border-radius: var(--ldb-ui-radius-md); padding: 12px; background: var(--ldb-ui-surface-2); }
            .ldb-view-card.full { grid-column: 1 / -1; }
            .ldb-view-card-title { font-size: var(--ldb-ui-font-size-xs); font-weight: 600; color: var(--ldb-ui-muted); margin-bottom: 8px; }
            .ldb-view-metric-value { font-size: calc(26px * var(--ldb-ui-font-scale, 1)); font-weight: 750; letter-spacing: -0.02em; font-variant-numeric: tabular-nums; color: var(--ldb-ui-text); line-height: 1.1; }
            .ldb-view-metric-meta { margin-top: 5px; font-size: var(--ldb-ui-font-size-xs); color: var(--ldb-ui-muted); }
            .ldb-view-bars, .ldb-view-timeline, .ldb-view-link-graph, .ldb-view-funnel { display: flex; flex-direction: column; gap: 8px; }
            .ldb-view-bar-row { display: grid; grid-template-columns: minmax(0, 96px) 1fr auto; gap: 8px; align-items: center; }
            .ldb-view-timeline-item { display: grid; grid-template-columns: minmax(0, 76px) 1fr auto; gap: 8px; align-items: center; }
            .ldb-view-bar-label, .ldb-view-timeline-label, .ldb-view-link-path, .ldb-view-funnel-label {
                font-size: var(--ldb-ui-font-size-sm); color: var(--ldb-ui-text); white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
            }
            .ldb-view-bar-track { height: 6px; border-radius: var(--ldb-ui-radius-pill); overflow: hidden; background: var(--ldb-ui-surface-3); }
            .ldb-view-bar-fill { height: 100%; border-radius: var(--ldb-ui-radius-pill); background: var(--ldb-ui-accent); transition: width var(--ldb-ui-duration-normal) var(--ldb-ui-ease-out); }
            .ldb-view-bar-value, .ldb-view-timeline-value, .ldb-view-link-count, .ldb-view-funnel-value {
                font-size: var(--ldb-ui-font-size-xs); font-variant-numeric: tabular-nums; color: var(--ldb-ui-muted); white-space: nowrap;
            }
            .ldb-view-link-row, .ldb-view-funnel-row { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 8px; align-items: center; }
            .ldb-view-empty {
                border: 1px dashed color-mix(in srgb, rgb(var(--ldb-ui-neutral-overlay)), transparent 65%);
                border-radius: var(--ldb-ui-radius-md); padding: 18px 14px; background: var(--ldb-ui-surface-2);
                text-align: center; display: flex; flex-direction: column; align-items: center; gap: 6px;
            }
            .ldb-view-empty-title { font-size: var(--ldb-ui-font-size-md); font-weight: 650; color: var(--ldb-ui-text); }
            .ldb-view-empty-text { font-size: var(--ldb-ui-font-size-sm); line-height: 1.5; color: var(--ldb-ui-muted); max-width: 280px; }
            .ldb-view-highlight { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 8px; margin-bottom: 8px; }
            .ldb-view-pill { padding: 3px 8px; border-radius: var(--ldb-ui-radius-pill); border: 1px solid var(--ldb-ui-border); background: var(--ldb-ui-surface); font-size: var(--ldb-ui-font-size-xs); color: var(--ldb-ui-muted); }
            .ldb-view-report-preview {
                white-space: pre-wrap; word-break: break-word; font-size: var(--ldb-ui-font-size-sm); line-height: 1.6;
                color: var(--ldb-ui-text); border-radius: var(--ldb-ui-radius-sm); border: 1px solid var(--ldb-ui-border);
                background: var(--ldb-ui-surface-3); padding: 12px; max-height: 280px; overflow: auto;
            }

            .ldb-permission-panel { border: 1px solid var(--ldb-ui-border); border-radius: var(--ldb-ui-radius-md); background: var(--ldb-ui-surface-2); overflow: hidden; }
            .ldb-permission-row { display: flex; align-items: center; justify-content: space-between; gap: 10px; padding: 10px 12px; border-bottom: 1px solid var(--ldb-ui-border); }
            .ldb-permission-row:last-child { border-bottom: none; }
            .ldb-permission-label { font-size: var(--ldb-ui-font-size-sm); color: var(--ldb-ui-text); font-weight: 500; }
            .ldb-permission-select { min-width: 152px; }

            .ldb-log-panel { border: 1px solid var(--ldb-ui-border); border-radius: var(--ldb-ui-radius-md); overflow: hidden; background: var(--ldb-ui-surface-2); margin-top: 4px; }
            .ldb-log-header {
                display: flex; justify-content: space-between; align-items: center; padding: 9px 12px;
                cursor: pointer; user-select: none; background: var(--ldb-ui-surface-2);
                transition: background var(--ldb-ui-duration-fast) var(--ldb-ui-ease-out);
            }
            .ldb-log-header:hover { background: var(--ldb-ui-surface-3); }
            .ldb-log-title { display: inline-flex; align-items: center; gap: 7px; font-size: var(--ldb-ui-font-size-sm); color: var(--ldb-ui-text); font-weight: 650; }
            .ldb-log-badge {
                padding: 1px 7px; border-radius: var(--ldb-ui-radius-pill); border: 1px solid var(--ldb-ui-border);
                background: var(--ldb-ui-surface); font-size: var(--ldb-ui-font-size-xs); font-variant-numeric: tabular-nums; color: var(--ldb-ui-muted);
            }
            .ldb-log-content { padding: 10px 12px; border-top: 1px solid var(--ldb-ui-border); background: var(--ldb-ui-surface); }
            .ldb-log-content.collapsed { display: none; }
            .ldb-log-item { display: grid; grid-template-columns: 18px 1fr; gap: 8px; padding: 7px 0; border-bottom: 1px solid var(--ldb-ui-border); }
            .ldb-log-item:last-child { border-bottom: none; }
            .ldb-log-item .icon { font-size: var(--ldb-ui-font-size-md); line-height: 1.3; }
            .ldb-log-item .content { font-size: var(--ldb-ui-font-size-sm); color: var(--ldb-ui-text); line-height: 1.5; }
            .ldb-log-item .operation { font-weight: 600; }
            .ldb-log-item .time, .ldb-log-item .duration { margin-top: 2px; font-size: var(--ldb-ui-font-size-xs); font-variant-numeric: tabular-nums; color: var(--ldb-ui-muted); }
            .ldb-log-item .error { margin-top: 4px; color: var(--ldb-ui-danger); font-size: var(--ldb-ui-font-size-xs); }
            .ldb-log-empty { padding: 12px 0; color: var(--ldb-ui-muted); font-size: var(--ldb-ui-font-size-sm); text-align: center; }
            .ldb-log-actions { margin-top: 10px; display: flex; justify-content: flex-end; }
            .ldb-log-clear-btn {
                border: 1px solid var(--ldb-ui-border); background: var(--ldb-ui-surface-2); color: var(--ldb-ui-text);
                border-radius: var(--ldb-ui-radius-xs); padding: 6px 11px; cursor: pointer; font-size: calc(13px * var(--ldb-ui-font-scale, 1)); font-weight: 550;
                transition: background var(--ldb-ui-duration-fast) var(--ldb-ui-ease-out);
            }
            .ldb-log-clear-btn:hover { background: var(--ldb-ui-surface-3); }
            .ldb-control-btns { display: flex; gap: 8px; flex-wrap: wrap; margin-top: 8px; }

            /* Tab 导航 */
            .ldb-tabs { display: flex; border-bottom: 1px solid var(--ldb-ui-border); background: var(--ldb-ui-surface-2); padding: 0 8px; gap: 2px; }
            .ldb-tab {
                flex: 1; display: inline-flex; align-items: center; justify-content: center; gap: 5px;
                padding: 10px 6px; border: none; background: transparent; color: var(--ldb-ui-muted);
                font-size: var(--ldb-ui-font-size-sm); font-weight: 550; cursor: pointer; text-align: center;
                border-bottom: 2px solid transparent; user-select: none; font-family: inherit; white-space: nowrap;
                transition: color var(--ldb-ui-duration-fast) var(--ldb-ui-ease-out), border-color var(--ldb-ui-duration-fast) var(--ldb-ui-ease-out);
            }
            .ldb-tab:hover { color: var(--ldb-ui-text); }
            .ldb-tab.active { color: var(--ldb-ui-accent); font-weight: 650; border-bottom-color: var(--ldb-ui-accent); }
            .ldb-tab-content { display: none; }
            .ldb-tab-content.active { display: block; }

            /* 界面字号缩放控制卡 */
            .ldb-font-card {
                border: 1px solid var(--ldb-ui-border); border-radius: var(--ldb-ui-radius-md);
                background: var(--ldb-ui-surface-2); padding: 12px;
            }
            .ldb-font-card-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-bottom: 10px; }
            .ldb-font-scale-value {
                padding: 2px 8px; border-radius: var(--ldb-ui-radius-pill); font-size: var(--ldb-ui-font-size-xs);
                font-weight: 600; font-variant-numeric: tabular-nums; color: var(--ldb-ui-accent);
                background: var(--ldb-ui-accent-alpha-12); border: 1px solid var(--ldb-ui-accent-alpha-22);
            }
            .ldb-font-slider-row { display: flex; align-items: center; gap: 8px; margin-bottom: 10px; }
            .ldb-font-step-btn {
                min-width: 34px; height: 32px; padding: 0 8px; border-radius: var(--ldb-ui-radius-xs);
                border: 1px solid var(--ldb-ui-border); background: var(--ldb-ui-surface); color: var(--ldb-ui-text);
                font-size: var(--ldb-ui-font-size-sm); font-weight: 600; cursor: pointer;
                transition: background var(--ldb-ui-duration-fast) var(--ldb-ui-ease-out), border-color var(--ldb-ui-duration-fast) var(--ldb-ui-ease-out);
            }
            .ldb-font-step-btn:hover { background: var(--ldb-ui-surface-3); border-color: var(--ldb-ui-accent-alpha-35); }
            .ldb-font-slider { flex: 1; padding: 0 !important; border: none !important; background: transparent !important; accent-color: var(--ldb-ui-accent); cursor: pointer; }
            .ldb-font-presets { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 6px; }
            .ldb-font-preset-btn {
                padding: 6px 4px; border-radius: var(--ldb-ui-radius-xs); border: 1px solid var(--ldb-ui-border);
                background: var(--ldb-ui-surface); color: var(--ldb-ui-muted); font-size: var(--ldb-ui-font-size-xs);
                font-weight: 550; cursor: pointer; text-align: center; white-space: nowrap;
                transition: background var(--ldb-ui-duration-fast) var(--ldb-ui-ease-out), border-color var(--ldb-ui-duration-fast) var(--ldb-ui-ease-out), color var(--ldb-ui-duration-fast) var(--ldb-ui-ease-out);
            }
            .ldb-font-preset-btn:hover { color: var(--ldb-ui-text); border-color: var(--ldb-ui-accent-alpha-35); }
            .ldb-font-preset-btn.active { border-color: var(--ldb-ui-accent); background: var(--ldb-ui-accent-alpha-12); color: var(--ldb-ui-accent); font-weight: 650; }

            /* 响应式：平板档在前，手机档在后 */
            @media (max-width: 768px) {
                .ldb-notion-float-btn, .gclip-float-btn, .ldb-mini-btn { width: 46px; height: 46px; }
            }
            @media (max-width: 480px) {
                .ldb-panel {
                    right: 0 !important; left: 0 !important; top: auto !important; bottom: 0 !important;
                    width: 100% !important; max-height: 70vh; max-height: 70dvh;
                    border-radius: var(--ldb-ui-radius) var(--ldb-ui-radius) 0 0;
                }
                .ldb-mini-btn { right: 12px; bottom: 12px; }
                .ldb-view-grid { grid-template-columns: 1fr; }
                .ldb-view-card.full { grid-column: auto; }
                .ldb-notion-panel, .gclip-panel {
                    right: 0 !important; left: 0 !important; bottom: 0 !important;
                    width: 100% !important; max-width: 100vw !important; max-height: 70vh !important; max-height: 70dvh !important;
                    border-radius: var(--ldb-ui-radius) var(--ldb-ui-radius) 0 0;
                }
                .ldb-notion-float-btn, .gclip-float-btn {
                    right: 12px !important; bottom: 12px !important; width: 44px; height: 44px; font-size: var(--ldb-ui-font-size-xl);
                }
            }
`;

module.exports = { UI_CSS };
