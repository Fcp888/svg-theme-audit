import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { cssColor, grade, type Color, type Contrast } from './color.js';
import { modes, type Mode } from './cssTokens.js';
import type { Audit } from './project.js';

export const pkgVersion = (() => {
  try {
    return (JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')) as { version?: string }).version ?? '0.3.0';
  } catch {
    return '0.3.0';
  }
})();

const escape=(s:string)=>s.replaceAll('&','&amp;').replaceAll('<','&lt;')
  .replaceAll('>','&gt;').replaceAll('"','&quot;').replaceAll("'",'&#39;');

function preview(markup:string,report:Audit,mode:Mode) {
  const vars=Object.entries(report[mode].colors).filter(([name])=>/^--[\w-]+$/.test(name))
    .map(([name,c])=>name+':'+cssColor(c)).join(';');
  // Unwrap @media (prefers-color-scheme: dark) in the isolated preview copy so
  // both columns render accurately regardless of the viewer's OS theme.
  const themed=markup.replace(/@media\s*\(\s*prefers-color-scheme\s*:\s*dark\s*\)\s*\{((?:[^{}]|\{[^{}]*\})*)\}/gi,
    (_,inner:string)=>mode==='dark'?inner:'');
  // An SVG loaded as an image has its own CSS context. Supply the assumed
  // inherited colors inside it, never splice source markup into report HTML.
  const style=`<style>:root{color:${cssColor(report.current[mode])};${vars}}</style>`;
  const svg=themed.replace(/<svg\b(?:[^>"']|"[^"]*"|'[^']*')*>/i,tag=>{
    const ns=/\sxmlns\s*=/.test(tag)?'':' xmlns="http://www.w3.org/2000/svg"';
    const closed=tag.endsWith('/>');
    return tag.replace(/\/?>$/,ns+'>')+style+(closed?'</svg>':'');
  });
  return `<img alt="SVG preview" loading="lazy" style="color-scheme:${mode}" src="data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}">`;
}

function metric(c:Color,{ratio,apcaLc}:Contrast,min:number,label:string) {
  const fail=ratio<min;
  const badge=fail?'FAIL':min===3 && ratio<4.5?'AA UI':grade(ratio);
  const hint=apcaLc===undefined?'':`<small title="Informational only">APCA Lc ${apcaLc.toFixed(1)}</small>`;
  return `<span class="measurement" title="${escape(label)} · ${ratio}:1"><i class="chip" style="background:${cssColor(c)}"></i>${ratio.toFixed(2)}:1 <b class="${fail?'bad':'ok'}">${badge}</b></span>${hint}`;
}
function tile(bg:Color,content:string,metrics:string) {
  return `<div class="tile"><div class="sample" style="background:${cssColor(bg)}">${content}</div><div class="metrics">${metrics||'<b>Unrated</b>'}</div></div>`;
}
function row(title:string,detail:string,tiles:string,fail:boolean) {
  return `<article data-fail="${fail}"><div class="name"><strong>${escape(title)}</strong><small>${escape(detail)}</small></div>${tiles}</article>`;
}

const filterScript=`
const input=document.querySelector('input'), toggle=document.querySelector('button');
function update(){
  let count=0;
  for(const section of document.querySelectorAll('section')){
    let visible=0;
    for(const row of section.querySelectorAll('article')){
      row.hidden=(!row.textContent.toLowerCase().includes(input.value.trim().toLowerCase()) ||
        (toggle.getAttribute('aria-pressed')==='true' && row.dataset.fail!=='true'));
      if(!row.hidden) visible++;
    }
    section.hidden=!visible;
    count+=visible;
  }
  document.querySelector('output').textContent=count+' visible';
}
input.addEventListener('input',update);
toggle.addEventListener('click',()=>{
  toggle.setAttribute('aria-pressed',String(toggle.getAttribute('aria-pressed')!=='true'));
  update();
});
`;

const css=`
*{box-sizing:border-box}body{margin:0;background:#f4f6f9;color:#14233b;font:15px/1.5 system-ui,sans-serif}
main,header>div,nav>div{width:min(1120px,92%);margin:auto}
header{background:#10223b;color:white;padding:32px 0 38px;border-top:4px solid #a8f4d6}
.brand,h2,nav>div,.stats,.measurement,.tile,.head,.metrics{display:flex;align-items:center}
.brand{gap:12px;color:#b6ecd9;font:bold 12px monospace;letter-spacing:2px}
.logo{width:23px;height:23px;border:2px solid;border-radius:50%;background:linear-gradient(90deg,#b6ecd9 50%,transparent 50%);transform:rotate(32deg)}
h1{margin:23px 0 6px;font-size:clamp(32px,5vw,58px);line-height:1.1;letter-spacing:-.05em}
header p{color:#c3d0e5;margin:12px 0 26px}.stats{gap:clamp(20px,6vw,78px);flex-wrap:wrap}
.stats span{display:grid;color:#c3d0e5;font-size:13px}.stats strong{font-size:30px;line-height:1.25;color:white;font-variant-numeric:tabular-nums}
.stats .errors{color:#ffa99d}.stats .fix{color:#a8f4d6}
nav{background:white;border-bottom:1px solid #dce2eb;position:sticky;top:0;z-index:1}
nav>div{gap:14px;padding:14px 0}input,button{font:inherit;border:1px solid #c7d0df;color:inherit;background:white;padding:9px 15px;border-radius:9px;min-width:0}
input{width:min(420px,50%)}button{cursor:pointer;font-weight:600}button[aria-pressed=true]{background:#173151;color:white}
output{margin-left:auto;color:#52637c;font-size:13px}
section{margin:36px 0}h2{font-size:22px;letter-spacing:-.04em;margin:0;gap:12px}
h2 em{font:13px monospace;background:#e0e7ef;color:#40516b;border-radius:15px;padding:3px 9px}
article,.head{display:grid;grid-template-columns:1fr 1fr 1fr;align-items:center;gap:14px;padding:12px 16px}
.head{color:#51617b;font-weight:600;font-size:13px}.head span{display:flex;align-items:center;gap:7px}
article{background:white;margin-bottom:8px;border:1px solid #dfe5ed;box-shadow:0 2px 4px #14233b05;border-radius:15px;break-inside:avoid}
article[hidden]{display:none}.name{padding:4px 3px;overflow-wrap:anywhere}.name strong{font:600 14px/1.5 ui-monospace,Consolas,monospace}
small{display:block;color:#556682;font-size:13px;margin-top:4px}.tile{gap:16px;min-width:0}
.sample{width:40%;min-height:86px;border-radius:10px;display:grid;place-items:center;box-shadow:inset 0 0 0 1px #81899a44}
img{width:46px;height:46px;object-fit:contain}.aa{font:600 32px Georgia,serif}
.metrics{align-items:flex-start;flex-direction:column;gap:4px}.measurement{gap:6px;font:600 13px ui-monospace,Consolas,monospace}
.chip{display:inline-block;width:13px;height:13px;border:1px solid #8895aa80;border-radius:50%}
b{font:700 11px system-ui;color:#475871;background:#eef2f7;border-radius:5px;padding:4px 7px;white-space:nowrap}
.bad{color:#a82c27;background:#ffe4df}.ok{color:#08634d;background:#d9f7eb}
details{background:white;padding:16px;border-radius:12px;overflow-wrap:anywhere}summary{cursor:pointer;font-weight:600}
footer{font-size:13px;color:#52637c;margin:28px 0 50px}
@media(max-width:950px){.tile{flex-direction:column;gap:8px}.sample{width:100%}.head span{justify-content:center}}
@media(max-width:640px){article,.head{grid-template-columns:1fr 1fr;padding:10px;gap:8px}.name{grid-column:1/-1}
.head span:first-child,output{display:none}.stats{gap:16px}.stats strong{font-size:23px}.stats span{font-size:11px}
.measurement{font-size:12px;gap:4px}nav>div{gap:8px}input,button{font-size:14px}button{flex:1}}
@media print{nav{display:none}body{print-color-adjust:exact}header{padding:10px 0}}
`;

export function reportHtml(report:Audit) {
  const {summary,svgs,pairs,issues}=report;
  const digest=createHash('sha256').update(filterScript).digest('base64');
  const icons=svgs.map(svg=>row(svg.path,svg.classification+(!svg.skipReason?' · fix available':''),
    modes.map(mode=>tile(report[mode].background,preview(svg.markup,report,mode),
      svg[mode].map(s=>metric(s.color,s,3,s.paint)).join(''))).join(''),
    modes.some(mode=>svg[mode].some(s=>s.ratio<3)))).join('');
  const tokens=pairs.map(pair=>row(pair.foreground,`on ${pair.background} · ${pair.minimum}:1 target`,
    modes.map(mode=>{
      const c=pair[mode];
      return c?tile(c.bg,`<span class="aa" style="color:${cssColor(c.fg)}">Aa</span>`,
        metric(c.fg,c,pair.minimum,pair.foreground)):'<div><b>Unresolved</b></div>';
    }).join(''),modes.some(mode=>(pair[mode]?.ratio??Infinity)<pair.minimum))).join('');
  function section(title:string,n:number,content:string) {
    return `<section><h2>${title}<em>${n}</em></h2><div class="head"><span>Source</span><span>☀ Light</span><span>◐ Dark</span></div>${content||'No matching sources.'}</section>`;
  }
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; script-src 'sha256-${digest}'; base-uri 'none'; form-action 'none'">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Theme contrast · svg-theme-audit</title><style>${css}</style></head><body>
<header><div><div class="brand"><i class="logo"></i>SVG THEME AUDIT</div>
<h1>Theme contrast</h1><p>${summary.scannedFiles} files scanned · Light and dark previews on ${escape(report.light.source)} / ${escape(report.dark.source)}</p>
<div class="stats"><span><strong>${svgs.length}</strong>SVGs</span><span><strong>${pairs.length}</strong>Token pairs</span>
<span><strong class="errors">${summary.errors}</strong>Errors</span><span><strong>${summary.warnings}</strong>Warnings</span>
${summary.infos?`<span><strong>${summary.infos}</strong>Info</span>`:''}<span><strong class="fix">${summary.fixable}</strong>Fixable SVGs</span></div></div></header>
<nav><div><input type="search" aria-label="Filter matrix" placeholder="Find an icon or token…">
<button aria-pressed="false">Failures only</button><output aria-live="polite">${svgs.length+pairs.length} visible</output></div></nav>
<main>${section('SVG visibility',svgs.length,icons)}${section('Token contrast',pairs.length,tokens)}
<details><summary>All findings (${issues.length})</summary><ol>${issues.map(i=>`<li>${escape([i.severity,i.code,i.mode,i.target].filter(Boolean).join(' · '))}</li>`).join('')}</ol></details>
<footer>Static estimates · UI 3:1 · Normal text 4.5:1 · AAA text 7:1. Decisions use unrounded ratios. Hover for full values.
Complex artwork can show failing swatches without a CI error. Previews simulate inherited color and static variables. Dynamic expressions, opacity and external styles may differ.</footer></main>
<script>${filterScript}</script></body></html>`;
}

// Numeric entities survive GFM table splitting without creating links or emphasis.
function cell(value:string) {
  return escape(value.replace(/[\x00-\x1f\x7f\u2028\u2029]+/g,' '))
    .replace(/[|\\`*_~[\]@!:#$]/g,ch=>'&#'+ch.charCodeAt(0)+';');
}

export const markdownHeading='## SVG theme audit\n\n<!-- generated by svg-theme-audit -->';
function count(n:number,label:string) {
  return n+' '+label+(n===1?'':'s');
}

export function reportMarkdown({summary:s,issues}:Audit) {
  const dark=issues.filter(i=>i.code==='svg-contrast' && i.mode==='dark');
  const pairs=issues.filter(i=>i.code==='low-contrast' || i.code==='collision');
  const failing=new Set(pairs.map(i=>i.target)).size;
  const lines=[markdownHeading,'',
    `**${count(s.errors,'error')} · ${count(s.warnings,'warning')}${s.infos?` · ${s.infos} info`:''}**`,'',
    [count(s.scannedFiles,'file'),count(s.svgs,'SVG'),count(s.pairs,'token pair'),count(s.fixable,'fixable SVG')].join(' · '),'',
    `${count(failing,'failing token pair')} · ${count(dark.length,'low-contrast SVG')} in dark mode`,''];
  if(!issues.length) return [...lines,'No findings.',''].join('\n');
  const apca=issues.some(i=>i.apcaLc!==undefined);
  const columns=['Severity','Finding','Theme','Token pair or source','WCAG 2.1'];
  if(apca) columns.push('APCA Lc (hint)');
  const row=(cells:string[])=>'| '+cells.join(' | ')+' |';
  lines.push(row(columns),row(columns.map(()=> '---')));
  for(const i of issues) {
    const cells=[cell(i.severity),cell(i.code),cell(i.mode??'—'),cell(i.target),
      i.ratio===undefined?'—':i.ratio.toFixed(2)+':1'];
    if(apca) cells.push(i.apcaLc?.toFixed(1)??'—');
    lines.push(row(cells));
  }
  lines.push('','Only unrounded WCAG 2.1 ratios determine contrast failures.','');
  return lines.join('\n');
}

const ruleDescriptions: Record<string, string> = {
  'svg-contrast': 'SVG paint falls below WCAG 2.1 UI contrast (3:1).',
  'low-contrast': 'CSS theme token pair falls below WCAG 2.1 contrast threshold.',
  'collision': 'CSS theme token foreground and background resolve to identical colors (1:1).',
  'unknown-svg': 'SVG could not be classified cleanly for automated theme checks.',
  'unresolved-paint': 'SVG paint reference could not be resolved statically.',
  'unresolved-token': 'CSS custom property could not be resolved statically.',
  'missing-dark-override': 'CSS token lacks an explicit dark-theme override.',
  'allowed-color': 'Color falls below contrast threshold but is explicitly allowlisted via --allow-color.',
};

function sarifUri(target: string, file?: string): string | undefined {
  if (file === undefined && (target.startsWith('--') || target.includes(' / '))) return undefined;
  const raw = file ?? target.split(' ')[0];
  const filePart = raw.replace(/#\d+$/, '').replaceAll('\\', '/');
  if (!filePart || filePart.startsWith('/') || /^[A-Za-z]:/.test(filePart) || filePart.split('/').includes('..'))
    return undefined;
  return filePart;
}

export function reportSarif({ issues }: Audit) {
  const ruleIds = [...new Set(issues.map(i => i.code))].sort();
  const rules = ruleIds.map(id => ({
    id,
    shortDescription: { text: ruleDescriptions[id] ?? id },
  }));
  const results = issues.map(issue => {
    const level = issue.severity === 'error' ? 'error' : issue.severity === 'warning' ? 'warning' : 'note';
    const ratioText = issue.ratio !== undefined ? ` (WCAG ${issue.ratio.toFixed(2)}:1)` : '';
    const modeText = issue.mode ? ` [${issue.mode}]` : '';
    const uri = sarifUri(issue.target, issue.file);
    return {
      ruleId: issue.code,
      level,
      message: { text: `${issue.code}${modeText}: ${issue.target}${ratioText}` },
      ...(uri ? {
        locations: [{
          physicalLocation: {
            artifactLocation: { uri },
            region: { startLine: 1 },
          },
        }],
      } : {}),
    };
  });
  return JSON.stringify({
    $schema: 'https://json.schemastore.org/sarif-2.1.0.json',
    version: '2.1.0',
    runs: [{
      tool: {
        driver: {
          name: 'svg-theme-audit',
          version: pkgVersion,
          informationUri: 'https://github.com/Fcp888/svg-theme-audit',
          rules,
        },
      },
      results,
    }],
  }, null, 2) + '\n';
}
