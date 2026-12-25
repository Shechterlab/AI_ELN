/* Figures from the notebook's own data: charts drawn from a table, panels placed in a figure, and the pictures
   an assistant or a chat window can look at. The page and the MCP server both use these. */

import { ElnError } from './schema.js';
import { sections, panelRows, writeSection } from './vault.js';
import { parseTable, drawPlot } from './plot.js';
import { sha256Hex } from './sha256.js';
import { imageType } from './mime.js';
import { basename, cmp, decodeText, normpath, strip } from './text.js';
import { slugify } from './names.js';
import { tableCell } from './query.js';
import { exists, isFile, walkFiles } from '../store/base.js';

export const FINISHED = 'Newest finished version';
const TABLE = /\.(csv|tsv|txt)$/i;
const MAX_TABLE = 5000000;
/** Picture types that a chat model can be shown. */
export const CHAT_IMAGES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'];
const MAX_CHAT_IMAGE = 3500000;

const listed = async (store, dir) => (await walkFiles(store, dir)).filter((p) => !basename(p).startsWith('.') && basename(p).toLowerCase() !== 'readme.md').sort(cmp);

/** The tables of an experiment that a chart can be made from: processed data first, then raw. -> paths */
export async function tablesOf(store, note) {
  if (!note || note.kind !== 'experiment' || !note.folder) return [];
  const out = [];
  for (const sub of ['4-data_processed', '2-data_raw']) {
    out.push(...(await listed(store, `${note.folder}/${sub}`)).filter((p) => /\.(csv|tsv)$/i.test(p)));
  }
  return out;
}

/** The table a chart is asked for: a path in the notebook, or the name of a file of the experiment. With no
    name, the experiment's only table. -> { path, bytes, table } */
export async function readTable(store, note, file = '') {
  let path = normpath(strip(String(file || '')).replaceAll('\\', '/'));
  if (path === '.') {
    const all = await tablesOf(store, note);
    const processed = all.filter((p) => p.includes('/4-data_processed/'));
    const pick = processed.length ? processed : all;
    if (!pick.length) throw new ElnError(`${note.id} has no CSV file in 4-data_processed. Add the numbers as a CSV: one row per value, with a line of column names`, 'no_data');
    if (pick.length > 1) throw new ElnError(`${note.id} has ${pick.length} tables. Say which with "file": ${pick.map(basename).join(', ')}`, 'which_file');
    path = pick[0];
  } else if (!(await isFile(store, path)) || path.startsWith('..')) {
    const hit = (await tablesOf(store, note)).find((p) => basename(p) === basename(path) || p.endsWith('/' + path));
    if (!hit) throw new ElnError(`there is no table ${path} in ${note.id}. It has: ${(await tablesOf(store, note)).map(basename).join(', ') || 'none'}`, 'not_found');
    path = hit;
  }
  if (path.startsWith('/') || /^[A-Za-z]:/.test(path)) throw new ElnError('"file" is a path inside the notebook folder', 'bad_path');
  if (!TABLE.test(path)) throw new ElnError(`${basename(path)} is not a table this can read. Save it as CSV first`, 'not_text');
  const s = await store.stat(path);
  if (s.size > MAX_TABLE) throw new ElnError(`${basename(path)} is ${s.size} bytes, too large to plot here. Summarize it with a script first`, 'too_large');
  const bytes = await store.readBytes(path);
  let text;
  try {
    text = decodeText(bytes, true);
  } catch (e) {
    throw new ElnError(`${basename(path)} is not a text file`, 'not_text');
  }
  return { path, bytes, table: parseTable(text) };
}

/** Draw a chart from one table of an experiment. Nothing is saved. -> what drawPlot returns, plus file and columns */
export async function plotTable(store, note, file, options) {
  const { path, bytes, table } = await readTable(store, note, file);
  const r = drawPlot(table, { ...options, source: { experiment: note.id, data: path, data_sha256: sha256Hex(bytes) } });
  return { ...r, file: path, columns: table.columns };
}

/** The path of an experiment's file as the Panels table and a legend give it: from the subfolder on. */
export const insideExperiment = (path) => path.replace(/^Experiments\/[^/]+\//, '');

/** Words for the file name of a chart. */
export const plotWords = (r, description = '') => slugify(description || r.used.title || `${r.used.y} by ${r.used.x}${r.used.group ? ` and ${r.used.group}` : ''}`) || 'plot';

/** A name in `dir` that is free: words, words-2, words-3, ... so a second try does not overwrite the first. */
export async function freeWords(store, dir, nameOf, words) {
  for (let n = 1; ; n++) {
    const w = n === 1 ? words : `${words}-${n}`;
    if (!(await exists(store, `${dir}/${nameOf(w)}`))) return w;
  }
}

/** The figure note's text with one panel written into its Panels table. A row that already has this letter and no
    file yet is filled in; one that has a file is refused. `row` is { panel, shows, from, data, made, file }. */
export function placePanel(text, body, row) {
  const cell = (x) => strip(tableCell(String(x || '').replace(/[\r\n]+/g, ' ')));
  const file = row.file ? '`' + cell(row.file) + '`' : '';
  const there = panelRows(sections(body).get('Panels') || '').find((r) => r[0] && r[0].toLowerCase() === row.panel.toLowerCase());
  if (there && there.slice(1).some(Boolean)) {
    if (there.length !== 6) throw new ElnError(`the row of panel ${row.panel} has ${there.length} cells, not 6. Correct it in the Panels table first`, 'bad_row');
    if (there[5]) throw new ElnError(`panel ${row.panel} already has a file (${there[5]}). Choose another letter, or change the row under Panels`, 'exists');
    if (row.from && there[2] && !there[2].includes(row.from)) throw new ElnError(`panel ${row.panel} is listed as coming from ${there[2]}, not ${row.from}. Choose another letter, or change the row under Panels`, 'wrong_source');
    const keep = (i, x) => (there[i] ? cell(there[i]) : cell(x));
    const filled = `| ${[cell(there[0]), keep(1, row.shows), keep(2, row.from), cell(row.data) || cell(there[3]), cell(row.made) || cell(there[4]), file].join(' | ')} |`;
    const lines = text.split('\n');
    const start = lines.findIndex((l) => /^## Panels\s*$/.test(l));
    const at = lines.findIndex((l, i) => i > start && new RegExp(`^\\s*\\|\\s*${row.panel}\\s*\\|`, 'i').test(l));
    lines[at] = filled;
    return lines.join('\n');
  }
  return writeSection(text, 'Panels', `| ${[cell(row.panel), cell(row.shows), cell(row.from), cell(row.data), cell(row.made), file].join(' | ')} |`, 'append');
}

/** Pixel size of a PNG, JPEG, GIF or TIFF; printed size of an SVG that gives one. -> { width, height } | { width_mm, height_mm } | null */
export function imageSize(bytes, mime) {
  const u16 = (i) => bytes[i] * 256 + bytes[i + 1];
  if (mime === 'image/png' && bytes.length > 24) return { width: u16(16) * 65536 + u16(18), height: u16(20) * 65536 + u16(22) };
  if (mime === 'image/gif' && bytes.length > 10) return { width: bytes[6] + bytes[7] * 256, height: bytes[8] + bytes[9] * 256 };
  if (mime === 'image/jpeg') {
    for (let i = 2; i + 9 < bytes.length && bytes[i] === 0xff;) {
      const m = bytes[i + 1];
      if (m >= 0xc0 && m <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(m)) return { width: u16(i + 7), height: u16(i + 5) };
      i += 2 + u16(i + 2);
    }
  }
  if (mime === 'image/tiff' && bytes.length > 8) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
    const little = bytes[0] === 0x49;
    const at = view.getUint32(4, little);
    if (view.getUint16(2, little) !== 42 || at + 2 > bytes.length) return null;
    const size = {};
    for (let i = 0, p = at + 2; i < view.getUint16(at, little) && p + 12 <= bytes.length; i++, p += 12) {
      const tag = view.getUint16(p, little);
      if (tag === 256 || tag === 257) size[tag === 256 ? 'width' : 'height'] = view.getUint16(p + 2, little) === 3 ? view.getUint16(p + 8, little) : view.getUint32(p + 8, little);
    }
    return size.width && size.height ? size : null;
  }
  if (mime === 'image/svg+xml') {
    const m = /<svg[^>]*\swidth="([\d.]+)mm"[^>]*\sheight="([\d.]+)mm"/.exec(decodeText(bytes.subarray(0, 2000), false));
    if (m) return { width_mm: Number(m[1]), height_mm: Number(m[2]) };
  }
  return null;
}

/** The pictures of a record, best first: a figure's newest finished version and then its panels; an experiment's
    result figures and then its others. -> [{ path, panel, caption }] */
export async function picturesOf(store, note) {
  const pics = async (dir) => (await listed(store, dir)).filter((p) => imageType(basename(p)));
  if (note.kind === 'experiment' && note.folder) {
    const all = await pics(`${note.folder}/5-figures`);
    const result = all.filter((p) => basename(p).startsWith(`${note.id}_R_`));
    return [...result.map((path) => ({ path, panel: '', caption: 'Result figure' })), ...all.filter((p) => !result.includes(p)).map((path) => ({ path, panel: '', caption: '' }))];
  }
  if (note.kind === 'figure' && note.folder) {
    const finished = await pics(`${note.folder}/4-exports`);
    const out = finished.length ? [{ path: finished[finished.length - 1], panel: '', caption: FINISHED }] : [];
    const panels = await pics(`${note.folder}/2-panels`);
    for (const r of panelRows(sections(note.body).get('Panels') || '')) {
      for (const item of (r[5] || '').split(/[,;]/)) {
        const name = strip(strip(item).replace(/^`+|`+$/g, '')).replaceAll('\\', '/').split('/').pop();
        const hit = name && panels.find((p) => basename(p).toLowerCase() === name.toLowerCase());
        if (hit) out.push({ path: hit, panel: r[0], caption: `${r[0] ? `Panel ${r[0]}: ` : ''}${r[1] || ''}${r[2] ? ` (${r[2]})` : ''}` });
      }
    }
    return [...out, ...panels.filter((p) => !out.some((x) => x.path === p)).map((path) => ({ path, panel: '', caption: 'Not in the Panels table yet' }))];
  }
  return [];
}

/** One picture with its facts. At a printed width, the resolution it would have. -> { path, caption, type, bytes_size, size, dpi, data, shown } */
export async function readPicture(store, { path, caption = '' }, width_mm = 0) {
  const type = imageType(basename(path));
  if (!type) throw new ElnError(`${basename(path)} is not a picture`, 'not_image');
  const s = await store.stat(path);
  if (!s || s.kind !== 'file') throw new ElnError(`no file at ${path}`, 'not_found');
  const data = s.size <= 30000000 ? await store.readBytes(path) : null;
  const size = data ? imageSize(data, type) : null;
  const dpi = size && size.width && width_mm ? Math.round(size.width / (width_mm / 25.4)) : null;
  const shown = !!data && (type === 'image/svg+xml' ? s.size <= 1000000 : CHAT_IMAGES.includes(type) && s.size <= MAX_CHAT_IMAGE);
  return { path, caption, type, bytes: s.size, size, dpi, data, shown };
}

