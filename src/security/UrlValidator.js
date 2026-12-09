"use strict";

// URL 安全校验：防止自定义 baseUrl 将 API key 泄露到攻击者服务器
const UrlValidator = {
    // 已知 AI 服务商域名白名单
    AI_ALLOWED_HOSTS: new Set([
        "api.openai.com",
        "api.anthropic.com",
        "generativelanguage.googleapis.com",
    ]),

    // 本地/私有地址（Obsidian Local REST API 仅运行在本地）
    LOCAL_HOSTS: new Set(["127.0.0.1", "localhost", "::1"]),

    // 云元数据与常见内网保留主机名黑名单（F-08）
    CLOUD_METADATA_HOSTS: new Set([
        "metadata",
        "metadata.google.internal",
        "metadata.goog",
        "instance-data",
    ]),

    // v3.14.6 (XN-02) + F-08: 通配/DNS 重绑定域名后缀黑名单
    WILDCARD_DNS_PATTERN: /(?:^|\.)(nip\.io|sslip\.io|xip\.io|loca\.lt|ssrf\.sh|localtest\.me|lvh\.me|vcap\.me|traefik\.me)$/i,

    // 控制字符或内嵌凭证检查（F-08/F-18：防 CRLF 注入与 userinfo 绕过）
    _hasControlChars: (raw) => typeof raw !== "string" || /[\x00-\x1f\x7f]/.test(raw),

    // 校验 AI 请求 baseUrl：白名单或 HTTPS（非空时）
    validateAiBaseUrl: (baseUrl) => {
        if (!baseUrl) return true;
        if (UrlValidator._hasControlChars(baseUrl)) return false;
        let parsed;
        try {
            parsed = new URL(baseUrl);
        } catch {
            return false;
        }
        if (parsed.protocol !== "https:") return false;
        if (parsed.username || parsed.password || parsed.search || parsed.hash) return false;
        const host = parsed.hostname.replace(/\.+$/, "").toLowerCase();
        if (UrlValidator.AI_ALLOWED_HOSTS.has(host)) {
            return parsed.port === "" || parsed.port === "443";
        }
        // F-09/F-08: 禁止以 *.amazonaws.com 或单标签内网短名充当 AI 反代端点
        if (host === "amazonaws.com" || host.endsWith(".amazonaws.com")) return false;
        if (!host.startsWith("[") && !host.includes(".")) return false;
        // 允许自定义 HTTPS 域名（用户自建反代），但拒绝 localhost/内网/元数据/通配 DNS
        return !UrlValidator._isPrivateHost(parsed.hostname) && !UrlValidator._isSuspiciousHostname(parsed.hostname);
    },

    // 校验 Obsidian API URL：仅允许本地地址且无路径/查询/凭证注入（F-08/F-18）
    validateObsidianUrl: (apiUrl) => {
        if (!apiUrl || UrlValidator._hasControlChars(apiUrl)) return false;
        let parsed;
        try {
            parsed = new URL(apiUrl);
        } catch {
            return false;
        }
        if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;
        if (parsed.username || parsed.password || parsed.search || parsed.hash) return false;
        if (parsed.pathname !== "" && parsed.pathname !== "/") return false;
        const host = parsed.hostname.replace(/^\[|\]$/g, "").toLowerCase();
        return UrlValidator.LOCAL_HOSTS.has(host);
    },

    // 校验页面外部 URL（icon/cover/链接/抓取目标），统一 SSRF 边界原语
    validatePageExternalUrl: (url) => {
        if (!url || UrlValidator._hasControlChars(url)) return false;
        let parsed;
        try {
            parsed = new URL(url);
        } catch {
            return false;
        }
        if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;
        if (parsed.username || parsed.password) return false;
        return !UrlValidator._isPrivateHost(parsed.hostname) && !UrlValidator._isSuspiciousHostname(parsed.hostname);
    },

    // 完整 8 组 16-bit IPv6 解析器（支持 :: 压缩与尾段点分 IPv4），非法语法返回 null（fail-closed）
    _parseIPv6: (bare) => {
        if (!bare || typeof bare !== "string" || bare.includes("%")) return null;
        let text = bare.toLowerCase();
        // 处理尾段点分 IPv4（如 ::ffff:127.0.0.1）
        if (text.includes(".")) {
            const lastColon = text.lastIndexOf(":");
            if (lastColon === -1) return null;
            const ipv4Part = text.slice(lastColon + 1);
            const m = ipv4Part.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
            if (!m) return null;
            const octets = [Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4])];
            if (octets.some((o) => o > 255)) return null;
            const hi = ((octets[0] << 8) | octets[1]).toString(16);
            const lo = ((octets[2] << 8) | octets[3]).toString(16);
            text = `${text.slice(0, lastColon + 1)}${hi}:${lo}`;
        }
        const halves = text.split("::");
        if (halves.length > 2) return null;
        const left = halves[0] ? halves[0].split(":") : [];
        const right = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
        const total = left.length + right.length;
        if (halves.length === 1 && total !== 8) return null;
        if (halves.length === 2 && total > 7) return null;
        const pad = new Array(8 - total).fill("0");
        const parts = halves.length === 2 ? [...left, ...pad, ...right] : left;
        if (parts.length !== 8) return null;
        const groups = new Array(8);
        for (let i = 0; i < 8; i++) {
            if (!/^[0-9a-f]{1,4}$/.test(parts[i])) return null;
            groups[i] = parseInt(parts[i], 16);
        }
        return groups;
    },

    // v3.14.6 (XN-02) + F-08: 可疑 hostname 静态判定 —— 通配 DNS 后缀 + 纵深防御非规范 IP 字面量
    _isSuspiciousHostname: (hostname) => {
        const h = String(hostname).replace(/\.+$/, "").toLowerCase();
        if (!h) return true;
        if (UrlValidator.WILDCARD_DNS_PATTERN.test(h)) return true;
        // 纵深防御: 纯数字整数 / 0x 十六进制整体 / 混合段 0x|0b 前缀(WHATWG 已归一化, 兜底)
        if (/^\d+$/.test(h)) return true;
        if (/^0x[0-9a-f]+$/i.test(h)) return true;
        const segs = h.split(".");
        if (segs.length === 4 && segs.some((s) => /^0x/i.test(s) || /^0b/i.test(s))) return true;
        if (segs.length === 4 && /^\d+$/.test(segs[3]) && segs.some((s) => /^0\d+$/.test(s))) return true;
        return false;
    },

    // 判断是否为私有/内网/保留主机（F-08: 完整 IPv4/IPv6 网段 + 云元数据 + 单标签内网短名）
    _isPrivateHost: (hostname) => {
        const normalized = String(hostname).replace(/\.+$/, "").toLowerCase();
        if (!normalized) return true;
        if (
            UrlValidator.LOCAL_HOSTS.has(normalized)
            || normalized.endsWith(".localhost")
            || normalized.endsWith(".local")
            || normalized.endsWith(".internal")
            || UrlValidator.CLOUD_METADATA_HOSTS.has(normalized)
            || normalized.endsWith(".metadata.google.internal")
        ) return true;
        const m = normalized.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
        if (m) {
            const [a, b, c] = [parseInt(m[1], 10), parseInt(m[2], 10), parseInt(m[3], 10)];
            if (a === 127 || a === 0) return true;
            if (a === 10) return true;
            if (a === 100 && b >= 64 && b <= 127) return true;
            if (a === 172 && b >= 16 && b <= 31) return true;
            if (a === 192 && b === 168) return true;
            if (a === 192 && b === 0 && (c === 0 || c === 2)) return true;
            if (a === 198 && (b === 18 || b === 19)) return true;
            if (a === 198 && b === 51 && c === 100) return true;
            if (a === 203 && b === 0 && c === 113) return true;
            if (a === 169 && b === 254) return true;
            if (a >= 224) return true;
            return false;
        }
        if (normalized.startsWith("[")) {
            const bare = normalized.replace(/^\[|\]$/g, "");
            const groups = UrlValidator._parseIPv6(bare);
            if (!groups) return true;
            const [g0, g1, g2, g3, g4, g5, g6, g7] = groups;
            const embedV4 = (hi, lo) => `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
            // ::/96（含 ::、::1、::2 及 IPv4-compatible ::a.b.c.d；公网 IPv4-compatible 如 ::2606:4700 递归返回 false）
            if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0) {
                return UrlValidator._isPrivateHost(embedV4(g6, g7));
            }
            // IPv4-mapped ::ffff:0:0/96 与 IPv4-translated ::ffff:0:0:0/96
            if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && ((g4 === 0 && g5 === 0xffff) || (g4 === 0xffff && g5 === 0))) {
                return UrlValidator._isPrivateHost(embedV4(g6, g7));
            }
            // 6to4 (2002::/16)、Teredo (2001::/32)、Documentation (2001:db8::/32)、Discard (100::/64)、NAT64 (64:ff9b::)
            if (g0 === 0x2002) return true;
            if (g0 === 0x2001 && (g1 === 0 || g1 === 0x0db8)) return true;
            if (g0 === 0x0100 && g1 === 0 && g2 === 0 && g3 === 0) return true;
            if (g0 === 0x0064 && g1 === 0xff9b) return true;
            // ULA (fc00::/7)、Link-local (fe80::/10)、Site-local (fec0::/10)、Multicast (ff00::/8)
            if ((g0 & 0xfe00) === 0xfc00) return true;
            if ((g0 & 0xffc0) === 0xfe80 || (g0 & 0xffc0) === 0xfec0) return true;
            if ((g0 & 0xff00) === 0xff00) return true;
            return false;
        }
        // F-08: 单标签内网/容器短名（如 intranet、redis、kubernetes）一律视为非公网目标
        if (!normalized.includes(".")) return true;
        return false;
    },
};

module.exports = { UrlValidator };
