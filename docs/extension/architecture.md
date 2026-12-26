# Chrome Extension Architecture

LD-Notion 有两种运行形态：Tampermonkey 用户脚本和独立 Chrome 扩展。两者共享核心能力，但浏览器权限、存储和跨域请求边界不同。

## Boundary diagram

```mermaid
flowchart TB
  subgraph Page[Web page]
    DOM[Host DOM]
    Panel[LD-Notion Panel]
  end

  subgraph UserScript[Tampermonkey mode]
    GM[GM_* APIs]
    Script[LinuxDo-Bookmarks-to-Notion.user.js]
  end

  subgraph Extension[Chrome extension mode]
    Content[content script]
    Background[background service worker]
    Popup[popup]
    Storage[chrome.storage.local]
  end

  subgraph External[External APIs]
    Notion[Notion API]
    AI[AI providers]
    Bookmarks[chrome.bookmarks]
  end

  Script --> Panel
  Content --> Panel
  Panel --> DOM
  Script --> GM
  Content --> Background
  Popup --> Background
  Background --> Notion
  Background --> AI
  Background --> Bookmarks
  Content --> Storage
```

## Runtime roles

| Component | Responsibility |
| --- | --- |
| userscript | 直接注入页面，使用 GM API 进行存储和跨域请求 |
| content script | 独立扩展的页面注入入口 |
| background service worker | 跨域代理、扩展特权 API、消息中转 |
| popup | 扩展工具栏入口和快速操作面 |
| chrome.storage.local | 独立扩展形态下的本地配置、账本与凭证存储（支持 64KB 分片写入与同步回读；v3.14.3 起保险箱已退役，敏感字段经 `REDACT_IN_LOGS` 审计脱敏，导出备份支持可选 AES-256-GCM 加密） |
| chrome.bookmarks | 书签导入能力 |

## Message boundary

扩展形态下，页面内容脚本不应直接拥有所有能力。需要特权 API 时，通过 message bridge 请求 background service worker：

```mermaid
sequenceDiagram
  participant Panel as Panel / Content Script
  participant BG as Background Service Worker
  participant API as Remote API / Chrome API

  Panel->>BG: request(type, payload)
  BG->>BG: validate request
  BG->>API: call privileged API
  API-->>BG: response
  BG-->>Panel: result / error
```

## Contract

- Content script SHOULD validate incoming page context before triggering privileged actions。
- Background service worker SHOULD be treated as the privileged control plane。
- Extension messages SHOULD have explicit `type` and payload shape。
- Secrets MUST stay in isolated extension/GM storage (never written into page DOM) and MUST be redacted in all audit/trace logs via `REDACT_IN_LOGS`。

## 安全加固现状（v3.18.0 – v3.19.0）

- **SSRF 白名单严格校验（已落地）**：`background.js` 已改用 `new URL()` 精确解析 hostname、拒绝控制字符/userinfo/尾点主机名、公网强制 `https:` + 默认端口、`127.0.0.1`/`localhost` 仅放行 `/vault/` 路径，并对敏感 API 主机与携带凭据请求强制 `redirect: "error"`，同时限制文本（10MB）/二进制（25MB）响应体与最大超时（120s）。
- **凭证存储与备份模型（已统一）**：原页面内存态 CredentialVault 机制已于 v3.14.3 退役并在 v3.19.0 清理死代码；双形态统一使用浏览器本地隔离存储（GM 存储 / `chrome.storage.local`）配合 `REDACT_IN_LOGS` 全链路审计脱敏，用户如需迁移配置可使用 `StorageBackup` 导出默认脱敏 JSON 或经 WebCrypto `AES-256-GCM` 口令加密的备份文件。
