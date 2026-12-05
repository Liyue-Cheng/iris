// build/quill-source.svg is the approved vector master; other assets are generated.
// Regenerate app tile, wordmark, PNG/ICO and review sheet: npm run gen:icons
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Resvg } from '@resvg/resvg-js';
import pngToIco from 'png-to-ico';
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const file = (name) => resolve(root, 'build', name);
const body = (name) => readFileSync(file(name), 'utf8').replace(/^[\s\S]*?<svg[^>]*>/, '').replace(/<\/svg>\s*$/, '').replace(/<!--[\s\S]*?-->/g, '').replace(/<title>[\s\S]*?<\/title>/g, '').trim();
const wrap = (content, vb = '0 0 512 512') => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${vb}" role="img" aria-label="Iris"><title>Iris</title>${content}</svg>\n`;
// The traced source contains a black exterior, an ivory tile, then artwork.
const source = readFileSync(file('quill-source.svg'), 'utf8');
const strokeGroup = source.match(/<g[\s\S]*?<\/g>/)[0];
const fills = [...source.slice(source.indexOf('</g>') + 4).matchAll(/<path\b[^>]*\/>/g)].map(m => m[0]);
if (fills.length !== 38 || !fills[0].includes('fill="#000000"') || !fills[1].includes('fill="#fdf8f7"')) {
  throw new Error('Source structure changed; review background and ornament selection before deriving assets.');
}
// Drop only the tile's boundary stroke; scale tracing seam strokes with artwork.
const strokes = strokeGroup.replace(/<path\b[^>]*\/>/, '').replace(/ vector-effect="non-scaling-stroke"/g, '');
const scale = content => `<g transform="scale(${512 / 1254})">${content}</g>`;
const mark = scale(strokes + fills.slice(2).join(''));
const tile = scale(strokes + fills.slice(1).join(''));
// Foreground paths retain the approved contour. Omit the two stars and ink swoosh.
const mono = scale(fills.filter((_, i) => i >= 2 && ![9, 24, 36].includes(i)).map(p => p.replace(/fill="[^"]*"/, 'fill="currentColor" stroke="currentColor" stroke-width="6"')).join(''));
writeFileSync(file('mark.svg'), wrap(mark));
writeFileSync(file('mark-mono.svg'), wrap(mono));
const word = `<g transform="scale(.390625)">${mark}</g><text x="208" y="138" font-family="Segoe UI,sans-serif" font-size="120" font-weight="600" letter-spacing="-2" fill="#a794d5">Iris</text>`;
writeFileSync(file('icon.svg'), wrap(tile));
writeFileSync(file('wordmark.svg'), wrap(word, '0 0 560 200'));
const png = (content, size) => new Resvg(wrap(content), { fitTo: { mode: 'width', value: size } }).render().asPng();
writeFileSync(file('icon.png'), png(tile, 512));
writeFileSync(file('icon.ico'), await pngToIco([16, 24, 32, 48, 64, 128, 256].map(s => png(tile, s))));
// Vite imports the generated SVG, so the UI always uses the same paths.
writeFileSync(resolve(root, 'src/renderer/components/layout/IrisMark.tsx'), `import irisMark from '../../../../build/mark.svg?url';\n\nexport function IrisMark({ className }: { className?: string }): JSX.Element {\n  return <img src={irisMark} className={className} alt="" aria-hidden="true" />;\n}\n`);
for (const size of [16, 32]) {
  writeFileSync(file(`trayTemplate${size === 32 ? '@2x' : ''}.png`), png(mono, size));
}
const nest = (content, x, y, size) => `<svg x="${x}" y="${y}" width="${size}" height="${size}" viewBox="0 0 512 512">${content}</svg>`;
let rows = '';
for (const [i, [label, content, bg, color]] of [
  ['App icon', tile, '#211e2c', '#fff'],
  ['Colour / light', mark, '#fcf8f7', '#272333'],
  ['Colour / dark', mark, '#211e2c', '#fff'],
  ['Mono / light', mono, '#fcf8f7', '#272333'],
  ['Mono / dark', mono, '#211e2c', '#fff'],
].entries()) {
  const y = 70 + i * 170;
  rows += `<g color="${color}"><rect x="0" y="${y}" width="960" height="170" fill="${bg}"/><text x="24" y="${y + 36}" fill="${color}">${label}</text>`;
  let x = 220;
  for (const size of [128, 64, 48, 32, 24, 16]) {
    rows += nest(content, x, y + 12 + (128 - size) / 2, size);
    rows += `<text x="${x}" y="${y + 158}" fill="${color}">${size}px</text>`;
    x += size + 38;
  }
  rows += '</g>';
}
const sheet = `<svg xmlns="http://www.w3.org/2000/svg" width="960" height="920" font-family="Segoe UI,sans-serif" font-size="14"><rect width="960" height="920" fill="#fcf8f7"/><text x="24" y="43" font-size="24" fill="#554563">Iris — rainbow quill / actual pixel sizes</text>${rows}</svg>`;
writeFileSync(file('preview.png'), new Resvg(sheet).render().asPng());
console.log('Generated icon.svg/png/ico, wordmark.svg, IrisMark.tsx and preview.png');
