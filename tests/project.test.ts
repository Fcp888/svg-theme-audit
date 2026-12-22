import { it, expect, beforeEach, afterEach, vi } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join,resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { scan,fix,reportHtml,parseColor,contrastRatio } from '../src/index.js';
import {run} from '../src/cli.js';

let root:string;
const path=(name:string)=>join(root,name);
const write=(name:string,body:string)=>writeFileSync(path(name),body);
const read=(name:string)=>readFileSync(path(name),'utf8');
const svg='<svg fill="none"><path stroke="#111"/></svg>';
beforeEach(()=>{root=mkdtempSync(resolve('audit-test-'))});
afterEach(()=>{vi.restoreAllMocks();rmSync(root,{recursive:true,force:true})});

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
