/* The pictures in docs/img, taken from the practice notebooks in sandbox/. Run it after the page changes:
     node tests/screenshots.mjs [OUTDIR]      (needs the playwright package; default docs/img) */
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { REPO, serveDocs } from './e2e_lib.mjs';

const { chromium } = createRequire(import.meta.url)('playwright');
const OUT = path.resolve(process.argv[2] || path.join(REPO, 'docs', 'img'));
const { server, base } = await serveDocs();
const lab = 'Lab notebooks';
const files = {};
(function walk(dir, prefix) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name === '__pycache__') continue;
    if (e.isDirectory()) walk(path.join(dir, e.name), `${prefix}${e.name}/`);
    else files[prefix + e.name] = fs.readFileSync(path.join(dir, e.name)).toString('base64');
  }
})(path.join(REPO, 'sandbox'), '');
for (const p of Object.keys(files)) if (!/^(alex|jordan)\//.test(p)) delete files[p];

const W = 1180;
const browser = await chromium.launch();
const context = await browser.newContext({ viewport: { width: W, height: 1010 }, deviceScaleFactor: 2, colorScheme: 'light', serviceWorkers: 'block' });
const page = await context.newPage();
const settle = async () => {
  await page.waitForFunction(() => !document.querySelector('#main').hasAttribute('aria-busy'));
  await page.waitForTimeout(300);
};
const open = async (hash) => { await page.evaluate((h) => { location.hash = h; }, hash); await page.waitForTimeout(200); await settle(); };
/* no taller than `most`, and no taller than the page */
const shot = async (name, most) => {
  await page.mouse.move(W - 5, 5);
  const height = Math.min(most, await page.evaluate(() => document.documentElement.scrollHeight));
  await page.screenshot({ path: path.join(OUT, `${name}.png`), fullPage: true, clip: { x: 0, y: 0, width: W, height } });
};

await page.goto(`${base}/app/`);
await page.waitForSelector('text=Start a new notebook');
await page.waitForTimeout(400);
await shot('start', 520);
await page.evaluate(async ({ root, all }) => {
  const top = await navigator.storage.getDirectory();
  for (const [p, b64] of Object.entries(all)) {
    let dir = await top.getDirectoryHandle(root, { create: true });
    const parts = p.split('/');
    for (const part of parts.slice(0, -1)) dir = await dir.getDirectoryHandle(part, { create: true });
    const w = await (await dir.getFileHandle(parts[parts.length - 1], { create: true })).createWritable();
    await w.write(Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)));
    await w.close();
  }
}, { root: lab, all: files });
await page.goto(`${base}/app/?store=opfs&name=${encodeURIComponent(lab)}`);
await page.waitForSelector('#lab-hits table');
await settle();
await shot('notebooks', 760);
await page.locator('a.tile', { hasText: 'Alex Example' }).click();
await settle();
await page.getByText('Edit this notebook').first().click();
await settle();
await open('#/');
await shot('home', 1010);
await open('#/new/experiment');
await page.fill('#n-title', 'SNRPB chromatin retention after PRMT5 inhibition: KCl titration');
await page.fill('#n-project', 'PRMT5-ChromatinRelease');
await page.fill('#n-protocol', 'P_CellularFractionation, P_WesternBlot');
for (const id of ['ALXc0001', 'ALXa0001']) await page.check(`input[name="samples"][value="${id}"]`);
await page.evaluate(() => document.activeElement && document.activeElement.blur());
await shot('new-experiment', 620);
page.once('dialog', (d) => d.accept()); // the filled-in form
await open('#/note/ALXe0002');
await shot('note', 1760);
await open('#/plot/ALXe0005');
await shot('plot', 760);
/* what GEO answered for GSE68379 on 2026-12-25, so that the picture does not need the internet */
const geo = { 'GSE68379_series_matrix.txt.gz': 54342, 'GSE68379_Matrix.Signal.Intensities.txt.gz': 8238428815, 'GSE68379_Matrix.processed.txt.gz': 4100066134, 'GSE68379_RAW.tar': 9020579840, 'filelist.txt': 0 };
await context.route(/ncbi\.nlm\.nih\.gov/, (route) => {
  const url = route.request().url();
  const name = url.split('/').pop();
  const links = (list) => list.map((x) => `<a href="${x}">${x}</a>`).join('');
  const body = url.includes('acc.cgi') ? ['^SERIES = GSE68379', '!Series_title = The landscape of pharmacogenomic interactions in human cancer', '!Series_status = Public on Jul 05 2016', '!Series_pubmed_id = 27397505',
    '!Series_sample_organism = Homo sapiens', '!Series_relation = BioProject: https://www.ncbi.nlm.nih.gov/bioproject/PRJNA282584', ''].join('\n')
    : url.endsWith('/matrix/') ? links(Object.keys(geo).slice(0, 1)) : url.endsWith('/suppl/') ? links(Object.keys(geo).slice(1)) : '';
  return route.fulfill({ body, headers: { 'access-control-allow-origin': '*', ...(name in geo ? { 'content-length': String(geo[name]) } : {}) } });
});
await open('#/dataset/ALXe0004?accession=GSE68379');
await shot('dataset', 800);
await open('#/note/ALXf0001');
await shot('figure', 1900);
const paper = Object.keys(files).map((p) => /^alex\/Manuscripts\/(M_[^/]+)\//.exec(p)).find(Boolean)[1];
await open(`#/note/${paper}`);
await shot('manuscript', 1650);
await open('#/adopt');
await shot('adopt', 640);
await page.goto(pathToFileURL(path.join(REPO, 'sandbox', 'alex', 'Contents.html')).href);
await page.waitForTimeout(300);
await shot('contents', 900);
await browser.close();
server.close();
