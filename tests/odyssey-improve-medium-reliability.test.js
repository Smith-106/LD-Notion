import { describe, it, expect, vi, afterEach } from "vitest";

describe("odyssey-improve Medium Reliability fixes (IMP-M05..M09)", () => {
    afterEach(() => {
        vi.restoreAllMocks();
        vi.useRealTimers();
    });

    describe("IMP-M05: AIService non-JSON HTTP error status, short-circuit 4xx & 429 Retry-After", () => {
        it("preserves status and short-circuits non-JSON 401/404/422 HTML responses without retrying", async () => {
            const { AIService } = require("../src/ai/ai-service");
            const origGm = globalThis.GM_xmlhttpRequest;
            let calls = 0;
            globalThis.GM_xmlhttpRequest = ({ onload }) => {
                calls++;
                onload({
                    status: 401,
                    responseText: "<html><body>401 Unauthorized via Cloudflare</body></html>",
                });
            };
            try {
                await expect(
                    AIService._chatRequest("https://api.openai.com/v1/chat/completions", {}, {}, (r) => r, "OpenAI")
                ).rejects.toMatchObject({ status: 401, isAuthTerminal: true });
                expect(calls).toBe(1);
            } finally {
                globalThis.GM_xmlhttpRequest = origGm;
            }
        });

        it("honors Retry-After header (clamped to 60s) on 429 responses", async () => {
            vi.useFakeTimers();
            const { AIService } = require("../src/ai/ai-service");
            const origGm = globalThis.GM_xmlhttpRequest;
            let calls = 0;
            const delays = [];
            const origSetTimeout = globalThis.setTimeout;
            vi.spyOn(globalThis, "setTimeout").mockImplementation((fn, ms) => {
                delays.push(ms);
                return origSetTimeout(fn, ms);
            });
            globalThis.GM_xmlhttpRequest = ({ onload }) => {
                calls++;
                if (calls === 1) {
                    onload({
                        status: 429,
                        responseHeaders: "content-type: application/json\r\nRetry-After: 5\r\n",
                        responseText: JSON.stringify({ error: { message: "rate limited" } }),
                    });
                } else {
                    onload({
                        status: 200,
                        responseText: JSON.stringify({ ok: "done" }),
                    });
                }
            };
            try {
                const promise = AIService._chatRequest(
                    "https://api.openai.com/v1/chat/completions",
                    {},
                    {},
                    (r) => r.ok,
                    "OpenAI"
                );
                await vi.advanceTimersByTimeAsync(5000);
                await expect(promise).resolves.toBe("done");
                expect(calls).toBe(2);
                expect(delays).toContain(5000);
                expect(AIService._parseRetryAfterSec("Retry-After: 999")).toBe(60);
            } finally {
                globalThis.GM_xmlhttpRequest = origGm;
            }
        });
    });
});
