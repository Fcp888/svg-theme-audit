import {expect,it} from 'vitest';
import {parseColor, composite, contrastRatio, grade, luminance, parseTokens, analyzeThemes, resolver, apcaLc} from '../src/index.js';

it.each([
  ['#AbC','#aabbcc'],['#1234','#11223344'],['#112233ff','#123'],
  ['rgb(255, 0, 0)','red'],['rgba(100% 0% 0% / 20%)','#f003'],
  ['rgb(0 0 100%)','blue'],['hsl(120, 100%, 50%)','lime'],
  ['hsla(-120deg,100%,50%,0.2)','#00f3'],['hsl(.5turn 100% 50%)','aqua'],
  ['hsl(200grad 100% 50%)','cyan'],['REBECCAPURPLE','#663399'],
  ['transparent','#0000'],['WHITE','#fff'],['rgba(300,-10,0,2)','red']
])('parses %s',(a,b)=>{
  expect(parseColor(a)).toBeDefined();
  expect(parseColor(a)).toEqual(parseColor(b));
});
it.each(['','#ggg','rgb(2,2)','rgb(0 0 0 0)','rgba(1,2,3,)','hsl(120,1,1)','var(--red)','__proto__','red; color: blue'])('rejects %s',s=>expect(parseColor(s)).toBeUndefined());

const black=parseColor('#000')!,white=parseColor('#fff')!;
it.each([
  ['hsl(-.5turn 100% 50%/20%)','#0ff3'],
  ['HSLA(3.141592653589793rad 100% 50% / .4)','#0ff6'],
  ['hsla(4.8e2deg 100% 50%)','lime'],
  ['hsl(120 1 1)','hsl(120 1% 1%)'],
  ['hsla(240 100 50% / 40%)','#00f6'],
  ['hsl(none 100% 50% / 120%)','red'],
  ['hsl(120 none none / none)','transparent'],
  ['oklch(0% 0 0)','black'],['OKLCH(1 0 none)','white'],
  ['oklch(120% 0.1 20 / .2)','#fff3']
])('handles modern components in %s',(input,expected)=>{
  expect(parseColor(input)).toEqual(parseColor(expected));
});

it.each([
  ['oklch(62.795536% 0.25768331 29.233885)',[255,0,0]],
  ['oklch(.86643961 .29482724 142.495339deg)',[0,255,0]],
  ['oklch(.45201372 .31321437 264.05202)',[0,0,255]],
  ['oklch(50% 0 0)',[99.086,99.086,99.086]],
  ['oklch(.5 .1 180)',[0,117.207,101.352]]
] as const)('converts and clips %s without rounding channels',(input,rgb)=>{
  const result=parseColor(input)!;
  rgb.forEach((value,i)=>expect(result[i]).toBeCloseTo(value,1));
  expect(result[3]).toBe(1);
});

it('resolves OKLCH tokens with percent chroma, wrapped hue and slash alpha',()=>{
  const audit=analyzeThemes(parseTokens(`:root{--bg:white;--triple:50% 25% -.5turn;
    --text:oklch(var(--triple) / 50%)}.dark{--bg:black;--text:hsla(0 0% 100% / .5)}`));
  const pair=audit.pairs[0];
  expect(pair.light?.fg).toEqual(parseColor('oklch(.5 .1 180 / .5)'));
  expect(pair.dark?.fg).toEqual([255,255,255,.5]);
  expect(pair.dark?.ratio).toBeCloseTo(contrastRatio([127.5,127.5,127.5,1],black));
  expect(parseColor('oklch(.5 -.2 20)')).toEqual(parseColor('oklch(.5 0 0)'));
});

it.each(['hsla(1 2% 3%, .5)','hsl(0 0% 0% /)','hsl(20x 0% 0%)','oklch(50%,0,0)',
  'oklch(.5 .1)','oklch(.5 .1 0 .5)','oklch(.5 0 90%)','oklch(1 nope 0)',
  'oklch(.5 0 0 / .5 / .2)','oklch(.5 1e309 0)','oklcha(0 0 0)'])(
  'rejects invalid color %s',input=>expect(parseColor(input)).toBeUndefined());

it('computes signed APCA Lc after compositing and suppresses very low contrast',()=>{
  expect(apcaLc(black,white)).toBeCloseTo(106.04,2);
  expect(apcaLc(white,black)).toBeCloseTo(-107.88,2);
  expect(apcaLc(white,white)).toBe(0);
  expect(apcaLc(parseColor('#fafafa')!,white)).toBe(0);
  expect(apcaLc([0,0,0,.5],white)).toBe(apcaLc([127.5,127.5,127.5,1],white));
  expect(()=>apcaLc(white,[0,0,0,.8])).toThrow(/opaque/);
});

it('uses WCAG sRGB coefficients and symmetric opaque contrast',()=>{
  expect(luminance(black)).toBe(0);
  expect(luminance(white)).toBe(1);
  expect(luminance(parseColor('red')!)).toBe(0.2126);
  expect(luminance([10.2,10.2,10.2,1])).toBeCloseTo(0.04/12.92,12);
  expect(contrastRatio(black,white)).toBe(21);
  expect(contrastRatio(white,black)).toBe(21);
  expect(contrastRatio(black,black)).toBe(1);
  expect(contrastRatio(parseColor('#777')!,white)).toBeCloseTo(4.47808945,7);
});
it('blends before luminance without rounding channels',()=>{
  const half=parseColor('rgba(0,0,0,.5)')!;
  expect(composite(half,white)).toEqual([127.5,127.5,127.5,1]);
  expect(composite(half,[255,255,255,.5])).toEqual([85,85,85,.75]);
  expect(contrastRatio(half,white)).toBeCloseTo(3.976653,6);
  expect(contrastRatio(parseColor('transparent')!,black)).toBe(1);
  expect(()=>contrastRatio(white,half)).toThrow(/opaque/);
});
it('never rounds up to a passing grade',()=>{
  expect([2.999,3,4.49999,4.5,6.999,7].map(grade)).toEqual(['FAIL','AA large','AA large','AA','AA','AAA']);
});

it.each(['html',':root','[data-theme="light"]',".light"])('recognizes light selector %s',scope=>{
  const {light}=analyzeThemes(parseTokens(scope+' { --text: red }'));
  expect(light.colors['--text']).toEqual(parseColor('red'));
});
it.each(['[data-theme="dark"]',"[data-theme='dark']",'.dark','html.dark',':root[data-theme=dark]'])('recognizes dark selector %s',scope=>{
  const t=analyzeThemes(parseTokens(':root {--bg:white} '+scope+'{--bg:black}'));
  expect(t.light.background).toEqual(white);
  expect(t.dark.background).toEqual(black);
});
it('separates explicit light values from base and media, ignoring local selectors and comments',()=>{
  const t=parseTokens(`/* :root{--fake:red} */
  :root, html { --text: black; --other: "};"; --bg: ivory; }
  .light{--bg:white} .dark-card{--bg:red}
  @media screen and (prefers-color-scheme: dark) {
    :root { --text: white !important; --bg: black }
    .thing {--bg: yellow}
  }
  // .dark{--bg:red}
  :root{--accent: blue}
  `);
  expect(t.dark).toEqual({'--text':'white','--bg':'black'});
  expect(t.light).toEqual({'--bg':'white'});
  expect(t.base).toEqual({'--other':'"};"','--text':'black','--bg':'ivory','--accent':'blue'});
});
it('expands aliases, channel lists and nested function fallbacks',()=>{
  const resolve=resolver({'--a':'var(--b)','--b':'var(--c, var(--d, rgb(1,2,3)))','--rgb':'12 34 56','--alpha':'50%'});
  expect(resolve('var(--a)')).toBe('rgb(1,2,3)');
  expect(resolve('rgb(var(--rgb) / var(--alpha))')).toBe('rgb(12 34 56 / 50%)');
  expect(resolve('var(--missing)')).toBeUndefined();
  expect(resolve('var(--a')).toBeUndefined();
});
it('invalidates all members of a cycle, allowing a consuming fallback',()=>{
  const resolve=resolver({'--a':'var(--b,red)','--b':'var(--a)','--c':'var(--c, red)','--d':'var(--b,black)'});
  for(const key of ['a','b','c']) expect(resolve('var(--'+key+')')).toBeUndefined();
  expect(resolve('var(--a, white)')).toBe('white');
  expect(resolve('var(--d)')).toBe('black');
});
it('pairs by role, warns on missing overrides and handles changing aliases',()=>{
  const t=analyzeThemes(parseTokens(`:root{--bg:white;--card-bg:#777;--card-text:#fff;--icon:#777;--text:var(--ink);--ink:black}
  .dark{--bg:black;--ink:white;--card-bg:white}`));
  expect(t.pairs.filter(p=>p.foreground==='--card-text').map(p=>p.background)).toEqual(['--card-bg']);
  expect(t.issues).toContainEqual(expect.objectContaining({code:'collision',mode:'dark',ratio:1}));
  expect(t.issues).toContainEqual(expect.objectContaining({code:'low-contrast',mode:'light',target:'--card-text / --card-bg'}));
  expect(t.issues.filter(i=>i.code==='missing-dark-override').map(i=>i.target)).toEqual(['--card-text','--icon']);
  expect(t.issues.some(i=>i.target==='--icon / --bg' && i.mode==='light')).toBe(false);
});
it('reports unsupported values and flattens translucent surfaces',()=>{
  const t=analyzeThemes(parseTokens(':root{--bg:rgb(0 0 0 / 50%);--text:var(--none)}'));
  expect(t.light.background).toEqual([127.5,127.5,127.5,1]);
  expect(t.pairs[0].light).toBeUndefined();
  expect(t.issues[0].code).toBe('unresolved-token');
});
