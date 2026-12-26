"use strict";

/**
 * verify-release-integrity.js — 6 端版本号一致性与发布产物 SHA-256 校验（M1）
 *
 * 校验的 6 端版本真源（含 package-lock.json packages[""].version 与 dist 产物）：
 *   1. package.json: version
 *   2. package-lock.json: version + packages[""].version
 *   3. build.js: USERSCRIPT_HEADER @version
 *   4. src/config/index.js: CONFIG.SCRIPT_VERSION
 *   5. chrome-extension-full/manifest.json: version
 *   6. LinuxDo-Bookmarks-to-Notion.user.js: @version（若 dist/ 产物存在同步校验）
 *
 * 用法：
 *   node scripts/verify-release-integrity.js
 *   node scripts/verify-release-integrity.js --out SHA256SUMS.txt
 *   node scripts/verify-release-integrity.js --verify SHA256SUMS.txt
 */

const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const DEFAULT_ROOT = path.resolve(__dirname, "..");

const DEFAULT_DELIVERABLES = Object.freeze([
    "LinuxDo-Bookmarks-to-Notion.user.js",
    "dist/LinuxDo-Bookmarks-to-Notion.user.js",
    "chrome-extension-full/manifest.json",
    "chrome-extension-full/background.js",
    "chrome-extension-full/content.js",
    "chrome-extension-full/popup.html",
    "chrome-extension-full/popup.js",
]);

function _sha256File(absPath) {
    const buf = fs.readFileSync(absPath);
    return crypto.createHash("sha256").update(buf).digest("hex");
}

function _extractUserscriptVersion(content) {
    const match = String(content || "").match(/^\s*\/\/\s*@version\s+([^\s]+)/m);
    return match ? match[1].trim() : "";
}

function _extractConfigScriptVersion(content) {
    const match = String(content || "").match(/\bSCRIPT_VERSION\s*:\s*["']([^"']+)["']/);
    return match ? match[1].trim() : "";
}

function collectVersionSources(rootDir = DEFAULT_ROOT) {
    const sources = [];
    const readText = (relPath) => {
        const abs = path.join(rootDir, relPath);
        if (!fs.existsSync(abs)) {
            return { exists: false, text: "", abs };
        }
        return { exists: true, text: fs.readFileSync(abs, "utf8"), abs };
    };

    // 1. package.json
    const pkg = readText("package.json");
    sources.push({
        label: "package.json#version",
        file: "package.json",
        version: pkg.exists ? String(JSON.parse(pkg.text).version || "").trim() : "",
        exists: pkg.exists,
    });

    // 2. package-lock.json (root version + packages[""].version)
    const lock = readText("package-lock.json");
    let lockRootVersion = "";
    let lockPkgVersion = "";
    if (lock.exists) {
        const lockJson = JSON.parse(lock.text);
        lockRootVersion = String(lockJson.version || "").trim();
        lockPkgVersion = String(lockJson.packages?.[""]?.version || "").trim();
    }
    sources.push({
        label: "package-lock.json#version",
        file: "package-lock.json",
        version: lockRootVersion,
        exists: lock.exists,
    });
    sources.push({
        label: 'package-lock.json#packages[""].version',
        file: "package-lock.json",
        version: lockPkgVersion,
        exists: lock.exists,
    });

    // 3. build.js (@version)
    const buildJs = readText("build.js");
    sources.push({
        label: "build.js#@version",
        file: "build.js",
        version: buildJs.exists ? _extractUserscriptVersion(buildJs.text) : "",
        exists: buildJs.exists,
    });

    // 4. src/config/index.js (SCRIPT_VERSION)
    const configJs = readText("src/config/index.js");
    sources.push({
        label: "src/config/index.js#SCRIPT_VERSION",
        file: "src/config/index.js",
        version: configJs.exists ? _extractConfigScriptVersion(configJs.text) : "",
        exists: configJs.exists,
    });

    // 5. chrome-extension-full/manifest.json
    const manifest = readText("chrome-extension-full/manifest.json");
    sources.push({
        label: "chrome-extension-full/manifest.json#version",
        file: "chrome-extension-full/manifest.json",
        version: manifest.exists ? String(JSON.parse(manifest.text).version || "").trim() : "",
        exists: manifest.exists,
    });

    // 6. LinuxDo-Bookmarks-to-Notion.user.js
    const rootUserscript = readText("LinuxDo-Bookmarks-to-Notion.user.js");
    sources.push({
        label: "LinuxDo-Bookmarks-to-Notion.user.js#@version",
        file: "LinuxDo-Bookmarks-to-Notion.user.js",
        version: rootUserscript.exists ? _extractUserscriptVersion(rootUserscript.text) : "",
        exists: rootUserscript.exists,
    });

    // 7. dist/LinuxDo-Bookmarks-to-Notion.user.js (若已构建则同步核验)
    const distUserscript = readText("dist/LinuxDo-Bookmarks-to-Notion.user.js");
    if (distUserscript.exists) {
        sources.push({
            label: "dist/LinuxDo-Bookmarks-to-Notion.user.js#@version",
            file: "dist/LinuxDo-Bookmarks-to-Notion.user.js",
            version: _extractUserscriptVersion(distUserscript.text),
            exists: true,
        });
    }

    return sources;
}

function verifyVersionConsistency(rootDir = DEFAULT_ROOT) {
    const sources = collectVersionSources(rootDir);
    const errors = [];

    for (const src of sources) {
        if (!src.exists) {
            errors.push(`缺失版本真源文件: ${src.label}`);
        } else if (!src.version) {
            errors.push(`无法解析版本号: ${src.label}`);
        }
    }

    const expected = sources.find((s) => s.label === "package.json#version")?.version || "";
    if (expected) {
        for (const src of sources) {
            if (src.exists && src.version && src.version !== expected) {
                errors.push(`版本漂移: ${src.label}=${src.version} (期望 ${expected})`);
            }
        }
    }

    return {
        ok: errors.length === 0,
        version: expected,
        sources,
        errors,
    };
}

function computeDeliverableChecksums(rootDir = DEFAULT_ROOT, deliverables = DEFAULT_DELIVERABLES) {
    const entries = [];
    const missing = [];
    for (const rel of deliverables) {
        const posixRel = rel.replace(/\\/g, "/");
        const abs = path.resolve(rootDir, posixRel);
        if (!fs.existsSync(abs)) {
            missing.push(posixRel);
            continue;
        }
        entries.push({
            file: posixRel,
            sha256: _sha256File(abs),
        });
    }
    return { entries, missing };
}

function formatChecksums(entries) {
    return entries.map((e) => `${e.sha256}  ${e.file}`).join("\n") + "\n";
}

function parseChecksums(content) {
    const entries = [];
    const errors = [];
    const lines = String(content || "").split(/\r?\n/);
    for (let i = 0; i < lines.length; i += 1) {
        const line = lines[i].trim();
        if (!line || line.startsWith("#")) continue;
        const match = line.match(/^([0-9a-f]{64})\s{2}(.+)$/i);
        if (!match) {
            errors.push(`第 ${i + 1} 行校验和格式非法: ${line}`);
            continue;
        }
        const sha256 = match[1].toLowerCase();
        const file = match[2].trim().replace(/\\/g, "/");
        if (!file || path.isAbsolute(file) || file.split("/").includes("..")) {
            errors.push(`第 ${i + 1} 行路径不安全: ${file}`);
            continue;
        }
        entries.push({ sha256, file });
    }
    return { entries, errors };
}

function verifyChecksumsFile(checksumsFilePath, rootDir = DEFAULT_ROOT, requiredDeliverables = DEFAULT_DELIVERABLES) {
    const absChecksums = path.isAbsolute(checksumsFilePath)
        ? checksumsFilePath
        : path.resolve(rootDir, checksumsFilePath);
    if (!fs.existsSync(absChecksums)) {
        return { ok: false, errors: [`校验和文件不存在: ${checksumsFilePath}`], verified: [] };
    }

    const content = fs.readFileSync(absChecksums, "utf8");
    const parsed = parseChecksums(content);
    const errors = [...parsed.errors];
    if (parsed.entries.length === 0) {
        errors.push("校验和文件为空，无任何有效产物条目");
    }

    const listedFiles = new Set(parsed.entries.map((e) => e.file));
    for (const req of requiredDeliverables) {
        const norm = req.replace(/\\/g, "/");
        if (!listedFiles.has(norm)) {
            errors.push(`校验和清单缺少必需发布产物: ${norm}`);
        }
    }

    const verified = [];
    for (const entry of parsed.entries) {
        const absTarget = path.resolve(rootDir, entry.file);
        if (absTarget !== rootDir && !absTarget.startsWith(rootDir + path.sep)) {
            errors.push(`目标路径越界: ${entry.file}`);
            continue;
        }
        if (!fs.existsSync(absTarget)) {
            errors.push(`产物文件缺失: ${entry.file}`);
            continue;
        }
        const actual = _sha256File(absTarget);
        if (actual !== entry.sha256) {
            errors.push(`SHA-256 不匹配: ${entry.file} (expected ${entry.sha256.slice(0, 12)}…, actual ${actual.slice(0, 12)}…)`);
            continue;
        }
        verified.push(entry);
    }

    return {
        ok: errors.length === 0,
        errors,
        verified,
    };
}

function parseArgs(argv) {
    const opts = { out: "", verify: "", root: DEFAULT_ROOT };
    for (let i = 0; i < argv.length; i += 1) {
        const arg = argv[i];
        if (arg === "--out") {
            opts.out = String(argv[++i] || "").trim();
        } else if (arg === "--verify") {
            opts.verify = String(argv[++i] || "").trim();
        } else if (arg === "--root") {
            opts.root = path.resolve(String(argv[++i] || DEFAULT_ROOT));
        } else {
            throw new Error(`未知参数: ${arg}`);
        }
    }
    return opts;
}

function main(argv = process.argv.slice(2)) {
    const opts = parseArgs(argv);
    const versionReport = verifyVersionConsistency(opts.root);
    if (!versionReport.ok) {
        console.error("[FAIL] 6 端版本一致性检查失败:");
        for (const err of versionReport.errors) console.error(`  - ${err}`);
        process.exit(1);
    }
    console.log(`[PASS] 6 端版本一致 (${versionReport.version}, 检查 ${versionReport.sources.length} 项真源)`);

    if (opts.out) {
        const { entries, missing } = computeDeliverableChecksums(opts.root);
        if (missing.length > 0) {
            console.error("[FAIL] 生成 SHA-256 失败，以下发布产物缺失:");
            for (const m of missing) console.error(`  - ${m}`);
            process.exit(1);
        }
        const outAbs = path.isAbsolute(opts.out) ? opts.out : path.resolve(opts.root, opts.out);
        fs.mkdirSync(path.dirname(outAbs), { recursive: true });
        fs.writeFileSync(outAbs, formatChecksums(entries), "utf8");
        console.log(`[PASS] 已写出 ${entries.length} 项产物 SHA-256 至 ${path.relative(opts.root, outAbs)}`);
    }

    if (opts.verify) {
        const verifyReport = verifyChecksumsFile(opts.verify, opts.root);
        if (!verifyReport.ok) {
            console.error("[FAIL] 产物 SHA-256 复验失败:");
            for (const err of verifyReport.errors) console.error(`  - ${err}`);
            process.exit(1);
        }
        console.log(`[PASS] 产物 SHA-256 复验全部通过 (${verifyReport.verified.length} 项)`);
    }
}

if (require.main === module) {
    main();
}

module.exports = {
    DEFAULT_DELIVERABLES,
    collectVersionSources,
    verifyVersionConsistency,
    computeDeliverableChecksums,
    formatChecksums,
    parseChecksums,
    verifyChecksumsFile,
};
