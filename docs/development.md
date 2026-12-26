# 开发与验证

LD-Notion 的交付目标包括用户脚本和独立扩展，因此验证要同时覆盖脚本语法、核心单测、UI 静态检查、扩展构建和手工回归。

## 常用命令

```bash
npm test
```

运行核心 Node 测试（140 个测试文件、2101 个用例，另有 legacy 三件套，覆盖 SyncStateV2、DedupStore、CorruptQuarantine/SchemaRegistry/StorageBackup、MV3 对等性、4 源业务同步与分片写、AI 安全闭环与 ReAct 熔断、WCAG 2.2 AA 与无障碍交互、M6 清理守卫等模块；RSS 源已于 v3.15.0 移除，GitHub 收藏源已于 v3.17.0 移除）。

```bash
npm run verify:baseline
```

执行测试、用户脚本语法检查、UI 静态校验与架构边界静态护栏（`npm run verify:arch`，覆盖 `ARCH-01~ARCH-10`）。

```bash
npm run verify:extension:bounded
```

使用收敛权限 profile 做扩展构建 smoke。

```bash
npm run build:extension
```

生成默认发布形态的 `chrome-extension-full/`。

```bash
npm run verify:delivery
```

串行执行 `verify:baseline`、`verify:build`、`build:extension`、`verify:extension:bounded`、`verify:bridge-extension`、`verify:extension:surfaces` 与 `verify:equivalence`。

```bash
npm run verify:e2e
```

执行 Playwright 无头 Chromium 双形态 E2E 门禁（覆盖 userscript `forced-colors` / 焦点陷阱 / OAuth 回调 / 4 源对账 / 50x 零泄漏，以及真实加载 `chrome-extension-full/` MV3 扩展）。首次运行前需安装 Chromium：`npx playwright install chromium`。

```bash
node scripts/verify-contrast-tokens.js
node scripts/perf-baseline.js
node scripts/verify-release-integrity.js --out SHA256SUMS.txt
node scripts/verify-release-integrity.js --verify SHA256SUMS.txt
```

依次校验 WCAG 2.2 AA 对比度与令牌卫生、10,000 条导出账本 `<50ms` 性能基准，以及 6 端版本号一致性与发布产物 `SHA256SUMS.txt` 完整性。

```bash
node -e "const r=require('child_process').spawnSync(process.execPath,['scripts/verify-build.js','--negative-check'],{stdio:'inherit'}); if(r.status===0) process.exit(1);"
```

反向校验 `src/sync/` 编译期剪枝负向探针（预期退出码非零；若为 0 说明剪枝门禁失效）。

## 文档站命令

```bash
npm run docs:dev
```

本地启动文档站开发服务。

```bash
npm run docs:build
```

构建静态文档站。

```bash
npm run docs:preview
```

预览构建产物。

## 验证梯度

```mermaid
flowchart TD
  Change[代码变更] --> Unit[npm test]
  Unit --> Syntax[node --check 用户脚本]
  Syntax --> UIStatic[validate-userscript-ui]
  UIStatic --> ExtSmoke[bounded 扩展 smoke]
  ExtSmoke --> Build[默认扩展构建]
  Build --> Manual[UI 手工回归]
  Manual --> Release[发布]
```

## 手工回归

UI 大改后参考 `docs/ui-regression-checklist.md`，覆盖：

- Linux.do 收藏页 UI 面板。
- Notion 浮动 AI 面板。
- 通用网页剪藏导出面板。
- `chrome-extension-full` 独立扩展形态。

## 构建 seam

独立扩展不是手写维护一份完整副本，而是从用户脚本主体和构建 seam 生成。这样能减少双份逻辑漂移，但要求：

- 用户脚本中的构建锚点保持稳定。
- `BookmarkBridge`、GM shim、content script、popup、background、manifest 的生成契约保持可验证。
- 源码形状发生变化时，优先让构建脚本 fail fast，而不是生成不完整扩展。
