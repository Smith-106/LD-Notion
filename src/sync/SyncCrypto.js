"use strict";

// SyncCrypto — SHA-256 哈希助手 + encryptBlob/decryptBlob(PBKDF2-200000/AES-256-GCM)
// 原语与 CredentialVault 同款(auth/index.js _deriveKey/_persistCurrentState),零新依赖。
// M-1 共识: URL 哈希化禁止复用 Utils.apiKeyHash(djb2 32 位非加密),必须 SHA-256。

const { SyncConstants } = require("./constants");

// 环境判断: crypto.subtle 在 page context 可用,node(测试)用 fallback
const subtle = () => {
    if (typeof globalThis.crypto?.subtle?.digest === "function") return globalThis.crypto.subtle;
    return null;
};

const bytesToHex = (bytes) => {
    const arr = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    let hex = "";
    for (let i = 0; i < arr.length; i++) {
        hex += arr[i].toString(16).padStart(2, "0");
    }
    return hex;
};

const base64ToBytes = (b64) => {
    if (typeof Buffer !== "undefined") return new Uint8Array(Buffer.from(b64, "base64"));
    const binary = atob(b64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return bytes;
};

const bytesToBase64 = (bytes) => {
    // 浏览器 subtle.encrypt 返回 ArrayBuffer(无 length 迭代语义) —
    // 先包 Uint8Array, 否则循环体不执行 → 空密文不可解(全盘审计修复, 对照 auth 侧 new Uint8Array 写法)
    const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    if (typeof Buffer !== "undefined") return Buffer.from(view).toString("base64");
    let binary = "";
    for (let i = 0; i < view.length; i++) binary += String.fromCharCode(view[i]);
    return btoa(binary);
};

const SyncCrypto = {
    /**
     * SHA-256 hex(URL 哈希化唯一 canonical 函数)
     * @returns {Promise<string>}
     */
    async sha256Hex(str) {
        const text = String(str ?? "");
        const encoder = new TextEncoder();
        const subtleApi = subtle();
        if (subtleApi) {
            const digest = await subtleApi.digest("SHA-256", encoder.encode(text));
            return bytesToHex(digest);
        }
        // node fallback(crypto 模块)
        const { createHash } = require("crypto");
        return createHash("sha256").update(text).digest("hex");
    },

    // --- encryptBlob / decryptBlob (PBKDF2-600000 + AES-256-GCM, 16B salt / 12B IV, F-34) ---

    DEFAULT_PBKDF2_ITERATIONS: 600000,

    async _deriveKey(passphrase, saltBytes, iterations = 600000) {
        const encoder = new TextEncoder();
        const subtleApi = subtle();
        if (subtleApi) {
            const baseKey = await subtleApi.importKey(
                "raw", encoder.encode(passphrase), "PBKDF2", false, ["deriveKey"]
            );
            return subtleApi.deriveKey(
                { name: "PBKDF2", salt: saltBytes, iterations, hash: "SHA-256" },
                baseKey,
                { name: "AES-GCM", length: 256 },
                false,
                ["encrypt", "decrypt"]
            );
        }
        // node fallback
        const { pbkdf2Sync, createCipheriv } = require("crypto");
        return { mode: "node", key: pbkdf2Sync(passphrase, saltBytes, iterations, 32, "sha256"), createCipheriv };
    },

    _randomBytes(n) {
        if (typeof globalThis.crypto?.getRandomValues === "function") {
            const arr = new Uint8Array(n);
            globalThis.crypto.getRandomValues(arr);
            return arr;
        }
        const { randomBytes } = require("crypto");
        return randomBytes(n);
    },

    /**
     * 加密 payload(异步)
     * @param {string} passphrase
     * @param {string} plaintext
     * @returns {Promise<{v:number, salt:string, iv:string, ct:string}>}
     */
    async encryptBlob(passphrase, plaintext, { aad = "", iterations = SyncCrypto.DEFAULT_PBKDF2_ITERATIONS } = {}) {
        if (!passphrase) throw new Error("加密需要 passphrase");
        const safeIter = Number.isInteger(iterations) && iterations >= 100000 && iterations <= 2000000
            ? iterations : SyncCrypto.DEFAULT_PBKDF2_ITERATIONS;
        const salt = this._randomBytes(16);
        const iv = this._randomBytes(12);
        const encoder = new TextEncoder();
        const aadBytes = aad ? encoder.encode(String(aad)) : null;
        const subtleApi = subtle();
        let ciphertext;
        if (subtleApi) {
            const key = await this._deriveKey(passphrase, salt, safeIter);
            const alg = aadBytes ? { name: "AES-GCM", iv, additionalData: aadBytes } : { name: "AES-GCM", iv };
            ciphertext = await subtleApi.encrypt(alg, key, encoder.encode(plaintext));
        } else {
            const { createCipheriv } = require("crypto");
            const key = require("crypto").pbkdf2Sync(passphrase, salt, safeIter, 32, "sha256");
            const cipher = createCipheriv("aes-256-gcm", key, iv);
            if (aadBytes) cipher.setAAD(aadBytes);
            const body = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
            // 3/3 共识(dsf+glm+qwen): Node 兼底必须追加 16B GCM 认证标签, 否则 ct 与
            // WebCrypto 输出格式不一致 → 自解与跨端解密均必失败(静默不可恢复)。
            ciphertext = Buffer.concat([body, cipher.getAuthTag()]);
        }
        return {
            v: 1,
            iter: safeIter,
            salt: bytesToBase64(salt),
            iv: bytesToBase64(iv),
            ct: bytesToBase64(ciphertext),
        };
    },

    /**
     * 解密 payload; 错口令/损坏 throw
     * @param {string} passphrase
     * @param {Object} blob - {v, salt, iv, ct, iter?}
     * @returns {Promise<string>}
     */
    async decryptBlob(passphrase, blob, { aad = "" } = {}) {
        if (!passphrase || !blob || blob.v !== 1) throw new Error("无效的加密 payload");
        const salt = base64ToBytes(blob.salt);
        const iv = base64ToBytes(blob.iv);
        const ct = base64ToBytes(blob.ct);
        // F-34: 强制校验 12B IV、>=16B salt 与迭代次数下限（兼容旧 v1 默认 200000）
        const safeIter = blob.iter === undefined ? 200000 : Number(blob.iter);
        if (salt.length < 16 || iv.length !== 12 || !Number.isInteger(safeIter) || safeIter < 100000 || safeIter > 2000000) {
            throw new Error("口令错误或数据损坏");
        }
        const aadBytes = aad ? new TextEncoder().encode(String(aad)) : null;
        const subtleApi = subtle();
        if (subtleApi) {
            const key = await this._deriveKey(passphrase, salt, safeIter);
            try {
                const alg = aadBytes ? { name: "AES-GCM", iv, additionalData: aadBytes } : { name: "AES-GCM", iv };
                const plain = await subtleApi.decrypt(alg, key, ct);
                return new TextDecoder().decode(plain);
            } catch (e) {
                throw new Error("口令错误或数据损坏");
            }
        }
        const { createDecipheriv } = require("crypto");
        const key = require("crypto").pbkdf2Sync(passphrase, salt, safeIter, 32, "sha256");
        try {
            // P4 收敛(c10): ct.length === 16 为合法空明文(仅 16 字节 GCM 标签),
            // 与 WebCrypto 路径一致; 仅 < 16 才是截断密文
            if (ct.length < 16) throw new Error("密文过短");
            const decipher = createDecipheriv("aes-256-gcm", key, iv);
            if (aadBytes) decipher.setAAD(aadBytes);
            // GCM 标签为末 16 字节(与 WebCrypto 输出一致)
            decipher.setAuthTag(ct.subarray(ct.length - 16));
            return Buffer.concat([decipher.update(ct.subarray(0, ct.length - 16)), decipher.final()]).toString("utf8");
        } catch (e) {
            throw new Error("口令错误或数据损坏");
        }
    },
};

module.exports = { SyncCrypto };
