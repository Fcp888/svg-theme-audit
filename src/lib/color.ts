/** Unrounded sRGB channels in [0,255], alpha in [0,1]. */
export type Color = readonly [number, number, number, number];

const names = new Map(Object.entries({
  black:'000', white:'fff', red:'f00', green:'008000', blue:'00f', gray:'808080',
  grey:'808080', silver:'c0c0c0', maroon:'800000', purple:'800080', fuchsia:'f0f',
  magenta:'f0f', lime:'0f0', olive:'808000', yellow:'ff0', navy:'000080', teal:'008080',
  aqua:'0ff', cyan:'0ff', orange:'ffa500', rebeccapurple:'639', pink:'ffc0cb',
  darkgray:'a9a9a9', darkgrey:'a9a9a9', lightgray:'d3d3d3', lightgrey:'d3d3d3',
  whitesmoke:'f5f5f5', ivory:'fffff0', snow:'fffafa', tomato:'ff6347', gold:'ffd700',
  coral:'ff7f50', indigo:'4b0082', violet:'ee82ee', transparent:'0000'
}));

const clamp = (n: number, max = 1) => Math.min(max, Math.max(0, n));
function numeric(s: string, percentScale: number) {
  if (!/^[+-]?(?:\d*\.)?\d+(?:e[+-]?\d+)?%?$/.test(s)) return NaN;
  const n = s.endsWith('%') ? Number(s.slice(0,-1)) / 100 * percentScale : Number(s);
  return Number.isFinite(n) ? n : NaN;
}
const channel = (s:string, max:number) => clamp(numeric(s,max),max);

function degrees(s:string) {
  const hue = /^([+-]?(?:\d*\.)?\d+(?:e[+-]?\d+)?)(deg|turn|grad|rad)?$/.exec(s);
  if (!hue) return NaN;
  const units: Record<string,number> = {deg:1, turn:360, grad:0.9, rad:180/Math.PI};
  return ((Number(hue[1]) * units[hue[2] ?? 'deg']) % 360 + 360) % 360;
}

// OKLCH -> OKLab -> LMS -> linear sRGB. Clip channels before gamma encoding.
function oklch([lightness,chroma,hue]:string[], alpha:number):Color|undefined {
  const L=channel(lightness,1), C=Math.max(0,numeric(chroma,0.4)), H=degrees(hue)*Math.PI/180;
  if (![L,C,H].every(Number.isFinite)) return;
  if (L===0 || L===1) return [255*L,255*L,255*L,alpha];
  const a=C*Math.cos(H), b=C*Math.sin(H);
  const l=(L+0.3963377774*a+0.2158037573*b)**3;
  const m=(L-0.1055613458*a-0.0638541728*b)**3;
  const s=(L-0.0894841775*a-1.2914855480*b)**3;
  const linear=[
    4.0767416621*l-3.3077115913*m+0.2309699292*s,
    -1.2684380046*l+2.6097574011*m-0.3413193965*s,
    -0.0041960863*l-0.7034186147*m+1.7076147010*s
  ];
  if (!linear.every(Number.isFinite)) return;
  const [red,green,blue]=linear.map(value=>{
    const x=clamp(value);
    return 255*(x<=0.0031308 ? 12.92*x : 1.055*x**(1/2.4)-0.055);
  });
  return [red,green,blue,alpha];
}

export function parseColor(input: string): Color | undefined {
  const s = input.trim().toLowerCase();
  let hex = names.get(s) ?? /^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/.exec(s)?.[1];
  if (hex) {
    if (hex.length < 5) hex = hex.replace(/./g, '$&$&');
    const byte = (i: number) => parseInt(hex!.slice(i, i + 2), 16);
    return [byte(0), byte(2), byte(4), hex.length === 8 ? byte(6) / 255 : 1];
  }
  const fn = /^(rgba?|hsla?|oklch)\(([^()]*)\)$/s.exec(s);
  if (!fn) return;
  const body = fn[2].trim();
  const comma = body.includes(',');
  const [channels,opacity,extra]=body.split('/');
  if (extra!==undefined || (comma && (opacity!==undefined || fn[1]==='oklch'))) return;
  // Outside interpolation CSS missing components resolve to zero.
  const parts = comma ? channels.split(',').map(p => p.trim()) :
    channels.trim().split(/\s+/).map(p=>p==='none'?'0':p);
  const alpha = comma && parts.length===4 ? parts.pop() : opacity?.trim();
  if (parts.length !== 3) return;
  const a = alpha === undefined ? 1 : !comma && alpha==='none' ? 0 : channel(alpha,1);
  if (!Number.isFinite(a)) return;
  if (fn[1] === 'oklch') return oklch(parts,a);
  if (fn[1].startsWith('rgb')) {
    if (comma && new Set(parts.map(p => p.endsWith('%'))).size > 1) return;
    const [r,g,b] = parts.map(p => channel(p,255));
    if ([r,g,b].every(Number.isFinite)) return [r,g,b,a];
    return;
  }
  if (comma && (!parts[1].endsWith('%') || !parts[2].endsWith('%'))) return;
  const h = degrees(parts[0]);
  const sat = channel(parts[1],100)/100, l = channel(parts[2],100)/100;
  if (![sat,l,h].every(Number.isFinite)) return;
  const component = (n: number) => {
    const k = (n + h / 30) % 12;
    return 255 * (l - sat * Math.min(l,1-l) * Math.max(-1, Math.min(k-3,9-k,1)));
  };
  return [component(0), component(8), component(4), a];
}

export function composite(fg: Color, bg: Color): Color {
  const base = bg[3] * (1-fg[3]), a = fg[3] + base;
  const mix = (i: number) => a ? (fg[i]*fg[3] + bg[i]*base)/a : 0;
  return [mix(0), mix(1), mix(2), a];
}

export function luminance([r,g,b]: Color) {
  function linear(channel: number) {
    const c = channel / 255;
    return c <= 0.04045 ? c/12.92 : ((c+0.055)/1.055)**2.4;
  }
  return 0.2126*linear(r) + 0.7152*linear(g) + 0.0722*linear(b);
}

export function contrastRatio(fg: Color, bg: Color) {
  if (bg[3] !== 1) throw new Error('Composite the surface over an opaque canvas first');
  const x = luminance(composite(fg,bg)), y = luminance(bg);
  return (Math.max(x,y)+0.05)/(Math.min(x,y)+0.05);
}

/** Informational APCA 0.0.98G Lc. Positive for dark foregrounds on light backgrounds. */
export function apcaLc(fg:Color,bg:Color) {
  if (bg[3]!==1) throw new Error('Composite the surface over an opaque canvas first');
  function brightness([r,g,b]:Color) {
    const y=0.2126729*(r/255)**2.4+0.7151522*(g/255)**2.4+0.072175*(b/255)**2.4;
    return y+Math.max(0,0.022-y)**1.414;
  }
  const ink=brightness(composite(fg,bg)), surface=brightness(bg);
  if (Math.abs(ink-surface)<0.0005) return 0;
  const signal=1.14*(ink<surface ? surface**0.56-ink**0.57 : surface**0.65-ink**0.62);
  return Math.abs(signal)<0.1 ? 0 : 100*(signal-Math.sign(signal)*0.027);
}

export interface Contrast {ratio:number;apcaLc?:number}
export function measureContrast(fg:Color,bg:Color,apca=false):Contrast {
  const result:Contrast={ratio:contrastRatio(fg,bg)};
  if (apca) result.apcaLc=apcaLc(fg,bg);
  return result;
}

export const thresholds = { ui: 3, normal: 4.5, aaa: 7 } as const;
export function grade(ratio: number) {
  return ratio >= thresholds.aaa ? 'AAA' : ratio >= thresholds.normal ? 'AA'
    : ratio >= thresholds.ui ? 'AA large' : 'FAIL';
}

export function cssColor(c: Color) {
  return `rgba(${c.map(x => Number(x.toFixed(6))).join(',')})`;
}
