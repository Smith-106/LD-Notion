# Deployment

本项目文档站使用 VitePress 构建，并通过 GitHub Pages 项目站点部署。

## GitHub Pages 项目站点

当前站点是项目站点，而不是用户 / 组织站点：

| Type | URL format | Limit |
| --- | --- | --- |
| 用户 / 组织站点 | `https://用户名.github.io/` | 每个账号或组织通常 1 个 |
| 项目站点 | `https://用户名.github.io/仓库名/` | 每个仓库可以 1 个 |

LD-Notion 的文档站地址：

```text
https://smith-106.github.io/LD-Notion/
```

## VitePress base

因为这是项目站点，资源路径需要带仓库名前缀：

```ts
export default defineConfig({
  base: '/LD-Notion/'
})
```

如果 `base` 配错，常见现象是首页能打开但 CSS、JS 或内部链接 404。

## Deploy Docs workflow

部署流程：

```mermaid
flowchart TD
  Push[Push to main] --> Action[Deploy Docs workflow]
  Action --> Install[npm ci]
  Install --> Build[npm run docs:build]
  Build --> Artifact[upload-pages-artifact]
  Artifact --> Deploy[deploy-pages]
  Deploy --> Site[GitHub Pages project site]
```

## Verification workflows

- `.github/workflows/verify.yml`
  - 触发：`pull_request`、推送到 `main`
  - 作用：
    1. `npm ci` 与 `npx playwright install --with-deps chromium`
    2. `npm audit --audit-level=high`（高危及以上依赖漏洞清零）
    3. `node scripts/verify-contrast-tokens.js`（WCAG 2.2 AA 对比度、零原始色值、零硬编码 `z-index`、`forced-colors` 校验）
    4. 反向校验 `scripts/verify-build.js --negative-check`（确认 `src/sync/` 编译期剪枝护栏有效）
    5. `npm run verify:delivery`（含 `verify:baseline` + `ARCH-01~ARCH-10` + 构建与扩展表面验证）
    6. `npm run verify:e2e`（Playwright 无头 Chromium 双形态 E2E）
    7. `node scripts/perf-baseline.js`（10k 账本查询与淘汰 `<50ms` 性能基准）
    8. `node scripts/verify-release-integrity.js --out SHA256SUMS.txt && --verify SHA256SUMS.txt`（6 端版本一致 + 产物 SHA-256 校验）
    9. `npm run docs:build`
- `.github/workflows/build-extension-release.yml`
  - 触发：`release.published`、手动 `workflow_dispatch`
  - 作用：校验 tag 格式 → 跑完整 `npm run verify:delivery` → 生成并复验 `SHA256SUMS.txt` → 打包 `LD-Notion-chrome-extension-full-<tag>.zip` → 通过独立 `contents: write` Job 上传扩展 ZIP、单文件 `LinuxDo-Bookmarks-to-Notion.user.js` 与 `SHA256SUMS.txt` 至 GitHub Release。

> `SHA256SUMS.txt` 位于 `.gitignore`，仅在本地完整性复验与 CI/Release 流水线中动态生成，并作为 GitHub Release 资产发布，不纳入 Git 源码跟踪。

## Local commands

```bash
npm --prefix LD-Notion run docs:dev
```

```bash
npm --prefix LD-Notion run docs:build
```

```bash
npm --prefix LD-Notion run docs:preview
```

```bash
npm --prefix LD-Notion run verify:delivery
```

## Generated output

VitePress 构建产物位于：

```text
LD-Notion/docs/.vitepress/dist
```

该目录是构建产物，不应提交到仓库。

## Contract

- GitHub Pages MUST use workflow deployment mode。
- VitePress `base` MUST remain `/LD-Notion/` for project site deployment。
- `docs/.vitepress/dist/` MUST stay ignored。
- Pull requests and pushes to `main` SHOULD pass `verify:delivery` before they are considered releasable。
- Deployment changes SHOULD be verified by checking the live homepage after Actions completes。
