// Renders the credit label of every aerial service to a small PNG and writes
// them, base64, to src/lib/aerial/labels.json. Run after editing the provider
// list: `node scripts/make-aerial-labels.mjs`. Done ahead of time because the
// serverless runtime has no fonts, so text drawn there comes out as boxes.
import fs from 'node:fs';
import sharp from 'sharp';
const src = fs.readFileSync('src/lib/aerial/providers.ts', 'utf8');
const credits = new Set([
  ...[...src.matchAll(/credit: '([^']+)'/g)].map(m => m[1]),
  ...[...src.matchAll(/\bde\('\w+', '([^']+)'/g)].map(m => `© GeoBasis-DE / ${m[1]}`),
]);
const out = {};
for (const credit of [...credits].sort()) {
  const text = `Aerial view · ${credit}`.replace(/&/g, '&amp;');
  const img = await sharp({ text: { text: `<span foreground="white">${text}</span>`, font: 'Segoe UI, sans-serif', rgba: true, dpi: 120 } }).png().toBuffer();
  const { width, height } = await sharp(img).metadata();
  const w = width + 28, h = height + 14;
  const pill = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><rect width="${w}" height="${h}" rx="${h / 2}" fill="#000" fill-opacity=".5"/></svg>`);
  out[credit] = (await sharp(pill).composite([{ input: img, left: 14, top: 7 }]).png({ palette: true, colours: 32 }).toBuffer()).toString('base64');
}
fs.writeFileSync('src/lib/aerial/labels.json', JSON.stringify(out, null, 1) + '\n');
console.log(Object.keys(out).length, 'labels', fs.statSync('src/lib/aerial/labels.json').size, 'bytes');
