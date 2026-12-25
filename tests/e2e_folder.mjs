/* The notebook as a folder that several people and programs use: opened by a visitor, changed by hand, copied by a
   sync program, looked at in a browser that can only read. Runs on copies of the sandbox notebooks.

     node tests/e2e_folder.mjs [--shots DIR]          Prints one line per step; exits 1 on any failure. */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
import { serveDocs, check, failures, REPO } from './e2e_lib.mjs';

const { chromium } = createRequire(import.meta.url)('playwright');
const at = process.argv.indexOf('--shots');
const shots = at > 0 ? process.argv[at + 1] : '';
const { server, base } = await serveDocs();
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'eln-folder-'));
const lab = path.join(tmp, 'Lab share');
fs.cpSync(path.join(REPO, 'sandbox', 'alex'), path.join(lab, 'Alex Example'), { recursive: true });
fs.cpSync(path.join(REPO, 'sandbox', 'jordan'), path.join(lab, 'Jordan Example'), { recursive: true });

/* what people did to Alex's folder by hand */
const alex = path.join(lab, 'Alex Example');
const exps = path.join(alex, 'Experiments');
const folderOf = (id) => path.join(exps, fs.readdirSync(exps).find((n) => n.startsWith(id)));
const noteOf = (id) => path.join(folderOf(id), '1-notes', `${id}.md`);
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
fs.writeFileSync(noteOf('ALXe0003'), '# HeLa repeat\n\nTyped in Notepad, no header.\n');
fs.cpSync(folderOf('ALXe0001'), path.join(exps, 'ALXe0031_copied to start a new one'), { recursive: true });
fs.mkdirSync(path.join(exps, 'ALXe0032_made by hand', '2-data_raw'), { recursive: true });
fs.writeFileSync(path.join(exps, 'ALXe0032_made by hand', '2-data_raw', 'run.csv'), 'a,b\n1,2\n');
fs.mkdirSync(path.join(folderOf('ALXe0004'), '5-figures'), { recursive: true });
fs.writeFileSync(path.join(folderOf('ALXe0004'), '5-figures', 'ALXe0004_R_volcano.png'), png);
fs.writeFileSync(path.join(folderOf('ALXe0004'), '5-figures', 'my gel (1).png'), png);
fs.writeFileSync(path.join(folderOf('ALXe0004'), 'from the core facility.txt'), 'delivered 2026-09-20\n');
fs.writeFileSync(noteOf('ALXe0004'), fs.readFileSync(noteOf('ALXe0004'), 'utf8').replace('## Results\n', '## Results\n\n<!-- ask Jordan -->\nFirst look.\n\n![](../5-figures/my gel (1).png)\n'));
const sample = fs.readdirSync(path.join(alex, 'Samples')).find((n) => n.startsWith('ALXa0001'));
fs.writeFileSync(path.join(alex, 'Samples', sample.replace('.md', " (Ana's conflicted copy 2026-10-01).md")), 'x');

const browser = await chromium.launch();
const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
const page = await context.newPage();
page.setDefaultTimeout(8000);
const errors = [];
page.on('pageerror', (e) => errors.push(String(e)));
const asked = [];
let leave = false;
page.on('dialog', async (d) => { asked.push(d.message()); await (leave ? d.accept() : d.dismiss()); });
const text = async (sel = '#main') => (await page.textContent(sel)) || '';
const settle = () => page.waitForFunction(() => !document.querySelector('#main').hasAttribute('aria-busy'));
const open = async (hash) => { await page.evaluate((h) => { location.hash = h; }, hash); await page.waitForTimeout(150); await settle(); };
const click = async (name) => { await page.getByRole('button', { name, exact: true }).first().click(); await settle(); };
const shot = async (name, p = page) => { if (shots) await p.screenshot({ path: path.join(shots, `${name}.png`), fullPage: true }); };

/* the folders are put into the browser's private folder, which has the same interface as a folder on the disk */
const files = {};
(function walk(dir, rel) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.isDirectory()) walk(path.join(dir, e.name), `${rel}${e.name}/`);
    else files[rel + e.name] = fs.readFileSync(path.join(dir, e.name)).toString('base64');
  }
}(lab, ''));
const root = `share-${Date.now()}`;
const put = (all) => page.evaluate(async ({ top, all: given }) => {
  const start = await (await navigator.storage.getDirectory()).getDirectoryHandle(top, { create: true });
  for (const [p, b64] of Object.entries(given)) {
    let dir = start;
    const parts = p.split('/');
    for (const part of parts.slice(0, -1)) dir = await dir.getDirectoryHandle(part, { create: true });
    const w = await (await dir.getFileHandle(parts[parts.length - 1], { create: true })).createWritable();
    await w.write(Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)));
    await w.close();
  }
}, { top: root, all });
const read = (p) => page.evaluate(async ({ top, p: at2 }) => {
  let dir = await (await navigator.storage.getDirectory()).getDirectoryHandle(top);
  const parts = at2.split('/');
  for (const part of parts.slice(0, -1)) dir = await dir.getDirectoryHandle(part);
  return (await (await dir.getFileHandle(parts[parts.length - 1])).getFile()).text();
}, { top: root, p });
const rel = (p) => path.relative(lab, p).split(path.sep).join('/');
await page.goto(`${base}/app/`);
await put(files);

/* everyone's records */
await page.goto(`${base}/app/?store=opfs&name=${root}`);
await page.waitForSelector('#lab-hits table');
check('a shared folder shows the newest experiments of everyone', (await text('#lab-hits')).includes('ALXe0005') && (await text('#lab-hits')).includes('JORe0001') && (await text('#lab-hits')).includes('Jordan Example'), await text('#lab-hits'));
await shot('lab');
check('and keeps the same list in the folder', (await read('Contents.html')).includes('JORe0001') && (await read('Contents.html')).includes('Alex%20Example/Experiments/ALXe0002'));
await page.setViewportSize({ width: 390, height: 844 });
await shot('phone-lab');
check('on a phone the shared folder does not scroll sideways', await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
await page.setViewportSize({ width: 1280, height: 900 });
await page.fill('#lab-q', 'antibody u1-70k');
check('one search goes through all the notebooks', (await text('#lab-hits')).includes('ALXa0002') && !(await text('#lab-hits')).includes('ALXe0005'), await text('#lab-hits'));
await page.fill('#lab-q', 'zzz');
check('a search with no match says so', (await text('#lab-hits')).includes('No matches'));
await page.fill('#lab-q', 'JORe0001');
await page.locator('#lab-hits a', { hasText: 'JORe0001' }).first().click();
await page.waitForSelector('#note-body');
check('a hit opens the record in its notebook, for reading', (await text('h1')).includes('JORe0001') && (await text('#where')).includes('view only'));

/* a visitor */
const start = async (who) => {
  await page.goto(`${base}/app/?store=opfs&name=${root}`);
  await page.waitForSelector('text=holds 2 notebooks');
  await page.locator('a.tile', { hasText: who }).click();
  await settle();
};
await start('Jordan Example');
check('a visitor who picks one of several notebooks can read it and not change it by accident',
  (await text('#where')).includes('view only') && (await page.getByRole('link', { name: 'New experiment' }).count()) === 0);
await open('#/note/JORe0001');
check('and sees no button that changes it', (await page.locator('main [data-act="complete"], main [data-act="flag"], main form').count()) === 0);
await start('Alex Example');
await click('Edit this notebook');
check('Edit opens it for writing', !(await text('#where')).includes('view only') && (await page.getByRole('link', { name: 'New experiment' }).count()) === 1);
await start('Alex Example');
check('one\'s own notebook opens for writing the next time', !(await text('#where')).includes('view only'));

/* the folder itself */
await shot('folder-home');
await open('#/folder');
check('the whole folder can be looked through', (await text()).includes('Experiments/') && (await text()).includes('Contents.html') && (await text()).includes('notebook.md'));
await shot('folder-top');
await page.locator('main a', { hasText: 'Experiments/' }).click();
await page.locator('main a', { hasText: 'ALXe0004_' }).click();
await page.locator('main a', { hasText: 'from the core facility.txt' }).click();
await page.waitForSelector('pre.file');
const [ink, paper] = await page.evaluate(() => { const s = getComputedStyle(document.querySelector('pre.file')); return [s.color, s.backgroundColor]; });
check('its text can be read against its background', ink !== paper && !/2[0-9]{2}, 2[0-9]{2}, 2[0-9]{2}/.test(ink), `${ink} on ${paper}`);
check('any file in it is shown, with where it is and what it belongs to', (await text()).includes('delivered 2026-09-20') && (await text()).includes('ALXe0004') && (await page.locator('nav.crumbs a').count()) === 3, await text());
await shot('folder-file');
await open('#/note/ALXe0004');
check('a file that is in no subfolder is listed with the experiment', (await text('.card.files')).includes('from the core facility.txt'));
check('the note says where it is on the disk', (await text()).includes('Experiments/ALXe0004_'));
await page.waitForFunction(() => { const i = [...document.querySelectorAll('#note-body img')]; return i.length === 2 && i.every((x) => x.naturalWidth > 0); });
check('a picture with a space and brackets in its name is shown, and so is a result figure nobody linked', true);
await shot('folder-note');
await page.setViewportSize({ width: 390, height: 844 });
for (const [hash, name] of [['#/note/ALXe0004', 'note'], ['#/folder/Experiments', 'folder'], ['#/check', 'check']]) {
  await open(hash);
  await shot(`phone-${name}`);
  check(`on a phone the ${name} page does not scroll sideways`, await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
}
await page.setViewportSize({ width: 1280, height: 900 });

/* files that cannot be shown as records */
await open('#/');
check('Home says that three files are not records', (await text()).includes('3 files cannot be shown as records'), await text());
await open('#/check');
await shot('folder-check');
check('Check names each of them', (await text()).includes('Its header is missing') && (await text()).includes('which is the ID of Experiments/ALXe0001_') && (await text()).includes('has an ID but no note'), await text());
await click('Make it ALXe0003');
check('a note without a header becomes the record its folder is named for, and its text stays',
  (await text('h1')).includes('ALXe0003') && (await text('h1')).includes('HeLa repeat') && (await text('#note-body')).includes('Typed in Notepad, no header.'), await text());
await open('#/check');
await click('Make it ALXe0031');
check('a copied folder becomes a record of its own', (await text('h1')).includes('ALXe0031'));
check('and the list of everyone\'s records in the shared folder has it', (await read('Contents.html')).includes('>ALXe0031</a>'));
await open('#/check');
await click('Add the note');
check('a folder made by hand gets its note', (await text('h1')).includes('ALXe0032') && (await text('h1')).includes('made by hand') && (await text('.card.files')).includes('run.csv'));
await open('#/');
check('and Home no longer mentions them', !(await text()).includes('cannot be shown') && (await text()).includes('ALXe0031') && (await text()).includes('ALXe0001'));
await open('#/note/ALXa0001');
check('a second copy made by a sync program is pointed out on the note', (await text()).includes('A sync program made a second copy') && (await text()).includes('conflicted copy'));

/* two computers, one note */
await open('#/edit/ALXe0004?section=Results');
check('a comment somebody wrote is in the box', (await page.inputValue('textarea')).includes('<!-- ask Jordan -->'));
await page.fill('textarea', 'Typed on this computer.');
const e4 = rel(noteOf('ALXe0004'));
const other = (await read(e4)).replace('First look.', 'Saved on the other computer.');
await put({ [e4]: Buffer.from(other).toString('base64') });
await click('Save');
check('a section that was changed elsewhere is not overwritten', (await text()).includes('changed somewhere else') && (await read(e4)).includes('Saved on the other computer.'), await text());
check('both texts are on the screen', (await page.inputValue('textarea')) === 'Typed on this computer.' && (await text()).includes('Saved on the other computer.'));
await shot('folder-conflict');
await page.evaluate(() => { location.hash = '#/experiments'; });
await page.waitForTimeout(200);
check('leaving with unsaved text asks first', asked.length === 1 && asked[0].includes('not saved') && (await page.inputValue('textarea')) === 'Typed on this computer.' && page.url().includes('section=Results'));
await click('Save');
check('saving again puts it in place', (await read(e4)).includes('Typed on this computer.') && !(await read(e4)).includes('Saved on the other computer.'));
await put({ [e4]: Buffer.from((await read(e4)).replace('Typed on this computer.', 'Changed in Word pad.')).toString('base64') });
await page.evaluate(() => window.dispatchEvent(new Event('focus')));
await page.waitForFunction(() => document.querySelector('#note-body').textContent.includes('Changed in Word pad.'));
check('coming back to the page shows the note as it is on the disk now', true);
leave = true;

await open('#/experiments');
await page.fill('#f-q', 'qPCR');
check('the list follows what is typed', (await page.locator('#hits td.id').count()) === 1 && page.url().endsWith('?q=qPCR'), await text('#hits'));
await open('#/ai');
await click('Add AGENTS.md');
check('instructions for an AI are added when asked for', (await read('Alex Example/AGENTS.md')).includes('AI_ELN'));
await open('#/check');
check('the check finds nothing the repairs left wrong', !(await text()).includes('duplicate ID') && !(await text()).includes('header is missing'), await text());

/* a part of a notebook is not a place to start a new one */
await page.goto(`${base}/app/`);
await page.evaluate(async () => { await (await (await navigator.storage.getDirectory()).getDirectoryHandle('ALXe0001_x', { create: true })).getDirectoryHandle('1-notes', { create: true }); });
await page.goto(`${base}/app/?store=opfs&name=ALXe0001_x`);
await page.waitForSelector('#flash .msg');
check('an experiment folder picked by mistake is recognised', (await text()).includes('one record of a notebook') && !(await text()).includes('Set up the notebook here'), await text());

/* a browser that can only read folders */
const reading = await browser.newContext({ viewport: { width: 1280, height: 900 } });
await reading.addInitScript(() => { delete window.showDirectoryPicker; });
const reader = await reading.newPage();
reader.on('pageerror', (e) => errors.push(String(e)));
await reader.goto(`${base}/app/`);
await shot('reader-start', reader);
await reader.setInputFiles('#folder-input', lab);
await reader.waitForSelector('text=holds 2 notebooks');
await reader.waitForSelector('#lab-hits table');
check('everyone\'s records are listed there too', (await reader.textContent('#lab-hits')).includes('JORe0001'));
await reader.locator('a.tile', { hasText: 'Alex Example' }).click();
await reader.waitForSelector('text=Open for viewing only');
check('Safari and Firefox can view a notebook', (await reader.textContent('#main')).includes('ALXe0002') && !(await reader.textContent('#main')).includes('Edit this notebook'));
await reader.evaluate(() => { location.hash = '#/note/ALXe0002'; });
await reader.waitForFunction(() => { const i = document.querySelector('#note-body img'); return i && i.naturalWidth > 0; });
check('with its pictures', true);
await shot('reader-note', reader);

/* no program at all: the contents page, opened from the disk */
const plain = await (await browser.newContext()).newPage();
await plain.goto(pathToFileURL(path.join(alex, 'Contents.html')).href);
await shot('contents', plain);
await plain.locator('td a', { hasText: 'ALXe0002' }).first().click();
await plain.waitForURL(/ALXe0002_/);
check('Contents.html opens from the disk and its links open the folders', (await plain.content()).includes('1-notes'));

check('no script errors', errors.length === 0, errors.join(' | '));
await browser.close();
server.close();
fs.rmSync(tmp, { recursive: true, force: true });
console.log(failures.length ? `${failures.length} failed` : 'all passed');
process.exit(failures.length ? 1 : 0);
