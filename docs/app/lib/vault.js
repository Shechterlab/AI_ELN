/* Reading the notebook: every note, parsed, plus what is wrong with the folder layout. */

import { KINDS, KIND_DIR, ID_FIELD, FOLDER_KINDS, RE_MS_ID, RE_EXP_ID_IN_TEXT, SAMPLE_LETTERS, ElnError } from './schema.js';
import { parseFrontMatter, csvItems } from './frontmatter.js';
import { cmp, cmpPath, basename, stem, decodeText, splitlines, lfLines, strip, lstrip } from './text.js';

export class Note {
  constructor(kind, path, folder = null) {
    this.kind = kind;
    this.path = path; // relative to the notebook folder
    this.folder = folder; // the experiment folder, for experiments
    this.fields = Object.create(null);
    this.body = '';
    this.text = '';
    this.problems = [];
  }

  get id() {
    const v = this.fields[ID_FIELD[this.kind]];
    return typeof v === 'string' ? v : '';
  }

  /** A field as text; a list is joined with ', '. */
  get(key, fallback = '') {
    const v = key in this.fields ? this.fields[key] : fallback;
    if (Array.isArray(v)) return v.join(', ');
    return typeof v === 'string' ? v : fallback;
  }

  /** A field as a list. */
  getList(key) {
    const v = key in this.fields ? this.fields[key] : [];
    if (Array.isArray(v)) return v.map(String);
    return typeof v === 'string' ? csvItems(v) : []; // 'figures: A, B' written without brackets is still two
  }

  /** Plain data, for JSON. */
  toJSON() {
    return { kind: this.kind, id: this.id, path: this.path, folder: this.folder, fields: { ...this.fields } };
  }
}

export class Vault {
  constructor() {
    this.notes = Object.fromEntries(KINDS.map((k) => [k, []]));
    this.byId = new Map();
    this.folderIssues = []; // [path, message], reported as errors
    this.folderAdvice = []; // [path, message], reported as warnings
  }

  allNotes() {
    return KINDS.flatMap((k) => this.notes[k]);
  }

  get(id) {
    return this.byId.get(id) || null;
  }
}

export function isNoteName(name) {
  return name.endsWith('.md') && name.length > 3 && !/^[._~]/.test(name) && name.toLowerCase() !== 'readme.md';
}

export async function readNote(store, kind, path, folder = null) {
  const note = new Note(kind, path, folder);
  let bytes;
  try {
    bytes = await store.readBytes(path);
  } catch (e) {
    note.problems.push(`cannot read: ${e.message}`);
    return note;
  }
  try {
    note.text = decodeText(bytes, true);
  } catch (e) {
    note.text = decodeText(bytes, false);
    note.problems.push('file is not UTF-8 text');
    return note;
  }
  const parsed = parseFrontMatter(note.text);
  note.fields = parsed.fields;
  note.body = parsed.body;
  note.problems.push(...parsed.problems);
  return note;
}

/** The notes in a 1-notes folder whose header says they are of this kind (a protocol copy is not). -> [names] */
export async function notesOfKind(store, notesDir, kind) {
  const names = ((await store.list(notesDir)) || []).filter((e) => e.kind === 'file' && isNoteName(e.name)).map((e) => e.name).sort(cmp);
  const out = [];
  for (const name of names) {
    const note = await readNote(store, kind, `${notesDir}/${name}`);
    if (note.fields.type === kind) out.push(name);
  }
  return out;
}

const RE_SAMPLE_NAME = new RegExp(`^([A-Z]{2,4}[${Object.keys(SAMPLE_LETTERS).join('')}]\\d{4})(?:[_ -].*)?$`);
const GROUP_DEPTH = 4; // how deep records may be sorted into folders of someone's own, such as Experiments/2025/

/* Names sync services give the second copy when a file changed in two places:
   Dropbox "name (Ana's conflicted copy 2026-11-12).md" and "name (Case Conflict).md";
   OneDrive "name-DESKTOP-AB12CD3.md" (the Windows computer name). The " (1)" pattern (OneDrive, and
   also browsers and Finder) is checked everywhere except 2-data_raw, where instruments use it too. */
export const RE_SYNC_CONFLICT = /conflicted copy|\(case conflict\)|-(?:DESKTOP|LAPTOP)-[A-Z0-9]{6,8}(?=\.[^.]*$|$)/i;
export const RE_NUMBERED_COPY = / \(\d+\)(?=\.[^.]*$|$)/;
/** A second copy of a note is never read in place of the note. */
export const isSyncedCopy = (name) => RE_SYNC_CONFLICT.test(name) || RE_NUMBERED_COPY.test(name);

const foldersIn = async (store, dir) => ((await store.list(dir)) || []).filter((e) => e.kind === 'dir' && !e.link && !e.name.startsWith('.')).map((e) => e.name).sort(cmp);

/** True for a folder that records were sorted into: folders with an ID in their name are inside it, and no 1-notes. */
export async function holdsRecords(store, folder, pattern, depth = 1) {
  if (depth >= GROUP_DEPTH) return false;
  const inside = await foldersIn(store, folder);
  if (inside.includes('1-notes')) return false;
  for (const name of inside) if (pattern.test(name) || await holdsRecords(store, `${folder}/${name}`, pattern, depth + 1)) return true;
  return false;
}

/** Every folder in Experiments/ or Figures/, with the ID its name starts with, or null: [{ path, id }]. Records may be
    sorted into folders of one's own (Experiments/2025/): a folder that holds records and is none itself is looked into. */
export async function recordFolders(store, kind) {
  const pattern = FOLDER_KINDS[kind];
  const out = [];
  async function visit(parent, depth) {
    for (const name of await foldersIn(store, parent)) {
      const path = `${parent}/${name}`;
      const m = pattern.exec(name);
      if (!m && await holdsRecords(store, path, pattern, depth)) await visit(path, depth + 1);
      else out.push({ path, id: m ? m[1] : null });
    }
  }
  await visit(KIND_DIR[kind], 1);
  return out;
}

/** The notes of samples, protocols, projects or papers, also those sorted into folders of one's own. -> [paths] */
export async function noteFiles(store, kind) {
  const out = [];
  async function visit(folder, depth) {
    for (const e of (await store.list(folder)) || []) {
      const path = `${folder}/${e.name}`;
      if (e.kind === 'file' && isNoteName(e.name) && !isSyncedCopy(e.name)) {
        /* a protocol in a subfolder may be a plain text file; it is a record when its header says so */
        if (depth === 1 || kind !== 'protocol' || (await readNote(store, kind, path)).fields.type === kind) out.push(path);
      } else if (e.kind === 'dir' && !e.link && !e.name.startsWith('.') && depth < GROUP_DEPTH && !(kind === 'paper' && depth === 1 && e.name === 'full-text')) await visit(path, depth + 1);
    }
  }
  await visit(KIND_DIR[kind], 1);
  return out.sort(cmpPath);
}

/** The ID a note's file name carries: 'RKMa0002_anti-H4K20me1.md' -> 'RKMa0002'. Only a sample has words after it. */
export function idInName(path, kind) {
  const m = kind === 'sample' ? RE_SAMPLE_NAME.exec(stem(path)) : null;
  return m ? m[1] : stem(path);
}

/** The note of a sample, protocol, project or paper, wherever it is in the folder of its kind; null when there is none. */
export async function recordPath(store, kind, id) {
  const hits = (await noteFiles(store, kind)).filter((p) => idInName(p, kind) === id);
  return hits.find((p) => stem(p) === id) || hits[0] || null;
}

/** True when the folder (experiment, figure, manuscript) or the file (the rest) is named with the note's own ID. */
function nameSaysId(note) {
  const pattern = FOLDER_KINDS[note.kind];
  if (pattern && note.folder !== null) {
    const m = pattern.exec(basename(note.folder));
    return Boolean(m) && m[1] === note.id;
  }
  return note.folder !== null || idInName(note.path, note.kind) === note.id;
}

export async function loadVault(store) {
  const vault = new Vault();
  const pending = [];
  for (const kind of Object.keys(FOLDER_KINDS)) {
    const unnamed = 'folder name does not match {ID}_{slug}' + (kind === 'experiment'
      ? ' (an older folder? Adopt it: the tool gives it an ID and moves its files in)'
      : ', so it is not a figure record (New figure makes one; older work can stay, or be moved out)');
    for (const { path: folder, id: folderId } of await recordFolders(store, kind)) {
      const notesDir = `${folder}/1-notes`;
      const listing = await store.list(notesDir);
      let noteName = folderId ? `${folderId}.md` : null;
      const missing = noteName === null || !listing || !listing.some((e) => e.name === noteName);
      /* fall back to a note of this kind in 1-notes (not a protocol copy), so its problems are still reported */
      const candidates = missing ? await notesOfKind(store, notesDir, kind) : [];
      if (!folderId) {
        if (candidates.length) {
          const held = (await readNote(store, kind, `${notesDir}/${candidates[0]}`, folder)).id || candidates[0].slice(0, -3);
          vault.folderIssues.push([folder, `this is the folder of ${held}, renamed by hand: give it back a name that starts with ${held}_`]);
        } else {
          /* an older folder in Experiments/ is to be adopted; one in Figures/ may be older work left where it was */
          (kind === 'experiment' ? vault.folderIssues : vault.folderAdvice).push([folder, unnamed]);
        }
      }
      if (missing) {
        if (noteName !== null && !candidates.length) {
          vault.folderIssues.push([folder, `no note at 1-notes/${folderId}.md (if this folder was just made on another computer, wait for the sync to finish and check again)`]);
          continue;
        }
        if (!candidates.length) continue;
        noteName = candidates[0];
        if (folderId) vault.folderIssues.push([folder, `note should be named 1-notes/${folderId}.md, found ${noteName}`]);
      }
      pending.push([kind, readNote(store, kind, `${notesDir}/${noteName}`, folder)]);
    }
  }
  for (const kind of ['protocol', 'sample', 'project', 'paper']) {
    for (const path of await noteFiles(store, kind)) pending.push([kind, readNote(store, kind, path)]);
  }
  const top = KIND_DIR.manuscript;
  const folders = ((await store.list(top)) || []).filter((e) => e.kind === 'dir' && !e.name.startsWith('.')).map((e) => e.name).sort(cmp);
  for (const name of folders) {
    const folder = `${top}/${name}`;
    if (!RE_MS_ID.test(name)) {
      vault.folderAdvice.push([folder, 'folder name is not a manuscript ID (M_Name), so it is not a manuscript '
        + 'record (New manuscript makes one; older work can stay, or be moved out)']);
      continue;
    }
    const listing = (await store.list(folder)) || [];
    if (!listing.some((e) => e.kind === 'file' && e.name === `${name}.md`)) {
      vault.folderIssues.push([folder, `no note at ${name}.md (if this folder was just made on another computer, wait for the sync to finish and check again)`]);
      continue;
    }
    pending.push(['manuscript', readNote(store, 'manuscript', `${folder}/${name}.md`, folder)]);
  }
  for (const [kind, promise] of pending) vault.notes[kind].push(await promise);
  /* of two notes with one ID, the one whose folder or file has that ID in its name is the record */
  for (const named of [true, false]) {
    for (const note of vault.allNotes()) {
      if (note.id && !vault.byId.has(note.id) && (!named || nameSaysId(note))) vault.byId.set(note.id, note);
    }
  }
  return vault;
}

/** The rows of the table under '## Panels', as lists of cells, without the heading row and the rule. */
export function panelRows(section) {
  const rows = [];
  for (const raw of splitlines(String(section || '').replace(/<!--[\s\S]*?-->/g, ''))) {
    const line = strip(raw);
    if (!line.startsWith('|')) continue;
    const cells = line.replaceAll('\\|', '\x00').replace(/^\|+|\|+$/g, '').split('|').map((c) => strip(c).replaceAll('\x00', '|'));
    if (cells.some(Boolean) && cells.filter(Boolean).every((c) => /^:?-+:?$/.test(c))) continue;
    rows.push(cells);
  }
  return rows.slice(1);
}

/** Every experiment a figure rests on: its header list, then any other its Panels table names. */
export function figureExperiments(fig) {
  const out = fig.getList('experiments');
  for (const cells of panelRows(sections(fig.body).get('Panels') || '')) {
    for (const x of cells.join(' ').match(RE_EXP_ID_IN_TEXT) || []) if (!out.includes(x)) out.push(x);
  }
  return out;
}

/** Map of '## ' section title -> text, in order. Two sections with one title are read as one. */
export function sections(body) {
  const out = new Map();
  let current = null;
  let buf = [];
  const keep = () => { if (current !== null) out.set(current, [out.get(current) || '', strip(buf.join('\n'))].filter(Boolean).join('\n\n')); };
  for (const line of splitlines(body)) {
    if (line.startsWith('## ')) {
      keep();
      current = strip(line.slice(3));
      buf = [];
    } else if (current !== null) buf.push(line);
  }
  keep();
  return out;
}

/** Replace or extend the text under one '## ' heading. -> the new note text */
export function writeSection(text, section, content, mode = 'replace') {
  const lines = lfLines(text);
  const wanted = strip(String(section)).toLowerCase();
  const found = lines.map((l, i) => (l.startsWith('## ') && strip(l.slice(3)).toLowerCase() === wanted ? i : -1)).filter((i) => i >= 0);
  if (found.length > 1 && mode !== 'append') {
    throw new ElnError(`the note has ${found.length} sections named '${strip(String(section))}', so it is not clear which one to replace. `
      + 'Edit the whole file and make them one', 'two_sections');
  }
  const start = found.length ? found[found.length - 1] : -1;
  if (start < 0) {
    throw new ElnError(`the note has no '## ${strip(String(section))}' section. Its sections are: ${[...sections(text).keys()].join(', ')}`, 'no_section');
  }
  const fresh = lfLines(strip(String(content)));
  if (fresh.some((l) => /^#{1,2}\s/.test(l))) {
    throw new ElnError("the text contains a line starting with '# ' or '## ', which would start a new section. Use '### ' for a sub-heading", 'bad_content');
  }
  let end = lines.findIndex((l, i) => i > start && l.startsWith('## '));
  if (end < 0) end = lines.length;
  let middle = ['', ...fresh, ''];
  if (mode === 'append') {
    const kept = lines.slice(start + 1, end);
    while (kept.length && !strip(kept[kept.length - 1])) kept.pop();
    if (strip(kept.join(''))) {
      if (fresh.length && lstrip(fresh[0]).startsWith('|') && lstrip(kept[kept.length - 1]).startsWith('|')) {
        /* rows added to a table: no empty line in between, and the empty row of the template goes */
        while (kept.length && /^[ \t]*\|[ \t|]*$|^[ \t]*\|[ \t]*a[ \t]*\|[ \t|]*$/.test(kept[kept.length - 1])) kept.pop();
        middle = [...kept, ...fresh, ''];
      } else middle = [...kept, '', ...fresh, ''];
    }
  }
  return [...lines.slice(0, start + 1), ...middle, ...lines.slice(end)].join('\n').replace(/\n+$/, '') + '\n';
}

/** True when a section holds only comments, sub-headers, or empty bullets. */
export function sectionIsEmpty(text) {
  let t = (text || '').replace(/<!--.*?-->/gs, '');
  t = t.replace(/^#+\s.*$/gm, '');
  t = t.replace(/([-*]\s*(\[ \])?|[0-9]+\.)\s*$/gm, '');
  return !strip(t);
}

export const ciIn = (needle, items) => items.map((x) => x.toLowerCase()).includes(needle.toLowerCase());

export function sortedById(notes) {
  return notes.filter((n) => n.id).sort((a, b) => cmp(a.id, b.id));
}
