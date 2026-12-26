# 快速开始

LD-Notion Hub 有两种交付形态：Tampermonkey 用户脚本和独立 Chrome 扩展。两者共享核心能力，区别在于安装方式、更新方式和书签 API 的接入方式。

## 选择安装形态

| 形态 | 适合谁 | 特点 |
| --- | --- | --- |
| Tampermonkey 脚本版 | 大多数用户 | 更新方便；需要浏览器书签时额外安装桥接扩展 |
| 独立 Chrome 扩展版 | 不想依赖脚本管理器的用户 | 书签能力内置；解压安装后需要手动升级 |

## 5 分钟跑通

1. 安装脚本版或扩展版。
2. 在 Notion 创建 Integration，并授予 `Read content`、`Update content`、`Insert content`。
3. 把 Integration 连接到目标数据库或页面。
4. 打开已匹配站点（Linux.do / Notion / 知乎），确认 LD-Notion 面板出现。油猴脚本与 Chrome 扩展均**不再**在任意网页默认自动注入；通用网页剪藏可通过扩展工具栏按需触发（`activeTab` + `scripting`），或在 Tampermonkey 中自行添加 `@match`。
5. 点击刷新工作区列表，选择数据库或页面。
6. 先导入少量内容做 smoke test，再开启批量导入或自动导入。

> 自 v3.17 起 GitHub 收藏源已移除（OAuth Device Flow、Stars/Repos/Forks/Gists 导入、GitHub 自动导入一并下线；自更新检查仍走 GitHub Releases）。

> 自 v3.14.28 起，书签 Tab 新增「🧹 整理书签」（需 Chrome 扩展模式）：重复去重 + 失效链接检测 + AI 归类散落书签，全程**零删除**（仅移动到「LD-Notion 整理/」文件夹）+ 自动备份 + 预览确认 + 可撤销。

> 自 v3.14.25 起，「立即导入」按钮（Linux.do / 书签）在配置缺失或认证失败时会**就地红显真实原因与行动指引**，不再绿显「完成 0 条」静默吞错。
>
> 自 v3.15.0 起，RSS 源已移除（导入器/适配器/配置键删除，存量同步状态自动剪枝；历史 RSS 导出账本保留，防重复导出）。

## 最小使用闭环

```mermaid
sequenceDiagram
  participant User as 用户
  participant Panel as LD-Notion 面板
  participant Source as 内容来源
  participant Notion as Notion API

  User->>Panel: 填写授权并选择目标
  Panel->>Notion: 验证 Integration / OAuth token
  User->>Panel: 加载收藏或网页内容
  Panel->>Source: 拉取来源数据
  Source-->>Panel: 返回帖子 / 书签 / 页面信息
  User->>Panel: 勾选并开始导出
  Panel->>Notion: 创建数据库条目或页面块
  Notion-->>Panel: 返回写入结果
  Panel-->>User: 展示进度与报告
```

## 常用入口

- Linux.do：打开收藏页或任意已登录的 Linux.do 页面，使用侧边面板导出收藏。
- Notion：右下角浮动 AI 图标用于对话式管理工作区。
- 通用网页：Chrome 扩展版通过 `activeTab` + `scripting` 按需注入提供剪藏，不再全网常驻注入；油猴脚本仅在显式 `@match` 站点注入（见下方列表）。

## 显式匹配站点（油猴 `@match` & 扩展 `content_scripts.matches`）

脚本与 Chrome 扩展均仅在以下显式站点自动注入（已移除任意网页 catch-all）：

- `https://linux.do/*`、`https://*.linux.do/*`
- `https://www.notion.so/*`、`https://notion.so/*`、`https://*.notion.so/*`
- `https://smith-106.github.io/LD-Notion/*`（Notion OAuth 共享回调页）
- `https://www.zhihu.com/*`、`https://zhuanlan.zhihu.com/*`

自 v3.19.0 起，Chrome 扩展的 `content_scripts.matches` 已与油猴 `@match` 对齐收窄（并保留搜索引擎/邮箱/本地地址 `exclude_matches`）；通用网页剪藏改为按需通过 `activeTab` + `scripting` 注入，自定义 HTTPS AI 代理通过 `optional_host_permissions`（`https://*/*`）运行期按需申请授权。需要在未列出站点使用油猴剪藏时，请在 Tampermonkey 中为该站点添加用户 `@match`。

## 下一步

- 安装细节见 [安装方式](/guide/install)。
- 授权和数据库设置见 [Notion 配置](/guide/notion)。
- 能力全景见 [功能地图](/features/)。
