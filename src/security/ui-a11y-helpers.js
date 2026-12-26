"use strict";
/**
 * src/security/ui-a11y-helpers.js — ConfirmationDialog 焦点陷阱/还原与 UndoManager Toast 暂停/恢复无障碍助手
 *
 * 严格遵循 ARCH-05（不直接调用全局 document.querySelector/createElement 等，仅通过入参节点与事件协作）。
 */

const FOCUSABLE_SELECTOR = [
    "button:not([disabled])",
    "[href]",
    "input:not([disabled])",
    "select:not([disabled])",
    "textarea:not([disabled])",
    '[tabindex]:not([tabindex="-1"])',
].join(", ");

function getFocusableElements(container) {
    if (!container || typeof container.querySelectorAll !== "function") return [];
    return Array.from(container.querySelectorAll(FOCUSABLE_SELECTOR)).filter((el) => {
        if (!el || el.disabled) return false;
        if (el.getAttribute && el.getAttribute("aria-hidden") === "true") return false;
        if (el.style && el.style.display === "none") return false;
        return typeof el.focus === "function";
    });
}

function createDialogFocusController(dialogEl, doc) {
    const previousActive = doc && doc.activeElement && typeof doc.activeElement.focus === "function"
        ? doc.activeElement
        : null;

    const handleKeydown = (e, onEscape) => {
        if (!e) return;
        if (e.key === "Escape") {
            if (typeof onEscape === "function") onEscape();
            return;
        }
        if (e.key !== "Tab") return;

        const focusables = getFocusableElements(dialogEl);
        if (focusables.length === 0) {
            if (typeof e.preventDefault === "function") e.preventDefault();
            return;
        }
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        const active = doc ? doc.activeElement : null;
        const currentIdx = focusables.indexOf(active);

        if (e.shiftKey) {
            if (currentIdx <= 0) {
                if (typeof e.preventDefault === "function") e.preventDefault();
                last.focus();
            }
        } else if (currentIdx === -1 || currentIdx >= focusables.length - 1) {
            if (typeof e.preventDefault === "function") e.preventDefault();
            first.focus();
        }
    };

    const restoreFocus = () => {
        if (!previousActive) return;
        if (previousActive.isConnected === false) return;
        try {
            previousActive.focus();
        } catch (_) { /* 节点不可聚焦时静默降级 */ }
    };

    return { handleKeydown, restoreFocus };
}

function attachToastPauseController(toastEl, options = {}) {
    const durationMs = Math.max(0, Number(options.durationMs) || 0);
    const onTimeout = typeof options.onTimeout === "function" ? options.onTimeout : null;

    let remainingMs = durationMs;
    let startedAt = Date.now();
    let timerId = null;
    let paused = false;
    let cancelled = false;

    const setBarPlayState = (state) => {
        const bar = toastEl && typeof toastEl.querySelector === "function"
            ? toastEl.querySelector(".ldb-undo-progress-bar")
            : null;
        if (bar && bar.style) {
            bar.style.animationPlayState = state;
        }
    };

    const arm = () => {
        if (cancelled || !onTimeout) return;
        if (timerId) clearTimeout(timerId);
        startedAt = Date.now();
        timerId = setTimeout(() => {
            timerId = null;
            remainingMs = 0;
            onTimeout();
        }, Math.max(0, remainingMs));
    };

    const pause = () => {
        if (cancelled || paused) return;
        paused = true;
        if (timerId) {
            clearTimeout(timerId);
            timerId = null;
        }
        remainingMs = Math.max(0, remainingMs - (Date.now() - startedAt));
        setBarPlayState("paused");
    };

    const resume = () => {
        if (cancelled || !paused) return;
        paused = false;
        setBarPlayState("running");
        arm();
    };

    const cancel = () => {
        cancelled = true;
        if (timerId) {
            clearTimeout(timerId);
            timerId = null;
        }
        if (toastEl && typeof toastEl.removeEventListener === "function") {
            toastEl.removeEventListener("mouseenter", pause);
            toastEl.removeEventListener("mouseleave", resume);
            toastEl.removeEventListener("focusin", pause);
            toastEl.removeEventListener("focusout", resume);
        }
    };

    const getRemainingTime = () => {
        if (cancelled) return 0;
        if (paused) return Math.max(0, remainingMs);
        return Math.max(0, remainingMs - (Date.now() - startedAt));
    };

    if (toastEl && typeof toastEl.addEventListener === "function") {
        toastEl.addEventListener("mouseenter", pause);
        toastEl.addEventListener("mouseleave", resume);
        toastEl.addEventListener("focusin", pause);
        toastEl.addEventListener("focusout", resume);
    }

    arm();
    return { pause, resume, cancel, getRemainingTime, getTimerId: () => timerId };
}

module.exports = {
    getFocusableElements,
    createDialogFocusController,
    attachToastPauseController,
};
