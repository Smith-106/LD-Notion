"use strict";

const { SourceAdapter } = require("./SourceAdapter");
const { AdapterRegistry } = require("./AdapterRegistry");
const { LinuxDoAdapter } = require("./LinuxDoAdapter");
const { BookmarkAdapter } = require("./BookmarkAdapter");
const { ZhihuAdapter } = require("./ZhihuAdapter");
const { GenericAdapter } = require("./GenericAdapter");

// 注入 bridge 公开接缝访问器（仅取 BookmarkBridge + BookmarkExporter，彻底切断 adapter <-> bridge/BookmarkAutoImporter 跨层环）
const lazyBridge = () => ({
    BookmarkBridge: require("../bridge/BookmarkBridge").BookmarkBridge,
    BookmarkExporter: require("../bridge/BookmarkExporter").BookmarkExporter,
});
Object.assign(BookmarkAdapter, { _bridgeAccessor: lazyBridge });

// 注册所有内置适配器
AdapterRegistry.register(LinuxDoAdapter);
// v3.17: GitHub 收藏源已移除(仅保留 UpdateChecker 自身更新检查), 不再注册 github-* 适配器;
// 历史 github-* 定时/状态残留由 SyncScheduler/SyncState 兼容层静默跳过。
AdapterRegistry.register(BookmarkAdapter);
AdapterRegistry.register(ZhihuAdapter);
AdapterRegistry.register(GenericAdapter);

module.exports = { SourceAdapter, AdapterRegistry };
