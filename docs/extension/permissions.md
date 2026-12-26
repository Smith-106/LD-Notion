# Extension Permissions

扩展权限应被理解为能力声明，而不是权限清单。每个权限都应该能映射到用户可见功能。

## feature-to-permission table

| Feature | Permission / host access | Why it is needed |
| --- | --- | --- |
| 浏览器书签导入 | `bookmarks` | 读取用户书签树和文件夹路径，以及经 OperationGuard 确认的书签整理移动 |
| Notion 写入 | `api.notion.com` host access | 创建页面、更新属性、读取工作区列表 |
| 自更新检查 | `api.github.com` host access | 检查 GitHub Releases 获取新版本（仅 UpdateChecker，v3.17 起 GitHub 收藏导入已移除） |
| 知乎内容与图片导出 | `zhihu.com` / `*.zhihu.com` / `*.zhimg.com` | 抓取知乎内容页与图片 CDN 资产 |
| AI 助手 | AI provider host access + `optional_host_permissions` (`https://*/*`) | 调用 OpenAI、Anthropic、Gemini 或运行期按需授权的自定义 HTTPS 代理端点 |
| 通用网页剪藏 | `activeTab` + `scripting` | 用户主动触发时按需注入 `content.js` 读取当前页面标题、摘要和 DOM 线索 |
| 本地配置、凭证与通知 | `storage` + `notifications` | 保存用户配置、导出账本与本地凭证（v3.14.3 起保险箱已退役，审计日志统一由 `REDACT_IN_LOGS` 脱敏），并转发后台桌面通知 |

## Required vs optional

当前仓库由 `scripts/build-extension.js`（及其 `scripts/extension/*` 子模块）统一生成独立扩展 `chrome-extension-full/`（默认 `bounded_hosts` profile），权限边界如下：

- **显式站内自动注入**：`content_scripts.matches` 已自 v3.19.0 收窄至 Linux.do、Notion、OAuth 共享回调页（`https://smith-106.github.io/LD-Notion/*`）与知乎，不再向任意 `http/https` 页面常驻注入；同时保留搜索引擎、邮箱与本地开发地址的 `exclude_matches`。
- **通用网页按需注入**：不在自动注入列表的网页通过 `activeTab` + `scripting`（`LD_NOTION_INJECT_GENERIC_TAB`）在用户触发时按需注入，且独立扩展已禁用不安全的 Main World CustomEvent 书签桥，统一走同扩展隔离世界 RPC（`isSameExtensionSender` + `isTrustedBookmarkSender`）。
- **受限 `host_permissions` + 可选自定义代理**：跨域 `host_permissions` 仅覆盖 `api.notion.com`、Linux.do、知乎及 `*.zhimg.com`、`api.github.com`（自更新）、官方 AI provider、必要的 AWS 资源与 Obsidian 本地回环地址（仅限 `/vault/` 路径）；自定义 HTTPS AI 代理通过 `optional_host_permissions: ["https://*/*"]` 在运行期按需经 `chrome.permissions.request` 申请授权。
- **跨 Tab 租约与连接保活**：`background.js` 承担 MV3 CORS 代理、超时/响应体上限守卫、主动取消（`GM_xmlhttpRequest_abort`）与跨 Tab 原子租约仲裁（`LD_NOTION_LEASE_OP`）。

## Trust boundaries

```mermaid
flowchart TD
  User[User consent] --> Manifest[Manifest permissions]
  Manifest --> Runtime[Runtime checks]
  Runtime --> Guard[OperationGuard]
  Guard --> Audit[Audit log]
```

## Contract

- Permissions SHOULD map to documented features。
- Secrets MUST NOT be written into DOM。
- Dangerous Notion writes MUST still pass OperationGuard, even if extension permissions allow network access。
- The bookmark-bridge extension MUST reject bridge requests outside an active LD-Notion panel context。
- `bounded_hosts` SHOULD remain the default release profile for `chrome-extension-full` unless a narrower production profile replaces it。
