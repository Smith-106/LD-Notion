"use strict";

// ai-service.js — AI 请求服务层 (M3 milestone 拆分: 提取自 ai/index.js AIService ~515 LOC)。
// baseUrl 规范化+白名单校验(UrlValidator.validateAiBaseUrl)、模型路径段编码、
// GM_xmlhttpRequest 封装(15s 超时+退避),OpenAI/Anthropic/Google 三端点。
// 依赖: CONFIG/Utils/Storage/NotionAPI/UrlValidator (无回流边)。

const { CONFIG } = require("../config");
const { Utils } = require("../utils");
const { Storage } = require("../storage");
const { NotionAPI } = require("../api");
const { UrlValidator } = require("../security/UrlValidator");

// 共享输入隔离 —— 逐字符转义 < >，杜绝 </user_input>/<user_content> 标签逃逸
const isolateContent = (content) => String(content ?? "").replace(/</g, "&lt;").replace(/>/g, "&gt;");

const AIService = {
    isolateContent,
    // 读取持久化 AI 设置（叶子只读接口，避免 bridge/workspace 为读取存储设置回引 ai/index.js）
    readStoredSettings: () => ({
        aiApiKey: Storage.get(CONFIG.STORAGE_KEYS.AI_API_KEY, ""),
        aiService: Storage.get(CONFIG.STORAGE_KEYS.AI_SERVICE, CONFIG.DEFAULTS.aiService),
        aiModel: Storage.get(CONFIG.STORAGE_KEYS.AI_MODEL, ""),
        aiBaseUrl: Storage.get(CONFIG.STORAGE_KEYS.AI_BASE_URL, ""),
    }),
    // 标准化 + 安全校验 baseUrl，返回规范化 URL（F-18 消除解析差分）
    // versionPath: "v1" 或 "v1beta"
    _normalizeBaseUrl: (baseUrl, versionPath) => {
        const normalizedBase = baseUrl ? String(baseUrl).trim().replace(/\/+$/, "").replace(new RegExp(`/${versionPath}$`), "") : "";
        if (!normalizedBase) return "";
        if (!UrlValidator.validateAiBaseUrl(normalizedBase)) {
            throw new Error(`AI baseUrl 安全校验失败：${normalizedBase} 不在白名单或非 HTTPS`);
        }
        const parsed = new URL(normalizedBase);
        const cleanPath = parsed.pathname.replace(/\/+$/, "").replace(new RegExp(`/${versionPath}$`), "");
        return `${parsed.origin}${cleanPath}`;
    },

    // 校验响应 finalUrl 保持同源且通过 AI URL 校验（F-18：防 302 跨域泄露 AI Key）
    _assertSafeAiFinalUrl: (response, expectedUrl) => {
        const finalUrl = response && (response.finalUrl || response.responseURL || "");
        if (!finalUrl) return true;
        try {
            const expectedOrigin = new URL(expectedUrl).origin;
            const actualOrigin = new URL(String(finalUrl)).origin;
            return actualOrigin === expectedOrigin;
        } catch {
            return false;
        }
    },

    // P4 收敛(c03): model 拼入 URL 路径 —— 含 / ? # 等字符会篡改路径/查询
    _modelPathSegment: (model) => encodeURIComponent(String(model ?? "").trim()),

    // 服务商配置
    PROVIDERS: {
        openai: {
            name: "OpenAI",
            defaultModel: "gpt-4o-mini",
            models: ["gpt-4o", "gpt-4o-mini", "gpt-4-turbo", "gpt-3.5-turbo"],
            endpoint: "https://api.openai.com/v1/chat/completions",
        },
        claude: {
            name: "Claude",
            defaultModel: "claude-3-5-haiku-latest",
            models: ["claude-3-5-sonnet-latest", "claude-3-5-haiku-latest", "claude-3-opus-latest"],
            endpoint: "https://api.anthropic.com/v1/messages",
        },
        gemini: {
            name: "Gemini",
            defaultModel: "gemini-2.0-flash",
            models: ["gemini-2.0-flash", "gemini-1.5-pro", "gemini-1.5-flash"],
            endpoint: "https://generativelanguage.googleapis.com/v1beta/models",
        }
    },

    // 调用 AI 进行分类
    classify: async (title, content, categories, settings) => {
        // 使用 XML 标签分隔系统指令与用户内容，降低 prompt injection 风险
        const prompt = `请根据以下帖子内容，从给定的分类中选择最合适的一个。
只返回分类名称，不要任何其他内容、解释或标点符号。

可选分类：${categories.join(", ")}

<user_content>
<title>${isolateContent(title)}</title>
<body>${isolateContent(content).slice(0, 2000)}</body>
</user_content>

分类：`;

        const response = await AIService.request(prompt, settings);
        return AIService.matchCategory(response, categories);
    },

    // 发送请求（根据不同服务商格式化）
    request: async (prompt, settings) => {
        const { aiService, aiApiKey, aiModel, aiBaseUrl } = settings;
        const provider = AIService.PROVIDERS[aiService];
        if (!provider) throw new Error(`未知的 AI 服务: ${aiService}`);

        const model = aiModel || provider.defaultModel;

        if (aiService === "openai") {
            return await AIService.requestOpenAI(prompt, model, aiApiKey, aiBaseUrl);
        } else if (aiService === "claude") {
            return await AIService.requestClaude(prompt, model, aiApiKey, aiBaseUrl);
        } else if (aiService === "gemini") {
            return await AIService.requestGemini(prompt, model, aiApiKey, aiBaseUrl);
        }
        throw new Error(`不支持的 AI 服务: ${aiService}`);
    },

    // OpenAI 分类请求（DISCOVER P6 同类去重：复用 _chatRequest 骨架，timeout=30000，max_completion_tokens=50）
    requestOpenAI: (prompt, model, apiKey, baseUrl) => {
        // 标准化 baseUrl：移除末尾的 / 和 /v1，避免重复路径
        const normalizedBase = AIService._normalizeBaseUrl(baseUrl, "v1");
        const url = normalizedBase
            ? `${normalizedBase}/v1/chat/completions`
            : "https://api.openai.com/v1/chat/completions";

        return AIService._chatRequest(
            url,
            { "Authorization": `Bearer ${apiKey}`, "Content-Type": "application/json" },
            { model, messages: [{ role: "user", content: prompt }], max_completion_tokens: 50, temperature: 0 },
            (result) => result.choices?.[0]?.message?.content?.trim() || "",
            "OpenAI",
            30000
        );
    },

    // Claude 分类请求（DISCOVER P6 同类去重：复用 _chatRequest 骨架，timeout=30000，max_tokens=50）
    requestClaude: (prompt, model, apiKey, baseUrl) => {
        // 标准化 baseUrl：移除末尾的 / 和 /v1，避免重复路径
        const normalizedBase = AIService._normalizeBaseUrl(baseUrl, "v1");
        const url = normalizedBase
            ? `${normalizedBase}/v1/messages`
            : "https://api.anthropic.com/v1/messages";

        return AIService._chatRequest(
            url,
            { "x-api-key": apiKey, "Content-Type": "application/json", "anthropic-version": "2023-06-01" },
            { model, messages: [{ role: "user", content: [{ type: "text", text: prompt }] }], max_tokens: 50 },
            (result) => result.content?.[0]?.text?.trim() || "",
            "Claude",
            30000
        );
    },

    // Gemini 分类请求（DISCOVER P6 同类去重：复用 _chatRequest 骨架，timeout=30000，maxOutputTokens=50）
    requestGemini: (prompt, model, apiKey, baseUrl) => {
        // 标准化 baseUrl：移除末尾的 / 和 /v1beta，避免重复路径
        const normalizedBase = AIService._normalizeBaseUrl(baseUrl, "v1beta");
        // P4 收敛(c03 2/3 共识 dsf+qwen): model 与其他两处 Gemini 调用点一致做路径段编码，
        // 否则含 /、?、# 的模型名可越出路径段篡改请求
        const modelSeg = AIService._modelPathSegment(model);
        const url = normalizedBase
            ? `${normalizedBase}/v1beta/models/${modelSeg}:generateContent`
            : `https://generativelanguage.googleapis.com/v1beta/models/${modelSeg}:generateContent`;

        return AIService._chatRequest(
            url,
            { "Content-Type": "application/json", "x-goog-api-key": apiKey },
            { contents: [{ parts: [{ text: prompt }] }], generationConfig: { maxOutputTokens: 50, temperature: 0 } },
            (result) => result.candidates?.[0]?.content?.parts?.[0]?.text?.trim() || "",
            "Gemini",
            30000
        );
    },

    // 匹配分类（模糊匹配）
    matchCategory: (response, categories) => {
        if (!response) return categories[categories.length - 1]; // 默认最后一个

        const cleaned = response.trim().replace(/[。，,.!！?？]/g, "");
        // P4 收敛(c03): 纯标点响应清洗后为空串 —— cat.includes("") 恒真, 会误命中首个分类
        if (!cleaned) return categories[categories.length - 1];

        // 精确匹配
        for (const cat of categories) {
            if (cleaned === cat || cleaned.toLowerCase() === cat.toLowerCase()) {
                return cat;
            }
        }

        // 包含匹配
        for (const cat of categories) {
            if (cleaned.includes(cat) || cat.includes(cleaned)) {
                return cat;
            }
        }

        // 返回默认分类（最后一个，通常是"其他"）
        return categories[categories.length - 1];
    },

    // 对话式请求（支持更长输出与 AbortSignal）
    requestChat: async (prompt, settings, maxTokens = 1000, options = {}) => {
        const { aiService, aiApiKey, aiModel, aiBaseUrl } = settings;
        const provider = AIService.PROVIDERS[aiService];
        if (!provider) throw new Error(`未知的 AI 服务: ${aiService}`);

        const model = aiModel || provider.defaultModel;

        if (aiService === "openai") {
            return await AIService.requestOpenAIChat(prompt, model, aiApiKey, aiBaseUrl, maxTokens, options);
        } else if (aiService === "claude") {
            return await AIService.requestClaudeChat(prompt, model, aiApiKey, aiBaseUrl, maxTokens, options);
        } else if (aiService === "gemini") {
            return await AIService.requestGeminiChat(prompt, model, aiApiKey, aiBaseUrl, maxTokens, options);
        }
        throw new Error(`不支持的 AI 服务: ${aiService}`);
    },

    // 解析 HTTP 429 Retry-After 响应头（支持秒数或 HTTP 日期，上限 60s）
    _parseRetryAfterSec: (responseHeaders) => {
        if (!responseHeaders || typeof responseHeaders !== "string") return null;
        const m = responseHeaders.match(/^retry-after:\s*([^\r\n]+)/im);
        if (!m) return null;
        const raw = m[1].trim();
        const secs = Number(raw);
        if (Number.isFinite(secs) && secs >= 0) {
            return Math.min(60, Math.max(1, Math.ceil(secs)));
        }
        const targetMs = Date.parse(raw);
        if (Number.isFinite(targetMs)) {
            const deltaSec = Math.ceil((targetMs - Date.now()) / 1000);
            return Math.min(60, Math.max(1, deltaSec));
        }
        return null;
    },

    _createAbortError: (message = "AI 对话请求已取消") => {
        const err = new Error(message);
        err.name = "AbortError";
        err.isAborted = true;
        return err;
    },

    _retryable: async (requestFn, retries = 2, context = "", options = {}) => {
        const signal = options?.signal || null;
        let lastError;
        for (let attempt = 0; attempt <= retries; attempt++) {
            if (signal?.aborted) {
                throw AIService._createAbortError();
            }
            try {
                return await requestFn();
            } catch (error) {
                lastError = error;
                if (error?.name === "AbortError" || error?.isAborted === true || signal?.aborted) {
                    throw error;
                }
                const status = Number(error?.status ?? error?.statusCode);
                const msg = String(error?.message || error);
                if (
                    status === 400 || status === 401 || status === 403 || status === 404 || status === 422 ||
                    /\b(401|403|400|404|422)\b|鉴权|授权|unauthorized|forbidden|invalid[_ -]?(api[ _-]?key|token|client|grant|request|param)/i.test(msg)
                ) {
                    throw error;
                }
                if (attempt < retries) {
                    const retryAfterMs = (status === 429 && Number.isFinite(error?.retryAfterSec) && error.retryAfterSec > 0)
                        ? Math.min(60, error.retryAfterSec) * 1000
                        : null;
                    const delay = retryAfterMs ?? (1000 * Math.pow(2, attempt));
                    await new Promise((resolve, reject) => {
                        const onAbort = () => {
                            clearTimeout(timer);
                            reject(AIService._createAbortError());
                        };
                        const timer = setTimeout(() => {
                            if (signal && typeof signal.removeEventListener === "function") {
                                signal.removeEventListener("abort", onAbort);
                            }
                            resolve();
                        }, delay);
                        if (signal && typeof signal.addEventListener === "function") {
                            signal.addEventListener("abort", onAbort, { once: true });
                        }
                    });
                }
            }
        }
        const ctxPrefix = context ? `[${context}] ` : "";
        console.warn(`[LD-Notion] ${ctxPrefix}AI 请求最终失败（已重试）:`, String(lastError?.message || lastError));
        throw lastError;
    },

    _chatRequest: (url, headers, body, extractResponse, errorPrefix, timeout = 90000, onUsage = null, options = {}) => {
        const signal = options?.signal || null;
        const modelHint = body?.model || (typeof url === "string" && url.match(/\/models\/([^:?/]+)/)?.[1]) || "";
        const retryContext = [errorPrefix, modelHint].filter(Boolean).join("/");
        return AIService._retryable(() => new Promise((resolve, reject) => {
            if (signal?.aborted) {
                reject(AIService._createAbortError());
                return;
            }
            let settled = false;
            let reqHandle = null;
            const cleanup = () => {
                if (signal && typeof signal.removeEventListener === "function") {
                    signal.removeEventListener("abort", onSignalAbort);
                }
            };
            const finishResolve = (val) => {
                if (settled) return;
                settled = true;
                cleanup();
                resolve(val);
            };
            const finishReject = (err) => {
                if (settled) return;
                settled = true;
                cleanup();
                reject(err);
            };
            const onSignalAbort = () => {
                try {
                    if (reqHandle && typeof reqHandle.abort === "function") {
                        reqHandle.abort();
                    }
                } catch { /* 忽略底层句柄取消异常 */ }
                finishReject(AIService._createAbortError());
            };
            if (signal && typeof signal.addEventListener === "function") {
                signal.addEventListener("abort", onSignalAbort, { once: true });
            }
            reqHandle = GM_xmlhttpRequest({
                method: "POST",
                url: url,
                anonymous: true,
                headers: headers,
                data: JSON.stringify(body),
                onload: (response) => {
                    if (!AIService._assertSafeAiFinalUrl(response, url)) {
                        const err = new Error(`${errorPrefix}错误: 检测到跨源重定向，已拒绝响应`);
                        err.status = 403;
                        err.statusCode = 403;
                        finishReject(err);
                        return;
                    }
                    const status = Number(response?.status || 0);
                    let result = null;
                    let parseErr = null;
                    try {
                        result = JSON.parse(response.responseText);
                    } catch (e) {
                        parseErr = e;
                    }
                    if (status >= 200 && status < 300) {
                        if (parseErr) {
                            finishReject(new Error(`解析响应失败: ${parseErr.message}`));
                            return;
                        }
                        if (typeof onUsage === "function") {
                            try { onUsage(result?.usage || result?.usageMetadata); } catch { /* 用量记录失败不阻断主流程 */ }
                        }
                        try {
                            finishResolve(extractResponse(result));
                        } catch (e) {
                            finishReject(new Error(`解析响应失败: ${e.message}`));
                        }
                    } else {
                        const err = new Error(
                            result?.error?.message ||
                            `${errorPrefix}错误: ${status} ${Utils.truncateText(response.responseText || "", 300)}`
                        );
                        err.status = status;
                        err.statusCode = status;
                        if (status === 401 || status === 403) {
                            err.isAuthTerminal = true;
                        }
                        if (status === 429) {
                            const retryAfterSec = AIService._parseRetryAfterSec(response.responseHeaders);
                            if (retryAfterSec !== null) err.retryAfterSec = retryAfterSec;
                        }
                        finishReject(err);
                    }
                },
                onerror: (error) => finishReject(new Error(`网络请求失败: ${Utils.formatRequestError(error)}`)),
                onabort: () => finishReject(AIService._createAbortError()),
                timeout: timeout,
                ontimeout: () => finishReject(new Error("AI 对话请求超时")),
            });
        }), 2, retryContext, options);
    },

    requestOpenAIChat: (prompt, model, apiKey, baseUrl, maxTokens, options = {}) => {
        const normalizedBase = AIService._normalizeBaseUrl(baseUrl, "v1");
        const url = normalizedBase
            ? `${normalizedBase}/v1/chat/completions`
            : "https://api.openai.com/v1/chat/completions";

        return AIService._chatRequest(
            url,
            { "Authorization": `Bearer ${apiKey}`, "Content-Type": "application/json" },
            { model, messages: [{ role: "user", content: prompt }], max_completion_tokens: maxTokens, temperature: 0.7 },
            (result) => result.choices?.[0]?.message?.content?.trim() || "",
            "OpenAI",
            90000,
            null,
            options
        );
    },

    // Claude 对话请求
    requestClaudeChat: (prompt, model, apiKey, baseUrl, maxTokens, options = {}) => {
        const normalizedBase = AIService._normalizeBaseUrl(baseUrl, "v1");
        const url = normalizedBase
            ? `${normalizedBase}/v1/messages`
            : "https://api.anthropic.com/v1/messages";

        return AIService._chatRequest(
            url,
            { "x-api-key": apiKey, "Content-Type": "application/json", "anthropic-version": "2023-06-01" },
            { model, messages: [{ role: "user", content: [{ type: "text", text: prompt }] }], max_tokens: maxTokens },
            (result) => result.content?.[0]?.text?.trim() || "",
            "Claude",
            90000,
            null,
            options
        );
    },

    // Gemini 对话请求
    requestGeminiChat: (prompt, model, apiKey, baseUrl, maxTokens, options = {}) => {
        const normalizedBase = AIService._normalizeBaseUrl(baseUrl, "v1beta");
        const modelSeg = AIService._modelPathSegment(model);
        const url = normalizedBase
            ? `${normalizedBase}/v1beta/models/${modelSeg}:generateContent`
            : `https://generativelanguage.googleapis.com/v1beta/models/${modelSeg}:generateContent`;

        return AIService._chatRequest(
            url,
            { "Content-Type": "application/json", "x-goog-api-key": apiKey },
            { contents: [{ parts: [{ text: prompt }] }], generationConfig: { maxOutputTokens: maxTokens, temperature: 0.7 } },
            (result) => result.candidates?.[0]?.content?.parts?.[0]?.text?.trim() || "",
            "Gemini",
            90000,
            null,
            options
        );
    },

    requestAgentChat: async (systemPrompt, messages, settings, maxTokens = 1500, onUsage = null, options = {}) => {
        const { aiService, aiApiKey, aiModel, aiBaseUrl } = settings;
        const provider = AIService.PROVIDERS[aiService];
        if (!provider) throw new Error(`未知的 AI 服务: ${aiService}`);
        const model = aiModel || provider.defaultModel;
        const normalizedMessages = (messages || []).map((msg) => ({
            role: msg.role === "assistant" ? "assistant" : "user",
            content: String(msg.content ?? ""),
        }));
        const systemText = String(systemPrompt ?? "");

        if (aiService === "openai") {
            const normalizedBase = AIService._normalizeBaseUrl(aiBaseUrl, "v1");
            const url = normalizedBase
                ? `${normalizedBase}/v1/chat/completions`
                : "https://api.openai.com/v1/chat/completions";
            return await AIService._chatRequest(
                url,
                { "Authorization": `Bearer ${aiApiKey}`, "Content-Type": "application/json" },
                { model, messages: [{ role: "system", content: systemText }, ...normalizedMessages], max_completion_tokens: maxTokens, temperature: 0.7 },
                (result) => result.choices?.[0]?.message?.content?.trim() || "",
                "OpenAI",
                90000,
                onUsage,
                options
            );
        }
        if (aiService === "claude") {
            const normalizedBase = AIService._normalizeBaseUrl(aiBaseUrl, "v1");
            const url = normalizedBase
                ? `${normalizedBase}/v1/messages`
                : "https://api.anthropic.com/v1/messages";
            return await AIService._chatRequest(
                url,
                { "x-api-key": aiApiKey, "Content-Type": "application/json", "anthropic-version": "2023-06-01" },
                { model, system: systemText, messages: normalizedMessages.map((m) => ({ role: m.role, content: [{ type: "text", text: m.content }] })), max_tokens: maxTokens },
                (result) => result.content?.[0]?.text?.trim() || "",
                "Claude",
                90000,
                onUsage,
                options
            );
        }
        if (aiService === "gemini") {
            const normalizedBase = AIService._normalizeBaseUrl(aiBaseUrl, "v1beta");
            const modelSeg = AIService._modelPathSegment(model);
            const url = normalizedBase
                ? `${normalizedBase}/v1beta/models/${modelSeg}:generateContent`
                : `https://generativelanguage.googleapis.com/v1beta/models/${modelSeg}:generateContent`;
            return await AIService._chatRequest(
                url,
                { "Content-Type": "application/json", "x-goog-api-key": aiApiKey },
                { systemInstruction: { parts: [{ text: systemText }] }, contents: normalizedMessages.map((m) => ({ role: m.role === "assistant" ? "model" : "user", parts: [{ text: m.content }] })), generationConfig: { maxOutputTokens: maxTokens, temperature: 0.7 } },
                (result) => result.candidates?.[0]?.content?.parts?.[0]?.text?.trim() || "",
                "Gemini",
                90000,
                onUsage,
                options
            );
        }

        let prompt = `[系统指令]\n${systemText}\n\n`;
        for (const msg of normalizedMessages) {
            if (msg.role === "user") {
                prompt += `[用户]: ${msg.content}\n\n`;
            } else {
                prompt += `[助手]: ${msg.content}\n\n`;
            }
        }
        return await AIService.requestChat(prompt, settings, maxTokens, options);
    },

    // 获取可用模型列表
    getFetchedModelsCache: () => {
        const raw = Storage.get(CONFIG.STORAGE_KEYS.FETCHED_MODELS, "{}");
        try {
            const parsed = JSON.parse(raw);
            return parsed && typeof parsed === "object" ? parsed : {};
        } catch (error) {
            console.warn("[LD-Notion] 获取模型缓存 JSON 解析失败:", error);
            return {};
        }
    },

    getCachedModels: (service) => {
        const cache = AIService.getFetchedModelsCache();
        const entry = cache[service];
        if (!Array.isArray(entry?.models)) return [];
        // P4 收敛(c03): 指纹校验——端点/密钥变更后旧缓存不再生效(避免下拉展示旧端点模型)
        if (entry.fingerprint !== AIService.getModelsCacheFingerprint()) return [];
        return entry.models;
    },

    getAvailableModels: (service) => {
        const cachedModels = AIService.getCachedModels(service);
        if (cachedModels.length > 0) return cachedModels;
        return AIService.PROVIDERS[service]?.models || [];
    },

    // 模型缓存指纹: 端点与密钥均使用单向哈希（F-20：禁止在缓存落盘明文自定义反代 URL）
    getModelsCacheFingerprint: () => {
        const baseUrl = String(Storage.get(CONFIG.STORAGE_KEYS.AI_BASE_URL, "") || "");
        const baseHash = baseUrl ? Utils.apiKeyHash(baseUrl) : "";
        const keyHash = Utils.apiKeyHash(String(Storage.get(CONFIG.STORAGE_KEYS.AI_API_KEY, "") || ""));
        return `${baseHash}|${keyHash}`;
    },

    persistFetchedModels: (service, models) => {
        const normalizedModels = Array.isArray(models) ? models : [];
        const cache = AIService.getFetchedModelsCache();
        const snapshot = {
            models: normalizedModels,
            timestamp: Date.now(),
            fingerprint: AIService.getModelsCacheFingerprint(),
        };
        cache[service] = snapshot;
        Storage.set(CONFIG.STORAGE_KEYS.FETCHED_MODELS, JSON.stringify(cache));
        return snapshot;
    },

    fetchModelsSnapshot: async (service, apiKey, baseUrl) => {
        const models = await AIService.fetchModels(service, apiKey, baseUrl);
        const snapshot = AIService.persistFetchedModels(service, models);
        return { models: snapshot.models, timestamp: snapshot.timestamp };
    },

    fetchModels: async (service, apiKey, baseUrl) => {
        if (service === "openai") {
            return await AIService.fetchOpenAIModels(apiKey, baseUrl);
        } else if (service === "claude") {
            // Claude 没有公开的模型列表 API，返回预设列表
            return AIService.PROVIDERS.claude.models;
        } else if (service === "gemini") {
            return await AIService.fetchGeminiModels(apiKey, baseUrl);
        }
        throw new Error(`不支持的 AI 服务: ${service}`);
    },

    // 获取 OpenAI 模型列表
    fetchOpenAIModels: (apiKey, baseUrl) => {
        // 标准化 baseUrl：移除末尾的 / 和 /v1，避免重复路径
        const normalizedBase = AIService._normalizeBaseUrl(baseUrl, "v1");
        const url = normalizedBase
            ? `${normalizedBase}/v1/models`
            : "https://api.openai.com/v1/models";

        return new Promise((resolve, reject) => {
            GM_xmlhttpRequest({
                method: "GET",
                url: url,
                anonymous: true,
                headers: {
                    "Authorization": `Bearer ${apiKey}`,
                },
                onload: (response) => {
                    if (!AIService._assertSafeAiFinalUrl(response, url)) {
                        reject(new Error("获取模型失败: 检测到跨源重定向，已拒绝"));
                        return;
                    }
                    try {
                        const result = JSON.parse(response.responseText);
                        if (response.status >= 200 && response.status < 300) {
                            // 过滤掉明显非对话模型（embedding/tts/whisper/dall-e/moderation/rerank 等），兼容 OpenAI 及各类兼容中转站模型
                            const nonChatRe = /(?:^|[-_/:])(embedding|text-embedding|whisper|tts|dall-e|gpt-image|moderation|audio-preview|realtime|transcribe|rerank|babbage|davinci)(?:$|[-_/:0-9])/i;
                            const chatModels = (result.data || [])
                                .filter((m) => m && typeof m.id === "string" && m.id.trim() && !nonChatRe.test(m.id))
                                .map((m) => m.id)
                                .sort((a, b) => {
                                    const priority = ["gpt-4o", "gpt-4o-mini", "o4", "o3", "claude", "gemini", "deepseek", "gpt-4-turbo", "gpt-4", "gpt-3.5-turbo"];
                                    const aIdx = priority.findIndex((p) => a.toLowerCase().includes(p));
                                    const bIdx = priority.findIndex((p) => b.toLowerCase().includes(p));
                                    if (aIdx !== -1 && bIdx !== -1) return aIdx - bIdx;
                                    if (aIdx !== -1) return -1;
                                    if (bIdx !== -1) return 1;
                                    return a.localeCompare(b);
                                });
                            resolve(chatModels.length > 0 ? chatModels : AIService.PROVIDERS.openai.models);
                        } else {
                            reject(new Error(result.error?.message || `获取模型失败: ${response.status}`));
                        }
                    } catch (e) {
                        reject(new Error(`解析响应失败: ${e.message}`));
                    }
                },
                onerror: (error) => reject(new Error(`网络请求失败: ${Utils.formatRequestError(error)}`)),
                onabort: () => reject(new Error("获取模型列表已取消")),
                timeout: 15000,
                ontimeout: () => reject(new Error("获取模型列表超时")),
            });
        });
    },

    // 获取 Gemini 模型列表
    fetchGeminiModels: (apiKey, baseUrl) => {
        // 标准化 baseUrl：移除末尾的 / 和 /v1beta，避免重复路径
        const normalizedBase = AIService._normalizeBaseUrl(baseUrl, "v1beta");
        const url = normalizedBase
            ? `${normalizedBase}/v1beta/models`
            : `https://generativelanguage.googleapis.com/v1beta/models`;

        return new Promise((resolve, reject) => {
            GM_xmlhttpRequest({
                method: "GET",
                url: url,
                anonymous: true,
                headers: {
                    "Content-Type": "application/json",
                    "x-goog-api-key": apiKey,
                },
                onload: (response) => {
                    if (!AIService._assertSafeAiFinalUrl(response, url)) {
                        reject(new Error("获取模型失败: 检测到跨源重定向，已拒绝"));
                        return;
                    }
                    try {
                        const result = JSON.parse(response.responseText);
                        if (response.status >= 200 && response.status < 300) {
                            // 过滤出支持 generateContent 的模型
                            const models = (result.models || [])
                                .filter(m => m.supportedGenerationMethods?.includes("generateContent"))
                                .map(m => m.name.replace("models/", ""))
                                .filter(m => m.includes("gemini"))
                                .sort((a, b) => {
                                    // 优先显示常用模型
                                    const priority = ["gemini-2.0-flash", "gemini-1.5-pro", "gemini-1.5-flash"];
                                    const aIdx = priority.findIndex(p => a.startsWith(p));
                                    const bIdx = priority.findIndex(p => b.startsWith(p));
                                    if (aIdx !== -1 && bIdx !== -1) return aIdx - bIdx;
                                    if (aIdx !== -1) return -1;
                                    if (bIdx !== -1) return 1;
                                    return a.localeCompare(b);
                                });
                            resolve(models.length > 0 ? models : AIService.PROVIDERS.gemini.models);
                        } else {
                            reject(new Error(result.error?.message || `获取模型失败: ${response.status}`));
                        }
                    } catch (e) {
                        reject(new Error(`解析响应失败: ${e.message}`));
                    }
                },
                onerror: (error) => reject(new Error(`网络请求失败: ${Utils.formatRequestError(error)}`)),
                onabort: () => reject(new Error("获取模型列表已取消")),
                timeout: 15000,
                ontimeout: () => reject(new Error("获取模型列表超时")),
            });
        });
    },
};
module.exports = { AIService, isolateContent };
