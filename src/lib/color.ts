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
function channel(s: string, max: number) {
  if (!/^[+-]?(?:\d*\.)?\d+(?:e[+-]?\d+)?%?$/.test(s)) return NaN;
  return clamp(s.endsWith('%') ? Number(s.slice(0,-1)) / 100 * max : Number(s), max);
}

export function parseColor(input: string): Color | undefined {
  const s = input.trim().toLowerCase();
  let hex = names.get(s) ?? /^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/.exec(s)?.[1];
  if (hex) {
    if (hex.length < 5) hex = hex.replace(/./g, '$&$&');
    const byte = (i: number) => parseInt(hex!.slice(i, i + 2), 16);
    return [byte(0), byte(2), byte(4), hex.length === 8 ? byte(6) / 255 : 1];
  }
  const fn = /^(rgb|hsl)a?\(([^()]*)\)$/s.exec(s);
  if (!fn) return;
  const body = fn[2].trim();
  const comma = body.includes(',');
  const parts = comma ? body.split(',').map(p => p.trim()) : body.split('/')[0].trim().split(/\s+/);
  const alpha = comma ? (parts.length === 4 ? parts.pop() : undefined) : body.split('/')[1]?.trim();
  if (parts.length !== 3 || body.split('/').length > 2) return;
  const a = alpha === undefined ? 1 : channel(alpha,1);
  if (!Number.isFinite(a)) return;
  if (fn[1] === 'rgb') {
    if (comma && new Set(parts.map(p => p.endsWith('%'))).size > 1) return;
    const [r,g,b] = parts.map(p => channel(p,255));
    if ([r,g,b].every(Number.isFinite)) return [r,g,b,a];
    return;
  }
  const hue = /^([+-]?(?:\d*\.)?\d+)(deg|turn|grad|rad)?$/.exec(parts[0]);
  if (!hue || !parts[1].endsWith('%') || !parts[2].endsWith('%')) return;
  const units: Record<string,number> = {deg:1, turn:360, grad:0.9, rad:180/Math.PI};
  const h = ((Number(hue[1]) * units[hue[2] ?? 'deg']) % 360 + 360) % 360;
  const sat = channel(parts[1],1), l = channel(parts[2],1);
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

export const thresholds = { ui: 3, normal: 4.5, aaa: 7 } as const;
export function grade(ratio: number) {
  return ratio >= thresholds.aaa ? 'AAA' : ratio >= thresholds.normal ? 'AA'
    : ratio >= thresholds.ui ? 'AA large' : 'FAIL';
}

export function cssColor(c: Color) {
  return `rgba(${c.map(x => Number(x.toFixed(6))).join(',')})`;
}
