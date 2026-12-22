# svg-theme-audit

[![CI](https://github.com/Fcp888/svg-theme-audit/actions/workflows/ci.yml/badge.svg)](https://github.com/Fcp888/svg-theme-audit/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)](LICENSE)
[![Node 20+](https://img.shields.io/badge/node-20%2B-blue.svg)](#quick-start)

**Catch dark-mode-invisible SVG icons and broken light/dark CSS variable contrast pairs before shipping.** Generates a standalone offline Light/Dark HTML visual matrix report and safely converts eligible monochrome SVGs to `currentColor`.

**上线前一键扫出「深色模式下隐形的黑图标」与失效的浅/深色 CSS 变量对比度配对。** 生成零依赖、离线可开的浅/深色并排可视化 HTML 矩阵报告，并支持把符合条件的单色 SVG 安全改为 `currentColor`。

[English](#english) · [中文说明](#中文说明) · [MIT](LICENSE)

![svg-theme-audit side-by-side light and dark HTML contrast matrix](docs/report.png)

## English

### Quick start

```sh
npm ci
npm run build
node dist/cli.js scan demo --report demo-report.html
node dist/cli.js scan ./src --json --ci
node dist/cli.js fix ./src/icons                 # dry-run preview (default)
node dist/cli.js fix ./src/icons --apply --backup-dir .svg-backup
```

### What it checks

- **CSS theme tokens (`src/lib/cssTokens.ts`)**: Parses light (`:root`, `html`, `[data-theme="light"]`, `.light`) and dark (`[data-theme="dark"]`, `.dark`, `@media (prefers-color-scheme: dark)`) scopes, resolves chained `var(--x, fallback)` with circular-reference protection, composites translucent `rgba`/`hsla`/`#rrggbbaa` colors, and computes exact **WCAG 2.1 contrast ratios** (4.5:1 normal text, 3.0:1 UI/large text, 7.0:1 AAA).
- **SVG visibility (`src/lib/svgAudit.ts`)**: Scans standalone `.svg` files and inline `<svg>` in `.html`/`.tsx`/`.jsx`/`.vue`. Classifies `monochrome-dark`, `monochrome-light`, `multi-color`, and `theme-aware` (`currentColor`, `var(--...)`, `prefers-color-scheme`), measuring contrast against your light and dark surface tokens.
- **Safe `--fix`**: Rewrites only standalone single-color SVGs without gradients, images, or masks to `currentColor`, preserving `fill="none"`/`stroke="none"`. Dry-run is the default; `--apply` writes changes with optional `--backup-dir`.
- **Self-contained HTML report (`src/lib/report.ts`)**: Side-by-side Light vs Dark preview cards for every token pair and SVG icon with AA/FAIL badges and XSS-safe escaping.

### Limits

- Static CSS parsing does not execute JS-in-CSS runtime themes or Tailwind utility combinations inside class names.
- Multi-color brand logos, illustrations, and gradient icons are intentionally never rewritten by `--fix`.
- Inline `<svg>` inside `.tsx`/`.jsx`/`.vue` is audited in `scan` mode; automatic rewrites target standalone `.svg` files only.

## 中文说明

```sh
npm ci
npm run build
node dist/cli.js scan demo --report demo-report.html
node dist/cli.js scan ./src --ci
node dist/cli.js fix ./src/icons                 # 默认预演，不改文件
node dist/cli.js fix ./src/icons --apply --backup-dir .svg-backup
```

- **CSS 变量对比度**：解析浅色/深色作用域中的自定义属性，支持 `var()` 链式解析与循环引用保护、半透明颜色叠加合成，并按 WCAG 2.1 精确计算对比度（4.5:1 / 3.0:1 / 7.0:1）。
- **SVG 隐形检测**：同时扫描独立 `.svg` 文件与 `.html`/`.tsx`/`.jsx`/`.vue` 中的内联 `<svg>`，区分深色单色、浅色单色、多色品牌图标及已适配主题图标（`currentColor` / `var()`）。
- **安全修复**：仅将不含渐变/图片/遮罩的独立单色 SVG 改为 `currentColor`，保留 `none` 填充与描边；默认预演，加 `--apply` 才会落盘，建议配合 `--backup-dir` 留备份。
- **离线 HTML 矩阵报告**：零外链单文件报告，浅色/深色底并排展示每枚图标与每组变量配对的实测对比度与通过/失败徽章。

## Development / 测试

```sh
npx tsc --noEmit
npm test
npm run build
```

84/84 unit and integration tests pass (`tests/cssTokens.test.ts`, `tests/svgAudit.test.ts`, `tests/project.test.ts`).

[MIT](LICENSE) © Fcp888
