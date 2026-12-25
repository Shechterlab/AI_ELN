/* Does a figure fit a journal? Measured in the file itself: how large it is, how small its text gets, how thin its lines
   are, and what resolution its pictures have at the printed width. The limits are in journals.js.

   A drawing (SVG, PDF) has a size of its own. It is taken at that size, and made smaller when it is wider than the
   column; its text and lines shrink with it. A picture (PNG, JPEG, TIFF) is only pixels, so it is taken at the width
   of the column, and nothing can be said about the text in it. */

import { ElnError } from './schema.js';
import { JOURNALS, journalNamed } from './journals.js';
import { readPdfPage } from './pdfpage.js';
import { imageSize } from './figures.js';
import { imageType } from './mime.js';
import { basename, cmp, decodeText, fromBase64, stem, strip, unesc } from './text.js';
import { walkFiles } from '../store/base.js';

const MM = 25.4;
const UNIT = { mm: 72 / MM, cm: 720 / MM, in: 72, pt: 1, pc: 12, q: 18 / MM }; // points in one of them; px depends on the program
export const CHECKED_TYPES = /\.(svg|pdf|ai|png|jpe?g|jpe|gif|tiff?)$/i;

/* ---------- SVG ---------- */

const attr = (tag, name) => { const m = new RegExp(`[\\s"']${name}\\s*=\\s*("([^"]*)"|'([^']*)')`).exec(tag); return m ? m[2] ?? m[3] : null; };
const properties = (text) => Object.fromEntries(String(text || '').split(';').map((x) => x.split(/:(.*)/s)).filter((x) => x.length > 1).map(([k, v]) => [k.trim().toLowerCase(), v.replace(/!important/i, '').trim()]));
const mul = (m, n) => [m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1], m[0] * n[2] + m[2] * n[3], m[1] * n[2] + m[3] * n[3]];

/** The part of a transform that changes sizes: [a, b, c, d]. */
function transform(text) {
  let m = [1, 0, 0, 1];
  for (const [, name, args] of String(text || '').matchAll(/(\w+)\s*\(([^)]*)\)/g)) {
    const v = args.split(/[\s,]+/).filter(Boolean).map(Number);
    if (v.some(Number.isNaN)) continue;
    if (name === 'matrix' && v.length === 6) m = mul(m, v.slice(0, 4));
    else if (name === 'scale') m = mul(m, [v[0], 0, 0, v[1] ?? v[0]]);
    else if (name === 'rotate') { const t = (v[0] * Math.PI) / 180; m = mul(m, [Math.cos(t), Math.sin(t), -Math.sin(t), Math.cos(t)]); }
  }
  return m;
}
const grow = (m) => Math.sqrt(Math.abs(m[0] * m[3] - m[1] * m[2]));

/** The rules of the <style> elements: only a plain element, .class or #id is understood, which is what drawing programs write. */
function styleRules(src) {
  const rules = [];
  for (const [, css] of src.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/g)) {
    for (const [, names, body] of css.replace(/<!\[CDATA\[|\]\]>/g, '').replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      for (const n of names.split(',').map((x) => x.trim())) if (/^(\*|[.#]?[\w-]+)$/.test(n)) rules.push([n, properties(body)]);
    }
  }
  return rules.sort((a, b) => (/^\./.test(a[0]) ? 1 : a[0][0] === '#' ? 2 : 0) - (/^\./.test(b[0]) ? 1 : b[0][0] === '#' ? 2 : 0));
}

const SHAPES = new Set(['path', 'line', 'rect', 'circle', 'ellipse', 'polyline', 'polygon']);
const ASIDE = new Set(['defs', 'clipPath', 'mask', 'pattern', 'marker', 'symbol', 'metadata', 'title', 'desc', 'style', 'script']);

/** -> the same as readPdfPage, with sizes in points when the drawing gives its size, or else in its own units (`unsized`). */
export function readSvg(text) {
  const src = text.replace(/<!--[\s\S]*?-->/g, (c) => (/Generator: Adobe Illustrator/.test(c) ? '<!--ai-->' : ''));
  const root = /<svg\b[^>]*>/.exec(src);
  if (!root) return null;
  /* Illustrator writes points and calls them px; for everybody else a px is 1/96 inch */
  const px = src.includes('<!--ai-->') ? 1 : 0.75;
  const length = (v) => { const m = /^\s*([\d.]+(?:e-?\d+)?)\s*([a-z%]*)\s*$/i.exec(v || ''); return !m || m[2] === '%' ? null : Number(m[1]) * (m[2] && m[2].toLowerCase() !== 'px' ? UNIT[m[2].toLowerCase()] || NaN : px); };
  const box = (attr(root[0], 'viewBox') || '').split(/[\s,]+/).filter(Boolean).map(Number);
  let w = length(attr(root[0], 'width'));
  let h = length(attr(root[0], 'height'));
  const hasBox = box.length === 4 && box[2] > 0 && box[3] > 0;
  let unsized = false;
  if (!w && hasBox) {
    if (h) w = (h * box[2]) / box[3];
    else if (px === 1) { [, , w, h] = box; } else { unsized = true; [, , w, h] = box; }
  }
  if (!h && w && hasBox) h = (w * box[3]) / box[2];
  if (!w || !h) return { width_mm: null, height_mm: null, text: [], lines: [], images: [], pages: 1, unread: 'The drawing does not give its size.' };
  const base = hasBox ? Math.min(w / box[2], h / box[3]) : unsized ? 1 : px; // points in one unit of the drawing
  const user = (v, up) => { // a length in the drawing's own units
    const m = /^\s*([\d.]+(?:e-?\d+)?)\s*([a-z%]*)/i.exec(v || '');
    if (!m) return null;
    const n = Number(m[1]), u = m[2].toLowerCase();
    return !u || u === 'px' ? n : u === 'em' ? n * up : u === '%' ? (n / 100) * up : UNIT[u] ? (n * UNIT[u]) / 0.75 : null;
  };
  const rules = styleRules(src);
  const out = { width_mm: (w * MM) / 72, height_mm: (h * MM) / 72, text: [], lines: [], images: [], pages: 1, unread: '', unsized };
  const kept = [];
  const shapes = new Map(); // what is kept aside for <use>: id -> its lines
  const used = [];
  let g = { m: [1, 0, 0, 1], size: 16, line: 1, stroke: 'none', aside: false, ids: [], tag: 'svg' };
  let first = true;
  for (const m of src.matchAll(/<(\/?)([\w:]+)((?:"[^"]*"|'[^']*'|[^"'>])*?)(\/?)>|([^<]+)/g)) {
    if (m[5] !== undefined) {
      const words = strip(unesc(m[5]).replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Math.min(Number(n), 0x10ffff))).replace(/\s+/g, ' '));
      if (words && !g.aside && /^(text|tspan|textPath|a)$/.test(g.tag) && (g.tag !== 'a' || kept.some((k) => k.tag === 'text'))) out.text.push({ pt: g.size * grow(g.m) * base, words });
      continue;
    }
    if (m[1]) { g = kept.pop() || g; continue; }
    const tag = m[2].replace(/^svg:/, '');
    const own = m[3];
    const up = g;
    const css = {};
    for (const k of ['font-size', 'font', 'stroke', 'stroke-width', 'display', 'visibility', 'vector-effect']) { const v = attr(own, k); if (v !== null) css[k] = v; }
    const classes = (attr(own, 'class') || '').split(/\s+/);
    for (const [n, p] of rules) if (n === '*' || n === tag || (n[0] === '.' && classes.includes(n.slice(1))) || (n[0] === '#' && n.slice(1) === attr(own, 'id'))) Object.assign(css, p);
    Object.assign(css, properties(attr(own, 'style')));
    const size = css['font-size'] || (/(?:^|\s)([\d.]+(?:px|pt|mm|em|%))/.exec(css.font || '') || [])[1];
    g = { m: first ? up.m : mul(up.m, transform(attr(own, 'transform'))), size: user(size, up.size) ?? up.size, line: user(css['stroke-width'], up.line) ?? up.line, stroke: css.stroke || up.stroke,
      aside: up.aside || ASIDE.has(tag) || css.display === 'none' || css.visibility === 'hidden', ids: attr(own, 'id') ? [...up.ids, attr(own, 'id')] : up.ids, tag };
    first = false;
    if (g.aside && SHAPES.has(tag)) {
      const own1 = { line: css['stroke-width'] ? g.line : null, stroke: css.stroke || null };
      for (const x of g.ids) shapes.set(x, [...(shapes.get(x) || []), own1]);
    }
    if (!g.aside && tag === 'use') used.push([(attr(own, 'href') || attr(own, 'xlink:href') || '').slice(1), g]);
    if (!g.aside && SHAPES.has(tag) && g.stroke !== 'none' && g.stroke !== 'transparent' && g.line > 0) out.lines.push(g.line * (css['vector-effect'] === 'non-scaling-stroke' ? 1 : grow(g.m)) * base);
    if (!g.aside && tag === 'image') {
      const data = /^data:(image\/[a-z+]+);base64,([\s\S]+)$/.exec(attr(own, 'href') || attr(own, 'xlink:href') || '');
      const wide = user(attr(own, 'width'), 0);
      const pixels = data && imageSize(fromBase64(data[2].slice(0, 400000).replace(/\s/g, '').replace(/^((?:.{4})*).*$/s, '$1')), data[1]);
      if (pixels && pixels.width && wide) out.images.push({ px: pixels.width, inches: (wide * Math.hypot(g.m[0], g.m[1]) * base) / 72 });
    }
    if (m[4]) g = up; else kept.push(up);
  }
  for (const [id, at] of used) {
    for (const s of shapes.get(id) || []) if (!['none', 'transparent'].includes(s.stroke || at.stroke) && (s.line ?? at.line) > 0) out.lines.push((s.line ?? at.line) * grow(at.m) * base);
  }
  return out;
}

/* ---------- one file ---------- */

/** What can be measured in one file -> { kind: 'drawing' | 'picture' | '', ... } */
export async function measure(name, bytes) {
  const type = imageType(name);
  if (/\.(pdf|ai)$/i.test(name)) {
    const page = await readPdfPage(bytes);
    return page ? { kind: 'drawing', ...page } : { kind: '', unread: /\.ai$/i.test(name) ? 'This Illustrator file was saved without its PDF part.' : 'This is not a PDF.' };
  }
  if (type === 'image/svg+xml') {
    const d = readSvg(decodeText(bytes, false));
    return d ? { kind: 'drawing', ...d } : { kind: '', unread: 'This is not an SVG drawing.' };
  }
  const size = imageSize(bytes, type);
  return size && size.width ? { kind: 'picture', ...size } : { kind: '', unread: 'Its size in pixels could not be read.' };
}

const n1 = (x) => String(Math.round(x * 10) / 10);
const n2 = (x) => String(Math.round(x * 100) / 100);
const quoted = (list) => [...new Set(list.map((x) => x.words).filter(Boolean))].slice(0, 3).map((w) => `\u201c${w.length > 30 ? `${w.slice(0, 29)}\u2026` : w}\u201d`).join(', ');
const limits = ([least, most], unit) => (most ? `${least} to ${most} ${unit}` : `at least ${least} ${unit}`);

/** One measured file against one journal and width.
    -> { printed_mm: [w, h] | null, findings: [{ about, ok: true | false | null, text }] }; ok null: nothing is asked, or it could not be read */
export function judge(m, { journal = {}, width_mm }) {
  const findings = [];
  const say = (about, ok, text) => findings.push({ about, ok, text });
  if (!m.kind || !(m.kind === 'picture' || m.width_mm)) { say('file', null, m.unread || 'This file could not be read.'); return { printed_mm: null, findings }; }
  const slack = 0.5; // half a millimetre is rounding, not a wrong size
  const drawing = m.kind === 'drawing' && !m.unsized;
  const own = drawing ? m.width_mm : width_mm;
  const w = drawing && own <= width_mm + slack ? own : width_mm;
  const scale = m.kind === 'drawing' ? w / m.width_mm : 1;
  const h = m.kind === 'drawing' ? m.height_mm * scale : (w * m.height) / m.width;
  if (drawing) {
    if (own > width_mm + slack) say('width', false, `The file is ${n1(own)} mm wide, more than ${n1(width_mm)} mm. The rest is worked out as if it were made smaller to fit.`);
    else say('width', true, `${n1(own)} mm wide; the column is ${n1(width_mm)} mm.`);
  }
  if (journal.height) say('height', h <= journal.height + slack, `${n1(h)} mm high; the most is ${n1(journal.height)} mm.`);
  if (m.pages > 1) say('pages', false, `The PDF has ${m.pages} pages. Only the first was looked at.`);
  if (m.kind === 'drawing') {
    if (m.unread) say('file', null, m.unread);
    const text = m.text.map((t) => ({ ...t, pt: t.pt * scale })).filter((t) => t.pt > 0.05);
    if (!text.length && m.unread) say('text', null, 'No text could be read.');
    else if (!text.length) say('text', null, 'No text was found. If the letters were turned into outlines, their size cannot be read.');
    else {
      const least = text.reduce((a, b) => (b.pt < a.pt ? b : a));
      const most = text.reduce((a, b) => (b.pt > a.pt ? b : a));
      const range = n1(least.pt) === n1(most.pt) ? `Text is ${n1(least.pt)} pt` : `Text is ${n1(least.pt)} to ${n1(most.pt)} pt`;
      const low = journal.text ? text.filter((t) => t.pt < journal.text[0] - 0.05) : [];
      const high = journal.text && journal.text[1] ? text.filter((t) => t.pt > journal.text[1] + 0.05) : [];
      const some = (list, what) => (list.length ? ` ${what}: ${quoted(list) || `${list.length} piece${list.length === 1 ? '' : 's'}`}.` : '');
      say('text', journal.text ? !low.length && (high.length ? null : true) : null, `${range}${journal.text ? `; ${limits(journal.text, 'pt')} is asked` : ''}.${some(low, 'Too small')}${some(high, 'Larger')}`);
    }
    const lines = m.lines.map((x) => x * scale);
    if (lines.length) {
      const thin = lines.reduce((a, b) => Math.min(a, b));
      say('lines', journal.line ? thin >= journal.line[0] - 0.02 : null, `The thinnest line is ${n2(thin)} pt${journal.line ? `; ${limits(journal.line, 'pt')} is asked` : ''}.`);
    }
  }
  const dpis = m.kind === 'picture' ? [m.width / (w / MM)] : m.images.map((p) => p.px / (p.inches * scale));
  if (dpis.length) {
    const dpi = Math.round(dpis.reduce((a, b) => Math.min(a, b)));
    const good = journal.dpi && m.kind === 'picture' && dpi < journal.dpi ? ` It is good up to ${n1((m.width / journal.dpi) * MM)} mm wide.` : '';
    say('resolution', journal.dpi ? dpi >= journal.dpi - 1 : null, `${m.kind === 'picture' ? `${m.width} pixels: ${dpi} dpi at ${n1(w)} mm` : `${dpis.length === 1 ? 'The picture in it has' : `The ${dpis.length} pictures in it have at least`} ${dpi} dpi`}${journal.dpi ? `; at least ${journal.dpi} is asked` : ''}.${good}`);
  }
  if (m.kind === 'picture') say('text', null, 'This is a picture: the size of its text and lines cannot be read. Check the PDF or SVG it was made from.');
  return { printed_mm: [Math.round(w * 10) / 10, Math.round(h * 10) / 10], findings };
}

/* ---------- a figure of the notebook ---------- */

/** The files to look at: the newest finished version in every format it was saved in, then the panels. -> [{ path, what }] */
export async function filesToCheck(store, note) {
  const there = async (dir) => (await walkFiles(store, `${note.folder}/${dir}`)).filter((p) => !basename(p).startsWith('.') && CHECKED_TYPES.test(p)).sort(cmp);
  const done = await there('4-exports');
  const day = (p) => (/_(\d{8})(?=[^/]*$)/.exec(basename(p)) || [])[1] || '';
  const newest = done.length ? done.reduce((a, b) => (day(b) > day(a) || (day(b) === day(a) && b > a) ? b : a)) : '';
  return [...done.filter((p) => (day(newest) ? day(p) === day(newest) : stem(basename(p)) === stem(basename(newest)))).map((path) => ({ path, what: 'finished' })),
    ...(await there('2-panels')).map((path) => ({ path, what: 'panel' }))];
}

/** Which width a figure is meant for: the narrowest column that holds it, or the widest there is. */
export function columnFor(journal, width) {
  return journal.columns.find(([, mm]) => width && width <= mm + 0.5) || journal.columns[journal.columns.length - 1];
}

/** A figure against a journal. `journal` is a name from journals.js, or empty for the measurements alone; without a
    journal the figure's own target is used, if it is one of them. */
export async function checkFigure(store, note, { journal = '', column = '', width_mm = 0 } = {}) {
  if (!note || note.kind !== 'figure' || !note.folder) throw new ElnError('only an assembled figure (such as JSRf0001) can be checked', 'not_found');
  const names = JOURNALS.map((j) => j.name).join('; ');
  const j = journal ? journalNamed(journal) : journalNamed(note.get('target'));
  if (journal && !j) throw new ElnError(`the limits of "${journal}" are not in the list. It has: ${names}. For another journal give "width_mm" alone, and compare the numbers with its author guidelines`, 'not_found');
  const files = await filesToCheck(store, note);
  if (!files.length) throw new ElnError(`${note.id} has no finished version and no panels that can be measured (SVG, PDF, PNG, JPEG or TIFF)`, 'empty');
  const measured = [];
  for (const f of files) {
    const s = await store.stat(f.path);
    measured.push({ ...f, m: s.size > 150000000 ? { kind: '', unread: 'The file is larger than 150 MB and was not opened.' } : await measure(basename(f.path), await store.readBytes(f.path)) });
  }
  const own = Number(note.get('width_mm')) || Math.max(0, ...measured.filter((x) => x.what === 'finished' && x.m.kind === 'drawing' && !x.m.unsized).map((x) => x.m.width_mm || 0));
  let name = '';
  let width = width_mm;
  if (j && !width) {
    const c = column ? j.columns.find(([x]) => x.toLowerCase() === column.toLowerCase()) : columnFor(j, own);
    if (!c) throw new ElnError(`${j.name} has these widths: ${j.columns.map(([x, mm]) => `${x} (${mm} mm)`).join(', ')}`, 'bad_arguments');
    [name, width] = c;
  }
  if (!width) width = own;
  if (!width) throw new ElnError(`give "journal" (one of: ${names}) or "width_mm": the figure does not say how wide it is printed`, 'bad_arguments');
  const results = measured.map(({ path, what, m }) => {
    /* a panel is only a part of the figure: a picture among them has no width of its own, so none is claimed for it */
    if (what === 'panel' && (m.kind === 'picture' || m.unsized)) {
      const good = m.kind === 'picture' && j && j.dpi ? `${m.width} pixels: good up to ${n1((m.width / j.dpi) * MM)} mm wide at ${j.dpi} dpi.` : m.kind === 'picture' ? `${m.width} by ${m.height} pixels.` : 'The drawing does not give its size.';
      return { path, what, ok: null, printed_mm: null, findings: [{ about: m.kind === 'picture' ? 'resolution' : 'file', ok: null, text: good }] };
    }
    const r = judge(m, { journal: j || {}, width_mm: width });
    const kept = what === 'panel' ? r.findings.filter((f) => !['width', 'height'].includes(f.about) || f.ok === false) : r.findings;
    return { path, what, ok: kept.some((f) => f.ok === false) ? false : kept.some((f) => f.ok) ? true : null, printed_mm: r.printed_mm, findings: kept };
  });
  return { id: note.id, title: note.get('title'), journal: j ? j.name : '', column: name, width_mm: width, ...(j ? { limits: { max_height_mm: j.height || null, text_pt: j.text || null, line_pt: j.line || null, min_dpi: j.dpi || null }, note: j.note || '', source: j.source, checked: j.checked } : {}),
    ok: results.some((r) => r.ok === false) ? false : results.some((r) => r.ok) ? true : null, files: results };
}
