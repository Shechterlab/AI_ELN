/* Contents.html and Inventory/*.csv: lists of every note, generated from the notes. Contents.html stands at the top of
   the notebook and links to every folder and note; the tables open in Excel.
   The notes are the record; these files can always be rebuilt from them. */

import { sortedById, sections, loadVault } from './vault.js';
import { dirname, esc, cmp, decodeText } from './text.js';
import { writeText, writeTextIfChanged, exists, isFile, readText, SubStore } from '../store/base.js';
import { notebookPerson, notebooksInside, holdsNotebooks } from './create.js';

export const INDEX_COLUMNS = {
  experiments: ['experiment_id', 'title', 'researcher', 'project', 'experiment_type', 'protocols',
    'samples', 'notebook_reference', 'date_started', 'date_completed', 'status', 'tags', 'folder'],
  samples: ['sample_id', 'sample_type', 'title', 'source', 'storage_location', 'date_created', 'status', 'used_in_experiments'],
  protocols: ['protocol_id', 'title', 'version', 'status', 'used_in_experiments'],
  projects: ['project_id', 'title', 'lead', 'status', 'date_started', 'experiments'],
  figures: ['figure_id', 'title', 'label', 'researcher', 'project', 'experiments', 'target', 'tools',
    'date_started', 'date_final', 'status', 'tags', 'folder'],
  manuscripts: ['manuscript_id', 'title', 'lead_author', 'authors', 'project', 'journal', 'figures',
    'supplementary_figures', 'status', 'date_started', 'date_submitted', 'date_accepted', 'doi', 'tags', 'folder'],
  papers: ['paper_id', 'title', 'authors', 'journal', 'year', 'doi', 'pmid', 'pmcid', 'file', 'date_added', 'tags'],
};

const join = (items) => items.join(';');

export function buildIndex(vault) {
  const exps = sortedById(vault.notes.experiment);
  const usedBy = new Map();
  for (const e of exps) {
    for (const key of ['protocols', 'samples', 'project']) {
      for (const ref of e.getList(key)) {
        if (!usedBy.has(ref)) usedBy.set(ref, []);
        usedBy.get(ref).push(e.id);
      }
    }
  }
  const used = (id) => join(usedBy.get(id) || []);
  return {
    experiments: exps.map((e) => ({
      experiment_id: e.id, title: e.get('title'), researcher: e.get('researcher'),
      project: join(e.getList('project')), experiment_type: join(e.getList('experiment_type')),
      protocols: join(e.getList('protocols')), samples: join(e.getList('samples')),
      notebook_reference: e.get('notebook_reference'), date_started: e.get('date_started'),
      date_completed: e.get('date_completed'), status: e.get('status'), tags: join(e.getList('tags')),
      folder: e.folder || dirname(e.path),
    })),
    samples: sortedById(vault.notes.sample).map((s) => ({
      sample_id: s.id, sample_type: s.get('sample_type'), title: s.get('title'), source: s.get('source'),
      storage_location: s.get('storage_location'), date_created: s.get('date_created'), status: s.get('status'),
      used_in_experiments: used(s.id),
    })),
    protocols: sortedById(vault.notes.protocol).map((p) => ({
      protocol_id: p.id, title: p.get('title'), version: p.get('version'), status: p.get('status'),
      used_in_experiments: used(p.id),
    })),
    projects: sortedById(vault.notes.project).map((p) => ({
      project_id: p.id, title: p.get('title'), lead: p.get('lead'), status: p.get('status'),
      date_started: p.get('date_started'), experiments: used(p.id),
    })),
    figures: sortedById(vault.notes.figure).map((f) => ({
      figure_id: f.id, title: f.get('title'), label: f.get('label'), researcher: f.get('researcher'),
      project: join(f.getList('project')), experiments: join(f.getList('experiments')),
      target: f.get('target'), tools: join(f.getList('tools')), date_started: f.get('date_started'),
      date_final: f.get('date_final'), status: f.get('status'), tags: join(f.getList('tags')),
      folder: f.folder || dirname(f.path),
    })),
    manuscripts: sortedById(vault.notes.manuscript).map((m) => ({
      manuscript_id: m.id, title: m.get('title'), lead_author: m.get('lead_author'),
      authors: join(m.getList('authors')), project: join(m.getList('project')), journal: m.get('journal'),
      figures: join(m.getList('figures')), supplementary_figures: join(m.getList('supplementary_figures')),
      status: m.get('status'), date_started: m.get('date_started'), date_submitted: m.get('date_submitted'),
      date_accepted: m.get('date_accepted'), doi: m.get('doi'), tags: join(m.getList('tags')),
      folder: m.folder || dirname(m.path),
    })),
    papers: sortedById(vault.notes.paper).map((p) => ({
      ...Object.fromEntries(INDEX_COLUMNS.papers.map((k) => [k, p.get(k)])), paper_id: p.id, authors: join(p.getList('authors')), tags: join(p.getList('tags')),
    })),
  };
}

/** One CSV field, quoted only when it has to be (the csv module's QUOTE_MINIMAL). */
const csvField = (v) => (/[",\r\n]/.test(v) ? '"' + v.replaceAll('"', '""') + '"' : v);

export function toCsv(columns, rows) {
  return [columns, ...rows.map((r) => columns.map((c) => r[c] ?? ''))].map((r) => r.map(csvField).join(',') + '\n').join('');
}

export const CONTENTS_FILE = 'Contents.html';
const CONTENTS_STYLE = `
  :root { color-scheme: light dark }
  body { font: 15px/1.5 system-ui, sans-serif; max-width: 1200px; margin: 32px auto; padding: 0 20px }
  h1 { font-size: 26px; margin: 0 0 4px } h2 { font-size: 18px; margin: 32px 0 6px }
  p { margin: 0 0 12px } .soft { opacity: .7 }
  .wide { overflow-x: auto } table { border-collapse: collapse; width: 100% }
  th, td { text-align: left; vertical-align: top; padding: 6px 14px 6px 0; border-bottom: 1px solid rgba(128, 128, 128, .3) }
  th { font-weight: 600; font-size: 13px } td.n { white-space: nowrap }
`;

/** A path in the notebook as a link that works from the top of it. */
const link = (path) => path.split('/').map(encodeURIComponent).join('/');

/** The first paragraph of a section, in one line: what the list of contents says an experiment showed. */
export function firstWords(text, limit = 180) {
  const trim = (s, chars) => { let a = 0, b = s.length; while (a < b && chars.includes(s[a])) a += 1; while (b > a && chars.includes(s[b - 1])) b -= 1; return s.slice(a, b); };
  for (const block of (text || '').replace(/<!--[\s\S]*?-->/g, '').split(/\n[ \t]*\n/)) {
    const lines = block.split('\n').filter((x) => trim(x, ' \t') && !/^[ \t]*(\||#|!\[|```|[-*] \[[ xX]?\])/.test(x));
    const said = trim(lines.join('\n'), ' \t\n').split(/[ \t\n]+/).join(' ').replace(/^([-*]|[0-9]+\.)[ \t]+/, '').replace(/\*\*|`/g, '');
    if (!said || said.startsWith('Not written')) continue;
    const all = Array.from(said);
    if (all.length <= limit) return said;
    const cut = all.slice(0, limit).join('');
    return `${(cut.includes(' ') ? cut.slice(0, cut.lastIndexOf(' ')) : cut).replace(/[.,;:]+$/, '')}\u2026`;
  }
  return '';
}

/* The tables of a contents page and their columns, in order. The lab-wide page reads them back from each notebook's own. */
export const CONTENTS_TABLES = {
  Experiments: ['ID', 'Title', 'What it showed', 'Project', 'Started', 'Status'],
  Projects: ['ID', 'Title', 'Lead', 'Status'],
  Figures: ['ID', 'Title', 'Label', 'Experiments', 'Status'],
  Manuscripts: ['ID', 'Title', 'Journal', 'Status'],
  Protocols: ['ID', 'Title', 'Version', 'Status'],
  Samples: ['ID', 'Title', 'Type', 'Where it is', 'Status'],
  Papers: ['ID', 'Title', 'Journal', 'Year'],
};
const N = ' class="n"';
const headRow = (heads) => `<tr>${heads.map((h) => `<th>${h}</th>`).join('')}</tr>`;
const contentsTable = (title, heads, rows) => (rows.length ? [`<h2>${title} <span class="soft">${rows.length}</span></h2>`, '<div class="wide"><table>',
  headRow(heads), ...rows, '</table></div>'] : []);
const contentsPage = (title, intro, body, outro, head = []) => ['<!doctype html>', '<html lang="en">', '<head>', '<meta charset="utf-8">',
  '<meta name="viewport" content="width=device-width, initial-scale=1">', ...head, `<title>${esc(title)}</title>`,
  `<style>${CONTENTS_STYLE}</style>`, '</head>', '<body>', `<h1>${esc(title)}</h1>`, `<p>${intro}</p>`, ...body,
  `<p class="soft" style="margin-top:32px">${outro}</p>`, '</body>', '</html>', ''].join('\n');

/** Contents.html: every record with links to its folder and its note. It needs no program but a browser. */
export function contentsHtml(vault, owner = '') {
  const a = (path, text) => `<a href="${esc(link(path))}">${esc(text)}</a>`;
  const shown = (e) => { const secs = sections(e.body); return ['Interpretation', 'Results', 'Decision'].map((k) => firstWords(secs.get(k) || '')).find(Boolean) || ''; };
  const row = (n, fields, titleLink = true) => `<tr><td${N}>${a(n.folder || n.path, n.id)}</td><td>${titleLink ? a(n.path, n.get('title')) : esc(n.get('title'))}</td>`
    + `${fields.map(([v, c]) => `<td${c}>${esc(v)}</td>`).join('')}</tr>`;
  const of = (kind) => sortedById(vault.notes[kind]);
  const rows = {
    Experiments: of('experiment').reverse().map((e) => row(e, [[shown(e), ''], [e.get('project'), ''], [e.get('date_started'), N], [e.get('status'), N]])),
    Projects: of('project').map((p) => row(p, [[p.get('lead'), ''], [p.get('status'), N]], false)),
    Figures: of('figure').map((f) => row(f, [[f.get('label'), N], [f.get('experiments'), ''], [f.get('status'), N]])),
    Manuscripts: of('manuscript').map((m) => row(m, [[m.get('journal'), ''], [m.get('status'), N]])),
    Protocols: of('protocol').map((p) => row(p, [[p.get('version'), N], [p.get('status'), N]], false)),
    Samples: of('sample').map((s) => row(s, [[s.get('sample_type'), N], [s.get('storage_location'), ''], [s.get('status'), N]], false)),
    Papers: of('paper').map((p) => row(p, [[p.get('journal'), ''], [p.get('year'), N]], false)),
  };
  return contentsPage(owner ? `${owner}'s notebook` : 'Lab notebook',
    'An ID opens the folder or file. A title opens the note. <a href="notebook.md">notebook.md</a> explains the folders.',
    Object.entries(CONTENTS_TABLES).flatMap(([name, heads]) => contentsTable(name, heads, rows[name])),
    'This list is made from the notes each time a record is saved. The folders are the record: if something is missing here, look there.');
}

/* ---- the contents page of a folder that holds several people's notebooks ---- */

const LAB_MARK = '<meta name="generator" content="AI_ELN, a folder of notebooks">';
const RE_CONTENTS_ROW = /^<tr>(?:<td(?: class="n")?>(?:<a href="(?!\/)[^"<>:]+">[^<>]*<\/a>|[^<>]*)<\/td>)+<\/tr>$/;
const RE_CONTENTS_CELL = /<td( class="n")?>(?:<a href="([^"]+)">)?([^<>]*)/g;
const RE_CONTENTS_HEAD = /^<h2>([A-Za-z]+) <span class="soft">([0-9]+)<\/span><\/h2>$/;

/** The rows of a notebook's Contents.html, as { table: [[[class, link, text], ...], ...] } with the text as it is
    written there; null when it is not exactly what contentsHtml() writes (cut short, edited, another version). */
export function readContents(text) {
  const lines = text.split('\n');
  if (!lines.includes('</html>')) return null;
  const out = {};
  for (const [i, line] of lines.entries()) {
    const m = RE_CONTENTS_HEAD.exec(line);
    if (!m) {
      if (line.startsWith('<h2')) return null;
      continue;
    }
    const end = i + 3 + Number(m[2]);
    const heads = Object.hasOwn(CONTENTS_TABLES, m[1]) ? CONTENTS_TABLES[m[1]] : null;
    if (!heads || end >= lines.length || lines[end] !== '</table></div>' || lines[i + 2] !== headRow(heads)) return null;
    out[m[1]] = [];
    for (const x of lines.slice(i + 3, end)) {
      const cells = RE_CONTENTS_ROW.test(x) ? [...x.matchAll(RE_CONTENTS_CELL)].map((c) => [c[1] || '', c[2] || '', c[3]]) : [];
      if (cells.length !== heads.length) return null;
      out[m[1]].push(cells);
    }
  }
  return out;
}

/** The notebooks in a folder and what each holds: [{ folder, owner, listed, rows }]. Read from their own Contents.html,
    which is one file per person; a notebook that has none, or one that cannot be read, is read note by note. */
export async function labContents(store) {
  const out = [];
  for (const name of await notebooksInside(store)) {
    const book = new SubStore(store, name);
    let rows = null;
    try {
      if (await isFile(book, CONTENTS_FILE)) rows = readContents(decodeText(await book.readBytes(CONTENTS_FILE), true));
    } catch (e) { /* not readable: the notes are */ }
    const owner = (await notebookPerson(book))[1];
    out.push({ folder: name, owner: owner || name, listed: rows !== null, rows: rows || readContents(contentsHtml(await loadVault(book), owner)) || {} });
  }
  return out;
}

/** Contents.html for a folder of notebooks: everyone's records, each with the person whose notebook it is in. */
export function labContentsHtml(books) {
  const td = (cls, text) => `<td${cls}>${text}</td>`;
  const person = (b) => `<a href="${esc(link(b.folder))}/${b.listed ? CONTENTS_FILE : ''}">${esc(b.owner)}</a>`;
  const moved = (b, [cls, to, text]) => td(cls, to ? `<a href="${esc(link(b.folder))}/${to}">${text}</a>` : text);
  const started = CONTENTS_TABLES.Experiments.indexOf('Started');
  const body = contentsTable('Notebooks', ['Name', 'Folder', 'Experiments', 'Latest'], books.map((b) => {
    const dates = (b.rows.Experiments || []).map((r) => r[started][2]).sort(cmp);
    return `<tr>${td(N, person(b))}${td('', esc(b.folder))}${td(N, String(dates.length))}${td(N, dates.pop() || '')}</tr>`;
  }));
  for (const [name, heads] of Object.entries(CONTENTS_TABLES)) {
    const rows = books.flatMap((b) => (b.rows[name] || []).map((r) => [r, b]));
    /* experiments with the newest first, the rest by ID */
    if (name === 'Experiments') rows.sort((x, y) => cmp(y[0][started][2], x[0][started][2]));
    else rows.sort((x, y) => cmp(x[0][0][2], y[0][0][2]));
    body.push(...contentsTable(name, [...heads.slice(0, 2), 'Notebook', ...heads.slice(2)],
      rows.map(([r, b]) => `<tr>${[...r.slice(0, 2).map((c) => moved(b, c)), td(N, person(b)), ...r.slice(2).map((c) => moved(b, c))].join('')}</tr>`)));
  }
  return contentsPage('Lab notebooks', "A name opens that person's own list. An ID opens the folder or file. A title opens the note.", body,
    'This list is put together from the Contents.html of each notebook in this folder. The folders are the record: '
    + 'if something is missing here, look there.', [LAB_MARK]);
}

/** Bring the lab-wide Contents.html of a folder of notebooks up to date. true: written; false: it was up to date;
    null: there is none (and `create` was not asked for), or the file with that name is somebody else's. */
export async function writeLabContents(store, { create = false, books = null } = {}) {
  const old = await isFile(store, CONTENTS_FILE) ? await readText(store, CONTENTS_FILE) : null;
  if ((old === null && !create) || (old !== null && !old.includes(LAB_MARK)) || !(await holdsNotebooks(store))) return null;
  const text = labContentsHtml(books || await labContents(store));
  if (text === old) return false;
  await writeText(store, CONTENTS_FILE, text);
  return true;
}

/** Rewrite Contents.html and Inventory/*.csv. A file is written only when its content changed.
    -> [{ path, rows, written }] */
export async function writeIndex(store, vault) {
  await store.mkdir('Inventory');
  const rows = buildIndex(vault);
  const out = [];
  for (const [name, columns] of Object.entries(INDEX_COLUMNS)) {
    const path = `Inventory/${name}.csv`;
    if (!rows[name].length && !(await exists(store, path))) continue; // no empty table for a kind of record this notebook does not have
    const written = await writeTextIfChanged(store, path, toCsv(columns, rows[name]));
    out.push({ path, rows: rows[name].length, written });
  }
  const total = Object.values(rows).reduce((sum, r) => sum + r.length, 0);
  if (total || await exists(store, CONTENTS_FILE)) {
    out.push({ path: CONTENTS_FILE, rows: total, written: await writeTextIfChanged(store, CONTENTS_FILE, contentsHtml(vault, (await notebookPerson(store))[1])) });
  }
  /* the list of everyone's records, where the folder above has one; a save never fails because of it */
  if (store.above) await writeLabContents(store.above).catch(() => null);
  return out;
}

export function formatIndexResult(result) {
  return result.map((r) => `${r.written ? 'Wrote' : 'Up to date'} ${r.path} (${r.rows} row${r.rows !== 1 ? 's' : ''})\n`).join('');
}
