/* A public dataset into an experiment, and a figure beside a journal's limits, in headless Chromium.
     node tests/e2e_dataset.mjs [--shots DIR]
   The archive is the small server below: one GEO series with a good file, a file that never ends, and a list. */
import http from 'node:http';
import path from 'node:path';
import zlib from 'node:zlib';
import { createRequire } from 'node:module';
import { serveDocs, check, failures } from './e2e_lib.mjs';

const { chromium } = createRequire(import.meta.url)('playwright');
const shots = process.argv.includes('--shots') ? process.argv[process.argv.indexOf('--shots') + 1] : '';
const DATA = zlib.gzipSync(Buffer.alloc(300000, 'gene\t1\n'));
const FOLDER = '/ftp.ncbi.nlm.nih.gov/geo/series/GSE900nnn/GSE900001/';
let stuck = 0; // requests for the endless file that are still open
const archive = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  const send = (body, code = 200) => { res.writeHead(code, { 'Access-Control-Allow-Origin': '*', 'Content-Length': Buffer.byteLength(body) }); res.end(req.method === 'HEAD' ? undefined : body); };
  if (url.pathname.endsWith('/acc.cgi')) {
    send(url.searchParams.get('acc') === 'GSE900001' ? '^SERIES = GSE900001\n!Series_title = Test <b>of</b> methylation\n!Series_status = Public on Jul 05 2016\n!Series_sample_organism = Homo sapiens\n!Series_relation = SRA: https://www.ncbi.nlm.nih.gov/sra?term=SRP900001\n' : '<html>no</html>');
  } else if (url.pathname === `${FOLDER}matrix/`) send('<a href="GSE900001_series_matrix.txt.gz">x</a>');
  else if (url.pathname === `${FOLDER}suppl/`) send('<a href="GSE900001_big.txt.gz">x</a><a href="filelist.txt">x</a>');
  else if (url.pathname.endsWith('matrix.txt.gz')) send(DATA);
  else if (url.pathname.endsWith('filelist.txt')) send('a list\n');
  else if (url.pathname.endsWith('big.txt.gz')) {
    res.writeHead(200, { 'Access-Control-Allow-Origin': '*', 'Content-Length': 150000000 });
    if (req.method === 'HEAD') { res.end(); return; }
    stuck += 1;
    res.write(Buffer.alloc(70000));
    req.on('close', () => { stuck -= 1; });
  } else send('no', 404);
});
await new Promise((r) => { archive.listen(0, '127.0.0.1', r); });

const { server, base } = await serveDocs();
const browser = await chromium.launch();
const context = await browser.newContext({ viewport: { width: 1180, height: 900 }, serviceWorkers: 'block' });
const page = await context.newPage();
page.setDefaultTimeout(8000);
const errors = [];
page.on('pageerror', (e) => errors.push(String(e)));
const asked = [];
page.on('dialog', async (d) => { asked.push(d.message()); await d.accept(); });
const text = async (sel = '#main') => ((await page.textContent(sel)) || '').replace(/\s+/g, ' ');
const settle = () => page.waitForFunction(() => !document.querySelector('#main').hasAttribute('aria-busy'));
const open = async (hash) => { await page.evaluate((h) => { location.hash = h; }, hash); await page.waitForTimeout(150); await settle(); };
const shot = async (name) => { if (shots) await page.screenshot({ path: path.join(shots, `${name}.png`), fullPage: true }); };
/* the files in the folder, with their sizes */
const files = (dir) => page.evaluate(async ([name, d]) => {
  const { FsAccessStore } = await import('./store/fsaccess.js');
  const s = new FsAccessStore(await (await navigator.storage.getDirectory()).getDirectoryHandle(name));
  const out = {};
  for (const e of (await s.list(d)) || []) out[e.name] = e.kind === 'file' ? (await s.stat(`${d}/${e.name}`)).size : 'dir';
  return out;
}, [folder, dir]);
const until = async (fn) => { for (let i = 0; i < 40 && !(await fn()); i++) await page.waitForTimeout(100); return fn(); };

const folder = `dataset-${Date.now()}`;
await page.goto(`${base}/app/?store=opfs&name=${folder}`);
await page.fill('#u-owner', 'Test Er');
await page.fill('#u-initials', 'tst');
await page.getByRole('button', { name: 'Set up the notebook here', exact: true }).click();
await page.waitForSelector('text=The notebook is set up');
await page.evaluate(async (url) => {
  (await import('./lib/datasets.js')).NET.through = url;
  await window.AIELN.call('create_experiment', { title: 'Reanalysis' });
}, `http://127.0.0.1:${archive.address().port}`);
const raw = 'Experiments/TSTe0001_Reanalysis/2-data_raw';

/* ---- the dataset ---- */
await open('#/note/TSTe0001');
await page.getByText('Get a public dataset').click();
await page.fill('input[name="accession"]', 'https://www.ncbi.nlm.nih.gov/geo/query/acc.cgi?acc=GSE900001');
await page.getByRole('button', { name: 'Look up', exact: true }).click();
await page.waitForSelector('#d-get');
await settle();
check('an accession number shows what the dataset is, with its words as words', (await text('h2')).includes('Test <b>of</b> methylation') && (await text()).includes('Homo sapiens · Jul 05 2016'), await text());
check('the small files are ticked, the large one is not', JSON.stringify(await page.$$eval('input[name="file"]', (x) => x.map((b) => b.checked))) === '[true,false,true]' && (await text('#d-sum')).startsWith('2 files, '), await text('#d-sum'));
check('the page opens at the top', (await page.evaluate(() => window.scrollY)) === 0);
await shot('dataset');
await page.check('#d-all');
check('"All files" ticks every file and counts them', (await text('#d-sum')).startsWith('3 files, 150 MB'), await text('#d-sum'));
await page.uncheck('#d-all');
check('nothing ticked, nothing to download', await page.isDisabled('#d-get'));

/* stopped half way through the large file */
await page.check('#d-0');
await page.check('#d-1');
await page.click('#d-get');
await page.waitForFunction(() => /File 2 of 2: \d+ kB of 150 MB/.test(document.querySelector('#main').textContent));
await shot('downloading');
await page.getByRole('button', { name: 'Stop', exact: true }).click();
await page.waitForSelector('text=Stopped.');
await settle();
check('Stop ends the download at the archive', await until(() => stuck === 0));
check('the complete file is kept, and nothing is left of the other', JSON.stringify(await files(`${raw}/GSE900001`)) === JSON.stringify({ 'GSE900001_series_matrix.txt.gz': DATA.length }), JSON.stringify(await files(`${raw}/GSE900001`)));
check('a file that is there is not offered again', (await page.isDisabled('#d-0')) && (await text('.pick')).includes('here already'));

/* leaving in the middle asks, stops, and the new page stays */
await page.uncheck('#d-2');
await page.check('#d-1');
await page.click('#d-get');
await until(() => stuck === 1);
await page.getByRole('link', { name: 'Experiments', exact: true }).click();
await page.waitForSelector('h1:has-text("Experiments")');
await page.waitForTimeout(400);
check('leaving during a download asks first and then stops it', asked.length === 1 && asked[0].includes('The download stops') && (await until(() => stuck === 0)) && (await text('h1')).includes('Experiments'), asked.join('|'));
check('and leaves no half file', !('GSE900001_big.txt.gz' in await files(`${raw}/GSE900001`)));

await open('#/dataset/TSTe0001?accession=GSE900001');
await page.click('#d-get');
await page.waitForSelector('text=Added 1 file to');
await settle();
check('the experiment lists the files and says in Methods where they are from', (await text('.card.files')).includes('GSE900001_series_matrix.txt.gz, filelist.txt') && (await text('#note-body')).includes('Public dataset GSE900001 from GEO: Test <b>of</b> methylation. Downloaded'), await text());
await page.getByRole('link', { name: 'Where they came from', exact: true }).click();
await page.waitForSelector('text=The archive listed 3 files');
check('the source page names both files, one from each download', (await text()).includes('GSE900001_series_matrix.txt.gz') && (await text()).includes('filelist.txt'));
await open('#/dataset/TSTe0001?accession=GSE999999');
check('a number that does not exist says so and can be typed again', (await text()).includes('GEO has no public dataset GSE999999') && (await page.inputValue('input[name="accession"]')) === 'GSE999999');

/* ---- the size of a figure ---- */
await page.evaluate(async () => {
  await window.AIELN.call('create_figure', { title: 'Sizes', experiments: 'TSTe0001', target: 'a talk' });
});
await open('#/note/TSTf0001');
check('a figure without a picture has nothing to check', !(await text()).includes('Check size for a journal'));
await page.evaluate(async () => {
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="85mm" height="50mm" viewBox="0 0 241 142"><text x="9" y="20" font-size="7">Seven</text><text x="9" y="40" font-size="4">n = 3</text><path stroke="#000" d="M0 0H9"/></svg>';
  await window.AIELN.call('add_file', { id: 'TSTf0001', subfolder: '4-exports', original_name: 'v1.svg', text: svg, date: '2026-10-03' });
});
await open('#/');
await open('#/note/TSTf0001');
await page.getByRole('link', { name: 'Check size for a journal', exact: true }).click();
await page.waitForSelector('#z-to');
await settle();
check('without a journal the sizes are shown and nothing is judged', (await text()).includes('Text is 4 to 7 pt.') && !(await text('.size')).includes('OK Text') && (await text()).includes('nothing is compared'), await text());
await page.selectOption('#z-to', 'Cell Press|1 column');
await page.waitForSelector('text=Cell Press author guidelines');
await settle();
const rows = await page.$$eval('.size tr', (x) => x.map((r) => [...r.cells].slice(0, 2).map((c) => c.textContent).join(' ')));
check('choosing a journal compares at once', JSON.stringify(rows) === JSON.stringify(['OK Width', 'Not OK Text', 'OK Lines']) && (await text()).includes('Too small: “n = 3”'), JSON.stringify(rows));
await shot('size');
await page.setViewportSize({ width: 390, height: 800 });
check('the size page fits a phone', await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
await shot('size-phone');
await open('#/dataset/TSTe0001?accession=GSE900001');
check('the dataset page fits a phone', await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth) && await page.isVisible('#d-0') && await page.isVisible('#d-2'));
await shot('dataset-phone');
check('no script errors', errors.length === 0, errors.join(' | '));

await browser.close();
server.close();
archive.closeAllConnections();
archive.close();
console.log(failures.length ? `\n${failures.length} failed` : '\nall passed');
process.exit(failures.length ? 1 : 0);
