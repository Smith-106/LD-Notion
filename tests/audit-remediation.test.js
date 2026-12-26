import { describe, it, expect } from "vitest";
const { AISchema } = require("../src/ai/schema.js");
const { Utils } = require("../src/utils");
const fs = require("fs");
describe("audit remediation", () => {
  it("parseAIJson workspaceConnection accepts valid payload", () => {
    const r = AISchema.parseAIJson("workspaceConnection", "{\"canonicalTitle\":\"t\",\"summary\":\"s\",\"recommendedAction\":\"merge\",\"tags\":[\"a\"]}");
    expect(r.ok).toBe(true);
  });
  it("parseAIJson workspaceConnection rejects bad action", () => {
    const r = AISchema.parseAIJson("workspaceConnection", "{\"canonicalTitle\":\"t\",\"recommendedAction\":\"delete\"}");
    expect(r.ok).toBe(false);
  });
  it("escapeHtml escapes quotes for option values", () => {
    const v = Utils.escapeHtml("a\"b>c");
    expect(v).toContain("&quot;");
    expect(v).toContain("&gt;");
  });
  it("workspace prompt uses isolateContent", () => {
    const { buildWorkspaceArtifact } = require("../src/workspace");
    const prompt = buildWorkspaceArtifact("candidate", {
      candidate: { label: "</user_content><script>alert(1)</script>", reason: "same-url", items: [{ title: "<b>hi</b>" }] },
      include: ["prompt"],
    }).prompt;
    expect(prompt).toContain("<user_content>");
    expect(prompt).toContain("&lt;/user_content&gt;");
    expect(prompt).not.toContain("<script>");
    const synthSrc = fs.readFileSync("src/workspace/synthesis.js", "utf8");
    expect(synthSrc).toMatch(/safeIsolate\(/);
    expect(synthSrc).toMatch(/<user_content>/);
  });
  it("4xx short-circuit present in LinuxDoAPI", () => {
    const ld = fs.readFileSync("src/extract/LinuxDoAPI.js","utf8");
    expect(ld).toContain("40[0134]");
  });
});

describe("v3.14.8 audit follow-ups", () => {
  it("ConfirmationDialog queues re-entry instead of false-cancel", async () => {
    const { ConfirmationDialog } = require("../src/security");
    // minimal DOM
    const body = { children: [], appendChild(n){ this.children.push(n); return n; } };
    global.document = {
      body,
      querySelector: () => null,
      createElement(tag) {
        const el = {
          tagName: tag.toUpperCase(),
          className: "",
          style: {},
          attrs: {},
          children: [],
          setAttribute(k,v){ this.attrs[k]=v; },
          appendChild(n){ this.children.push(n); return n; },
          remove(){ body.children = body.children.filter(x => x !== el); },
          querySelector(sel){
            if (sel === "#ldb-confirm-ok") return { disabled: true, onclick: null, focus(){}, textContent: "" };
            if (sel === "#ldb-confirm-cancel") return { onclick: null, focus(){} };
            if (sel === "#ldb-confirm-countdown") return { textContent: "0", parentElement: { textContent: "" } };
            if (sel === "#ldb-confirm-countdown-fill") return { style: {} };
            if (sel === "#ldb-confirm-name-input") return null;
            if (sel === ".ldb-confirm-item-name") return { textContent: "" };
            if (sel === ".ldb-confirm-hint-name") return { textContent: "" };
            return null;
          },
          addEventListener(){},
          removeEventListener(){},
        };
        // innerHTML setter: no-op for stub
        Object.defineProperty(el, "innerHTML", { set(){}, get(){ return ""; } });
        return el;
      },
      addEventListener(){},
      removeEventListener(){},
    };
    global.requestAnimationFrame = (cb) => cb();
    ConfirmationDialog.dialogElement = null;
    ConfirmationDialog._queue = [];
    ConfirmationDialog._activeResolve = null;

    const p1 = ConfirmationDialog.show({ title: "A", message: "m1", countdown: 0 });
    expect(ConfirmationDialog.dialogElement).toBeTruthy();
    const p2 = ConfirmationDialog.show({ title: "B", message: "m2", countdown: 0 });
    expect(ConfirmationDialog._queue.length).toBe(1);
    // close should resolve false (not leave hanging) and drain queue
    ConfirmationDialog.close();
    await expect(p1).resolves.toBe(false);
    // second dialog should now be presented
    expect(ConfirmationDialog.dialogElement).toBeTruthy();
    ConfirmationDialog.close();
    await expect(p2).resolves.toBe(false);
  });

  // v3.17: GitHub 收藏源已移除,exportGitHubSelectedToNotion 已删除。
  // 同构语义(取消控制)由 Exporter.cancel/isCancelled 承载,见 export 取消用例。
  it("Exporter 取消控制: cancel 后 exportBookmarks 剩余进 skipped", async () => {
    const { Exporter } = require("../src/export");
    const { SyncLock } = require("../src/sync-lock");
    const { OperationGuard } = require("../src/security");
    const origCanExecute = OperationGuard.canExecute;
    OperationGuard.canExecute = () => true;
    const origExportTopic = Exporter.exportTopic;
    Exporter.exportTopic = async () => ({ id: "page-ok" });
    const origLease = SyncLock.acquireLease;
    const origRelease = SyncLock.releaseLease;
    SyncLock.acquireLease = async () => ({ owner: "test", ts: Date.now() });
    SyncLock.releaseLease = () => {};
    // Exporter.reset() 在 exportBookmarks 入口执行 —— 预置 cancel 会被清掉,
    // 取消语义为运行中取消: 首个 onProgress 即取消, 首项已开工完成, 剩余进 skipped。
    try {
      const result = await Exporter.exportBookmarks(
        [{ id: 1, title: "T1" }, { id: 2, title: "T2" }, { id: 3, title: "T3" }],
        { apiKey: "secret", liveApiKey: "secret", concurrency: 1 },
        () => { Exporter.cancel(); }
      );
      expect(result.success.length).toBe(1);
      expect(result.skipped.length).toBe(2);
    } finally {
      Exporter.reset();
      OperationGuard.canExecute = origCanExecute;
      Exporter.exportTopic = origExportTopic;
      SyncLock.acquireLease = origLease;
      SyncLock.releaseLease = origRelease;
      SyncLock.isExporting = false;
    }
  });

  it("userscript header lists subdomain matches and no catch-all include", () => {
    const src = fs.readFileSync("build.js", "utf8");
    expect(src).toMatch(/@match\s+https:\/\/\*\.linux\.do\/\*/);
    expect(src).toMatch(/@match\s+https:\/\/\*\.notion\.so\/\*/);
    expect(src).not.toMatch(/@include\s+/);
  });

  it("generic save UX keeps export visible language in source", () => {
    const src = fs.readFileSync("src/ui/generic-ui.js", "utf8");
    expect(src).toContain("目标已保存，但数据库属性配置失败");
    expect(src).toContain("仍可尝试导出");
  });
});

describe("debug-ui-bugs: AI 面板接线回归守卫(2978b01 拆分丢失 ChatUI.init)", () => {
    it("bug1: 主面板 initPanel 含 ChatUI.init 接线(拆分前 ui/index.js:4219 同款)", () => {
        const src = fs.readFileSync("src/ui/main-ui.js", "utf8");
        expect(src).toMatch(/ChatUI\.init\(/);
        // M3 波次4 (ISS-016): ChatUI/AIWelcomeUI 迁 src/ui/ai-chat-ui.js 消层级倒置,
        // 绑定体归属文件随实现迁移;ai/index 反向 require 再导出保契约。
        const ai = fs.readFileSync("src/ui/ai-chat-ui.js", "utf8");
        expect(ai).toMatch(/bindEvents: \(\) => \{/);
        expect(ai).toContain("#ldb-chat-send");
    });
    it("bug1: Notion 站面板接线仍完整(load+render+bind)", () => {
        const src = fs.readFileSync("src/ui/notion-site-ui.js", "utf8");
        expect(src).toContain("ChatState.load();");
        expect(src).toContain("ChatUI.renderMessages();");
        expect(src).toContain("ChatUI.bindEvents();");
    });
    it("bug2: 404 未共享指引存在于 api 抛错点与 ErrorModel 分类", () => {
        const api = fs.readFileSync("src/api/index.js", "utf8");
        expect(api).toContain("notFoundHint");
        expect(api).toContain("重新授权并勾选");
        const em = fs.readFileSync("src/errors/ErrorModel.js", "utf8");
        expect(em).toContain("未共享给当前集成");
    });
});

describe("debug-aipanel-keys: 确认对话框可见性 + 请求错误文案回归守卫", () => {
    it("Utils.formatRequestError: 对象提取常见字段, 字符串原样, 空值兑底", () => {
        expect(Utils.formatRequestError({ error: "net::ERR_CONNECTION_REFUSED" })).toBe("net::ERR_CONNECTION_REFUSED");
        expect(Utils.formatRequestError({ message: "timeout of 15000ms" })).toBe("timeout of 15000ms");
        expect(Utils.formatRequestError({ type: "error" })).toBe("error");
        expect(Utils.formatRequestError("plain failure")).toBe("plain failure");
        expect(Utils.formatRequestError(null)).toBe("未知错误");
        // 无常见字段的对象 JSON 序列化兑底(不再 [object Object])
        expect(Utils.formatRequestError({ foo: 1 })).toContain("foo");
    });
    it("确认对话框遮罩样式存在于 BASE CSS 且可覆盖面板(修复 v2.5.0 起无 CSS 的诞生缺陷)", () => {
        const { DesignSystem } = require("../src/ui/design-system");
        const css = DesignSystem.getBaseCSS();
        expect(css).toContain(".ldb-confirm-overlay");
        // fixed 全屏居中 — 否则裸 block 流式 append 到 body 末尾, 长页面下视口外不可见
        expect(css).toMatch(/\.ldb-confirm-overlay\s*\{[^}]*position:\s*fixed/);
        // 遮罩 z-index 必须高于面板(2147483640), 否则被面板自身盖住（M4 收束至 --ldb-ui-z-index-panel-top: 2147483641）
        expect(css).toContain("--ldb-ui-z-index-panel-top: 2147483641;");
        expect(css).toMatch(/\.ldb-confirm-overlay\s*\{[^}]*z-index:\s*(?:2147483641|var\(--ldb-ui-z-index-panel-top\))/);
        expect(css).toContain(".ldb-confirm-dialog");
    });
    it("AI/上传 onerror 不再裸串化对象参数(全部走 Utils.formatRequestError)", () => {
        // M3 波次3: AI 请求服务层(AIService)已提取至 src/ai/ai-service.js,
        // onerror 文案守卫跟随实现归属文件。
        for (const f of ["src/ai/ai-service.js", "src/api/notion-upload.js"]) {
            const src = fs.readFileSync(f, "utf8");
            expect(src).not.toContain("网络请求失败: ${error}");
            expect(src).toContain("Utils.formatRequestError(error)");
        }
    });
});

describe("agent-executor deps getter 调用守卫(修复 ChatState2.updateLastMessage is not a function)", () => {
    it("deps.js getter 误当对象裸用 — ChatState/AIService 必须 getter 调用", () => {
        const src = fs.readFileSync("src/ai/agent-executor.js", "utf8");
        // 定义行除外: getState: ChatState 是绑定 getter 本身
        const callLines = src.split("\n").filter(l => /(^|[^()\w])(ChatState|AIService)\.[a-zA-Z]/.test(l) && !/get(State|Service): /.test(l));
        expect(callLines).toEqual([]);
    });
    it("deps getter 返回真对象(updateLastMessage 可用)", () => {
        const { getState, getService } = require("../src/ai/deps");
        const st = getState();
        expect(typeof st.updateLastMessage).toBe("function");
        expect(typeof getService().requestChat).toBe("function");
    });
});

describe("P1 三模型共识修复守卫(异步/定时器/禁用绕过)", () => {
    it("Bookmark init 延迟启动定时器必须可被 stopPolling 清理", () => {
        for (const f of ["src/bridge/BookmarkAutoImporter.js"]) {
            const src = fs.readFileSync(f, "utf8");
            expect(src).toContain("initTimerId");
            // stopPolling 内必须清理 initTimerId, 否则禁用后延迟回调仍 run + 复活轮询
            const stopBody = src.slice(src.indexOf("stopPolling: () =>"), src.indexOf("startPolling:"));
            expect(stopBody).toContain("clearTimeout(");
            expect(stopBody).toContain("initTimerId = null");
            // 禁用后不得再经 visibilitychange 补跑
            expect(stopBody).toContain("deferredWhileHidden = false");
        }
    });
    it("SyncScheduler 已排队 idle 回调在 stop 后必须丢弃(epoch 复核)", () => {
        const src = fs.readFileSync("src/adapter/SyncScheduler.js", "utf8");
        // runSync 内先捕获 epoch, 再在执行前比对 — 防 stop 后仍同步
        expect(src).toMatch(/const runSync = \(\) => \{[\s\S]{0,400}const epoch = this\._epochs\.get\(sourceType\)[\s\S]{0,300}if \(epoch !== \(this\._epochs\.get\(sourceType\)/);
    });
    it("init 延迟回调执行前复核 enabled(防延迟窗口内禁用)", () => {
        for (const [f, key] of [["src/bridge/BookmarkAutoImporter.js", "BOOKMARK_AUTO_IMPORT_ENABLED"]]) {
            const src = fs.readFileSync(f, "utf8");
            const start = src.indexOf("initTimerId = setTimeout");
            const end = src.indexOf("}, 3000)", start);
            expect(start).toBeGreaterThan(-1);
            expect(end).toBeGreaterThan(start);
            expect(src.slice(start, end)).toContain(key);
        }
    });

    it("显式 0 间隔(仅手动)不得回退默认并启动定时器", () => {
        const src = fs.readFileSync("src/adapter/SyncScheduler.js", "utf8");
        // getIntervalMinutes 不得用 || def 吞掉 0
        const gi = src.slice(src.indexOf("getIntervalMinutes(sourceType)"), src.indexOf("getIntervalMinutes(sourceType)") + 900);
        expect(gi).not.toMatch(/return Number\(Storage\.getRaw\(key, def\)\) \|\| def;/);
        expect(gi).toContain("raw >= 0");
        // start 中显式 interval 优先(含 0), 不再要求 > 0 才采用
        expect(src).toMatch(/const intervalMin = Number\.isFinite\(intervalMinutes\)[\s\S]{0,60}\? intervalMinutes/);
    });
});

// v3.17: GitHub 收藏源已移除,GitHubAutoImporter.js 已删除。
// 互斥/定时器/续约健壮性由存活的导入器 + 导出路径承载(与 BookmarkAutoImporter 同构)。
describe("P1 共识第三轮守卫(导入器互斥/定时器/续约健壮性)", () => {
    it("AutoImporter 必须同构: 取租约 + 占互斥 + finally 释放 + init 定时器可清理", () => {
        const src = fs.readFileSync("src/import/index.js", "utf8");
        expect(src).toContain("SyncLock.acquireLease");
        expect(src).toContain("SyncLock.isExporting = true");
        expect(src).toContain("SyncLock.releaseLease");
        expect(src).toContain("clearInterval(renewTimer)");
        // init 延迟定时器可被 stopPolling 清理(字段名 _initTimer)
        expect(src).toContain("_initTimer");
        const stopBody = src.slice(src.indexOf("stopPolling: () =>"), src.indexOf("init: () =>"));
        expect(stopBody).toContain("clearTimeout(");
        expect(stopBody).toContain("_initTimer = null");
    });
    it("存活导入器 + 导出路径的续约回调必须捕获异常并视为失租", () => {
        for (const f of ["src/bridge/BookmarkAutoImporter.js", "src/import/index.js", "src/export/index.js"]) {
            const src = fs.readFileSync(f, "utf8");
            const i = src.indexOf("renewTimer = setInterval");
            const block = src.slice(i, src.indexOf("}, 30000)", i));
            expect(block).toContain("try {");
            expect(block).toContain("renewed = false");
            expect(block).toContain("leaseLost = true");
        }
    });
    it("visibilitychange 排队的 idle 回调必须复核启用态(存活导入器)", () => {
        // BookmarkAutoImporter: 回调内直查存储键
        const bkm = fs.readFileSync("src/bridge/BookmarkAutoImporter.js", "utf8");
        const bi = bkm.indexOf("visibilitychange");
        expect(bkm.slice(bi, bkm.indexOf("visibilityListenerBound = true", bi))).toContain("BOOKMARK_AUTO_IMPORT_ENABLED");
        // AutoImporter: 经 canStart() 复核(含 AUTO_IMPORT_ENABLED + token + 目标检查), 直接 + idle 双重复核
        const src = fs.readFileSync("src/import/index.js", "utf8");
        const i = src.indexOf("visibilitychange");
        const block = src.slice(i, src.indexOf("visibilityListenerBound = true", i));
        const hits = block.match(/AutoImporter\.canStart\(\)/g) || [];
        expect(hits.length).toBeGreaterThanOrEqual(2);
    });
    it("sync-lock 续约写后校验 + releaseLease 未持锁不清标志", () => {
        const src = fs.readFileSync("src/sync-lock.js", "utf8");
        const renewBody = src.slice(src.indexOf("renewLease: ("), src.indexOf("releaseLease: ("));
        expect(renewBody).toContain("const after =");
        expect(renewBody).toContain("after.owner !== lease.owner");
        const releaseBody = src.slice(src.indexOf("releaseLease: ("));
        expect(releaseBody).toMatch(/if \(!lease\) return;/);
    });
});

describe("P1 共识第四轮守卫(UpdateChecker / idle 回调复核)", () => {
    it("UpdateChecker: 停止轮询后已排队的 idle 回调必须失效(epoch) + 间隔限幅", () => {
        const src = fs.readFileSync("src/import/UpdateChecker.js", "utf8");
        expect(src).toContain("_epoch");
        const stopBody = src.slice(src.indexOf("stopPolling: () =>"), src.indexOf("init: () =>"));
        expect(stopBody).toContain("_epoch += 1");
        expect(src).toContain("2147483647");
        // idle 回调内复核 epoch
        expect(src).toMatch(/runWhenBrowserIdle\(\(\) => \{[\s\S]{0,120}epoch !== UpdateChecker\._epoch/);
    });
    it("UpdateChecker.fetchLatestVersion 必须处理 onabort 与空响应", () => {
        const src = fs.readFileSync("src/import/UpdateChecker.js", "utf8");
        const fn = src.slice(src.indexOf("fetchLatestVersion: ()"), src.indexOf("saveResult: ("));
        expect(fn).toContain("onabort");
        expect(fn).toContain("response?.status");
    });
    it("存活导入器 init 的 idle 回调内必须复核启用态", () => {
        const pairs = [
            ["src/bridge/BookmarkAutoImporter.js", "initTimerId = setTimeout", "BOOKMARK_AUTO_IMPORT_ENABLED"],
            ["src/import/index.js", "_initTimer = setTimeout", "AutoImporter.canStart()"],
        ];
        for (const [f, timerMark, key] of pairs) {
            const src = fs.readFileSync(f, "utf8");
            const i = src.indexOf(timerMark);
            const block = src.slice(i, src.indexOf("}, 3000)", i));
            // 回调体内(而非仅回调之前)出现启用态检查
            const idleStart = block.indexOf("runWhenBrowserIdle(() => {");
            expect(idleStart).toBeGreaterThan(-1);
            const idleBlock = block.slice(idleStart, block.indexOf("});", idleStart));
            expect(idleBlock).toContain(key);
        }
    });
    it("租约 TTL 必须覆盖隐藏标签页定时器节流(≥3× 续约间隔)", () => {
        const src = fs.readFileSync("src/sync-lock.js", "utf8");
        expect(src).toContain("ttlMs = 180000");
    });
});

// v3.17: GitHub 收藏源已移除,GitHubAutoImporter.js/github-obsidian-service.js 已删除。
// 批量写页 leaseLost / 互斥复位语义由 AutoImporter.run(与 GitHub 版同构)承载。
describe("P1 共识第五轮守卫(自动导入批量写页 leaseLost / 互斥复位)", () => {
    const src = fs.readFileSync("src/import/index.js", "utf8");
    it("租约获取失败路径仅复位本次置位的互斥(条件复位, 不误清他人)", () => {
        const start = src.indexOf("} catch (leaseError) {");
        const block = src.slice(start, src.indexOf("return;", start));
        expect(block).toContain("if (exportMutexAcquired) SyncLock.isExporting = false;");
    });
    it("批量写页循环内必须逐项复核租约丢失", () => {
        expect(src).toContain("if (AutoImporter._leaseLost || autoImportAborted) break;");
    });
    it("run() finally 必须复位 _leaseLost", () => {
        const i = src.indexOf("} finally {", src.indexOf("AutoImporter.run = async"));
        expect(src.slice(i, i + 300)).toContain("AutoImporter._leaseLost = false");
    });
    it("export/index.js: 失租中止批次(剩余进 skipped, 不与他 tab 双写)", () => {
        const exp = fs.readFileSync("src/export/index.js", "utf8");
        expect(exp).toContain("abortIfLeaseLost");
        expect(exp).toContain("Exporter.cancel()");
        expect(exp).toContain("results.leaseLost = true");
        const rt = exp.slice(exp.indexOf("const renewTimer = setInterval"), exp.indexOf("}, 30000);"));
        expect(rt).toContain("catch (renewError)");
    });
});

describe("P1 共识第六轮守卫(Bookmark 误清互斥 / 导出 reset 顺序 / 权限复查)", () => {
    it("BookmarkAutoImporter 租约异常路径不得清 isExporting(该路径从未持有)", () => {
        const src = fs.readFileSync("src/bridge/BookmarkAutoImporter.js", "utf8");
        const start = src.indexOf("} catch (error) {", src.indexOf("let lease = null;"));
        const block = src.slice(start, src.indexOf("return;", start));
        expect(block).not.toMatch(/SyncLock\.isExporting\s*=/);
    });
    it("BookmarkAutoImporter 置位 isExporting(取租约前后均可接受, 异常路径不得误清未持有者)", () => {
        const src = fs.readFileSync("src/bridge/BookmarkAutoImporter.js", "utf8");
        expect(src).toContain("SyncLock.isExporting = true;");
        expect(src).toContain("SyncLock.acquireLease(CONFIG.STORAGE_KEYS.AUTO_SYNC_LEASE)");
    });
    it("导出 reset 必须在取租约之前(取租约期间取消不得被清除)", () => {
        const src = fs.readFileSync("src/export/index.js", "utf8");
        const resetIdx = src.indexOf("Exporter.reset();", src.indexOf("exportBookmarks: async"));
        const leaseIdx = src.indexOf("SyncLock.acquireLease", src.indexOf("exportBookmarks: async"));
        expect(resetIdx).toBeGreaterThan(-1);
        expect(resetIdx).toBeLessThan(leaseIdx);
    });
    it("OperationGuard.execute 确认后必须复查权限", () => {
        const src = fs.readFileSync("src/security/index.js", "utf8");
        const fn = src.slice(src.indexOf("execute: async (operation, executor"), src.indexOf("OperationLog.add({", src.indexOf("execute: async (operation, executor")));
        const calls = fn.match(/OperationGuard\.canExecute\(operation\)/g) || [];
        expect(calls.length).toBeGreaterThanOrEqual(2);
    });
});
