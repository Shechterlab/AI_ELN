/* The notebook page. Everything it does goes through the tools in lib/tools.js, the same list the
   MCP server exposes; this file is only screens and buttons. No framework, no build step. */

import { TOOLS, callTool, isReadOnlyCall, openAiTools, mcpTools, textStamp } from './lib/tools.js';
import { loadVault, ciIn, sortedById, sections, sectionIsEmpty, panelRows, isSyncedCopy } from './lib/vault.js';
import { findNotes, citedIn, exportScope, tableCell } from './lib/query.js';
import { picturesOf, tablesOf, readTable, FINISHED } from './lib/figures.js';
import { guessColumns } from './lib/plot.js';
import { protocolFiles, protocolCopies, canConvert } from './lib/protocols.js';
import { paperFiles, newPaperFiles, paperFileOf, fullTextPath } from './lib/papers.js';
import { methodsIn } from './lib/jats.js';
import { lookUpDataset, getDataset, datasetFolder, firstChoice, sizeText } from './lib/datasets.js';
import { filesToCheck } from './lib/figcheck.js';
import { JOURNALS, journalNamed } from './lib/journals.js';
import { manuscriptFigures } from './lib/validate.js';
import { mdToHtml } from './lib/markdown.js';
import { splitFrontMatter, parseFrontMatter, setHeaderField, csvItems } from './lib/frontmatter.js';
import { templateText, sectionForEdit } from './lib/templates.js';
import { needsAttention } from './lib/attention.js';
import { properIds, ensureVaultDirs, addFile, readNotebook, setNotebookOwner, notebookPerson, knownInitials, initialsOf, inAnotherNotebook, looksLikeNotebook, holdsNotebooks } from './lib/create.js';
import { manifestPath, renderSnapshotHtml, readManifest, folderFiles, isLitter } from './lib/closeout.js';
import { sha256Hex } from './lib/sha256.js';
import { loadLab, recordTitle } from './lib/lab.js';
import { labContents, writeLabContents } from './lib/inventory.js';
import { labReady } from '../assets/brand.js';
import { cleanInitials, slugify } from './lib/names.js';
import { guessMime } from './lib/mime.js';
import { AGENTS_MD } from './lib/conventions.js';
import { ElnError, KIND_DIR, ID_FIELD, REF_FIELDS, DATE_FIELDS, SUBFOLDERS, FIGURE_SUBFOLDERS, MANUSCRIPT_SUBFOLDERS, STATUS, SAMPLE_LETTERS, EXPERIMENT_TYPES, MEETING_TAG, FOLDER_KINDS } from './lib/schema.js';
import { esc, unesc, cmp, dirname, basename, isoDate, validDate, decodeText, toBase64 } from './lib/text.js';
import { exists, isDir, readText, writeText, SubStore } from './store/base.js';
import { FileListStore } from './store/filelist.js';
import { MemoryStore } from './store/memory.js';
import { FsAccessStore, canPickFolders, pickFolder, allowed, rememberFolder, recallFolder, forgetFolder, PROTOCOLS_KEY, PAPERS_KEY } from './store/fsaccess.js';

const $ = (sel) => document.querySelector(sel);
const main = $('#main');
const state = {
  store: null, handle: null, kind: '', readOnly: false, pending: null, vault: null, person: readPerson(), flash: '', draft: null, urls: [], drawn: null, dataset: null, download: null,
  labText: null, lab: null, dirty: false, owner: null, parent: null, waiting: {},
};

/* The top bar: the records used every day, and two menus. */
const NAV = [['#/', 'Home'], ['#/experiments', 'Experiments'], ['#/figures', 'Figures'], ['#/manuscripts', 'Manuscripts']];
const MENUS = [['Library', [['#/samples', 'Samples'], ['#/protocols', 'Protocols'], ['#/papers', 'Papers'], ['#/projects', 'Projects'], ['#/folder', 'All files']]],
  ['Tools', [['#/check', 'Check'], ['#/brief', 'Meeting brief'], ['#/export', 'Export'], ['#/ai', 'Ask the AI']]]];
const TITLES = { samples: 'Samples', protocols: 'Protocols', papers: 'Papers', projects: 'Projects', plot: 'Plot', dataset: 'Public dataset', size: 'Figure size', owner: 'Whose notebook', check: 'Check', brief: 'Meeting brief', export: 'Export', ai: 'Ask the AI', settings: 'Settings', adopt: 'Older folders', folder: 'All files' };

const ASKS = [
  ['Check that a Results section matches its data', 'Re-analyse 4-data_processed/JSRe0007_quant.csv the way the note describes and tell me whether the numbers in Results match.', 'Codex / Claude Code'],
  ['Report a test properly', 'Which test fits this design? Write the Results sentence in the standard format with effect size and CI.', 'both'],
  ['Plot the numbers', 'Plot the quantification of JSRe0007, every replicate with the mean and SD, and save it as the result figure.', 'Codex / Claude Code'],
  ['Check a figure before it goes out', 'Look at JSRe0007\'s result figure. Are the axes labelled, is n stated, and does it match its data file?', 'Codex / Claude Code'],
  ['Draft a paragraph from a note', 'Draft the Results paragraph for JSRe0007 from its Results and Interpretation only, experiment ID after each claim.', 'both'],
  ['Push back on an interpretation', 'What would falsify the Interpretation in JSRe0007? What is the strongest alternative explanation?', 'both'],
];

/* ---------- small helpers ---------- */

const LABELS = {
  notebook_reference: 'Paper notebook page', raw_data_path: 'Raw data location', experiment_type: 'Experiment type',
  related_experiments: 'Related experiments', date_started: 'Started', date_completed: 'Completed', date_created: 'Created',
  date_final: 'Final on', date_submitted: 'Submitted', date_accepted: 'Accepted', storage_location: 'Storage location',
  lead_author: 'Lead author', figures: 'Figures, in order', supplementary_figures: 'Supplementary figures, in order',
  width_mm: 'Width (mm)', height_mm: 'Height (mm)', sample_type: 'Type', doi: 'DOI', pmid: 'PubMed', pmcid: 'PubMed Central', file: 'PDF', date_added: 'Added', protocols: 'Protocols', samples: 'Samples used',
};
/** A header field in words: 'storage_location' -> 'Storage location'. */
const label = (k) => LABELS[k] || k[0].toUpperCase() + k.slice(1).replaceAll('_', ' ');

/** An example ID in the owner's own initials: ex('e', 2) -> 'MLCe0002'. */
const ex = (letter, n) => `${(state.owner && state.owner.initials) || state.person.initials || 'JSR'}${letter}${String(n).padStart(4, '0')}`;

function readPerson() {
  try {
    const p = JSON.parse(localStorage.getItem('ai-eln-person') || '{}');
    return { initials: cleanInitials(p.initials || ''), researcher: String(p.researcher || '') };
  } catch (e) {
    return { initials: '', researcher: '' };
  }
}

const ctx = () => ({ store: state.store, person: state.person, labText: state.labText });
function run(name, args = {}) {
  if (state.readOnly && !isReadOnlyCall(name, args)) throw new ElnError('This notebook is open for viewing only. Nothing was changed.', 'read_only');
  return callTool(ctx(), name, args);
}
const canWrite = () => !state.readOnly;
const msg = (kind, html) => `<div class="msg ${kind}" role="status">${html}</div>`;
const pill = (s) => `<span class="pill ${esc(s)}">${esc(s || '-')}</span>`;
const noteLink = (id) => `<a href="#/note/${encodeURIComponent(id)}">${esc(id)}</a>`;
/** A folder or a file of the notebook as a link, and as text that can be copied. */
const pathHref = (what, path) => `#/${what}${path ? '/' + path.split('/').map(encodeURIComponent).join('/') : ''}`;
const folderLink = (path, text = '') => `<a href="${esc(pathHref('folder', path))}">${esc(text || path)}</a>`;
const fileLink = (path, text = '') => `<a href="${esc(pathHref('file', path))}">${esc(text || path)}</a>`;
const copyPath = (path) => ` <button class="link" data-act="copy-path" data-path="${esc(path)}">Copy path</button>`;
const options = (items, selected = '') => items.map((x) => `<option value="${esc(x)}"${x === selected ? ' selected' : ''}>${esc(x)}</option>`).join('');
const datalist = (id, items) => `<datalist id="${id}">${items.map((x) => `<option value="${esc(x)}">`).join('')}</datalist>`;

/** Go to a screen and wait until it is drawn. */
async function go(hash) {
  if (location.hash.split('?')[0] !== hash.split('?')[0]) state.toTop = true;
  if (location.hash !== hash) location.hash = hash;
  await render();
}

function route() {
  const raw = location.hash.replace(/^#/, '') || '/';
  const [path, query = ''] = raw.split('?');
  return { parts: path.split('/').filter(Boolean).map(decodeURIComponent), q: new URLSearchParams(query) };
}

function download(name, content, type = 'application/octet-stream') {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const a = Object.assign(document.createElement('a'), { href: url, download: name });
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch (e) {
    const t = Object.assign(document.createElement('textarea'), { value: text });
    document.body.appendChild(t);
    t.select();
    const ok = document.execCommand('copy');
    t.remove();
    return ok;
  }
}

/** A refusal from the tools, in the words of the page: a sentence that starts with a capital, without the
    notes meant for a program. */
function plain(message) {
  const m = /^"(\w+)" is required$/.exec(message);
  const text = m ? `Fill in the ${m[1].replaceAll('_', ' ')}.` : message.replace(', or complete anyway (force)', '');
  return /^(a|an|the|no|there|this|give|choose|which|who|initials|status|date|field|subfolder|project|type) /.test(text) ? text[0].toUpperCase() + text.slice(1) : text;
}

function fail(e) {
  if (e && e.name === 'ElnError') {
    state.flash = msg('err', esc(plain(e.message))
      + (e.code === 'sections_empty' ? ` <button class="btn small" data-act="complete" data-force="1" data-id="${esc(e.data.id)}">Complete anyway</button>` : ''));
  } else if (e && (e.name === 'NotAllowedError' || e.name === 'SecurityError')) {
    state.store = null;
    state.flash = msg('warn', 'The browser no longer has permission to use the folder. Open it again.');
  } else {
    console.error(e);
    state.flash = msg('err', `Something went wrong: ${esc(e && e.message ? e.message : e)}`);
  }
}

/** Run something that changes the notebook, then draw the page again. */
async function work(fn, afterRefusal = null) {
  main.setAttribute('aria-busy', 'true');
  try {
    await fn();
  } catch (e) {
    fail(e);
    await render();
    if (afterRefusal) afterRefusal();
  } finally {
    main.removeAttribute('aria-busy');
  }
}

/* ---------- opening a notebook ---------- */

const text1 = (v) => (typeof v === 'string' ? v : '');

/** The notebooks directly inside a folder that is not one itself: one folder per person, side by side. */
async function childNotebooks(store) {
  const out = [];
  const dirs = ((await store.list('')) || []).filter((e) => e.kind === 'dir' && !e.name.startsWith('.')).map((e) => e.name).sort(cmp);
  for (const name of dirs) {
    if (!(await looksLikeNotebook(store, name))) continue;
    const known = await readNotebook(new SubStore(store, name));
    out.push({ name, owner: text1(known.owner), initials: text1(known.initials) });
  }
  return out;
}

/** Who is writing: the owner named in the notebook's notebook.md, or else the initials saved in this
    browser. A notebook that names its owner is that person's, whoever used this browser last. */
async function usePerson(store) {
  const [initials, owner] = await notebookPerson(store);
  state.owner = initials ? { initials, researcher: owner || initials } : null;
  state.person = state.owner || readPerson();
}

/** Make the notebook folders in a folder, and write whose notebook it is. `who` is the person the notebook
    is for, as typed on the set-up screen: not necessarily the person who used this browser last. */
async function setUp(store, who) {
  await ensureVaultDirs(store, true);
  await setNotebookOwner(store, who.researcher, who.initials);
}

/** The name and initials typed on a set-up form, or null after showing what is wrong. */
function ownerFrom(d) {
  const initials = cleanInitials(d.initials);
  const researcher = (d.researcher || '').trim();
  if (!initials || !researcher) throw new ElnError(!researcher ? 'Enter the full name of the person the notebook is for.' : 'Initials are 2 to 4 letters, like JSR.');
  if (initials.length === 2 && !d.two_letters) {
    state.askTwoLetters = true;
    throw new ElnError(`${initials} is only two letters, so it may be the same as a labmate's. Use three (first, middle, last), or tick “Keep two letters”.`);
  }
  return { initials, researcher };
}

/** The two boxes that say whose notebook a new one is. */
function ownerFields(prefix, prefill = true) {
  /* a notebook started next to others is for someone else: its boxes start empty */
  const p = prefill ? readPerson() : { initials: '', researcher: '' };
  return `<div class="row"><div><label for="${prefix}-owner">Full name</label>
      <input type="text" id="${prefix}-owner" name="researcher" required value="${esc(p.researcher)}" placeholder="Jacob S. Roth"></div>
    <div><label for="${prefix}-initials">Initials (2 to 4 letters, 3 is best)</label>
      <input type="text" id="${prefix}-initials" name="initials" required maxlength="4" value="${esc(p.initials)}" placeholder="JSR">
      <div class="hint">IDs start with them, like <code>JSRe0001</code>.</div>
      ${state.askTwoLetters ? '<label class="check"><input type="checkbox" name="two_letters" value="1"> Keep two letters</label>' : ''}</div></div>`;
}

/* the two folders outside the notebook that it can read: protocols, and PDFs of papers */
const OUTSIDE = { protocols: { key: PROTOCOLS_KEY, store: 'protocolFolder' }, papers: { key: PAPERS_KEY, store: 'paperFolder' } };

/** The folders chosen earlier, if the browser still lets this page read them (or says yes when asked). */
async function useFolders(store, ask = '') {
  if (!canPickFolders()) return;
  for (const [name, f] of Object.entries(OUTSIDE)) {
    if (store[f.store] || (ask && ask !== name)) continue;
    const handle = await recallFolder(f.key);
    state.waiting[name] = handle && !(await allowed(handle, !!ask, 'read').catch(() => false)) ? handle : null;
    if (handle && !state.waiting[name]) store[f.store] = new FsAccessStore(handle);
  }
}

async function attach(store, kind, { handle = null, readOnly = false, keepScreen = false, then = '#/' } = {}) {
  state.store = store;
  state.handle = handle;
  state.kind = kind;
  state.readOnly = readOnly;
  state.pending = null;
  await usePerson(store);
  if (kind !== 'practice') await useFolders(store);
  /* a notebook that does not say whose it is asks before anything is made in it */
  if (!readOnly && kind !== 'practice' && !state.owner && !keepScreen) then = '#/owner';
  if (handle && kind === 'folder') {
    await rememberFolder(handle);
    try { localStorage.setItem('ai-eln-view-only', readOnly ? '1' : ''); } catch (e) { /* private mode */ }
  }
  await go(keepScreen && location.hash.length > 2 ? location.hash : then);
}

const openHandle = (handle, kind = 'folder', opts = {}) => openStore(new FsAccessStore(handle), handle, kind, opts);

/** One notebook of a folder that holds several: [store, handle]. */
async function childOf({ store, handle, readOnly }, name) {
  if (!handle) return [store.child(name), null];
  const h = await handle.getDirectoryHandle(name);
  const child = new FsAccessStore(h);
  if (!readOnly) child.above = store;
  return [child, h];
}

/** The records of all the notebooks in the chosen folder, newest experiments first, or the ones that match a search. */
function labHits(q = '') {
  const { books } = state.pending;
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  const all = books.flatMap((b) => Object.entries(b.rows).flatMap(([kind, rows]) => rows.map((r) => ({ b, kind, text: r.map((c) => unesc(c[2])) }))));
  const hits = words.length ? all.filter((x) => { const t = [x.b.owner, ...x.text].join(' ').toLowerCase(); return words.every((w) => t.includes(w)); })
    : all.filter((x) => x.kind === 'Experiments').sort((x, y) => cmp(y.text[4], x.text[4]));
  const most = words.length ? 50 : 12;
  if (!hits.length) return words.length ? '<p>No matches.</p>' : '<p class="hint">No experiments yet.</p>';
  return `<div class="table-wrap"><table class="list"><tr><th>ID</th><th>Title</th><th>Notebook</th></tr>${hits.slice(0, most).map(({ b, kind, text }) => `<tr>
    <td class="id"><a href="#" data-act="open-child" data-name="${esc(b.folder)}" data-id="${esc(text[0])}">${esc(text[0])}</a></td>
    <td><a href="#" data-act="open-child" data-name="${esc(b.folder)}" data-id="${esc(text[0])}">${esc(text[1])}</a>${kind === 'Experiments' && text[2] ? `<div class="hint">${esc(text[2])}</div>` : kind === 'Samples' && text[3] ? `<div class="hint">${esc(text[3])}</div>` : ''}</td>
    <td class="who">${esc(b.owner)}</td></tr>`).join('')}</table></div>${hits.length > most ? `<p class="hint">${most} of ${hits.length} shown.${words.length ? '' : ' Search to see the others.'}</p>` : ''}`;
}

/** Below the notebooks of a shared folder: everyone's records. The same list is kept in the folder as Contents.html. */
async function showLab(pending) {
  try {
    pending.books = await labContents(pending.store);
    const kept = !pending.readOnly && pending.books.length > 1 ? await writeLabContents(pending.store, { create: true, books: pending.books }).catch(() => null) : null;
    const box = $('#lab-list');
    if (state.pending !== pending || !box) return;
    box.innerHTML = `<h2>Everyone's records</h2>
      <input type="search" id="lab-q" class="wide" aria-label="Search all the notebooks" placeholder="Search all the notebooks">
      <div id="lab-hits">${labHits()}</div>
      ${kept === null ? '' : `<p class="hint">The full list is <code>Contents.html</code> in “${esc(pending.store.label)}”.</p>`}`;
  } catch (e) {
    const box = $('#lab-list');
    if (box && state.pending === pending) box.innerHTML = msg('warn', `The list of everyone's records could not be made: ${esc(e.message)}`);
  }
}

/** What a chosen folder is when it is a part of a notebook, in words, or ''. */
async function partOfNotebook(store) {
  const inside = ((await store.list('')) || []).filter((e) => e.kind === 'dir').map((e) => e.name);
  const patterns = Object.values(FOLDER_KINDS);
  if (inside.includes('1-notes') || patterns.some((p) => p.test(store.label))) return 'one record of a notebook';
  if (Object.values(KIND_DIR).includes(store.label) || inside.some((n) => patterns.some((p) => p.test(n)))) return 'a folder inside a notebook';
  return '';
}

async function openStore(store, handle, kind, { readOnly = false, keepScreen = false, then = '#/' } = {}) {
  const children = await childNotebooks(store);
  /* a folder whose own folders are notebooks is a folder of notebooks, whatever else it holds */
  const holder = await holdsNotebooks(store, children.map((c) => c.name));
  if (!holder && await looksLikeNotebook(store)) return attach(store, kind, { handle, readOnly, keepScreen, then });
  const part = children.length ? '' : await partOfNotebook(store);
  if (part || (readOnly && !children.length)) {
    state.flash = msg('warn', part ? `“${esc(store.label)}” is ${part}. Choose the folder above it: the one that contains the folder <b>Experiments</b>.`
      : `“${esc(store.label)}” is not a notebook: it has no folder named Experiments. Choose the folder that contains it.`);
    return render();
  }
  state.pending = { store, kind, handle, readOnly, children, names: ((await store.list('')) || []).map((e) => e.name).sort(cmp) };
  return render();
}

async function seedPractice(store) {
  const c = { store, person: { initials: 'ALX', researcher: 'Alex Example' } };
  await callTool(c, 'create_project', { project_id: 'Example-Project', title: 'Example project (practice data)' });
  await callTool(c, 'create_protocol', { name: 'WesternBlot', title: 'Western blot' });
  const s = await callTool(c, 'create_sample', { sample_type: 'antibody', title: 'anti-example antibody', source: 'practice data', storage: 'Fridge 1, door' });
  const e = await callTool(c, 'create_experiment', {
    title: 'Example blot: treated versus control', project: 'Example-Project', exp_type: 'WesternBlot',
    protocol: 'P_WesternBlot', samples: s.id, tags: MEETING_TAG,
  });
  await callTool(c, 'write_section', { id: e.id, section: 'Objective', text: 'Practice entry. Does the treatment change the band intensity?' });
  await callTool(c, 'write_section', { id: e.id, section: 'Results', text: 'Practice entry, not real data. Replace this with what you saw.' });
  await callTool(c, 'write_section', { id: e.id, section: 'Interpretation', text: 'Practice entry, not real data.' });
  await callTool(c, 'create_experiment', { title: 'Second example experiment', project: 'Example-Project' });
}

async function viewConnect() {
  if (state.pending) {
    const { store, names, children, readOnly } = state.pending;
    const newHere = readOnly ? '' : `<form class="stack card" data-form="new-child"><h2>Start another notebook here</h2>
        ${ownerFields('c', false)}
        <label for="c-name">Folder name <span class="hint">(empty: the full name)</span></label>
        <div class="inline"><input type="text" id="c-name" name="name" maxlength="80"><button class="btn primary">Start the notebook</button></div></form>`;
    if (children.length) {
      return `<div class="connect"><h1>“${esc(store.label)}” holds ${children.length} notebook${children.length !== 1 ? 's' : ''}</h1>
        <p>Choose the one to ${readOnly ? 'view' : 'open'}.</p>
        <div class="grid">${children.map((c) => `<a class="tile" href="#" data-act="open-child" data-name="${esc(c.name)}"><b>${esc(c.owner || c.name)}${c.initials ? ` (${esc(c.initials)})` : ''}</b><span>${esc(c.name)}/</span></a>`).join('')}</div>
        <div id="lab-list"><p class="hint">Reading the notebooks…</p></div>
        ${newHere ? `<details style="margin-top:14px"><summary>Start another notebook here</summary>${newHere}</details>` : ''}
        <div class="actions"><button class="btn" data-act="cancel-pending">Choose a different folder</button></div></div>`;
    }
    return `<div class="connect"><h1>Start a new notebook in “${esc(store.label)}”</h1>
      <p>${names.length ? `This folder holds ${names.length} item${names.length !== 1 ? 's' : ''} already (${names.slice(0, 4).map(esc).join(', ')}${names.length > 4 ? ', ...' : ''}). Nothing in it is changed.` : 'The folder is empty.'}
        A notebook is these folders and one text file: <code>Experiments</code>, <code>Protocols</code>, <code>Samples</code>, <code>Projects</code>, <code>notebook.md</code>.</p>
      <form class="stack card" data-form="setup-here">
        ${ownerFields('u')}
        <div class="actions" style="margin-top:16px"><button class="btn primary">Set up the notebook here</button>
          <button type="button" class="btn" data-act="cancel-pending">Choose a different folder</button></div></form>
      ${newHere ? `<details style="margin-top:14px"><summary class="hint">Several people in this folder? Give each a folder of their own.</summary>${newHere}</details>` : ''}</div>`;
  }
  const can = canPickFolders();
  const remembered = can ? await recallFolder() : null;
  return `<div class="connect"><h1>Lab notebook</h1>
    <p>A notebook is a folder on your computer. This page reads and writes the files in it. Nothing is uploaded.</p>
    ${can ? `<div class="choices">
      <div class="card"><h2>Open my notebook</h2><p>Choose your notebook folder.</p>
        <div class="actions">${remembered ? `<button class="btn primary" data-act="reopen">Reopen “${esc(remembered.name)}”</button>` : ''}
          <button class="btn${remembered ? '' : ' primary'}" data-act="pick">${remembered ? 'Open a different folder' : 'Open notebook folder'}</button></div></div>
      <div class="card"><h2>Start a new notebook</h2><p>Make a new, empty folder where you keep your work, and choose it.</p>
        <div class="actions"><button class="btn${remembered ? '' : ' primary'}" data-act="pick">Start a new notebook</button></div></div></div>
      <p class="hint"><a href="#" data-act="pick-view">View a notebook without changing it</a> · <a href="#" data-act="practice">Try the practice notebook</a></p>`
    : `<div class="card"><h2>View a notebook</h2><p>This browser can show a notebook but not change it.</p>
        <div class="actions"><label class="btn primary">Choose the folder<input type="file" id="folder-input" webkitdirectory multiple hidden></label></div>
        <p class="hint">The browser may call this an upload. The files are read on this computer and are not sent anywhere.</p></div>
      <p class="hint">To write, use Chrome or Edge on a computer. <a href="#" data-act="practice">Try the practice notebook</a></p>`}</div>`;
}

/* ---------- screens ---------- */

function needSetup() {
  return state.person.initials ? '' : msg('warn', 'First time here: enter your initials and name. <a href="#/settings">Set up initials and name</a>.');
}

/** The records of one kind. Of two notes with one ID only the record is listed; Check shows the other one. */
const records = (v, kind) => sortedById(v.notes[kind]).filter((n) => v.get(n.id) === n);

/** Above a notebook that is open for viewing: how to change it, when this browser can. */
const viewOnlyNote = () => msg('warn', `Open for viewing only.${state.handle ? ' <button class="btn small" data-act="allow-edit">Edit this notebook</button>' : ''}`);

/** A list of experiments. `project`: with the project of each. */
function expTable(exps, project = true) {
  const rows = exps.map((e) => `<tr><td class="id">${noteLink(e.id)}</td><td><a href="#/note/${encodeURIComponent(e.id)}">${esc(e.get('title'))}</a>${ciIn(MEETING_TAG, e.getList('tags')) ? ' <span class="pill meeting">lab meeting</span>' : ''}</td>`
    + `${project ? `<td class="soft">${esc(e.getList('project').join(', '))}</td>` : ''}<td class="soft nowrap">${esc(e.get('date_started'))}</td><td>${pill(e.get('status'))}</td></tr>`).join('');
  return `<div class="table-wrap"><table class="list"><tr><th>ID</th><th>Title</th>${project ? '<th>Project</th>' : ''}<th>Started</th><th>Status</th></tr>${rows}</table></div>`;
}

async function viewHome() {
  const v = state.vault;
  const w = canWrite();
  const waiting = w ? (await run('adopt_folder', {})).folders.length : 0;
  const flaggedOf = (e) => ciIn(MEETING_TAG, e.getList('tags'));
  const all = records(v, 'experiment').reverse();
  const exps = [...all.filter(flaggedOf), ...all.filter((e) => !flaggedOf(e))]; // what is flagged for lab meeting comes first
  const odd = (await needsAttention(state.store, v)).length;
  const kinds = [['sample', 'Sample'], ['protocol', 'Protocol'], ['project', 'Project'], ['figure', 'Figure'], ['manuscript', 'Manuscript'], ['paper', 'Published paper']];
  return `${w ? needSetup() : viewOnlyNote()}<h1>${state.person.initials ? `${esc(state.person.researcher)}'s notebook` : esc(recordTitle(state.lab))}</h1>
    ${w ? `<div class="actions"><a class="btn primary" href="#/new/experiment">New experiment</a>
      <details class="more"><summary class="btn">New…</summary><div class="menu">${kinds.map(([k, text]) => `<a class="btn" href="#/new/${k}" aria-label="New ${k}">${text}</a>`).join('')}</div></details></div>` : ''}
    ${odd ? msg('warn', `<a href="#/check">${odd} ${odd === 1 ? 'file' : 'files'} cannot be shown as ${odd === 1 ? 'a record' : 'records'}</a>`) : ''}
    ${waiting ? `<p class="hint"><a href="#/adopt">${waiting} older folder${waiting !== 1 ? 's' : ''} can be made into ${waiting === 1 ? 'an experiment' : 'experiments'}</a></p>` : ''}
    ${all.length ? expTable(exps.slice(0, 12), false) : '<p class="hint">No experiments yet.</p>'}
    ${all.length > 12 ? `<p><a href="#/experiments">All ${all.length} experiments</a></p>` : ''}
    <p class="hint lab">${esc(recordTitle(state.lab))}</p>`;
}

/** The experiments that match the search boxes, newest first, as on Home. */
function experimentHits(f) {
  const hits = findNotes(state.vault, 'experiment', { project: f.project, status: f.status, text: f.q, tag: f.tag }).filter((n) => state.vault.get(n.id) === n).reverse();
  return hits.length ? expTable(hits) : '<p>No matches.</p>';
}

function viewExperiments(q) {
  const f = Object.fromEntries(['q', 'project', 'status', 'tag'].map((k) => [k, q.get(k) || '']));
  const projects = [...new Set(state.vault.notes.experiment.flatMap((e) => e.getList('project')))].sort(cmp);
  return `<h1>Experiments</h1>
    <form class="filters" data-form="filter">
      <div><label for="f-q">Search</label><input type="search" id="f-q" name="q" value="${esc(f.q)}"></div>
      ${projects.length ? `<div><label for="f-p">Project</label><select id="f-p" name="project"><option value="">any</option>${options(projects, f.project)}</select></div>` : ''}
      <div><label for="f-s">Status</label><select id="f-s" name="status"><option value="">any</option>${options(STATUS.experiment, f.status)}</select></div>
      <div><label class="check"><input type="checkbox" name="tag" value="${MEETING_TAG}"${f.tag ? ' checked' : ''}> Flagged for lab meeting</label></div></form>
    <div class="actions">${canWrite() ? '<a class="btn primary" href="#/new/experiment">New experiment</a>' : ''}</div>
    <div id="hits">${experimentHits(f)}</div>`;
}

/* ---------- the folder itself ---------- */

const size = (n) => (n < 1000 ? `${n} B` : n < 1e6 ? `${(n / 1e3).toFixed(n < 1e4 ? 1 : 0)} kB` : n < 1e9 ? `${(n / 1e6).toFixed(n < 1e7 ? 1 : 0)} MB` : `${(n / 1e9).toFixed(1)} GB`);
/** The record that a folder or file belongs to. */
const ownerOf = (path) => state.vault.allNotes().find((n) => n.id && state.vault.get(n.id) === n && (path === n.path || (n.folder && (path === n.folder || path.startsWith(n.folder + '/')))));

/** Where a folder or file is: each folder above it is a link. */
function crumbs(path) {
  const parts = path ? path.split('/') : [];
  const up = [folderLink('', state.store.label || 'notebook'), ...parts.slice(0, -1).map((p, i) => folderLink(parts.slice(0, i + 1).join('/'), p))];
  return `<nav class="crumbs path" aria-label="Folder">${(parts.length ? up : []).join(' / ')}</nav>`;
}

/** Any folder of the notebook, as it is on the disk. */
async function viewFolder(path) {
  const entries = (await state.store.list(path) || []).filter((e) => !e.name.startsWith('.') && !isLitter(e.name));
  if (!entries.length && !(await isDir(state.store, path))) return `${crumbs(path)}<h1>Not found</h1><p>There is no folder ${esc(path)}.</p>`;
  const at = (name) => (path ? `${path}/${name}` : name);
  entries.sort((a, b) => (a.kind === b.kind ? cmp(a.name, b.name) : a.kind === 'dir' ? -1 : 1));
  const facts = await Promise.all(entries.map((e, i) => (e.kind === 'file' && i < 400 ? state.store.stat(at(e.name)) : null)));
  const rows = entries.map((e, i) => `<tr><td>${e.kind === 'dir' ? `<b>${folderLink(at(e.name), e.name + '/')}</b>` : e.kind === 'file' ? fileLink(at(e.name), e.name) : esc(e.name)}</td>`
    + `<td class="soft nowrap">${facts[i] ? size(facts[i].size) : ''}</td><td class="soft nowrap">${facts[i] ? isoDate(new Date(facts[i].mtime)) : ''}</td></tr>`).join('');
  const n = path ? ownerOf(path) : null;
  return `${crumbs(path)}<h1>${esc(path ? basename(path) : state.store.label || 'Notebook')}</h1>
    ${n ? `<p>Part of ${noteLink(n.id)} ${esc(n.get('title'))}</p>` : ''}
    ${path ? `<div class="path">${esc(path)}${copyPath(path)}</div>` : ''}
    ${entries.length ? `<div class="table-wrap"><table class="list"><tr><th>Name</th><th>Size</th><th>Changed</th></tr>${rows}</table></div>` : '<p>This folder is empty.</p>'}`;
}

/** Any file of the notebook: what is in it, when the browser can show it, and where it is. */
async function viewFile(path) {
  const s = await state.store.stat(path);
  if (!s || s.kind !== 'file') return `${crumbs(path)}<h1>Not found</h1><p>There is no file ${esc(path)}.</p>`;
  const type = guessMime(path) || '';
  const n = ownerOf(path);
  const odd = (await needsAttention(state.store, state.vault)).find((x) => x.path === path);
  let shown = '<p class="hint">Open this file in the program it was made with.</p>';
  if (/^image\//.test(type) && !/tiff/.test(type)) shown = `<img src="eln-file:${esc(path)}" alt="${esc(basename(path))}">`;
  else if (s.size < 3e6 && !/pdf|zip|officedocument|opendocument|msword|excel|powerpoint/.test(type)) {
    const text = decodeText(await state.store.readBytes(path), false);
    if (!text.includes('\0')) shown = `<pre class="file">${esc(text.length > 300000 ? text.slice(0, 300000) + '\n…' : text)}</pre>`;
  }
  return `${crumbs(path)}<h1>${esc(basename(path))}</h1>
    ${odd ? attentionCard(odd, false) : ''}
    ${n ? `<p>${n.path === path ? 'The note of' : 'Part of'} ${noteLink(n.id)} ${esc(n.get('title'))}</p>` : ''}
    <div class="path">${esc(path)}${copyPath(path)} · ${size(s.size)} · changed ${isoDate(new Date(s.mtime))}</div>
    <div class="actions"><button class="btn" data-act="open-file" data-path="${esc(path)}">Open</button>
      <button class="btn" data-act="save-file" data-path="${esc(path)}">Download</button></div>
    ${shown}`;
}

/** A file that is not read as a record: why, and what to do. */
const attentionCard = (x, link = true) => `<div class="card attention">${link ? `<div class="path">${x.why.startsWith('This folder') ? folderLink(x.folder) : fileLink(x.path)}</div>` : ''}
    <div class="issue">${esc(x.why)} ${x.can ? '' : esc(x.advice)}</div>
    ${x.can && canWrite() ? `<div class="actions"><button class="btn small" data-act="repair" data-path="${esc(x.path)}">${x.why.startsWith('This folder') ? 'Add the note' : `Make it ${esc(x.id)}`}</button>
      ${x.why.startsWith('This folder') ? '' : '<span class="hint">Its text stays as it is.</span>'}</div>` : ''}</div>`;

/** After a file was made into a record: the record, with what to look at. */
async function converted(r) {
  state.flash = msg('ok', `<b>${esc(r.id)}</b> was made from ${esc(r.from)}. Compare it with the file before you use it.`)
    + (r.notes.length ? msg('warn', r.notes.map(esc).join(' ')) : '');
  await go(`#/note/${r.id}`);
}

async function paperAdded(r) {
  state.flash = msg('ok', r.already ? `<b>${esc(r.id)}</b> was here already.` : `Added <b>${esc(r.id)}</b>${r.full_text ? ' with its full text' : '. The full text is not open access'}.`)
    + r.warnings.map((x) => msg('warn', esc(x))).join('');
  await go(`#/note/${r.id}`);
}

/** What became of many files at once: how many were made, and each one that needs a person. */
const several = (count, what, rest) => msg('ok', `${count} ${what}.`)
  + rest.filter(([list]) => list.length).map(([list, text, line]) => msg('warn', `${text}<ul>${list.map((x) => `<li>${line(x)}</li>`).join('')}</ul>`)).join('');

/** The protocols: the records, then the plain files, which stay as they are. */
async function viewProtocols() {
  const files = (await protocolFiles(state.store)).filter((f) => !state.vault.get(f.id)); // one made into a record is listed as that
  const own = files.filter((f) => !f.outside), other = files.filter((f) => f.outside);
  const table = (list) => `<div class="table-wrap"><table class="list files-list"><tr><th>ID</th><th>File</th></tr>${list.map((f) => `<tr><td class="id">${esc(f.id)}</td>
    <td><a href="#" data-act="open-file" data-path="${esc(f.path)}"${f.outside ? ' data-from="protocols"' : ''}>${esc(f.file)}</a>${canWrite() && canConvert(f.file) ? ` <a class="edit" href="#" data-act="convert-protocol" data-id="${esc(f.id)}">Make a record</a>` : ''}</td></tr>`).join('')}</table></div>`;
  const ids = new Set(files.filter((f) => canConvert(f.file)).map((f) => f.id));
  return `${viewList('protocol', 'Protocols', [['id', 'ID'], ['title', 'Title'], ['version', 'Version'], ['status', 'Status']])}
    ${own.length ? `<h2>Files in Protocols</h2>${table(own)}` : ''}
    ${folderHeading('protocols')}${state.store.protocolFolder ? (other.length ? table(other) : '<p>No Word, PDF or text files in it.</p>') : ''}
    ${canWrite() && ids.size > 1 ? `<p><button class="btn small" data-act="convert-all">Make records of all ${ids.size}</button></p>` : ''}
    ${files.length ? '<p class="hint">Choose one under Protocol when you start an experiment. The file is copied into the experiment and stays unchanged here. <b>Make a record</b> turns a Word or text file into a page you can read, edit and search here.</p>' : ''}
    ${folderOffer('protocols', 'Protocols already in a folder, in Word or PDF?')}`;
}

const folderHeading = (name) => {
  const folder = state.store[OUTSIDE[name].store];
  return folder ? `<h2>Files in ${esc(folder.label)} <a class="edit" href="#" data-act="drop-folder" data-name="${name}">Stop using</a></h2>` : '';
};
const folderOffer = (name, question) => {
  const waiting = state.waiting[name];
  if (waiting) return `<h2>Files in ${esc(waiting.name)}</h2><p><button class="btn small" data-act="allow-folder" data-name="${name}">Allow reading this folder</button></p>`;
  return !state.store[OUTSIDE[name].store] && canPickFolders() && canWrite() ? `<p>${question} <button class="btn small" data-act="pick-folder" data-name="${name}">Use that folder</button></p>` : '';
};

/** Published papers: the ones on record, then the PDFs that have no record yet. */
async function viewPapers() {
  const files = newPaperFiles(await paperFiles(state.store), state.vault);
  const own = files.filter((f) => !f.outside), other = files.filter((f) => f.outside);
  const table = (list) => `<div class="table-wrap"><table class="list files-list"><tr><th>File</th></tr>${list.map((f) => `<tr>
    <td>${pdfLink(f)}${canWrite() ? ` <a class="edit" href="#" data-act="add-paper-file" data-file="${esc(f.file)}">Add</a>` : ''}</td></tr>`).join('')}</table></div>`;
  return `${viewList('paper', 'Papers', [['id', 'ID'], ['title', 'Title'], ['journal', 'Journal'], ['year', 'Year']], 'Add a paper')}
    ${own.length ? `<h2>Not added yet, in Papers</h2>${table(own)}` : ''}
    ${folderHeading('papers')}${state.store.paperFolder ? (other.length ? table(other) : '<p>No PDFs that are not added yet.</p>') : ''}
    ${canWrite() && files.length > 1 ? `<p><button class="btn small" data-act="add-all-papers">Add all ${files.length}</button></p>` : ''}
    ${folderOffer('papers', 'PDFs of papers already in a folder?')}`;
}
const pdfLink = (f, text = f.file) => `<a href="#" data-act="open-file" data-path="${esc(f.path)}"${f.outside ? ' data-from="papers"' : ''}>${esc(text)}</a>`;

/** The full text of a paper, as a page. */
async function viewPaperText(id) {
  const n = state.vault.get(id);
  if (!n || n.kind !== 'paper' || !(await exists(state.store, fullTextPath(id)))) return `<h1>${esc(id)}</h1><p>There is no full text of this paper here.</p>`;
  const md = await readText(state.store, fullTextPath(id));
  return `<p><a href="#/note/${encodeURIComponent(id)}">Back to ${esc(id)}</a></p><div class="card note">${mdToHtml(md, { linkIds: false })}</div>`;
}

/** The links and buttons of a paper's page, and where it is cited. */
async function paperParts(n) {
  const w = canWrite();
  const has = await exists(state.store, fullTextPath(n.id));
  const pdf = n.get('file') ? paperFileOf(await paperFiles(state.store), n) : null;
  const methods = has && w ? methodsIn(await readText(state.store, fullTextPath(n.id))) : [];
  const cited = citedIn(state.vault, n.id);
  return {
    actions: `${has ? `<a class="btn" href="#/paper-text/${encodeURIComponent(n.id)}">Full text</a>` : ''}${pdf ? pdfLink(pdf, 'PDF').replace('<a ', '<a class="btn" ') : ''}
      ${methods.length ? `<details class="more"><summary class="btn">Make a protocol from its methods</summary><div class="menu">${methods.map((m) => `<a class="btn" href="#" data-act="paper-protocol" data-id="${esc(n.id)}" data-section="${esc(m.title)}">${esc(m.title)}</a>`).join('')}</div></details>` : ''}`,
    usage: `<h2>Cited in</h2>${cited.length ? `<ul>${cited.map((x) => `<li>${noteLink(x.id)} ${esc(x.get('title'))}</li>`).join('')}</ul>` : `<p>Nowhere yet. Write <code>${esc(n.id)}</code> in any note to cite it.</p>`}`,
  };
}

function viewList(kind, title, cols, add = `New ${kind}`) {
  const notes = records(state.vault, kind);
  const head = cols.map(([, label]) => `<th>${esc(label)}</th>`).join('');
  const rows = notes.map((n) => '<tr>' + cols.map(([field]) => (field === 'id' ? `<td class="id">${noteLink(n.id)}</td>` : field === 'title' ? `<td><a href="#/note/${encodeURIComponent(n.id)}">${esc(n.get('title'))}</a></td>`
    : field === 'status' ? `<td>${pill(n.get('status'))}</td>` : `<td>${esc(n.get(field))}</td>`)).join('') + '</tr>').join('');
  return `<h1>${esc(title)}</h1>${canWrite() ? `<div class="actions"><a class="btn primary" href="#/new/${kind}">${add}</a></div>` : ''}
    ${notes.length ? `<div class="table-wrap"><table class="list"><tr>${head}</tr>${rows}</table></div>` : '<p>None yet.</p>'}`;
}

/** Figures as pictures. `figs` is [[note, label]]; a figure of another notebook is { id } with no picture. */
async function figCards(figs) {
  const cards = [];
  for (const [f, lab] of figs) {
    const pics = f.kind === 'figure' ? await picturesOf(state.store, f) : [];
    const pic = pics.find((p) => !/\.(tiff?|eps)$/i.test(p.path));
    const inner = `<div class="thumb">${pic ? `<img src="eln-file:${esc(pic.path)}" alt="" loading="lazy">` : '<span>No picture yet</span>'}</div>
      <div class="cap"><b>${esc(lab || f.id)}</b>${f.kind === 'figure' ? ' ' + pill(f.get('status')) : ''}<br>${f.kind === 'figure' ? esc(f.get('title')) : 'in another notebook'}<span class="path">${lab ? esc(f.id) : ''}</span></div>`;
    cards.push(f.kind === 'figure' ? `<a class="fig" href="#/note/${encodeURIComponent(f.id)}">${inner}</a>` : `<div class="fig">${inner}</div>`);
  }
  return `<div class="figs">${cards.join('')}</div>`;
}
const figNotes = (figs) => figCards(figs.map((f) => [f, f.get('label')]));

async function viewFigures() {
  const figs = records(state.vault, 'figure');
  return `<h1>Figures</h1>
    ${canWrite() ? '<div class="actions"><a class="btn primary" href="#/new/figure">New figure</a></div>' : ''}
    ${figs.length ? await figNotes(figs) : '<p>None yet. A figure here is one for a paper, a grant or a talk, put together from experiments.</p>'}`;
}

function msTable(notes) {
  const rows = notes.map((m) => `<tr><td class="id">${noteLink(m.id)}</td><td><a href="#/note/${encodeURIComponent(m.id)}">${esc(m.get('title'))}</a></td><td class="soft">${esc(m.get('journal'))}</td><td>${pill(m.get('status'))}</td></tr>`).join('');
  return `<div class="table-wrap"><table class="list"><tr><th>ID</th><th>Title</th><th>Journal</th><th>Status</th></tr>${rows}</table></div>`;
}

function viewManuscripts() {
  const notes = records(state.vault, 'manuscript');
  return `<h1>Manuscripts</h1>
    ${canWrite() ? '<div class="actions"><a class="btn primary" href="#/new/manuscript">New manuscript</a></div>' : ''}
    ${notes.length ? msTable(notes) : '<p>None yet.</p>'}`;
}

async function viewTrace(id) {
  const { markdown } = await run('manuscript_trace', { id });
  state.lastText = markdown;
  const opts = { imgBase: '', imgSrc: (rel) => 'eln-file:' + rel, linkHref: (x) => `#/note/${x}` };
  const cut = markdown.lastIndexOf('\n\nThis list comes from the records');
  const shown = (cut < 0 ? markdown : markdown.slice(0, cut)).replace(/^# .*\n/, '');
  const about = cut < 0 ? '' : markdown.slice(cut);
  return `<h1>Trace of ${esc(id)}</h1>
    <div class="actions"><a class="btn primary" href="#/note/${encodeURIComponent(id)}">Back to the manuscript</a>
      <button class="btn" data-act="download-text" data-name="${esc(id)}_trace_${isoDate().replaceAll('-', '')}.md">Download</button>
      <button class="btn" data-act="copy-text">Copy</button><a class="btn" href="#/check">Check</a>
</div>
    <div class="card note">${mdToHtml(shown, opts)}${about ? `<details><summary class="hint">What this checks</summary>${mdToHtml(about, opts)}</details>` : ''}</div>`;
}

/** The files of an experiment, a figure, or a manuscript, by subfolder, with the form that adds more. */
async function filesCard(n, w) {
  const figure = n.kind === 'figure';
  const manuscript = n.kind === 'manuscript';
  const subs = figure ? FIGURE_SUBFOLDERS : manuscript ? MANUSCRIPT_SUBFOLDERS : SUBFOLDERS;
  /* everything in the folder, by subfolder: the usual ones first, then whatever else somebody put there */
  const groups = new Map();
  for (const p of (await folderFiles(state.store, n.folder)).map((x) => x.slice(n.folder.length + 1))) {
    const dir = dirname(p) === '.' ? '' : dirname(p);
    const name = basename(p);
    if (name.toLowerCase() === 'readme.md' || p === n.path.slice(n.folder.length + 1) || p.split('/').some((x) => x.startsWith('.'))) continue;
    if (!groups.has(dir)) groups.set(dir, []);
    groups.get(dir).push(name);
  }
  const rank = (d) => { const i = subs.indexOf(d.split('/')[0]); return i < 0 ? subs.length : i; };
  const dirs = [...groups.keys()].sort((a, b) => rank(a) - rank(b) || cmp(a, b));
  /* what the tools write (the saved copy, the checksums) comes last, in grey */
  const made = (name) => /_(snapshot_\d{8}\.html|MANIFEST\.sha256)$/.test(name);
  const one = (dir, name) => {
    const path = [n.folder, dir, name].filter(Boolean).join('/');
    return `<a${made(name) ? ' class="made"' : ''} href="${esc(pathHref('file', path))}">${esc(name)}</a>`
      + (w && n.kind === 'experiment' && /\.(csv|tsv)$/i.test(name) ? ` <a class="edit" href="#/plot/${encodeURIComponent(n.id)}?file=${encodeURIComponent(path)}">Plot</a>` : '');
  };
  /* a file of a submission goes into that submission's folder, so those folders are the choices */
  const sent = manuscript ? ((await state.store.list(`${n.folder}/2-submissions`)) || []).filter((e) => e.kind === 'dir' && !e.name.startsWith('.')).map((e) => `2-submissions/${e.name}`).sort(cmp) : [];
  /* where a file goes, in plain words: [value, label]. "5-figures:result" is the result figure, named with _R */
  const targets = figure ? [['3-source', 'The layout file'], ['4-exports', 'The finished figure'], ['1-notes', 'Notes']]
    : manuscript ? [['1-text', 'A draft of the text'], ...sent.map((x) => [x, `Submission ${x.split('/').pop()}`]), ['3-reviews', 'A review or decision letter']]
      : [['2-data_raw', 'Raw data (keeps its name)'], ['5-figures:result', 'The result figure or table'], ['5-figures', 'Another figure'],
        ['4-data_processed', 'Processed data'], ['3-code', 'Code'], ['1-notes', 'Notes']];
  const chosen = state.fileTarget || '';
  state.fileTarget = '';
  return `<h2>Files</h2><div class="card files">${dirs.map((dir) => `<div><b>${esc(dir ? dir + '/' : 'in the folder itself:')}</b> `
    + [...groups.get(dir)].sort((a, b) => made(a) - made(b) || cmp(a, b)).map((name) => one(dir, name)).join(', ') + '</div>').join('')}
    <div>${folderLink(n.folder, 'Open the folder')}</div>
    ${w ? `<form class="drop" data-form="add-files" data-id="${esc(n.id)}">
      <div class="inline"><b>Add files</b><input type="file" name="files" multiple required aria-label="Files to add">
        <select name="subfolder" aria-label="What the file is">${targets.map(([value, text]) => `<option value="${esc(value)}"${value === chosen ? ' selected' : ''}>${esc(text)}</option>`).join('')}</select>
        <button class="btn small">Add</button></div>
      <details class="fields rename"><summary>Rename (optional)</summary><div class="inline" style="margin-top:8px">
        <input type="text" name="description" placeholder="${figure ? 'e.g. a western-quantification' : manuscript ? 'e.g. draft' : 'a few words for the file name'}" size="34" aria-label="Words for the file name">
        <label><input type="checkbox" name="dated"> add today's date</label></div>
        </details>${manuscript && !sent.length ? '<div class="hint" style="margin-top:6px">To add the files of a submission, record the submission first.</div>' : ''}
    </form>${n.kind === 'experiment' ? `<details class="fields"><summary>Get a public dataset</summary>${datasetForm(n.id)}</details>` : ''}` : ''}</div>`;
}

const datasetForm = (id, value = '') => `<form class="inline" data-form="find-dataset" data-id="${esc(id)}" style="margin-top:8px">
  <input type="text" name="accession" required size="20" placeholder="GSE68379" value="${esc(value)}" aria-label="Accession number"><button class="btn small">Look up</button>
  <span class="hint">GEO, SRA, ENCODE, PRIDE or PDB</span></form>`;

/** One public dataset: what it is, and its files to choose from. */
async function viewDataset(id, q) {
  if (!canWrite()) return VIEW_ONLY;
  const n = state.vault.get(id);
  if (!n || n.kind !== 'experiment' || !n.folder) return `<h1>Not found</h1><p>There is no experiment ${esc(id)}.</p>`;
  const asked = q.get('accession') || '';
  const head = `<h1>Public dataset <small>for ${noteLink(n.id)} ${esc(n.get('title'))}</small></h1>`;
  if (!asked) return head + datasetForm(n.id);
  if (!state.dataset || state.dataset.asked !== asked) {
    try {
      state.dataset = { asked, ...await lookUpDataset(asked) };
    } catch (e) {
      if (e.name !== 'ElnError') throw e;
      return `${head}${msg('warn', `${esc(plain(e.message)).replace(/https:\/\/\S+/g, (u) => `<a href="${u}" target="_blank" rel="noopener noreferrer">${u}</a>`)}.`)}${datasetForm(n.id, asked)}`;
    }
  }
  const d = state.dataset;
  const here = new Set(((await state.store.list(datasetFolder(n, d.accession))) || []).map((e) => e.name));
  const first = new Set(firstChoice(d.files));
  const fact = [d.archive, d.organism, d.date].filter(Boolean).map(esc).join(' · ');
  return `${head}<div class="card"><h2 style="margin-top:0">${esc(d.title)}</h2>
    <p><a href="${esc(d.url)}" target="_blank" rel="noopener noreferrer">${esc(d.accession)}</a> · ${fact}${d.pmid ? ` · <a href="https://pubmed.ncbi.nlm.nih.gov/${esc(d.pmid)}/" target="_blank" rel="noopener noreferrer">Paper</a>` : ''}</p>
    ${d.notes.length ? `<p>${d.notes.map((x) => esc(x).replace(/\b(GSE\d+|[SED]RP\d+|PRJ[A-Z]{2}\d+)\b/g, (a) => `<a href="#/dataset/${encodeURIComponent(n.id)}?accession=${a}">${a}</a>`)).join(' ')}</p>` : ''}
    ${d.files.length ? `<form data-form="get-dataset" data-id="${esc(n.id)}">
      ${d.files.length > 1 ? `<label class="check"><input type="checkbox" id="d-all"> All ${d.files.length} files</label>` : ''}
      <div class="table-wrap pick"><table>${d.files.map((f, i) => `<tr><td><input type="checkbox" id="d-${i}" name="file" value="${esc(f.name)}" data-bytes="${f.bytes || ''}"${here.has(f.name) ? ' disabled' : first.has(f.name) ? ' checked' : ''}></td>
        <td><label for="d-${i}">${esc(f.name)}</label>${here.has(f.name) ? ' <span class="pill">here already</span>' : ''}<div class="hint">${esc(f.about)}</div></td><td class="nowrap">${sizeText(f.bytes)}</td></tr>`).join('')}</table></div>
      <div class="actions"><button class="btn primary" id="d-get">Download</button><a class="btn" href="#/note/${encodeURIComponent(n.id)}">Cancel</a><span class="hint" id="d-sum" aria-live="polite"></span></div>
      <p class="hint">Saved in <span class="path">2-data_raw/${esc(d.accession)}/</span>. A page in <span class="path">1-notes/</span> lists where each file came from.</p></form>` : '<p>It has no files to download.</p>'}</div>`;
}

/** How much is ticked, beside the Download button. */
function countChosen(form) {
  const boxes = [...form.querySelectorAll('input[name="file"]:not(:disabled)')];
  const on = boxes.filter((b) => b.checked);
  const unknown = on.filter((b) => !b.dataset.bytes).length;
  const sum = on.reduce((n, b) => n + Number(b.dataset.bytes || 0), 0);
  form.querySelector('#d-sum').textContent = on.length ? `${on.length} file${on.length === 1 ? '' : 's'}${sum ? `, ${sizeText(sum)}` : ''}${unknown && sum ? ` and ${unknown} of unknown size` : ''}` : boxes.length ? 'Tick a file' : 'All files are here';
  form.querySelector('#d-get').disabled = !on.length;
  const all = form.querySelector('#d-all');
  if (all) { all.checked = on.length === boxes.length && !!boxes.length; all.indeterminate = !!on.length && on.length < boxes.length; }
}

/** A figure beside the limits of a journal. */
async function viewSize(id, q) {
  const n = state.vault.get(id);
  if (!n || n.kind !== 'figure') return `<h1>Not found</h1><p>There is no figure ${esc(id)}.</p>`;
  const j = journalNamed(q.has('journal') ? q.get('journal') : n.get('target'));
  const width = /^\d+(\.\d+)?$/.test(q.get('width') || '') && Number(q.get('width')) >= 10 ? Number(q.get('width')) : 0;
  let r = null, problem = '';
  try {
    r = await run('check_figure', { id: n.id, ...(j ? { journal: j.name, column: q.get('column') || '' } : width ? { width_mm: width } : {}) });
  } catch (e) {
    if (e.name !== 'ElnError') throw e;
    problem = e.code === 'empty' ? 'There is nothing to measure yet. Add the finished figure as SVG or PDF, or a panel.' : e.code === 'bad_arguments' ? 'Choose a journal, or type a width.' : `${esc(plain(e.message))}.`;
  }
  const chosen = r && r.journal ? `${r.journal}|${r.column}` : '';
  const mark = (ok) => (ok === true ? '<b class="yes">OK</b>' : ok === false ? '<b class="no">Not OK</b>' : '<b class="open">–</b>');
  const files = (what, heading) => {
    const list = [];
    for (const f of r.files.filter((x) => x.what === what)) { // the same result for the PDF and the SVG is said once
      const same = list.find((x) => JSON.stringify(x.findings) === JSON.stringify(f.findings));
      if (same) same.paths.push(f.path); else list.push({ paths: [f.path], findings: f.findings });
    }
    return list.length ? `<h2>${heading}</h2>${list.map((f) => `<div class="card size"><div class="path">${f.paths.map((p) => fileLink(p, basename(p))).join(', ')}</div>
    <table>${f.findings.map((x) => `<tr><td>${mark(x.ok)}</td><th>${esc(label(x.about))}</th><td>${esc(x.text)}</td></tr>`).join('')}</table></div>`).join('')}` : '';
  };
  return `<h1>Figure size <small>${noteLink(n.id)} ${esc(n.get('title'))}</small></h1>
    <form class="inline" data-form="size" data-id="${esc(n.id)}"><label for="z-to">Journal</label><select id="z-to" name="to"><option value="">${chosen ? 'Another journal' : 'Choose'}</option>
      ${JOURNALS.map((x) => `<optgroup label="${esc(x.name)}">${x.columns.map(([c, mm]) => `<option value="${esc(`${x.name}|${c}`)}"${`${x.name}|${c}` === chosen ? ' selected' : ''}>${esc(x.name)}, ${esc(c)} (${mm} mm)</option>`).join('')}</optgroup>`).join('')}</select>
      ${chosen ? '' : `<label for="z-mm">or width in mm</label><input type="text" inputmode="decimal" id="z-mm" name="width" size="5" value="${width || (r ? r.width_mm : '')}"><button class="btn small">Measure</button>`}</form>
    ${problem ? msg('warn', problem) : ''}
    ${r ? `${files('finished', 'Finished figure')}${files('panel', 'Panels')}
      <p class="hint">${r.journal ? `${r.note ? `${esc(r.note)} ` : ''}Limits from the <a href="${esc(r.source)}" target="_blank" rel="noopener noreferrer">${esc(r.journal)} author guidelines</a>, looked up on ${esc(r.checked)}.` : 'No journal is chosen, so nothing is compared.'}</p>` : ''}`;
}

/** A small form that adds one row to the Panels table of a figure or the Claims table of a manuscript. */
async function addRowForm(n) {
  const v = state.vault;
  if (n.kind === 'figure') {
    const exps = [...new Set([...n.getList('experiments'), ...sortedById(v.notes.experiment).reverse().map((e) => e.id)])];
    const there = ((await state.store.list(`${n.folder}/2-panels`)) || []).filter((e) => e.kind === 'file' && e.name.toLowerCase() !== 'readme.md' && !e.name.startsWith('.')).map((e) => e.name).sort(cmp);
    const taken = [];
    for (const x of n.getList('experiments')) if (v.get(x)) taken.push(...(await picturesOf(state.store, v.get(x))).map((p) => p.path));
    return `<details class="fields"><summary>Add a panel</summary><form class="card stack" data-form="add-panel" data-id="${esc(n.id)}">
      <div class="row"><div><label for="p-panel">Panel letter</label><input type="text" id="p-panel" name="panel" required maxlength="2" placeholder="a"></div>
        <div><label for="p-from">Experiment it came from</label><input type="text" id="p-from" name="from" list="p-exps" placeholder="${esc(exps[0] || ex('e', 2))}">${datalist('p-exps', exps)}</div></div>
      <label for="p-shows">What it shows</label><input type="text" id="p-shows" name="shows">
      ${taken.length ? `<label for="p-source">A picture from an experiment</label><select id="p-source" name="source"><option value="">(none)</option>${taken.map((p) => `<option value="${esc(p)}">${esc(p.split('/').pop())}</option>`).join('')}</select>` : ''}
      <label for="p-upload">${taken.length ? 'or a file from this computer' : 'The panel as a file'}</label><input type="file" id="p-upload" name="upload">
      ${there.length ? `<label for="p-file">or one already in the figure</label><select id="p-file" name="file"><option value="">(none)</option>${options(there)}</select>` : ''}
      <details class="fields"><summary>More fields</summary>
        <div class="row"><div><label for="p-data">Data file that was plotted</label><input type="text" id="p-data" name="data" placeholder="4-data_processed/…csv"></div>
          <div><label for="p-made">Made with</label><input type="text" id="p-made" name="made" placeholder="a script or a program"></div></div></details>
      <div class="actions" style="margin-top:12px"><button class="btn small">Add panel</button></div></form></details>`;
  }
  const figs = manuscriptFigures(n);
  return `<details class="fields"><summary>Add a claim</summary><form class="card stack" data-form="add-claim" data-id="${esc(n.id)}">
    <label for="c-claim">Claim</label><input type="text" id="c-claim" name="claim" required placeholder="one sentence the paper states">
    <div class="row"><div><label for="c-figure">Figure</label>${figs.length
    ? `<select id="c-figure" name="figure"><option value="">(none yet)</option>${figs.map(([f, lab]) => `<option value="${esc(f)}">${esc(lab)} · ${esc(f)}</option>`).join('')}</select>`
    : `<input type="text" id="c-figure" name="figure" placeholder="${ex('f', 1)}">`}</div>
      <div><label for="c-panel">Panels</label><input type="text" id="c-panel" name="panel" placeholder="a, c"></div></div>
    <label for="c-exps">Experiments it rests on</label><input type="text" id="c-exps" name="experiments" placeholder="${ex('e', 2)}, ${ex('e', 3)}">
    <div class="actions" style="margin-top:12px"><button class="btn small">Add claim</button></div></form></details>`;
}

/** The few facts of a record that are looked for most, on one line. The rest is under Details. */
/** A DOI or a PubMed ID as a link to it. */
const OUT = { doi: 'https://doi.org/', preprint: 'https://doi.org/', pmid: 'https://pubmed.ncbi.nlm.nih.gov/', pmcid: 'https://pmc.ncbi.nlm.nih.gov/articles/' };
function linkOut(n, k, text = '') {
  const val = n.get(k).replace(/^https?:\/\/(dx\.)?doi\.org\//i, '');
  const ok = { doi: /^10\.\d+\/\S+$/, preprint: /^10\.\d+\/\S+$/, pmid: /^\d+$/, pmcid: /^PMC\d+$/ }[k].test(val);
  return ok ? `<a href="${OUT[k]}${esc(encodeURI(val))}" target="_blank" rel="noopener noreferrer">${esc(text || val)}</a>` : esc(n.get(k));
}

function factsLine(n) {
  const link = (x) => (state.vault.get(x) ? noteLink(x) : /^P_/.test(x) ? `<a href="#" data-act="open-protocol" data-id="${esc(n.id)}" data-protocol="${esc(x)}">${esc(x)}</a>` : esc(x));
  const list = (k) => n.getList(k).map(link).join(', ');
  const parts = { experiment: [n.get('date_started') && `started ${esc(n.get('date_started'))}`, list('project'), list('protocols')],
    sample: [esc(n.get('sample_type')), esc(n.get('storage_location'))], protocol: [n.get('version') && `version ${esc(n.get('version'))}`],
    project: [esc(n.get('lead'))], figure: [esc(n.get('label')), list('experiments') && `from ${list('experiments')}`, esc(n.get('target'))],
    manuscript: [esc(n.get('lead_author')), esc(n.get('journal'))],
    paper: [esc(n.get('journal')), esc(n.get('year')), ...['doi', 'pmid'].map((k) => linkOut(n, k, k === 'pmid' ? 'PubMed' : ''))] }[n.kind];
  return `<span class="line">${[STATUS[n.kind].length && pill(n.get('status')), ...parts].filter(Boolean).join(' <i>·</i> ')}</span>`;
}

const picture = (path, alt) => (/\.(tiff?|eps)$/i.test(path) ? `<span>${esc(path.split('/').pop())}: this type cannot be shown here</span>` : `<img src="eln-file:${esc(path)}" alt="${esc(alt)}" loading="lazy">`);

/** The newest finished version of a figure, as it stands at the top of its page. */
async function finishedHtml(n) {
  const done = (await picturesOf(state.store, n)).find((p) => p.caption === FINISHED);
  return done ? `<div class="done">${picture(done.path, n.get('title'))}<span class="path">${esc(done.path.split('/').pop())}</span></div>` : '';
}

/** A figure's Panels table as pictures: each panel with what it shows and where it came from. */
async function panelsHtml(n, section, edit) {
  const pics = (await picturesOf(state.store, n)).filter((p) => p.caption !== FINISHED);
  const w = canWrite();
  const rows = panelRows(section).filter((r) => r.slice(1).some(Boolean));
  const cards = (await Promise.all(rows.map(async (r) => {
    const own = pics.filter((p) => p.panel === r[0]);
    /* a panel without a file whose experiment has a table can be drawn from it */
    const source = own.length || !w ? null : ((r[2] || '').match(/[A-Z]{2,4}e[0-9]{4}/g) || []).map((x) => state.vault.get(x)).find(Boolean);
    const tables = source ? await tablesOf(state.store, source) : [];
    const table = tables.find((p) => (r[3] || '').includes(p.split('/').pop())) || tables[0];
    const from = (r[2] || '').replace(/[A-Z]{2,4}e[0-9]{4}/g, (x) => (state.vault.get(x) ? noteLink(x) : x));
    const how = [r[3], r[4]].filter(Boolean).map((x) => x.replaceAll('`', '')).join(' · ');
    return `<div class="fig"><div class="thumb">${own.map((p) => picture(p.path, `Panel ${r[0]}`)).join('')
    || (table ? `<a class="btn small" href="#/plot/${encodeURIComponent(source.id)}?${new URLSearchParams({ file: table, figure: n.id, panel: r[0] })}">Plot it</a>` : '<span>No file yet</span>')}</div>
      <div class="cap"><b>${esc(r[0])}</b> ${esc(r[1])}<span class="soft"> ${from.includes('<a') ? from : esc(from)}</span>${how ? `<span class="soft how">${esc(how)}</span>` : ''}</div></div>`;
  }))).join('');
  return `<h2>Panels${rows.length ? edit : ''}</h2>${cards ? `<div class="figs">${cards}</div>` : ''}`;
}

/** Plot a table of an experiment: the chart is drawn at once from a guess, and every choice redraws it. */
async function viewPlot(id, q) {
  if (!canWrite()) return VIEW_ONLY;
  const n = state.vault.get(id);
  if (!n || n.kind !== 'experiment') return `<h1>Not found</h1><p>There is no experiment ${esc(id)}.</p>`;
  const tables = await tablesOf(state.store, n);
  if (!tables.length) return `<h1>Plot</h1><p>${noteLink(n.id)} has no CSV file yet. Add one under Files as processed data: a line of column names, then one row per value.</p>`;
  const file = tables.includes(q.get('file')) ? q.get('file') : tables[0];
  const { table } = await readTable(state.store, n, file);
  const g = guessColumns(table);
  const pick = (name, text, items, chosen, none = '') => `<div><label for="g-${name}">${text}</label><select id="g-${name}" name="${name}">${none ? `<option value="">${none}</option>` : ''}${options(items, chosen)}</select></div>`;
  const named = (name, text, items, chosen) => `<div><label for="g-${name}">${text}</label><select id="g-${name}" name="${name}">${items.map(([v, t]) => `<option value="${v}"${v === chosen ? ' selected' : ''}>${t}</option>`).join('')}</select></div>`;
  const figs = records(state.vault, 'figure');
  /* started from an empty panel of a figure: it is saved there */
  const into = state.vault.get(q.get('figure') || '');
  const panel = into && into.kind === 'figure' ? q.get('panel') || '' : '';
  return `<h1>Plot <small>${noteLink(n.id)} ${esc(n.get('title'))}</small></h1>
    <form class="plot" data-form="save-plot" data-id="${esc(n.id)}">
      <div class="stack">
        ${tables.length > 1 ? `<div><label for="g-file">Table</label><select id="g-file" name="file">${tables.map((p) => `<option value="${esc(p)}"${p === file ? ' selected' : ''}>${esc(p.split('/').pop())}</option>`).join('')}</select></div>` : `<input type="hidden" name="file" value="${esc(file)}">`}
        ${named('kind', 'Chart', [['points', 'Points and mean'], ['bars', 'Bars'], ['line', 'Line'], ['scatter', 'Scatter']], g.kind)}
        ${pick('y', 'Values', g.numeric, g.y)}
        ${pick('x', 'Across', table.columns, g.x)}
        ${pick('group', 'Colour by', table.columns, g.group, 'nothing')}
        ${named('error', 'Error bars', [['sd', 'SD'], ['sem', 'SEM'], ['ci95', '95% confidence interval'], ['none', 'none']], 'sd')}
        <details class="fields"><summary>More</summary>
          ${pick('unit', 'Replicate', table.columns, g.unit, 'every row is its own replicate')}
          <label class="check"><input type="checkbox" name="join" value="1"> Join the same replicate</label>
          <label class="check"><input type="checkbox" name="log_x" value="1"> Logarithmic horizontal axis</label>
          <div><label for="g-yl">Vertical label</label><input type="text" id="g-yl" name="y_label"></div>
          <div><label for="g-xl">Horizontal label</label><input type="text" id="g-xl" name="x_label"></div>
          <div class="row"><div><label for="g-w">Width (mm)</label><input type="text" inputmode="numeric" id="g-w" name="width_mm" value="85"></div>
            <div><label for="g-h">Height (mm)</label><input type="text" inputmode="numeric" id="g-h" name="height_mm" value="60"></div></div></details>
      </div>
      <div><div id="plot-preview" aria-live="polite"></div>
        ${panel ? `<input type="hidden" name="figure_id" value="${esc(into.id)}"><input type="hidden" name="panel" value="${esc(panel)}">
        <div class="actions"><button class="btn primary" name="how" value="panel">Save as panel ${esc(panel)} of ${esc(into.id)}</button><a class="btn" href="#/note/${encodeURIComponent(into.id)}">Cancel</a></div>` : `<div class="actions"><button class="btn primary" name="how" value="result">Save as the result figure</button><button class="btn" name="how" value="figure">Save in 5-figures</button></div>
        ${figs.length ? `<details class="fields"><summary>Use as a panel of a figure</summary><div class="inline" style="margin-top:8px"><select name="figure_id" aria-label="Figure">${figs.map((f) => `<option value="${esc(f.id)}">${esc(f.id)} ${esc(f.get('title'))}</option>`).join('')}</select>
          <input type="text" name="panel" size="3" maxlength="2" placeholder="a" aria-label="Panel letter"><button class="btn small" name="how" value="panel">Save as panel</button></div></details>` : ''}`}
      </div></form>`;
}

/** The choices of the plot form as plot_data's arguments. */
function plotArgs(form) {
  const d = formData(form);
  const mm = (k) => {
    if (!/^\d{1,3}$/.test(d[k] || '')) throw new ElnError(`The ${k === 'width_mm' ? 'width' : 'height'} is a whole number of millimetres, e.g. 85.`);
    return Number(d[k]);
  };
  return { id: form.dataset.id, file: d.file, kind: d.kind, x: d.x, y: d.y, group: d.group || '', unit: d.unit || '', error: d.error, join: !!d.join, log_x: !!d.log_x,
    x_label: d.x_label || '', y_label: d.y_label || '', width_mm: mm('width_mm'), height_mm: mm('height_mm') };
}

async function drawPreview(form) {
  const box = form.querySelector('#plot-preview');
  try {
    const r = await run('plot_data', plotArgs(form));
    const f = (x) => (x === null ? '' : String(Number(x.toPrecision(3))));
    /* the SVG is made by plot.js, which escapes every word of the data, so it can stand in the page and show values on hover */
    box.innerHTML = `<div class="chart">${r.svg}</div><p class="hint">${esc(r.legend)} ${esc(r.notes.join(' '))}</p>
      ${r.summary.length ? `<details class="fields"><summary>Numbers</summary><div class="table-wrap"><table><tr><th>${esc(r.used.x)}</th>${r.used.group ? `<th>${esc(r.used.group)}</th>` : ''}<th>n</th><th>Mean</th><th>SD</th><th>SEM</th><th>95% CI ±</th></tr>
        ${r.summary.map((c) => `<tr><td>${esc(c.x)}</td>${r.used.group ? `<td>${esc(c.group)}</td>` : ''}<td>${c.n}</td><td>${f(c.mean)}</td><td>${f(c.sd)}</td><td>${f(c.sem)}</td><td>${f(c.ci95)}</td></tr>`).join('')}</table></div></details>` : ''}`;
  } catch (e) {
    if (e.name !== 'ElnError') throw e;
    box.innerHTML = msg('warn', esc(plain(e.message)));
  }
}

async function viewNote(id) {
  const v = state.vault;
  const others = await knownInitials(state.store);
  for (const x of v.allNotes()) if (initialsOf(x.id)) others.add(initialsOf(x.id));
  const inAnotherNotebookNow = (ref) => inAnotherNotebook(ref, others);
  const n = v.get(id) || v.get([...v.byId.keys()].find((x) => x.toLowerCase() === id.toLowerCase()) || '');
  if (!n) {
    const elsewhere = inAnotherNotebookNow(id);
    const sibling = elsewhere && state.parent ? state.parent.children.find((c) => (c.initials || '').toUpperCase() === initialsOf(id)) : null;
    return `<h1>Not in this notebook</h1><p>There is no note with the ID ${esc(id)} here.${elsewhere
      ? ` Its initials are ${esc(initialsOf(id))}, so it is a record in that person's notebook, which is a different folder.` : ''}</p>
      ${sibling ? `<div class="actions"><button class="btn primary" data-act="open-sibling" data-name="${esc(sibling.name)}" data-id="${esc(id)}">Open it in ${esc(sibling.owner || sibling.name)}'s notebook (view only)</button></div>`
    : elsewhere ? '<p class="hint">To read it, open that notebook from <a href="#/settings">settings</a>.</p>' : ''}`;
  }
  const w = canWrite();
  const opts = { imgBase: dirname(n.path), imgSrc: (rel) => 'eln-file:' + rel, linkHref: (x) => `#/note/${x}` };
  const md = splitFrontMatter(n.text).body;
  const hasFiles = ['experiment', 'figure', 'manuscript'].includes(n.kind) && n.folder;
  /* what stands before the first section: the title and the ID line are in the page heading already */
  const first = md.search(/^## /m);
  const before = (first < 0 ? md : md.slice(0, first)).replace(/^# .*$/m, '').split('\n').filter((l) => !l.startsWith('`' + n.id + '`')).join('\n');
  /* the sections that are written are shown in full, each with its own Edit; the empty ones are one row of links */
  let body = '';
  let startsUnwritten = null;
  const editLink = (name, text) => `<a class="edit" href="#/edit/${encodeURIComponent(n.id)}?section=${encodeURIComponent(name)}">${text}</a>`;
  const table = n.kind === 'figure' ? 'Panels' : n.kind === 'manuscript' ? 'Claims' : '';
  const rowForm = w && n.folder && table ? await addRowForm(n) : '';
  const unwritten = [];
  for (const [name, text] of sections(md)) {
    /* the list of folders older notes start with repeats the Files card below; anything a person wrote there stays */
    const stock = text.replace(/<!--[\s\S]*?-->/g, '').split('\n').every((l) => !l.trim() || /^- [^`]*: `[^`]+`(?: \([^)]*\))?$/.test(l.trim()));
    if (name === 'Files' && hasFiles && stock) continue;
    if (name === 'Panels' && table === 'Panels' && n.folder) {
      body += await panelsHtml(n, text, w ? ' ' + editLink(name, 'Edit') : '') + rowForm;
      if (startsUnwritten === null) startsUnwritten = false;
    } else if (name === table) {
      /* a row counts once it says more than the panel letter the template starts with */
      const filled = panelRows(text).some((r) => (table === 'Panels' ? r.slice(1) : r).some(Boolean));
      body += `<h2>${esc(name)}${w && filled ? ' ' + editLink(name, 'Edit') : ''}</h2>${filled ? mdToHtml(text, opts) : ''}${rowForm || (filled ? '' : '<p class="hint">Nothing yet.</p>')}`;
      if (startsUnwritten === null) startsUnwritten = false;
    } else if (sectionIsEmpty(text)) {
      unwritten.push(name);
      if (startsUnwritten === null) startsUnwritten = true;
    } else body += (startsUnwritten === null ? (startsUnwritten = false, '') : '') + `<h2>${esc(name)}${w ? ' ' + editLink(name, 'Edit') : ''}</h2>` + mdToHtml(text, opts);
  }
  const row = unwritten.length && w ? `<p class="unwritten"><span class="hint">Not written yet:</span> ${unwritten.map((name) => editLink(name, '+ ' + esc(name))).join(' ')}</p>` : '';
  if (n.kind === 'experiment' && n.folder) {
    /* a result figure that was put into the folder by hand is shown too */
    const loose = (await picturesOf(state.store, n)).filter((p) => p.caption && !n.text.includes(basename(p.path)));
    if (loose.length) body += `<h2>Result figures</h2>${loose.map((p) => `<p>${picture(p.path, basename(p.path))}<br><span class="path">${esc(basename(p.path))}</span></p>`).join('')}`;
  }
  body = (before.trim() ? mdToHtml(before, opts) : '') + (startsUnwritten ? row + body : body + row);
  /* the header as a table: fields that are still empty are left out, and so is a raw-data path that is just the folder */
  const usual = n.folder ? `${n.folder}/2-data_raw` : '';
  const meta = Object.entries(n.fields).filter(([k, val]) => !['type', 'title', ID_FIELD[n.kind]].includes(k) && (Array.isArray(val) ? val.length : String(val ?? '') !== '')
    && !(k === 'raw_data_path' && val === usual))
    .map(([k, val]) => `<div>${esc(label(k))}</div><div>${(REF_FIELDS[n.kind] || {})[k]
      ? [].concat(val).map((x) => (v.get(x) ? noteLink(x) : esc(x))).join(', ') : k in OUT ? linkOut(n, k) : esc(Array.isArray(val) ? val.join(', ') : val)}</div>`).join('');
  const more = [];
  let actions = '<div class="actions">';
  let filesHtml = '';
  let usage = '';
  if (n.kind === 'experiment' && n.folder) {
    const flagged = ciIn(MEETING_TAG, n.getList('tags'));
    if (w) actions += `<button class="btn" data-act="flag" data-id="${esc(n.id)}">${flagged ? 'Remove lab-meeting flag' : 'Flag for lab meeting'}</button>`;
    if (n.get('status') !== 'complete') {
      if (w) actions += `<button class="btn" data-act="complete" data-id="${esc(n.id)}">Mark complete</button>`;
    } else {
      if (await exists(state.store, manifestPath(n.folder, n.id))) actions += `<button class="btn" data-act="verify" data-id="${esc(n.id)}">Check files for changes</button>`;
      if (w) more.push(`<button class="btn" data-act="complete" data-force="1" data-id="${esc(n.id)}">Update the saved copy</button>`);
    }
    if (w) more.push(`<a class="btn" href="#/new/experiment?from=${encodeURIComponent(n.id)}">Repeat this experiment</a>`,
      `<a class="btn" href="#/new/figure?experiments=${encodeURIComponent(n.id)}">New figure from this</a>`);
    filesHtml = await filesCard(n, w);
    const figs = findNotes(v, 'figure', { experiment: n.id });
    if (figs.length) usage = `<h2>Used in figures</h2>${await figNotes(figs)}`;
  } else {
    if (n.kind === 'manuscript' && n.folder) {
      actions += `<a class="btn" href="#/trace/${encodeURIComponent(n.id)}">Trace to experiments</a>`;
      if (w) more.push(`<button class="btn" data-act="number-figures" data-id="${esc(n.id)}" title="Writes Figure 1, Figure 2, ... into the figure notes, in the order of the list in the header">Number figures</button>`);
      if (w) actions += `<details class="more"><summary class="btn">Record a submission</summary><form class="menu stack" data-form="new-submission" data-id="${esc(n.id)}">
        <label for="s-journal">Journal</label><input type="text" id="s-journal" name="journal" value="${esc(n.get('journal'))}" required>
        <label for="s-date">Date sent</label><input type="date" id="s-date" name="date" value="${isoDate()}">
        <button class="btn small primary" style="margin-top:10px">Record a submission</button></form></details>`;
      filesHtml = await filesCard(n, w);
      const listed = manuscriptFigures(n);
      usage = `<h2>Figures, in order</h2>${listed.length ? await figCards(listed.map(([f, lab]) => [v.get(f) || { id: f }, lab]))
        : `<p>None listed yet.${w ? ` <a href="#/edit/${encodeURIComponent(n.id)}?header=1">Choose them</a>` : ''}</p>`}`;
    } else if (n.kind === 'figure' && n.folder) {
      if ((await filesToCheck(state.store, n)).length) actions += `<a class="btn" href="#/size/${encodeURIComponent(n.id)}">Check size for a journal</a>`;
      filesHtml = await filesCard(n, w);
      const papers = findNotes(v, 'manuscript', { figure: n.id });
      if (papers.length) usage += `<h2>Used in manuscripts</h2>${msTable(papers)}`;
    } else if (n.kind === 'paper') {
      const parts = await paperParts(n);
      actions += parts.actions;
      usage = parts.usage;
    } else {
      const used = findNotes(v, 'experiment', { [n.kind]: n.id });
      usage = `<h2>Used in</h2>${used.length ? expTable(used) : '<p>No experiment yet.</p>'}`;
      const figs = n.kind === 'project' ? findNotes(v, 'figure', { project: n.id }) : [];
      if (figs.length) usage += `<h2>Figures</h2>${await figNotes(figs)}`;
      const papers = n.kind === 'project' ? findNotes(v, 'manuscript', { project: n.id }) : [];
      if (papers.length) usage += `<h2>Manuscripts</h2>${msTable(papers)}`;
    }
  }
  more.push(`<button class="btn" data-act="print" data-id="${esc(n.id)}">Print / save as PDF</button>`);
  if (w) more.push(`<button class="btn" data-act="snapshot" data-id="${esc(n.id)}">Save a copy as one file</button>`,
    `<a class="btn" href="#/edit/${encodeURIComponent(n.id)}">Edit the whole file</a>`);
  actions += `<details class="more"><summary class="btn">More</summary><div class="menu">${more.join('')}</div></details></div>`;
  const flag = ciIn(MEETING_TAG, n.getList('tags')) ? ' <span class="pill meeting">lab meeting</span>' : '';
  const stale = w && await behind(n) ? msg('warn', BEHIND(n.id)) : '';
  /* a second copy of this note, made by a sync program: it is not read, and it may hold somebody's text */
  const stemOf = basename(n.path).slice(0, -3);
  const copies = ((await state.store.list(dirname(n.path))) || []).filter((e) => e.kind === 'file' && e.name.endsWith('.md') && isSyncedCopy(e.name) && e.name.startsWith(stemOf));
  const second = copies.length ? msg('warn', `A sync program made a second copy of this note: ${copies.map((e) => fileLink(`${dirname(n.path)}/${e.name}`, e.name)).join(', ')}. Move what you need from it into this note, then delete it.`) : '';
  return `<h1>${esc(n.id)} <small>${esc(n.get('title'))}</small>${flag}</h1>
    <div class="path">${folderLink(n.folder || dirname(n.path))}${n.folder ? '' : '/' + esc(basename(n.path))}${copyPath(n.folder || n.path)}</div>${actions}${stale}${second}
    <div class="facts">${factsLine(n)}<details><summary>Details</summary><div class="meta">${meta}</div><div class="path">${fileLink(n.path)}</div></details>
      ${w ? `<a class="edit" id="edit-details" href="#/edit/${encodeURIComponent(n.id)}?header=1" aria-label="Edit details">Edit</a>` : ''}</div>
    ${n.kind === 'figure' && n.folder ? await finishedHtml(n) : ''}
    <div class="card note" id="note-body">${body}</div>${n.kind === 'manuscript' ? usage + filesHtml : filesHtml + usage}`;
}

const SHORT_INITIALS = "Two-letter initials are more likely to be the same as someone else's. Three letters (first, middle, last name) are recommended.";
const VIEW_ONLY = '<h1>View only</h1><p>This notebook is open for viewing.</p>';

/** The header fields of a note of this kind, in the order of the template: [[key, isList]]. */
async function headerFields(n) {
  const template = parseFrontMatter(await templateText(state.store, n.kind)).fields;
  const keys = [...Object.keys(template), ...Object.keys(n.fields).filter((k) => !(k in template))].filter((k) => k !== 'type' && k !== ID_FIELD[n.kind]);
  return keys.map((k) => [k, Array.isArray(template[k]) || Array.isArray(n.fields[k])]);
}

/* the fields shown first; the rest are under "More fields" */
const MAIN_FIELDS = {
  experiment: ['title', 'project', 'protocols', 'samples', 'status'], sample: ['title', 'source', 'storage_location', 'status'],
  protocol: ['title', 'version', 'status'], project: ['title', 'lead', 'status'],
  figure: ['title', 'experiments', 'project', 'label', 'status'], manuscript: ['title', 'figures', 'journal', 'status'],
  paper: ['title', 'journal', 'year', 'doi', 'tags'],
};
/* a sample's type is part of its ID, so it is not changed here; the lists whose order means something keep a text box */
const NOT_EDITED = ['sample_type'];
const ORDERED = ['figures', 'supplementary_figures'];

/** How one header field is offered: 'ticks' (records of this notebook to tick), 'ordered' (ticks that fill a text box),
    or 'text'. -> { how, known: [ids of this notebook], extra: [values that are not among them] } */
function fieldShape(n, k, isList) {
  const kind = (REF_FIELDS[n.kind] || {})[k];
  const known = kind ? sortedById(state.vault.notes[kind]).map((x) => x.id).filter((x) => x !== n.id) : [];
  const extra = n.getList(k).filter((x) => !known.includes(x));
  return { how: !isList || !known.length ? 'text' : ORDERED.includes(k) ? 'ordered' : 'ticks', known, extra };
}

/** The details of a note as a form: one box per field, so nobody edits the lines between the --- by hand. */
async function viewHeader(n) {
  const v = state.vault;
  const files = n.kind === 'experiment' ? [...new Set((await protocolFiles(state.store)).map((f) => f.id))] : [];
  const box = ([k, isList]) => {
    const id = `h-${k}`;
    const value = isList ? n.getList(k) : n.get(k);
    if (k === 'status') {
      /* an experiment is finished with Mark complete, which also writes the printable copy and the checksums */
      const choices = STATUS[n.kind].filter((x) => !(n.kind === 'experiment' && x === 'complete' && value !== 'complete'));
      return `<div><label for="${id}">Status</label><select id="${id}" name="${k}">${options(choices.includes(value) ? choices : [value, ...choices], value)}</select></div>`;
    }
    if (DATE_FIELDS[n.kind].includes(k) && (!value || validDate(value))) return `<div><label for="${id}">${label(k)}</label><input type="date" id="${id}" name="${k}" value="${esc(value)}"></div>`;
    if (k === 'tags' && n.kind === 'experiment') {
      return `<div><label for="${id}">Tags</label><input type="text" id="${id}" name="tags" value="${esc(value.filter((t) => t.toLowerCase() !== MEETING_TAG).join(', '))}" placeholder="separated by commas"></div>`;
    }
    const { how, known, extra } = fieldShape(n, k, isList);
    const title = (x) => (v.get(x) ? ` <span class="path">${esc(v.get(x).get('title'))}</span>` : '');
    if (how === 'ticks') {
      return `<div><label>${label(k)}</label><div class="checks">${[...known, ...extra].map((x) => `<label><input type="checkbox" name="${k}" value="${esc(x)}"${value.includes(x) ? ' checked' : ''}> ${esc(x)}${title(x)}</label>`).join('')}</div>
        ${['sample', 'experiment'].includes(REF_FIELDS[n.kind][k]) ? `<input type="text" name="${k}__other" placeholder="others, from a co-author's notebook" aria-label="${label(k)}, others">` : ''}
        ${REF_FIELDS[n.kind][k] === 'protocol' && files.length ? `<input type="text" name="${k}__other" list="protocol-files" placeholder="a protocol file, e.g. ${esc(files[0])}" aria-label="${label(k)}, from files">${datalist('protocol-files', files)}` : ''}</div>`;
    }
    if (how === 'ordered') {
      return `<div><label for="${id}">${label(k)}</label><div class="checks">${known.map((x) => `<label><input type="checkbox" data-list="${k}" value="${esc(x)}"${value.includes(x) ? ' checked' : ''}> ${esc(x)}${title(x)}</label>`).join('')}</div>
        <input type="text" id="${id}" name="${k}" value="${esc(value.join(', '))}"><div class="hint">Tick them in order, or type the IDs: the first is Figure ${k === 'figures' ? '1' : 'S1'}.</div></div>`;
    }
    return `<div><label for="${id}">${label(k)}</label><input type="text" id="${id}" name="${k}" value="${esc(isList ? value.join(', ') : value)}"${isList ? ' placeholder="separated by commas"' : ''}></div>`;
  };
  const fields = (await headerFields(n)).filter(([k]) => !NOT_EDITED.includes(k));
  const main = fields.filter(([k]) => MAIN_FIELDS[n.kind].includes(k)).sort((x, y) => MAIN_FIELDS[n.kind].indexOf(x[0]) - MAIN_FIELDS[n.kind].indexOf(y[0]));
  const rest = fields.filter(([k]) => !MAIN_FIELDS[n.kind].includes(k));
  const flag = n.kind === 'experiment' ? `<label class="check" style="margin-top:12px"><input type="checkbox" name="__meeting" value="1"${ciIn(MEETING_TAG, n.getList('tags')) ? ' checked' : ''}> Flag for the next lab meeting</label>` : '';
  return `<h1>${esc(n.id)} <small>Details</small></h1>
    <form class="stack" data-form="edit-header" data-id="${esc(n.id)}" data-seen="${textStamp(n.text)}">${main.map(box).join('')}${flag}
    ${rest.length ? `<details class="fields"><summary>More fields</summary>${rest.map(box).join('')}</details>` : ''}
    <div class="actions" style="margin-top:16px"><button class="btn primary">Save</button><a class="btn" href="#/note/${encodeURIComponent(n.id)}">Cancel</a></div></form>`;
}

async function viewEdit(id, q = new URLSearchParams()) {
  if (!canWrite()) return VIEW_ONLY;
  const n = state.vault.get(id);
  if (!n) return `<h1>Not found</h1><p>There is no note with the ID ${esc(id)}.</p>`;
  if (q.get('header')) return viewHeader(n);
  const section = q.get('section') || '';
  const held = sections(splitFrontMatter(n.text).body).get(section);
  if (section && held !== undefined) {
    /* one section: the box holds its text, and the template's note on what belongs there is shown above it */
    const { hint, text } = await sectionForEdit(state.store, n, section);
    const other = state.conflict === `${id} ${section}` ? `<h2>As it is saved now</h2><div class="card note">${mdToHtml(held, { imgBase: dirname(n.path), imgSrc: (rel) => 'eln-file:' + rel, linkHref: (x) => `#/note/${x}` })}</div>` : '';
    state.conflict = '';
    return `<h1>${esc(n.id)} <small>${esc(section)}</small></h1>${hint ? `<p class="hint">${esc(hint)}</p>` : ''}
      <form data-form="edit-section" data-id="${esc(n.id)}" data-section="${esc(section)}" data-seen="${textStamp(held)}"><textarea name="text" class="text" rows="14" spellcheck="true" autofocus aria-label="${esc(section)}">${esc(text)}</textarea>
      <div class="actions"><button class="btn primary">Save</button><a class="btn" href="#/note/${encodeURIComponent(n.id)}">Cancel</a></div></form>${other}`;
  }
  const text = state.draft && state.draft.id === id ? state.draft.text : n.text;
  state.draft = null;
  return `<h1>Edit ${esc(n.id)}</h1>
    <p class="hint">The whole file. Keep the <code>---</code> lines and the <code>##</code> titles.</p>
    <form data-form="edit" data-id="${esc(n.id)}" data-seen="${textStamp(n.text)}"><textarea name="text" class="text tall" spellcheck="true" aria-label="Note text">${esc(text)}</textarea>
    <div class="actions"><button class="btn primary">Save</button><a class="btn" href="#/note/${encodeURIComponent(n.id)}">Cancel</a><span class="path">${esc(n.path)}</span></div></form>`;
}

async function viewNew(kind, q = new URLSearchParams()) {
  if (!canWrite()) return VIEW_ONLY;
  const v = state.vault;
  if (kind === 'experiment') {
    /* "Repeat this experiment": start from another experiment's title, project, type, protocols, and samples */
    const src = q.get('from') ? v.get(q.get('from')) : null;
    const from = src && src.kind === 'experiment' ? src : null;
    const pre = (key) => (from ? esc(from.getList(key).join(', ')) : '');
    const chosen = new Set(from ? from.getList('samples') : []);
    const samples = sortedById(v.notes.sample);
    const projects = sortedById(v.notes.project).map((n) => n.id);
    const protocols = [...sortedById(v.notes.protocol).map((n) => n.id), ...new Set((await protocolFiles(state.store)).map((f) => f.id))];
    return `<h1>New experiment</h1>${needSetup()}
      ${from ? msg('ok', `Repeating <b>${esc(from.id)}</b>: the fields are copied from it.`) : ''}
      <form class="stack" data-form="new-experiment">
        <label for="n-title">Title</label>
        <input type="text" id="n-title" name="title" required autofocus value="${from ? esc(from.get('title')) : ''}" placeholder="e.g. SNRPB chromatin retention after PRMT5 inhibition: KCl titration">
        <div class="row"><div><label for="n-project">Project</label><input type="text" id="n-project" name="project" list="projects" value="${pre('project')}">${datalist('projects', projects)}</div>
          <div><label for="n-protocol">Protocol</label><input type="text" id="n-protocol" name="protocol" list="protocols" value="${pre('protocols')}">${datalist('protocols', protocols)}${state.waiting.protocols ? `<div class="hint"><a href="#" data-act="allow-folder" data-name="protocols">Allow reading ${esc(state.waiting.protocols.name)}</a> to choose from it</div>` : ''}</div></div>
        <label>Samples used</label>${samples.length ? `<div class="checks">${samples.map((s) => `<label><input type="checkbox" name="samples" value="${esc(s.id)}"${chosen.has(s.id) ? ' checked' : ''}> ${esc(s.id)} <span class="path">${esc(s.get('title'))}</span></label>`).join('')}</div>`
    : '<div class="hint">None in this notebook yet. They are made with New sample.</div>'}
        <details class="fields"${from ? ' open' : ''}><summary>More fields</summary>
          <div class="row"><div><label for="n-type">Experiment type</label><input type="text" id="n-type" name="exp_type" list="types" value="${pre('experiment_type')}">${datalist('types', EXPERIMENT_TYPES)}</div>
            <div><label for="n-notebook">Paper notebook page</label><input type="text" id="n-notebook" name="notebook" placeholder="NB02-153"></div></div>
          <label for="n-related">Related experiments</label><input type="text" id="n-related" name="related" value="${from ? esc(from.id) : ''}" placeholder="${ex('e', 2)}, ${ex('e', 4)}">
          <label for="n-raw">Raw data location, if not in the experiment folder</label><input type="text" id="n-raw" name="raw_data_path">
          <label class="check" style="margin-top:12px"><input type="checkbox" name="meeting" value="1"> Flag for the next lab meeting</label></details>
        <div class="actions" style="margin-top:18px"><button class="btn primary">Create experiment</button><a href="#/" class="btn">Cancel</a></div>
        <div class="hint">Only the title is needed. Everything else can be added later.</div></form>`;
  }
  if (kind === 'sample') {
    return `<h1>New sample</h1>${needSetup()}
      <form class="stack" data-form="new-sample">
        <label for="n-stype">Type</label><select id="n-stype" name="sample_type" required><option value="">Choose a type</option>${Object.entries(SAMPLE_LETTERS).map(([l, t]) => `<option value="${t}">${t} (${l})</option>`).join('')}</select>
        <label for="n-title">Title</label><input type="text" id="n-title" name="title" required autofocus placeholder="e.g. pcDNA3-FLAG-SNRPB">
        <div class="row"><div><label for="n-source">Source</label><input type="text" id="n-source" name="source" placeholder="vendor and catalog no., or the experiment that made it, or who gave it"></div>
          <div><label for="n-storage">Storage location</label><input type="text" id="n-storage" name="storage" placeholder="Freezer B, box 3, A7"></div></div>
        <div class="actions" style="margin-top:18px"><button class="btn primary">Create sample</button><a href="#/samples" class="btn">Cancel</a></div>
        <div class="hint">The type and the title are needed.</div></form>`;
  }
  if (kind === 'protocol') {
    return `<h1>New protocol</h1>
      <form class="stack" data-form="new-protocol">
        <label for="n-name">Short name</label><input type="text" id="n-name" name="name" required autofocus placeholder="WesternBlot" value="${esc(q.get('name') || '')}">
        <div class="hint">Letters, digits, hyphens. The ID becomes <code>P_</code> plus this name.</div>
        <label for="n-title">Full title</label><input type="text" id="n-title" name="title" placeholder="Western blot (wet transfer, PVDF)">
        <label for="n-file">Start from a Word or text file (optional)</label><input type="file" id="n-file" name="upload" accept=".docx,.txt,.md">
        <div class="actions" style="margin-top:18px"><button class="btn primary">Create protocol</button><a href="#/protocols" class="btn">Cancel</a></div></form>`;
  }
  if (kind === 'paper') {
    return `<h1>Add a published paper</h1>
      <form class="stack" data-form="new-paper">
        <label for="n-paper">DOI or PubMed ID</label><input type="text" id="n-paper" name="paper" autofocus placeholder="10.7554/eLife.72867" value="${esc(q.get('paper') || '')}">
        <label for="n-pdf">Or its PDF</label><input type="file" id="n-pdf" name="pdf" accept=".pdf">
        <div class="hint">The citation and abstract are filled in, and the full text when it is open access. Only the DOI or PubMed ID is sent out, to Europe PMC or Crossref.</div>
        <div class="actions" style="margin-top:18px"><button class="btn primary">Add paper</button><a href="#/papers" class="btn">Cancel</a></div></form>`;
  }
  if (kind === 'figure') {
    const projects = sortedById(v.notes.project).map((n) => n.id);
    const exps = sortedById(v.notes.experiment).reverse();
    const chosen = new Set((q.get('experiments') || '').split(',').map((x) => x.trim()).filter(Boolean));
    return `<h1>New figure</h1>${needSetup()}
      <p class="hint">A figure for a paper, a grant or a talk, made in any program.</p>
      <form class="stack" data-form="new-figure">
        <label for="n-title">Title</label>
        <input type="text" id="n-title" name="title" required autofocus placeholder="e.g. PRMT5 inhibition keeps SNRPB on chromatin">
        ${exps.length ? `<label>Experiments the panels come from</label><div class="checks">${exps.map((e) => `<label><input type="checkbox" name="experiments" value="${esc(e.id)}"${chosen.has(e.id) ? ' checked' : ''}> ${esc(e.id)} <span class="path">${esc(e.get('title'))}</span></label>`).join('')}</div>` : ''}
        <details class="fields"><summary>More fields</summary>
          <label for="n-other">Experiments in someone else's notebook</label><input type="text" id="n-other" name="other" placeholder="JORe0001, JORe0004">
          <div class="row"><div><label for="n-project">Project</label><input type="text" id="n-project" name="project" list="projects">${datalist('projects', projects)}</div>
            <div><label for="n-label">Label</label><input type="text" id="n-label" name="label" placeholder="Figure 2"></div></div>
          <div class="row"><div><label for="n-target">Where it is going</label><input type="text" id="n-target" name="target" placeholder="a journal, a grant, a talk"></div>
            <div><label for="n-tools">Made with</label><input type="text" id="n-tools" name="tools" placeholder="R, Prism, Illustrator"></div></div></details>
        <div class="actions" style="margin-top:18px"><button class="btn primary">Create figure</button><a href="#/figures" class="btn">Cancel</a></div></form>`;
  }
  if (kind === 'manuscript') {
    const projects = sortedById(v.notes.project).map((n) => n.id);
    const figs = sortedById(v.notes.figure);
    return `<h1>New manuscript</h1>
      <details class="fields"><summary>It is published already</summary><form class="stack" data-form="published-manuscript">
        <label for="n-doi">DOI or PubMed ID</label><input type="text" id="n-doi" name="doi" required placeholder="10.7554/eLife.72867">
        <div class="hint">Title, authors, journal and dates are filled in, and the text and figure legends when it is open access. Only the DOI is sent out.</div>
        <div class="actions"><button class="btn primary">Create from the published paper</button></div></form></details>
      <form class="stack" data-form="new-manuscript">
        <label for="n-name">Short name</label><input type="text" id="n-name" name="name" required autofocus placeholder="SNRPB-chromatin">
        <div class="hint">Letters, digits, hyphens. The ID becomes <code>M_</code> plus this name.</div>
        <label for="n-title">Working title</label><input type="text" id="n-title" name="title">
        <label for="n-figures">Figures, in order</label>
        ${figs.length ? `<div class="checks">${figs.map((f) => `<label><input type="checkbox" data-list="figures" value="${esc(f.id)}"> ${esc(f.id)} <span class="path">${esc(f.get('title'))}</span></label>`).join('')}</div>` : ''}
        ${figs.length ? '<div class="hint" data-shows="figures">Tick them in order: the first is Figure 1.</div>' : ''}
        ${figs.length ? '<details class="fields"><summary>Type the IDs (for a co-author\'s figure)</summary>' : ''}
        <input type="text" id="n-figures" name="figures" placeholder="${ex('f', 1)}, ${ex('f', 3)}" aria-label="Figure IDs, in order">
        ${figs.length ? '</details>' : '<div class="hint">Figure IDs separated by commas. The first is Figure 1.</div>'}
        <details class="fields"><summary>More fields</summary>
          <label for="n-supp">Supplementary figures, in order</label><input type="text" id="n-supp" name="supplementary">
          <div class="row"><div><label for="n-authors">Authors</label><input type="text" id="n-authors" name="authors" placeholder="separated by commas"></div>
            <div><label for="n-lead">Lead author</label><input type="text" id="n-lead" name="lead_author" value="${esc((state.owner && state.owner.researcher) || state.person.researcher)}"></div></div>
          <div class="row"><div><label for="n-project">Project</label><input type="text" id="n-project" name="project" list="projects">${datalist('projects', projects)}</div>
            <div><label for="n-journal">Journal</label><input type="text" id="n-journal" name="journal"></div></div></details>
        <div class="actions" style="margin-top:18px"><button class="btn primary">Create manuscript</button><a href="#/manuscripts" class="btn">Cancel</a></div></form>`;
  }
  return `<h1>New project</h1>
    <form class="stack" data-form="new-project">
      <label for="n-id">Short ID</label><input type="text" id="n-id" name="project_id" required autofocus placeholder="PRMT5-ChromatinRelease" value="${esc(q.get('id') || '')}">
      <div class="hint">Letters, digits, hyphens. Experiments join the project by naming this ID.</div>
      <label for="n-title">Full title</label><input type="text" id="n-title" name="title">
      <label for="n-lead">Lead</label><input type="text" id="n-lead" name="lead" value="${esc(state.person.researcher)}">
      <div class="actions" style="margin-top:18px"><button class="btn primary">Create project</button><a href="#/projects" class="btn">Cancel</a></div></form>`;
}

async function viewAdopt() {
  if (!canWrite()) return VIEW_ONLY;
  const { folders } = await run('adopt_folder', {});
  const projects = sortedById(state.vault.notes.project).map((n) => n.id);
  const cards = folders.map((f, i) => `<form class="card stack" data-form="adopt" data-folder="${esc(f.path)}" data-date="${esc(f.date)}">
      <div class="path">${esc(f.path)}/</div>
      <div class="row"><div><label for="a-title-${i}">Title</label><input type="text" id="a-title-${i}" name="title" value="${esc(f.title)}"></div>
        <div><label for="a-date-${i}">Start date</label><input type="text" id="a-date-${i}" name="date" value="${esc(f.date)}" placeholder="YYYY-MM-DD, or blank to use the oldest file date"></div></div>
      <div class="row"><div><label for="a-project-${i}">Project</label><input type="text" id="a-project-${i}" name="project" list="projects"></div>
        <div><label class="check" style="margin-top:28px"><input type="checkbox" name="open" value="1"> Still in progress (leave the record open)</label></div></div>
      <div class="actions"><button class="btn primary">Make this an experiment</button></div></form>`).join('');
  return `<h1>Older folders</h1>
    <p>An older folder can become an experiment. It gets an ID and a note, and its files move, unchanged, into the new experiment's <code>2-data_raw</code>.</p>
    <p class="hint">A folder kept somewhere else has to be moved into the notebook folder first.</p>
    ${datalist('projects', projects)}${folders.length ? cards : '<p>No folder is waiting.</p>'}`;
}

async function viewCheck() {
  const r = await run('check_notebook');
  const odd = await needsAttention(state.store, state.vault);
  const plural = (n, w) => `${n} ${w}${n !== 1 ? 's' : ''}`;
  /* the record a path belongs to, so each line can name it and link to it */
  const owner = (p) => state.vault.allNotes().find((n) => n.id && (p === n.path || (n.folder && (p === n.folder || p.startsWith(n.folder + '/')))));
  const head = (p) => {
    const n = owner(p);
    if (!n) return `<span class="path">${p.includes('.') ? fileLink(p) : folderLink(p)}</span>`;
    const rest = p === n.path || p === n.folder ? '' : p.slice(n.folder.length + 1);
    return `${noteLink(n.id)} ${esc(n.get('title'))}${rest ? ` <span class="path">${esc(rest)}</span>` : ''}`;
  };
  /* a field name in a message is said the way the forms say it */
  const words = (m) => esc(m).replace(/the &#x27;## (.+?)&#x27; section/g, '$1').replace(/&#x27;([a-z][a-z0-9_]*)&#x27;/g, (_, k) => label(k).toLowerCase())
    .replace(/^status is (\S+) but 2-submissions\/ holds no files$/, 'No files added yet for the submission. Add them under Files.');
  const missing = (m) => {
    const hit = /^'(project|protocols)' refers to (\S+), which does not exist in/.exec(m);
    if (!hit) return '';
    return warned(hit[1] === 'project' ? `project ${hit[2]} has no page in Projects/ yet` : `${hit[2]} not found in Protocols/`).replace(', so no copy was made', '');
  };
  /* "X is empty" for a field that may stay empty is not a problem: those are counted in one closed line */
  const optional = new Map();
  const told = new Set(odd.flatMap((x) => [x.path, x.folder]).filter(Boolean)); // these have a card of their own
  const byPath = new Map();
  for (const i of r.issues) {
    if (told.has(i.path) || odd.some((x) => x.folder && i.path.startsWith(x.folder + '/'))) continue;
    const m = i.level === 'WARN' ? /^'([a-z_]+)' is empty$/.exec(i.message) : null;
    const into = m ? optional : byPath;
    if (!into.has(i.path)) into.set(i.path, []);
    into.get(i.path).push(m ? m[1] : i);
  }
  /* complete experiments that no longer match their saved copy */
  const changed = [];
  for (const n of state.vault.notes.experiment) if (await behind(n)) changed.push(n);
  const issues = [...byPath.values()].flat();
  const errors = issues.filter((i) => i.level === 'ERROR').length + odd.length;
  const real = issues.length + odd.length - errors + changed.length;
  const summary = msg(errors ? 'err' : real ? 'warn' : 'ok', errors ? `<b>${plural(errors, 'thing')}</b> to fix.${real ? ` ${plural(real, 'other thing')} to tidy.` : ''}`
    : real ? `No errors. ${plural(real, 'thing')} to tidy when you can.` : 'No errors.');
  const blocks = [...byPath.keys()].sort(cmp).map((p) => `<div class="card"><div>${head(p)}</div>`
    + byPath.get(p).map((i) => `<div class="issue">${i.level === 'ERROR' ? '<span class="lvl ERROR">fix</span>' : ''}${missing(i.message) || (i.message.includes('Adopt it') ? 'This folder has no ID, so it is not an experiment yet.' : words(i.message))}`
      + `${canWrite() && i.message.includes('Adopt it') ? ' <a href="#/adopt">Make it an experiment</a>' : ''}</div>`).join('') + '</div>').join('');
  const empties = optional.size ? `<details class="fields"><summary>${plural([...optional.values()].flat().length, 'optional field')} still empty</summary>
    ${[...optional.keys()].sort(cmp).map((p) => `<div class="issue">${head(p)}: ${optional.get(p).map((k) => label(k).toLowerCase()).join(', ')}`
    + `${canWrite() && owner(p) ? ` <a class="edit" href="#/edit/${encodeURIComponent(owner(p).id)}?header=1">Add</a>` : ''}</div>`).join('')}</details>` : '';
  const stale = changed.map((n) => `<div class="card"><div>${noteLink(n.id)} ${esc(n.get('title'))}</div><div class="issue">${canWrite() ? BEHIND(n.id) : 'Changed since it was marked complete.'}</div></div>`).join('');
  return `<h1>Check</h1>${summary}${odd.map((x) => attentionCard(x)).join('')}${stale}${blocks}${empties}`;
}

async function viewBrief() {
  const { markdown } = await run('meeting_brief');
  state.lastText = markdown;
  return `<h1>Lab meeting brief</h1>
    <div class="actions">${canWrite() ? '<button class="btn primary" data-act="brief-save">Save in the notebook</button>' : ''}
      <button class="btn" data-act="download-text" data-name="meeting-brief_${isoDate().replaceAll('-', '')}.md">Download</button>
      <button class="btn" data-act="copy-text">Copy</button>
</div>
    <div class="card note">${mdToHtml(markdown.replace(/^# .*\n/, ''), { imgBase: 'Inventory', imgSrc: (rel) => 'eln-file:' + rel, linkHref: (x) => `#/note/${x}` })}</div>`;
}

async function viewExport(q) {
  const projects = sortedById(state.vault.notes.project).map((n) => n.id);
  const scope = q.get('scope') || '';
  const form = `<form class="stack" data-form="export">
      <label for="x-scope">What to export</label>
      <select id="x-scope" name="scope">
        <option value="all"${scope === 'all' ? ' selected' : ''}>Everything</option>
        <option value="active"${scope === 'active' ? ' selected' : ''}>All active experiments</option>
        <option value="project"${scope === 'project' ? ' selected' : ''}>One project</option>
        <option value="ids"${scope === 'ids' ? ' selected' : ''}>Specific experiments</option></select>
      <div class="for-project"><label for="x-project">Project</label><select id="x-project" name="project">${options(projects, q.get('project') || '')}</select></div>
      <div class="for-ids"><label for="x-ids">Experiment IDs</label><input type="text" id="x-ids" name="ids" value="${esc(q.get('ids') || '')}" placeholder="${ex('e', 2)}, ${ex('e', 4)}"></div>
      <details class="fields"><summary>Options</summary>
        <label class="check"><input type="checkbox" name="related" value="1"${q.get('related') === '0' ? '' : ' checked'}> Include the records they refer to, and the figures and manuscripts that use them</label></details>
      <div class="actions"><button class="btn primary">Build export</button></div></form>`;
  let result = '';
  if (scope) {
    const args = exportArgs(q);
    let r;
    try {
      r = await run('export_notes', args);
    } catch (e) {
      if (e.name !== 'ElnError') throw e;
      const text = e.code === 'no_scope' ? 'Choose a project, or type at least one experiment ID.' : e.code === 'empty' ? 'No experiment matched that choice.' : e.message;
      return `<h1>Export</h1>${msg('err', esc(text))}${form}`;
    }
    state.lastText = r.markdown;
    state.lastExport = args;
    const name = `export_${exportScope(args)}_${isoDate().replaceAll('-', '')}`;
    result = `<h2>${r.experiments.length} experiment${r.experiments.length !== 1 ? 's' : ''}</h2>
      <div class="actions"><b>Text for an AI chat</b><button class="btn primary" data-act="copy-text">Copy all</button>
        <button class="btn" data-act="download-text" data-name="${esc(name)}.md">Download .md</button></div>
      ${canWrite() ? `<div class="actions"><b>A folder to hand to someone</b><button class="btn" data-act="folder-save">Save as a folder of plain files</button>
        <button class="btn" data-act="folder-save" data-raw="0">The same, without raw data</button></div>` : ''}
      <details class="fields"><summary>More</summary>
        <div class="actions">${canWrite() ? '<button class="btn" data-act="export-save">Save .md into Inventory</button>' : ''}
        <button class="btn" data-act="eln-download">Download .eln archive</button>
        ${canWrite() ? '<button class="btn" data-act="eln-save">Save .eln into Inventory</button>' : ''}
        <span class="hint">An .eln archive is for another electronic notebook.</span></div></details>
      <details class="fields"><summary>Show the text (${r.characters.toLocaleString('en-US')} characters)</summary>
        <textarea class="text" readonly aria-label="Export text">${esc(r.markdown)}</textarea></details>`;
  }
  return `<h1>Export</h1>${form}${result}`;
}

function exportArgs(q) {
  const scope = q.get('scope');
  const args = { related: q.get('related') !== '0' };
  if (scope === 'project') args.project = q.get('project') || '';
  else if (scope === 'ids') args.experiment_ids = csvItems((q.get('ids') || '').replaceAll(' ', ','));
  else if (scope === 'active') args.status = 'active';
  else args.all = true;
  return args;
}

function viewAi() {
  return `<h1>Ask the AI</h1>
    <div class="card"><p><b>A chat (ChatGPT, Claude):</b> click <a href="#/export">Export</a>, copy, and paste into the chat.</p>
      <p><b>An agent on your computer (Claude Code, Codex, Cowork):</b> open it in the tools folder. <a href="../guide.html?d=ai-agents">How</a>.</p>
      ${canWrite() ? '<p>To let an agent work in this folder itself, add a file that tells it how the notebook is laid out. <button class="btn small" data-act="add-agents">Add AGENTS.md</button></p>' : ''}
      <p>Ask for the experiment ID behind every claim.</p></div>
    <div class="table-wrap"><table><tr><th>You want</th><th>Say something like</th></tr>
    ${ASKS.map(([want, say]) => `<tr><td><b>${esc(want)}</b></td><td><i>${esc(say.replaceAll('JSRe0007', ex('e', 7)))}</i></td></tr>`).join('')}</table></div>`;
}

function viewOwner() {
  if (!canWrite()) return VIEW_ONLY;
  if (state.owner) return viewSettings();
  return `<h1>Whose notebook is this?</h1>
    <p>This notebook does not say whose it is. Enter the person it belongs to before making records in it.</p>
    <form class="stack card" data-form="claim">${ownerFields('o')}
      <div class="actions" style="margin-top:16px"><button class="btn primary">Save</button><a href="#/" class="btn">Not now</a></div></form>`;
}

function viewSettings() {
  const p = state.owner ? readPerson() : state.person;
  return `<h1>Settings</h1>
    <h2>Notebook folder</h2>
    <p>${folderLink('', state.store.label || 'notebook')} ${state.kind === 'practice' ? '(practice notebook, not saved)' : ''}${state.readOnly ? `(view only)${state.handle ? ' <button class="btn small" data-act="allow-edit">Edit this notebook</button>' : ''}` : ''}
      ${state.owner ? `· belongs to <b>${esc(state.owner.researcher)} (${esc(state.owner.initials)})</b>` : ''}</p>
    <div class="actions"><button class="btn" data-act="switch">Open a different folder</button></div>
    ${state.owner ? (canWrite() && !state.vault.allNotes().some((n) => n.id) ? `<h2>Whose notebook</h2>
    <form class="stack" data-form="reclaim">${ownerFields('o', false).replace('value=""', `value="${esc(state.owner.researcher)}"`).replace('value=""', `value="${esc(state.owner.initials)}"`)}
      <div class="actions" style="margin-top:14px"><button class="btn primary">Change</button><a href="#/" class="btn">Back</a></div></form>`
    : '<p class="hint">Every record made here gets these initials. They cannot be changed once there are records.</p>')
    : `<h2>Your name</h2>
    <form class="stack" data-form="settings">
      <div class="row"><div><label for="s-name">Full name</label><input type="text" id="s-name" name="researcher" value="${esc(p.researcher)}"></div>
        <div><label for="s-initials">Initials (2 to 4 letters, 3 is best)</label><input type="text" id="s-initials" name="initials" required value="${esc(p.initials)}" placeholder="JSR" maxlength="4"></div></div>
      <div class="actions" style="margin-top:18px"><button class="btn primary">Save</button><a href="#/" class="btn">Back</a></div></form>`}`;
}

async function hydrateImages(root) {
  for (const img of root.querySelectorAll('img')) {
    const src = img.getAttribute('src') || '';
    if (!src.startsWith('eln-file:')) continue;
    const rel = src.slice('eln-file:'.length);
    img.removeAttribute('src');
    if (rel.startsWith('..')) continue;
    try {
      /* a picture named without its folder, as other note programs write it, is looked for in 5-figures */
      const near = `${dirname(dirname(rel))}/5-figures/${basename(rel)}`;
      const bytes = await state.store.readBytes(await exists(state.store, rel) || !(await exists(state.store, near)) ? rel : near);
      const url = URL.createObjectURL(new Blob([bytes], { type: guessMime(rel) || 'application/octet-stream' }));
      state.urls.push(url);
      img.src = url;
    } catch (e) {
      img.alt = `${img.alt || 'image'} (file not found: ${rel})`;
    }
  }
}

async function render() {
  state.drawn = location.hash;
  const flash = state.flash;
  state.flash = '';
  for (const url of state.urls.splice(0)) URL.revokeObjectURL(url);
  const { parts, q } = route();
  const [section = '', arg = ''] = parts;
  $('#nav').innerHTML = state.store ? NAV.map(([h, t]) => `<a href="${h}"${h === '#/' + section ? ' aria-current="page"' : ''}>${t}</a>`).join('')
    + MENUS.map(([name, items]) => `<details class="tools" name="top"><summary${items.some(([h]) => h === '#/' + section) ? ' aria-current="page"' : ''}>${name}</summary><div class="menu">${items.map(([h, t]) => `<a href="${h}">${t}</a>`).join('')}</div></details>`).join('') : '';
  $('#where').innerHTML = state.store ? `<a href="#/settings" title="Notebook folder and your initials">${esc(state.store.label || 'notebook')}${state.readOnly ? ' · view only' : state.person.initials ? ' · ' + esc(state.person.initials) : ''}</a>` : '';
  let html;
  let title = 'Lab notebook';
  try {
    if (!state.store) html = await viewConnect();
    else {
      state.vault = await loadVault(state.store);
      state.lab = await loadLab(state.store, state.labText);
      const views = {
        '': () => viewHome(),
        experiments: () => viewExperiments(q),
        samples: () => viewList('sample', 'Samples', [['id', 'ID'], ['sample_type', 'Type'], ['title', 'Title'], ['storage_location', 'Storage'], ['status', 'Status']]),
        protocols: viewProtocols,
        papers: viewPapers,
        'paper-text': () => viewPaperText(arg),
        projects: () => viewList('project', 'Projects', [['id', 'ID'], ['title', 'Title'], ['lead', 'Lead'], ['status', 'Status']]),
        figures: () => viewFigures(),
        manuscripts: () => viewManuscripts(),
        trace: () => viewTrace(arg),
        plot: () => viewPlot(arg, q),
        dataset: () => viewDataset(arg, q),
        size: () => viewSize(arg, q),
        note: () => viewNote(arg),
        edit: () => viewEdit(arg, q),
        new: () => viewNew(arg, q),
        folder: () => viewFolder(parts.slice(1).join('/')),
        file: () => viewFile(parts.slice(1).join('/')),
        check: () => viewCheck(),
        adopt: () => viewAdopt(),
        brief: () => viewBrief(),
        export: () => viewExport(q),
        ai: () => viewAi(),
        settings: () => viewSettings(),
        owner: () => viewOwner(),
      };
      html = await (views[section] || views[''])();
      title = (parts.slice(1).pop() || (NAV.find(([h]) => h === '#/' + section) || [])[1] || TITLES[section] || 'Home') + ' · Lab notebook';
    }
  } catch (e) {
    fail(e);
    html = state.store ? '' : await viewConnect();
  }
  const tpl = document.createElement('template');
  const shown = state.flash || flash;
  tpl.innerHTML = html;
  /* a message goes to the top of the page, or into the card it is about (the files, after files were added) */
  const at = state.flashAt ? tpl.content.querySelector(state.flashAt) : null;
  state.flashAt = '';
  const holder = document.createElement('div');
  holder.innerHTML = shown;
  holder.id = 'flash';
  if (at) at.prepend(holder);
  else tpl.content.prepend(holder);
  state.flash = '';
  if (state.store) await hydrateImages(tpl.content);
  main.replaceChildren(tpl.content);
  if (shown && at) main.querySelector('#flash').scrollIntoView({ block: 'center' }); // a message must not be off screen
  else if (shown || state.toTop) window.scrollTo(0, 0);
  state.toTop = false;
  const plotting = main.querySelector('form[data-form="save-plot"]');
  if (plotting) await drawPreview(plotting);
  if ($('#d-sum')) countChosen($('#d-sum').closest('form'));
  state.dirty = false;
  document.title = title;
  if ($('#lab-list')) showLab(state.pending);
  const first = main.querySelector('[autofocus]');
  if (first) first.focus();
}

/* ---------- forms ---------- */

function formData(form) {
  const out = {};
  for (const [k, v] of new FormData(form)) {
    if (v instanceof File) continue;
    out[k] = k in out ? `${out[k]}, ${v}` : String(v).trim();
  }
  return out;
}

const created = (r, what) => msg('ok', `Created ${what} <b>${esc(r.id)}</b>.`
  + (r.extra.length ? ` A copy of ${r.extra.length === 1 ? 'the protocol' : 'each protocol'} is in its <code>1-notes</code>.` : ''))
  + r.warnings.map((w) => msg('warn', warned(w))).join('');

/** A warning from the tools, with a link that makes the record it says is missing. */
function warned(w) {
  const project = /^project (\S+) has no page in Projects\/ yet/.exec(w);
  if (project) return `There is no project ${esc(project[1])} yet. <a href="#/new/project?id=${encodeURIComponent(project[1])}">Create it</a>`;
  const protocol = /^(\S+) not found in Protocols\//.exec(w);
  if (protocol) return `There is no protocol ${esc(protocol[1])} yet, so no copy was made. <a href="#/new/protocol?name=${encodeURIComponent(protocol[1].replace(/^P_/, ''))}">Create it</a>`;
  return esc(w);
}

/** True when a complete experiment no longer matches its saved copy: its note changed, or a file was added or
    removed. A quick look (the note is hashed, the other files only counted); Check files for changes hashes everything. */
async function behind(n) {
  if (!n || n.kind !== 'experiment' || n.get('status') !== 'complete' || !n.folder) return false;
  const recorded = await readManifest(state.store, n.folder, n.id);
  if (!recorded) return false;
  const later = new RegExp(`^1-notes/${n.id}_snapshot_[0-9]{8}\\.html$`);
  const now = (await folderFiles(state.store, n.folder)).map((p) => p.slice(n.folder.length + 1)).filter((p) => p !== `1-notes/${n.id}_MANIFEST.sha256`);
  if (now.some((p) => !(p in recorded) && !later.test(p)) || Object.keys(recorded).some((p) => !now.includes(p))) return true;
  return recorded[`1-notes/${n.id}.md`] !== sha256Hex(await state.store.readBytes(n.path));
}

const BEHIND = (id) => `Changed since it was marked complete. <button class="btn small" data-act="complete" data-force="1" data-id="${esc(id)}">Update the saved copy</button>`;

/** After a manuscript's list of figures may have changed: write the figure labels, and say what was done. */
async function numbered(id) {
  const r = await run('number_figures', { id });
  const odd = r.elsewhere.length + r.missing.length + r.kept.length + r.twice.length + r.also.length + r.warnings.length;
  return r.changed.length || odd ? msg(odd ? 'warn' : 'ok', esc(r.text.trim()).replaceAll('\n', '<br>')) : '';
}

const FORMS = {
  'setup-here': async (d) => {
    const { store, kind, handle } = state.pending;
    const who = ownerFrom(d);
    if (!who) return render();
    await setUp(store, who);
    state.flash = msg('ok', `The notebook is set up for ${esc(who.researcher)} (${esc(who.initials)}).`);
    return attach(store, kind, { handle: kind === 'folder' ? handle : null, then: '#/new/experiment' });
  },
  reclaim: async (d) => {
    /* before the first record the owner can still be corrected (a typo, two letters instead of three) */
    const who = ownerFrom(d);
    await setNotebookOwner(state.store, who.researcher, who.initials, true);
    await usePerson(state.store);
    state.flash = msg('ok', `This notebook belongs to ${esc(who.researcher)} (${esc(who.initials)}).`);
    return go('#/');
  },
  claim: async (d) => {
    const who = ownerFrom(d);
    if (!who) return render();
    await setNotebookOwner(state.store, who.researcher, who.initials);
    await usePerson(state.store);
    state.flash = msg('ok', `This notebook now belongs to ${esc(who.researcher)} (${esc(who.initials)}).`);
    return go('#/');
  },
  'new-child': async (d) => {
    const { handle, kind } = state.pending;
    const who = ownerFrom(d);
    if (!who) return render();
    const clash = (state.pending.children || []).find((c) => (c.initials || '').toUpperCase() === who.initials);
    if (clash) throw new ElnError(`The initials ${who.initials} are already used by the notebook “${clash.name}” in this folder. IDs start with the initials, so each person needs their own. Add a letter, or use other initials.`);
    const name = (d.name || '').trim() || who.researcher;
    if (!name || name.startsWith('.') || /[\\/:*?"<>|\x00-\x1f]/.test(name) || /[ .]$/.test(name)) {
      throw new ElnError('A folder name cannot be empty, start with a dot, end with a dot or space, or contain \\ / : * ? " < > |');
    }
    if ([...Object.values(KIND_DIR), 'Inventory', 'Exports', 'templates'].some((x) => x.toLowerCase() === name.toLowerCase())) {
      throw new ElnError(`“${name}” is the name of a folder inside every notebook. Choose another name, such as the person's name.`);
    }
    const child = await handle.getDirectoryHandle(name, { create: true });
    const store = new FsAccessStore(child);
    store.above = state.pending.store;
    const existed = await looksLikeNotebook(store);
    if (!existed) await setUp(store, who);
    state.flash = existed ? msg('ok', `There already is a notebook named “${esc(name)}”. It is open now; nothing in it was changed.`)
      : msg('ok', `The notebook “${esc(name)}” is ready for ${esc(who.researcher)} (${esc(who.initials)}).`);
    return attach(store, kind, { handle: kind === 'folder' ? child : null, then: existed ? '#/' : '#/new/experiment' });
  },
  adopt: async (d, form) => {
    /* a date left as it was read from the folder name is not "given": the note then says where it came from */
    const date = d.date && d.date !== form.dataset.date ? d.date : '';
    const r = await run('adopt_folder', { folder: form.dataset.folder, title: d.title || '', date, project: d.project || '', status: d.open ? 'active' : 'complete' });
    state.flash = msg('ok', `<b>${esc(r.id)}</b> was made from the folder. The old folder is now in <span class="path">${esc(r.folder)}/2-data_raw/</span>. Write what the experiment was for, and correct the title or dates if they are wrong.`)
      + r.warnings.map((w) => msg('warn', esc(w))).join('');
    await go(`#/note/${r.id}`);
  },
  filter: () => {}, // the list follows what is typed
  export: (d) => go('#/export?' + new URLSearchParams({ scope: d.scope, project: d.project || '', ids: d.ids || '', related: d.related ? '1' : '0' })),
  settings: async (d) => {
    const initials = cleanInitials(d.initials);
    if (!initials) {
      state.flash = msg('err', 'Initials are 2 to 4 letters, like JSR.');
      return render();
    }
    const saved = { initials, researcher: d.researcher || initials };
    try { localStorage.setItem('ai-eln-person', JSON.stringify(saved)); } catch (e) { /* private mode */ }
    if (canWrite() && state.kind !== 'practice') await setNotebookOwner(state.store, saved.researcher, initials);
    await usePerson(state.store);
    state.flash = msg('ok', 'Saved.') + (initials.length === 2 ? msg('warn', `${SHORT_INITIALS} You can change them here before you create your first record.`) : '')
      + (state.owner && state.owner.initials !== initials ? msg('warn', `This notebook belongs to ${esc(state.owner.researcher)} (${esc(state.owner.initials)}), so records made here still get ${esc(state.owner.initials)} IDs. What you saved is used in notebooks that do not name an owner. To change this notebook's owner, edit <code>notebook.md</code> in its folder.`) : '');
    return go('#/');
  },
  'new-experiment': async (d) => {
    const tags = d.meeting ? MEETING_TAG : '';
    const { meeting, ...args } = d;
    const r = await run('create_experiment', { ...args, tags });
    state.flash = created(r, 'experiment');
    await go(`#/note/${r.id}`);
  },
  'new-sample': async (d) => {
    const r = await run('create_sample', d);
    state.flash = created(r, 'sample');
    await go(`#/note/${r.id}`);
  },
  'new-protocol': async (d, form) => {
    const file = form.elements.upload.files[0];
    const { upload, ...rest } = d;
    if (file) return converted(await run('convert_protocol', { ...rest, base64: toBase64(new Uint8Array(await file.arrayBuffer())), original_name: file.name }));
    const r = await run('create_protocol', rest);
    state.flash = created(r, 'protocol');
    await go(`#/note/${r.id}`);
  },
  'new-paper': async (d, form) => {
    const file = form.elements.pdf.files[0];
    if (!file) return paperAdded(await run('add_paper', { paper: d.paper }));
    if (!/\.pdf$/i.test(file.name)) throw new ElnError('Choose a PDF.', 'bad_file');
    const bytes = new Uint8Array(await file.arrayBuffer());
    const path = `Papers/${file.name}`;
    if (!(await exists(state.store, path))) await state.store.writeBytes(path, bytes);
    else if (await sha256Hex(await state.store.readBytes(path)) !== await sha256Hex(bytes)) throw new ElnError(`Papers holds another file called ${file.name}. Rename this one first.`, 'exists');
    return paperAdded(await run('add_paper', { file: file.name, ...(d.paper ? { paper: d.paper } : {}) }));
  },
  'published-manuscript': async (d) => {
    const r = await run('create_manuscript', { doi: d.doi });
    state.flash = msg('ok', `Created manuscript <b>${esc(r.id)}</b>${r.full_text ? ', with the published text and figure legends' : '. The full text is not open access'}. Next: its figures and claims.`) + r.warnings.map((x) => msg('warn', esc(x))).join('');
    await go(`#/note/${r.id}`);
  },
  'new-project': async (d) => {
    const r = await run('create_project', d);
    state.flash = created(r, 'project');
    await go(`#/note/${r.id}`);
  },
  'find-dataset': async (d, form) => go(`#/dataset/${encodeURIComponent(form.dataset.id)}?accession=${encodeURIComponent(d.accession)}`),
  size: async (d, form) => {
    const [journal, column] = d.to ? d.to.split('|') : ['', ''];
    if (!journal && d.width && !(Number(d.width) >= 10)) throw new ElnError('The width is a number of millimetres, e.g. 85.');
    await go(`#/size/${encodeURIComponent(form.dataset.id)}?${new URLSearchParams(journal ? { journal, column } : { journal: '', width: d.width || '' })}`);
  },
  'get-dataset': async (d, form) => {
    const id = form.dataset.id;
    const files = [...form.querySelectorAll('input[name="file"]:checked')].map((x) => x.value);
    const stop = new AbortController();
    const box = document.createElement('div');
    box.className = 'actions';
    box.innerHTML = '<button type="button" class="btn">Stop</button><span role="status">Starting</span>';
    box.firstChild.addEventListener('click', () => stop.abort());
    form.querySelector('.actions').replaceWith(box);
    for (const el of form.querySelectorAll('input')) el.disabled = true;
    main.removeAttribute('aria-busy'); // so that Stop can be pressed
    state.download = stop;
    let r;
    let drawn = 0, current = 0;
    try {
      r = await getDataset(state.store, { id, dataset: state.dataset, files, signal: stop.signal, onProgress: (p) => {
        if (p.number === current && Date.now() - drawn < 200) return;
        current = p.number;
        drawn = Date.now();
        box.lastChild.textContent = `${p.of > 1 ? `File ${p.number} of ${p.of}: ` : ''}${sizeText(p.bytes)}${p.total && p.bytes <= p.total ? ` of ${sizeText(p.total)}` : ''}`;
      } });
    } catch (e) {
      if (e.name !== 'AbortError') throw e;
      if (state.download !== stop) return; // the person went to another page
      state.flash = msg('warn', 'Stopped. The files that were complete are kept.');
      return render();
    } finally {
      if (state.download === stop) state.download = null;
    }
    state.flash = msg('ok', `Added ${r.added.length} file${r.added.length === 1 ? '' : 's'} to <span class="path">2-data_raw/${esc(r.accession)}/</span>. ${fileLink(r.source, 'Where they came from')}`);
    state.flashAt = '.card.files';
    await go(`#/note/${id}`);
  },
  'new-figure': async (d) => {
    const { other, ...args } = d;
    const experiments = [...[].concat(d.experiments || []), ...String(other || '').split(',').map((x) => x.trim()).filter(Boolean)].join(', ');
    const r = await run('create_figure', { ...args, experiments });
    state.flash = created(r, 'figure');
    await go(`#/note/${r.id}`);
  },
  'new-manuscript': async (d) => {
    const r = await run('create_manuscript', d);
    state.flash = created(r, 'manuscript') + await numbered(r.id);
    await go(`#/note/${r.id}`);
  },
  'new-submission': async (d, form) => {
    const id = form.dataset.id;
    const r = await run('add_submission', { id, journal: d.journal, date: d.date || '' });
    state.fileTarget = `2-submissions/${r.folder.split('/').pop()}`;
    state.flashAt = '.card.files';
    state.flash = msg('ok', `Recorded: sent to ${esc(r.journal)} on ${esc(r.date)}. Add the files you sent here, unchanged.`
      + Object.entries(r.kept).map(([k, val]) => `<br><code>${esc(k)}</code> stays ${esc(val)}: the header keeps the first submission`).join(''))
      + r.warnings.map((w) => msg('warn', esc(w))).join('');
    await go(`#/note/${id}`);
  },
  edit: async (d, form) => {
    const id = form.dataset.id;
    const text = form.elements.text.value;
    try {
      await run('update_note', { id, text, seen: form.dataset.seen || '' });
    } catch (e) {
      state.draft = { id, text };
      if (e.code === 'changed_since') {
        /* the text typed here is kept; the next Save replaces the version that is on disk now */
        state.vault = await loadVault(state.store);
        state.flash = msg('warn', 'This note was changed by another program (or by a sync) after you opened it here. Your text is still in the box. '
          + 'Open the note in another tab to see the other version; Save again puts yours in its place.');
        return render();
      }
      throw e;
    }
    state.flash = msg('ok', 'Saved.');
    await go(`#/note/${id}`);
  },
  'edit-header': async (d, form) => {
    const { id } = form.dataset;
    const n = state.vault.get(id);
    const refs = REF_FIELDS[n.kind] || {};
    let text = n.text;
    const files = new Set((await protocolFiles(state.store)).map((f) => f.id));
    const missing = [];
    for (const [k, isList] of await headerFields(n)) {
      if (NOT_EDITED.includes(k)) continue;
      /* a name typed in small letters or with spaces, or a protocol without its P_, means the record of that name */
      const typed = [d[k], d[`${k}__other`]].filter(Boolean).join(', ');
      let value = refs[k] ? await properIds(state.store, typed, refs[k]) : typed;
      if (isList) value = [...new Set(csvItems(value))];
      if (k === 'tags' && n.kind === 'experiment') value = [...value.filter((t) => t.toLowerCase() !== MEETING_TAG), ...(d.__meeting ? [MEETING_TAG] : [])];
      const before = isList ? n.getList(k) : n.get(k);
      if (JSON.stringify(value) === JSON.stringify(before)) continue;
      text = setHeaderField(text, k, value, n.path);
      /* the title is also the first line of the note */
      if (k === 'title' && before) text = text.replace(`\n# ${before}\n`, `\n# ${value}\n`);
      for (const x of ['project', 'protocol'].includes(refs[k]) ? [].concat(value) : []) {
        if (x && !state.vault.get(x) && !(refs[k] === 'protocol' && files.has(x))) missing.push(refs[k] === 'project' ? `project ${x} has no page in Projects/ yet` : `${x} not found in Protocols/`);
      }
    }
    if (text !== n.text) await run('update_note', { id, text, seen: form.dataset.seen || '' });
    state.flash = msg('ok', 'Saved.') + missing.map((w) => msg('warn', warned(w))).join('')
      + (n.kind === 'manuscript' ? await numbered(id) : '');
    await go(`#/note/${id}`);
  },
  'edit-section': async (d, form) => {
    const { id, section } = form.dataset;
    try {
      await run('write_section', { id, section, text: form.elements.text.value, mode: 'replace', seen: form.dataset.seen || '' });
    } catch (e) {
      if (e.code !== 'changed_since') throw e;
      state.conflict = `${id} ${section}`;
      throw new ElnError(`${section} was changed somewhere else while you were typing. What you typed is still in the box, and the saved text is shown below it. Save again to put yours in its place.`, 'changed_since');
    }
    state.flash = msg('ok', `Saved ${esc(section)}.`);
    await go(`#/note/${id}`);
  },
  'add-panel': async (d, form) => {
    const { id } = form.dataset;
    const row = { id, panel: d.panel, shows: d.shows || '', from: d.from || '', data: d.data || '', made: d.made || '' };
    const chosen = form.elements.upload.files[0];
    if (chosen) await run('add_panel', { ...row, base64: toBase64(new Uint8Array(await chosen.arrayBuffer())), original_name: chosen.name });
    else if (d.source) await run('add_panel', { ...row, source_path: d.source });
    else await run('add_panel', { ...row, ...(d.file ? { file: d.file } : {}) });
    state.flash = msg('ok', `Panel ${esc(d.panel)} added.`);
    await go(`#/note/${id}`);
  },
  'save-plot': async (d, form, button) => {
    const { id } = form.dataset;
    const how = button ? button.value : 'result';
    const args = plotArgs(form);
    if (how === 'panel') {
      const r = await run('plot_data', { ...args, figure_id: d.figure_id, panel: d.panel });
      state.flash = msg('ok', `Saved as panel ${esc(d.panel)}: <span class="path">${esc(r.saved.split('/').pop())}</span>`);
      return go(`#/note/${d.figure_id}`);
    }
    const r = await run('plot_data', { ...args, save_as: how });
    state.flash = msg('ok', `Saved <span class="path">${esc(r.saved.split('/').slice(-2).join('/'))}</span>.${how === 'result' ? ' It is shown under Results.' : ''}`);
    return go(`#/note/${id}`);
  },
  'add-claim': async (d, form) => {
    const { id } = form.dataset;
    const cell = (x) => tableCell((x || '').trim());
    /* IDs typed in small letters are written the way the records have them */
    const figure = d.figure ? await properIds(state.store, d.figure, 'figure') : '';
    const experiments = d.experiments ? await properIds(state.store, d.experiments.replaceAll(' ', ','), 'experiment') : '';
    await run('write_section', { id, section: 'Claims', mode: 'append', text: `| ${cell(d.claim)} | ${cell([figure, d.panel].filter(Boolean).join(' '))} | ${cell(experiments)} |` });
    state.flash = msg('ok', 'Claim added.');
    await go(`#/note/${id}`);
  },
  'add-files': async (d, form) => {
    const id = form.dataset.id;
    const files = [...form.elements.files.files];
    const added = [];
    const [subfolder, flag] = d.subfolder.split(':');
    for (const f of files) {
      /* straight to the library, so a large instrument file is not turned into base64 on the way */
      const r = await addFile(state.store, state.vault, {
        id, subfolder, original_name: f.name, bytes: new Uint8Array(await f.arrayBuffer()),
        description: files.length === 1 ? d.description || '' : '', result: flag === 'result', date: d.dated ? isoDate() : '',
      });
      added.push(r.path);
    }
    /* a result figure that is a picture is put into Results, so it shows in the note and in the printable copy */
    const shown = [];
    const note = state.vault.get(id);
    for (const path of flag === 'result' ? added : []) {
      const name = path.split('/').pop();
      if (/\.(png|jpe?g|gif|svg|webp)$/i.test(name) && !note.text.includes(name)) shown.push(`![](../5-figures/${name})`);
    }
    if (shown.length) await run('write_section', { id, section: 'Results', text: shown.join('\n\n'), mode: 'append' });
    state.flash = msg('ok', `Added ${added.map((p) => `<span class="path">${esc(p.split('/').slice(-2).join('/'))}</span>`).join(', ')}.${shown.length ? ' It is shown under Results.' : ''}`);
    state.flashAt = '.card.files';
    await go(`#/note/${id}`);
  },
};

/* ---------- buttons ---------- */

const ACTS = {
  pick: async () => {
    const handle = await pickFolder();
    if (handle) await openHandle(handle);
  },
  'pick-view': async () => {
    const handle = await pickFolder('read');
    if (handle) await openHandle(handle, 'folder', { readOnly: true });
  },
  reopen: async () => {
    const handle = await recallFolder();
    const readOnly = viewOnlyRemembered();
    if (!handle || !(await allowed(handle, true, readOnly ? 'read' : 'readwrite'))) return;
    for (const f of Object.values(OUTSIDE)) {
      const other = await recallFolder(f.key);
      if (other) await allowed(other, true, 'read').catch(() => false);
    }
    await openHandle(handle, 'folder', { readOnly });
  },
  print: async ({ id }) => {
    /* the same HTML a snapshot holds, sent to the printer without saving a file */
    const html = await renderSnapshotHtml(state.store, state.vault.get(id), isoDate(), state.lab);
    const old = document.getElementById('print-frame');
    if (old) old.remove();
    const frame = Object.assign(document.createElement('iframe'), { id: 'print-frame', title: 'Print view' });
    frame.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0';
    frame.srcdoc = html;
    frame.onload = () => { frame.contentWindow.focus(); frame.contentWindow.print(); };
    document.body.appendChild(frame);
  },
  practice: async () => {
    const store = new MemoryStore();
    await seedPractice(store);
    await attach(store, 'practice');
  },
  'open-child': async ({ name, id }) => {
    const from = state.pending;
    state.parent = from;   // the notebooks next to this one, for links into them
    const [store, handle] = await childOf(from, name);
    /* in a folder of several notebooks only one's own is opened for writing at once */
    const mine = readPerson().initials;
    const child = from.children.find((c) => c.name === name);
    await openStore(store, handle, from.kind, { readOnly: from.readOnly || !mine || (child.initials || '').toUpperCase() !== mine, then: id ? `#/note/${id}` : '#/' });
  },
  'open-sibling': async ({ name, id }) => {
    const [store, handle] = await childOf(state.parent, name);
    await openStore(store, handle, state.parent.kind, { readOnly: true, then: `#/note/${id}` });
  },
  'allow-edit': async () => {
    if (!(await allowed(state.handle, true, 'readwrite'))) return;
    /* the first notebook somebody edits in this browser is taken to be their own */
    if (!readPerson().initials && state.owner) {
      try { localStorage.setItem('ai-eln-person', JSON.stringify(state.owner)); } catch (e) { /* private mode */ }
    }
    await attach(state.store, state.kind, { handle: state.handle, keepScreen: true });
  },
  repair: async ({ path }) => {
    const r = await run('repair_record', { path });
    state.flash = msg('ok', `This is <b>${esc(r.id)}</b> now. Look at its details and fill in what is missing.`);
    await go(`#/note/${r.id}`);
  },
  'add-agents': async () => {
    const there = await exists(state.store, 'AGENTS.md');
    if (!there) await writeText(state.store, 'AGENTS.md', AGENTS_MD);
    state.flash = msg('ok', there ? 'AGENTS.md is there already.' : 'Added <span class="path">AGENTS.md</span> to the notebook folder.');
    await render();
  },
  'copy-path': async ({ path }, el) => {
    el.textContent = await copyText(`${state.store.label || ''}/${path}`) ? 'Copied' : 'Could not copy';
    setTimeout(() => { el.textContent = 'Copy path'; }, 1500);
  },
  'save-file': async ({ path }) => download(basename(path), await state.store.readBytes(path), guessMime(path) || 'application/octet-stream'),
  'cancel-pending': async () => {
    state.pending = null;
    await render();
  },
  switch: async () => {
    state.store = null;
    state.parent = null;
    await forgetFolder();
    await go('#/');
  },
  flag: async ({ id }) => {
    const n = state.vault.get(id);
    const tags = n.getList('tags');
    const flagged = ciIn(MEETING_TAG, tags);
    /* the flag is not a change to the experiment: when nothing else differs, the saved copy is brought up to date with it */
    const quiet = n.get('status') === 'complete' && !(await behind(n));
    await run('set_field', { id, field: 'tags', value: flagged ? tags.filter((t) => t.toLowerCase() !== MEETING_TAG) : [...tags, MEETING_TAG] });
    if (quiet) await run('complete_experiment', { id, force: true });
    state.flash = msg('ok', flagged ? 'The lab-meeting flag was removed.' : 'Flagged for lab meeting.');
    await render();
  },
  complete: async ({ id, force }) => {
    const again = state.vault.get(id) && state.vault.get(id).get('status') === 'complete';
    const r = await run('complete_experiment', { id, force: !!force });
    state.flash = msg('ok', `${again ? `The saved copy of <b>${esc(id)}</b> was updated` : `<b>${esc(id)}</b> is complete`}. <a href="#" data-act="open-file" data-path="${esc(r.snapshot)}">Open the saved copy</a> to print it or save it as PDF.`)
      + r.warnings.map((w) => msg('warn', esc(w))).join('');
    await go(`#/note/${id}`);
  },
  verify: async ({ id }) => {
    const r = (await run('verify_files', { id })).results[0];
    if (r.ok) state.flash = msg('ok', `All ${r.files} files are as they were when the experiment was marked complete.`);
    else {
      const lines = [...r.modified.map((p) => `modified ${p}`), ...r.missing.map((p) => `missing ${p}`), ...r.added.map((p) => `added ${p}`)];
      state.flash = msg('warn', `${r.error ? esc(r.error) : 'Changed since completion:'}<br>` + lines.map((l) => `<span class="path">${esc(l)}</span>`).join('<br>')
        + `<br>Changes after completion are allowed. To record the current state: <button class="btn small" data-act="complete" data-force="1" data-id="${esc(id)}">Update the saved copy</button>`);
    }
    await render();
  },
  'number-figures': async ({ id }) => {
    const r = await run('number_figures', { id });
    const odd = r.elsewhere.length + r.missing.length + r.kept.length + r.twice.length + r.also.length + r.warnings.length;
    state.flash = msg(odd ? 'warn' : 'ok', esc(r.text.trim()).replaceAll('\n', '<br>'));
    await render();
  },
  snapshot: async ({ id }) => {
    const r = await run('render_snapshot', { id });
    state.flash = msg('ok', `Saved <span class="path">${esc(r.path)}</span>. <a href="#" data-act="open-file" data-path="${esc(r.path)}">Open it</a> and print to PDF.`);
    await render();
  },
  'pick-folder': async ({ name }) => {
    const handle = await pickFolder('read', `ai-eln-${name}`);
    if (!handle) return;
    await rememberFolder(handle, OUTSIDE[name].key);
    state.store[OUTSIDE[name].store] = new FsAccessStore(handle);
    await render();
  },
  'allow-folder': async ({ name }) => {
    await useFolders(state.store, name);
    const list = document.querySelector('datalist#protocols');
    if (!list) return render();
    /* on the New experiment form: what was typed stays, the list grows */
    if (state.store.protocolFolder) document.querySelector('[data-act="allow-folder"]').parentElement.remove();
    list.append(...[...new Set((await protocolFiles(state.store)).filter((f) => f.outside).map((f) => f.id))].map((id) => new Option(id, id)));
  },
  'convert-protocol': async ({ id }) => converted(await run('convert_protocol', { id })),
  'convert-all': async () => {
    const r = await run('convert_protocol', { all: true });
    state.flash = several(r.made.length, `record${r.made.length === 1 ? '' : 's'} made. Compare each with its file before you use it`, [
      [r.look_at, 'Look at these:', (x) => `${noteLink(x.id)} ${esc(x.notes.join(' '))}`],
      [r.not_made, 'Not made into a record:', (x) => `${esc(x.file)}: ${esc(x.why)}`]]);
    await render();
  },
  'paper-protocol': async ({ id, section }) => {
    const r = await run('convert_protocol', { paper: id, section });
    state.flash = msg('ok', `<b>${esc(r.id)}</b> holds the text of the paper, which is cited in it. Write it as steps before you use it.`);
    await go(`#/note/${r.id}`);
  },
  'add-paper-file': async ({ file }) => paperAdded(await run('add_paper', { file })),
  'add-all-papers': async () => {
    const r = await run('add_paper', { all_files: true });
    state.flash = several(r.made.length, `paper${r.made.length === 1 ? '' : 's'} added`, [
      [[...r.made, ...r.already].filter((x) => x.warnings), 'Look at these:', (x) => `${noteLink(x.id)} ${esc(x.warnings.join(' '))}`],
      [r.already, 'These were on record already:', (x) => `${noteLink(x.id)} ${esc(x.file)}`],
      [r.not_made, 'Not added:', (x) => `${esc(x.file)}: ${esc(x.why)}`]]);
    await render();
  },
  'drop-folder': async ({ name }) => {
    await forgetFolder(OUTSIDE[name].key);
    state.store[OUTSIDE[name].store] = null;
    await render();
  },
  'open-protocol': async ({ id, protocol }) => {
    const [copy] = await protocolCopies(state.store, state.vault.get(id), protocol);
    if (!copy) throw new ElnError(`There is no protocol ${protocol}, and no copy of it in ${id}.`, 'not_found');
    await ACTS['open-file']({ path: copy });
  },
  'open-file': async ({ path, from }) => {
    const bytes = await (from ? state.store[OUTSIDE[from].store] : state.store).readBytes(path);
    const type = guessMime(path) || 'application/octet-stream';
    /* what a browser cannot show is handed over under its own name, to open in its program */
    const name = path.split('/').pop();
    if (!/^(text|image)\/|pdf|json|xml/.test(type) || /officedocument|opendocument/.test(type)
      || (/html/.test(type) && !name.includes('_snapshot_'))) return download(name, bytes, type); // a web page from elsewhere does not run as this one
    if (/svg/.test(type)) { // as a picture: a drawing can hold a script
      const view = URL.createObjectURL(new Blob([`<!doctype html><title>${esc(name)}</title><img style="width:min(100%,900px)" alt="" src="data:${type};base64,${toBase64(bytes)}">`], { type: 'text/html;charset=utf-8' }));
      window.open(view, '_blank', 'noopener');
      return setTimeout(() => URL.revokeObjectURL(view), 60000);
    }
    const url = URL.createObjectURL(new Blob([bytes], { type: /^text\/(markdown|csv|x-python)/.test(type) ? 'text/plain;charset=utf-8' : type }));
    window.open(url, '_blank', 'noopener');
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  },
  'copy-text': async (_, el) => {
    const ok = await copyText(state.lastText || '');
    el.textContent = ok ? 'Copied' : 'Could not copy';
    setTimeout(() => { el.textContent = el.dataset.label || 'Copy'; }, 1500);
  },
  'download-text': async ({ name }) => download(name, state.lastText || '', 'text/markdown;charset=utf-8'),
  'brief-save': async () => {
    const r = await run('meeting_brief', { save: true });
    state.flash = msg('ok', `Saved to <span class="path">${esc(r.path)}</span>.`);
    await render();
  },
  'export-save': async () => {
    const r = await run('export_notes', { ...state.lastExport, save: true });
    state.flash = msg('ok', `Saved to <span class="path">${esc(r.path)}</span>.`);
    await render();
  },
  'folder-save': async ({ raw }) => {
    const r = await run('export_notes', { ...state.lastExport, format: 'folder', raw: raw !== '0' });
    state.flash = msg('ok', `Saved <span class="path">${esc(r.path)}/</span> (${r.files} files, ${r.bytes.toLocaleString('en-US')} bytes). Start with the README.md in it.`);
    await render();
  },
  'eln-save': async () => {
    const r = await run('export_notes', { ...state.lastExport, format: 'eln' });
    state.flash = msg('ok', `Saved <span class="path">${esc(r.path)}</span> (${r.files} files, ${r.size.toLocaleString('en-US')} bytes).`);
    await render();
  },
  'eln-download': async () => {
    const r = await run('export_notes', { ...state.lastExport, format: 'eln', return_bytes: true });
    download(r.name, r.bytes, 'application/vnd.eln+zip');
  },
};

/* What was typed into a form, so that a refused save does not empty it. */
function typedValues(form) {
  return [...form.elements].filter((el) => el.name && el.type !== 'file' && el.type !== 'hidden')
    .map((el) => [el.name, el.type, el.value, el.checked]);
}

function putBack(which, id, values) {
  const form = [...main.querySelectorAll(`form[data-form="${which}"]`)].find((f) => (f.dataset.id || '') === id);
  if (!form) {
    /* the record is gone (moved or deleted elsewhere): what was typed is still shown, to copy */
    const typed = values.filter(([, type, value]) => /^text/.test(type) && value.trim()).map(([, , value]) => value).join('\n\n');
    if (typed) main.insertAdjacentHTML('beforeend', `<h2>What you typed</h2><textarea class="text" readonly>${esc(typed)}</textarea>`);
    return;
  }
  state.dirty = TYPED(form);
  for (const [name, type, value, checked] of values) {
    const el = [...form.elements].find((x) => x.name === name && x.type === type && (!['checkbox', 'radio'].includes(type) || x.value === value));
    if (!el) continue;
    if (['checkbox', 'radio'].includes(type)) el.checked = checked;
    else el.value = value;
    if ((checked || (value && !['checkbox', 'radio'].includes(type))) && el.closest('details')) el.closest('details').open = true;
  }
}

main.addEventListener('submit', (e) => {
  const form = e.target.closest('form[data-form]');
  if (!form) return;
  e.preventDefault();
  const which = form.dataset.form, id = form.dataset.id || '', values = typedValues(form);
  const button = e.submitter;
  work(() => FORMS[which](formData(form), form, button), () => putBack(which, id, values));
});

/* what was typed and not saved is only left behind on purpose; the choices on these forms are not worth a question */
const TYPED = (form) => !['filter', 'export', 'save-plot', 'add-files', 'find-dataset', 'get-dataset', 'size'].includes(form.dataset.form);
const mayLeave = () => {
  if (!state.download) return !state.dirty || window.confirm('Leave this page? What you typed is not saved.');
  if (!window.confirm('Leave this page? The download stops. Files that are complete are kept.')) return false;
  const stop = state.download;
  state.download = null;
  if (stop) stop.abort();
  return true;
};
const STAYS = ['copy-text', 'copy-path', 'open-file', 'save-file', 'allow-folder', 'print', 'open-protocol', 'download-text'];

main.addEventListener('click', (e) => {
  const el = e.target.closest('[data-act]');
  if (!el) return;
  e.preventDefault();
  if (!STAYS.includes(el.dataset.act) && !mayLeave()) return;
  if (el.dataset.act === 'copy-text' && !el.dataset.label) el.dataset.label = el.textContent;
  work(() => ACTS[el.dataset.act](el.dataset, el));
});

for (const type of ['dragover', 'dragleave', 'drop']) {
  main.addEventListener(type, (e) => {
    const zone = e.target.closest('.drop');
    if (!zone) return;
    e.preventDefault();
    zone.classList.toggle('over', type === 'dragover');
    if (type === 'drop' && e.dataTransfer.files.length) zone.elements.files.files = e.dataTransfer.files;
  });
}

/* the plot form: another table starts over, any other choice redraws the chart */
main.addEventListener('change', (e) => {
  const form = e.target.closest('form[data-form="save-plot"]');
  if (!form || ['figure_id', 'panel'].includes(e.target.name)) return;
  if (e.target.name === 'file') go(`#/plot/${encodeURIComponent(form.dataset.id)}?file=${encodeURIComponent(e.target.value)}`);
  else drawPreview(form);
});

/* the files of a public dataset: what is ticked, counted; and another journal, compared at once */
main.addEventListener('change', (e) => {
  const form = e.target.closest('form[data-form="get-dataset"]');
  if (form) {
    if (e.target.id === 'd-all') for (const b of form.querySelectorAll('input[name="file"]:not(:disabled)')) b.checked = e.target.checked;
    countChosen(form);
  }
  if (e.target.id === 'z-to') e.target.form.requestSubmit();
});

/* a link opens its screen at the top (the Back button keeps the place); an open menu closes when something else is clicked */
document.addEventListener('click', (e) => {
  if (e.target.closest('a[href^="#/"]')) state.toTop = true;
  for (const d of document.querySelectorAll('details.more[open], details.tools[open]')) if (!d.contains(e.target)) d.open = false;
});

/* a protocol file names the record made from it */
main.addEventListener('change', (e) => {
  const name = e.target.id === 'n-file' && e.target.files[0] ? e.target.form.elements.name : null;
  if (name && !name.value) name.value = slugify(e.target.files[0].name.replace(/\.[^.]*$/, '').replace(/^[Pp][_-]/, ''));
});

/* a tick box that adds its value to a text box, in the order the boxes are ticked (the figures of a manuscript) */
main.addEventListener('change', (e) => {
  const box = e.target.closest('input[data-list]');
  if (!box) return;
  const field = box.form.elements[box.dataset.list];
  const items = csvItems(field.value).filter((x) => x !== box.value);
  if (box.checked) items.push(box.value);
  field.value = items.join(', ');
  const shows = box.form.querySelector(`[data-shows="${box.dataset.list}"]`);
  if (shows) shows.textContent = items.length ? items.map((x, i) => `Figure ${i + 1}: ${x}`).join(' · ') : 'Tick them in order: the first is Figure 1.';
});

/* typing and then leaving, closing or reloading asks first */
main.addEventListener('input', (e) => {
  if (e.target.id === 'lab-q') $('#lab-hits').innerHTML = labHits(e.target.value);
  const form = e.target.closest('form[data-form]');
  if (!form) return;
  if (form.dataset.form === 'filter') {
    const d = Object.fromEntries(Object.entries(formData(form)).filter(([, v]) => v));
    $('#hits').innerHTML = experimentHits({ q: '', project: '', status: '', tag: '', ...d });
    history.replaceState(null, '', '#/experiments' + (Object.keys(d).length ? '?' + new URLSearchParams(d) : ''));
    state.drawn = location.hash;
  } else if (TYPED(form)) state.dirty = true;
});
main.addEventListener('change', (e) => {
  if (e.target.id !== 'folder-input' || !e.target.files.length) return;
  work(() => openStore(FileListStore.fromInput(e.target.files), null, 'folder', { readOnly: true }));
});
/* a note that changed on the disk while this page was in the background is shown as it is now */
window.addEventListener('focus', async () => {
  const { parts } = route();
  const n = state.store && !state.dirty && parts[0] === 'note' && state.vault ? state.vault.get(parts[1]) : null;
  if (!n || main.hasAttribute('aria-busy')) return;
  const now = await readText(state.store, n.path).catch(() => n.text);
  if (now !== n.text && !state.dirty && location.hash === state.drawn) work(render);
});
window.addEventListener('beforeunload', (e) => {
  if (state.dirty || state.download) e.preventDefault();
});

$('#theme-btn').addEventListener('click', () => {
  const cur = document.documentElement.getAttribute('data-theme') || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
  const next = cur === 'dark' ? 'light' : 'dark';
  document.documentElement.setAttribute('data-theme', next);
  try { localStorage.setItem('ai-eln-theme', next); } catch (e) { /* private mode */ }
});

window.addEventListener('hashchange', () => {
  if (state.drawn === location.hash) return; // go() has already drawn the screen it navigated to
  if (mayLeave()) work(render);
  else history.pushState(null, '', state.drawn || '#/');
});

/* For scripts, browser extensions, and the console: the same tools the page uses.
     await AIELN.call('find_notes', { status: 'active' })                                   */
window.AIELN = {
  tools: TOOLS,
  call: (name, args) => run(name, args),
  mcpTools,
  openAiTools,
  get folder() { return state.store ? state.store.label : null; },
};

function viewOnlyRemembered() {
  try { return localStorage.getItem('ai-eln-view-only') === '1'; } catch (e) { return false; }
}

async function start() {
  const params = new URLSearchParams(location.search);
  state.labText = (await labReady).text;
  try {
    if (params.get('store') === 'opfs') {
      /* test hook: a private folder inside the browser, with the same interface as a picked folder */
      const rootDir = await navigator.storage.getDirectory();
      await openHandle(await rootDir.getDirectoryHandle(params.get('name') || 'ai-eln-test', { create: true }), 'test',
        { readOnly: params.get('view') === '1', keepScreen: true });
      return;
    }
    if (canPickFolders()) {
      const handle = await recallFolder();
      const readOnly = viewOnlyRemembered();
      if (handle && await allowed(handle, false, readOnly ? 'read' : 'readwrite')) {
        state.store = new FsAccessStore(handle);
        state.handle = handle;
        state.kind = 'folder';
        state.readOnly = readOnly;
        await usePerson(state.store);
        await useFolders(state.store);
      }
    }
  } catch (e) {
    console.warn(e);
  }
  await render();
}

if ('serviceWorker' in navigator && (location.protocol === 'https:' || ['localhost', '127.0.0.1'].includes(location.hostname))) {
  navigator.serviceWorker.register('sw.js').catch(() => {});
}

start();
