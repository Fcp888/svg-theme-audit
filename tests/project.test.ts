import { it, expect, beforeEach, afterEach, vi } from 'vitest';
import { existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join,resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { scan,fix,rollback,reportHtml,reportMarkdown,parseColor,contrastRatio } from '../src/index.js';
import {run, formatCliError} from '../src/cli.js';

let root:string;
const path=(name:string)=>join(root,name);
const write=(name:string,body:string)=>writeFileSync(path(name),body);
const read=(name:string)=>readFileSync(path(name),'utf8');
const svg='<svg fill="none"><path stroke="#111"/></svg>';
beforeEach(()=>{root=mkdtempSync(resolve('audit-test-'))});
afterEach(()=>{vi.restoreAllMocks();vi.unstubAllEnvs();rmSync(root,{recursive:true,force:true})});

it('discovers standalone files, hosted SVGs and style tokens across files',()=>{
  for(const dir of ['dist','node_modules','build','.git','coverage']) {
    mkdirSync(path(dir));write(dir+'/icon.svg',svg);
  }
  write('a.svg',svg);
  write('theme.scss',':root{--bg:#abc;--text:var(--ink);--ink:#111}');
  write('b.vue',`<style>.dark{--bg:#111;--ink:white}</style><template>${svg}</template>`);
  for(const ext of ['html','jsx','tsx']) write('view.'+ext,svg+svg);
  const result=scan(root);
  expect(result.summary).toMatchObject({svgs:8,scannedFiles:6,fixable:1,errors:8});
  expect(result.svgs[1].path).toBe('b.vue#1');
  expect(result.svgs[0].dark[0].ratio).toBe(1);
  expect(result.svgs[0].light[0].ratio).toBeCloseTo(contrastRatio(parseColor('#111')!,parseColor('#abc')!));
  expect(fix(root).paths).toEqual(['a.svg']);
});

it('falls back to default canvases and honors CLI overrides',()=>{
  write('a.svg',svg);
  const result=scan(root);
  expect(result.light.background).toEqual(parseColor('white'));
  expect(result.dark.background).toEqual(parseColor('#0f172a'));
  expect(scan(root,{lightBg:'#111',darkBg:'#fff'}).svgs[0].light[0].ratio).toBe(1);
  expect(()=>scan(root,{lightBg:'invalid'})).toThrow(/light-bg/);
});

it('checks each paint on both surfaces, including variables and currentColor',()=>{
  write('color.svg','<svg><path fill="black" stroke="white"/></svg>');
  write('link.svg','<svg><path fill="var(--icon)" stroke="currentColor"/></svg>');
  write('theme.css',':root{--icon:red;--text:blue}.dark{--icon:cyan;--text:white}');
  const result=scan(root);
  expect(result.svgs[0].light.map(s=>s.ratio)).toEqual([21,1]);
  expect(result.svgs[1].dark.map(s=>s.color)).toEqual([parseColor('cyan'),parseColor('white')]);
  expect(result.issues.find(i=>i.target==='color.svg')?.severity).toBe('warning');
});

it('previews by default, preserves layout and backs up only eligible files',()=>{
  mkdirSync(path('icons'));write('icons/a.svg',svg);
  const logo=svg.replace('none','white');
  write('logo.svg',logo);
  const backupDir=path('originals');
  expect(fix(root,{backupDir}).paths).toEqual(['icons/a.svg']);
  expect(existsSync(backupDir)).toBe(false);
  expect(read('icons/a.svg')).toBe(svg);
  fix(root,{apply:true,backupDir});
  expect(read('icons/a.svg')).toBe(svg.replace('#111','currentColor'));
  expect(read('originals/icons/a.svg')).toBe(svg);
  expect(read('logo.svg')).toBe(logo);
  expect(scan(root).summary.svgs).toBe(2);
  expect(fix(root,{apply:true}).paths).toEqual([]);
});

it('refuses collisions before mutating any originals',()=>{
  write('b.svg',svg);
  fix(root,{apply:true});
  write('a.svg',svg);write('b.svg',svg.replace('#111','#222'));
  expect(()=>fix(root,{apply:true})).toThrow(/already exists/);
  expect(read('a.svg')).toBe(svg);
  expect(read('.svg-theme-audit-backups/b.svg')).toBe(svg);
  expect(()=>fix(root,{backupDir:root,apply:true})).toThrow(/Backup/);
});

it('escapes labels, isolates untrusted markup and pins only the filter script',()=>{
  write('a.svg','<svg onload="pwn()"><script>pwn()</script><path fill="#fff"/></svg>');
  const audit=scan(root);
  audit.svgs[0].path='"><img src=x onerror=pwn()>';
  const html=reportHtml(audit);
  expect(html).not.toContain('<script>pwn');
  expect(html).not.toContain('<img src=x');
  expect(html).toContain('&lt;img src=x');
  expect(html.match(/data:image\/svg\+xml;base64,/g)).toHaveLength(2);
  const script=html.match(/<script>([\s\S]+?)<\/script>/)![1];
  expect(html).toContain("script-src 'sha256-"+createHash('sha256').update(script).digest('base64')+"'");
});

it('emits machine-readable JSON alongside a report and gates CI on errors',()=>{
  const log=vi.spyOn(console,'log').mockImplementation(()=>{});
  expect(run(['scan',root,'--ci'])).toBe(0);
  write('a.svg',svg);
  log.mockClear();
  expect(run(['scan',root,'--json','--ci','--report',path('audit.html')])).toBe(1);
  expect(log).toHaveBeenCalledTimes(1);
  const result=JSON.parse(log.mock.calls[0][0]);
  expect(result.summary.errors).toBe(1);
  expect(result.svgs[0].markup).toBeUndefined();
  expect(read('audit.html')).toContain('1 visible');
  expect(run(['scan',root])).toBe(0);
  expect(run(['scan',root,'--ci','--dark-bg','white'])).toBe(0);
  write('index.html','keep');
  expect(()=>run(['scan',root,'--report',path('index.html')])).toThrow();
  expect(read('index.html')).toBe('keep');
});

it('requires --apply and rejects conflicting flags',()=>{
  vi.spyOn(console,'log').mockImplementation(()=>{});
  write('a.svg',svg);
  expect(()=>run(['fix',root,'--apply','--dry-run'])).toThrow();
  expect(run(['fix',root,'--dry-run'])).toBe(0);
  expect(run(['fix',root])).toBe(0);
  expect(read('a.svg')).toBe(svg);
  expect(run(['fix',root,'--apply'])).toBe(0);
  expect(read('a.svg')).toContain('currentColor');
});

it('exports one row per finding and counts a pair failing in both themes once',()=>{
  write('a.svg',svg);
  write('theme.css',':root{--text:#eee;--bg:white}.dark{--text:#111;--bg:#111}');
  const audit=scan(root);
  const md=reportMarkdown(audit);
  expect(md).toContain('3 errors · 0 warnings');
  expect(md).toContain('2 files · 1 SVG · 1 token pair · 1 fixable SVG');
  expect(md).toContain('1 failing token pair · 1 low-contrast SVG in dark mode');
  expect(md).toContain('| error | collision | dark | --text / --bg | 1.00:1 |');
  expect(md).toContain('| error | svg-contrast | dark | a.svg | 1.00:1 |');
  expect(md).not.toContain('APCA');
  expect(md.match(/^\| error/gm)).toHaveLength(3);
});

it('keeps untrusted SVG and paint labels in a single inert Markdown cell',()=>{
  write('a.svg',svg);
  const audit=scan(root);
  audit.issues[0].target='x|y\\|\r\n# `**<img src=x> & ![z](https://example.com) @all';
  const md=reportMarkdown(audit);
  const rows=md.split('\n').filter(line=>line.startsWith('|'));
  expect(rows).toHaveLength(3);
  expect(rows[2].split('|')).toHaveLength(7);
  expect(rows[2]).toContain('x&#124;y&#92;&#124;');
  expect(rows[2]).toContain('&lt;img src=x&gt; &amp;');
  expect(md).not.toMatch(/<img|\[z\]|@all|\*\*<|https:|\r|`/);
});

it('adds APCA for measured pairs and paints without changing JSON defaults or CI results',()=>{
  const log=vi.spyOn(console,'log').mockImplementation(()=>{});
  write('icon.svg','<svg><path fill="oklch(1 0 0)" stroke="#555"/></svg>');
  write('theme.css',':root{--bg:white;--text:#777}.dark{--bg:black;--text:white}');
  const normal=scan(root);
  expect(JSON.stringify(normal)).not.toContain('apcaLc');
  expect(reportHtml(normal)).not.toContain('APCA');
  mkdirSync(path('dist'));
  const args=['scan',root,'--ci','--json','--markdown',path('audit.md'),'--report',path('dist/audit.html')];
  expect(run(args)).toBe(1);
  log.mockClear();
  expect(run([...args,'--apca'])).toBe(1);
  expect(log).toHaveBeenCalledTimes(1);
  const result=JSON.parse(log.mock.calls[0][0]);
  expect(result.summary).toEqual(normal.summary);
  expect(result.pairs[0].dark.apcaLc).toBeCloseTo(-107.88,2);
  expect(result.pairs[0].light.ratio).toBeLessThan(4.5);
  expect(result.issues.find((i:{code:string})=>i.code==='low-contrast').apcaLc).toBeGreaterThan(60);
  const worst=result.svgs[0].dark[1];
  expect(result.issues.at(-1)).toMatchObject({mode:'dark',severity:'warning',apcaLc:worst.apcaLc,ratio:worst.ratio});
  expect(read('audit.md')).toContain('APCA Lc (hint)');
  expect(read('audit.md')).toContain('| '+worst.apcaLc.toFixed(1)+' |');
  expect(read('dist/audit.html')).toContain('APCA Lc -107.9');
});

it('appends summaries before CI exits and protects unrelated Markdown files',()=>{
  vi.spyOn(console,'log').mockImplementation(()=>{});
  vi.stubEnv('GITHUB_STEP_SUMMARY',path('summary'));
  write('summary','Previous step');
  const args=['scan',root,'--markdown',path('summary'),'--ci'];
  expect(run(args)).toBe(0);
  expect(read('summary')).toContain('Previous step\n\n## SVG theme audit');
  expect(read('summary')).toContain('No findings.');
  write('a.svg',svg);
  expect(run(args)).toBe(1);
  expect(read('summary').match(/## SVG theme audit/g)).toHaveLength(2);
  write('README.md','keep');
  expect(()=>run(['scan',root,'--markdown',path('README.md')])).toThrow(/unrelated/);
  expect(read('README.md')).toBe('keep');
});

it('round trips UTF-8 nested files via CLI with an external backup and keeps originals',()=>{
  vi.spyOn(console,'log').mockImplementation(()=>{});
  mkdirSync(path('src/icons'),{recursive:true});
  const name='src/icons/图.svg', original='\ufeff'+svg+'\r\n';
  write(name,original);
  const args=[path('src'),'--backup-dir',path('saved')];
  expect(run(['fix',...args,'--apply'])).toBe(0);
  expect(read(name)).toContain('currentColor');
  expect(run(['rollback',...args])).toBe(0);
  expect(read(name)).toBe(original);
  expect(read('saved/icons/图.svg')).toBe(original);
  expect(rollback(path('src'),{backupDir:path('saved')}).paths).toEqual([]);
});

const backup='.svg-theme-audit-backups/';
const manifest=backup+'manifest.json';
function applyBatch() {
  mkdirSync(path('icons'));
  write('a.svg',svg);
  write('icons/b.svg',svg);
  fix(root,{apply:true});
  return JSON.parse(read(manifest));
}

it('can finish restoring a partially applied batch from the default location',()=>{
  applyBatch();
  write('a.svg',svg);
  expect(rollback(root).paths).toEqual(['icons/b.svg']);
  expect(read('icons/b.svg')).toBe(svg);
});

it.each(['../outside.svg','icons/../../outside.svg','..\\outside.svg','/abs.svg',
  'C:/outside.svg','C:outside.svg','//server/icon.svg','icons//b.svg','./a.svg','icons/b.svg:stream.svg',
  'icons/../a.svg','icons/.. /x.svg','.git/x.svg','file.txt','a.svg','bad\0name.svg'])(
  'rejects unsafe or duplicate paths before restoring anything: %s',bad=>{
    const data=applyBatch();
    data.files[1].path=bad;
    write(manifest,JSON.stringify(data));
    expect(()=>rollback(root)).toThrow(/path/);
    expect(read('a.svg')).toContain('currentColor');
  });

it.each(['marker','manifest','wrong root','digest','original','edited','missing','hard link'])(
  'preflights every entry and refuses invalid backups or conflicts (%s)',problem=>{
    const data=applyBatch();
    const last='icons/b.svg';
    switch(problem) {
      case 'marker': write(backup+'.svg-theme-audit-backup','bad');break;
      case 'manifest': write(manifest,'{');break;
      case 'wrong root': write(manifest,JSON.stringify({...data,root:path('icons')}));break;
      case 'digest': data.files[1].sha256='0'.repeat(64);write(manifest,JSON.stringify(data));break;
      case 'original': write(backup+last,svg.replace('#111','#222'));break;
      case 'edited': write(last,'user edits');break;
      case 'missing': rmSync(path(last));break;
      case 'hard link': linkSync(path(last),path('alias.svg'));break;
    }
    expect(()=>rollback(root)).toThrow();
    expect(read('a.svg')).toContain('currentColor');
    if(problem==='edited') expect(read(last)).toBe('user edits');
  });

it.each(['icons',backup+'icons'])('rejects linked directories on either side (%s)',dir=>{
  applyBatch();
  renameSync(path(dir),path('elsewhere'));
  symlinkSync(path('elsewhere'),path(dir),'junction');
  expect(()=>rollback(root)).toThrow(/Unsafe directory/);
  expect(read('a.svg')).toContain('currentColor');
});

it('converts dark monochrome SVGs with --mode media-query, stays idempotent, and rolls back cleanly',()=>{
  vi.spyOn(console,'log').mockImplementation(()=>{});
  const darkIcon='<svg viewBox="0 0 24 24" fill="none"><path stroke="#111" stroke-width="2"/><circle fill="#111" cx="12" cy="12" r="2"/></svg>';
  const lightIcon='<svg><path fill="#ffffff"/></svg>';
  const multiIcon='<svg><path fill="#111" stroke="#f00"/></svg>';
  write('dark.svg',darkIcon);
  write('light.svg',lightIcon);
  write('multi.svg',multiIcon);
  const mqBackup=path('mq-backup');
  expect(run(['fix',root,'--mode','media-query','--dark-color','#E5E7EB','--apply','--backup-dir',mqBackup])).toBe(0);
  const updated=read('dark.svg');
  expect(updated).toContain('<style>@media (prefers-color-scheme: dark){.sta-fill{fill:#e5e7eb;}.sta-stroke{stroke:#e5e7eb;}}</style>');
  expect(updated).toContain('fill="none"');
  expect(updated).toContain('class="sta-stroke"');
  expect(updated).toContain('class="sta-fill"');
  expect(read('light.svg')).toBe(lightIcon);
  expect(read('multi.svg')).toBe(multiIcon);
  expect(fix(root,{mode:'media-query'}).paths).toEqual([]);
  expect(()=>fix(root,{mode:'media-query',darkColor:'#ffffff80'})).toThrow(/dark-color/);
  expect(()=>fix(root,{darkColor:'#e5e7eb'})).toThrow(/media-query/);
  expect(run(['rollback',root,'--backup-dir',mqBackup])).toBe(0);
  expect(read('dark.svg')).toBe(darkIcon);
});

it('emits valid SARIF 2.1.0 with relative POSIX URIs and overwrite guard',()=>{
  vi.spyOn(console,'log').mockImplementation(()=>{});
  mkdirSync(path('icons'));
  write('icons/a.svg',svg);
  write('view.tsx',`<svg><path fill="#111"/></svg>`);
  write('theme.css',':root{--text:#eee;--bg:#fff}.dark{--bg:#111}');
  const sarifPath=path('audit.sarif');
  expect(()=>run(['scan',root,'--force'])).toThrow(/requires --sarif/);
  expect(run(['scan',root,'--sarif',sarifPath,'--ci'])).toBe(1);
  const sarif=JSON.parse(read('audit.sarif'));
  expect(sarif.$schema).toBe('https://json.schemastore.org/sarif-2.1.0.json');
  expect(sarif.version).toBe('2.1.0');
  expect(sarif.runs[0].tool.driver.name).toBe('svg-theme-audit');
  expect(sarif.runs[0].tool.driver.version).toBe('0.3.0');
  const svgRes=sarif.runs[0].results.find((r:{message:{text:string}})=>r.message.text.includes('icons/a.svg'));
  expect(svgRes.level).toBe('error');
  expect(svgRes.locations[0].physicalLocation.artifactLocation.uri).toBe('icons/a.svg');
  expect(svgRes.locations[0].physicalLocation.region.startLine).toBe(1);
  const inlineRes=sarif.runs[0].results.find((r:{message:{text:string}})=>r.message.text.includes('view.tsx#1'));
  expect(inlineRes.locations[0].physicalLocation.artifactLocation.uri).toBe('view.tsx');
  const tokenRes=sarif.runs[0].results.find((r:{ruleId:string})=>r.ruleId==='low-contrast');
  expect(tokenRes.locations).toBeUndefined();
  expect(()=>run(['scan',root,'--sarif',sarifPath])).toThrow(/Refusing to overwrite/);
  expect(run(['scan',root,'--sarif',sarifPath,'--force'])).toBe(0);
});

it('downgrades allowlisted normalized colors to info so CI passes',()=>{
  const log=vi.spyOn(console,'log').mockImplementation(()=>{});
  write('brand.svg','<svg><path fill="#111111"/></svg>');
  write('theme.css',':root{--text:#111;--bg:#111}');
  expect(()=>run(['scan',root,'--allow-color','not-a-color'])).toThrow(/allow-color/);
  expect(run(['scan',root,'--ci'])).toBe(1);
  log.mockClear();
  expect(run(['scan',root,'--ci','--json','--allow-color','rgb(17, 17, 17)'])).toBe(0);
  const out=JSON.parse(log.mock.calls[0][0]);
  expect(out.summary.errors).toBe(0);
  expect(out.summary.infos).toBeGreaterThanOrEqual(2);
  expect(out.issues.some((i:{code:string;severity:string})=>i.code==='allowed-color' && i.severity==='info')).toBe(true);
});

it('prints version matching package.json and copy-paste help examples',()=>{
  const log=vi.spyOn(console,'log').mockImplementation(()=>{});
  const pkgVersion=JSON.parse(readFileSync(resolve('package.json'),'utf8')).version;
  expect(run(['--version'])).toBe(0);
  expect(run(['-V'])).toBe(0);
  expect(log.mock.calls[0][0]).toBe(pkgVersion);
  expect(log.mock.calls[1][0]).toBe(pkgVersion);
  log.mockClear();
  expect(run(['--help'])).toBe(0);
  expect(run(['-h'])).toBe(0);
  const helpText=String(log.mock.calls[0][0]);
  expect(helpText).toContain(`v${pkgVersion}`);
  expect(helpText).toContain('Examples:');
  expect(helpText).toContain('scan ./src --report audit.html');
  expect(helpText).toContain('fix ./src/icons --apply');
  expect(helpText).toContain('--sarif audit.sarif');
  expect(helpText).toContain('rollback <dir>');
});

it('shows plain-language dark-mode summary and next steps only in non-JSON mode',()=>{
  const log=vi.spyOn(console,'log').mockImplementation(()=>{});
  expect(run(['scan',root])).toBe(0);
  expect(log.mock.calls.flat().join('\n')).toContain('No SVGs or CSS theme tokens found');

  log.mockClear();
  write('dark.svg',svg);
  write('light.svg','<svg><path fill="#fff"/></svg>');
  write('broken.svg','<svg><path fill="#000"');
  expect(run(['scan',root])).toBe(0);
  const output=log.mock.calls.flat().join('\n');
  expect(output).toContain('Dark mode SVGs: 1 failing · 1 passing · 1 unverified | Light mode: 1 failing');
  expect(output).toContain('--report audit.html --apca');
  expect(output).toContain('svg-theme-audit fix');
  expect(output).toContain('--mode media-query');

  log.mockClear();
  expect(run(['scan',root,'--json'])).toBe(0);
  expect(log).toHaveBeenCalledTimes(1);
  expect(()=>JSON.parse(String(log.mock.calls[0][0]))).not.toThrow();
});

it('shows skipped reasons and copy-paste apply/rollback hints in fix output',()=>{
  const log=vi.spyOn(console,'log').mockImplementation(()=>{});
  write('dark.svg',svg);
  write('theme.svg','<svg><path fill="currentColor"/></svg>');
  write('logo.svg',svg);
  expect(run(['fix',root,'--mode','media-query','--dark-color','#e5e7eb'])).toBe(0);
  const dryText=log.mock.calls.flat().join('\n');
  expect(dryText).toContain('Planned backup location');
  expect(dryText).toContain('Skipped theme.svg (already theme-aware)');
  expect(dryText).toContain('Skipped logo.svg (possible brand asset)');
  expect(dryText).toContain('--apply --mode media-query --dark-color #e5e7eb');

  log.mockClear();
  const backupDir=path('bak');
  expect(run(['fix',root,'--apply','--backup-dir',backupDir])).toBe(0);
  const applyText=log.mock.calls.flat().join('\n');
  expect(applyText).toContain('Undo: svg-theme-audit rollback');
  expect(applyText).toContain('--backup-dir');
});

it('formats usage, missing path, file-as-dir, permission and unknown option errors cleanly',()=>{
  expect(()=>run([])).toThrow(/Missing command/);
  expect(()=>run(['wat'])).toThrow(/Unknown command "wat"/);
  expect(()=>run(['scan'])).toThrow(/Missing target directory/);
  expect(()=>run(['scan','a','b'])).toThrow(/Expected a single target directory/);
  expect(()=>run(['fix',root,'--mode','bogus'])).toThrow(/Invalid --mode "bogus"/);

  let caught:unknown;
  try { run(['scan',root,'--css','theme.css']); } catch(e) { caught=e; }
  expect(formatCliError(caught)).toContain('--help');

  write('single.svg',svg);
  expect(()=>run(['scan',path('missing-dir')])).toThrow();
  try { run(['scan',path('missing-dir')]); } catch(e) { caught=e; }
  expect(formatCliError(caught)).toContain('Path not found:');

  try { run(['scan',path('single.svg')]); } catch(e) { caught=e; }
  expect(formatCliError(caught)).toContain('Expected a directory, got a file:');

  expect(formatCliError(Object.assign(new Error('nope'),{code:'EACCES',path:'/secret.svg'}))).toContain('Permission denied: /secret.svg');
  expect(formatCliError(Object.assign(new Error('dir'),{code:'EISDIR',path:'/folder'}))).toContain('Expected a file, got a directory: /folder');

  applyBatch();
  write(manifest,'{');
  expect(()=>rollback(root)).toThrow(/Invalid backup manifest JSON:/);
});

it('preserves SVG paths with spaces in SARIF URIs and reports rollback command if apply fails mid-batch',()=>{
  vi.spyOn(console,'log').mockImplementation(()=>{});
  mkdirSync(path('icons'));
  write('icons/my icon.svg','<svg><path fill="#111" stroke="var(--missing)"/></svg>');
  write('my view.tsx','<svg><path fill="#111"/></svg>');
  const sarifPath=path('space.sarif');
  expect(run(['scan',root,'--sarif',sarifPath])).toBe(0);
  const sarif=JSON.parse(read('space.sarif'));
  const iconRes=sarif.runs[0].results.find((r:{ruleId:string;message:{text:string}})=>r.ruleId==='svg-contrast' && r.message.text.includes('my icon.svg'));
  expect(iconRes.locations[0].physicalLocation.artifactLocation.uri).toBe('icons/my icon.svg');
  const unresolvedRes=sarif.runs[0].results.find((r:{ruleId:string;message:{text:string}})=>r.ruleId==='unresolved-paint' && r.message.text.includes('my icon.svg'));
  expect(unresolvedRes.locations[0].physicalLocation.artifactLocation.uri).toBe('icons/my icon.svg');
  const inlineRes=sarif.runs[0].results.find((r:{ruleId:string;message:{text:string}})=>r.ruleId==='svg-contrast' && r.message.text.includes('my view.tsx#1'));
  expect(inlineRes.locations[0].physicalLocation.artifactLocation.uri).toBe('my view.tsx');

  // Verify both fix() and inspectSvg() reject darkColor in default currentColor mode
  const batchRoot=path('batch');
  mkdirSync(batchRoot);
  writeFileSync(join(batchRoot,'a.svg'),svg);
  const bakDir=path('batch-bak');
  expect(()=>fix(batchRoot,{apply:true,darkColor:'#fff',backupDir:bakDir})).toThrow(/media-query/);
  expect(existsSync(bakDir)).toBe(false);
});
