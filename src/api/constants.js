"use strict";

const SiteDetector = {
    SITES: {
        LINUX_DO: "linux_do",
        NOTION: "notion",
        // v3.17: GitHub 收藏源已移除,不再识别 github 站点。
        ZHIHU: "zhihu",
        GENERIC: "generic",
    },

    // 检测当前站点（精确匹配 + HTTPS 协议校验，防止域名仿冒与明文 HTTP 降级，F-37）
    detect: () => {
        const loc = window.location || {};
        const hostname = String(loc.hostname || "").toLowerCase();
        const protocol = String(loc.protocol || "").toLowerCase();
        if (protocol && protocol !== "https:") return SiteDetector.SITES.GENERIC;
        if (!protocol && typeof loc.href === "string" && /^([a-z][a-z0-9+.-]*:)/i.test(loc.href)) {
            try {
                const parsed = new URL(loc.href);
                if (parsed.hostname.toLowerCase() === hostname && parsed.protocol !== "https:") {
                    return SiteDetector.SITES.GENERIC;
                }
            } catch { /* ignore malformed href */ }
        }
        if (hostname === "linux.do" || hostname.endsWith(".linux.do")) {
            return SiteDetector.SITES.LINUX_DO;
        }
        if (hostname === "notion.so" || hostname === "www.notion.so" || hostname.endsWith(".notion.so")) {
            return SiteDetector.SITES.NOTION;
        }
        // v3.17: GitHub 收藏源已移除,不再识别 github.com/gist 站点。
        if (hostname === "www.zhihu.com" || hostname === "zhuanlan.zhihu.com") {
            return SiteDetector.SITES.ZHIHU;
        }
        return SiteDetector.SITES.GENERIC;
    },

    // 判断是否在 Linux.do 站点
    isLinuxDo: () => {
        return SiteDetector.detect() === SiteDetector.SITES.LINUX_DO;
    },

    // 判断是否在 Notion 站点
    isNotion: () => {
        return SiteDetector.detect() === SiteDetector.SITES.NOTION;
    },

    // v3.17: GitHub 收藏源已移除,isGitHub() 删除(调用方改走恒 false 兼容壳)。

    // 判断是否在通用网页
    isGeneric: () => {
        return SiteDetector.detect() === SiteDetector.SITES.GENERIC;
    },
};

const InstallHelper = {
    BOOKMARK_EXTENSION_URL: "https://github.com/Smith-106/LD-Notion/releases/latest",

    getBookmarkExtensionUrl: () => InstallHelper.BOOKMARK_EXTENSION_URL,

    renderInstallLink: (label = "一键安装浏览器扩展") => {
        const url = InstallHelper.getBookmarkExtensionUrl();
        // v3.14.7 (REV-24 UI-23): label 经 escapeHtml + rel=noopener——当前调用点虽为静态
        // 字面量不可利用, 属纵深防御(与全仓 innerHTML 插值统一转义规范对齐)
        const safeLabel = String(label || "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
        return `<a href="${url}" target="_blank" rel="noopener noreferrer" class="ldb-link">${safeLabel}</a>`;
    },

    openBookmarkExtensionInstall: () => {
        window.open(InstallHelper.getBookmarkExtensionUrl(), "_blank", "noopener,noreferrer");
    },
};


const EMOJI_MAP = {
    // 笑脸表情
    grinning_face: "😀", smiley: "😃", grin: "😁", joy: "😂", rofl: "🤣",
    smile: "😊", blush: "😊", wink: "😉", heart_eyes: "😍", kissing_heart: "😘",
    thinking: "🤔", face_with_raised_eyebrow: "🤨", neutral_face: "😐", expressionless: "😑",
    unamused: "😒", roll_eyes: "🙄", grimacing: "😬", lying_face: "🤥",
    relieved: "😌", pensive: "😔", sleepy: "😪", drooling_face: "🤤", sleeping: "😴",
    mask: "😷", face_with_thermometer: "🤒", nauseated_face: "🤢", sneezing_face: "🤧",
    cold_face: "🥶", hot_face: "🥵", woozy_face: "🥴", exploding_head: "🤯",
    cowboy_hat_face: "🤠", partying_face: "🥳", sunglasses: "😎", nerd_face: "🤓",
    confused: "😕", worried: "😟", frowning: "☹️", open_mouth: "😮", hushed: "😯",
    astonished: "😲", flushed: "😳", pleading_face: "🥺", cry: "😢", sob: "😭",
    scream: "😱", angry: "😠", rage: "😡", skull: "💀", poop: "💩",
    clown_face: "🤡", ghost: "👻", alien: "👽", robot: "🤖",
    // 手势
    thumbsup: "👍", thumbsdown: "👎", "+1": "👍", "-1": "👎",
    ok_hand: "👌", pinched_fingers: "🤌", pinching_hand: "🤏",
    victory_hand: "✌️", v: "✌️", crossed_fingers: "🤞", love_you_gesture: "🤟",
    metal: "🤘", call_me_hand: "🤙", point_left: "👈", point_right: "👉",
    point_up: "👆", point_down: "👇", raised_hand: "✋", wave: "👋",
    clap: "👏", raised_hands: "🙌", open_hands: "👐", palms_up_together: "🤲",
    handshake: "🤝", pray: "🙏", muscle: "💪", punch: "👊", fist: "✊",
    // 心形
    heart: "❤️", orange_heart: "🧡", yellow_heart: "💛", green_heart: "💚",
    blue_heart: "💙", purple_heart: "💜", black_heart: "🖤", white_heart: "🤍",
    broken_heart: "💔", sparkling_heart: "💖", heartpulse: "💗", heartbeat: "💓",
    revolving_hearts: "💞", two_hearts: "💕", heart_exclamation: "❣️",
    // 符号
    fire: "🔥", star: "⭐", star2: "🌟", sparkles: "✨", zap: "⚡",
    check: "✅", white_check_mark: "✅", x: "❌", cross_mark: "❌",
    warning: "⚠️", question: "❓", exclamation: "❗", no_entry: "⛔",
    rocket: "🚀", bulb: "💡", book: "📖", bookmark: "🔖",
    "100": "💯", boom: "💥", collision: "💥", dizzy: "💫",
    speech_balloon: "💬", thought_balloon: "💭", zzz: "💤",
    // 动物
    dog: "🐕", cat: "🐱", mouse: "🐭", rabbit: "🐰", fox: "🦊",
    bear: "🐻", panda: "🐼", koala: "🐨", tiger: "🐯", lion: "🦁",
    cow: "🐮", pig: "🐷", frog: "🐸", monkey: "🐒", chicken: "🐔",
    penguin: "🐧", bird: "🐦", eagle: "🦅", owl: "🦉", bat: "🦇",
    // 食物
    apple: "🍎", banana: "🍌", orange: "🍊", lemon: "🍋", grapes: "🍇",
    watermelon: "🍉", strawberry: "🍓", peach: "🍑", pizza: "🍕", hamburger: "🍔",
    coffee: "☕", tea: "🍵", beer: "🍺", wine_glass: "🍷", cake: "🍰",
    // 物品
    gift: "🎁", balloon: "🎈", tada: "🎉", trophy: "🏆", medal_sports: "🏅",
    first_place_medal: "🥇", second_place_medal: "🥈", third_place_medal: "🥉",
    computer: "💻", keyboard: "⌨️", phone: "📱", email: "📧", memo: "📝",
    lock: "🔒", unlock: "🔓", key: "🔑", gear: "⚙️", hammer: "🔨",
    // 交通与天气
    car: "🚗", airplane: "✈️", sun: "☀️", cloud: "☁️", umbrella: "☂️",
    rainbow: "🌈", snowflake: "❄️", globe_showing_asia_australia: "🌏",
    // 杂项
    eyes: "👀", eye: "👁️", brain: "🧠", tongue: "👅", lips: "👄",
    baby: "👶", man: "👨", woman: "👩", family: "👪",
    clock: "🕐", hourglass: "⌛", stopwatch: "⏱️",
};

// ===========================================

const NOTION_LANGUAGES = new Set([
    "abap", "arduino", "bash", "basic", "c", "clojure", "coffeescript",
    "c++", "c#", "css", "dart", "diff", "docker", "elixir", "elm",
    "erlang", "flow", "fortran", "f#", "gherkin", "glsl", "go", "graphql",
    "groovy", "haskell", "html", "java", "javascript", "json", "julia",
    "kotlin", "latex", "less", "lisp", "livescript", "lua", "makefile",
    "markdown", "markup", "matlab", "mermaid", "nix", "objective-c",
    "ocaml", "pascal", "perl", "php", "plain text", "powershell",
    "prolog", "protobuf", "python", "r", "reason", "ruby", "rust",
    "sass", "scala", "scheme", "scss", "shell", "sql", "swift",
    "toml", "typescript", "vb.net", "verilog", "vhdl", "visual basic",
    "webassembly", "xml", "yaml", "java/c/c++/c#",
]);

const LANGUAGE_ALIASES = {
    js: "javascript", jsx: "javascript", ts: "typescript", tsx: "typescript",
    py: "python", rb: "ruby", sh: "shell", bash: "shell", zsh: "shell",
    yml: "yaml", md: "markdown", cpp: "c++", csharp: "c#", cs: "c#",
    golang: "go", rs: "rust", kt: "kotlin", objc: "objective-c",
    dockerfile: "docker",
};

const normalizeLanguage = (lang) => {
    // P4 共识(3/3): 仅拦假值 —— 数字/数组等非字符串真值调 toLowerCase 抛 TypeError
    if (typeof lang !== "string" || !lang) return "plain text";
    const lower = lang.toLowerCase().trim();
    if (!lower) return "plain text";
    // P4 共识(3/3): 普通对象下标会走原型链 —— "constructor"/"__proto__" 返回非字符串真值
    if (Object.prototype.hasOwnProperty.call(LANGUAGE_ALIASES, lower)) return LANGUAGE_ALIASES[lower];
    if (NOTION_LANGUAGES.has(lower)) return lower;
    return "plain text";
};

// P4 收敛(c05): 上界处若落在代理对中间(emoji 前半), 回退一个码元 —— 切出孤立代理字符
// 会被 Notion 拒绝(400)或渲染为乱码。软切/截断标记两处共用同一口径。
const safeCutIndex = (text, index) => {
    const cut = Math.max(0, Math.min(index, text.length));
    if (cut > 0 && cut < text.length) {
        const code = text.charCodeAt(cut - 1);
        if (code >= 0xd800 && code <= 0xdbff) return cut - 1;
    }
    return cut;
};

// Notion 单个 text.content 上限 2000 且 rich_text 数组上限 100 项（DOMToNotion 与 BlockConverter 单源共用）
const splitLongText = (text, annotations) => {
    const str = String(text ?? "");
    const maxLength = 2000;
    const maxItems = 100; // Notion API 限制
    const makeChunk = (content) => (
        annotations !== undefined
            ? { type: "text", text: { content }, annotations: { ...annotations } }
            : { type: "text", text: { content } }
    );
    const chunks = [];
    if (str.length <= maxLength) {
        chunks.push(makeChunk(str));
    } else {
        let remaining = str;
        while (remaining.length > 0 && chunks.length < maxItems) {
            // P4 收敛(c05): 按 UTF-16 码元硬切会拆散代理对(emoji) → 孤立代理对触发 Notion 400/乱码
            const cut = safeCutIndex(remaining, maxLength);
            const chunk = remaining.substring(0, cut);
            chunks.push(makeChunk(chunk));
            remaining = remaining.substring(cut);
        }
        // P4 共识(glm+qwen): 达 100 项上限后剩余文本此前静默丢弃——末块尾插入截断标记,
        // 保留用户可见状态(项目约定: 不静默丢弃)
        if (remaining.length > 0 && chunks.length > 0) {
            const marker = `…（内容过长，已截断 ${remaining.length} 字符）`;
            const last = chunks[chunks.length - 1];
            // P4 收敛(c05): 截断点同样需避让代理对(与上方分块同口径)
            last.text.content = last.text.content.slice(0, safeCutIndex(last.text.content, maxLength - marker.length)) + marker;
            console.warn(`[LD-Notion] rich_text 达 ${maxItems} 项上限, 已截断 ${remaining.length} 字符`);
        }
    }
    return chunks;
};

module.exports = {
    SiteDetector,
    InstallHelper,
    EMOJI_MAP,
    NOTION_LANGUAGES,
    LANGUAGE_ALIASES,
    normalizeLanguage,
    safeCutIndex,
    splitLongText,
};
