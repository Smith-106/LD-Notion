"use strict";
// scripts/extension/background-lease-shim.js — MV3 Service Worker 可选主机权限校验、保活端口与跨 Tab 原子租约仲裁代码段生成器。

function buildBackgroundM2Runtime() {
    return `function validateOptionalHttpsHost(url) {
    try {
        const raw = String(url || "");
        if (/[\\x00-\\x1f\\x7f]/.test(raw)) return null;
        const parsed = new URL(raw);
        if (parsed.protocol !== "https:") return null;
        if (parsed.username || parsed.password) return null;
        if (parsed.port && parsed.port !== "443") return null;
        const host = parsed.hostname.toLowerCase();
        if (!host || host.endsWith(".") || !host.includes(".")) return null;
        if (isLocalUrl(raw)) return null;
        if (host === "metadata.google.internal" || host === "metadata.goog" || host === "instance-data"
            || host.endsWith(".local") || host.endsWith(".internal")
            || host.endsWith(".localtest.me") || host.endsWith(".lvh.me")
            || host.endsWith(".nip.io") || host.endsWith(".sslip.io")) {
            return null;
        }
        return host;
    } catch { return null; }
}

async function isUrlAllowedWithOptionalPermissions(url) {
    if (isUrlAllowed(url)) return { allowed: true, optionalHost: null };
    const host = validateOptionalHttpsHost(url);
    if (!host) return { allowed: false, optionalHost: null };
    if (typeof chrome === "undefined" || !chrome.permissions || typeof chrome.permissions.contains !== "function") {
        return { allowed: false, optionalHost: null };
    }
    try {
        const granted = await chrome.permissions.contains({ origins: ["https://" + host + "/*"] });
        return granted ? { allowed: true, optionalHost: host } : { allowed: false, optionalHost: null };
    } catch {
        return { allowed: false, optionalHost: null };
    }
}

// M2: MV3 Service Worker 保活端口与在途请求 AbortController 注册表
const _activeKeepalivePorts = new Set();
const _activeFetchRequests = new Map();
if (typeof chrome !== "undefined" && chrome.runtime && chrome.runtime.onConnect && typeof chrome.runtime.onConnect.addListener === "function") {
    chrome.runtime.onConnect.addListener((port) => {
        if (!port || port.name !== "ld-notion-keepalive") return;
        if (!isSameExtensionSender(port.sender)) {
            try { port.disconnect(); } catch (_) {}
            return;
        }
        _activeKeepalivePorts.add(port);
        if (port.onMessage && typeof port.onMessage.addListener === "function") {
            port.onMessage.addListener((msg) => {
                if (msg && msg.type === "ping") {
                    try { port.postMessage({ type: "pong", ts: Date.now() }); } catch (_) {}
                }
            });
        }
        if (port.onDisconnect && typeof port.onDisconnect.addListener === "function") {
            port.onDisconnect.addListener(() => {
                _activeKeepalivePorts.delete(port);
            });
        }
    });
}

// M2: MV3 跨 Tab 原子租约仲裁器（单 SW 进程按 key 串行队列直读直写 chrome.storage.local）
const _leaseOpQueues = new Map();

function _storageLocalGetKey(key) {
    return new Promise((resolve) => {
        if (typeof chrome === "undefined" || !chrome.storage || !chrome.storage.local) {
            resolve(undefined);
            return;
        }
        try {
            chrome.storage.local.get([key], (data) => {
                resolve(data ? data[key] : undefined);
            });
        } catch (_) {
            resolve(undefined);
        }
    });
}

function _storageLocalSetKey(key, value) {
    return new Promise((resolve, reject) => {
        if (typeof chrome === "undefined" || !chrome.storage || !chrome.storage.local) {
            resolve();
            return;
        }
        let settled = false;
        const done = (err) => {
            if (settled) return;
            settled = true;
            if (err) reject(err);
            else resolve();
        };
        try {
            const p = chrome.storage.local.set({ [key]: value }, () => {
                if (chrome.runtime && chrome.runtime.lastError) {
                    done(new Error(chrome.runtime.lastError.message));
                } else {
                    done(null);
                }
            });
            if (p && typeof p.then === "function") {
                p.then(() => done(null), (err) => done(err));
            }
        } catch (err) {
            done(err);
        }
    });
}

function _parseLeaseRecord(raw) {
    if (!raw) return {};
    if (typeof raw === "object") return raw;
    try { return JSON.parse(String(raw)) || {}; } catch (_) { return {}; }
}

function handleLeaseOp(payload) {
    const { op, key, owner, ttlMs } = payload || {};
    if (!key || typeof key !== "string" || !key.startsWith("ldb_")) {
        return Promise.reject(new Error("Invalid lease key"));
    }
    const prev = _leaseOpQueues.get(key) || Promise.resolve();
    const task = prev.then(async () => {
        const now = Date.now();
        const safeTtl = (Number.isFinite(Number(ttlMs)) && Number(ttlMs) > 0)
            ? Math.min(Number(ttlMs), 3600000)
            : 180000;
        const current = _parseLeaseRecord(await _storageLocalGetKey(key));
        if (op === "acquire") {
            if (!owner || typeof owner !== "string") throw new Error("Invalid lease owner");
            if (current.owner && Number(current.expiresAt) > now && current.owner !== owner) {
                return { acquired: false, lease: null, holder: current.owner };
            }
            const lease = { owner, expiresAt: now + safeTtl };
            await _storageLocalSetKey(key, JSON.stringify(lease));
            return { acquired: true, lease };
        }
        if (op === "renew") {
            if (!owner || !current.owner || current.owner !== owner) {
                return { renewed: false, lease: null };
            }
            const lease = { owner, expiresAt: now + safeTtl };
            await _storageLocalSetKey(key, JSON.stringify(lease));
            return { renewed: true, lease };
        }
        if (op === "release") {
            if (owner && current.owner && current.owner === owner) {
                await _storageLocalSetKey(key, "{}");
                return { released: true };
            }
            return { released: false };
        }
        throw new Error("Unsupported lease op: " + String(op || ""));
    });
    const tail = task.then(() => {}, () => {}).finally(() => {
        if (_leaseOpQueues.get(key) === tail) _leaseOpQueues.delete(key);
    });
    _leaseOpQueues.set(key, tail);
    return task;
}`;
}

module.exports = {
    buildBackgroundM2Runtime,
};
