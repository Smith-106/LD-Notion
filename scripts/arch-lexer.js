"use strict";
/**
 * scripts/arch-lexer.js — 零依赖单遍 O(N) JavaScript 词法扫描器。
 * 剥离注释、字符串、模板字面量与正则字面量，并提取静态/动态 require 与 ESM import 依赖。
 */

const CONTROL_PAREN_KEYWORDS = Object.freeze(new Set(["if", "while", "for", "with"]));

function isIdentChar(code) {
    return (
        (code >= 48 && code <= 57) || // 0-9
        (code >= 65 && code <= 90) || // A-Z
        (code >= 97 && code <= 122) || // a-z
        code === 95 || // _
        code === 36 // $
    );
}

function isIdentStart(code) {
    return (
        (code >= 65 && code <= 90) ||
        (code >= 97 && code <= 122) ||
        code === 95 ||
        code === 36
    );
}

function isRegexAllowedAfterToken(prevToken) {
    if (!prevToken) return true;
    if (prevToken.type === "template-head" || prevToken.type === "template-middle") return true;
    const t = prevToken.value;
    if (prevToken.type === "punct") {
        if (t === ")" && prevToken.isControlClose) return true;
        return !([")", "]", "}", "++", "--"].includes(t));
    }
    if (prevToken.type === "ident") {
        return ["return", "throw", "case", "in", "of", "typeof", "void", "delete", "new", "yield", "await", "else", "do"].includes(t);
    }
    return false;
}

function lexJs(source) {
    const n = source.length;
    const codeChars = new Array(n);
    const tokens = [];
    const stringLiterals = [];
    let line = 1;
    let i = 0;
    const templateBraceStack = [];
    const parenIsControlStack = [];

    const pushBlank = (from, to) => {
        for (let k = from; k < to; k++) {
            codeChars[k] = source.charCodeAt(k) === 10 ? "\n" : " ";
        }
    };

    const readTemplateSegment = (startIdx) => {
        let j = startIdx;
        let seg = "";
        const segLine = line;
        while (j < n) {
            const ch = source.charCodeAt(j);
            if (ch === 92) { // \
                if (j + 1 < n) {
                    if (source.charCodeAt(j + 1) === 10) line++;
                    seg += source.slice(j, j + 2);
                    j += 2;
                    continue;
                }
            }
            if (ch === 96) { // `
                pushBlank(startIdx, j + 1);
                if (seg) stringLiterals.push({ value: seg, line: segLine, isPlainTemplate: true });
                return { nextIndex: j + 1, ended: true, rawValue: seg, startLine: segLine };
            }
            if (ch === 36 && j + 1 < n && source.charCodeAt(j + 1) === 123) { // ${
                pushBlank(startIdx, j);
                codeChars[j] = " ";
                codeChars[j + 1] = " ";
                if (seg) stringLiterals.push({ value: seg, line: segLine, isPlainTemplate: false });
                templateBraceStack.push(1);
                return { nextIndex: j + 2, ended: false, rawValue: seg, startLine: segLine };
            }
            if (ch === 10) line++;
            seg += source[j];
            j++;
        }
        pushBlank(startIdx, n);
        if (seg) stringLiterals.push({ value: seg, line: segLine, isPlainTemplate: false });
        return { nextIndex: n, ended: true, rawValue: seg, startLine: segLine };
    };

    while (i < n) {
        const ch = source.charCodeAt(i);
        const next = i + 1 < n ? source.charCodeAt(i + 1) : 0;

        if (ch === 10) {
            codeChars[i] = "\n";
            line++;
            i++;
            continue;
        }
        if (ch === 32 || ch === 9 || ch === 13 || ch === 12) {
            codeChars[i] = " ";
            i++;
            continue;
        }

        // 行注释 //
        if (ch === 47 && next === 47) {
            const start = i;
            i += 2;
            while (i < n && source.charCodeAt(i) !== 10) i++;
            pushBlank(start, i);
            continue;
        }

        // 块注释 /* ... */
        if (ch === 47 && next === 42) {
            const start = i;
            i += 2;
            while (i < n) {
                if (source.charCodeAt(i) === 10) line++;
                if (source.charCodeAt(i) === 42 && i + 1 < n && source.charCodeAt(i + 1) === 47) {
                    i += 2;
                    break;
                }
                i++;
            }
            pushBlank(start, i);
            continue;
        }

        // 正则字面量 /.../flags
        if (ch === 47 && isRegexAllowedAfterToken(tokens[tokens.length - 1])) {
            const start = i;
            const startLine = line;
            i++;
            let inClass = false;
            while (i < n) {
                const c = source.charCodeAt(i);
                if (c === 92) { i += 2; continue; }
                if (c === 91) inClass = true;
                else if (c === 93) inClass = false;
                else if (c === 47 && !inClass) {
                    i++;
                    while (i < n && isIdentChar(source.charCodeAt(i))) i++;
                    break;
                } else if (c === 10) {
                    line++;
                    break;
                }
                i++;
            }
            pushBlank(start, i);
            tokens.push({ type: "regex", value: source.slice(start, i), line: startLine });
            continue;
        }

        // 单/双引号字符串
        if (ch === 39 || ch === 34) {
            const quote = ch;
            const start = i;
            const startLine = line;
            i++;
            let val = "";
            while (i < n) {
                const c = source.charCodeAt(i);
                if (c === 92) {
                    if (i + 1 < n) {
                        if (source.charCodeAt(i + 1) === 10) line++;
                        val += source.slice(i, i + 2);
                        i += 2;
                        continue;
                    }
                }
                if (c === quote) {
                    i++;
                    break;
                }
                if (c === 10) line++;
                val += source[i];
                i++;
            }
            pushBlank(start, i);
            stringLiterals.push({ value: val, line: startLine });
            tokens.push({ type: "string", value: val, line: startLine });
            continue;
        }

        // 模板字面量 `...`
        if (ch === 96) {
            const startLine = line;
            codeChars[i] = " ";
            const res = readTemplateSegment(i + 1);
            i = res.nextIndex;
            tokens.push({
                type: res.ended ? "string" : "template-head",
                value: res.rawValue,
                line: startLine,
            });
            continue;
        }

        // 模板插值内花括号配对
        if (templateBraceStack.length > 0) {
            if (ch === 123) { // {
                templateBraceStack[templateBraceStack.length - 1]++;
            } else if (ch === 125) { // }
                templateBraceStack[templateBraceStack.length - 1]--;
                if (templateBraceStack[templateBraceStack.length - 1] === 0) {
                    templateBraceStack.pop();
                    codeChars[i] = " ";
                    const res = readTemplateSegment(i + 1);
                    i = res.nextIndex;
                    tokens.push({ type: res.ended ? "template-tail" : "template-middle", value: res.rawValue, line });
                    continue;
                }
            }
        }

        // 标识符
        if (isIdentStart(ch)) {
            const start = i;
            codeChars[i] = source[i];
            i++;
            while (i < n && isIdentChar(source.charCodeAt(i))) {
                codeChars[i] = source[i];
                i++;
            }
            tokens.push({ type: "ident", value: source.slice(start, i), line });
            continue;
        }

        // 数字
        if (ch >= 48 && ch <= 57) {
            const start = i;
            codeChars[i] = source[i];
            i++;
            while (i < n && (isIdentChar(source.charCodeAt(i)) || source.charCodeAt(i) === 46)) {
                codeChars[i] = source[i];
                i++;
            }
            tokens.push({ type: "number", value: source.slice(start, i), line });
            continue;
        }

        // 双字符自增/自减（辅助正则判定）
        if ((ch === 43 && next === 43) || (ch === 45 && next === 45)) {
            codeChars[i] = source[i];
            codeChars[i + 1] = source[i + 1];
            tokens.push({ type: "punct", value: source.slice(i, i + 2), line });
            i += 2;
            continue;
        }

        codeChars[i] = source[i];
        const punctVal = source[i];
        const punctTok = { type: "punct", value: punctVal, line };
        if (punctVal === "(") {
            const prev = tokens[tokens.length - 1];
            parenIsControlStack.push(Boolean(prev && prev.type === "ident" && CONTROL_PAREN_KEYWORDS.has(prev.value)));
        } else if (punctVal === ")") {
            punctTok.isControlClose = Boolean(parenIsControlStack.pop());
        }
        tokens.push(punctTok);
        i++;
    }

    // 提取所有 require(...)、module/globalThis.require(...) 以及 ESM import 声明/动态 import(...)
    const requires = [];
    const findMatchingParen = (openIdx) => {
        let depth = 0;
        for (let k = openIdx; k < tokens.length; k++) {
            if (tokens[k].type === "punct" && tokens[k].value === "(") depth++;
            else if (tokens[k].type === "punct" && tokens[k].value === ")") {
                depth--;
                if (depth === 0) return k;
            }
        }
        return -1;
    };

    for (let t = 0; t < tokens.length; t++) {
        const tok = tokens[t];
        if (tok.type !== "ident") continue;

        if (tok.value === "require") {
            const prev = t > 0 ? tokens[t - 1] : null;
            const prev2 = t > 1 ? tokens[t - 2] : null;
            const isMemberRequire = prev && prev.type === "punct" && prev.value === ".";
            const isHostRequire = isMemberRequire && prev2 && prev2.type === "ident" && (prev2.value === "module" || prev2.value === "globalThis");
            if ((isMemberRequire && !isHostRequire) || (prev && prev.type === "ident" && prev.value === "function")) {
                continue;
            }
            const nextTok = tokens[t + 1];
            if (!nextTok || nextTok.type !== "punct" || nextTok.value !== "(") continue;
            const closeIdx = findMatchingParen(t + 1);
            const afterClose = closeIdx !== -1 ? tokens[closeIdx + 1] : null;
            if (!isHostRequire && afterClose && afterClose.type === "punct" && afterClose.value === "{") continue;

            const argTok = tokens[t + 2];
            if (closeIdx === t + 3 && argTok && argTok.type === "string") {
                requires.push({ specifier: argTok.value, isStatic: true, line: tok.line });
            } else {
                requires.push({ specifier: argTok ? argTok.value : "<expr>", isStatic: false, line: tok.line });
            }
            continue;
        }

        if (tok.value === "import") {
            const prev = t > 0 ? tokens[t - 1] : null;
            if (prev && prev.type === "punct" && prev.value === ".") continue;
            const nextTok = tokens[t + 1];
            if (!nextTok) continue;
            if (nextTok.type === "punct" && nextTok.value === "(") {
                const closeIdx = findMatchingParen(t + 1);
                const argTok = tokens[t + 2];
                if (closeIdx === t + 3 && argTok && argTok.type === "string") {
                    requires.push({ specifier: argTok.value, isStatic: true, line: tok.line });
                } else {
                    requires.push({ specifier: argTok ? argTok.value : "<import>", isStatic: false, line: tok.line });
                }
            } else if (nextTok.type === "string") {
                requires.push({ specifier: nextTok.value, isStatic: true, line: tok.line });
            } else {
                for (let k = t + 1; k < Math.min(tokens.length, t + 40); k++) {
                    if (tokens[k].type === "punct" && tokens[k].value === ";") break;
                    if (tokens[k].type === "ident" && tokens[k].value === "from" && tokens[k + 1]?.type === "string") {
                        requires.push({ specifier: tokens[k + 1].value, isStatic: true, line: tok.line });
                        break;
                    }
                }
            }
        }
    }

    return {
        codeText: codeChars.join(""),
        stringLiterals,
        tokens,
        requires,
        lineCount: line,
    };
}

module.exports = { lexJs };
