/* Check: read every note and folder and list what does not follow the conventions.
   ERROR must be fixed; WARN is advice. Same rules and same wording as `eln.py validate`. */

import {
  KINDS, KIND_DIR, VAULT_DIRS, ID_FIELD, ID_PATTERN, REQUIRED, SHOULD, STATUS, DATE_FIELDS, REF_FIELDS,
  REQUIRED_SECTIONS, SUBFOLDERS, NAMED_SUBFOLDERS, EXEMPT_FILENAMES, SAMPLE_LETTERS, SAMPLE_TYPES,
  RE_EXP_FOLDER, RE_SAMPLE_ID, RE_FIG_FOLDER, RE_EXP_ID_IN_TEXT, RE_FIG_ID_IN_TEXT, FIGURE_SUBFOLDERS, MANUSCRIPT_SUBFOLDERS,
  RE_EXP_ID, RE_NEAR_EXP_ID, RE_AUTO_LABEL, PANEL_COLUMNS, ID_SHAPE,
} from './schema.js';
import { sections, sectionIsEmpty, ciIn, panelRows, figureExperiments } from './vault.js';
import { isLitter, folderFiles } from './closeout.js';
import { protocolCopies } from './protocols.js';
import { templateKeys } from './templates.js';
import { strip, pyRepr, validDate, basename, stem, cmp, cmpPath } from './text.js';
import { knownInitials, initialsOf, inAnotherNotebook, notebookProblems, notebookPerson, NOTEBOOK_FILE } from './create.js';
import { walkFiles } from '../store/base.js';

/* Names sync services give the second copy when a file changed in two places:
   Dropbox "name (Ana's conflicted copy 2026-11-12).md" and "name (Case Conflict).md";
   OneDrive "name-DESKTOP-AB12CD3.md" (the Windows computer name). The " (1)" pattern (OneDrive, and
   also browsers and Finder) is checked everywhere except 2-data_raw, where instruments use it too. */
const RE_SYNC_CONFLICT = /conflicted copy|\(case conflict\)|-(?:DESKTOP|LAPTOP)-[A-Z0-9]{6,8}(?=\.[^.]*$|$)/i;
const RE_NUMBERED_COPY = / \(\d+\)(?=\.[^.]*$|$)/;
/* folders whose files keep the names they came with, "Figure 1 (2).pdf" included */
const KEPT_AS_RECEIVED = new Set(['2-data_raw', '2-submissions', '3-reviews']);

/** Files a sync service made when the same file changed on two computers. */
export async function syncConflictFiles(store) {
  const out = [];
  for (const d of VAULT_DIRS) {
    for (const p of await walkFiles(store, d)) {
      const name = basename(p);
      if (RE_SYNC_CONFLICT.test(name) || (RE_NUMBERED_COPY.test(name) && !p.split('/').some((part) => KEPT_AS_RECEIVED.has(part)))) out.push(p);
    }
  }
  /* copies of notebook.md at the top of the folder */
  for (const e of (await store.list('')) || []) {
    if (e.kind === 'file' && e.name.toLowerCase().startsWith('notebook') && (RE_SYNC_CONFLICT.test(e.name) || RE_NUMBERED_COPY.test(e.name))) out.push(e.name);
  }
  return out.sort(cmpPath);
}

export function syncConflictAdvice(path) {
  const parts = path.split('/');
  if (parts.includes('Inventory')) return 'copy of a generated file, made by a sync service: delete it (the index is rebuilt from the notes)';
  if (parts.length === 1) {
    return 'copy of notebook.md made by a sync service: records were created on two computers before they synced. '
      + 'Check for two records with the same ID, then delete this copy';
  }
  return 'copy made by a sync service when the same file changed on two computers: open both, move anything you '
    + 'need into the original, then delete this copy. If they are two different records that got the same ID, '
    + 'keep both and ask for one to be renumbered';
}

/** -> [{ level: 'ERROR' | 'WARN', path, message }] */
export async function validateVault(store, vault) {
  const issues = [];
  const E = (path, message) => issues.push({ level: 'ERROR', path, message });
  const W = (path, message) => issues.push({ level: 'WARN', path, message });

  for (const [folder, message] of vault.folderIssues) E(folder, message);
  for (const [folder, message] of vault.folderAdvice) W(folder, message);
  for (const p of await syncConflictFiles(store)) {
    W(p, syncConflictAdvice(p));
  }
  for (const problem of await notebookProblems(store)) W(NOTEBOOK_FILE, problem);

  const knownKeys = {};
  for (const kind of KINDS) knownKeys[kind] = new Set([...(await templateKeys(store, kind)), 'type']);
  const seenIds = new Map();
  const known = await knownInitials(store);
  const owner = (await notebookPerson(store))[0];

  for (const note of vault.allNotes()) {
    const rel = note.path;
    const kind = note.kind;
    for (const p of note.problems) E(rel, p);
    if (!Object.keys(note.fields).length) continue;

    const typ = note.get('type');
    if (typ !== kind) E(rel, `type is ${pyRepr(typ)}, expected ${pyRepr(kind)}`);

    for (const key of REQUIRED[kind]) {
      if (!strip(note.get(key))) E(rel, `required field '${key}' is missing or empty`);
    }
    /* an adopted older folder has no protocol or project on record; that is not something to fix */
    const adopted = kind === 'experiment' && ciIn('adopted', note.getList('tags'));
    for (const key of SHOULD[kind]) {
      if (key in note.fields && !strip(note.get(key)) && !(adopted && ['project', 'protocols'].includes(key))) W(rel, `'${key}' is empty`);
    }
    for (const key of Object.keys(note.fields)) {
      if (!knownKeys[kind].has(key)) W(rel, `unknown header key '${key}' (not in templates/${kind}.md - typo?)`);
    }

    const nid = note.id;
    if (nid) {
      if (!ID_PATTERN[kind].test(nid)) E(rel, `${ID_FIELD[kind]} ${pyRepr(nid)} does not match the ${kind} ID pattern`);
      if (seenIds.has(nid)) E(rel, `duplicate ID ${nid} (also in ${seenIds.get(nid)})`);
      else seenIds.set(nid, rel);
      if (owner && initialsOf(nid) && initialsOf(nid) !== owner) {
        W(rel, `this notebook belongs to ${owner}, but ${nid} has the initials ${initialsOf(nid)}. A record of ${initialsOf(nid)} belongs in that person's notebook`);
      }
    }

    const status = note.get('status');
    if (status && !STATUS[kind].includes(status)) E(rel, `status ${pyRepr(status)} is not one of ${STATUS[kind].join(' | ')}`);
    for (const key of DATE_FIELDS[kind]) {
      const v = note.get(key);
      if (v && !validDate(v)) E(rel, `'${key}' must be YYYY-MM-DD (got ${pyRepr(v)})`);
    }

    for (const [key, targetKind] of Object.entries(REF_FIELDS[kind])) {
      for (const ref of note.getList(key)) {
        const target = vault.get(ref);
        if (target === null && inAnotherNotebook(ref, known)) continue;
        /* a protocol kept as a plain file is on record as the copy in the experiment's folder */
        if (target === null && targetKind === 'protocol' && (await protocolCopies(store, note, ref)).length) continue;
        if (target === null) W(rel, `'${key}' refers to ${ref}, which does not exist in ${KIND_DIR[targetKind]}/`);
        else if (target.kind !== targetKind) W(rel, `'${key}' refers to ${ref}, which is a ${target.kind}, not a ${targetKind}`);
      }
    }

    const secs = sections(note.body);
    for (const name of REQUIRED_SECTIONS[kind]) {
      if (!secs.has(name)) W(rel, `body is missing the '## ${name}' section`);
    }

    if (kind === 'experiment') await validateExperiment(store, note, secs, E, W);
    else if (kind === 'figure') await validateFigure(store, note, secs, E, W);
    else if (kind === 'manuscript') await validateManuscript(store, vault, note, secs, E, W);
    else if (kind === 'sample') {
      const m = nid ? RE_SAMPLE_ID.exec(nid) : null;
      const stype = note.get('sample_type');
      if (stype && !Object.hasOwn(SAMPLE_TYPES, stype)) E(rel, `sample_type ${pyRepr(stype)} is not one of ${Object.keys(SAMPLE_TYPES).join(', ')}`);
      else if (m && stype && SAMPLE_LETTERS[m[2]] !== stype) {
        E(rel, `ID letter '${m[2]}' means ${SAMPLE_LETTERS[m[2]]}, but sample_type is ${pyRepr(stype)}`);
      }
      if (nid && stem(note.path) !== nid) E(rel, `filename should be ${nid}.md`);
    } else if (nid && stem(note.path) !== nid) E(rel, `filename should be ${nid}.md`);
  }
  return issues;
}

async function validateExperiment(store, note, secs, E, W) {
  const rel = note.path;
  const folder = note.folder;
  const nid = note.id;
  if (folder !== null) {
    const name = basename(folder);
    const m = RE_EXP_FOLDER.exec(name);
    const folderId = m ? m[1] : null;
    if (folderId && nid && folderId !== nid) E(rel, `experiment_id ${nid} does not match folder ${name}`);
    const top = (await store.list(folder)) || [];
    const dirs = new Set(top.filter((e) => e.kind === 'dir').map((e) => e.name));
    const missing = SUBFOLDERS.filter((s) => !dirs.has(s));
    if (missing.length) E(folder, `missing subfolder(s): ${missing.join(', ')} (still syncing? If not, create the empty folders)`);
    const checkId = folderId || nid;
    if (checkId) {
      for (const sub of NAMED_SUBFOLDERS) {
        if (!dirs.has(sub)) continue;
        const entries = ((await store.list(`${folder}/${sub}`)) || []).sort((a, b) => cmp(a.name, b.name));
        for (const f of entries) {
          if (f.kind !== 'file' || f.name.startsWith('.') || f.name.startsWith('~$') || EXEMPT_FILENAMES.has(f.name.toLowerCase())) continue;
          if (!(f.name.startsWith(checkId + '_') || f.name.startsWith(checkId + '.'))) {
            W(`${folder}/${sub}/${f.name}`, `filename should start with ${checkId}_ (see CONVENTIONS.md section 3)`);
          }
        }
      }
    }
  }
  if (note.get('status') === 'complete') {
    if (!note.get('date_completed')) W(rel, 'status is complete but date_completed is empty');
    for (const name of ['Results', 'Interpretation']) {
      if (secs.has(name) && sectionIsEmpty(secs.get(name))) W(rel, `status is complete but the '## ${name}' section is empty`);
    }
  }
}

/** The files a File cell names, as [[subfolder, file name]]. A cell can name several, separated by commas or
    semicolons; a bare name is in 2-panels/; a path can be written with either slash. */
export function panelFiles(cell) {
  const out = [];
  for (const item of String(cell).split(/[,;]/)) {
    const parts = strip(strip(item).replace(/^`+|`+$/g, '')).replaceAll('\\', '/').split('/').filter(Boolean);
    if (parts.length) out.push([parts.slice(0, -1).find((x) => FIGURE_SUBFOLDERS.includes(x)) || '2-panels', parts[parts.length - 1]]);
  }
  return out;
}

/** 'X is not in 2-panels/' for each file a File cell names that is not there. Capital and small letters are
    not told apart, so the answer is the same on every computer. */
export async function missingPanelFiles(store, folder, cell) {
  const out = [];
  for (const [sub, name] of panelFiles(cell)) {
    const there = new Set(((await store.list(`${folder}/${sub}`)) || []).filter((f) => f.kind === 'file').map((f) => f.name.toLowerCase()));
    if (!there.has(name.toLowerCase())) out.push(`${name} is not in ${sub}/`);
  }
  return out;
}

/** Words written like an experiment ID that are not one ('jsre0002', 'JSRE0002', 'JSRe002'). */
export const nearIds = (text) => (String(text).match(RE_NEAR_EXP_ID) || []).filter((x) => !RE_EXP_ID.test(x));

async function validateFigure(store, note, secs, E, W) {
  const rel = note.path;
  const folder = note.folder;
  const nid = note.id;
  if (folder === null) return;
  const name = basename(folder);
  const m = RE_FIG_FOLDER.exec(name);
  const folderId = m ? m[1] : null;
  if (folderId && nid && folderId !== nid) E(rel, `figure_id ${nid} does not match folder ${name}`);
  const top = (await store.list(folder)) || [];
  const dirs = new Set(top.filter((e) => e.kind === 'dir').map((e) => e.name));
  const missing = FIGURE_SUBFOLDERS.filter((s) => !dirs.has(s));
  if (missing.length) E(folder, `missing subfolder(s): ${missing.join(', ')} (still syncing? If not, create the empty folders)`);
  const checkId = folderId || nid;
  const filesIn = async (sub) => (dirs.has(sub) ? ((await store.list(`${folder}/${sub}`)) || []).filter((f) => f.kind === 'file') : []);
  for (const sub of checkId ? FIGURE_SUBFOLDERS : []) {
    for (const f of (await filesIn(sub)).sort((a, b) => cmp(a.name, b.name))) {
      if (f.name.startsWith('.') || f.name.startsWith('~$') || EXEMPT_FILENAMES.has(f.name.toLowerCase())) continue;
      if (!(f.name.startsWith(checkId + '_') || f.name.startsWith(checkId + '.'))) {
        W(`${folder}/${sub}/${f.name}`, `filename should start with ${checkId}_ (see CONVENTIONS.md section 3)`);
      }
    }
  }
  /* the Panels table: every experiment it names is in the header, every file it names is in 2-panels/ */
  const listed = note.getList('experiments');
  const named = [];
  for (const cells of panelRows(secs.get('Panels') || '')) {
    if (!cells.some(Boolean)) continue;
    const panel = cells[0] || '?';
    for (const x of cells.join(' ').match(RE_EXP_ID_IN_TEXT) || []) {
      if (!listed.includes(x) && !named.includes(x)) named.push(x);
    }
    if (cells.length !== 6) {
      W(rel, `panel ${panel}: the row has ${cells.length} cells, not 6 (${PANEL_COLUMNS})`);
      continue;
    }
    for (const x of nearIds(cells[2])) W(rel, `panel ${panel}: ${pyRepr(x)} is not an experiment ID (${ID_SHAPE})`);
    for (const message of await missingPanelFiles(store, folder, cells[5])) W(rel, `panel ${panel}: ${message}`);
  }
  for (const x of named) W(rel, `the Panels table names ${x}, which is not in 'experiments' in the header`);
  const status = note.get('status');
  if (status === 'final' || status === 'published') {
    if (!note.get('date_final')) W(rel, `status is ${status} but date_final is empty`);
    const finished = (await filesIn('4-exports')).filter((f) => !EXEMPT_FILENAMES.has(f.name.toLowerCase()) && !isLitter(f.name));
    if (!finished.length) W(rel, `status is ${status} but 4-exports/ holds no finished figure`);
  }
}

export const figureLabel = (position, supplementary = false) => `Figure ${supplementary ? 'S' : ''}${position}`;

/** [[figure ID, the label its place in the lists gives it]]: figures first, then the supplementary ones. */
export const manuscriptFigures = (note) => [
  ...note.getList('figures').map((f, i) => [f, figureLabel(i + 1)]),
  ...note.getList('supplementary_figures').map((f, i) => [f, figureLabel(i + 1, true)]),
];

/** True when a folder holds at least one file that a person put there (at any depth). */
async function holdsFiles(store, folder) {
  return (await folderFiles(store, folder)).some((p) => !EXEMPT_FILENAMES.has(basename(p).toLowerCase()));
}

async function validateManuscript(store, vault, note, secs, E, W) {
  const rel = note.path;
  const folder = note.folder;
  const nid = note.id;
  if (folder === null) return;
  const name = basename(folder);
  if (nid && name !== nid) E(rel, `manuscript_id ${nid} does not match folder ${name}`);
  const top = (await store.list(folder)) || [];
  const dirs = new Set(top.filter((e) => e.kind === 'dir').map((e) => e.name));
  const missing = MANUSCRIPT_SUBFOLDERS.filter((s) => !dirs.has(s));
  if (missing.length) E(folder, `missing subfolder(s): ${missing.join(', ')} (still syncing? If not, create the empty folders)`);
  /* the drafts in 1-text/ are named with the manuscript ID; a submission keeps the names the journal got */
  const drafts = dirs.has('1-text') ? ((await store.list(`${folder}/1-text`)) || []).filter((f) => f.kind === 'file').sort((a, b) => cmp(a.name, b.name)) : [];
  for (const f of drafts) {
    if (f.name.startsWith('.') || f.name.startsWith('~$') || EXEMPT_FILENAMES.has(f.name.toLowerCase())) continue;
    if (!(f.name.startsWith(name + '_') || f.name.startsWith(name + '.'))) {
      W(`${folder}/1-text/${f.name}`, `filename should start with ${name}_ (see CONVENTIONS.md section 3)`);
    }
  }
  const listed = manuscriptFigures(note);
  const ids = listed.map(([f]) => f);
  const count = (x) => ids.filter((y) => y === x).length;
  for (const f of [...new Set(ids.filter((x) => count(x) > 1))].sort(cmp)) {
    W(rel, `${f} is listed more than once in 'figures' and 'supplementary_figures'`);
  }
  /* a figure in this notebook carries a label; it should say the place the figure has here */
  const others = vault.notes.manuscript.filter((m) => m !== note);
  for (const [f, label] of listed) {
    const fig = vault.get(f);
    if (fig === null || fig.kind !== 'figure' || count(f) > 1) continue;
    const elsewhere = others.some((m) => manuscriptFigures(m).some(([x]) => x === f));
    /* a label somebody wrote by hand ('Graphical abstract') is left alone */
    if (RE_AUTO_LABEL.test(fig.get('label')) && fig.get('label') !== label && !elsewhere) {
      W(rel, `${f} is ${label} here, but its label says ${pyRepr(fig.get('label'))} (Number figures sets the labels)`);
    }
  }
  /* the Claims table: a figure it names is in the lists; an experiment it names has a panel in one of those figures */
  panelRows(secs.get('Claims') || '').filter((c) => c.some(Boolean)).forEach((cells, i) => {
    const n = i + 1;
    if (cells.length !== 3) {
      W(rel, `claim ${n}: the row has ${cells.length} cells, not 3 (Claim, Figure and panel, Experiments)`);
      return;
    }
    for (const x of nearIds(cells[2])) W(rel, `claim ${n}: ${pyRepr(x)} is not an experiment ID (${ID_SHAPE})`);
    const figs = cells[1].match(RE_FIG_ID_IN_TEXT) || [];
    for (const f of figs) {
      if (!ids.includes(f)) W(rel, `claim ${n} names ${f}, which is not in 'figures' or 'supplementary_figures' in the header`);
    }
    const here = figs.map((f) => vault.get(f)).filter((x) => x !== null && x.kind === 'figure');
    if (figs.length && here.length === figs.length) {
      const behind = new Set(here.flatMap((fig) => figureExperiments(fig)));
      for (const x of cells[2].match(RE_EXP_ID_IN_TEXT) || []) {
        if (!behind.has(x)) W(rel, `claim ${n} cites ${x}, but ${figs.join(', ')} ${figs.length === 1 ? 'has' : 'have'} no panel from it`);
      }
    }
  });
  const status = note.get('status');
  /* a paper that was out before it was put on record has no submission here to complete */
  const before = ciIn('adopted', note.getList('tags'));
  if (['submitted', 'in-revision', 'accepted', 'published'].includes(status) && !before) {
    if (!note.get('date_submitted')) W(rel, `status is ${status} but date_submitted is empty`);
    if (!dirs.has('2-submissions') || !(await holdsFiles(store, `${folder}/2-submissions`))) W(rel, `status is ${status} but 2-submissions/ holds no files`);
  }
  if (['accepted', 'published'].includes(status) && !before && !note.get('date_accepted')) W(rel, `status is ${status} but date_accepted is empty`);
  if (status === 'published' && !note.get('doi')) W(rel, 'status is published but doi is empty');
}

const plural = (n, word) => `${n} ${word}${n !== 1 ? 's' : ''}`;

export function countIssues(vault, issues) {
  const errors = issues.filter((i) => i.level === 'ERROR').length;
  const warnings = issues.length - errors;
  const counts = KINDS.map((k) => plural(vault.notes[k].length, k)).join(', ');
  return { errors, warnings, counts };
}

/** The same text `eln.py validate` prints. -> { text, ok } */
export function formatIssues(vault, issues, strict = false) {
  const byPath = new Map();
  for (const i of issues) {
    if (!byPath.has(i.path)) byPath.set(i.path, []);
    byPath.get(i.path).push(i);
  }
  const lines = [];
  for (const path of [...byPath.keys()].sort(cmp)) {
    lines.push(path);
    for (const i of byPath.get(path)) lines.push(`  ${i.level.padEnd(5)}  ${i.message}`);
  }
  const { errors, warnings, counts } = countIssues(vault, issues);
  lines.push(`Checked ${counts}: ${plural(errors, 'error')}, ${plural(warnings, 'warning')}`
    + (strict && warnings ? ' (strict: warnings count as errors)' : ''));
  return { text: lines.join('\n') + '\n', ok: !(errors || (strict && warnings)) };
}
