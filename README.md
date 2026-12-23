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

Use Node.js **20 or later**. From the repository root, build the CLI and try the bundled examples.

```sh
npm ci
npm run build
node dist/bin.js --help                                         # copy-paste examples & flags
node dist/bin.js scan demo                                      # read-only audit + next steps
node dist/bin.js scan demo --report demo-report.html --markdown demo-report.md --apca
node dist/bin.js scan demo --json
node dist/bin.js fix demo/icons
```

Open `demo-report.html` for side-by-side previews or `demo-report.md` for the findings table. The demo includes deliberate failures. The installed command is `svg-theme-audit` (`-V` / `--version` prints the package version).

### GitHub Actions

After building, point the scan at your project. This Bash step appends to the current step summary, even when contrast errors fail the step.

```yaml
- name: Check theme contrast
  shell: bash
  run: node dist/bin.js scan ./src --ci --markdown "$GITHUB_STEP_SUMMARY" --sarif audit.sarif --apca
- name: Upload SARIF
  if: always()
  uses: github/codeql-action/upload-sarif@v3
  with:
    sarif_file: audit.sarif
```

- `--ci` exits with `1` for contrast errors. Warnings and allowlisted `info` findings exit with `0`. Usage and I/O errors exit with `2`.
- `--sarif audit.sarif` writes SARIF 2.1.0 JSON with relative POSIX paths for GitHub Code Scanning. Existing files are refused unless you pass `--force`.
- `--allow-color "#0057ff"` (repeatable) downgrades explicitly approved brand colors from errors to `info` (`allowed-color`) using normalized color comparison.
- `--markdown audit.md` writes a local report with counts, affected themes, token pairs and SVG paths. Each SVG finding uses its lowest WCAG ratio for that theme. Add `--json` for machine-readable stdout.
- `--apca` adds a signed [APCA Lc](https://github.com/Myndex/apca-w3) hint to HTML, Markdown and JSON (`apcaLc`). Positive values indicate dark on light, negative values indicate light on dark. Only unrounded WCAG 2.1 ratios determine pass/fail.

### Apply and undo

`fix` previews eligible standalone icons by default. Use `--mode currentColor` (default) for inline SVGs, or **`--mode media-query`** (v0.3.0) for SVGs loaded via `<img src="icon.svg">` / GitHub READMEs where `currentColor` cannot inherit parent CSS color. Both preserve `fill="none"` and `stroke="none"`.

```sh
node dist/bin.js fix demo/icons --apply --backup-dir .svg-theme-audit-backups
node dist/bin.js fix demo/icons --mode media-query --dark-color "#f3f4f6" --apply --backup-dir .svg-theme-audit-mq
node dist/bin.js rollback demo/icons --backup-dir .svg-theme-audit-mq
```

Use the same source and backup paths for both commands. Omitting `--backup-dir` on both uses `<dir>/.svg-theme-audit-backups`. Choose a fresh directory per batch. Rollback keeps the backups, checks the entire batch before writing and refuses changed files, links or unsafe paths. It requires the `manifest.json` created by v0.2.0. Keep older backups for manual recovery.

### What it checks

- **CSS theme tokens** resolve chained `var()` fallbacks in global, light and dark scopes, including `prefers-color-scheme`. Colors include hex, RGB, space-separated `hsl()` / `hsla()` and [`oklch()`](https://www.w3.org/TR/css-color-4/#specifying-oklab-oklch). OKLCH channels are clipped to sRGB and alpha is composited before measuring contrast.
- **WCAG 2.1** uses 4.5:1 for normal text and 3:1 for UI elements. The HTML report also marks AAA text at 7:1.
- **SVG visibility** measures paints against both themes for standalone SVGs and inline SVGs in HTML, TSX, JSX and Vue. The offline HTML report previews each icon and token pair.

### Limits

- Static CSS parsing does not execute JS-in-CSS runtime themes or Tailwind utility combinations inside class names.
- `fix` skips inline SVGs, suspected brand assets, multi-color artwork and gradients.

## 中文说明

请使用 **Node.js 20 或更高版本**，在仓库根目录运行以下命令。示例中有刻意保留的低对比度问题。

```sh
npm ci
npm run build
node dist/bin.js --help                         # 常用示例与参数说明（-V 查看版本）
node dist/bin.js scan demo                      # 只读审计并给出下一步命令
node dist/bin.js scan demo --report demo-report.html --markdown demo-report.md --apca
node dist/bin.js scan demo --json
node dist/bin.js fix demo/icons                 # 默认预演，不改文件
```

- **CSS 变量对比度**支持 `var()` 链式解析、空格分隔的 `hsl()` / `hsla()` 和 `oklch()`。先将颜色限制在 sRGB 色域内并合成透明度，再按 WCAG 2.1 判断是否通过。
- **SVG 隐形检测**覆盖独立 SVG 和 HTML、TSX、JSX、Vue 中的内联 SVG。打开 HTML 离线预览浅色与深色效果，或查看 Markdown 中的问题明细与统计。
- **可选提示**使用 `--apca` 在 JSON、Markdown 和 HTML 中显示 APCA Lc。正值表示浅底深色，负值表示深底浅色。该值不影响通过条件。
- **持续集成**可在 GitHub Actions 的 Bash 步骤中运行 `node dist/bin.js scan ./src --ci --markdown "$GITHUB_STEP_SUMMARY" --sarif audit.sarif`（可配合 `upload-sarif` 显示代码扫描标注）。用可重复的 `--allow-color "#0057ff"` 放行已批准的品牌色（降为 `info`，不触发 CI 报错）。无错误时为 `0`，对比度错误为 `1`，用法或读写错误为 `2`。

### 修复与回滚

```sh
node dist/bin.js fix demo/icons --apply --backup-dir .svg-theme-audit-backups
node dist/bin.js fix demo/icons --mode media-query --dark-color "#f3f4f6" --apply --backup-dir .svg-theme-audit-mq
node dist/bin.js rollback demo/icons --backup-dir .svg-theme-audit-mq
```

`fix --apply` 默认将符合条件的独立单色 SVG 改为 `currentColor`（适合内联 SVG）；若图标通过 `<img src="icon.svg">` 或 GitHub README 引入，请改用 `--mode media-query`（v0.3.0，注入作用域 `<style>@media (prefers-color-scheme: dark)</style>` 并保留 `none`）。两条命令都省略 `--backup-dir` 时，默认使用源目录内的 `.svg-theme-audit-backups`。每批使用新的备份目录。回滚会保留备份，写入前会核对整批清单、路径和文件内容。若文件有后续编辑，回滚会停止。旧版备份缺少 `manifest.json`，需手动恢复。

## Development / 测试

```sh
npx tsc --noEmit
npm test
npm run build
```

[MIT](LICENSE) © Fcp888
