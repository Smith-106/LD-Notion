"use strict";

/**
 * BackupCrypto — 纯 WebCrypto 本地备份加密工具（AES-256-GCM + PBKDF2-SHA256）
 *
 * 架构约束（M1）:
 * - 独立于已编译期剪枝的 src/sync/，绝不 require("../sync") 或 require("crypto")
 * - 仅使用标准 WebCrypto (globalThis.crypto / crypto.subtle)，兼容 Chrome 80+ 与 Node 18+
 * - AAD 绑定协议标识，随机 16B salt + 12B IV，防篡改与低迭代降级攻击
 */

const FORMAT = "ld-notion-encrypted-backup";
const VERSION = 1;
const KDF = "PBKDF2-SHA256";
const CIPHER = "AES-256-GCM";
const AAD = "ld-notion-backup-v1";
const DEFAULT_ITERATIONS = 210000;
const MIN_ITERATIONS = 100000;
const MAX_ITERATIONS = 2000000;
const SALT_BYTES = 16;
const IV_BYTES = 12;
const B64_CHUNK_SIZE = 32768;

function getWebCrypto() {
    const webCrypto = globalThis.crypto;
    if (!webCrypto || typeof webCrypto.getRandomValues !== "function" || !webCrypto.subtle) {
        throw new Error("当前运行环境不支持 WebCrypto (crypto.subtle)");
    }
    return webCrypto;
}

function bytesToBase64(bytes) {
    const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    if (typeof btoa === "function") {
        let binary = "";
        for (let i = 0; i < view.length; i += B64_CHUNK_SIZE) {
            const slice = view.subarray(i, i + B64_CHUNK_SIZE);
            binary += String.fromCharCode.apply(null, slice);
        }
        return btoa(binary);
    }
    if (typeof Buffer !== "undefined") {
        return Buffer.from(view.buffer, view.byteOffset, view.byteLength).toString("base64");
    }
    throw new Error("当前环境不支持 Base64 编码");
}

function base64ToBytes(input) {
    const normalized = String(input || "").replace(/\s+/g, "");
    if (!normalized) return new Uint8Array(0);
    if (typeof atob === "function") {
        const binary = atob(normalized);
        const out = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i++) {
            out[i] = binary.charCodeAt(i);
        }
        return out;
    }
    if (typeof Buffer !== "undefined") {
        const buf = Buffer.from(normalized, "base64");
        return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
    }
    throw new Error("当前环境不支持 Base64 解码");
}

function normalizePassphrase(passphrase) {
    if (typeof passphrase !== "string" || passphrase.length === 0) {
        throw new Error("加密口令不能为空");
    }
    return passphrase;
}

function validateIterations(iterations) {
    const n = Number(iterations);
    if (!Number.isInteger(n) || n < MIN_ITERATIONS || n > MAX_ITERATIONS) {
        throw new Error(`PBKDF2 迭代次数无效（须在 ${MIN_ITERATIONS}–${MAX_ITERATIONS} 之间）`);
    }
    return n;
}

async function deriveAesKey(webCrypto, passphrase, salt, iterations, usages) {
    const rawKey = await webCrypto.subtle.importKey(
        "raw",
        new TextEncoder().encode(passphrase),
        { name: "PBKDF2" },
        false,
        ["deriveKey"]
    );
    return webCrypto.subtle.deriveKey(
        { name: "PBKDF2", salt, iterations, hash: "SHA-256" },
        rawKey,
        { name: "AES-GCM", length: 256 },
        false,
        usages
    );
}

const BackupCrypto = {
    FORMAT,
    VERSION,
    KDF,
    CIPHER,
    AAD,
    DEFAULT_ITERATIONS,
    MIN_ITERATIONS,
    MAX_ITERATIONS,

    isEncryptedEnvelope(value) {
        return Boolean(
            value
            && typeof value === "object"
            && !Array.isArray(value)
            && value.format === FORMAT
        );
    },

    async encryptJson(data, passphrase, opts = {}) {
        const secret = normalizePassphrase(passphrase);
        const iterations = validateIterations(opts.iterations ?? DEFAULT_ITERATIONS);
        const webCrypto = getWebCrypto();

        const salt = new Uint8Array(SALT_BYTES);
        const iv = new Uint8Array(IV_BYTES);
        webCrypto.getRandomValues(salt);
        webCrypto.getRandomValues(iv);

        const key = await deriveAesKey(webCrypto, secret, salt, iterations, ["encrypt"]);
        const plaintext = new TextEncoder().encode(JSON.stringify(data));
        const additionalData = new TextEncoder().encode(AAD);

        const encryptedBuf = await webCrypto.subtle.encrypt(
            { name: "AES-GCM", iv, additionalData },
            key,
            plaintext
        );

        return {
            format: FORMAT,
            version: VERSION,
            kdf: KDF,
            iterations,
            cipher: CIPHER,
            aad: AAD,
            salt: bytesToBase64(salt),
            iv: bytesToBase64(iv),
            ciphertext: bytesToBase64(new Uint8Array(encryptedBuf)),
        };
    },

    async decryptJson(envelope, passphrase) {
        const secret = normalizePassphrase(passphrase);
        if (!BackupCrypto.isEncryptedEnvelope(envelope)) {
            throw new Error("无效的加密备份信封格式");
        }
        if (envelope.version !== VERSION || envelope.kdf !== KDF || envelope.cipher !== CIPHER || envelope.aad !== AAD) {
            throw new Error("不支持的加密备份版本或算法参数");
        }
        const iterations = validateIterations(envelope.iterations);
        const salt = base64ToBytes(envelope.salt);
        const iv = base64ToBytes(envelope.iv);
        const ciphertext = base64ToBytes(envelope.ciphertext);
        if (salt.length !== SALT_BYTES || iv.length !== IV_BYTES || ciphertext.length === 0) {
            throw new Error("加密备份载荷参数长度无效");
        }

        const webCrypto = getWebCrypto();
        const key = await deriveAesKey(webCrypto, secret, salt, iterations, ["decrypt"]);
        const additionalData = new TextEncoder().encode(AAD);

        let decryptedBuf;
        try {
            decryptedBuf = await webCrypto.subtle.decrypt(
                { name: "AES-GCM", iv, additionalData },
                key,
                ciphertext
            );
        } catch {
            throw new Error("备份解密失败：口令错误或密文已损坏");
        }

        const text = new TextDecoder("utf-8").decode(new Uint8Array(decryptedBuf));
        try {
            return JSON.parse(text);
        } catch {
            throw new Error("解密后的备份内容不是合法 JSON");
        }
    },
};

module.exports = { BackupCrypto };
