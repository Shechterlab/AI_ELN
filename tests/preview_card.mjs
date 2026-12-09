/* The picture a chat or mail program shows next to a link to the site (the Open Graph image).

     node tests/preview_card.mjs /path/to/AI_ELN        writes docs/img/preview.png, 1200 x 630

   The words and colours come from docs/lab.yaml and the logo it names, so after editing lab.yaml run this
   again. The title and description that go with the picture are the og: tags in the <head> of
   docs/index.html, docs/guide.html and docs/app/index.html; a link preview does not run scripts, so those
   are written out there and tests/test_site.py checks them against lab.yaml.
   What matters sits in the middle 630 x 630, because some programs crop the picture to a square. */
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const { chromium } = createRequire(import.meta.url)('playwright');
const REPO = process.argv[2] || '.';
const DOCS = path.join(REPO, 'docs');

const lab = {};
for (const line of fs.readFileSync(path.join(DOCS, 'lab.yaml'), 'utf8').split('\n')) {
  const m = /^([a-z_]+):\s*(.*)$/.exec(line);
  if (!m) continue;
  let value = m[2].trim();
  const quoted = /^(['"])(.*?)\1/.exec(value);
  value = quoted ? quoted[2] : value.replace(/\s+#.*$/, '');
  lab[m[1]] = value;
}
const esc = (s) => String(s || '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const logo = fs.readFileSync(path.join(DOCS, lab.logo || 'assets/shechterlab-icon.svg'), 'utf8').replace(/<\?xml[^>]*\?>/, '');
const site = (lab.site_url || '').replace(/^https?:\/\//, '').replace(/\/$/, '');
/* the product name on two lines when it is long, so it fits the middle square */
const words = (lab.product_name || 'Lab notebook').split(' ');
const cut = Math.ceil(words.length / 2);
const title = (lab.product_name || '').length > 14 && words.length > 1
  ? `${esc(words.slice(0, cut).join(' '))}<br>${esc(words.slice(cut).join(' '))}` : esc(lab.product_name);

const html = `<!doctype html><html><head><meta charset="utf-8">
<link rel="stylesheet" href="${esc(lab.font_stylesheet || '')}">
<style>
  * { box-sizing: border-box; margin: 0; }
  body { width: 1200px; height: 630px; background: #f6f9fa; color: #111827; font-family: '${lab.font_body || 'Inter'}', system-ui, sans-serif;
    display: flex; flex-direction: column; align-items: center; }
  .bar { width: 100%; height: 26px; background: ${lab.color_primary || '#155e75'}; border-bottom: 7px solid ${lab.color_accent || '#c2410c'}; }
  .mid { width: 630px; flex: 1; display: flex; flex-direction: column; align-items: center; justify-content: center; text-align: center; padding-bottom: 6px; }
  .logo svg { width: 104px; height: 104px; display: block; }
  .lab { margin-top: 12px; font-size: 27px; font-weight: 600; color: ${lab.color_primary || '#155e75'}; letter-spacing: 0.01em; }
  h1 { margin-top: 14px; font-family: '${lab.font_heading || 'IBM Plex Serif'}', Georgia, serif; font-weight: 500; font-size: 82px; line-height: 1.04; letter-spacing: -0.015em; }
  p { margin-top: 24px; font-size: 28px; line-height: 1.35; color: #374151; max-width: 600px; }
  .path { margin-top: 26px; font-family: '${lab.font_mono || 'IBM Plex Mono'}', ui-monospace, monospace; font-size: 20px; color: ${lab.color_primary || '#155e75'};
    background: ${lab.color_wash || '#ecf7f9'}; border: 1px solid #c7d4d9; border-radius: 999px; padding: 8px 22px; white-space: nowrap; }
  .foot { width: 100%; text-align: center; padding: 0 0 22px; font-size: 20px; color: #5f6f78; }
</style></head><body>
  <div class="bar"></div>
  <div class="mid">
    <div class="logo">${logo}</div>
    <div class="lab">${esc(lab.lab_name)}</div>
    <h1>${title}</h1>
    <p>Experiments, figures and manuscripts as plain files in a folder of your own.</p>
    <div class="path">JSRe0002_KCl-titration/1-notes/JSRe0002.md</div>
  </div>
  <div class="foot">${esc(site)}</div>
</body></html>`;

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1200, height: 630 }, deviceScaleFactor: 1, colorScheme: 'light' });
await page.setContent(html, { waitUntil: 'networkidle' });
await page.evaluate(() => document.fonts.ready);
const out = path.join(DOCS, 'img', 'preview.png');
await page.screenshot({ path: out, clip: { x: 0, y: 0, width: 1200, height: 630 } });
await browser.close();
console.log(`wrote ${out} (${fs.statSync(out).size} bytes)`);
