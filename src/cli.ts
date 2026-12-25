import { parseArgs } from 'node:util';
import { existsSync, lstatSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fix, rollback, scan, reportHtml, reportMarkdown, reportSarif, type Audit } from './index.js';
import { normCase } from './lib/project.js';
import { markdownHeading, pkgVersion } from './lib/report.js';
import { assertFixMode } from './lib/svgAudit.js';

const usage=`svg-theme-audit v${pkgVersion} — Catch dark-mode-invisible SVGs and low-contrast CSS tokens.

Usage:
  svg-theme-audit scan <dir> [options]
  svg-theme-audit fix <dir> [--dry-run | --apply] [--mode currentColor|media-query]
                            [--dark-color HEX] [--backup-dir DIR]
  svg-theme-audit rollback <dir> [--backup-dir DIR]
  svg-theme-audit -V, --version | -h, --help

Scan options:
  --report PATH        Write an offline Light/Dark side-by-side HTML report (.html/.htm)
  --markdown PATH      Write Markdown summary (appends to GITHUB_STEP_SUMMARY)
  --sarif PATH         Write SARIF 2.1.0 JSON for code scanning (--force to overwrite)
  --json               Print machine-readable JSON only to stdout
  --ci                 Exit with 1 when contrast errors are found
  --apca               Include informational APCA Lc values (does not affect pass/fail)
  --allow-color COLOR  Downgrade an approved color from error to info (repeatable)
  --light-bg COLOR     Override light-mode canvas background color
  --dark-bg COLOR      Override dark-mode canvas background color

Examples:
  svg-theme-audit scan ./src
    Read-only audit of CSS theme tokens and SVGs in ./src

  svg-theme-audit scan ./src --report audit.html --apca
    Generate an offline side-by-side Light/Dark HTML visual report

  svg-theme-audit fix ./src/icons
    Preview safe monochrome SVG fixes (dry-run by default, edits nothing)

  svg-theme-audit fix ./src/icons --apply --backup-dir .svg-theme-audit-backups
    Apply fixes with backup (add --mode media-query for <img> / README SVGs)

  svg-theme-audit scan ./src --ci --sarif audit.sarif
    Fail CI on contrast errors and export SARIF 2.1.0 for code scanning

Notes:
  Undo a fix batch with matching paths: svg-theme-audit rollback <dir> --backup-dir <backup>
  Fix defaults to <dir>/.svg-theme-audit-backups when --backup-dir is omitted.
  Exit codes: 0 success · 1 CI contrast errors · 2 usage or I/O error`;

const fsErrors: Record<string, (target: string) => string> = {
  ENOENT: target => `Path not found: ${target}. Check the path and make sure parent folders exist.`,
  ENOTDIR: target => `Expected a directory, got a file: ${target}. Pass its parent folder instead.`,
  EISDIR: target => `Expected a file, got a directory: ${target}. Pass a file path instead.`,
  EACCES: target => `Permission denied: ${target}. Check read/write permissions and try again.`,
  EPERM: target => `Permission denied: ${target}. Check read/write permissions and try again.`,
  ENOSPC: target => `Not enough disk space while accessing: ${target}.`,
  EROFS: target => `Read-only filesystem: cannot write ${target}.`,
};

export function formatCliError(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  const code = (error as NodeJS.ErrnoException).code;
  const errPath = (error as { path?: string }).path;
  if (code === 'ERR_PARSE_ARGS_UNKNOWN_OPTION') {
    const clean = error.message.split('. To specify')[0].replace(/\.?$/, '.');
    return `${clean} Run "svg-theme-audit --help" to see valid flags.`;
  }
  if (code === 'ERR_PARSE_ARGS_INVALID_OPTION_VALUE' || code === 'ERR_PARSE_ARGS_UNEXPECTED_POSITIONAL')
    return `${error.message.replace(/\.?$/, '.')} Run "svg-theme-audit --help" for usage and examples.`;
  if (code && code in fsErrors)
    return fsErrors[code](errPath ?? 'target path');
  return error.message;
}

function quoteArg(value: string) {
  return /[\s"'`]/.test(value) ? `"${value.replaceAll('"', '\\"')}"` : value;
}

function plural(n: number, singular: string, suffix = 's') {
  return `${n} ${singular}${n === 1 ? '' : suffix}`;
}

function printScanGuidance(dir: string, audit: Audit, opts: { report?: string; markdown?: string; sarif?: string }) {
  const s = audit.summary;
  const qDir = quoteArg(dir);
  if (opts.report) console.log('Report saved to', opts.report);
  if (opts.markdown) console.log('Markdown saved to', opts.markdown);
  if (opts.sarif) console.log('SARIF saved to', opts.sarif);
  if (s.svgs === 0 && s.pairs === 0) {
    console.log(`No SVGs or CSS theme tokens found in ${dir}. Pass a folder containing .svg, .css, .scss, .html, .jsx, .tsx, or .vue files.`);
    return;
  }
  const darkFailPaths = new Set(audit.issues.filter(i => i.code === 'svg-contrast' && i.mode === 'dark').map(i => i.target));
  const lightFailCount = new Set(audit.issues.filter(i => i.code === 'svg-contrast' && i.mode === 'light').map(i => i.target)).size;
  const unverified = audit.svgs.filter(svg => !darkFailPaths.has(svg.path) &&
    (svg.classification === 'unknown' || audit.issues.some(i => i.code === 'unresolved-paint' && i.mode === 'dark' && i.target.startsWith(svg.path + ' ')))).length;
  const darkPass = Math.max(0, s.svgs - darkFailPaths.size - unverified);
  if (s.svgs > 0) {
    const parts = [`${darkFailPaths.size} failing`, `${darkPass} passing`];
    if (unverified) parts.push(`${unverified} unverified`);
    const lightNote = lightFailCount ? ` | Light mode: ${lightFailCount} failing` : '';
    console.log(`Dark mode SVGs: ${parts.join(' · ')}${lightNote}`);
  }
  if (!s.errors && !s.warnings) {
    console.log('All checked SVGs and CSS token pairs pass WCAG contrast thresholds.');
  }
  const steps: string[] = [];
  if (!opts.report)
    steps.push(`  Preview HTML side-by-side:  svg-theme-audit scan ${qDir} --report audit.html --apca`);
  else
    steps.push(`  Open visual preview:        ${opts.report}`);
  if (s.fixable > 0) {
    steps.push(`  Preview safe auto-fix:      svg-theme-audit fix ${qDir}`);
    steps.push(`  Apply fixes with backup:    svg-theme-audit fix ${qDir} --apply`);
    steps.push(`    (Using <img> or README SVGs? Add --mode media-query)`);
  }
  if (steps.length) console.log(`Next steps:\n${steps.join('\n')}`);
}

function writeMarkdown(path: string, content: string) {
  const summary = process.env.GITHUB_STEP_SUMMARY;
  const append = summary && normCase(resolve(path)) === normCase(resolve(summary));
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (stat && (!stat.isFile() || stat.nlink !== 1 ||
    (!append && stat.size && !readFileSync(path, 'utf8').startsWith(markdownHeading + '\n'))))
    throw new Error('Refusing to overwrite an unrelated file: ' + path);
  writeFileSync(path, append && stat?.size ? '\n\n' + content : content, { flag: !stat ? 'wx' : append ? 'a' : 'w' });
}

export function run(argv: string[]) {
  const [command, ...args] = argv;
  if (command === '--help' || command === '-h') { console.log(usage); return 0; }
  if (command === '--version' || command === '-V') { console.log(pkgVersion); return 0; }
  if (!command)
    throw new Error('Missing command. Use "scan", "fix", or "rollback". Run "svg-theme-audit --help" for examples.');
  if (command !== 'scan' && command !== 'fix' && command !== 'rollback')
    throw new Error(`Unknown command "${command}". Use "scan", "fix", or "rollback". Run "svg-theme-audit --help" for examples.`);
  const flag = { type: 'boolean' } as const, value = { type: 'string' } as const;
  const help = { ...flag, short: 'h' };
  function directory(positionals: string[]) {
    if (!positionals.length || !positionals[0])
      throw new Error(`Missing target directory for "${command}". Example: svg-theme-audit ${command} ./src`);
    if (positionals.length > 1)
      throw new Error(`Expected a single target directory for "${command}", got ${positionals.length}. Quote paths containing spaces.`);
    return positionals[0];
  }
  if (command === 'rollback') {
    const { values, positionals } = parseArgs({ args, options: { help, 'backup-dir': value }, allowPositionals: true });
    if (values.help) { console.log(usage); return 0; }
    const result = rollback(directory(positionals), { backupDir: values['backup-dir'] });
    for (const path of result.paths) console.log('Restored', path);
    console.log(`Restored ${plural(result.paths.length, 'SVG')}`);
    return 0;
  }
  if (command === 'fix') {
    const { values, positionals } = parseArgs({
      args,
      options: { help, apply: flag, 'dry-run': flag, 'backup-dir': value, mode: value, 'dark-color': value },
      allowPositionals: true,
    });
    if (values.help) { console.log(usage); return 0; }
    const dir = directory(positionals);
    if (values.apply && values['dry-run']) throw new Error('Choose either --apply or --dry-run');
    const mode = assertFixMode(values.mode);
    const result = fix(dir, { apply: values.apply, backupDir: values['backup-dir'], mode, darkColor: values['dark-color'] });
    for (const path of result.paths) console.log(result.apply ? 'Updated' : 'Would update', path);
    const shownSkipped = result.skipped.slice(0, 10);
    for (const item of shownSkipped) console.log(`Skipped ${item.path} (${item.reason})`);
    if (result.skipped.length > shownSkipped.length)
      console.log(`... and ${result.skipped.length - shownSkipped.length} more skipped`);
    console.log(`${result.apply ? 'Applied' : 'Dry run'} (${result.mode}) · ${result.paths.length} eligible · ${result.skipped.length} skipped`);
    if (result.paths.length) {
      console.log(result.apply ? 'Backup location' : 'Planned backup location', result.backup);
      const qDir = quoteArg(dir);
      const modeArgs = [
        ...(result.mode === 'media-query' ? ['--mode media-query'] : []),
        ...(result.mode === 'media-query' && values['dark-color'] ? [`--dark-color ${quoteArg(values['dark-color'])}`] : []),
        ...(values['backup-dir'] ? [`--backup-dir ${quoteArg(values['backup-dir'])}`] : []),
      ];
      const suffix = modeArgs.length ? ' ' + modeArgs.join(' ') : '';
      if (!result.apply) console.log(`Next: apply these changes with: svg-theme-audit fix ${qDir} --apply${suffix}`);
      else console.log(`Undo: svg-theme-audit rollback ${qDir}${values['backup-dir'] ? ` --backup-dir ${quoteArg(values['backup-dir'])}` : ''}`);
    }
    return 0;
  }
  const { values, positionals } = parseArgs({
    args,
    options: {
      help, json: flag, report: value, markdown: value, sarif: value, force: flag,
      apca: flag, ci: flag, 'light-bg': value, 'dark-bg': value,
      'allow-color': { type: 'string', multiple: true },
    },
    allowPositionals: true,
  });
  if (values.help) { console.log(usage); return 0; }
  if (values.force && values.sarif === undefined) throw new Error('--force requires --sarif');
  const dir = directory(positionals);
  const audit = scan(dir, {
    lightBg: values['light-bg'], darkBg: values['dark-bg'], apca: values.apca, allowColors: values['allow-color'],
  });
  if (values.markdown !== undefined) writeMarkdown(values.markdown, reportMarkdown(audit));
  if (values.sarif !== undefined) {
    const path = values.sarif;
    const stat = lstatSync(path, { throwIfNoEntry: false });
    if (stat && (!values.force || !stat.isFile() || stat.nlink !== 1))
      throw new Error('Refusing to overwrite existing SARIF path: ' + path);
    writeFileSync(path, reportSarif(audit), { flag: stat ? 'w' : 'wx' });
  }
  if (values.report !== undefined) {
    const path = values.report;
    if (!/\.html?$/i.test(path)) throw new Error('Use an .html or .htm report path');
    if (existsSync(path)) {
      const stat = lstatSync(path);
      if (!stat.isFile() || stat.nlink !== 1 || !readFileSync(path, 'utf8').includes('<title>Theme contrast · svg-theme-audit</title>'))
        throw new Error('Refusing to overwrite an unrelated file: ' + path);
      writeFileSync(path, reportHtml(audit));
    } else writeFileSync(path, reportHtml(audit), { flag: 'wx' });
  }
  if (values.json) console.log(JSON.stringify(audit, (key, v) => key === 'markup' ? undefined : v, 2));
  else {
    for (const issue of audit.issues)
      console.log([issue.severity, issue.code, issue.mode, issue.target, issue.ratio?.toFixed(2)].filter(Boolean).join('  '));
    const s = audit.summary;
    const infoPart = s.infos ? ` · ${s.infos} info` : '';
    console.log(`${plural(s.svgs, 'SVG')} · ${plural(s.pairs, 'token pair')} · ${plural(s.errors, 'error')} · ${plural(s.warnings, 'warning')}${infoPart} · ${s.fixable} fixable`);
    printScanGuidance(dir, audit, { report: values.report, markdown: values.markdown, sarif: values.sarif });
  }
  return values.ci && audit.summary.errors ? 1 : 0;
}
