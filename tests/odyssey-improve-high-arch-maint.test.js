import { describe, it, expect, afterEach, vi } from "vitest";

describe("odyssey-improve High Architecture & Maintainability fixes", () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    describe("IMP-H17: single source of truth for file types/MIME/MULTI_PART_THRESHOLD across config and notion-upload", () => {
        it("shares identical function references and rejects dangerous executable extensions", () => {
            const cfg = require("../src/config");
            const upload = require("../src/api/notion-upload");

            expect(upload.isSupportedFileType).toBe(cfg.isSupportedFileType);
            expect(upload.getFileCategory).toBe(cfg.getFileCategory);
            expect(upload.getMimeType).toBe(cfg.getMimeType);
            expect(upload.MULTI_PART_THRESHOLD).toBe(cfg.MULTI_PART_THRESHOLD);

            expect(upload.isSupportedFileType("avif")).toBe(true);
            expect(upload.isSupportedFileType("exe")).toBe(false);
            expect(upload.isSupportedFileType("js")).toBe(false);
            expect(upload.isSupportedFileType("ps1")).toBe(false);
            expect(upload.getMimeType("constructor")).toBe("application/octet-stream");
        });
    });
});
