/* What is on the first page of a PDF, as numbers: its size, how large the text is, how thin the lines are, and the
   resolution of the pictures. Nothing is drawn. It reads the drawing instructions the way a printer would, and says so
   when a part cannot be read (a password, an unusual packing), so that nothing is claimed about it. */

const latin1 = (bytes) => { let s = ''; for (let i = 0; i < bytes.length; i += 32768) s += String.fromCharCode(...bytes.subarray(i, i + 32768)); return s; };
const MOST = 80000000;

async function inflate(bytes) {
  const stream = new DecompressionStream('deflate');
  const writer = stream.writable.getWriter();
  writer.write(bytes).catch(() => {});
  writer.close().catch(() => {});
  const reader = stream.readable.getReader();
  let out = '';
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done || out.length > MOST) break;
      out += latin1(value);
    }
  } catch (e) { /* bytes after the end of the packed part */ }
  reader.cancel().catch(() => {});
  return out;
}

/** The data as text that some programs write it in (ASCII85) back into bytes. */
function ascii85(s) {
  const out = [];
  let group = [];
  const flush = (n) => { let v = 0; for (let i = 0; i < 5; i++) v = v * 85 + (group[i] ?? 84); for (let i = 0; i < n; i++) out.push(Math.floor(v / 256 ** (3 - i)) & 255); group = []; };
  for (const c of s.replace(/^\s*<~/, '')) {
    if (c === '~') break;
    if (c === 'z' && !group.length) out.push(0, 0, 0, 0);
    else if (c >= '!' && c <= 'u') { group.push(c.charCodeAt(0) - 33); if (group.length === 5) flush(4); }
  }
  if (group.length > 1) flush(group.length - 1);
  return Uint8Array.from(out);
}

/* ---- the language: names are { name }, references { ref }, strings { text }, dictionaries Map, operators { op } ---- */

const SPACE = /[\x00\t\n\f\r ]/;
const END = /[\x00\t\n\f\r ()<>[\]{}/%]/;

class Reader {
  constructor(s, at = 0) { this.s = s; this.i = at; }

  skip() {
    const { s } = this;
    while (this.i < s.length) {
      if (SPACE.test(s[this.i])) this.i += 1;
      else if (s[this.i] === '%') { while (this.i < s.length && s[this.i] !== '\n' && s[this.i] !== '\r') this.i += 1; } else return;
    }
  }

  /** The next thing, or undefined at the end. */
  next() {
    this.skip();
    const { s } = this;
    if (this.i >= s.length) return undefined;
    const c = s[this.i];
    if (c === '/') {
      const from = ++this.i;
      while (this.i < s.length && !END.test(s[this.i])) this.i += 1;
      return { name: s.slice(from, this.i).replace(/#([0-9a-f]{2})/gi, (_, h) => String.fromCharCode(parseInt(h, 16))) };
    }
    if (c === '(') return { text: this.string() };
    if (c === '<' && s[this.i + 1] === '<') { this.i += 2; return this.dict(); }
    if (c === '<') {
      const to = s.indexOf('>', this.i);
      const hex = s.slice(this.i + 1, to < 0 ? s.length : to).replace(/\s/g, '');
      this.i = to < 0 ? s.length : to + 1;
      return { text: hex.replace(/..?/g, (h) => String.fromCharCode(parseInt(h.padEnd(2, '0'), 16) || 0)), hex: true };
    }
    if (c === '[') {
      this.i += 1;
      const out = [];
      for (;;) {
        this.skip();
        if (this.i >= s.length) return out;
        if (s[this.i] === ']') { this.i += 1; return out; }
        this.push(out, this.next());
      }
    }
    if (c === '>' || c === ']' || c === ')' || c === '{' || c === '}') { this.i += s.startsWith('>>', this.i) ? 2 : 1; return { op: c }; }
    const from = this.i;
    while (this.i < s.length && !END.test(s[this.i])) this.i += 1;
    const word = s.slice(from, this.i);
    return /^[+-]?(\d+\.?\d*|\.\d+)$/.test(word) ? Number(word) : /^[+-]?[\d.-]+$/.test(word) ? parseFloat(word) || 0 : { op: word };
  }

  /** `12 0 R` arrives as two numbers and an R: they are one reference. */
  push(out, v) {
    if (v && v.op === 'R' && out.length > 1 && typeof out[out.length - 2] === 'number') { out.pop(); out.push({ ref: out.pop() }); } else out.push(v && ['true', 'false', 'null'].includes(v.op) ? { true: true, false: false, null: null }[v.op] : v);
  }

  dict() {
    const items = [];
    for (;;) {
      this.skip();
      if (this.i >= this.s.length) break;
      if (this.s.startsWith('>>', this.i)) { this.i += 2; break; }
      this.push(items, this.next());
    }
    const out = new Map();
    for (let k = 0; k + 1 < items.length; k += 2) if (items[k] && items[k].name !== undefined) out.set(items[k].name, items[k + 1]);
    return out;
  }

  string() {
    const { s } = this;
    let depth = 0, out = '';
    for (; this.i < s.length; this.i++) {
      const c = s[this.i];
      if (c === '\\') {
        const m = /^[0-7]{1,3}/.exec(s.slice(this.i + 1, this.i + 4));
        if (m) { out += String.fromCharCode(parseInt(m[0], 8) & 255); this.i += m[0].length; } else {
          this.i += 1;
          const e = s[this.i];
          if (e === '\r' && s[this.i + 1] === '\n') this.i += 1;
          else if (e !== '\n' && e !== '\r') out += { n: '\n', r: '\r', t: '\t', b: '\b', f: '\f' }[e] ?? e;
        }
      } else if (c === '(') { if (depth++) out += c; } else if (c === ')') { if (!--depth) { this.i += 1; return out; } out += c; } else out += c;
    }
    return out;
  }
}

class Pdf {
  constructor(bytes) {
    this.bytes = bytes;
    this.s = latin1(bytes);
    this.at = new Map(); // number -> where it stands in the file
    this.known = new Map();
    this.fonts = new Map();
    for (const m of this.s.matchAll(/(?:^|[\s>])(\d{1,8})\s+\d{1,5}\s+obj\b/g)) this.at.set(Number(m[1]), m.index + m[0].length); // a later version replaces an earlier one
  }

  /** Objects that are packed together inside another one. */
  async open() {
    for (const [n, from] of [...this.at].sort((a, b) => a[1] - b[1])) {
      if (!/^\s*<<[\s\S]{0,400}?\/Type\s*\/ObjStm\b/.test(this.s.slice(from, from + 500))) continue;
      const o = this.object(n);
      const text = await this.data(o);
      if (text === null) continue;
      const r = new Reader(text);
      const heads = [];
      for (let k = 0; k < (this.get(o.dict.get('N')) || 0); k++) heads.push([r.next(), r.next()]);
      for (const [num, off] of heads) if (typeof num === 'number' && !(this.at.get(num) > from)) this.known.set(num, { value: new Reader(text, (this.get(o.dict.get('First')) || 0) + off).next() });
    }
  }

  object(n) {
    if (this.known.has(n)) return this.known.get(n);
    if (!this.at.has(n)) return null;
    const r = new Reader(this.s, this.at.get(n));
    const value = r.next();
    const o = { value };
    this.known.set(n, o);
    if (value instanceof Map) {
      r.skip();
      if (this.s.startsWith('stream', r.i)) {
        o.dict = value;
        o.from = r.i + 6 + (this.s[r.i + 6] === '\r' ? 1 : 0) + (this.s[r.i + 6] === '\n' || this.s[r.i + 7] === '\n' ? 1 : 0);
      }
    }
    return o;
  }

  get(v) {
    for (let k = 0; k < 20 && v && v.ref !== undefined; k++) { const o = this.object(v.ref); v = o ? o.value : null; }
    return v;
  }

  /** The unpacked data of a stream, or null when it is packed in a way this does not read. */
  async data(o) {
    if (!o || o.from === undefined) return null;
    const filters = [].concat(this.get(o.dict.get('Filter')) ?? []).map((f) => (this.get(f) || {}).name);
    const length = this.get(o.dict.get('Length'));
    let to = typeof length === 'number' ? o.from + length : -1;
    if (to < 0 || !/^\s*endstream/.test(this.s.slice(to, to + 20))) to = this.s.indexOf('endstream', o.from);
    if (to < 0) return null;
    let packed = this.bytes.subarray(o.from, to);
    if (['ASCII85Decode', 'A85'].includes(filters[0])) { packed = ascii85(this.s.slice(o.from, to)); filters.shift(); }
    if (!filters.length) return latin1(packed);
    if (filters.length > 1 || !['FlateDecode', 'Fl'].includes(filters[0]) || (this.get(o.dict.get('DecodeParms')) instanceof Map && (this.get(this.get(o.dict.get('DecodeParms')).get('Predictor')) || 1) > 1)) return null;
    return inflate(packed);
  }

  /** What the letters of a font are: a function from the bytes in the drawing to words, '' when the PDF does not say. */
  async letters(font) {
    const plain = (s) => (/^[\x20-\x7e]+$/.test(s) ? s : '');
    if (!(font instanceof Map)) return plain;
    const to = font.get('ToUnicode');
    const map = to && to.ref !== undefined ? await this.data(this.object(to.ref)) : null;
    const two = (this.get(font.get('Subtype')) || {}).name === 'Type0';
    if (!map) return two ? () => '' : plain;
    const table = new Map();
    const num = (x) => [...x.text].reduce((n, c) => n * 256 + c.charCodeAt(0), 0);
    const word = (x, add = 0) => { let s = ''; for (let i = 0; i + 1 < x.text.length; i += 2) s += String.fromCharCode(x.text.charCodeAt(i) * 256 + x.text.charCodeAt(i + 1) + (i + 3 > x.text.length - 1 ? add : 0)); return s; };
    for (const [, kind, body] of map.matchAll(/beginbf(char|range)([\s\S]*?)endbf/g)) {
      const r = new Reader(body);
      for (;;) {
        const a = r.next();
        const b = r.next();
        if (!a || !b || a.text === undefined) break;
        if (kind === 'char') { if (b.text !== undefined) table.set(num(a), word(b)); continue; }
        const c = r.next();
        if (!c || b.text === undefined) break;
        for (let i = num(a), k = 0; i <= num(b) && k < 65536; i++, k++) { const w = Array.isArray(c) ? c[k] && word(c[k]) : word(c, k); if (w) table.set(i, w); }
      }
    }
    return (s) => { let out = ''; for (let i = 0; i < s.length; i += two ? 2 : 1) out += table.get(two ? s.charCodeAt(i) * 256 + s.charCodeAt(i + 1) : s.charCodeAt(i)) || ''; return out.replace(/[\x00-\x1f]/g, ''); };
  }

  /** The first page, with what it takes from the folders of pages above it. */
  page() {
    let node = null;
    const roots = [...this.s.matchAll(/\/Root\s+(\d+)\s+\d+\s+R/g)].map((m) => Number(m[1])).reverse();
    for (const n of roots) { const c = this.get({ ref: n }); if (c instanceof Map && c.has('Pages')) { node = this.get(c.get('Pages')); break; } }
    const found = new Map();
    for (let k = 0; k < 50 && node instanceof Map; k++) {
      for (const key of ['Resources', 'MediaBox', 'CropBox', 'UserUnit', 'Rotate']) if (node.has(key)) found.set(key, this.get(node.get(key)));
      const kids = this.get(node.get('Kids'));
      if (!Array.isArray(kids)) return { node, found };
      if (k === 0) this.pages = this.get(node.get('Count')) || 1;
      node = kids.map((x) => this.get(x)).find((x) => x instanceof Map && this.get(x.get('Count')) !== 0);
    }
    return null;
  }
}

const times = (m, n) => [m[0] * n[0] + m[1] * n[2], m[0] * n[1] + m[1] * n[3], m[2] * n[0] + m[3] * n[2], m[2] * n[1] + m[3] * n[3], m[4] * n[0] + m[5] * n[2] + n[4], m[4] * n[1] + m[5] * n[3] + n[5]];
const PAINTS = new Set(['S', 's', 'B', 'B*', 'b', 'b*']);

async function run(pdf, text, resources, ctm, out, depth) {
  const r = new Reader(text);
  let args = [];
  let g = { ctm, line: 1, size: 0, hidden: false, words: (s) => s, ...(out.start || {}) };
  g.ctm = ctm;
  const kept = [];
  let tm = [1, 0, 0, 1, 0, 0];
  let fresh = true; // the next words start a new line
  let drawn = false; // a path with something in it
  const part = (kind, name) => { const d = pdf.get((resources || new Map()).get(kind)); return d instanceof Map ? d.get(name) : undefined; };
  const show = (list) => {
    const raw = list.filter((x) => x && x.text !== undefined).map((x) => x.text).join('');
    if (g.hidden || !raw) return;
    const words = list.map((x) => (x && x.text !== undefined ? g.words(x.text) : x < -180 ? ' ' : '')).join(''); // a wide step is a space
    const m = times(tm, g.ctm);
    const pt = Math.abs(g.size) * Math.hypot(m[2], m[3]); // the height: condensed letters are narrower, not smaller
    const last = out.text[out.text.length - 1];
    if (!fresh && last && Math.abs(last.pt - pt) < 0.01) last.words += words; // the same line, in several pieces
    else if (words.trim() || /[^\x00 ]/.test(raw)) { out.text.push({ pt, words }); fresh = false; }
  };
  for (;;) {
    const v = r.next();
    if (v === undefined) return;
    if (!v || v.op === undefined) { args.push(v); if (args.length > 2000) args = args.slice(-10); continue; }
    const op = v.op;
    const a = args;
    args = [];
    if (op === 'q') kept.push({ ...g });
    else if (op === 'Q') g = kept.pop() || g;
    else if (op === 'cm' && a.length >= 6) g.ctm = times(a.slice(-6), g.ctm);
    else if (op === 'w') g.line = a[a.length - 1];
    else if (op === 'gs') {
      const e = pdf.get(part('ExtGState', (a[0] || {}).name));
      if (e instanceof Map && typeof pdf.get(e.get('LW')) === 'number') g.line = pdf.get(e.get('LW'));
    } else if (op === 'BT') { tm = [1, 0, 0, 1, 0, 0]; fresh = true; } else if (op === 'Tm' && a.length >= 6) { tm = a.slice(-6); fresh = true; } else if (op === 'T*' || ((op === 'Td' || op === 'TD') && a[1])) fresh = true;
    else if (op === 'Tf') {
      g.size = a[a.length - 1];
      const font = part('Font', (a[0] || {}).name);
      const key = font && font.ref !== undefined ? font.ref : null;
      if (key === null || !pdf.fonts.has(key)) pdf.fonts.set(key, await pdf.letters(pdf.get(font)));
      g.words = pdf.fonts.get(key);
    }
    else if (op === 'Tr') g.hidden = a[a.length - 1] === 3 || a[a.length - 1] === 7;
    else if (op === 'Tj') show(a);
    else if (op === "'" || op === '"') { fresh = true; show(a.slice(-1)); }
    else if (op === 'TJ') show(Array.isArray(a[0]) ? a[0] : []);
    else if (op === 'l' || op === 'c' || op === 'v' || op === 'y' || op === 're') drawn = true;
    else if (PAINTS.has(op)) {
      if (drawn && typeof g.line === 'number') out.lines.push(g.line * Math.sqrt(Math.abs(g.ctm[0] * g.ctm[3] - g.ctm[1] * g.ctm[2])));
      drawn = false;
    } else if (op === 'n' || op === 'f' || op === 'F' || op === 'f*') drawn = false;
    else if (op === 'BI') {
      /* a small picture written into the instructions: its data is stepped over */
      const items = new Map();
      for (;;) { const k = r.next(); if (k === undefined || k.op === 'ID') break; items.set(k.name, r.next()); }
      const w = items.get('W') ?? items.get('Width');
      if (typeof w === 'number') out.images.push({ px: w, inches: Math.hypot(g.ctm[0], g.ctm[1]) / 72, mask: items.has('IM') || items.has('ImageMask') });
      const end = /[\s>]EI(?=[\s]|$)/g;
      end.lastIndex = r.i;
      const m = end.exec(text);
      r.i = m ? m.index + 3 : text.length;
    } else if (op === 'Do') {
      const ref = part('XObject', (a[0] || {}).name);
      const o = ref && ref.ref !== undefined ? pdf.object(ref.ref) : null;
      if (!o || !o.dict) continue;
      const kind = (pdf.get(o.dict.get('Subtype')) || {}).name;
      if (kind === 'Image') out.images.push({ px: pdf.get(o.dict.get('Width')), inches: Math.hypot(g.ctm[0], g.ctm[1]) / 72, mask: pdf.get(o.dict.get('ImageMask')) === true });
      else if (kind === 'Form' && depth < 12 && out.forms++ < 5000) {
        const inner = await pdf.data(o);
        if (inner === null) { out.partly = true; continue; }
        const m = pdf.get(o.dict.get('Matrix'));
        out.start = { line: g.line, size: g.size, hidden: g.hidden, words: g.words };
        await run(pdf, inner, pdf.get(o.dict.get('Resources')) || resources, Array.isArray(m) && m.length === 6 ? times(m.map((x) => pdf.get(x)), g.ctm) : g.ctm, out, depth + 1);
        out.start = null;
      }
    }
  }
}

/** -> { width_mm, height_mm, text: [{ pt, words }], lines: [pt], images: [{ px, inches }], pages, unread } ; unread says why the
    drawing could not be read, or could be read in part only. null when it is not a PDF. */
export async function readPdfPage(bytes) {
  if (!latin1(bytes.subarray(0, 1024)).includes('%PDF')) return null;
  const nothing = { width_mm: null, height_mm: null, text: [], lines: [], images: [], pages: 1 };
  if (bytes.length > MOST) return { ...nothing, unread: 'The PDF is too large to look into.' };
  const pdf = new Pdf(bytes);
  if (/\/Encrypt\s+\d+\s+\d+\s+R/.test(pdf.s)) return { ...nothing, unread: 'The PDF is protected.' };
  await pdf.open();
  const page = pdf.page();
  if (!page) return { ...nothing, unread: 'The page could not be found in the PDF.' };
  const box = [page.found.get('CropBox'), page.found.get('MediaBox')].map((b) => Array.isArray(b) && b.length === 4 && b.map((x) => pdf.get(x))).find((b) => b && b.every((x) => typeof x === 'number'));
  if (!box) return { ...nothing, unread: 'The PDF does not give the size of its page.' };
  const unit = page.found.get('UserUnit') || 1;
  const side = [Math.abs(box[2] - box[0]), Math.abs(box[3] - box[1])].map((x) => (x * unit * 25.4) / 72);
  if (Math.abs(page.found.get('Rotate') || 0) % 180 === 90) side.reverse();
  const out = { text: [], lines: [], images: [], forms: 0, partly: false };
  const pieces = [];
  for (const c of [].concat(Array.isArray(pdf.get(page.node.get('Contents'))) ? pdf.get(page.node.get('Contents')) : page.node.get('Contents') || [])) {
    const t = await pdf.data(c && c.ref !== undefined ? pdf.object(c.ref) : null);
    if (t === null) out.partly = true; else pieces.push(t);
  }
  await run(pdf, pieces.join('\n'), page.found.get('Resources'), [unit, 0, 0, unit, 0, 0], out, 0);
  return { width_mm: side[0], height_mm: side[1], text: out.text, lines: out.lines, images: out.images.filter((x) => !x.mask && x.px > 1 && x.inches > 0), pages: pdf.pages || 1, unread: out.partly ? 'A part of the PDF is packed in a way that could not be read.' : '' };
}
