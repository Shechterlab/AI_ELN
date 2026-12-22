/* Drive the browser notebook (docs/app/) in headless Chromium, the way a person would.

     node tests/e2e_app.mjs [--dump DIR] [--shots DIR]

   The folder picker cannot be automated, so the page is opened with ?store=opfs: a private folder
   inside the browser that has the same interface as a picked folder (the same FsAccessStore code runs).
   --dump writes the resulting notebook to DIR so the Python validator can check it.
   Needs the `playwright` package and its Chromium. Prints one line per step; exits 1 on any failure. */

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { zipStore as makeZip } from '../docs/app/lib/zip.js';

const { chromium } = createRequire(import.meta.url)('playwright');
const DOCS = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'docs');
const args = process.argv.slice(2);
const flag = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : '');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.md': 'text/markdown',
  '.png': 'image/png', '.webmanifest': 'application/manifest+json', '.json': 'application/json' };

const server = http.createServer((req, res) => {
  let rel = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  if (rel.endsWith('/')) rel += 'index.html';
  const file = path.join(DOCS, rel);
  if (!file.startsWith(DOCS) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
    res.writeHead(404).end('not found');
    return;
  }
  res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream' }).end(fs.readFileSync(file));
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;

const failures = [];
let step = 0;
function check(label, ok, detail = '') {
  step += 1;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${String(step).padStart(2)} ${label}${ok || !detail ? '' : ' -> ' + detail}`);
  if (!ok) failures.push(label);
}

const browser = await chromium.launch();
const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, acceptDownloads: true });
const page = await context.newPage();
page.setDefaultTimeout(8000); // a control that is missing shows in seconds
const errors = [];
page.on('pageerror', (e) => errors.push(String(e)));
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
const shot = async (name) => { if (flag('--shots')) await page.screenshot({ path: path.join(flag('--shots'), `${name}.png`), fullPage: true }); };
const text = async (sel = '#main') => (await page.textContent(sel)) || '';
const settle = () => page.waitForFunction(() => !document.querySelector('#main').hasAttribute('aria-busy'));
/* buttons and fields used less often sit behind "More" or "More fields": open those when the thing asked for is hidden */
const openAll = () => page.evaluate(() => document.querySelectorAll('#main details:not([open])').forEach((d) => { d.open = true; }));
const click = async (name) => {
  const b = page.getByRole('button', { name, exact: true });
  if (!(await b.first().isVisible())) await openAll();
  await b.click();
  await settle();
};
const fill = async (sel, value) => { if (!(await page.locator(sel).isVisible())) await openAll(); await page.fill(sel, value); };
const tick = async (sel) => { if (!(await page.locator(sel).isVisible())) await openAll(); await page.check(sel); };
const open = async (hash) => { await page.evaluate((h) => { location.hash = h; }, hash); await page.waitForTimeout(150); await settle(); };

const name = `e2e-${Date.now()}`;
await page.goto(`${base}/app/?store=opfs&name=${name}`);
await page.waitForSelector('text=Start a new notebook in');
check('an empty folder offers to start a notebook and asks whose it is', (await text()).includes('The folder is empty') && (await page.locator('#u-owner').count()) === 1);
await fill('#u-owner', 'Jacob Roth');
await fill('#u-initials', 'j1');
await click('Set up the notebook here');
check('set-up needs usable initials', (await text()).includes('Initials are 2 to 4 letters') && (await page.locator('#u-owner').count()) === 1);
await fill('#u-owner', 'Jacob Roth');
await fill('#u-initials', 'jsr');
await click('Set up the notebook here');
check('after set-up the first experiment form is open, and the notebook names its owner',
  (await text('h1')).includes('New experiment') && (await text()).includes('The notebook is set up for Jacob Roth (JSR)') && (await text('#where')).includes('JSR'), (await text()).slice(0, 300));
await open('#/');
check('home says who the notebook belongs to, without asking for initials again', (await text('h1')).includes("Jacob Roth's notebook") && !(await text()).includes('First time here'));
check('with nothing to adopt, Home does not offer it', !(await text()).includes('Adopt older folders'));

await open('#/settings');
check('before the first record, the owner can still be corrected in Settings', (await page.inputValue('#o-owner')) === 'Jacob Roth' && (await page.inputValue('#o-initials')) === 'JSR');
await fill('#o-owner', 'Jacob S. Roth');
await click('Change');
check('the corrected owner is saved', (await text()).includes('Jacob S. Roth (JSR)'));
await open('#/settings');
await fill('#o-owner', 'Jacob Roth');
await click('Change');

await open('#/new/project');
await fill('#n-id', 'PRMT5-ChromatinRelease');
await fill('#n-title', 'PRMT5 and chromatin release');
await click('Create project');
check('project created', (await text('h1')).includes('PRMT5-ChromatinRelease'));

await open('#/new/protocol');
await fill('#n-name', 'WesternBlot');
await click('Create protocol');
check('protocol created', (await text('h1')).includes('P_WesternBlot'));

await open('#/new/sample');
await page.selectOption('#n-stype', 'antibody');
await fill('#n-title', 'anti-SNRPB (Y12)');
await fill('#n-source', 'in-house, lot 3');
await fill('#n-storage', 'Fridge 2, door');
await click('Create sample');
check('sample gets the next ID for its type', (await text('h1')).includes('JSRa0001'));

await open('#/new/experiment');
await fill('#n-title', 'SNRPB chromatin retention: KCl titration');
await fill('#n-project', 'PRMT5-ChromatinRelease');
await fill('#n-type', 'WesternBlot');
await fill('#n-protocol', 'P_WesternBlot');
await tick('input[name="samples"][value="JSRa0001"]');
await tick('input[name="meeting"]');
await click('Create experiment');
let body = await text();
check('experiment created with ID, folder and protocol copy',
  (await text('h1')).includes('JSRe0001') && body.includes('Experiments/JSRe0001_SNRPB-chromatin-retention-KCl-titration/1-notes/JSRe0001.md') && body.includes('JSRe0001_P_WesternBlot_'), body.slice(0, 300));
check('the per-type template was used', body.includes('Objective'));
await shot('note-new');

await page.getByRole('button', { name: 'Mark complete', exact: true }).click();
await settle();
check('completing an unwritten experiment is refused', (await text()).includes('still empty'));

check('the sections that are not written yet are one row of links, each opening its own box',
  (await text('#note-body p.unwritten')).includes('Not written yet:') && (await page.locator('#note-body p.unwritten a.edit').count()) >= 6
  && (await page.locator('#note-body h2').count()) <= 2, await text('#note-body'));
await page.locator('#note-body a.edit[href*="section=Objective"]').click();
await page.waitForSelector('textarea[name="text"]');
check('editing a section shows only that section, with what belongs in it', (await page.inputValue('textarea[name="text"]')) === '' && (await text()).includes('what question does this blot answer'), await text());
await fill('textarea[name="text"]', 'Does KCl release SNRPB from chromatin?');
await click('Save');
check('the section is saved and the rest of the note is untouched', (await text()).includes('Saved Objective') && (await text('#note-body')).includes('Does KCl release SNRPB from chromatin?'));
await page.locator('#edit-details').click();
await page.waitForSelector('form[data-form="edit-header"]');
check('the details are a form: records of this notebook are ticked, and an experiment is not completed from it',
  (await page.isChecked('input[name="project"][value="PRMT5-ChromatinRelease"]')) && (await page.isChecked('input[name="samples"][value="JSRa0001"]'))
  && (await page.locator('#h-status option').allTextContents()).join(',') === 'active,paused,abandoned'
  && (await page.locator('textarea').count()) === 0 && (await page.isChecked('input[name="__meeting"]')));
await fill('#h-notebook_reference', 'NB02-153');
await fill('input[name="samples__other"]', 'XYZa0007');
await fill('#h-title', 'SNRPB chromatin retention: KCl titration, repeat');
await click('Save');
body = await text();
check('fields changed in the form are saved, and what was ticked stays',
  body.includes('NB02-153') && body.includes('JSRa0001, XYZa0007') && body.includes('lab meeting') && (await text('h1')).includes('KCl titration, repeat'), body.slice(0, 400));
await page.locator('#edit-details').click();
await page.uncheck('input[name="samples"][value="XYZa0007"]');
await click('Save');
check('a sample from another notebook is kept as a tick box and can be unticked', !(await text()).includes('XYZa0007'));
await page.locator('#edit-details').click();
await fill('#h-title', 'SNRPB chromatin retention: KCl titration');
await click('Save');
await open('#/edit/JSRe0001');
await page.waitForSelector('textarea[name="text"]');
const original = await page.inputValue('textarea[name="text"]');
await fill('textarea[name="text"]', original.replace('experiment_id: JSRe0001', 'experiment_id: JSRe0009'));
await click('Save');
check('changing the ID in the header is refused and the text is kept',
  (await text()).includes('must stay JSRe0001') && (await page.inputValue('textarea[name="text"]')).includes('JSRe0009'));
await fill('textarea[name="text"]', original.replace('status: active', 'status: done').replace(/^title: .*$/m, 'title:'));
await click('Save');
check('a header the checker would reject is not saved', (await text()).includes('Not saved') && (await text()).includes("'title' is missing or empty") && (await text()).includes("status 'done'"));
const written = original
  .replace(/(## Results\n)/, '$1\nThe chromatin fraction rose from 0.31 to 0.58 (n = 3).\n\n![blot](../5-figures/JSRe0001_R_blot-summary.png)\n')
  .replace(/(## Interpretation\n)/, '$1\nConsistent with the hypothesis; see JSRa0001 and P_WesternBlot.\n');
await fill('textarea[name="text"]', written);
await click('Save');
body = await text();
check('edited note is shown rendered, with IDs as links', body.includes('rose from 0.31 to 0.58') && (await page.locator('#note-body a[href="#/note/JSRa0001"]').count()) === 1);

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
await page.setInputFiles('input[name="files"]', { name: 'Screen Shot 12.png', mimeType: 'image/png', buffer: png });
await page.selectOption('select[name="subfolder"]', '5-figures:result');
await fill('input[name="description"]', 'blot summary');
await click('Add');
check('an added file is renamed to the convention', (await text()).includes('5-figures/JSRe0001_R_blot-summary.png'));
await page.waitForFunction(() => { const i = document.querySelector('#note-body img'); return i && i.naturalWidth > 0; });
check('the figure linked from Results is displayed', true);
await page.setInputFiles('input[name="files"]', [{ name: 'ChemiDoc 2026-09-04.scn', mimeType: 'application/octet-stream', buffer: Buffer.from('raw') },
  { name: 'second.scn', mimeType: 'application/octet-stream', buffer: Buffer.from('raw2') }]);
await page.selectOption('select[name="subfolder"]', '2-data_raw');
await click('Add');
check('raw data keeps its original name', (await text()).includes('2-data_raw/ChemiDoc 2026-09-04.scn'));
await page.setInputFiles('input[name="files"]', { name: 'Screen Shot 12.png', mimeType: 'image/png', buffer: png });
await page.selectOption('select[name="subfolder"]', '5-figures:result');
await fill('input[name="description"]', 'blot summary');
await click('Add');
check('adding a file never overwrites', (await text()).includes('already exists'));

check('the buttons used less often are behind More', !(await page.getByRole('button', { name: 'Print / save as PDF', exact: true }).isVisible()));
await page.locator('#main details.more > summary').click();
check('print and repeat are offered on the note', (await page.getByRole('button', { name: 'Print / save as PDF', exact: true }).isVisible())
  && (await page.getByRole('link', { name: 'Repeat this experiment' }).isVisible()));
await page.getByRole('link', { name: 'Repeat this experiment' }).click();
await page.waitForSelector('#n-title');
check('repeating an experiment copies its title, project, protocol and samples',
  (await page.inputValue('#n-title')) === 'SNRPB chromatin retention: KCl titration' && (await page.inputValue('#n-project')) === 'PRMT5-ChromatinRelease'
  && (await page.inputValue('#n-protocol')) === 'P_WesternBlot' && (await page.isChecked('input[name="samples"][value="JSRa0001"]'))
  && (await page.inputValue('#n-related')) === 'JSRe0001');
await fill('#n-title', 'SNRPB chromatin retention: KCl titration, repeat 2');
await click('Create experiment');
check('the repeat gets the next ID', (await text('h1')).includes('JSRe0002'));
await open('#/note/JSRe0001');

await click('Mark complete');
check('experiment marked complete, with a printable copy to open', (await text()).includes('JSRe0001 is complete') && (await text()).includes('Open the saved copy')
  && (await text('.card.files')).includes('_snapshot_'));
await click('Verify files');
check('files verify against the manifest', (await text()).includes('files match the manifest'));
await click('Remove lab-meeting flag');
check('the lab-meeting flag is not a change: the saved copy follows it', (await text()).includes('The lab-meeting flag was removed.') && !(await text()).includes('Changed since'));
await click('Verify files');
check('after the flag the files still match', (await text()).includes('files match the manifest'));
await page.locator('#note-body a.edit[href*="section=Decision"]').click();
await page.waitForSelector('textarea[name="text"]');
await fill('textarea[name="text"]', 'Repeat with a finer titration.');
await click('Save');
check('a change to a complete experiment shows a line on the note, with the button that records it',
  (await text()).includes('Changed since it was marked complete.') && (await page.locator('.msg button[data-act="complete"][data-force="1"]').first().isVisible()));
await open('#/check');
check('Check lists the changed experiment too', (await text()).includes('Changed since it was marked complete.') && (await text()).includes('JSRe0001'));
await open('#/note/JSRe0001');
check('the line is still there when the note is opened again', (await text()).includes('Changed since it was marked complete.'));
await click('Verify files');
check('a change after completion is detected', (await text()).includes('modified 1-notes/JSRe0001.md'));
await page.locator('.msg button[data-act="complete"]').first().click();
await settle();
check('the saved copy is updated from the message, and the line goes away',
  (await text()).includes('The saved copy of JSRe0001 was updated') && !(await text()).includes('Changed since it was marked complete.'));
await click('Flag for lab meeting');
check('flagging says it worked and shows on the note', (await text()).includes('Flagged for lab meeting.') && (await text('h1')).includes('lab meeting'));
await shot('note-complete');

await open('#/new/figure');
await fill('#n-title', 'SNRPB stays on chromatin');
await tick('input[name="experiments"][value="JSRe0001"]');
await fill('#n-other', 'XYZe0003');
await fill('#n-label', 'Figure 2');
await fill('#n-tools', 'Prism, Illustrator');
await click('Create figure');
body = await text();
check('figure record created with its own ID and folder', (await text('h1')).includes('JSRf0001')
  && body.includes('Figures/JSRf0001_SNRPB-stays-on-chromatin/1-notes/JSRf0001.md') && (await page.locator('form[data-form="add-panel"]').count()) === 1
  && !body.includes('empty'), body.slice(0, 300));
check('the line under the title names the experiments the figure comes from', (await text('.facts .line')).includes('from JSRe0001, XYZe0003')
  && (await page.locator('.facts .line a[href="#/note/JSRe0001"]').count()) === 1, await text('.facts .line'));
check('a figure\'s panels are added in one place', !(await page.locator('select[name="subfolder"] option').allTextContents()).join('|').includes('panel'));
await fill('#p-panel', 'a');
await fill('#p-from', 'JSRe0001');
await fill('#p-shows', 'blot');
await page.setInputFiles('#p-upload', { name: 'blot for fig.png', mimeType: 'image/png', buffer: png });
await page.locator('form[data-form="add-panel"] button').click();
await settle();
check('Add a panel takes the file with the row: the file is named with the figure ID and the panel letter, and the table names it',
  (await text('.card.files')).includes('JSRf0001_a_blot.png') && (await text('#note-body')).includes('JSRf0001_a_blot.png') && (await text()).includes('Panel a added'), (await text()).slice(0, 300));
await shot('figure');
await open('#/note/JSRe0001');
check('an experiment shows the figures that use it', (await text()).includes('Used in figures') && (await text()).includes('JSRf0001'));
await open('#/figures');
check('figure list', (await text()).includes('JSRf0001') && (await text()).includes('Figure 2') && (await text()).includes('draft'));

await open('#/new/manuscript');
await fill('#n-name', 'SNRPB-chromatin');
await fill('#n-title', 'SNRPB stays on chromatin');
await fill('#n-figures', 'Figure 1, XYZf0002');
await click('Create manuscript');
check('a refused form keeps what was typed', (await text()).includes("'Figure 1' is not a figure ID")
  && (await page.inputValue('#n-name')) === 'SNRPB-chromatin' && (await page.inputValue('#n-title')) === 'SNRPB stays on chromatin'
  && (await page.inputValue('#n-figures')) === 'Figure 1, XYZf0002', await text());
await fill('#n-figures', '');
await tick('input[data-list="figures"][value="JSRf0001"]');
check('ticking a figure writes its ID into the list, in the order ticked', (await page.inputValue('#n-figures')) === 'JSRf0001');
await fill('#n-figures', 'JSRf0001, XYZf0002');
await click('Create manuscript');
body = await text();
check('the figure labels are written when the manuscript is made, without a button',
  body.includes('JSRf0001: label set to Figure 1') && body.includes("XYZf0002: is Figure 2, but it is in XYZ's notebook"), body.slice(0, 300));
check('manuscript record created in its own folder, with the owner as lead author', (await text('h1')).includes('M_SNRPB-chromatin')
  && body.includes('Manuscripts/M_SNRPB-chromatin/M_SNRPB-chromatin.md') && body.includes('Jacob Roth') && body.includes('Record a submission'), body.slice(0, 300));
check('the manuscript lists its figures in order, and says which are in another notebook',
  body.includes('Figures, in order') && body.includes('Figure 1') && body.includes('in another notebook'));
await click('Number figures');
check('Number figures can still be run by hand, and says there was nothing to change',
  (await text()).includes('JSRf0001: already Figure 1') && (await text()).includes("XYZf0002: is Figure 2, but it is in XYZ's notebook"), (await text()).slice(0, 300));
await page.locator('#main details.more > summary', { hasText: 'Record a submission' }).click();
await fill('#s-journal', 'eLife');
await page.locator('form[data-form="new-submission"] button').click();
await settle();
check('a submission is recorded with its own folder', (await text('.card.files')).includes('Recorded: sent to eLife') && (await text()).includes('Add the files you sent here') && (await text()).includes('submitted'), (await text()).slice(0, 300));
const sentTo = await page.locator('select[name="subfolder"] option').evaluateAll((os) => os.map((o) => o.value).find((v) => v.startsWith('2-submissions/')));
check('after a submission the Files box is already set to that submission', (await page.inputValue('select[name="subfolder"]')) === sentTo);
await page.setInputFiles('input[name="files"]', { name: 'Manuscript v1.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF') });
await click('Add');
check('a file of a submission keeps the name it was sent with', (await text('.card.files')).includes(`${sentTo.split('/').pop()}/Manuscript v1.pdf`), (await text('.card.files')).slice(0, 300));
await page.selectOption('select[name="subfolder"]', '1-text');
await page.setInputFiles('input[name="files"]', { name: 'paper FINAL.docx', mimeType: 'application/octet-stream', buffer: Buffer.from('docx') });
await fill('input[name="description"]', 'draft');
await click('Add');
check('a draft of the text is named with the manuscript ID', (await text()).includes('1-text/M_SNRPB-chromatin_draft.docx'), (await text()).slice(0, 300));
await shot('manuscript');
await page.getByRole('link', { name: 'Trace to experiments', exact: true }).click();
await page.waitForTimeout(150);
await settle();
body = await text();
check('the trace follows the manuscript to its figures and experiments and lists what is not ready',
  body.includes('Not ready') && body.includes('is draft, not final') && body.includes("is in XYZ's notebook and was not checked") && body.includes('JSRe0001'), body.slice(0, 400));
await open('#/note/JSRf0001');
check('a figure shows the manuscripts that list it', (await text()).includes('Used in manuscripts') && (await text()).includes('M_SNRPB-chromatin'));
await fill('#p-panel', 'b');
await fill('#p-from', 'jsre0001');
await fill('#p-shows', 'chromatin fraction | n = 3');
await page.selectOption('#p-file', 'JSRf0001_a_blot.png');
await page.locator('form[data-form="add-panel"] button').click();
await settle();
const panels = await text('#note-body');
check('a panel is added to the Panels table by a form, with the experiment spelled as the record has it',
  (await text()).includes('Panel b added') && panels.includes('chromatin fraction | n = 3') && panels.includes('JSRe0001') && panels.includes('JSRf0001_a_blot.png'), panels.slice(0, 400));
await open('#/note/M_SNRPB-chromatin');
await fill('#c-claim', 'KCl releases SNRPB from chromatin');
await page.selectOption('#c-figure', 'JSRf0001');
await fill('#c-panel', 'b');
await fill('#c-exps', 'JSRe0001');
await page.locator('form[data-form="add-claim"] button').click();
await settle();
check('a claim is added to the Claims table by a form', (await text()).includes('Claim added') && (await text('#note-body')).includes('KCl releases SNRPB from chromatin'));

/* a chart from the notebook's own data */
await open('#/note/JSRe0001');
await page.setInputFiles('input[name="files"]', { name: 'JSRe0001_quant.csv', mimeType: 'text/csv',
  buffer: Buffer.from('replicate,condition,fraction\n1,"<b>DMSO</b>",0.26\n1,PRMT5i,0.47\n2,"<b>DMSO</b>",0.37\n2,PRMT5i,0.68\n3,"<b>DMSO</b>",0.30\n3,PRMT5i,0.52\n') });
await page.selectOption('select[name="subfolder"]', '4-data_processed');
await click('Add');
await page.locator('.files a.edit', { hasText: 'Plot' }).click();
await page.waitForSelector('#plot-preview svg');
check('Plot draws a chart at once, with a legend that says what it is', (await page.locator('#plot-preview svg circle').count()) === 6
  && (await text('#plot-preview')).includes('Fraction by condition. Each point is one replicate; line: mean; error bars: SD (n = 3).'), await text('#plot-preview'));
check('words from the data stay words in the chart', (await page.locator('#plot-preview svg b').count()) === 0 && (await text('#plot-preview svg')).includes('<b>DMSO</b>'));
await page.selectOption('#g-kind', 'scatter');
await page.waitForSelector('#plot-preview .msg');
check('a chart that cannot be drawn says why', (await text('#plot-preview')).includes("'condition' holds text"));
await page.selectOption('#g-kind', 'bars');
await page.waitForSelector('#plot-preview svg');
check('another choice redraws it', (await text('#plot-preview')).includes('bar: mean'));
await shot('plot');
await click('Save as the result figure');
await page.waitForFunction(() => [...document.querySelectorAll('#note-body img')].some((i) => i.alt === 'Fraction by condition' && i.naturalWidth > 0));
check('the chart is saved as the result figure and shown under Results', (await text()).includes('5-figures/JSRe0001_R_fraction-by-condition.svg')
  && (await text('#note-body')).includes('Data: 4-data_processed/JSRe0001_quant.csv'));
await page.locator('.msg button[data-act="complete"]').first().click();
await settle();
await open('#/note/JSRf0001');
await fill('#p-panel', 'c');
await fill('#p-from', 'JSRe0001');
await fill('#p-shows', 'chromatin fraction');
await page.locator('form[data-form="add-panel"] button').click();
await settle();
await page.locator('.fig a', { hasText: 'Plot it' }).click();
await page.waitForSelector('#plot-preview svg');
await click('Save as panel c of JSRf0001');
await page.waitForFunction(() => [...document.querySelectorAll('.fig img')].some((i) => i.alt === 'Panel c' && i.naturalWidth > 0));
check('an empty panel is drawn from its experiment\'s data and shown in place', (await text('.card.files')).includes('JSRf0001_c_fraction-by-condition.svg'));
await fill('#p-panel', 'd');
await page.selectOption('#p-source', { label: 'JSRe0001_R_fraction-by-condition.svg' });
await page.locator('form[data-form="add-panel"] button').click();
await settle();
check('a picture of an experiment becomes a panel without leaving the page', (await text('.card.files')).includes('JSRf0001_d_') && (await text('#note-body')).includes('JSRe0001'));
await shot('figure-panels');

/* protocols kept as plain files in a folder of the lab's */
await page.evaluate(async () => {
  const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle(`Lab protocols ${Date.now()}`, { create: true });
  for (const [n, t] of [['RNA extraction v2.docx', 'PK'], ['Lysis buffer.txt', 'Tris pH 8']]) {
    const w = await (await dir.getFileHandle(n, { create: true })).createWritable();
    await w.write(t);
    await w.close();
  }
  window.showDirectoryPicker = async () => dir;
});
await open('#/protocols');
await click('Use that folder');
check('a plain folder of protocols is listed as it is', (await text()).includes('RNA extraction v2.docx') && (await text()).includes('P_RNA-extraction-v2')
  && (await text()).includes('Stop using'), (await text()).slice(0, 500));
await shot('protocols');
await open('#/new/experiment');
await fill('#n-title', 'Extraction test');
await fill('#n-project', 'PRMT5-ChromatinRelease');
await fill('#n-protocol', 'rna extraction v2');
await click('Create experiment');
check('a protocol file is copied into the experiment that uses it', /JSRe\d{4}_P_RNA-extraction-v2_\d{8}\.docx/.test(await text('.card.files'))
  && (await page.locator('.facts a[data-act="open-protocol"]').count()) === 1 && !(await text()).includes('not found'), (await text()).slice(0, 400));
await page.locator('.facts #edit-details, #edit-details').first().click();
await settle();
check('the edit form keeps the protocol file that is named', await page.locator('input[name="protocols"][value="P_RNA-extraction-v2"]').isChecked());
await page.fill('[name="protocols__other"]', 'lysis buffer');
await click('Save');
check('one named later is copied too', /_P_Lysis-buffer_\d{8}\.txt/.test(await text('.card.files')) && !(await text()).includes('There is no protocol'));
await open('#/protocols');
await page.locator('tr', { hasText: 'P_Lysis-buffer' }).locator('a[data-act="convert-protocol"]').click();
await settle();
check('a text file is made into a protocol record', (await text('h1')).includes('P_Lysis-buffer') && (await text()).includes('Tris pH 8') && (await text()).includes('Compare it with the file'));
await open('#/new/protocol');
await page.setInputFiles('#n-file', { name: 'Gel casting 2.docx', mimeType: 'application/octet-stream', buffer: Buffer.from(makeZip([
  { name: 'word/document.xml', bytes: Buffer.from('<w:document xmlns:w="w"><w:body><w:p><w:r><w:t>Mix 10</w:t></w:r><w:r><w:rPr><w:vertAlign w:val="superscript"/></w:rPr><w:t>-3</w:t></w:r><w:r><w:t xml:space="preserve"> M &lt;b&gt;</w:t></w:r></w:p></w:body></w:document>') }])) });
check('the file names the record', (await page.inputValue('#n-name')) === 'Gel-casting-2');
await click('Create protocol');
check('a Word file is made into a protocol record', (await text('h1')).includes('P_Gel-casting-2') && (await text('#note-body')).includes('Mix 10⁻³ M <b>'), (await text()).slice(0, 400));
await open('#/protocols');
await page.evaluate(async () => {
  const dir = await window.showDirectoryPicker();
  for (const [n, t] of [['Bead wash.txt', 'Bead wash\n\nProcedure\n1. Wash twice.'], ['Buffers.txt', 'Materials\n\nTris']]) {
    const w = await (await dir.getFileHandle(n, { create: true })).createWritable();
    await w.write(t);
    await w.close();
  }
});
await open('#/experiments');
await open('#/protocols');
await click('Make records of all 3');
check('a whole folder is made into records, with the ones to look at', (await text('#flash')).includes('2 records made') && (await text('#flash')).includes('P_Buffers')
  && (await text('#flash')).includes('RNA extraction v2.docx:') && !(await text('#flash')).includes('P_Bead-wash') && (await text('table.list')).includes('P_Bead-wash'), (await text()).slice(0, 700));
await shot('protocols-all');
await page.locator('a[data-act="drop-folder"]').click();
await settle();
check('the folder can be let go', (await text()).includes('Use that folder') && !(await text()).includes('RNA extraction v2.docx'));
/* published papers, looked up in a stand-in for Europe PMC and Crossref */
const sent = [];
const found = (doi, title, pmcid = '', more = {}) => ({ id: doi.slice(-1), source: 'MED', pmid: `1234567${doi.slice(-1)}`, doi, title, authorList: { author: [{ fullName: 'Tester A', lastName: 'Tester', firstName: 'Ana' }] },
  journalInfo: { volume: '1', yearOfPublication: 2022, journal: { title: 'Journal of Tests' } }, pageInfo: 'e1', abstractText: 'We tested <i>it</i>.', inEPMC: pmcid ? 'Y' : 'N', pmcid, ...more });
const known = [found('10.5555/open.1', 'SNRPB stays on chromatin', 'PMC900001'), found('10.5555/gone.2', 'A withdrawn paper', '', { pubTypeList: { pubType: ['Retracted Publication'] } })];
await context.route(/ebi\.ac\.uk|api\.crossref\.org/, (route) => {
  const url = new URL(route.request().url());
  sent.push(url.href);
  const headers = { 'access-control-allow-origin': '*' };
  if (url.pathname.endsWith('/fullTextXML')) return route.fulfill({ headers, body: '<article><body><sec><title>Results</title><p>It stayed.</p><fig><label>Figure 1.</label><caption><title>It stays.</title></caption></fig></sec><sec sec-type="methods"><title>Methods</title><sec><title>Cell lysis</title><p>Cells were lysed in 10 mM Tris.</p></sec></sec></body></article>' });
  if (url.pathname.endsWith('/search')) return route.fulfill({ headers, json: { resultList: { result: known.filter((k) => url.searchParams.get('query').includes(k.doi)) } } });
  return route.fulfill({ headers, status: 404, body: '' });
});
await open('#/papers');
await page.getByRole('link', { name: 'Add a paper', exact: true }).click();
await settle();
await fill('#n-paper', 'https://doi.org/10.5555/open.1');
await click('Add paper');
check('a paper is added by its DOI, with its text', (await text('h1')).includes('L_Tester-2022') && (await text('#flash')).includes('with its full text') && (await text('#note-body')).includes('We tested it.')
  && (await page.locator('.facts a[href="https://doi.org/10.5555/open.1"]').count()) >= 1, (await text()).slice(0, 500));
await shot('paper');
check('it links to its full text', await page.getByRole('link', { name: 'Full text', exact: true }).getAttribute('href') === '#/paper-text/L_Tester-2022');
await open('#/paper-text/L_Tester-2022');
check('its full text can be read', (await text()).includes('It stayed.') && (await text()).includes('Back to L_Tester-2022'));
await open('#/note/L_Tester-2022');
await openAll();
await page.locator('a[data-act="paper-protocol"]', { hasText: 'Cell lysis' }).click();
await settle();
check('a part of its methods is made into a protocol that cites it', (await text('h1')).includes('P_Cell-lysis-Tester-2022') && (await text('#note-body')).includes('Cells were lysed in 10 mM Tris.')
  && (await page.locator('#note-body a', { hasText: 'L_Tester-2022' }).count()) >= 1, (await text()).slice(0, 500));
await open('#/note/L_Tester-2022');
check('the paper lists where it is cited', (await page.locator('li a', { hasText: 'P_Cell-lysis-Tester-2022' }).count()) === 1);
await page.evaluate(async () => {
  const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle(`My PDFs ${Date.now()}`, { create: true });
  for (const [n, t] of [['one.pdf', '%PDF-1.4\n<</URI (https://doi.org/10.5555/open.1)>>'], ['two.pdf', '%PDF-1.4\n<</URI (https://doi.org/10.5555/gone.2)>>'], ['scan.pdf', '%PDF-1.4']]) {
    const w = await (await dir.getFileHandle(n, { create: true })).createWritable();
    await w.write(t);
    await w.close();
  }
  window.showDirectoryPicker = async () => dir;
});
await open('#/papers');
await click('Use that folder');
check('a folder of PDFs is listed', (await text()).includes('two.pdf') && (await text()).includes('Add all 3'));
await shot('papers');
await click('Add all 3');
check('all of them are added, and what could not be is said', (await text('#flash')).includes('1 paper added') && (await text('#flash')).includes('This paper was retracted') && (await text('#flash')).includes('no DOI was found in scan.pdf')
  && (await text('table.list')).includes('L_Tester-2022b'), (await text()).slice(0, 700));
await shot('papers-all');
await open('#/new/paper');
await page.setInputFiles('#n-pdf', { name: 'mine.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4') });
await click('Add paper');
check('a PDF without a DOI is kept and the message says what to do', (await text('#flash, .msg.err')).includes('o DOI was found in mine.pdf'), (await text()).slice(0, 300));
await open('#/papers');
check('it is listed as not added yet', (await text()).includes('mine.pdf'));
await open('#/new/manuscript');
await openAll();
await fill('#n-doi', '10.5555/open.1');
await click('Create from the published paper');
check('a paper of the lab that is out becomes a manuscript', (await text('h1')).includes('M_Tester-2022') && (await text('#note-body')).includes('Figure 1. It stays.') && (await text('.facts')).includes('published')
  && (await text('.card.files')).includes('M_Tester-2022_published.md'), (await text()).slice(0, 600));
check('only the ID of a paper is sent out', sent.length > 5 && sent.every((u) => /\/search\?query=DOI%3A%2210\.5555%2F\w+\.\d%22&format=json&resultType=core&pageSize=5$|\/PMC900001\/fullTextXML$|crossref/.test(u)), sent.join(' '));

await open('#/figures');
check('the figures are shown as pictures', (await page.locator('a.fig img').count()) >= 1);
await open('#/manuscripts');
check('manuscript list', (await text()).includes('M_SNRPB-chromatin') && (await text()).includes('submitted'));

await open('#/check');
check('Check finds no problems', (await text()).includes('No errors.') && !(await text()).includes('to tidy'), (await text()).slice(0, 400));
await open('#/experiments');
check('the experiment list is newest first', (await page.locator('#main table tr td a').first().textContent()) === 'JSRe0003');
await open('#/brief');
check('meeting brief lists the flagged experiment', (await text()).includes('JSRe0001 - SNRPB chromatin retention: KCl titration') && (await text()).includes('rose from 0.31 to 0.58'));
await click('Save in the notebook');
check('brief saved into Inventory', (await text()).includes('Inventory/meeting-brief_'));

await open('#/export');
await page.selectOption('#x-scope', 'all');
await click('Build export');
const exported = await page.inputValue('textarea.text');
check('export holds the experiment and what it refers to',
  exported.includes('==== Experiments/JSRe0001_') && exported.includes('==== Protocols/P_WesternBlot.md ====') && exported.includes('==== Samples/JSRa0001.md ===='));
await click('Save as a folder of plain files');
check('export as a folder of plain files', (await text()).includes('Exports/export_all_') && (await text()).includes('Start with the README.md'), (await text()).slice(0, 300));
await page.locator('summary', { hasText: 'More' }).click();
const [dl] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Download .eln archive', exact: true }).click()]);
const elnPath = await dl.path();
const zip = fs.readFileSync(elnPath);
check('.eln download is a zip archive', zip.readUInt32LE(0) === 0x04034b50 && dl.suggestedFilename().endsWith('.eln'), dl.suggestedFilename());
await settle();
if (flag('--dump')) fs.copyFileSync(elnPath, path.join(flag('--dump'), '..', 'e2e-export.eln'));

await open('#/export');
await page.selectOption('#x-scope', 'ids');
await fill('#x-ids', 'JSRe0001, JSRe9999');
await click('Build export');
check('a wrong ID in Export shows the message above the form', (await text()).includes('JSRe9999 not found') && (await page.locator('#x-ids').count()) === 1);
await open('#/experiments?status=complete');
check('experiment list filters by status', (await page.locator('table.list td.id').count()) === 1);
await open('#/samples');
check('sample list', (await text()).includes('JSRa0001') && (await text()).includes('antibody'));
await open('#/note/JSRa0001');
check('a sample shows the experiments that used it', (await text()).includes('Used in') && (await text()).includes('JSRe0001'));
await open('#/ai');
check('Ask the AI page', (await text()).includes('Say something like'));

const api = await page.evaluate(async () => {
  const found = await window.AIELN.call('find_notes', { status: 'complete' });
  return { tools: window.AIELN.tools.length, found: found.notes.map((n) => n.id), mcp: window.AIELN.mcpTools()[0].name };
});
check('the same tools are callable from window.AIELN', api.tools >= 20 && api.found.join() === 'JSRe0001' && api.mcp === 'get_conventions', JSON.stringify(api));

if (flag('--dump')) {
  const files = await page.evaluate(async (dirName) => {
    const out = {};
    const root = await (await navigator.storage.getDirectory()).getDirectoryHandle(dirName);
    async function walk(dir, prefix) {
      for await (const [n, h] of dir.entries()) {
        if (h.kind === 'directory') await walk(h, prefix + n + '/');
        else out[prefix + n] = [...new Uint8Array(await (await h.getFile()).arrayBuffer())];
      }
    }
    await walk(root, '');
    return out;
  }, name);
  for (const [rel, bytes] of Object.entries(files)) {
    const dst = path.join(flag('--dump'), rel);
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.writeFileSync(dst, Buffer.from(bytes));
  }
  check('notebook written to disk for the Python validator', Object.keys(files).length > 15, String(Object.keys(files).length));
}

/* the same notebook opened for viewing only */
await page.goto(`${base}/app/?store=opfs&name=${name}&view=1#/note/JSRe0001`);
await page.waitForSelector('#note-body');
body = await text();
check('viewer mode shows the note without anything that changes it',
  body.includes('rose from 0.31 to 0.58') && (await page.locator('a.edit').count()) === 0
  && (await page.getByRole('button', { name: 'Mark complete' }).count()) === 0 && (await page.locator('form[data-form="add-files"]').count()) === 0
  && (await page.locator('button[data-act="print"]').count()) === 1 && (await text('#where')).includes('view only'));
const refused = await page.evaluate(async () => {
  try { await window.AIELN.call('create_experiment', { title: 'x', initials: 'JSR' }); return 'created'; } catch (e) { return e.message; }
});
check('viewer mode refuses a change made through the tools', refused.includes('viewing only'), refused);
await open('#/');
check('viewer home has no New buttons', !(await text()).includes('New experiment') && (await text()).includes('viewing only'));
await open('#/edit/JSRe0001');
check('viewer cannot reach the editor', (await text()).includes('View only') && (await page.locator('textarea').count()) === 0);

/* one folder per person, side by side in a parent folder; an older folder waiting in one of them */
const labDir = `lab-${Date.now()}`;
await page.evaluate(async ({ root, files }) => {
  const top = await navigator.storage.getDirectory();
  for (const [p, content] of Object.entries(files)) {
    let dir = await top.getDirectoryHandle(root, { create: true });
    const parts = p.split('/');
    for (const part of parts.slice(0, -1)) dir = await dir.getDirectoryHandle(part, { create: true });
    const w = await (await dir.getFileHandle(parts[parts.length - 1], { create: true })).createWritable();
    await w.write(content);
    await w.close();
  }
  localStorage.removeItem('ai-eln-person');
}, { root: labDir, files: {
  'Ana Lopez/notebook.md': '---\ntype: notebook\nowner: Ana Lopez\ninitials: AL\nlast_ids: [ALe0006]\n---\n\n# Lab notebook\n',
  'Ana Lopez/Experiments/2019-03-04_PRMT5 western/scans/gel 1.tif': 'gel',
  'Ana Lopez/Experiments/2019-03-04_PRMT5 western/notes.txt': 'ran it',
  'Jorge/Experiments/README.md': 'an older notebook, from before notebook.md',
  'Protocols/Western blot 2019.txt': 'an ordinary lab folder, not a notebook',
  'not a notebook/readme.txt': 'x',
} });
await page.goto(`${base}/app/?store=opfs&name=${labDir}&view=1`);
await page.waitForSelector('text=holds 2 notebooks');
check('a folder of notebooks lists them for viewing, with the owner from notebook.md',
  (await text()).includes('Ana Lopez (AL)') && (await text()).includes('Jorge/') && !(await text()).includes('not a notebook') && (await page.locator('#c-name').count()) === 0);
await page.goto(`${base}/app/?store=opfs&name=${labDir}`);
await page.waitForSelector('text=holds 2 notebooks');
await shot('choose-notebook');
await page.locator('a.tile', { hasText: 'Ana Lopez (AL)' }).click();
await settle();
await page.waitForSelector('main .actions a[href="#/new/experiment"]');
check('opening one of them uses the owner named in its notebook.md', (await text('h1')).includes("Ana Lopez's notebook") && (await text('#where')).includes('Ana Lopez'), (await text()).slice(0, 200));
check('Home says an older folder is waiting', (await text()).includes('1 older folder can be made into records'));
await open('#/check');
check('Check points an older folder to Adopt', (await text()).includes('Adopt it') && (await page.getByRole('link', { name: 'Adopt older folders', exact: true }).count()) === 1);
await open('#/adopt');
check('the adopt screen reads the title and date from the folder name',
  (await page.inputValue('input[name="title"]')) === 'PRMT5 western' && (await page.inputValue('input[name="date"]')) === '2019-03-04');
await shot('adopt');
await click('Adopt this folder');
body = await text();
await shot('adopted-note');
check('an adopted folder becomes the next experiment, after the last ID in notebook.md',
  (await text('h1')).includes('ALe0007') && body.includes('Adopted as ALe0007') && body.includes('is the date in the folder name') && body.includes('2019-03-04') && body.includes('Not written.'), body.slice(0, 300));
check('its files are listed where they now are, names unchanged', body.includes('2019-03-04_PRMT5 western/scans/gel 1.tif') && body.includes('ALe0007_adopted-files.csv'));
const adopted = await page.evaluate(async () => {
  const gone = await window.AIELN.call('adopt_folder', {});
  const raw = await window.AIELN.call('read_file', { path: 'Experiments/ALe0007_PRMT5-western/2-data_raw/2019-03-04_PRMT5 western/scans/gel 1.tif' });
  const check = await window.AIELN.call('check_notebook', {});
  const book = await window.AIELN.call('read_file', { path: 'notebook.md' });
  return { waiting: gone.folders.length, raw: raw.text, errors: check.errors, book: book.text };
});
check('the old folder is gone, the file is intact, the check has no errors, and notebook.md has the new last ID',
  adopted.waiting === 0 && adopted.raw === 'gel' && adopted.errors === 0 && adopted.book.includes('last_ids: [ALe0007]') && adopted.book.includes('owner: Ana Lopez'), JSON.stringify(adopted));
await page.goto(`${base}/app/?store=opfs&name=${labDir}`);
await page.waitForSelector('text=holds 2 notebooks');
await fill('#c-owner', 'Nina Example Person');
await fill('#c-initials', 'nep');
await fill('#c-name', 'bad/name');
await click('Start the notebook');
check('a new notebook folder needs a usable name', (await text()).includes('A folder name cannot'));
await fill('#c-owner', 'Nina Example Person');
await fill('#c-initials', 'nep');
await fill('#c-name', 'New Person');
await click('Start the notebook');
check('a new notebook can be started next to the others, for the person named, and leads to the first experiment',
  (await text()).includes('The notebook “New Person” is ready for Nina Example Person (NEP)') && (await text('#where')).includes('New Person')
  && (await text('#where')).includes('NEP') && (await text('h1')).includes('New experiment'), (await text()).slice(0, 300));
await page.goto(`${base}/app/?store=opfs&name=${labDir}`);
await page.waitForSelector('text=holds 3 notebooks');
check('the new notebook is listed with the others', (await text()).includes('New Person/'));

/* another lab: only lab.yaml differs */
/* a fresh context without the offline cache, so the substituted lab.yaml is what the page gets */
const otherContext = await browser.newContext({ serviceWorkers: 'block' });
const other = await otherContext.newPage();
await other.route('**/lab.yaml', (route) => route.fulfill({ contentType: 'text/yaml', body:
  "lab_name: Example Lab\ninstitution: Example University\nproduct_name: Bench notes\nrecord_name: notebook\nrepository_url: https://example.org/repo\ncolor_primary: '#7c2d12'\ncolor_accent: '#1d4ed8'\nprint_signatures: no\n" }));
await other.goto(`${base}/index.html`);
await other.waitForFunction(() => !document.documentElement.classList.contains('lab-pending'));
const brand = await other.evaluate(() => ({
  title: document.title, name: document.querySelector('.brand b').textContent, lab: document.querySelector('.brand small').textContent,
  teal: getComputedStyle(document.documentElement).getPropertyValue('--teal').trim(),
  repo: [...document.querySelectorAll('a')].filter((a) => a.href.includes('Shechterlab/AI_ELN')).length,
  footer: document.querySelector('footer').textContent,
}));
check('editing lab.yaml rebrands the site: names, colours, links',
  brand.title === 'Bench notes · Example Lab' && brand.name === 'Bench notes' && brand.lab === 'Example Lab' && brand.teal === '#7c2d12'
  && brand.repo === 0 && brand.footer.includes('Example Lab, Example University'), JSON.stringify(brand));
await other.goto(`${base}/app/`);
await other.waitForSelector('text=Open my notebook');
await other.getByRole('link', { name: 'Try the practice notebook', exact: true }).click();
await other.waitForSelector('text=Example Lab notebook');
check('the notebook page uses the lab name from lab.yaml', (await other.textContent('#main p.hint')).includes('Example Lab notebook'));
await otherContext.close();

/* practice notebook, narrow screen, offline */
await page.goto(`${base}/app/`);
await page.waitForSelector('text=Open my notebook');
check('start page explains what the page does', (await text()).includes('Nothing is uploaded'));
await page.getByRole('link', { name: 'Try the practice notebook', exact: true }).click();
await page.waitForTimeout(200);
await settle();
check('practice notebook opens with example experiments', (await page.locator('table.list td.id').count()) === 2);
await shot('home-practice');
await page.setViewportSize({ width: 390, height: 800 });
await open('#/new/experiment');
check('no sideways scrolling on a phone-width screen', await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
await page.setViewportSize({ width: 1280, height: 900 });

await page.evaluate(() => navigator.serviceWorker.ready);
await page.waitForFunction(async () => (await caches.keys()).length > 0);
await context.setOffline(true);
await page.reload();
await page.waitForSelector('text=Open my notebook');
await page.getByRole('link', { name: 'Try the practice notebook', exact: true }).click();
await page.waitForTimeout(200);
await settle();
check('the page works with no network after the first visit', (await page.locator('table.list td.id').count()) === 2);
await context.setOffline(false);

const real = errors.filter((e) => !/fonts\.g|ERR_INTERNET_DISCONNECTED|Failed to load resource/.test(e));
check('no script errors', real.length === 0, real.join(' | '));

await browser.close();
server.close();
console.log(failures.length ? `\n${failures.length} failed` : '\nall passed');
process.exit(failures.length ? 1 : 0);
