/* Protocols kept as plain files (Word, PDF, text...) and not as records: files in the notebook's own Protocols/
   folder, and files in one other folder that this computer or browser was pointed at (store.protocolFolder, a store).
   A file is named by its file name: 'Western blot v3.docx' is P_Western-blot-v3. An experiment that uses one gets a
   dated copy in its 1-notes/, and that copy is what the ID in its header stands for from then on.
   Mirrors protocol_files() in scripts/eln.py. */

import { slugify } from './names.js';
import { cmp, stem } from './text.js';

export const PROTOCOL_TYPES = ['.doc', '.docx', '.htm', '.html', '.md', '.odt', '.pages', '.pdf', '.ppt', '.pptx', '.rtf', '.txt', '.xls', '.xlsx'];
const DEPTH = 5;

export const extension = (name) => { const m = /\.[^.]*$/.exec(name); return m ? m[0] : ''; };

async function filesIn(store, base) {
  const out = [];
  async function visit(rel, depth) {
    const entries = await store.list([base, rel].filter(Boolean).join('/')) || [];
    if (rel && entries.some((e) => e.name === 'notebook.md')) return; // somebody's notebook, not protocols
    for (const e of entries) {
      if (e.link || /^[._~]/.test(e.name)) continue;
      const path = rel ? `${rel}/${e.name}` : e.name;
      if (e.kind === 'dir' && depth < DEPTH) await visit(path, depth + 1);
      if (e.kind !== 'file' || !PROTOCOL_TYPES.includes(extension(e.name).toLowerCase()) || /^readme\./i.test(e.name)) continue;
      if (base && !rel && e.name.endsWith('.md')) continue; // Protocols/P_x.md is a record
      out.push(path);
    }
  }
  await visit('', 0);
  return out.sort(cmp);
}

/** [{ id, file, path, store, outside }], sorted by file. The same name in two formats is one protocol; the same name in
    two subfolders is two, told apart by the subfolder. The notebook's own files come before the other folder's. */
export async function protocolFiles(store) {
  const out = [];
  const taken = new Set();
  for (const [from, base] of [[store, 'Protocols'], [store.protocolFolder, '']]) {
    if (!from) continue;
    const found = (await filesIn(from, base)).map((file) => {
      const parts = file.split('/');
      const name = parts.pop();
      return { file, dir: parts.join('/'), slug: slugify(stem(name).replace(/^[Pp][_-]/, '')) };
    }).filter((f) => f.slug);
    const dirs = new Map();
    for (const f of found) dirs.set(f.slug.toLowerCase(), (dirs.get(f.slug.toLowerCase()) || new Set()).add(f.dir));
    const here = [];
    for (const f of found) {
      const id = 'P_' + (dirs.get(f.slug.toLowerCase()).size > 1 && f.dir ? slugify(`${f.dir}-${f.slug}`, 90) : f.slug);
      if (!taken.has(id)) here.push({ id, file: f.file, path: base ? `${base}/${f.file}` : f.file, store: from, outside: !base });
    }
    for (const f of here) taken.add(f.id);
    out.push(...here);
  }
  return out;
}

/** The copies of a protocol an experiment holds in its 1-notes/. */
export async function protocolCopies(store, note, pid) {
  if (!note.folder) return [];
  const start = `${note.id}_P_${pid.replace(/^P_/, '')}_`;
  return ((await store.list(`${note.folder}/1-notes`)) || []).filter((e) => e.kind === 'file' && e.name.startsWith(start))
    .map((e) => `${note.folder}/1-notes/${e.name}`).sort(cmp);
}
