// Raster master: build/rainbow-source.png. No tracing or vector conversion.
// Original quill assets live in build/quill; regenerate with gen-quill-icons.mjs.
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { Resvg } from '@resvg/resvg-js';
import pngToIco from 'png-to-ico';

// Use the PNG codec already owned by our ICO converter.
const require = createRequire(import.meta.url);
const { PNG } = createRequire(require.resolve('png-to-ico'))('pngjs');
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const file = name => resolve(root, 'build', name);
const source = PNG.sync.read(readFileSync(file('rainbow-source.png')));
const { width, height, data } = source;
if (width !== height) throw new Error('The icon master must be square.');

// Remove only dark pixels connected to the outside. The pale tile is opaque.
// Recover antialiased edges from their black matte using the ivory tile's
// approximate foreground level (246), retaining the original rounded contour.
const visited = new Uint8Array(width * height);
const queue = [];
const add = (x, y) => {
  if (x < 0 || y < 0 || x >= width || y >= height) return;
  const index = y * width + x;
  if (visited[index]) return;
  visited[index] = 1;
  const offset = index * 4;
  if (Math.max(data[offset], data[offset + 1], data[offset + 2]) >= 235) return;
  queue.push(index);
};
for (let x = 0; x < width; x++) { add(x, 0); add(x, height - 1); }
for (let y = 0; y < height; y++) { add(0, y); add(width - 1, y); }
for (let head = 0; head < queue.length; head++) {
  const index = queue[head];
  const x = index % width;
  const y = Math.floor(index / width);
  add(x - 1, y); add(x + 1, y); add(x, y - 1); add(x, y + 1);
}
for (const index of queue) {
  const offset = index * 4;
  const peak = Math.max(data[offset], data[offset + 1], data[offset + 2]);
  const alpha = peak < 35 ? 0 : Math.min(1, peak / 246);
  for (let c = 0; c < 3; c++) data[offset + c] = alpha ? Math.min(255, Math.round(data[offset + c] / alpha)) : 0;
  data[offset + 3] = Math.round(alpha * 255);
}
// Trim the removed matte before resizing so the tile fills the entire icon.
let left = width, top = height, right = -1, bottom = -1;
for (let y = 0; y < height; y++) {
  for (let x = 0; x < width; x++) {
    if (!data[(y * width + x) * 4 + 3]) continue;
    left = Math.min(left, x); right = Math.max(right, x);
    top = Math.min(top, y); bottom = Math.max(bottom, y);
  }
}
if (right < left) throw new Error('The icon master has no visible content.');
const cropped = new PNG({ width: right - left + 1, height: bottom - top + 1 });
PNG.bitblt(source, cropped, left, top, cropped.width, cropped.height, 0, 0);
console.log(`Trimmed ${width}x${height} master to ${cropped.width}x${cropped.height} at (${left}, ${top}); scaled to fill each icon.`);
const uri = `data:image/png;base64,${PNG.sync.write(cropped).toString('base64')}`;
const tile = (x, y, size) => `<image href="${uri}" x="${x}" y="${y}" width="${size}" height="${size}" preserveAspectRatio="none"/>`;
const render = (content, w, h = w) => new Resvg(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}">${content}</svg>`).render().asPng();
const png = size => render(tile(0, 0, size), size);
writeFileSync(file('icon.png'), png(512));
writeFileSync(file('icon.ico'), await pngToIco([16, 24, 32, 48, 64, 128, 256].map(png)));
writeFileSync(file('wordmark.png'), render(`${tile(0, 0, 200)}<text x="208" y="138" font-family="Segoe UI,sans-serif" font-size="120" font-weight="600" letter-spacing="-2" fill="#a794d5">Iris</text>`, 560, 200));
let sheet = '<rect width="960" height="420" fill="#fcf8f7"/><text x="24" y="42" font-size="24" fill="#554563">Iris — rainbow halo / actual pixel sizes</text>';
for (const [row, bg, fg] of [[0, '#fcf8f7', '#272333'], [1, '#211e2c', '#ffffff']]) {
  const y = 70 + row * 170;
  sheet += `<rect y="${y}" width="960" height="170" fill="${bg}"/><text x="24" y="${y + 36}" fill="${fg}">${row ? 'Dark' : 'Light'}</text>`;
  let x = 220;
  for (const size of [128, 64, 48, 32, 24, 16]) {
    sheet += tile(x, y + 12 + (128 - size) / 2, size);
    sheet += `<text x="${x}" y="${y + 158}" fill="${fg}">${size}px</text>`;
    x += size + 38;
  }
}
writeFileSync(file('preview.png'), render(`<g font-family="Segoe UI,sans-serif" font-size="14">${sheet}</g>`, 960, 420));
console.log('Generated raster icon.png, icon.ico, wordmark.png and preview.png; quill assets preserved.');
