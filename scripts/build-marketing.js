// Inlines the captured screenshots into the marketing page as data URIs.
//   node scripts/build-marketing.js
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const dir = path.join(root, 'marketing');
const version = require(path.join(root, 'package.json')).version;
const REPO = 'https://github.com/amanorsac/PDF-';

const dataUri = (file) =>
  'data:image/png;base64,' + fs.readFileSync(path.join(dir, 'screenshots', file)).toString('base64');

let html = fs.readFileSync(path.join(dir, 'page.template.html'), 'utf8');
const map = {
  '{{IMG_01}}': dataUri('01-editor.png'),
  '{{IMG_02}}': dataUri('02-annotations.png'),
  '{{IMG_03}}': dataUri('03-forms.png'),
  '{{IMG_04}}': dataUri('04-dark-mode.png'),
  '{{IMG_05}}': dataUri('05-organize.png'),
  '{{IMG_06}}': dataUri('06-protect.png'),
  '{{IMG_07}}': dataUri('07-convert.png'),
  // Swap these for your own hosted installer URLs when you have them.
  '{{URL_WIN}}': `${REPO}/releases`,
  '{{URL_MAC}}': `${REPO}/actions`,
  '{{URL_EXT}}': REPO,
  '{{URL_WEB}}': './web/',
  '{{VERSION}}': `v${version}`
};
for (const [k, v] of Object.entries(map)) html = html.split(k).join(v);

const leftover = html.match(/\{\{[A-Z0-9_]+\}\}/g);
if (leftover) { console.error('unreplaced placeholders:', leftover); process.exit(1); }

const out = path.join(dir, 'landing-page-standalone.html');
fs.writeFileSync(out, html);
console.log(`wrote ${out} (${(Buffer.byteLength(html) / 1024 / 1024).toFixed(2)} MB, images embedded)`);

// Second build: same page, but pointing at the screenshot files on disk.
let ext = fs.readFileSync(path.join(dir, 'page.template.html'), 'utf8');
const files = {
  '{{IMG_01}}': 'screenshots/01-editor.png',
  '{{IMG_02}}': 'screenshots/02-annotations.png',
  '{{IMG_03}}': 'screenshots/03-forms.png',
  '{{IMG_04}}': 'screenshots/04-dark-mode.png',
  '{{IMG_05}}': 'screenshots/05-organize.png',
  '{{IMG_06}}': 'screenshots/06-protect.png',
  '{{IMG_07}}': 'screenshots/07-convert.png',
  '{{URL_WIN}}': map['{{URL_WIN}}'],
  '{{URL_WEB}}': map['{{URL_WEB}}'],
  '{{URL_MAC}}': map['{{URL_MAC}}'],
  '{{URL_EXT}}': map['{{URL_EXT}}'],
  '{{VERSION}}': map['{{VERSION}}']
};
for (const [k, v] of Object.entries(files)) ext = ext.split(k).join(v);
const out2 = path.join(dir, 'landing-page.html');
fs.writeFileSync(out2, ext);
console.log(`wrote ${out2} (${Math.round(Buffer.byteLength(ext)/1024)} KB, images referenced)`);
