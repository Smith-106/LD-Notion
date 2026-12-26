"use strict";

// src/api/chunked-write.js — Notion 分片写入事务助手（M3a）。
// 统一 createDatabasePage / createPageObject / duplicatePage(page 分支) / createChildPage 4 条写路径：
// 1) 首片创建 + 剩余分片追加；
// 2) 支持通过 resumeState.pageId + committedBlocks/committedChunks 断点续写，避免重复建页；
// 3) appendBlocks 中途失败时，默认软归档未完成孤儿页（或 keepPartialOnFailure 时保留页供断点续写），
//    并在抛出的错误上挂载 err.orphanRecovery 结构化上下文供调用方恢复。

async function createPageWithChunkedBlocks({
    createPage,
    appendBlocks,
    archivePage,
    children,
    firstChunkAndRest,
    chunkBlocksByNotionLimits,
    options = {},
}) {
    const allBlocks = Array.isArray(children) ? children : [];
    const totalBlocks = allBlocks.length;
    const resumeState = options && typeof options.resumeState === "object" ? options.resumeState : null;
    const onChunkCommitted = typeof options?.onChunkCommitted === "function" ? options.onChunkCommitted : null;
    const keepPartialOnFailure = options?.keepPartialOnFailure === true;
    const cleanupOrphanOnFailure = options?.cleanupOrphanOnFailure !== false && !keepPartialOnFailure;

    const { first, rest } = firstChunkAndRest(allBlocks);
    let page = null;
    let committedBlocks = 0;
    let committedChunks = 0;
    let isResuming = false;

    if (resumeState && resumeState.pageId) {
        isResuming = true;
        page = { ...(resumeState.page || {}), id: resumeState.pageId };
        const resumeBlocks = Number.isFinite(Number(resumeState.committedBlocks))
            ? Math.max(0, Math.floor(Number(resumeState.committedBlocks)))
            : first.length;
        committedBlocks = Math.min(totalBlocks, resumeBlocks);
        committedChunks = Number.isFinite(Number(resumeState.committedChunks))
            ? Math.max(1, Math.floor(Number(resumeState.committedChunks)))
            : 1;
    } else {
        page = await createPage(first);
        committedBlocks = first.length;
        committedChunks = 1;
        if (onChunkCommitted && page?.id) {
            onChunkCommitted({
                pageId: page.id,
                committedChunks,
                committedBlocks,
                totalBlocks,
            });
        }
    }

    const remainingBlocks = isResuming
        ? allBlocks.slice(committedBlocks)
        : rest;

    if (remainingBlocks.length === 0) {
        return page;
    }

    const usePerChunkAppend = isResuming || Boolean(onChunkCommitted) || keepPartialOnFailure;

    try {
        if (usePerChunkAppend) {
            const chunks = chunkBlocksByNotionLimits(remainingBlocks);
            for (const chunk of chunks) {
                await appendBlocks(page.id, chunk);
                committedBlocks += chunk.length;
                committedChunks += 1;
                if (onChunkCommitted && page?.id) {
                    onChunkCommitted({
                        pageId: page.id,
                        committedChunks,
                        committedBlocks,
                        totalBlocks,
                    });
                }
            }
        } else {
            await appendBlocks(page.id, remainingBlocks);
            committedBlocks = totalBlocks;
            committedChunks += 1;
        }
        return page;
    } catch (error) {
        let archived = false;
        let archiveError = "";
        if (!isResuming && cleanupOrphanOnFailure && page?.id && typeof archivePage === "function") {
            try {
                await archivePage(page.id);
                archived = true;
            } catch (cleanupErr) {
                archiveError = String(cleanupErr?.message || cleanupErr);
            }
        }
        const recovery = {
            pageId: page?.id || "",
            archived,
            archiveError,
            committedChunks,
            committedBlocks,
            totalBlocks,
            remainingBlocks: Math.max(0, totalBlocks - committedBlocks),
            resumable: Boolean(page?.id && !archived),
            resumeState: page?.id && !archived
                ? { pageId: page.id, committedChunks, committedBlocks }
                : null,
        };
        if (error && typeof error === "object") {
            error.orphanRecovery = recovery;
        }
        throw error;
    }
}

module.exports = { createPageWithChunkedBlocks };
