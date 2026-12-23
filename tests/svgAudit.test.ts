import {it,expect} from 'vitest';
import {inlineSvgs,inspectSvg} from '../src/index.js';

it.each([
  ['#000','monochrome-dark'],['#222','monochrome-dark'],['black','monochrome-dark'],
  ['#eee','monochrome-light'],['white','monochrome-light'],['#fff','monochrome-light'],
  ['var(--icon)','theme-aware'],['currentColor','theme-aware'],['#fc0','multi-color']
])('classifies %s',(paint,classification)=>{
  const svg=inspectSvg(`<svg><path fill="${paint}"/></svg>`);
  expect(svg.classification).toBe(classification);
  expect(Boolean(svg.replacement)).toBe(classification.startsWith('monochrome'));
  if(classification==='theme-aware') expect(svg.skipReason).toBe('already theme-aware');
});

it('isolates nested and adjacent inline snippets, including JSX',()=>{
  const snippets=inlineSvgs(`<!-- <svg/> --><svg width={16}><svg><path fill={'#222'}/></svg></svg>
    <svg {...props}><path fill="none" style={{stroke: 'white'}} strokeWidth={2}/></svg><svg/>`);
  expect(snippets).toHaveLength(3);
  const icons=snippets.map(s=>inspectSvg(s,'Icon.tsx',true));
  expect(icons[0].classification).toBe('monochrome-dark');
  expect(icons[1].classification).toBe('monochrome-light');
  expect(icons[1].markup).toContain('stroke-width="2"');
  expect(icons.every(i=>!i.replacement)).toBe(true);
});

it('normalizes equivalent paints, preserving metadata, comments, whitespace and none',()=>{
  const svg=`\ufeff<svg aria-label="fill='#111'">\r\n<!-- fill="black" -->\r\n<g fill = 'black'>
    <path stroke="none"/><path fill="none" stroke="#000000"/></g></svg>`;
  const fixed=inspectSvg(svg).replacement;
  expect(fixed).toBe(svg.replace("= 'black'","= 'currentColor'").replace('#000000','currentColor'));
  expect(inspectSvg(fixed!).replacement).toBeUndefined();
});

it.each([
  '<mask/>','<filter/>','<linearGradient/>','<radialGradient/>','<image/>','<symbol/>','<use/>',
  '<foreignObject/>','<text>hello</text>','<script/>','<style/>','<path fill="white"/>',
  '<path stroke="currentColor"/>','<g class="a"/>','<path opacity=".3"/>','<path onclick="run()"/>',
  '<path fill="url(#x)"/>','<path style="fill:black"/>','<title>Logo</title>','<path fill="var(--a)"/>',
  '<path fill="unknown"/>','<g>','<path/>'.repeat(14)
])('declines complex or ambiguous source %s',element=>{
  expect(inspectSvg(`<svg fill="black"><path/>${element}</svg>`).replacement).toBeUndefined();
});

it('avoids implicit fill, alpha, brands and invalid XML',()=>{
  for(const attr of ['stroke="black"','fill="#000a"','fill="black" fill="black"'])
    expect(inspectSvg(`<svg><path ${attr}/></svg>`).replacement).toBeUndefined();
  expect(inspectSvg('<svg fill="#000"><path/></svg>','logo.svg').replacement).toBeUndefined();
});
it('classifies gradients and style blocks',()=>{
  expect(inspectSvg('<svg><linearGradient><stop stop-color="#fff"/></linearGradient></svg>').classification).toBe('multi-color');
  expect(inspectSvg('<svg><style>@media(prefers-color-scheme:dark){path{fill:white}}</style><path/></svg>').classification).toBe('theme-aware');
  expect(inspectSvg('<svg><path style="fill:#000;stroke:#fff"/></svg>').classification).toBe('multi-color');
});
