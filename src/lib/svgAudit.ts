import { SaxesParser } from 'saxes';
import { measureContrast, parseColor, thresholds, type Color, type Contrast } from './color.js';
import { modes, normalizeAllowColors, resolver, type Issue, type Mode, type Themes, type analyzeThemes } from './cssTokens.js';

export type FixMode = 'currentColor' | 'media-query';
export interface InspectOptions { mode?: FixMode; darkColor?: string }
export const defaultDarkColor = '#f3f4f6';

export function assertFixMode(mode?: string): FixMode {
  const resolved = mode ?? 'currentColor';
  if (resolved !== 'currentColor' && resolved !== 'media-query')
    throw new Error(`Invalid --mode "${resolved}": use currentColor or media-query`);
  return resolved;
}

export function normalizeDarkColor(raw?: string) {
  const input = raw ?? defaultDarkColor;
  const parsed = parseColor(input);
  if (!parsed || parsed[3] !== 1) throw new Error(`Invalid --dark-color: ${input} (use an opaque solid color like #f3f4f6)`);
  const hex = parsed.slice(0, 3).map(v => Math.round(v).toString(16).padStart(2, '0')).join('');
  return '#' + hex;
}

export type Classification = 'monochrome-dark'|'monochrome-light'|'multi-color'|'theme-aware'|'unknown';
export interface Sample extends Contrast { paint:string; color:Color }
export interface SvgResult {
  path:string;
  inline:boolean;
  classification:Classification;
  skipReason?:string;
  paints:string[];
  light:Sample[];
  dark:Sample[];
  /** Untrusted. Display only in an isolated image context. */
  markup:string;
}

export function inlineSvgs(source:string) {
  const results:string[]=[];
  let start=0, depth=0;
  for(const match of source.matchAll(/<!--[\s\S]*?-->|<\/?svg(?=[\s/>])(?:[^>"']|"[^"]*"|'[^']*')*>/gi)) {
    const tag=match[0];
    if(tag.startsWith('<!--')) continue;
    if(tag.startsWith('</')) {
      if(depth && !--depth) results.push(source.slice(start,match.index+tag.length));
    } else {
      if(!depth) start=match.index;
      if(!tag.endsWith('/>')) depth++;
      else if(!depth) results.push(tag);
    }
  }
  return results;
}

// Normalize only static JSX syntax. Never evaluate a component or expression.
function normalize(source:string) {
  return source.replace(/\{\/\*[\s\S]*?\*\/\}/g,'')
    .replace(/\sstyle\s*=\s*\{\{([^{}]*)\}\}/g,(_,body:string)=>{
      const rules=Array.from(body.matchAll(/([\w-]+)\s*:\s*(['"])(.*?)\2/g),m=>m[1]+':'+m[3]);
      return ` style="${rules.join(';')}"`;
    })
    .replace(/=\s*\{\s*("[^"]*"|'[^']*')\s*\}/g,'=$1')
    .replace(/=\s*\{(\d+(?:\.\d+)?)\}/g,'="$1"')
    .replace(/\s\{\.\.\.[^{}]*\}/g,'')
    .replace(/=\s*\{[^{}]*\}/g,'="dynamic"')
    .replace(/\b(strokeWidth|strokeLinecap|strokeLinejoin|fillRule|clipRule|fillOpacity|strokeOpacity)(?=\s*=)/g,
      k=>k.replace(/[A-Z]/g,c=>'-'+c.toLowerCase()));
}

const shape=/^(path|rect|circle|ellipse|line|polyline|polygon)$/;
const simple=/^(svg|g|title|desc|path|rect|circle|ellipse|line|polyline|polygon)$/;
const safeAttribute=/^(xmlns|viewBox|width|height|version|role|focusable|aria-[\w-]+|d|x|y|x1|x2|y1|y2|cx|cy|r|rx|ry|points|transform|fill|fill-rule|clip-rule|stroke|stroke-(width|linecap|linejoin|miterlimit|dasharray|dashoffset))$/;
const brand=/(?:logo|brand|illustration|artwork|favicon|wordmark|flag|mascot)/i;

function neutral(color:Color) {
  const rgb=color.slice(0,3);
  if(Math.max(...rgb)-Math.min(...rgb)>8) return;
  if(Math.max(...rgb)<=80) return 'monochrome-dark';
  if(Math.min(...rgb)>=175) return 'monochrome-light';
}

interface PaintState {fill?:string;stroke?:string}
interface Edit {start:number;end:number}
interface TagClassEdit {insertAt:number;classes:string[];needsSpace:boolean}
export function inspectSvg(source:string, path='icon.svg', inline=false, options:InspectOptions={}) {
  const mode = assertFixMode(options.mode);
  if (mode !== 'media-query' && options.darkColor !== undefined)
    throw new Error('--dark-color is only supported with --mode media-query');
  const darkColor = mode === 'media-query' ? normalizeDarkColor(options.darkColor) : defaultDarkColor;
  const markup=inline?normalize(source):source;
  const paints=new Set<string>(), edits:Edit[]=[], classEdits:TagClassEdit[]=[];
  const stack:PaintState[]=[];
  let complex=false, invalid=false, implicit=false, shapes=0, root=false, svgOpenEnd=-1;
  let aware=/prefers-color-scheme/i.test(markup);
  let reason=inline?'inline source': brand.test(path)?'possible brand asset':undefined;
  const reject=(message:string)=>{ reason??=message };
  const add=(p:string)=>{
    p=p.trim();
    if(!p || /^none$/i.test(p)) return;
    if(/currentColor|var\s*\(/i.test(p)) aware=true;
    if(/^url\s*\(/i.test(p)) {complex=true;return}
    paints.add(p);
  };
  const parser=new SaxesParser();
  parser.on('doctype',()=>reject('doctype'));
  parser.on('processinginstruction',()=>reject('processing instruction'));
  parser.on('xmldecl',decl=>{
    if(decl.encoding && !/^utf-8$/i.test(decl.encoding)) reject('non UTF-8');
  });
  parser.on('opentag',({name,attributes:attrs})=>{
    if(!root) {root=true; if(name!=='svg') invalid=true}
    else if(name==='svg') reject('nested SVG');
    if(!simple.test(name)) reject('complex element');
    if(/^(?:linearGradient|radialGradient|image|pattern|mask|filter|foreignObject|use|symbol|text|meshgradient)$/i.test(name)) complex=true;
    if(shape.test(name)) shapes++;
    const state={...stack.at(-1)};
    for(const [key,value] of Object.entries(attrs)) {
      if(!safeAttribute.test(key)) reject('style, reference or unsupported attribute');
      if(key==='xmlns' && value!=='http://www.w3.org/2000/svg') reject('foreign namespace');
      if(key==='fill'||key==='stroke') {
        state[key]=value;
        add(value);
      }
      if(key==='stop-color'||key==='color') add(value);
      if(key==='style') for(const m of value.matchAll(/(?:^|;)\s*(fill|stroke|stop-color|color)\s*:\s*([^;]+)/gi)) {
        const key=m[1].toLowerCase(), value=m[2].replace(/\s*!important\s*$/i,'');
        if(key==='fill'||key==='stroke') state[key]=value;
        add(value);
      }
    }
    stack.push(state);
    if(shape.test(name) && name!=='line' && !state.fill) implicit=true;
    // Use validated tag boundaries so titles, comments and attribute-like
    // substrings inside other values are never rewrite targets.
    const start=markup.lastIndexOf('<',parser.position-1);
    const tag=markup.slice(start,parser.position);
    if(name==='svg' && svgOpenEnd<0) svgOpenEnd=parser.position;
    const tagClasses:string[]=[];
    for(const m of tag.matchAll(/([^\s=<>]+)\s*=\s*("[^"]*"|'[^']*')/g)) {
      if(!/^(fill|stroke)$/.test(m[1])) continue;
      const raw=m[2].slice(1,-1);
      if(!parseColor(raw)) continue;
      const end=start+m.index+m[0].length-1;
      edits.push({start:end-raw.length,end});
      const cls=m[1]==='fill'?'sta-fill':'sta-stroke';
      if(!tagClasses.includes(cls)) tagClasses.push(cls);
    }
    if(tagClasses.length) {
      const insertAt=tag.endsWith('/>')?parser.position-2:parser.position-1;
      const prev=markup[insertAt-1] ?? '';
      classEdits.push({insertAt,classes:tagClasses,needsSpace:!/\s/.test(prev)});
    }
  });
  parser.on('closetag',()=>{stack.pop()});
  parser.on('text',text=>{if(brand.test(text)) reject('possible brand asset')});
  try { parser.write(markup).close() } catch { invalid=true }
  for(const style of markup.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gi))
    for(const m of style[1].matchAll(/(?:^|[;{])\s*(?:fill|stroke|stop-color|color)\s*:\s*([^;}]+)/gi)) add(m[1]);
  if(implicit && !/<style\b/i.test(markup)) {
    add('black');
    reject('implicit black fill');
  }
  const colors=new Map<string,Color>();
  let unknown=false;
  for(const paint of paints) {
    const c=parseColor(paint);
    if(c) colors.set(String(c),c);
    else if(!/^(?:currentColor|var\()/i.test(paint)) unknown=true;
  }
  const [only]=colors.values();
  const classification:Classification=invalid?'unknown':
    complex || colors.size>1 ? 'multi-color' :
    aware ? 'theme-aware' : unknown || !only ? 'unknown' : neutral(only) ?? 'multi-color';
  if(invalid) reject('invalid XML');
  if(!shapes || shapes>12 || markup.length>8192) reject('outside simple icon limits');
  if(!classification.startsWith('monochrome') || !only || only[3]!==1 || unknown || !edits.length || markup.includes('&'))
    reject(classification==='theme-aware'?'already theme-aware':'requires review');
  if(mode==='media-query') {
    if(classification==='monochrome-light') reject('already light monochrome');
    if(svgOpenEnd<0 || markup.slice(0,svgOpenEnd).trimEnd().endsWith('/>')) reject('invalid SVG root');
    if(/\bsta-(?:fill|stroke)\b/.test(markup) || /<style\b/i.test(markup)) reject('existing style or theme class');
  }
  let replacement:string|undefined;
  if(!reason) {
    if(mode==='media-query') {
      const rules=[
        classEdits.some(e=>e.classes.includes('sta-fill'))?`.sta-fill{fill:${darkColor};}`:'',
        classEdits.some(e=>e.classes.includes('sta-stroke'))?`.sta-stroke{stroke:${darkColor};}`:'',
      ].filter(Boolean).join('');
      const styleBlock=`<style>@media (prefers-color-scheme: dark){${rules}}</style>`;
      const ops=[
        ...classEdits.map(e=>({at:e.insertAt,text:`${e.needsSpace?' ':''}class="${e.classes.join(' ')}"`})),
        {at:svgOpenEnd,text:styleBlock},
      ].sort((a,b)=>b.at-a.at);
      replacement=source;
      for(const op of ops) replacement=replacement.slice(0,op.at)+op.text+replacement.slice(op.at);
    } else {
      replacement=source;
      for(const edit of edits.reverse()) replacement=replacement.slice(0,edit.start)+'currentColor'+replacement.slice(edit.end);
    }
  }
  return {classification,paints:[...paints],markup,skipReason:reason,replacement};
}

export function svgAuditor(themes:Themes, analysis:ReturnType<typeof analyzeThemes>, apca=false, allowColors?:string[]) {
  const allowed=normalizeAllowColors(allowColors);
  function context(mode:Mode) {
    const {colors,background}=analysis[mode];
    const current=colors['--text'] ?? colors['--foreground'] ?? colors['--fg'] ?? parseColor(mode==='light'?'black':'white')!;
    return {background,current,resolve:resolver({...themes.base,...themes[mode]})};
  }
  const contexts={light:context('light'),dark:context('dark')};
  function audit(source:string,path:string,inline:boolean,issues:Issue[]):SvgResult {
    const {classification,paints,markup,skipReason}=inspectSvg(source,path,inline);
    const result:SvgResult={classification,paints,markup,skipReason,path,inline,light:[],dark:[]};
    if(classification==='unknown') issues.push({target:path,file:path,severity:'warning',code:'unknown-svg'});
    for(const mode of modes) {
      const {background,current,resolve}=contexts[mode];
      let worst:Contrast|undefined;
      for(const paint of paints) {
        const raw=resolve(paint);
        const color=raw && (/^currentColor$/i.test(raw)?current:parseColor(raw));
        if(color) {
          const measurement=measureContrast(color,background,apca);
          result[mode].push({paint,color,...measurement});
          if(allowed.has(String(color))) {
            if(measurement.ratio<thresholds.ui)
              issues.push({target:path,file:path,mode,...measurement,code:'allowed-color',severity:'info'});
          } else if(!worst || measurement.ratio<worst.ratio) worst=measurement;
        }
        else issues.push({target:path+' '+paint,file:path,mode,severity:'warning',code:'unresolved-paint'});
      }
      if(worst && worst.ratio<thresholds.ui) issues.push({target:path,file:path,mode,...worst,code:'svg-contrast',
        severity:classification==='multi-color'||classification==='unknown'||/prefers-color-scheme/i.test(markup)?'warning':'error'});
    }
    return result;
  }
  return {audit,current:{light:contexts.light.current,dark:contexts.dark.current}};
}
