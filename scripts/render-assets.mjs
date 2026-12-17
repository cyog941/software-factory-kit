/**
 * Renders assets/social-preview.png from its SVG source: npm run assets
 *
 * GitHub accepts only raster images as a repository's social preview. Everything else uses the SVG
 * files directly. The type comes from the fonts of the machine that runs this, so look at the result
 * before you commit it.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { URL, fileURLToPath } from 'node:url';
import { Resvg } from '@resvg/resvg-js';

const asset = (name) => fileURLToPath(new URL(`../assets/${name}`, import.meta.url));

const image = new Resvg(readFileSync(asset('social-preview.svg'), 'utf8'), { font: { loadSystemFonts: true } }).render();
if (image.width !== 1280 || image.height !== 640) {
  throw new Error(`social-preview.svg must be 1280x640, but it renders at ${image.width}x${image.height}.`);
}
const png = image.asPng();
writeFileSync(asset('social-preview.png'), png);
console.log(`assets/social-preview.png  ${image.width}x${image.height}  ${Math.round(png.length / 1024)} KB`);
