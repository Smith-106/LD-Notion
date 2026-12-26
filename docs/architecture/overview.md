# 整体架构

LD-Notion 是一个浏览器侧应用：核心逻辑运行在用户脚本或扩展 content script 中，通过浏览器本地隔离存储（GM 存储 / `chrome.storage.local`）保存配置与凭据（敏感字段经 `REDACT_IN_LOGS` 审计脱敏，导出备份支持可选 AES-256-GCM 口令加密），再调用外部 API 读写 Notion、AI 服务和 Obsidian。

## 模块结构

```mermaid
flowchart TB
  subgraph Runtime[运行形态]
    UserScript[Tampermonkey 用户脚本]
    FullExt[独立 Chrome 扩展]
    BridgeExt[书签桥接扩展]
  end

  subgraph UI[界面层]
    MainUI[Linux.do 主面板]
    NotionUI[Notion 浮动 AI 面板]
    GenericUI[通用网页剪藏面板]
    Popup[扩展 Popup]
  end

  subgraph Services[服务层]
    WorkspaceService[WorkspaceService]
    NotionAPI[NotionAPI / NotionTransport]
    BookmarkExporter[BookmarkBridge / BookmarkExporter]
    ZhihuAPI[ZhihuAPI]
    ObsidianAPI[ObsidianAPI]
    Agent[AI Agent Loop]
  end

  subgraph Guard[安全层]
    OperationGuard[OperationGuard]
    Audit[审计日志]
    Permission[权限等级]
  end

  subgraph External[外部系统]
    LinuxDo[Linux.do]
    ChromeBookmarks[chrome.bookmarks]
    Notion[Notion API]
    AI[AI Providers]
    Obsidian[Obsidian REST API]
  end

  UserScript --> MainUI
  UserScript --> NotionUI
  UserScript --> GenericUI
  FullExt --> MainUI
  FullExt --> NotionUI
  FullExt --> GenericUI
  FullExt --> Popup
  BridgeExt --> BookmarkExporter

  MainUI --> Services
  NotionUI --> Services
  GenericUI --> Services
  Popup --> Services

  Services --> OperationGuard
  OperationGuard --> Permission
  OperationGuard --> Audit
  OperationGuard --> NotionAPI

  NotionAPI --> Notion
  WorkspaceService --> Notion
  BookmarkExporter --> ChromeBookmarks
  ZhihuAPI --> External
  ObsidianAPI --> Obsidian
  Agent --> AI
  Agent --> Services
  MainUI --> LinuxDo
```

## 关键数据流

1. UI 层读取用户配置与来源选择。
2. 来源服务拉取帖子、书签或网页信息。
3. 解析层清洗内容、保留格式、生成 Notion Blocks 或 Markdown。
4. 可选 AI 层生成摘要、分类、标签或执行对话式任务。
5. 写入前进入 OperationGuard。
6. Notion 或 Obsidian 适配层完成输出。
7. 状态、日志、导出账本与敏感凭据统一写回浏览器本地存储（自 v3.14.3 起原页面内存态保险箱已退役，全链路审计日志由 `REDACT_IN_LOGS` 脱敏，备份支持可选 AES-256-GCM 加密）。

## 代码定位

| 模块 | 位置 |
| --- | --- |
| 用户脚本主体 | `LinuxDo-Bookmarks-to-Notion.user.js` |
| 书签桥接扩展 | `chrome-extension-full/`（独立扩展形态,`scripts/build-extension.js` 输出） |
| 独立扩展构建 | `scripts/build-extension.js` 输出 `chrome-extension-full/` |
| 协调层（UI 命令分发） | `src/coordination/UICommandService.js` |
| 事件总线（解耦循环依赖） | `src/coordination/event-bus.js`（零依赖，security/import/bridge → ui 通知） |
| AI 中央依赖访问器 | `src/ai/deps.js`（getAI/getState/getService 三件套） |
| AI 域模块 | `src/ai/handlers/`（4 域）+ `src/ai/tools/`（3 域）+ `src/ai/utils/`（4 纯函数集） |
| AI 输出 schema 校验 | `src/ai/schema.js`（`AISchema`，校验 AI 返回的 URL/属性名/值/结构） |
| API 域模块 | `src/api/`（核心 696 LOC + constants/DOMToNotion/obsidian/notion-upload） |
| URL 安全原语 | `src/security/UrlValidator.js`（`validateAiBaseUrl`/`validateObsidianUrl`/`validatePageExternalUrl`） |
| 多源适配器注册表 | `src/adapter/`（`AdapterRegistry` + 各 `*Adapter`，bridge 经 lazy accessor 注入） |
| 多端同步（feature flag 控制,默认 off） | `src/sync/`（`SyncConfig`/`SyncEngine`/`SyncLedger`/`SyncPayload`/`SyncCrypto`/`SyncSerializer`/`SyncFragmenter`/`SyncRateLimiter`/`constants`，经 `CONFIG.MULTI_DEVICE_SYNC_ENABLED` 条件 require） |
| 同步锁 | `src/sync-lock.js` |
| 自动化测试 | `tests/`（140 个测试文件、2101 个用例 + legacy 三件套 + Playwright 双形态 E2E） |
| UI 手工回归 | `docs/ui-regression-checklist.md` |

## 设计取舍

- 纯前端部署：安装简单，但共享生产级 secret 仍不适合放进前端；敏感凭据统一存于浏览器本地隔离存储，配合 `REDACT_IN_LOGS` 审计脱敏与可选 AES-256-GCM 加密备份降低泄露面。
- 单脚本核心：便于 Tampermonkey 分发，但需要构建 seam 来稳定生成扩展版。
- 权限守卫集中化：减少 AI 与用户触发写入入口的安全漂移。
- 多来源统一抽象：跨源搜索和推荐更自然，但来源去重策略需要分别处理。
