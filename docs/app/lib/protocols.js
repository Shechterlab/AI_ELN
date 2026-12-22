/* Protocols kept as plain files (Word, PDF, text...) and not as records: files in the notebook's own Protocols/
   folder, and files in one other folder that this computer or browser was pointed at (store.protocolFolder, a store).
   A file is named by its file name: 'Western blot v3.docx' is P_Western-blot-v3. An experiment that uses one gets a
   dated copy in its 1-notes/, and that copy is what the ID in its header stands for from then on.
   Mirrors protocol_files() in scripts/eln.py. */

import { slugify } from './names.js';
import { cmp, stem, strip } from './text.js';
import { docxBlocks, readableText, blocksToMarkdown } from './docx.js';
import { splitFrontMatter } from './frontmatter.js';
import { ElnError } from './schema.js';
import { readNote } from './vault.js';

export const PROTOCOL_TYPES = ['.doc', '.docx', '.htm', '.html', '.md', '.odt', '.pages', '.pdf', '.ppt', '.pptx', '.rtf', '.txt', '.xls', '.xlsx'];
const DEPTH = 5;

export const extension = (name) => { const m = /\.[^.]*$/.exec(name); return m ? m[0] : ''; };

/** The files of these types in a folder and the folders in it, as sorted paths. */
export async function filesIn(store, base, types = PROTOCOL_TYPES) {
  const out = [];
  async function visit(rel, depth) {
    const entries = await store.list([base, rel].filter(Boolean).join('/')) || [];
    if (rel && entries.some((e) => e.name === 'notebook.md')) return; // somebody's notebook, not protocols
    for (const e of entries) {
      if (e.link || /^[._~]/.test(e.name)) continue;
      const path = rel ? `${rel}/${e.name}` : e.name;
      if (e.kind === 'dir' && depth < DEPTH) await visit(path, depth + 1);
      if (e.kind !== 'file' || !types.includes(extension(e.name).toLowerCase()) || /^readme\./i.test(e.name)) continue;
      if (base && e.name.endsWith('.md') && (!rel || (await readNote(store, 'protocol', `${base}/${path}`)).fields.type === 'protocol')) continue; // a record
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

/** The ID of a protocol file as a person types it: 'western blot v3' is P_Western-blot-v3. */
export function protocolFileId(files, text) {
  const loose = (x) => x.toLowerCase().replace(/^p_/, '').replace(/[ \t_-]+/g, '');
  const hit = files.find((f) => f.id === text) || files.find((f) => loose(f.id) === loose(text));
  return hit ? hit.id : text;
}

/** The copies of a protocol an experiment holds in its 1-notes/. */
export async function protocolCopies(store, note, pid) {
  if (!note.folder) return [];
  const start = `${note.id}_P_${pid.replace(/^P_/, '')}_`;
  return ((await store.list(`${note.folder}/1-notes`)) || []).filter((e) => e.kind === 'file' && e.name.startsWith(start))
    .map((e) => `${note.folder}/1-notes/${e.name}`).sort(cmp);
}

/* ---- a protocol file as text, and as the sections of a protocol record ---- */

export const canConvert = (name) => /\.(docx|txt|md)$/i.test(name);

/* a number or a dash typed at the start of a line is a list item too */
const typed = (b) => {
  const m = b.text !== undefined && b.heading === undefined && !b.item && /^\s*(?:(\d{1,3})[.)]|[-•·*])\s+(\S[\s\S]*)$/.exec(b.text);
  return m ? { item: m[1] ? `${Number(m[1])}. ` : '- ', depth: 0, text: m[2] } : b;
};

const words = (s) => strip(s.toLowerCase().replace(/^\s*(\d+|[ivx]+|[a-z])[.)]\s+/, '').replace(/[^\p{L}\p{N}]+/gu, ' '));
const MATERIALS = /^(?:(?:and|of|for|the|required|needed|list|stock|key|other|recipes?|materials?|reagents?|buffers?|solutions?|media|equipment|supplies|consumables|chemicals|antibodies|primers)(?: |$))+$/;
function sectionOf(heading) {
  const w = words(heading);
  if (/^(purposes?|aims?|objectives?|goals?|overview|background|introduction|summary|principle)$/.test(w)) return 'Purpose';
  if (MATERIALS.test(w) && !/^(and|of|for|the|required|needed|list|key|other)$/.test(w)) return 'Materials';
  if (/troubleshooting|failure modes/.test(w)) return 'Known failure modes / troubleshooting';
  if (/^(change log|version history|revision history|revisions)$/.test(w)) return 'Change log';
  if (/^(procedures?|protocols?|methods?|steps)$/.test(w) || /^(day|step|part|week|phase|stage) \w+/.test(w)) return 'Procedure';
  return '';
}
/* a heading that only repeats the section's name is not written twice */
const SAME = /^(purpose|materials?|procedure|protocol|methods?|steps|troubleshooting|change log)$/;

function textBlocks(text) {
  const lines = text.split(/\r\n?|\n/).map((l) => strip(l)).filter(Boolean);
  return lines.map((line, i) => {
    /* the first line is the title when a heading comes right after it */
    if (i === 0 && lines.length > 1 && line.length <= 100 && !sectionOf(line) && sectionOf(lines[1]) && lines[1].length <= 60) return { heading: 9, text: line };
    return line.length <= 60 && sectionOf(line) && !/[.,;]$/.test(line) ? { heading: 9, text: line } : { text: line };
  });
}

function markdownBlocks(text) {
  const out = [];
  let raw = [], fenced = false;
  const flush = () => { const t = raw.join('\n').replace(/^\n+|\s+$/g, ''); if (t) out.push({ raw: t }); raw = []; };
  for (const l of splitFrontMatter(text).body.split(/\r\n?|\n/)) {
    if (/^\s*```/.test(l)) fenced = !fenced;
    const m = fenced ? null : /^(#{1,6})\s+(.*?)\s*#*\s*$/.exec(l);
    if (m) { flush(); out.push({ heading: m[1].length, text: m[2] }); } else raw.push(l);
  }
  flush();
  return out;
}

async function blocksOf(name, bytes) {
  const ext = extension(name).toLowerCase();
  if (!canConvert(name)) {
    throw new ElnError(`${name.split('/').pop()} cannot be converted. Word (.docx), .txt and .md files can${ext === '.doc' ? '; open it in Word and save it as .docx first' : ''}. `
      + 'Any file can be used in an experiment as it is', 'cannot_convert');
  }
  const { blocks, notes } = ext === '.docx' ? await docxBlocks(bytes)
    : { blocks: ext === '.md' ? markdownBlocks(readableText(bytes)) : textBlocks(readableText(bytes)), notes: [] };
  return { blocks: blocks.map(typed), notes };
}

/** The text of a protocol file, as Markdown. */
export async function protocolText(name, bytes) {
  const { blocks, notes } = await blocksOf(name, bytes);
  return { text: blocksToMarkdown(blocks), notes };
}

/** A protocol file as { title, sections: { Purpose, Materials, Procedure, ... }, notes }. A part whose heading names no
    section stays with the procedure, under its own heading, so that nothing in the file is lost. */
export async function protocolSections(name, bytes) {
  const { blocks, notes } = await blocksOf(name, bytes);
  let title = '';
  const first = blocks.findIndex((b) => b.title);
  if (first >= 0) title = blocks.splice(first, 1)[0].text;
  else if (blocks[0] && blocks[0].heading !== undefined && !sectionOf(blocks[0].text)) title = blocks.shift().text;
  const parts = {};
  const top = Math.min(...blocks.filter((b) => b.heading !== undefined && b.heading !== 9).map((b) => b.heading || 1), 9);
  let section = 'Procedure', level = 0;
  for (const b of blocks) {
    let block = b;
    if (b.heading !== undefined) {
      const named = sectionOf(b.text);
      if (named) { section = named; level = b.heading; } else if (b.heading !== 9 && b.heading <= level) { section = 'Procedure'; level = b.heading; }
      if (named && SAME.test(words(b.text))) continue;
      block = { heading: b.heading === 9 ? 3 : Math.min(6, 3 + (b.heading || 1) - top), text: b.text };
      if (block.heading === 3 && b.heading === 9 && top < 9) block.heading = 4; // bold lines sit under the real headings
    }
    (parts[section] ||= []).push(block);
  }
  const sections = Object.fromEntries(Object.entries(parts).map(([k, v]) => [k, blocksToMarkdown(v)]));
  if (!Object.values(sections).some(Boolean)) throw new ElnError(`there is no text in ${name.split('/').pop()}. A scan or a picture of a protocol cannot be converted`, 'no_text');
  return { title: strip(title.replace(/\s+/g, ' ')), sections, notes };
}
