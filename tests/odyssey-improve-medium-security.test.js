import { describe, it, expect, afterEach, vi } from "vitest";

describe("odyssey-improve Medium Security fixes (IMP-M01..M04)", () => {
    const origGm = globalThis.GM_xmlhttpRequest;

    afterEach(() => {
        globalThis.GM_xmlhttpRequest = origGm;
        vi.restoreAllMocks();
    });

    describe("IMP-M01: SSRF-blocked upload URLs downgrade to placeholder paragraph instead of external.url", () => {
        it("tags SECURITY_URL_REJECTED on SSRF/redirect block and strips external.url in processBlockUploads", async () => {
            const { NotionAPI } = require("../src/api");
            const { Exporter } = require("../src/export");

            globalThis.GM_xmlhttpRequest = vi.fn(({ onload }) => {
                onload({ status: 200, finalUrl: "http://169.254.169.254/latest/meta-data/", response: new Blob(["secret"]) });
            });

            await expect(NotionAPI.uploadFileToNotion("https://cdn.example.com/evil.png", "secret_k"))
                .rejects.toMatchObject({ code: "SECURITY_URL_REJECTED" });

            const blocks = [
                {
                    type: "image",
                    image: { type: "external", external: { url: "https://cdn.example.com/evil.png" } },
                    _needsUpload: true,
                    _originalUrl: "https://cdn.example.com/evil.png",
                    _fileType: "image",
                },
                {
                    type: "image",
                    image: { type: "external", external: { url: "http://127.0.0.1/internal.png" } },
                    _needsUpload: true,
                    _originalUrl: "http://127.0.0.1/internal.png",
                    _fileType: "image",
                },
            ];

            await Exporter.processImageUploads(blocks, "secret_k");

            for (const b of blocks) {
                expect(b.type).toBe("paragraph");
                expect(b.image).toBeUndefined();
                expect(b.paragraph.rich_text[0].text.content).toContain("已拦截");
            }
        });
    });
});
