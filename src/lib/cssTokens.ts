import { composite, measureContrast, parseColor, thresholds, type Color, type Contrast } from './color.js';

export const modes = ['light','dark'] as const;
export type Mode = typeof modes[number];
export type Tokens = Record<string,string>;
export interface Themes { base: Tokens; light: Tokens; dark: Tokens }
export interface Issue extends Partial<Contrast> {
  severity: 'warning' | 'error' | 'info';
  code: string;
  target: string;
  file?: string;
  mode?: Mode;
}

type Scope = keyof Themes;
interface Block { media?: Mode; scopes: Scope[] }

// Track block boundaries outside quoted strings, comments and functions.
// Conditional media blocks constrain their children; arbitrary selectors do
// not promote a component's variables into the global theme.
export function parseTokens(css: string, themes: Themes = {base:{},light:{},dark:{}}): Themes {
  const stack: Block[] = [{scopes:[]}];
  let text = '', depth = 0;
  function declaration() {
    const match = /^(--[\w-]+)\s*:\s*(.+)$/s.exec(text.trim());
    if (match) for (const key of stack.at(-1)!.scopes)
      themes[key][match[1]] = match[2].replace(/\s*!important\s*$/i,'').trim();
  }
  for(let i=0;i<css.length;i++) {
    const ch=css[i];
    if (ch==='/' && css[i+1]==='*') {
      const end = css.indexOf('*/',i+2);
      if(end<0) break;
      i=end+1; text+=' '; continue;
    }
    if (!depth && ch==='/' && css[i+1]==='/') {
      i=css.indexOf('\n',i+2);
      if(i<0) break;
      continue;
    }
    if (ch==='"' || ch==="'") {
      const start=i;
      while (++i<css.length && css[i]!==ch) if(css[i]==='\\') i++;
      text+=css.slice(start,i+1); continue;
    }
    if(ch==='(') depth++;
    if(ch===')') depth=Math.max(0,depth-1);
    if(depth || !'{};'.includes(ch)) { text+=ch; continue }
    if(ch==='{') {
      const parent=stack.at(-1)!;
      const selector=text.trim();
      const media = /^@media\b.*?prefers-color-scheme\s*:\s*(dark|light)\b/is.exec(selector)?.[1]?.toLowerCase() as Mode | undefined;
      const scopes: Scope[]=[];
      if(media && parent.scopes.length) scopes.push(media);
      else for(const item of selector.split(',')) {
        const part=item.trim();
        const explicit=/^(?::root|html|body|&)?(?:\.(dark|light)|\[data-theme\s*=\s*["']?(dark|light)["']?\s*\])$/i.exec(part);
        const scope=(explicit?.[1] ?? explicit?.[2])?.toLowerCase() as Mode | undefined;
        if(scope && (!parent.media || parent.media===scope)) scopes.push(scope);
        if(/^(html|:root)$/i.test(part)) scopes.push(parent.media ?? 'base');
      }
      stack.push({media:media ?? parent.media,scopes});
    } else {
      declaration();
      if(ch==='}' && stack.length>1) stack.pop();
    }
    text='';
  }
  return themes;
}

// Include references inside fallbacks when identifying invalid CSS cycles.
export function resolver(tokens: Tokens) {
  const invalid = new Set<string>(), visited = new Set<string>();
  const path: string[]=[];
  function visit(key: string) {
    const at=path.indexOf(key);
    if(at>=0) { for(const k of path.slice(at)) invalid.add(k); return }
    if(visited.has(key) || tokens[key]===undefined) return;
    if(path.length>=128) { invalid.add(key); return }
    path.push(key);
    for(const m of tokens[key].matchAll(/\bvar\(\s*(--[\w-]+)/gi)) visit(m[1]);
    path.pop();
    visited.add(key);
  }
  for(const key of Object.keys(tokens)) visit(key);
  const cache = new Map<string,string|undefined>();
  function expand(input: string, level=0): string|undefined {
    if(level>128) return;
    const re=/\bvar\(/gi;
    let output='', start=0, match;
    while((match=re.exec(input))) {
      let depth=1, i=re.lastIndex;
      for(;i<input.length && depth;i++) {
        if(input[i]==='(') depth++;
        if(input[i]===')') depth--;
      }
      if(depth) return;
      const args=input.slice(re.lastIndex,i-1);
      const comma=args.indexOf(',');
      const key=(comma<0 ? args : args.slice(0,comma)).trim();
      if(!/^--[\w-]+$/.test(key)) return;
      if(!cache.has(key) && !invalid.has(key) && tokens[key]!==undefined)
        cache.set(key, expand(tokens[key],level+1));
      const value=cache.get(key) ?? (comma<0 ? undefined : expand(args.slice(comma+1),level+1));
      if(value===undefined) return;
      output+=input.slice(start,match.index)+value;
      if(output.length>65536) return;
      start=re.lastIndex=i;
    }
    return (output+input.slice(start)).trim();
  }
  return (value:string)=>expand(value);
}

const fgWords = /^(?:text|fg|foreground|ink|label|icon|border|outline|stroke|content)$/;
const bgWords = /^(?:bg|background|surface|canvas|paper)$/;
function words(key:string) {
  return key.replace(/([a-z])([A-Z])/g,'$1-$2').toLowerCase().split(/[-_]+/).filter(Boolean);
}
function group(key:string) {
  return words(key).filter(w=>!fgWords.test(w) && !bgWords.test(w) && w!=='color').join('-');
}
export interface Pair {
  foreground:string;
  background:string;
  minimum:number;
  light?: Contrast & {fg:Color;bg:Color};
  dark?: Contrast & {fg:Color;bg:Color};
}
export interface Options { lightBg?:string; darkBg?:string; apca?:boolean; allowColors?:string[] }
export const defaults={light:'#ffffff', dark:'#0f172a'};

export function normalizeAllowColors(colors?: string[]) {
  const allowed = new Set<string>();
  for (const raw of colors ?? []) {
    const parsed = parseColor(raw);
    if (!parsed) throw new Error(`Invalid --allow-color: ${raw} (use a CSS color like #0057ff or rgb(0, 87, 255))`);
    allowed.add(String(parsed));
  }
  return allowed;
}

export function analyzeThemes(themes:Themes, options:Options={}) {
  const allowed = normalizeAllowColors(options.allowColors);
  const issues: Issue[]=[];
  const keys=[...new Set([...Object.keys(themes.base),...Object.keys(themes.light),...Object.keys(themes.dark)])].sort();
  const foregrounds=keys.filter(k=>words(k).some(w=>fgWords.test(w)));
  const surfaces=keys.filter(k=>!foregrounds.includes(k) && words(k).some(w=>bgWords.test(w)));
  const preferred=['--background','--bg','--color-background','--color-bg','--surface','--canvas'];
  const primary=preferred.find(k=>surfaces.includes(k)) ?? surfaces.find(k=>!group(k)) ?? surfaces[0];
  const relevant=new Set([...foregrounds,...surfaces]);
  function theme(mode:Mode) {
    const raw={...themes.base,...themes[mode]};
    const resolve=resolver(raw);
    const colors:Record<string,Color>={};
    for(const k of keys) {
      const value=resolve(`var(${k})`);
      const color=value && parseColor(value);
      if(color) colors[k]=color;
      else if(relevant.has(k)) issues.push({severity:'warning',code:'unresolved-token',target:k,mode});
    }
    const override=options[mode==='light'?'lightBg':'darkBg'];
    const canvas=parseColor(defaults[mode])!;
    const bg=override===undefined ? colors[primary] ?? canvas : parseColor(override);
    if(!bg) throw new Error(`Invalid --${mode}-bg: ${override} (use a CSS color like #ffffff or #0f172a)`);
    return {colors,background:composite(bg,canvas),source:override!==undefined?'override':colors[primary]?primary:'default'};
  }
  const light=theme('light'), dark=theme('dark');
  for(const k of relevant) {
    if((k in themes.base || k in themes.light) && !(k in themes.dark) &&
      (!dark.colors[k] || String(light.colors[k])===String(dark.colors[k])))
      issues.push({severity:'warning',code:'missing-dark-override',target:k,mode:'dark'});
  }

  const pairs:Pair[]=[];
  for(const foreground of foregrounds) {
    const matched=surfaces.filter(k=>group(k)===group(foreground));
    // Unqualified text is commonly shared by all surfaces.
    const backgrounds=!group(foreground) && surfaces.length ? surfaces :
      matched.length ? matched : [primary ?? '(canvas)'];
    const minimum=words(foreground).some(w=>/^(icon|border|outline|stroke)$/.test(w))?thresholds.ui:thresholds.normal;
    for(const background of backgrounds) {
      const pair:Pair={foreground,background,minimum};
      for(const mode of modes) {
        const {colors,background:canvas}=mode==='light'?light:dark;
        const fg=colors[foreground], surface=colors[background];
        if(!fg || (!surface && background!=='(canvas)')) continue;
        const bg=background===primary || !surface ? canvas : composite(surface,canvas);
        const measurement=measureContrast(fg,bg,options.apca);
        pair[mode]={fg,bg,...measurement};
        if(measurement.ratio<minimum) issues.push({severity:allowed.has(String(fg))?'info':'error',
          code:allowed.has(String(fg))?'allowed-color':measurement.ratio===1?'collision':'low-contrast',
          target:`${foreground} / ${background}`,mode,...measurement});
      }
      pairs.push(pair);
    }
  }
  return {light,dark,pairs,issues};
}
