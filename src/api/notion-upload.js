"use strict";

// api/notion-upload.js — Notion 文件上传簇（TASK T4, API 域拆分）。
// 从 api/index.js 程序化提取，逻辑零修改。
// 使用 installUploadMethods(NotionAPI) 注入模式避免循环依赖。

// IMP-H17: 文件类型/MIME/分片阈值统一以 src/config 为单一真相源，消除双份分叉表与危险扩展名放行
const { CONFIG, isSupportedFileType, getFileCategory, getMimeType, MULTI_PART_THRESHOLD } = require("../config");
const { Utils } = require("../utils");
const { NotionOAuth } = require("../auth");
const { UrlValidator } = require("../security/UrlValidator");

// F2(odyssey-review): multipart 头注入防护 — 文件名剥离双引号与 CR/LF,
// 防止破坏 Content-Disposition 头结构(边界/伪头注入面); 源为本地文件名, 低危但可修复
const sanitizeMultipartFilename = (name) => String(name || "").replace(/["\r\n]/g, "");

// IMP-H21: 共享 multipart 载荷构建器，供 _sendFilePartOnce 与 uploadFileContent 复用
const buildMultipartPayload = ({ boundaryPrefix, filename, contentType, arrayBuffer, partNumber }) => {
    const boundaryBytes = new Uint8Array(8);
    if (typeof crypto === "undefined" || !crypto.getRandomValues) {
        throw new Error("crypto.getRandomValues 不可用，无法生成 multipart boundary");
    }
    crypto.getRandomValues(boundaryBytes);
    const boundary = boundaryPrefix + Array.from(boundaryBytes, (b) => b.toString(16).padStart(2, "0")).join("");
    const safeName = sanitizeMultipartFilename(filename);
    // P4 共识(qwen): contentType 源于远端 blob.type, 剥离 CR/LF/引号防 multipart 头注入
    const safeContentType = String(contentType || "application/octet-stream").replace(/[\r\n"]/g, "") || "application/octet-stream";
    const uint8Array = new Uint8Array(arrayBuffer);

    const fileHeader = `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${safeName}"\r\nContent-Type: ${safeContentType}\r\n\r\n`;
    const partNumberField = partNumber !== undefined
        ? `\r\n--${boundary}\r\nContent-Disposition: form-data; name="part_number"\r\n\r\n${partNumber}\r\n`
        : "\r\n";
    const footer = `--${boundary}--\r\n`;

    const encoder = new TextEncoder();
    const headerBytes = encoder.encode(fileHeader);
    const middleBytes = encoder.encode(partNumberField);
    const footerBytes = encoder.encode(footer);

    const body = new Uint8Array(headerBytes.length + uint8Array.length + middleBytes.length + footerBytes.length);
    body.set(headerBytes, 0);
    body.set(uint8Array, headerBytes.length);
    body.set(middleBytes, headerBytes.length + uint8Array.length);
    body.set(footerBytes, headerBytes.length + uint8Array.length + middleBytes.length);
    return { boundary, buffer: body.buffer };
};

// IMP-H21 & IMP-M01: 共享外链安全下载器（主路径与回退路径同口径校验初始 URL、重定向 finalUrl 与 2xx 非空响应）
const createSecurityUrlError = () => {
    const err = new Error("不支持的文件 URL（仅允许 http(s) 公网地址）");
    err.code = "SECURITY_URL_REJECTED";
    return err;
};

const _downloadExternalBlob = (fileUrl) => {
    if (!UrlValidator.validatePageExternalUrl(String(fileUrl || "").trim())) {
        return Promise.reject(createSecurityUrlError());
    }
    return new Promise((resolve, reject) => {
        GM_xmlhttpRequest({
            method: "GET",
            url: fileUrl,
            anonymous: true,
            responseType: "blob",
            timeout: 60000,
            onload: (r) => {
                // wave6/wave8 共识: 初始 URL 与重定向 finalUrl 均需过边界校验，防 302 型 SSRF
                const finalUrl = r.finalUrl || r.responseURL || "";
                if (finalUrl && !UrlValidator.validatePageExternalUrl(String(finalUrl))) {
                    reject(createSecurityUrlError());
                    return;
                }
                // P4 共识(qwen): 2xx 但 response 为空时直接 resolve 会让下游 blob.type 抛错
                if (r.status >= 200 && r.status < 300 && r.response) resolve(r.response);
                else reject(new Error(`下载失败: ${r.status}`));
            },
            onerror: (e) => reject(new Error(`下载失败: ${Utils.formatRequestError(e)}`)),
            onabort: () => reject(new Error("下载已取消")),
            ontimeout: () => reject(new Error("下载超时")),
        });
    });
};

// IMP-H21: 共享 Notion Blob 上传器（按 MULTI_PART_THRESHOLD 自动路由 single_part / multi_part）
const _uploadBlobToNotion = async (NotionAPI, blob, filename, contentType, apiKey, wrapTypedBlob = false) => {
    if (blob.size > MULTI_PART_THRESHOLD) {
        const PART_SIZE = 20 * 1024 * 1024; // 每片 20MB
        const totalParts = Math.ceil(blob.size / PART_SIZE);
        // P4 共识(glm): part_number 契约上限 1000 —— 超限预检短路, 避免传完 ~20GB 才 400
        if (totalParts > 1000) {
            throw new Error(`文件过大: 需 ${totalParts} 个分片，超过 Notion 单文件 1000 分片上限`);
        }
        // ISS-019/F2：multi_part 契约要求 createMultiPartUpload 声明 number_of_parts
        const multiUpload = await NotionAPI.createMultiPartUpload(
            filename, contentType, blob.size, apiKey, totalParts
        );
        if (!multiUpload?.id) throw new Error("创建多分片上传失败");

        for (let i = 0; i < totalParts; i++) {
            const start = i * PART_SIZE;
            const end = Math.min(start + PART_SIZE, blob.size);
            const partBlob = blob.slice(start, end);
            await NotionAPI.sendFilePart(multiUpload.id, partBlob, i + 1, apiKey, filename);
        }

        await NotionAPI.completeFileUpload(multiUpload.id, apiKey);
        return multiUpload.id;
    }

    const uploadBlob = wrapTypedBlob ? new Blob([blob], { type: contentType }) : blob;
    const fileUpload = await NotionAPI.createFileUpload(filename, contentType, apiKey);
    if (!fileUpload?.upload_url || !fileUpload?.id) throw new Error("创建上传失败");
    await NotionAPI.uploadFileContent(fileUpload.upload_url, uploadBlob, contentType, filename);
    return fileUpload.id;
};

/**
 * 将上传方法注入到 NotionAPI 对象（避免循环依赖）
 * @param {Object} NotionAPI - NotionAPI 核心对象
 */
function installUploadMethods(NotionAPI) {
    Object.assign(NotionAPI, {
    // 创建文件上传 (single_part ≤ 20MB)
        createFileUpload: async (filename, contentType, apiKey) => {
        return await NotionAPI.request("POST", "/file_uploads", {
            mode: "single_part",
            filename: filename,
            content_type: contentType,
        }, apiKey);
    },

    // 创建多分片上传 (>20MB)
    // numberOfParts (ISS-019/F2)：Notion API multi_part 契约要求声明 number_of_parts(1-10000)，
    // 须与最终 part_number 匹配。Context7 OpenAPI /file_uploads POST mode=multi_part。
        createMultiPartUpload: async (filename, contentType, fileSize, apiKey, numberOfParts) => {
        return await NotionAPI.request("POST", "/file_uploads", {
            mode: "multi_part",
            filename: filename,
            content_type: contentType,
            file_size: fileSize,
            number_of_parts: numberOfParts,
        }, apiKey);
    },

    // 发送分片（ISS-019/F1：multipart/form-data 二进制，对齐 Notion send endpoint 契约）
    // Context7 /websites/developers_notion_reference: send endpoint 用 multipart/form-data（unique to this endpoint），
    // file field 放原始二进制，part_number field(1-1000)。原 base64+JSON 实现违反契约且体积膨胀 33%。
    // 仿 uploadFileContent:931 multipart 模式，但走 Notion API endpoint + Authorization Bearer（非 S3 预签名 URL）。
        sendFilePart: async (uploadId, partBlob, partNumber, apiKey, filename) => {
            // P4 收敛(c05): 分片发送是唯一绕过 NotionAPI.request 的写调用 —— 429/5xx/网络错误
            // 原先直接失败, 多分片上传已发分片全部作废; 按项目退避口径(1000*2^n)有限重试,
            // 400/401/403/404 短路(与 NotionAPI 重试口径一致)
            const MAX_ATTEMPTS = 3;
            let lastError = null;
            for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
                try {
                    return await NotionAPI._sendFilePartOnce(uploadId, partBlob, partNumber, apiKey, filename);
                } catch (error) {
                    lastError = error;
                    const status = Number(error?.status) || 0;
                    // 仅重试可恢复态: 429 限流 / 5xx 服务端 / 网络与超时(显式标记, 不靠 status 缺失推断
                    // —— 构造期与编程错误同样无 status, 重试只会放大失败)
                    const retryable = status === 429 || status >= 500 || error?.isNetworkError === true;
                    if (!retryable) throw error;
                    if (attempt < MAX_ATTEMPTS - 1) await Utils.sleep(1000 * Math.pow(2, attempt));
                }
            }
            throw lastError;
        },

        /**
         * 分片发送单次尝试(multipart, 不用 NotionAPI.request: 该端点契约唯一)
         * @returns {Promise<Object>} 服务端响应
         */
        _sendFilePartOnce: async (uploadId, partBlob, partNumber, apiKey, filename) => {
        // F-34: 路径段 ID 严格校验，阻止路径穿越或查询注入
        const safeUploadId = NotionAPI._validatePathId(uploadId, "uploadId");
        // P4 收敛(c05): 分片请求同样属于 Notion API 调用 —— 绕过 _requestGate 会使
        // 「所有 Notion 请求共享 3 req/s 预算」的契约在多分片上传时失效
        if (NotionAPI._requestGate) {
            await NotionAPI._requestGate();
        }
        return new Promise((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => {
                // P4 共识(qwen): onload 内构造请求头抛错不会到达 reject —— Promise 永挂。
                // 全量包 try/catch 转 reject(与 uploadFileContent 同款)。
                try {
                    const partName = sanitizeMultipartFilename(filename) || `part-${partNumber}.bin`;
                    const { boundary, buffer } = buildMultipartPayload({
                        boundaryPrefix: "----LDNotionFormBoundary",
                        filename: partName,
                        contentType: "application/octet-stream",
                        arrayBuffer: reader.result,
                        partNumber,
                    });

                    GM_xmlhttpRequest({
                        method: 'POST',
                        url: NotionAPI.Transport.buildUrl(`/file_uploads/${safeUploadId}/send`),
                        headers: {
                            'Authorization': `Bearer ${NotionOAuth.resolveRequestToken(apiKey)}`,
                            'Notion-Version': CONFIG.API.NOTION_VERSION,
                            'Content-Type': `multipart/form-data; boundary=${boundary}`,
                        },
                        data: buffer,
                        binary: true,
                        timeout: 120000,
                        onload: (response) => {
                            if (response.status >= 200 && response.status < 300) {
                                try { resolve(Utils.safeJsonParse(response.responseText, {})); }
                                catch { resolve({}); }
                            } else {
                                const err = new Error(`发送分片失败: ${response.status} ${Utils.truncateText(response.responseText || "", 300)}`);
                                err.status = Number(response.status) || 0;
                                reject(err);
                            }
                        },
                        onerror: (error) => {
                            const networkError = new Error(`网络请求失败: ${Utils.formatRequestError(error)}`);
                            networkError.isNetworkError = true;
                            reject(networkError);
                        },
                        ontimeout: () => {
                            const timeoutError = new Error("发送分片超时");
                            timeoutError.isNetworkError = true;
                            reject(timeoutError);
                        },
                        onabort: () => {
                            const abortError = new Error("发送分片已取消");
                            abortError.isNetworkError = true;
                            reject(abortError);
                        },
                    });
                } catch (error) {
                    reject(error instanceof Error ? error : new Error(String(error)));
                }
            };
            reader.onerror = () => reject(new Error("读取分片数据失败"));
            reader.readAsArrayBuffer(partBlob);
        });
    },

    // 完成多分片上传
        completeFileUpload: async (uploadId, apiKey) => {
        const safeUploadId = NotionAPI._validatePathId(uploadId, "uploadId");
        return await NotionAPI.request("POST", `/file_uploads/${safeUploadId}/complete`, {}, apiKey);
    },

    // 获取工作区文件大小限制
        getWorkspaceLimits: async (apiKey) => {
        try {
            const user = await NotionAPI.request("GET", "/users/me", null, apiKey);
            return user?.bot?.workspace_limits?.max_file_upload_size_in_bytes || 5 * 1024 * 1024;
        } catch (e) {
            // 补 warn 区分真 5MB 与错误降级（L3 observability），便于诊断大文件上传失败
            console.warn("[LD-Notion] 获取工作区文件大小限制失败，回退到 5MB:", e);
            return 5 * 1024 * 1024; // 默认 5MB (Free 计划)
        }
    },

    // 上传文件内容到预签名 URL
        uploadFileContent: (uploadUrl, blob, contentType, filename) => {
        return new Promise((resolve, reject) => {
            // F-34: 校验预签名上传目标为合法公网 HTTPS URL，阻断 SSRF / 非法协议
            const rawUrl = String(uploadUrl || "").trim();
            let parsedUpload = null;
            try { parsedUpload = new URL(rawUrl); } catch { /* handled below */ }
            if (!parsedUpload || parsedUpload.protocol !== "https:" || !UrlValidator.validatePageExternalUrl(rawUrl)) {
                reject(createSecurityUrlError("安全策略拦截：非法上传目标地址"));
                return;
            }
            const reader = new FileReader();
            reader.onload = () => {
                // P4 共识(qwen): onload 内构造请求头/编码抛错不会到达 reject —— Promise 永挂。
                try {
                    const { boundary, buffer } = buildMultipartPayload({
                        boundaryPrefix: "----WebKitFormBoundary",
                        filename,
                        contentType,
                        arrayBuffer: reader.result,
                    });

                    GM_xmlhttpRequest({
                        method: 'POST',
                        url: rawUrl,
                        anonymous: true,
                        headers: {
                            // 预签名 URL 已包含授权信息，发送 API Key 会造成安全泄露
                            'Content-Type': `multipart/form-data; boundary=${boundary}`,
                        },
                        data: buffer,
                        binary: true,
                        onload: (response) => {
                            if (response.status === 200 || response.status === 204) {
                                resolve();
                            } else {
                                reject(new Error(`上传文件失败: ${response.status}`));
                            }
                        },
                        onerror: (error) => reject(new Error(`网络请求失败: ${Utils.formatRequestError(error)}`)),
                        onabort: () => reject(new Error("文件上传已取消")),
                        timeout: 60000,
                        ontimeout: () => reject(new Error("文件上传超时")),
                    });
                } catch (error) {
                    reject(error instanceof Error ? error : new Error(String(error)));
                }
            };
            reader.onerror = () => reject(new Error("读取文件数据失败"));
            reader.readAsArrayBuffer(blob);
        });
    },

    // 通用文件上传（支持所有类型：图片/视频/音频/附件）
    // 自动判断 single_part / multi_part，自动识别 block 类型
        uploadFileToNotion: async (fileUrl, apiKey, originalFileName = null) => {
        // P4 收敛(c05b2-glm): “下载→上传”是 SSRF / 内网内容外带的边界 —— 本函数是唯一出口,
        // 不依赖调用方过滤: 仅 http(s) 公网地址可下载(拒内网/169.254/file:/data: 等)
        if (!UrlValidator.validatePageExternalUrl(String(fileUrl || "").trim())) {
            throw createSecurityUrlError();
        }
        const urlObj = new URL(fileUrl);
        let ext = (urlObj.pathname.split(".").pop() || "").split("?")[0].toLowerCase();

        // 优先使用原始文件名的扩展名
        if (originalFileName) {
            // P4 收敛(c05): 无点号名称("attachment"/"download")会让 split(".").pop() 整个名称当扩展名,
            // 覆盖 URL 推导出的合法扩展名 → isSupportedFileType 抛错、图片/附件被静默跳过
            const name = String(originalFileName);
            const dotIdx = name.lastIndexOf(".");
            const origExt = dotIdx > 0 ? name.slice(dotIdx + 1).toLowerCase() : "";
            if (origExt && origExt.length <= 10 && /^[a-z0-9]+$/i.test(origExt)) {
                ext = origExt;
            }
        }

        // 校验扩展名格式
        if (!ext || ext.length > 10 || !/^[a-z0-9]+$/i.test(ext)) ext = "bin";

        // 校验文件类型是否被 Notion API 支持
        if (!isSupportedFileType(ext)) {
            throw new Error(`不支持的文件类型: .${ext}`);
        }

        // 下载文件（经共享安全下载器校验初始 URL、重定向 finalUrl 与 2xx 非空响应）
        const blob = await _downloadExternalBlob(fileUrl);
        const contentType = blob.type || getMimeType(ext);
        const category = getFileCategory(ext);

        // 根据文件类型确定 block 类型和文件名前缀
        let blockType = "image";
        if (category === "video") blockType = "video";
        else if (category === "audio") blockType = "audio";
        else if (category === "file") blockType = "file";

        const filename = originalFileName || `${blockType}-${Date.now()}.${ext}`;
        const fileId = await _uploadBlobToNotion(NotionAPI, blob, filename, contentType, apiKey, true);
        return { fileId, blockType };
    },

    // 下载并上传图片到 Notion（保留向后兼容，内部委托给 uploadFileToNotion）
        uploadImageToNotion: async (imageUrl, apiKey, returnDetails = false) => {
        try {
            const result = await NotionAPI.uploadFileToNotion(imageUrl, apiKey);
            if (!returnDetails) return result.fileId;
            return result;
        } catch (error) {
            // 不支持的文件类型或上传失败，尝试按 file block 上传
            if (error.message?.includes("不支持")) {
                // wave9 共识(qwen): URL 可能携带 token/签名参数 —— 日志只留 origin+path, 剔除查询串
                console.warn("[LD-Notion] 图片类型不支持，跳过:", String(imageUrl).split("?")[0]);
                return null;
            }
            // wave9 共识(qwen): 日志脱敏 —— 剔除可能的签名参数
            console.warn("[LD-Notion] 图片上传失败:", String(imageUrl).split("?")[0], error.message);
            try {
                // 回退: 按 application/octet-stream 上传为 file block（复用共享安全下载器与分片上传器）
                const blob = await _downloadExternalBlob(imageUrl);
                const filename = `file-${Date.now()}.bin`;
                const fileId = await _uploadBlobToNotion(NotionAPI, blob, filename, "application/octet-stream", apiKey, false);
                const result = { fileId, blockType: "file" };
                if (!returnDetails) return result.fileId;
                return result;
            } catch (fallbackError) {
                console.error("[LD-Notion] 文件回退上传失败:", fallbackError);
                return null;
            }
        }
    },

    });
}

module.exports = { installUploadMethods, isSupportedFileType, getFileCategory, getMimeType, MULTI_PART_THRESHOLD };
