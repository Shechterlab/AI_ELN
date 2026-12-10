/* The notebook page. Everything it does goes through the tools in lib/tools.js, the same list the
   MCP server exposes; this file is only screens and buttons. No framework, no build step. */

import { TOOLS, callTool, experimentFiles, isReadOnlyCall, openAiTools, mcpTools, textStamp } from './lib/tools.js';
import { loadVault, ciIn, sortedById, sections, sectionIsEmpty } from './lib/vault.js';
import { findNotes, exportScope, tableCell } from './lib/query.js';
import { manuscriptFigures } from './lib/validate.js';
import { mdToHtml } from './lib/markdown.js';
import { splitFrontMatter, parseFrontMatter, setHeaderField, csvItems } from './lib/frontmatter.js';
import { templateText } from './lib/templates.js';
import { ensureVaultDirs, addFile, readNotebook, setNotebookOwner, notebookPerson, knownInitials, initialsOf, inAnotherNotebook, looksLikeNotebook, holdsNotebooks } from './lib/create.js';
import { manifestPath, renderSnapshotHtml } from './lib/closeout.js';
import { loadLab, recordTitle } from './lib/lab.js';
import { labReady } from '../assets/brand.js';
import { cleanInitials } from './lib/names.js';
import { guessMime } from './lib/mime.js';
import { AGENTS_MD } from './lib/conventions.js';
import { ElnError, KIND_DIR, ID_FIELD, REF_FIELDS, DATE_FIELDS, SUBFOLDERS, FIGURE_SUBFOLDERS, MANUSCRIPT_SUBFOLDERS, STATUS, SAMPLE_LETTERS, EXPERIMENT_TYPES, MEETING_TAG } from './lib/schema.js';
import { esc, cmp, dirname, isoDate } from './lib/text.js';
import { exists, isDir, writeText, SubStore } from './store/base.js';
import { MemoryStore } from './store/memory.js';
import { FsAccessStore, canPickFolders, pickFolder, allowed, rememberFolder, recallFolder, forgetFolder } from './store/fsaccess.js';

const $ = (sel) => document.querySelector(sel);
const main = $('#main');
const state = {
  store: null, kind: '', readOnly: false, pending: null, vault: null, person: readPerson(), flash: '', draft: null, urls: [], drawn: null,
  labText: null, lab: null, dirty: false, owner: null, parent: null,
};

/* The menu holds the records. The jobs (Check, Meeting brief, Export, Ask the AI) are buttons on Home. */
const NAV = [['#/', 'Home'], ['#/experiments', 'Experiments'], ['#/samples', 'Samples'], ['#/protocols', 'Protocols'],
  ['#/projects', 'Projects'], ['#/figures', 'Figures'], ['#/manuscripts', 'Manuscripts']];
const TITLES = { owner: 'Whose notebook', check: 'Check', brief: 'Meeting brief', export: 'Export', ai: 'Ask the AI', settings: 'Settings', adopt: 'Adopt older folders' };

const ASKS = [
  ['Check that a Results section matches its data', 'Re-analyse 4-data_processed/JSRe0007_quant.csv the way the note describes and tell me whether the numbers in Results match.', 'Codex / Claude Code'],
  ['Report a test properly', 'Which test fits this design? Write the Results sentence in the standard format with effect size and CI.', 'both'],
  ['Audit the lab-meeting figure', 'Check 5-figures/JSRe0007_R_....png against the figure checklist: axes, colour, what it can and cannot support.', 'Codex / Claude Code'],
  ['Draft a paragraph from a note', 'Draft the Results paragraph for JSRe0007 from its Results and Interpretation only, experiment ID after each claim.', 'both'],
  ['Push back on an interpretation', 'What would falsify the Interpretation in JSRe0007? What is the strongest alternative explanation?', 'both'],
];

/* ---------- small helpers ---------- */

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
const options = (items, selected = '') => items.map((x) => `<option value="${esc(x)}"${x === selected ? ' selected' : ''}>${esc(x)}</option>`).join('');
const datalist = (id, items) => `<datalist id="${id}">${items.map((x) => `<option value="${esc(x)}">`).join('')}</datalist>`;

/** Go to a screen and wait until it is drawn. */
async function go(hash) {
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
  if (!(await exists(store, 'AGENTS.md'))) await writeText(store, 'AGENTS.md', AGENTS_MD);
  await setNotebookOwner(store, who.researcher, who.initials);
}

/** The name and initials typed on a set-up form, or null after showing what is wrong. */
function ownerFrom(d) {
  const initials = cleanInitials(d.initials);
  const researcher = (d.researcher || '').trim();
  if (!initials || !researcher) throw new ElnError(!researcher ? 'Enter the full name of the person the notebook is for.' : 'Initials are 2 to 4 letters, like JSR.');
  return { initials, researcher };
}

/** The two boxes that say whose notebook a new one is. */
function ownerFields(prefix, prefill = true) {
  /* a notebook started next to others is for someone else: its boxes start empty */
  const p = prefill ? readPerson() : { initials: '', researcher: '' };
  return `<div class="row"><div><label for="${prefix}-owner">Full name</label>
      <input type="text" id="${prefix}-owner" name="researcher" required value="${esc(p.researcher)}" placeholder="Jacob S. Roth"></div>
    <div><label for="${prefix}-initials">Initials (2 to 4 letters, 3 is best)</label>
      <input type="text" id="${prefix}-initials" name="initials" required maxlength="4" value="${esc(p.initials)}" placeholder="JSR"></div></div>
    <div class="hint">Every ID in the notebook starts with the initials, like <code>JSRe0001</code>.</div>`;
}

async function attach(store, kind, { handle = null, readOnly = false, keepScreen = false, then = '#/' } = {}) {
  state.store = store;
  state.kind = kind;
  state.readOnly = readOnly;
  state.pending = null;
  await usePerson(store);
  /* a notebook that does not say whose it is asks before anything is made in it */
  if (!readOnly && kind !== 'practice' && !state.owner && !keepScreen) then = '#/owner';
  if (handle) {
    await rememberFolder(handle);
    try { localStorage.setItem('ai-eln-view-only', readOnly ? '1' : ''); } catch (e) { /* private mode */ }
  }
  await go(keepScreen && location.hash.length > 2 ? location.hash : then);
}

async function openHandle(handle, kind = 'folder', { readOnly = false, keepScreen = false, then = '#/' } = {}) {
  const store = new FsAccessStore(handle);
  const children = await childNotebooks(store);
  /* a folder whose own folders are notebooks is a folder of notebooks, whatever else it holds */
  const holder = await holdsNotebooks(store, children.map((c) => c.name));
  if (!holder && await looksLikeNotebook(store)) return attach(store, kind, { handle: kind === 'folder' ? handle : null, readOnly, keepScreen, then });
  if (readOnly && !children.length) {
    state.flash = msg('warn', `“${esc(store.label)}” is not a notebook folder: it has no notebook.md and no Experiments folder. Choose the folder that contains them.`);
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
        ${newHere ? `<details style="margin-top:14px"><summary>Start another notebook here</summary>${newHere}</details>` : ''}
        <div class="actions"><button class="btn" data-act="cancel-pending">Choose a different folder</button></div></div>`;
    }
    return `<div class="connect"><h1>Start a new notebook in “${esc(store.label)}”</h1>
      <p>${names.length ? `This folder holds ${names.length} item${names.length !== 1 ? 's' : ''} already (${names.slice(0, 4).map(esc).join(', ')}${names.length > 4 ? ', ...' : ''}). Nothing in it is changed.` : 'The folder is empty.'}</p>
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
      <p class="hint"><a href="#" data-act="pick-view">View a notebook without changing it</a> · <a href="#" data-act="practice">Try the practice notebook</a> · <a href="../guide.html?d=getting-started">Getting started</a></p>`
    : `${msg('warn', 'This browser cannot open folders. Use Chrome or Edge on a computer. In Safari or Firefox, start the notebook with the <b>Open ELN</b> launcher instead (<a href="../guide.html?d=getting-started">how</a>).')}
      <p class="hint"><a href="#" data-act="practice">Try the practice notebook</a></p>`}</div>`;
}

/* ---------- screens ---------- */

function needSetup() {
  return state.person.initials ? '' : msg('warn', 'First time here: enter your initials and name. <a href="#/settings">Set up initials and name</a>.');
}

function expTable(exps) {
  const rows = exps.map((e) => `<tr><td>${noteLink(e.id)}</td><td>${esc(e.get('title'))}</td><td>${esc(e.get('researcher'))}</td>`
    + `<td>${esc(e.getList('project').join(', '))}</td><td>${esc(e.get('date_started'))}</td><td>${pill(e.get('status'))}</td></tr>`).join('');
  return `<div class="table-wrap"><table><tr><th>ID</th><th>Title</th><th>Who</th><th>Project</th><th>Started</th><th>Status</th></tr>${rows}</table></div>`;
}

async function viewHome() {
  const v = state.vault;
  const w = canWrite();
  const waiting = w ? (await run('adopt_folder', {})).folders.length : 0;
  const exps = sortedById(v.notes.experiment).reverse();
  const active = exps.filter((e) => e.get('status') === 'active');
  const flagged = exps.filter((e) => ciIn(MEETING_TAG, e.getList('tags')));
  const who = state.person.initials ? `${esc(state.person.researcher)} (${esc(state.person.initials)})` : 'not set up yet';
  const kinds = [['sample', 'Sample'], ['protocol', 'Protocol'], ['project', 'Project'], ['figure', 'Figure'], ['manuscript', 'Manuscript']];
  return `${w ? needSetup() : msg('warn', 'This notebook is open for viewing only. Nothing here can change it.')}<h1>${esc(recordTitle(state.lab))}</h1>
    <p class="hint">${w ? `${who} · ` : ''}${exps.length} experiment${exps.length !== 1 ? 's' : ''}, ${active.length} active, ${flagged.length} flagged for lab meeting</p>
    ${w ? `<div class="actions"><a class="btn primary" href="#/new/experiment">New experiment</a>
      <span class="hint">New:</span>${kinds.map(([k, label]) => `<a class="btn small" href="#/new/${k}" aria-label="New ${k}">${label}</a>`).join('')}</div>` : ''}
    <div class="actions"><a class="btn small" href="#/check">Check</a><a class="btn small" href="#/brief">Meeting brief</a><a class="btn small" href="#/export">Export</a><a class="btn small" href="#/ai">Ask the AI</a>
      ${waiting ? `<a class="btn small" href="#/adopt">Adopt older folders (${waiting})</a>` : ''}</div>
    ${flagged.length ? `<h2>Flagged for lab meeting</h2>${expTable(flagged)}` : ''}
    <h2>Recent experiments</h2>${exps.length ? expTable(exps.slice(0, 12)) : '<p class="hint">None yet.</p>'}`;
}

function viewExperiments(q) {
  const v = state.vault;
  const f = Object.fromEntries(['q', 'project', 'status', 'researcher', 'tag'].map((k) => [k, q.get(k) || '']));
  const hits = findNotes(v, 'experiment', { project: f.project, status: f.status, researcher: f.researcher, text: f.q, tag: f.tag }).reverse(); // newest first, as on Home
  const projects = [...new Set(v.notes.experiment.flatMap((e) => e.getList('project')))].sort(cmp);
  return `<h1>Experiments</h1>
    <form class="filters" data-form="filter">
      <div><label for="f-q">Search text</label><input id="f-q" name="q" value="${esc(f.q)}"></div>
      <div><label for="f-p">Project</label><select id="f-p" name="project"><option value="">any</option>${options(projects, f.project)}</select></div>
      <div><label for="f-s">Status</label><select id="f-s" name="status"><option value="">any</option>${options(STATUS.experiment, f.status)}</select></div>
      <div><label for="f-r">Researcher</label><input id="f-r" name="researcher" value="${esc(f.researcher)}"></div>
      <div><label for="f-t">Tag</label><input id="f-t" name="tag" value="${esc(f.tag)}" placeholder="meeting"></div>
      <div><button class="btn small">Filter</button></div></form>
    <div class="actions">${canWrite() ? '<a class="btn primary" href="#/new/experiment">New experiment</a><a class="btn" href="#/adopt">Adopt an older folder</a>' : ''}<span class="hint">${hits.length} shown, newest first</span></div>
    ${hits.length ? expTable(hits) : '<p>No matches.</p>'}`;
}

function viewList(kind, title, cols) {
  const notes = sortedById(state.vault.notes[kind]);
  const head = cols.map(([, label]) => `<th>${esc(label)}</th>`).join('');
  const rows = notes.map((n) => '<tr>' + cols.map(([field]) => (field === 'id' ? `<td>${noteLink(n.id)}</td>`
    : field === 'status' ? `<td>${pill(n.get('status'))}</td>` : `<td>${esc(n.get(field))}</td>`)).join('') + '</tr>').join('');
  return `<h1>${esc(title)}</h1>${canWrite() ? `<div class="actions"><a class="btn primary" href="#/new/${kind}">New ${kind}</a></div>` : ''}
    ${notes.length ? `<div class="table-wrap"><table><tr>${head}</tr>${rows}</table></div>` : '<p>None yet.</p>'}`;
}

function figTable(figs) {
  const rows = figs.map((f) => `<tr><td>${noteLink(f.id)}</td><td>${esc(f.get('label'))}</td><td>${esc(f.get('title'))}</td>`
    + `<td>${f.getList('experiments').map((x) => (state.vault.get(x) ? noteLink(x) : esc(x))).join(', ')}</td><td>${esc(f.get('target'))}</td><td>${pill(f.get('status'))}</td></tr>`).join('');
  return `<div class="table-wrap"><table><tr><th>ID</th><th>Label</th><th>Title</th><th>Panels from</th><th>For</th><th>Status</th></tr>${rows}</table></div>`;
}

function viewFigures() {
  const figs = sortedById(state.vault.notes.figure);
  return `<h1>Figures</h1>
    <p class="hint">Figures for a paper, a grant or a talk, and which experiment each panel came from.</p>
    ${canWrite() ? '<div class="actions"><a class="btn primary" href="#/new/figure">New figure</a></div>' : ''}
    ${figs.length ? figTable(figs) : '<p>None yet.</p>'}`;
}

function msTable(notes) {
  const rows = notes.map((m) => `<tr><td>${noteLink(m.id)}</td><td>${esc(m.get('title'))}</td><td>${esc(m.get('lead_author'))}</td><td>${esc(m.get('journal'))}</td>`
    + `<td>${[...m.getList('figures'), ...m.getList('supplementary_figures')].map((x) => (state.vault.get(x) ? noteLink(x) : esc(x))).join(', ')}</td><td>${pill(m.get('status'))}</td></tr>`).join('');
  return `<div class="table-wrap"><table><tr><th>ID</th><th>Title</th><th>Lead author</th><th>Journal</th><th>Figures, in order</th><th>Status</th></tr>${rows}</table></div>`;
}

function viewManuscripts() {
  const notes = sortedById(state.vault.notes.manuscript);
  return `<h1>Manuscripts</h1>
    <p class="hint">Papers: their figures in order, what each claim rests on, and what was submitted.</p>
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
      <button class="btn" data-act="copy-text">Copy</button>
</div>
    <div class="card note">${mdToHtml(shown, opts)}${about ? `<details><summary class="hint">What this checks</summary>${mdToHtml(about, opts)}</details>` : ''}</div>`;
}

/** The files of an experiment, a figure, or a manuscript, by subfolder, with the form that adds more. */
async function filesCard(n, w) {
  const figure = n.kind === 'figure';
  const manuscript = n.kind === 'manuscript';
  const subs = figure ? FIGURE_SUBFOLDERS : manuscript ? MANUSCRIPT_SUBFOLDERS : SUBFOLDERS;
  const files = await experimentFiles(state.store, n);
  /* a file of a submission goes into that submission's folder, so those folders are the choices */
  const sent = manuscript ? ((await state.store.list(`${n.folder}/2-submissions`)) || []).filter((e) => e.kind === 'dir' && !e.name.startsWith('.')).map((e) => `2-submissions/${e.name}`).sort(cmp) : [];
  /* where a file goes, in plain words: [value, label]. "5-figures:result" is the result figure, named with _R */
  const targets = figure ? [['2-panels', 'A panel'], ['3-source', 'The layout file'], ['4-exports', 'The finished figure'], ['1-notes', 'Notes']]
    : manuscript ? [['1-text', 'A draft of the text'], ...sent.map((x) => [x, `Submission ${x.split('/').pop()}`]), ['3-reviews', 'A review or decision letter']]
      : [['2-data_raw', 'Raw data (keeps its name)'], ['5-figures:result', 'The result figure or table'], ['5-figures', 'Another figure'],
        ['4-data_processed', 'Processed data'], ['3-code', 'Code'], ['1-notes', 'Notes']];
  return `<h2>Files</h2><div class="card files">${subs.map((sub) => `<div><b>${esc(sub)}/</b> `
    + (files[sub].length ? files[sub].map((name) => `<a href="#" data-act="open-file" data-path="${esc(`${n.folder}/${sub}/${name}`)}">${esc(name)}</a>`).join(', ') : '<i class="hint">empty</i>')
    + '</div>').join('')}
    ${w ? `<form class="drop" data-form="add-files" data-id="${esc(n.id)}">
      <div class="inline"><b>Add files</b><input type="file" name="files" multiple required aria-label="Files to add">
        <select name="subfolder" aria-label="What the file is">${targets.map(([value, label]) => `<option value="${esc(value)}">${esc(label)}</option>`).join('')}</select>
        <button class="btn small">Add</button></div>
      <details class="fields"><summary>Name</summary><div class="inline" style="margin-top:8px">
        <input type="text" name="description" placeholder="${figure ? 'e.g. a western-quantification' : manuscript ? 'e.g. draft' : 'a few words for the file name'}" size="34" aria-label="Words for the file name">
        <label><input type="checkbox" name="dated"> add today's date</label></div>
        <div class="hint" style="margin-top:6px">Without this, a file is named <code>${esc(n.id)}_</code> plus its own name.${manuscript && !sent.length ? ' To add the files of a submission, record the submission first.' : ''}</div></details>
    </form>` : ''}</div>`;
}

/** A small form that adds one row to the Panels table of a figure or the Claims table of a manuscript. */
function addRowForm(n) {
  const v = state.vault;
  if (n.kind === 'figure') {
    const exps = [...new Set([...n.getList('experiments'), ...sortedById(v.notes.experiment).reverse().map((e) => e.id)])];
    return `<details class="fields"><summary>Add a panel</summary><form class="card stack" data-form="add-panel" data-id="${esc(n.id)}">
      <div class="row"><div><label for="p-panel">Panel</label><input type="text" id="p-panel" name="panel" required maxlength="3" placeholder="a"></div>
        <div><label for="p-from">Experiment it came from</label><input type="text" id="p-from" name="from" list="p-exps" placeholder="${esc(exps[0] || 'JSRe0002')}">${datalist('p-exps', exps)}</div></div>
      <label for="p-shows">What it shows</label><input type="text" id="p-shows" name="shows">
      <div class="row"><div><label for="p-data">Data file that was plotted</label><input type="text" id="p-data" name="data" placeholder="4-data_processed/…csv"></div>
        <div><label for="p-made">Made with</label><input type="text" id="p-made" name="made" placeholder="a script or a program"></div></div>
      <label for="p-file">Panel file in 2-panels</label><input type="text" id="p-file" name="file" placeholder="${esc(n.id)}_a_….png">
      <div class="actions" style="margin-top:12px"><button class="btn small">Add panel</button></div></form></details>`;
  }
  return `<details class="fields"><summary>Add a claim</summary><form class="card stack" data-form="add-claim" data-id="${esc(n.id)}">
    <label for="c-claim">Claim</label><input type="text" id="c-claim" name="claim" required placeholder="one sentence the paper states">
    <div class="row"><div><label for="c-figure">Figure and panel</label><input type="text" id="c-figure" name="figure" placeholder="${esc(n.getList('figures')[0] || 'JSRf0001')} a"></div>
      <div><label for="c-exps">Experiments it rests on</label><input type="text" id="c-exps" name="experiments" placeholder="JSRe0002, JSRe0003"></div></div>
    <div class="actions" style="margin-top:12px"><button class="btn small">Add claim</button></div></form></details>`;
}

async function viewNote(id) {
  const v = state.vault;
  const others = await knownInitials(state.store);
  for (const x of v.allNotes()) if (initialsOf(x.id)) others.add(initialsOf(x.id));
  const inAnotherNotebookNow = (ref) => inAnotherNotebook(ref, others);
  const n = v.get(id);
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
  /* one block per section, each with its own Edit; a section with nothing in it says so */
  let body = before.trim() ? mdToHtml(before, opts) : '';
  for (const [name, text] of sections(md)) {
    /* the list of folders a new note starts with repeats the Files card below; anything a person wrote there stays */
    const stock = text.replace(/<!--[\s\S]*?-->/g, '').split('\n').every((l) => !l.trim() || /^- [^`]*: `[^`]+`(?: \([^)]*\))?$/.test(l.trim()));
    if (name === 'Files' && hasFiles && stock) continue;
    body += `<h2>${esc(name)}${w ? ` <a class="edit" href="#/edit/${encodeURIComponent(n.id)}?section=${encodeURIComponent(name)}">Edit</a>` : ''}</h2>`
      + (sectionIsEmpty(text) ? '<p class="hint">Nothing yet.</p>' : mdToHtml(text, opts));
  }
  /* the header as a table: fields that are still empty are left out, and so is a raw-data path that is just the folder */
  const usual = n.folder ? `${n.folder}/2-data_raw` : '';
  const meta = Object.entries(n.fields).filter(([k, val]) => !['type', 'title', ID_FIELD[n.kind]].includes(k) && (Array.isArray(val) ? val.length : String(val ?? '') !== '')
    && !(k === 'raw_data_path' && val === usual))
    .map(([k, val]) => `<div>${esc(k.replaceAll('_', ' '))}</div><div>${esc(Array.isArray(val) ? val.join(', ') : val)}</div>`).join('');
  const more = [];
  let actions = '<div class="actions">';
  let filesHtml = '';
  let usage = '';
  if (n.kind === 'experiment' && n.folder) {
    const flagged = ciIn(MEETING_TAG, n.getList('tags'));
    if (n.get('status') !== 'complete') {
      if (w) actions += `<button class="btn" data-act="complete" data-id="${esc(n.id)}">Mark complete</button>`;
    } else {
      const has = await exists(state.store, manifestPath(n.folder, n.id));
      actions += `<button class="btn" data-act="verify" data-id="${esc(n.id)}"${has ? '' : ' disabled title="No manifest yet: mark the experiment complete first"'}>Verify files</button>`;
      if (w) more.push(`<button class="btn" data-act="complete" data-force="1" data-id="${esc(n.id)}">Refresh snapshot &amp; manifest</button>`);
    }
    if (w) more.push(`<button class="btn" data-act="flag" data-id="${esc(n.id)}">${flagged ? 'Remove lab-meeting flag' : 'Flag for lab meeting'}</button>`,
      `<a class="btn" href="#/new/experiment?from=${encodeURIComponent(n.id)}">Repeat this experiment</a>`,
      `<a class="btn" href="#/new/figure?experiments=${encodeURIComponent(n.id)}">New figure from this</a>`);
    filesHtml = await filesCard(n, w);
    const figs = findNotes(v, 'figure', { experiment: n.id });
    if (figs.length) usage = `<h2>Used in figures</h2>${figTable(figs)}`;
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
      const rows = listed.map(([f, label]) => {
        const fig = v.get(f);
        return `<tr><td>${esc(label)}</td><td>${fig ? noteLink(f) : esc(f)}</td><td>${fig ? esc(fig.get('title')) : `<span class="hint">${inAnotherNotebookNow(f) ? 'in another notebook' : 'not found'}</span>`}</td>`
          + `<td>${fig ? fig.getList('experiments').map((x) => (v.get(x) ? noteLink(x) : esc(x))).join(', ') : ''}</td><td>${fig ? pill(fig.get('status')) : ''}</td></tr>`;
      }).join('');
      usage = `<h2>Figures, in order</h2>${listed.length
        ? `<div class="table-wrap"><table><tr><th>Number</th><th>ID</th><th>Title</th><th>Panels from</th><th>Status</th></tr>${rows}</table></div>`
        : '<p>None listed yet. Add figure IDs to <code>figures</code> in the header, in order: the first is Figure 1.</p>'}`;
    } else if (n.kind === 'figure' && n.folder) {
      filesHtml = await filesCard(n, w);
      const from = n.getList('experiments');
      usage = `<h2>Experiments the panels come from</h2>${from.length
        ? expTable(from.map((x) => v.get(x)).filter((e) => e && e.kind === 'experiment'))
          + from.filter((x) => !v.get(x)).map((x) => `<p class="hint">${esc(x)} is not in this notebook.</p>`).join('')
        : '<p>None listed yet. Add the experiment IDs to <code>experiments</code> in the header.</p>'}`;
      const papers = findNotes(v, 'manuscript', { figure: n.id });
      if (papers.length) usage += `<h2>Used in manuscripts</h2>${msTable(papers)}`;
    } else {
      const used = findNotes(v, 'experiment', { [n.kind]: n.id });
      usage = `<h2>Used in</h2>${used.length ? expTable(used) : '<p>No experiment yet.</p>'}`;
      const figs = n.kind === 'project' ? findNotes(v, 'figure', { project: n.id }) : [];
      if (figs.length) usage += `<h2>Figures</h2>${figTable(figs)}`;
      const papers = n.kind === 'project' ? findNotes(v, 'manuscript', { project: n.id }) : [];
      if (papers.length) usage += `<h2>Manuscripts</h2>${msTable(papers)}`;
    }
  }
  more.push(`<button class="btn" data-act="print" data-id="${esc(n.id)}">Print / save as PDF</button>`);
  if (w) more.push(`<button class="btn" data-act="snapshot" data-id="${esc(n.id)}">Save HTML snapshot</button>`,
    `<a class="btn" href="#/edit/${encodeURIComponent(n.id)}">Edit the whole file</a>`);
  actions += `<details class="more"><summary class="btn">More</summary><div class="menu">${more.join('')}</div></details></div>`;
  const rows = w && n.folder && (n.kind === 'figure' || n.kind === 'manuscript') ? addRowForm(n) : '';
  return `<h1>${esc(n.id)} <small>${esc(n.get('title'))}</small></h1>${actions}
    <div class="card"><div class="meta">${meta}</div>${w ? `<a class="edit" href="#/edit/${encodeURIComponent(n.id)}?header=1">Edit</a>` : ''}
      <div class="path">${esc(n.path)}</div></div>
    <div class="card note" id="note-body">${body}</div>${rows}${filesHtml}${usage}`;
}

const SHORT_INITIALS = "Two-letter initials are more likely to be the same as someone else's. Three letters (first, middle, last name) are recommended.";
const VIEW_ONLY = '<h1>View only</h1><p>This notebook is open for viewing. To change it, open the folder with <b>Open notebook folder</b> (settings, Open a different folder).</p>';

/** The header fields of a note of this kind, in the order of the template: [[key, isList]]. */
async function headerFields(n) {
  const template = parseFrontMatter(await templateText(state.store, n.kind)).fields;
  const keys = [...Object.keys(template), ...Object.keys(n.fields).filter((k) => !(k in template))].filter((k) => k !== 'type' && k !== ID_FIELD[n.kind]);
  return keys.map((k) => [k, Array.isArray(template[k]) || Array.isArray(n.fields[k])]);
}

/** The header of a note as a form: one box per field, so nobody has to edit the lines between the --- by hand. */
async function viewHeader(n) {
  const v = state.vault;
  const refs = REF_FIELDS[n.kind] || {};
  const rows = (await headerFields(n)).map(([k, isList]) => {
    const label = k.replaceAll('_', ' ');
    const value = isList ? n.getList(k).join(', ') : n.get(k);
    const id = `h-${k}`;
    if (k === 'status') {
      /* an experiment is finished with Mark complete, which also writes the printable copy and the checksums */
      const choices = STATUS[n.kind].filter((x) => !(n.kind === 'experiment' && x === 'complete' && value !== 'complete'));
      return `<div><label for="${id}">${label}</label><select id="${id}" name="${k}">${options(choices.includes(value) ? choices : [value, ...choices], value)}</select></div>`;
    }
    if (DATE_FIELDS[n.kind].includes(k)) return `<div><label for="${id}">${label}</label><input type="date" id="${id}" name="${k}" value="${esc(value)}"></div>`;
    const known = refs[k] ? sortedById(v.notes[refs[k]]).map((x) => x.id) : [];
    return `<div><label for="${id}">${label}${isList ? ' <span class="hint">(separated by commas)</span>' : ''}</label>
      <input type="text" id="${id}" name="${k}" value="${esc(value)}">${known.length ? `<div class="hint">Here: ${known.slice(0, 12).map(esc).join(', ')}${known.length > 12 ? ', …' : ''}</div>` : ''}</div>`;
  }).join('');
  return `<h1>${esc(n.id)} <small>Header</small></h1>
    <form class="stack" data-form="edit-header" data-id="${esc(n.id)}" data-seen="${textStamp(n.text)}">${rows}
    <div class="actions" style="margin-top:16px"><button class="btn primary">Save</button><a class="btn" href="#/note/${encodeURIComponent(n.id)}">Cancel</a></div></form>`;
}

function viewEdit(id, q = new URLSearchParams()) {
  if (!canWrite()) return VIEW_ONLY;
  const n = state.vault.get(id);
  if (!n) return `<h1>Not found</h1><p>There is no note with the ID ${esc(id)}.</p>`;
  if (q.get('header')) return viewHeader(n);
  const section = q.get('section') || '';
  const held = sections(splitFrontMatter(n.text).body).get(section);
  if (section && held !== undefined) {
    /* one section: the box holds its text, and the template's note on what belongs there is shown above it */
    const about = [...held.matchAll(/<!--([\s\S]*?)-->/g)].map((m) => m[1].trim().replace(/\s+/g, ' ')).join(' ');
    const text = held.replace(/<!--[\s\S]*?-->/g, '').trim();
    return `<h1>${esc(n.id)} <small>${esc(section)}</small></h1>${about ? `<p class="hint">${esc(about)}</p>` : ''}
      <form data-form="edit-section" data-id="${esc(n.id)}" data-section="${esc(section)}"><textarea name="text" class="text" rows="14" spellcheck="true" autofocus aria-label="${esc(section)}">${esc(text)}</textarea>
      <div class="actions"><button class="btn primary">Save</button><a class="btn" href="#/note/${encodeURIComponent(n.id)}">Cancel</a></div></form>`;
  }
  const text = state.draft && state.draft.id === id ? state.draft.text : n.text;
  state.draft = null;
  return `<h1>Edit ${esc(n.id)}</h1>
    <p class="hint">The whole file. Keep the <code>---</code> lines and the <code>##</code> titles.</p>
    <form data-form="edit" data-id="${esc(n.id)}" data-seen="${textStamp(n.text)}"><textarea name="text" class="text tall" spellcheck="true" aria-label="Note text">${esc(text)}</textarea>
    <div class="actions"><button class="btn primary">Save</button><a class="btn" href="#/note/${encodeURIComponent(n.id)}">Cancel</a><span class="path">${esc(n.path)}</span></div></form>`;
}

function viewNew(kind, q = new URLSearchParams()) {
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
    const protocols = sortedById(v.notes.protocol).map((n) => n.id);
    return `<h1>New experiment</h1>${needSetup()}
      ${from ? msg('ok', `Repeating <b>${esc(from.id)}</b>: the fields are copied from it.`) : ''}
      <form class="stack" data-form="new-experiment">
        <label for="n-title">Title</label>
        <input type="text" id="n-title" name="title" required autofocus value="${from ? esc(from.get('title')) : ''}" placeholder="e.g. SNRPB chromatin retention after PRMT5 inhibition: KCl titration">
        <div class="row"><div><label for="n-project">Project</label><input type="text" id="n-project" name="project" list="projects" value="${pre('project')}">${datalist('projects', projects)}</div>
          <div><label for="n-protocol">Protocol</label><input type="text" id="n-protocol" name="protocol" list="protocols" value="${pre('protocols')}">${datalist('protocols', protocols)}</div></div>
        ${samples.length ? `<label>Samples used</label><div class="checks">${samples.map((s) => `<label><input type="checkbox" name="samples" value="${esc(s.id)}"${chosen.has(s.id) ? ' checked' : ''}> ${esc(s.id)} <span class="path">${esc(s.get('title'))}</span></label>`).join('')}</div>` : ''}
        <details class="fields"${from ? ' open' : ''}><summary>More fields</summary>
          <div class="row"><div><label for="n-type">Experiment type</label><input type="text" id="n-type" name="exp_type" list="types" value="${pre('experiment_type')}">${datalist('types', EXPERIMENT_TYPES)}</div>
            <div><label for="n-notebook">Paper notebook page</label><input type="text" id="n-notebook" name="notebook" placeholder="NB02-153"></div></div>
          <label for="n-related">Related experiments</label><input type="text" id="n-related" name="related" value="${from ? esc(from.id) : ''}" placeholder="JSRe0002, JSRe0004">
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
        <div class="actions" style="margin-top:18px"><button class="btn primary">Create sample</button><a href="#/samples" class="btn">Cancel</a></div></form>`;
  }
  if (kind === 'protocol') {
    return `<h1>New protocol</h1>
      <form class="stack" data-form="new-protocol">
        <label for="n-name">Short name</label><input type="text" id="n-name" name="name" required autofocus placeholder="WesternBlot">
        <div class="hint">Letters, digits, hyphens. The ID becomes <code>P_</code> plus this name.</div>
        <label for="n-title">Full title</label><input type="text" id="n-title" name="title" placeholder="Western blot (wet transfer, PVDF)">
        <div class="actions" style="margin-top:18px"><button class="btn primary">Create protocol</button><a href="#/protocols" class="btn">Cancel</a></div></form>`;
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
      <form class="stack" data-form="new-manuscript">
        <label for="n-name">Short name</label><input type="text" id="n-name" name="name" required autofocus placeholder="SNRPB-chromatin">
        <div class="hint">Letters, digits, hyphens. The ID becomes <code>M_</code> plus this name.</div>
        <label for="n-title">Working title</label><input type="text" id="n-title" name="title">
        <label for="n-figures">Figures, in order</label>
        ${figs.length ? `<div class="checks">${figs.map((f) => `<label><input type="checkbox" data-list="figures" value="${esc(f.id)}"> ${esc(f.id)} <span class="path">${esc(f.get('title'))}</span></label>`).join('')}</div>` : ''}
        <input type="text" id="n-figures" name="figures" placeholder="JSRf0001, JSRf0003, JORf0002">
        <div class="hint">${figs.length ? 'Tick them in order: the first is Figure 1. A co-author\'s figure: type its ID.' : 'Figure IDs separated by commas. The first is Figure 1.'}</div>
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
      <label for="n-id">Short ID</label><input type="text" id="n-id" name="project_id" required autofocus placeholder="PRMT5-ChromatinRelease">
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
      <div class="actions"><button class="btn primary">Adopt this folder</button></div></form>`).join('');
  return `<h1>Adopt older folders</h1>
    <p>Adopting a folder gives it an ID and a note, and moves it, unchanged, into the new experiment's <code>2-data_raw</code>.</p>
    <p class="hint">A folder kept somewhere else has to be moved into the notebook folder first.</p>
    ${datalist('projects', projects)}${folders.length ? cards : '<p>No folder is waiting.</p>'}`;
}

async function viewCheck() {
  const r = await run('check_notebook');
  const byPath = new Map();
  for (const i of r.issues) {
    if (!byPath.has(i.path)) byPath.set(i.path, []);
    byPath.get(i.path).push(i);
  }
  const plural = (n, w) => `${n} ${w}${n !== 1 ? 's' : ''}`;
  const summary = msg(r.errors ? 'err' : r.warnings ? 'warn' : 'ok', r.errors ? `<b>${plural(r.errors, 'error')}</b> to fix. ${plural(r.warnings, 'warning')}, which are advice.`
    : r.warnings ? `No errors. ${plural(r.warnings, 'thing')} to fill in or tidy when you can.` : 'Nothing found. Everything follows the conventions.');
  /* the record a path belongs to, so the card can name it and link to it */
  const owner = (p) => state.vault.allNotes().find((n) => n.id && (p === n.path || (n.folder && (p === n.folder || p.startsWith(n.folder + '/')))));
  const head = (p) => {
    const n = owner(p);
    if (!n) return `<div class="path">${esc(p)}</div>`;
    const rest = p === n.path || p === n.folder ? '' : p.slice(n.folder.length + 1);
    return `<div>${noteLink(n.id)} ${esc(n.get('title'))}${rest ? ` <span class="path">${esc(rest)}</span>` : ''}</div>`;
  };
  const blocks = [...byPath.keys()].sort(cmp).map((p) => `<div class="card">${head(p)}`
    + byPath.get(p).map((i) => `<div class="issue"><span class="lvl ${i.level}">${i.level}</span>${esc(i.message)}`
      + `${canWrite() && i.message.includes('Adopt it') ? ' <a href="#/adopt">Adopt older folders</a>' : ''}</div>`).join('') + '</div>').join('');
  return `<h1>Check</h1>${summary}${blocks}`;
}

async function viewBrief() {
  const { markdown } = await run('meeting_brief');
  state.lastText = markdown;
  return `<h1>Lab meeting brief</h1>
    <div class="actions">${canWrite() ? '<button class="btn primary" data-act="brief-save">Save in the notebook</button>' : ''}
      <button class="btn" data-act="download-text" data-name="meeting-brief_${isoDate().replaceAll('-', '')}.md">Download</button>
      <button class="btn" data-act="copy-text">Copy</button>
<span class="hint">Every experiment flagged for lab meeting.</span></div>
    <div class="card note">${mdToHtml(markdown, { imgBase: 'Inventory', imgSrc: (rel) => 'eln-file:' + rel, linkHref: (x) => `#/note/${x}` })}</div>`;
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
      <div class="for-ids"><label for="x-ids">Experiment IDs</label><input type="text" id="x-ids" name="ids" value="${esc(q.get('ids') || '')}" placeholder="JSRe0002, JSRe0004"></div>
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
      <p>Ask for the experiment ID behind every claim.</p></div>
    <div class="table-wrap"><table><tr><th>You want</th><th>Say something like</th></tr>
    ${ASKS.map(([want, say]) => `<tr><td><b>${esc(want)}</b></td><td><i>${esc(say)}</i></td></tr>`).join('')}</table></div>`;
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
    <p><span class="path">${esc(state.store.label || '')}</span> ${state.kind === 'practice' ? '(practice notebook, not saved)' : ''}${state.readOnly ? '(view only)' : ''}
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
      const bytes = await state.store.readBytes(rel);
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
  $('#nav').innerHTML = state.store ? NAV.map(([h, t]) => `<a href="${h}"${h === '#/' + section ? ' aria-current="page"' : ''}>${t}</a>`).join('') : '';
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
        protocols: () => viewList('protocol', 'Protocols', [['id', 'ID'], ['title', 'Title'], ['version', 'Version'], ['status', 'Status']]),
        projects: () => viewList('project', 'Projects', [['id', 'ID'], ['title', 'Title'], ['lead', 'Lead'], ['status', 'Status']]),
        figures: () => viewFigures(),
        manuscripts: () => viewManuscripts(),
        trace: () => viewTrace(arg),
        note: () => viewNote(arg),
        edit: () => viewEdit(arg, q),
        new: () => viewNew(arg, q),
        check: () => viewCheck(),
        adopt: () => viewAdopt(),
        brief: () => viewBrief(),
        export: () => viewExport(q),
        ai: () => viewAi(),
        settings: () => viewSettings(),
        owner: () => viewOwner(),
      };
      html = await (views[section] || views[''])();
      title = (arg || (NAV.find(([h]) => h === '#/' + section) || [])[1] || TITLES[section] || 'Home') + ' · Lab notebook';
    }
  } catch (e) {
    fail(e);
    html = state.store ? '' : await viewConnect();
  }
  const tpl = document.createElement('template');
  const shown = state.flash || flash;
  tpl.innerHTML = shown + html;
  state.flash = '';
  if (state.store) await hydrateImages(tpl.content);
  main.replaceChildren(tpl.content);
  if (shown) window.scrollTo(0, 0); // a message is at the top: it must not be off screen
  state.dirty = false;
  document.title = title;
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
  + r.warnings.map((w) => msg('warn', esc(w))).join('');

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
    state.flash = msg('ok', `The notebook is set up for ${esc(who.researcher)} (${esc(who.initials)}).`)
      + (who.initials.length === 2 ? msg('warn', `${SHORT_INITIALS} They can be changed under <a href="#/settings">Settings</a> until the first record is made.`) : '');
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
    state.flash = msg('ok', `Adopted as <b>${esc(r.id)}</b>. The old folder is now in <span class="path">${esc(r.folder)}/2-data_raw/</span>. Write what the experiment was for, and correct the title or dates if they are wrong.`)
      + r.warnings.map((w) => msg('warn', esc(w))).join('');
    await go(`#/note/${r.id}`);
  },
  filter: (d) => go('#/experiments?' + new URLSearchParams(Object.entries(d).filter(([, v]) => v))),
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
  'new-protocol': async (d) => {
    const r = await run('create_protocol', d);
    state.flash = created(r, 'protocol');
    await go(`#/note/${r.id}`);
  },
  'new-project': async (d) => {
    const r = await run('create_project', d);
    state.flash = created(r, 'project');
    await go(`#/note/${r.id}`);
  },
  'new-figure': async (d) => {
    const { other, ...args } = d;
    const experiments = [...[].concat(d.experiments || []), ...String(other || '').split(',').map((x) => x.trim()).filter(Boolean)].join(', ');
    const r = await run('create_figure', { ...args, experiments });
    state.flash = created(r, 'figure') + msg('ok', 'Add each panel under Files, then say where it came from with Add a panel.');
    await go(`#/note/${r.id}`);
  },
  'new-manuscript': async (d) => {
    const r = await run('create_manuscript', d);
    state.flash = created(r, 'manuscript') + await numbered(r.id) + msg('ok', 'Add each draft of the text under Files, and each claim with Add a claim.');
    await go(`#/note/${r.id}`);
  },
  'new-submission': async (d, form) => {
    const id = form.dataset.id;
    const r = await run('add_submission', { id, journal: d.journal, date: d.date || '' });
    state.flash = msg('ok', `Recorded: sent to ${esc(r.journal)} on ${esc(r.date)}. Now add the files you sent, unchanged: under Files, choose “Submission ${esc(r.folder.split('/').pop())}”.`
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
    for (const [k, isList] of await headerFields(n)) {
      if (!(k in d)) continue;
      /* an ID typed in small letters, or a protocol without its P_, means the record of that name */
      const known = refs[k] ? new Map(state.vault.notes[refs[k]].map((x) => [x.id.toLowerCase(), x.id])) : new Map();
      const proper = (x) => known.get(x.toLowerCase()) || known.get('p_' + x.toLowerCase()) || x;
      const value = isList ? csvItems(d[k]).map(proper) : refs[k] ? proper(d[k]) : d[k];
      const before = isList ? n.getList(k) : n.get(k);
      if (JSON.stringify(value) === JSON.stringify(before)) continue;
      text = setHeaderField(text, k, value, n.path);
      /* the title is also the first line of the note */
      if (k === 'title' && before) text = text.replace(`\n# ${before}\n`, `\n# ${value}\n`);
    }
    if (text !== n.text) await run('update_note', { id, text, seen: form.dataset.seen || '' });
    state.flash = msg('ok', 'Saved.') + (n.kind === 'manuscript' ? await numbered(id) : '');
    await go(`#/note/${id}`);
  },
  'edit-section': async (d, form) => {
    const { id, section } = form.dataset;
    await run('write_section', { id, section, text: form.elements.text.value, mode: 'replace' });
    state.flash = msg('ok', `Saved ${esc(section)}.`);
    await go(`#/note/${id}`);
  },
  'add-panel': async (d, form) => {
    const { id } = form.dataset;
    const n = state.vault.get(id);
    const from = state.vault.notes.experiment.find((x) => x.id.toLowerCase() === (d.from || '').toLowerCase());
    const exp = from ? from.id : d.from || '';
    const cell = (x) => tableCell((x || '').trim());
    await run('write_section', { id, section: 'Panels', mode: 'append', text: `| ${cell(d.panel)} | ${cell(d.shows)} | ${cell(exp)} | ${cell(d.data)} | ${cell(d.made)} | ${d.file ? '`' + cell(d.file) + '`' : ''} |` });
    if (exp && !ciIn(exp, n.getList('experiments'))) await run('set_field', { id, field: 'experiments', value: [exp], mode: 'add' });
    state.flash = msg('ok', `Panel ${esc(d.panel)} added.`);
    await go(`#/note/${id}`);
  },
  'add-claim': async (d, form) => {
    const { id } = form.dataset;
    const cell = (x) => tableCell((x || '').trim());
    await run('write_section', { id, section: 'Claims', mode: 'append', text: `| ${cell(d.claim)} | ${cell(d.figure)} | ${cell(d.experiments)} |` });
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
    state.flash = msg('ok', `Added ${added.length} file${added.length !== 1 ? 's' : ''}:<br>` + added.map((p) => `<span class="path">${esc(p)}</span>`).join('<br>'));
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
    if (handle && await allowed(handle, true, readOnly ? 'read' : 'readwrite')) await openHandle(handle, 'folder', { readOnly });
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
  'open-child': async ({ name }) => {
    const { handle, kind, readOnly, children } = state.pending;
    state.parent = { handle, kind, children };   // the notebooks next to this one, for links into them
    await openHandle(await handle.getDirectoryHandle(name), kind, { readOnly });
  },
  'open-sibling': async ({ name, id }) => {
    const { handle, kind } = state.parent;
    await openHandle(await handle.getDirectoryHandle(name), kind, { readOnly: true, then: `#/note/${id}` });
  },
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
    const next = ciIn(MEETING_TAG, tags) ? tags.filter((t) => t.toLowerCase() !== MEETING_TAG) : [...tags, MEETING_TAG];
    await run('set_field', { id, field: 'tags', value: next });
    await render();
  },
  complete: async ({ id, force }) => {
    const r = await run('complete_experiment', { id, force: !!force });
    state.flash = msg('ok', `<b>${esc(id)}</b> is complete. A printable copy was saved: <a href="#" data-act="open-file" data-path="${esc(r.snapshot)}">open it</a> to print or save as PDF (for LabArchives). `
      + 'Verify files will show any file that changes from now on.') + r.warnings.map((w) => msg('warn', esc(w))).join('');
    await go(`#/note/${id}`);
  },
  verify: async ({ id }) => {
    const r = (await run('verify_files', { id })).results[0];
    if (r.ok) state.flash = msg('ok', `All ${r.files} files match the manifest written at completion.`);
    else {
      const lines = [...r.modified.map((p) => `modified ${p}`), ...r.missing.map((p) => `missing ${p}`), ...r.added.map((p) => `added ${p}`)];
      state.flash = msg('warn', `${r.error ? esc(r.error) : 'Changed since completion:'}<br>` + lines.map((l) => `<span class="path">${esc(l)}</span>`).join('<br>')
        + '<br>Changes after completion are allowed. Use Refresh snapshot &amp; manifest to record the current state.');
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
  'open-file': async ({ path }) => {
    const bytes = await state.store.readBytes(path);
    const type = guessMime(path) || 'application/octet-stream';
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
  if (!form) return;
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
  work(() => FORMS[which](formData(form), form), () => putBack(which, id, values));
});

main.addEventListener('click', (e) => {
  const el = e.target.closest('[data-act]');
  if (!el) return;
  e.preventDefault();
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

/* a tick box that adds its value to a text box, in the order the boxes are ticked (the figures of a manuscript) */
main.addEventListener('change', (e) => {
  const box = e.target.closest('input[data-list]');
  if (!box) return;
  const field = box.form.elements[box.dataset.list];
  const items = csvItems(field.value).filter((x) => x !== box.value);
  if (box.checked) items.push(box.value);
  field.value = items.join(', ');
});

/* typing in the editor and then closing or reloading the tab asks first */
main.addEventListener('input', (e) => {
  if (e.target.closest('form[data-form="edit"]')) state.dirty = true;
});
window.addEventListener('beforeunload', (e) => {
  if (state.dirty) e.preventDefault();
});

$('#theme-btn').addEventListener('click', () => {
  const cur = document.documentElement.getAttribute('data-theme') || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
  const next = cur === 'dark' ? 'light' : 'dark';
  document.documentElement.setAttribute('data-theme', next);
  try { localStorage.setItem('ai-eln-theme', next); } catch (e) { /* private mode */ }
});

window.addEventListener('hashchange', () => {
  if (state.drawn !== location.hash) work(render); // go() has already drawn the screen it navigated to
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
        state.kind = 'folder';
        state.readOnly = readOnly;
        await usePerson(state.store);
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
