/* A Word file (.docx) as Markdown blocks, for making a protocol record from it and for giving an assistant its text.
   What matters in a protocol is kept: the step numbers as Word shows them, tables, headings, superscripts (10⁶, not 106),
   and letters typed in the Symbol font (µ, not m). What cannot be kept is counted and reported, never dropped in silence.

     docxBlocks(bytes) -> { blocks, notes }      blocks: { heading: level, text } | { item: '3. ', depth, text } | { text } */

import { ElnError } from './schema.js';

const MAX_PART = 60000000;

/** A zip entry is wrapped as a gzip file, which every browser and Node 18 can unpack. Its checksum is checked on the way. */
async function inflate(data, size, crc) {
  const tail = new DataView(new ArrayBuffer(8));
  tail.setUint32(0, crc, true);
  tail.setUint32(4, size, true);
  const stream = new Blob([new Uint8Array([31, 139, 8, 0, 0, 0, 0, 0, 0, 255]), data, tail.buffer]).stream().pipeThrough(new DecompressionStream('gzip'));
  const out = new Uint8Array(size);
  let n = 0;
  const reader = stream.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (n + value.length > size) throw new Error('longer than it says');
    out.set(value, n);
    n += value.length;
  }
  return out.subarray(0, n);
}

/** The named parts of a zip file as text: { name: text }, for the names that are there. */
async function parts(bytes, names) {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let end = bytes.length - 22;
  while (end >= 0 && v.getUint32(end, true) !== 0x06054b50) end -= 1;
  if (end < 0) throw new Error('no directory');
  const out = {};
  let at = v.getUint32(end + 16, true);
  for (let k = v.getUint16(end + 10, true); k > 0; k--) {
    if (v.getUint32(at, true) !== 0x02014b50) throw new Error('bad directory');
    const method = v.getUint16(at + 10, true), packed = v.getUint32(at + 20, true), size = v.getUint32(at + 24, true);
    const n = v.getUint16(at + 28, true), local = v.getUint32(at + 42, true);
    const name = new TextDecoder().decode(bytes.subarray(at + 46, at + 46 + n));
    if (names.includes(name)) {
      if (size > MAX_PART) throw new Error('too large');
      const start = local + 30 + v.getUint16(local + 26, true) + v.getUint16(local + 28, true);
      const data = bytes.subarray(start, start + packed);
      out[name] = new TextDecoder().decode(method === 8 ? await inflate(data, size, v.getUint32(at + 16, true)) : data);
    }
    at += 46 + n + v.getUint16(at + 30, true) + v.getUint16(at + 32, true);
  }
  return out;
}

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const plain = (s) => s.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (all, e) => (e[0] !== '#' ? ENTITIES[e] ?? all
  : String.fromCodePoint(Math.min(0x10ffff, /x/i.test(e[1]) ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)))));

/** XML as { name, attrs, kids }, text as strings. Word's own files are regular; there are no DTDs in them. */
function parseXml(xml) {
  const root = { name: '', attrs: {}, kids: [] };
  const open = [root];
  for (const m of xml.matchAll(/<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<(\/?)([\w:.-]+)((?:\s+[\w:.-]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>|([^<]+)/g)) {
    const here = open[open.length - 1];
    if (m[5] !== undefined) here.kids.push(plain(m[5]));
    else if (!m[2]) continue;
    else if (m[1]) { if (open.length > 1) open.pop(); }
    else {
      const node = { name: m[2], attrs: {}, kids: [] };
      for (const a of m[3].matchAll(/([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) node.attrs[a[1]] = plain(a[2] ?? a[3]);
      here.kids.push(node);
      if (!m[4]) open.push(node);
    }
  }
  return root;
}
const kid = (n, name) => (n ? n.kids.find((k) => k.name === name) : undefined);
const kids = (n, name) => (n ? n.kids.filter((k) => k.name === name) : []);
const val = (n, name) => { const k = kid(n, name); return k ? k.attrs['w:val'] ?? '' : undefined; };
const on = (n, name) => { const x = val(n, name); return x !== undefined && !['0', 'false', 'none', 'off'].includes(x); };
const find = (n, name) => { for (const k of n.kids) { if (typeof k === 'string') continue; const f = k.name === name ? k : find(k, name); if (f) return f; } return undefined; };

/* The Symbol font puts Greek letters and signs where a normal font has a, b, m: "m" is µ. */
const SYMBOL = Object.fromEntries([...'αβχδεφγηιϕκλμνοπθρστυϖωξψζ'].map((c, i) => [97 + i, c])
  .concat([...'ΑΒΧΔΕΦΓΗΙϑΚΛΜΝΟΠΘΡΣΤΥςΩΞΨΖ'].map((c, i) => [65 + i, c]),
    Object.entries({ 109: 'µ', 163: '≤', 165: '∞', 171: '↔', 172: '←', 173: '↑', 174: '→', 175: '↓', 176: '°', 177: '±', 179: '≥', 180: '×', 183: '•', 184: '÷', 185: '≠', 187: '≈', 188: '…', 214: '√', 222: '⇒' })));
const symbols = (s, lost) => [...s].map((c) => {
  const code = c.codePointAt(0) & (c.codePointAt(0) >= 0xf000 && c.codePointAt(0) <= 0xf0ff ? 0xff : 0xffffff);
  if (SYMBOL[code]) return SYMBOL[code];
  if (code >= 32 && code < 65) return String.fromCharCode(code);
  if (code < 256) { lost.symbols += 1; return '[?]'; }
  return c;
}).join('');

const SUP = Object.fromEntries([...'0123456789+-−=()n'].map((c, i) => [c, [...'⁰¹²³⁴⁵⁶⁷⁸⁹⁺⁻⁻⁼⁽⁾ⁿ'][i]]));
const SUB = Object.fromEntries([...'0123456789+-−=()'].map((c, i) => [c, [...'₀₁₂₃₄₅₆₇₈₉₊₋₋₌₍₎'][i]]));
function raised(s) {
  if (s !== s.trim()) return s.replace(/\S[\s\S]*\S|\S/, raised);
  if (/^o$/i.test(s)) return '°'; // 37 and a raised o
  if ([...s].every((c) => SUP[c])) return [...s].map((c) => SUP[c]).join('');
  return /^\s*(st|nd|rd|th|®|™|TM|°|º)?\s*$/.test(s) ? s.replace('TM', '™') : `^${s}`;
}
const lowered = (s) => ([...s].every((c) => SUB[c]) ? [...s].map((c) => SUB[c]).join('') : s);

const roman = (n) => [[1000, 'm'], [900, 'cm'], [500, 'd'], [400, 'cd'], [100, 'c'], [90, 'xc'], [50, 'l'], [40, 'xl'], [10, 'x'], [9, 'ix'], [5, 'v'], [4, 'iv'], [1, 'i']]
  .reduce(([s, left], [v, r]) => [s + r.repeat(Math.floor(left / v)), left % v], ['', n])[0];
const letters = (n) => String.fromCharCode(97 + ((n - 1) % 26)).repeat(Math.floor((n - 1) / 26) + 1);
const FORMATS = { lowerLetter: letters, upperLetter: (n) => letters(n).toUpperCase(), lowerRoman: roman, upperRoman: (n) => roman(n).toUpperCase(), decimalZero: (n) => String(n).padStart(2, '0') };

/** The step numbers of a document, counted the way Word counts them. */
function numbering(root) {
  const base = root && kid(root, 'w:numbering');
  const abstract = new Map(kids(base, 'w:abstractNum').map((a) => [a.attrs['w:abstractNumId'], a]));
  const lists = new Map(kids(base, 'w:num').map((n) => {
    const levels = new Map(kids(abstract.get(val(n, 'w:abstractNumId')), 'w:lvl').map((l) => [Number(l.attrs['w:ilvl']), l]));
    const starts = new Map();
    for (const o of kids(n, 'w:lvlOverride')) {
      if (kid(o, 'w:lvl')) levels.set(Number(o.attrs['w:ilvl']), kid(o, 'w:lvl'));
      if (val(o, 'w:startOverride') !== undefined) starts.set(Number(o.attrs['w:ilvl']), Number(val(o, 'w:startOverride')));
    }
    return [n.attrs['w:numId'], { key: val(n, 'w:abstractNumId'), levels, starts }];
  }));
  const counts = new Map(), begun = new Set();
  return (numId, level) => {
    const list = lists.get(numId);
    const lvl = list && list.levels.get(level);
    if (!lvl) return '- ';
    const format = val(lvl, 'w:numFmt') || 'decimal';
    if (format === 'bullet' || format === 'none') return '- ';
    const now = counts.get(list.key) || [];
    counts.set(list.key, now);
    const start = (l) => list.starts.get(l) ?? Number(val(list.levels.get(l), 'w:start') ?? 1);
    /* a second list of the same design goes on counting unless Word was told to start again */
    if (!begun.has(numId + '.' + level) && list.starts.has(level)) now[level] = undefined;
    begun.add(numId + '.' + level);
    now[level] = now[level] === undefined ? start(level) : now[level] + 1;
    now.length = level + 1;
    const text = (val(lvl, 'w:lvlText') ?? `%${level + 1}.`).replace(/%(\d)/g, (_, d) => {
      const l = Number(d) - 1;
      const f = list.levels.get(l) && !on(lvl, 'w:isLgl') ? val(list.levels.get(l), 'w:numFmt') : 'decimal';
      return (FORMATS[f] || String)(now[l] ?? start(l));
    }).trim();
    return /^\d+[.)]?$/.test(text) && level === 0 ? `${parseInt(text, 10)}. ` : text ? `- ${text} ` : '- ';
  };
}

export async function docxBlocks(bytes) {
  if (bytes[0] === 0xd0 && bytes[1] === 0xcf) throw new ElnError('this Word file is locked with a password, or it is an old .doc. Save it as .docx without a password and try again', 'not_docx');
  let files;
  try {
    files = await parts(bytes, ['word/document.xml', 'word/styles.xml', 'word/numbering.xml', 'word/footnotes.xml', 'word/endnotes.xml', 'word/_rels/document.xml.rels']);
  } catch (e) { files = {}; }
  if (!files['word/document.xml']) throw new ElnError('this is not a Word file (.docx) that can be read. Open it in Word and save it again as .docx', 'not_docx');
  const read = (name) => (files[name] ? parseXml(files[name]) : null);
  const body = find(read('word/document.xml'), 'w:body');
  const lost = { pictures: 0, symbols: 0, struck: 0, objects: 0, deleted: 0 };

  const styles = new Map(kids(find(read('word/styles.xml') || { kids: [] }, 'w:styles'), 'w:style').map((s) => [s.attrs['w:styleId'], s]));
  const styleChain = (id) => { const out = []; for (let s = styles.get(id); s && out.length < 12; s = styles.get(val(s, 'w:basedOn'))) out.push(s); return out; };
  const links = new Map(kids(kid(read('word/_rels/document.xml.rels') || { kids: [] }, 'Relationships'), 'Relationship').map((r) => [r.attrs.Id, r.attrs.Target]));
  const label = numbering(read('word/numbering.xml'));
  const footnotes = [];

  /** The words of one paragraph. Text boxes inside it are paragraphs of their own: they go to `boxes`. */
  function words(p, boxes, marks = true) {
    const runs = [];
    const add = (text, how = '') => { const last = runs[runs.length - 1]; if (last && last.how === how) last.text += text; else runs.push({ text, how }); };
    const visit = (n) => {
      for (const k of n.kids) {
        if (typeof k === 'string') continue;
        if (k.name === 'w:del' || k.name === 'w:moveFrom') { lost.deleted += 1; continue; }
        if (['w:pPr', 'mc:Fallback', 'w:instrText'].includes(k.name)) continue;
        if (k.name === 'w:hyperlink') {
          const at = runs.length;
          const url = links.get(k.attrs['r:id']) || '';
          runs.push({ text: '', how: 'link' });
          visit(k);
          const text = runs.splice(at).map((r) => r.text).join('');
          add(/^https?:\/\/[^\s)]+$/.test(url) && marks && text && !/[[\]]/.test(text) ? (text === url ? text : `[${text}](${url})`) : text, 'link');
          continue;
        }
        if (k.name === 'm:t') { add(k.kids.join('')); continue; }
        if (k.name === 'm:oMath') lost.objects += 1;
        if (k.name !== 'w:r') { visit(k); continue; }
        const pr = kid(k, 'w:rPr');
        if (pr && on(pr, 'w:vanish')) continue;
        const fonts = kid(pr, 'w:rFonts');
        const symbolFont = fonts && /^symbol$/i.test(fonts.attrs['w:ascii'] || '');
        const height = val(pr, 'w:vertAlign');
        const struck = pr && (on(pr, 'w:strike') || on(pr, 'w:dstrike'));
        const how = !marks ? '' : struck ? '~~' : on(pr || { kids: [] }, 'w:b') ? '**' : on(pr || { kids: [] }, 'w:i') ? '*' : '';
        const put = (t) => add(height === 'superscript' ? raised(t) : height === 'subscript' ? lowered(t) : t, how);
        const piece = (x) => {
          for (const t of x.kids) {
            if (typeof t === 'string') continue;
            if (t.name === 'w:t') { if (struck) lost.struck += 1; put(symbolFont ? symbols(t.kids.join(''), lost) : t.kids.join('')); }
            else if (t.name === 'w:tab') add(' ', how);
            else if (t.name === 'w:br' || t.name === 'w:cr') { if (t.attrs['w:type'] !== 'page') add('\n', how); }
            else if (t.name === 'w:noBreakHyphen') add('-', how);
            else if (t.name === 'w:sym') {
              const c = String.fromCodePoint(parseInt(t.attrs['w:char'], 16) || 63);
              if (/^symbol$/i.test(t.attrs['w:font'] || '')) put(symbols(c, lost)); else { lost.symbols += 1; put('[?]'); }
            } else if (t.name === 'w:footnoteReference' || t.name === 'w:endnoteReference') {
              footnotes.push([t.name.includes('foot') ? 'word/footnotes.xml' : 'word/endnotes.xml', t.attrs['w:id']]);
              add(` [note ${footnotes.length}]`, how);
            } else if (['w:drawing', 'w:pict', 'w:object', 'mc:AlternateContent', 'mc:Choice'].includes(t.name)) {
              if (t.name === 'mc:AlternateContent') { piece({ kids: kid(t, 'mc:Choice') ? [kid(t, 'mc:Choice')] : (kid(t, 'mc:Fallback') || { kids: [] }).kids }); continue; }
              if (t.name === 'mc:Choice') { piece(t); continue; }
              const box = find(t, 'w:txbxContent');
              if (box) boxes.push(box);
              else if (t.name === 'w:object') lost.objects += 1;
              else lost.pictures += 1;
            }
          }
        };
        piece(k);
      }
    };
    visit(p);
    /* marks go around the words, not the spaces beside them; a * in the text would be read as a mark */
    return runs.map(({ text, how }) => (!how || how === 'link' || !text.trim() || text.includes('*') ? text
      : text.split('\n').map((l) => l.replace(/^(\s*)([\s\S]*?)(\s*)$/, (_, a, t, b) => (t ? a + how + t + how + b : l))).join('\n'))).join('')
      .replace(/\u00a0/g, ' ').replace(/[ \t]+/g, ' ').replace(/ ?\n ?/g, '\n').trim();
  }

  function* paragraphs(n) {
    for (const k of n.kids) {
      if (typeof k === 'string' || ['w:del', 'w:moveFrom', 'w:sectPr'].includes(k.name)) continue;
      if (k.name === 'w:p' || k.name === 'w:tbl') yield k; else yield* paragraphs(k);
    }
  }

  function list(p) {
    const pr = kid(p, 'w:pPr');
    const chain = styleChain(val(pr, 'w:pStyle') ?? '');
    const from = [pr, ...chain.map((s) => kid(s, 'w:pPr'))].filter(Boolean);
    const num = from.map((x) => kid(x, 'w:numPr')).filter(Boolean);
    const id = num.map((x) => val(x, 'w:numId')).find((x) => x !== undefined);
    const level = num.map((x) => val(x, 'w:ilvl')).find((x) => x !== undefined) || '0';
    const names = chain.map((s) => (val(s, 'w:name') || '').toLowerCase());
    const outline = from.map((x) => val(x, 'w:outlineLvl')).find((x) => x !== undefined);
    const named = names.map((x) => /^heading (\d)$/.exec(x)).find(Boolean);
    return { id: id && id !== '0' ? id : null, level: Number(level), title: names[0] === 'title', toc: /^toc /.test(names[0] || ''),
      heading: named ? Number(named[1]) : outline !== undefined && Number(outline) < 9 ? Number(outline) + 1 : 0 };
  }

  function blocksOf(n, inCell = false) {
    const out = [];
    for (const p of paragraphs(n)) {
      if (p.name === 'w:tbl') {
        const rows = kids(p, 'w:tr').map((tr) => [...cells(tr)]);
        if (rows.length === 1 && rows[0].length === 1) out.push(...blocksOf(rows[0][0], inCell)); // a frame around text
        else out.push(...tableBlock(rows, inCell));
        continue;
      }
      const boxes = [];
      const text = words(p, boxes);
      const { id, level, title, toc, heading } = list(p);
      if (text && !toc) {
        const bare = text.replace(/\*\*/g, '');
        if (title || heading) out.push({ heading: title ? 0 : heading, text: bare.replace(/\n/g, ' '), title });
        else if (id) out.push({ item: label(id, level), depth: level, text });
        /* a short line all in bold is what many people use as a heading */
        else if (!inCell && /^\*\*[^*]+\*\*:?$/.test(text) && bare.length <= 80 && !/[.!]$/.test(bare) && !text.includes('\n')) out.push({ heading: 9, text: bare });
        else out.push({ text });
      }
      for (const b of boxes) out.push(...blocksOf(b, inCell));
    }
    return out;
  }
  function* cells(tr) {
    for (const k of tr.kids) {
      if (k.name === 'w:tc') {
        yield k;
        for (let extra = Number(val(kid(k, 'w:tcPr'), 'w:gridSpan') || 1); extra > 1; extra--) yield { kids: [] };
      } else if (k.name === 'w:sdt') yield* cells(kid(k, 'w:sdtContent') || { kids: [] });
    }
  }
  function tableBlock(rows, inCell) {
    const flat = rows.map((r) => r.map((c) => blocksOf(c, true).map((b) => (b.item && b.item !== '- ' ? b.item.replace(/^- /, '') : '') + b.text).join('; ').replace(/\n/g, '; ')));
    if (inCell) return [{ text: flat.map((r) => r.filter(Boolean).join(', ')).join('; ') }];
    const width = Math.max(0, ...flat.map((r) => r.length));
    if (!flat.some((r) => r.some(Boolean))) return [];
    const line = (r) => `| ${Array.from({ length: width }, (_, i) => (r[i] || '').replaceAll('|', '\\|')).join(' | ')} |`;
    return [{ table: [line(flat[0]), `|${'---|'.repeat(width)}`, ...flat.slice(1).map(line)].join('\n') }];
  }

  const blocks = blocksOf(body);
  if (footnotes.length) {
    blocks.push({ heading: 9, text: 'Notes' });
    for (let i = 0; i < footnotes.length; i++) {
      const [file, id] = footnotes[i];
      const root = read(file);
      const note = root && kids(root.kids.find((k) => k.name), file.includes('foot') ? 'w:footnote' : 'w:endnote').find((x) => x.attrs['w:id'] === id);
      blocks.push({ item: '- ', depth: 0, text: `[note ${i + 1}] ${note ? blocksOf(note).map((b) => b.text || '').join(' ') : ''}` });
    }
  }
  const many = (n, one, more) => `${n} ${n === 1 ? one : more}`;
  return { blocks, notes: [
    lost.pictures && `${many(lost.pictures, 'picture was', 'pictures were')} left out.`,
    lost.objects && `${many(lost.objects, 'equation or embedded object', 'equations or embedded objects')} may be incomplete.`,
    lost.symbols && `${many(lost.symbols, 'special character', 'special characters')} could not be read and ${lost.symbols === 1 ? 'is' : 'are'} written [?].`,
    lost.struck && 'Crossed-out text is kept between ~~ and ~~.',
    lost.deleted && 'The file has tracked changes: text marked as deleted was left out, text marked as added was kept.',
  ].filter(Boolean) };
}

/** Text files as people save them: UTF-8, UTF-16 with its mark, or the older Windows encoding. */
export function readableText(bytes) {
  const [a, b] = bytes;
  if ((a === 0xff && b === 0xfe) || (a === 0xfe && b === 0xff)) return new TextDecoder(a === 0xff ? 'utf-16le' : 'utf-16be').decode(bytes);
  try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch (e) { return new TextDecoder('windows-1252').decode(bytes); }
}

export function blocksToMarkdown(blocks) {
  let out = '';
  let before = null;
  for (const b of blocks) {
    /* a line that starts with > or # is words here ("> 90 % confluent"), not a mark */
    const lines = b.table || b.raw ? [b.table || b.raw] : b.text.split('\n').filter(Boolean).map((l) => l.replace(/^(?=[>#])/, '\\'));
    if (!lines.length) continue;
    const pad = '   '.repeat(Math.min(b.depth || 0, 6));
    const text = b.heading !== undefined ? `${'#'.repeat(b.heading === 9 ? 3 : b.heading || 1)} ${b.text}` : b.item
      ? `${pad}${b.item}${b.text.split('\n').filter(Boolean).join(`\n\n${pad}   `)}` : lines.join('\n\n');
    out += (before === null ? '' : before.item && b.item ? '\n' : '\n\n') + text;
    before = b;
  }
  return out;
}
