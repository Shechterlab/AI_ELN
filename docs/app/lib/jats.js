/* The full text of a published paper, from the XML that Europe PMC and PubMed Central give out (JATS), as Markdown.
   No library: a small XML reader, then one function per kind of block. Pictures are not copied; a figure is its
   legend. Also the parts other tools need: the figure legends, the methods, the dates. */

import { strip } from './text.js';

const NAMED = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
const entities = (s) => s.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (all, e) => {
  if (e[0] !== '#') return NAMED[e] ?? all;
  const code = /^#x/i.test(e) ? parseInt(e.slice(2), 16) : Number(e.slice(1));
  return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
});

/** XML text -> { tag, attrs, children: [node | text] }. Comments, declarations and processing instructions are left out. */
export function parseXml(text) {
  const root = { tag: '', attrs: {}, children: [] };
  const stack = [root];
  const re = /<!--[\s\S]*?-->|<!\[CDATA\[([\s\S]*?)\]\]>|<\?[\s\S]*?\?>|<!DOCTYPE[^>[]*(?:\[[\s\S]*?\])?[^>]*>|<\/([^\s>]+)\s*>|<([^\s/>]+)((?:\s+[^\s=>/]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>|([^<]+)/g;
  for (const m of text.matchAll(re)) {
    const top = stack[stack.length - 1];
    if (m[1] !== undefined) top.children.push(m[1]);
    else if (m[2]) {
      let i = stack.length - 1;
      while (i > 0 && stack[i].tag !== m[2]) i -= 1;
      if (i > 0) stack.length = i;
    } else if (m[3]) {
      const node = { tag: m[3], attrs: {}, children: [] };
      for (const a of m[4].matchAll(/([^\s=]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) node.attrs[a[1]] = entities(a[2] ?? a[3]);
      top.children.push(node);
      if (!m[5]) stack.push(node);
    } else if (m[6]) top.children.push(entities(m[6]));
  }
  return root;
}

const isNode = (c) => typeof c !== 'string';
const kids = (n, ...tags) => (n ? n.children.filter((c) => isNode(c) && tags.includes(c.tag)) : []);
const kid = (n, ...tags) => kids(n, ...tags)[0] || null;
/** Every element below n with one of these tags; what is inside `skip` is not looked at. */
export function all(n, tags, skip = []) {
  const out = [];
  for (const c of n ? n.children : []) {
    if (!isNode(c) || skip.includes(c.tag)) continue;
    if (tags.includes(c.tag)) out.push(c);
    out.push(...all(c, tags, skip));
  }
  return out;
}
export const plainText = (n) => (typeof n === 'string' ? n : n ? n.children.map(plainText).join('') : '');
const oneLine = (s) => strip(s.replace(/[\s\u00a0]+/g, ' '));
/* in a reference the parts of a name can follow each other without a space */
const refText = (n) => (typeof n === 'string' ? n : /^(name|string-name)$/.test(n.tag) && n.children.every((c) => isNode(c) || !strip(c)) ? n.children.filter(isNode).map(plainText).join(' ') : n.children.map(refText).join(''));

/* also used for the abstracts, which come as HTML */
export const raised = (s) => mapped(s, SUP) ?? (s === 'TM' ? '™' : /^[®™©°∗†‡§#\s]*$/.test(s) ? s : `^${s}`);
export const lowered = (s) => mapped(s, SUB) ?? s;
const SUP = Object.fromEntries([...'0123456789+-−=()ni'].map((c, i) => [c, '⁰¹²³⁴⁵⁶⁷⁸⁹⁺⁻⁻⁼⁽⁾ⁿⁱ'[i]]));
const SUB = Object.fromEntries([...'0123456789+-−=()'].map((c, i) => [c, '₀₁₂₃₄₅₆₇₈₉₊₋₋₌₍₎'[i]]));
const mapped = (s, map) => ([...s].every((c) => map[c]) ? [...s].map((c) => map[c]).join('') : null);

/** Around the words, not the spaces next to them: '* text*' is not italic in Markdown. */
const wrap = (s, mark) => {
  const m = /^(\s*)([\s\S]*?)(\s*)$/.exec(s);
  return m[2] && !m[2].includes('*') ? m[1] + mark + m[2] + mark + m[3] : s;
};

function formula(n) {
  const [tex] = all(n, ['tex-math']);
  if (tex) {
    const t = plainText(tex);
    const body = /\\begin\{document\}([\s\S]*?)\\end\{document\}/.exec(t);
    return '`' + oneLine((body ? body[1] : t).replace(/^\s*\$\$?|\$\$?\s*$/g, '')).replaceAll('`', "'") + '`';
  }
  return oneLine(plainText(n));
}

function inline(n) {
  if (typeof n === 'string') return n.replace(/[\s\u00a0]+/g, ' ').replaceAll('*', '∗').replaceAll('`', "'");
  const inner = () => n.children.map(inline).join('');
  switch (n.tag) {
    case 'italic': return wrap(inner(), '*');
    case 'bold': return wrap(inner(), '**');
    case 'sup': {
      if (all(n, ['xref']).length) return inner();
      const s = inner();
      return raised(s);
    }
    case 'sub': { const s = inner(); return mapped(s, SUB) ?? s; }
    case 'xref': {
      const s = oneLine(inner());
      return n.attrs['ref-type'] === 'bibr' && /^[\d\s,–-]+$/.test(s) ? `[${s}]` : inner();
    }
    case 'ext-link': case 'uri': {
      const s = oneLine(inner());
      const href = n.attrs['xlink:href'] || '';
      return /^https?:\/\/[^\s)]+$/.test(href) && s && s !== href && !/^(https?:|www\.|doi:)/.test(s) ? `[${s.replace(/[[\]]/g, '')}](${href})` : s || href;
    }
    case 'inline-formula': case 'disp-formula': return formula(n);
    case 'break': case 'hr': return ' ';
    case 'inline-graphic': case 'graphic': case 'media': case 'object-id': case 'fn': return '';
    default: return inner();
  }
}
const words = (n) => strip((n ? inline(n) : '').replace(/ +/g, ' ').replaceAll('[[', '[').replaceAll(']]', ']'));

function tableText(wrapNode) {
  const [table] = all(wrapNode, ['table']);
  if (!table) return [];
  const grid = [];
  const held = new Map(); // column -> [rows left, text]: a cell that goes down over several rows
  for (const tr of all(table, ['tr'])) {
    const row = [];
    const place = () => { while (held.has(row.length)) { const h = held.get(row.length); if (--h[0] === 0) held.delete(row.length); row.push(h[1]); } };
    for (const c of kids(tr, 'td', 'th')) {
      place();
      const text = strip(blocks(c, 6).join(' ').replace(/\s+/g, ' ')).replaceAll('|', '\\|');
      const down = Math.min(Number(c.attrs.rowspan) || 1, 500);
      for (let i = 0; i < Math.min(Number(c.attrs.colspan) || 1, 60); i++) {
        if (down > 1) held.set(row.length, [down - 1, i ? '' : text]);
        row.push(i ? '' : text);
      }
    }
    place();
    if (row.length) grid.push(row);
  }
  if (!grid.length) return [];
  const width = Math.max(...grid.map((r) => r.length));
  const lineOf = (r) => `| ${Array.from({ length: width }, (_, i) => r[i] || '').join(' | ')} |`;
  return [[lineOf(grid[0]), `|${' --- |'.repeat(width)}`, ...grid.slice(1).map(lineOf)].join('\n')];
}

function legend(n) {
  const caption = kid(n, 'caption');
  const dot = (s) => (s && !/[.?!:]$/.test(s) ? s + '.' : s);
  let title = kid(caption, 'title');
  let rest = caption ? caption.children.filter((c) => isNode(c) && c !== title) : [];
  /* some publishers put the title of a figure in its first paragraph */
  if (!title && rest.length > 1 && rest[0].tag === 'p' && /^[^(].{8,200}[^.]$/.test(words(rest[0]))) [title, ...rest] = rest;
  return {
    label: words(kid(n, 'label')).replace(/[.:]\s*$/, '').replace(/^FIGURE\b/, 'Figure').replace(/^Fig\.?(?= )/, 'Figure').replaceAll('*', ''),
    title: dot(words(title).replaceAll('*', '')),
    text: rest.flatMap((c) => blocks({ tag: '', attrs: {}, children: [c] }, 6)),
  };
}
const legendText = (l) => [`**${[l.label && `${l.label}.`, l.title].filter(Boolean).join(' ') || 'Figure.'}**`, ...l.text];

const BLOCKS = new Set(['p', 'sec', 'list', 'fig', 'fig-group', 'table-wrap', 'table-wrap-group', 'disp-formula', 'disp-formula-group', 'boxed-text', 'disp-quote', 'def-list', 'supplementary-material',
  'statement', 'app', 'app-group', 'ack', 'notes', 'title', 'verse-group', 'array', 'code', 'preformat', 'floats-group', 'glossary']);

/** The blocks inside an element, as Markdown paragraphs. A paragraph that holds a list or a figure is cut around it. */
function blocks(n, level) {
  const out = [];
  let run = [];
  const flush = () => { const t = strip(run.map(inline).join('').replace(/ +/g, ' ').replaceAll('[[', '[').replaceAll(']]', ']')); if (t) out.push(t.replace(/^(#+\s|>|\d+\.\s|[-+]\s)/, '\\$1')); run = []; };
  for (const c of n.children) {
    if (!isNode(c) || !BLOCKS.has(c.tag)) { run.push(c); continue; }
    flush();
    if (c.tag === 'title') out.push(`${'#'.repeat(Math.min(level, 6))} ${words(c).replaceAll('*', '') || 'Untitled'}`);
    else if (c.tag === 'sec' || c.tag === 'app' || c.tag === 'ack' || c.tag === 'notes' || c.tag === 'glossary') out.push(...section(c, level));
    else if (c.tag === 'fig') out.push(...legendText(legend(c)));
    else if (c.tag === 'table-wrap') {
      const l = legend(c);
      if (l.label || l.title) out.push(...legendText(l));
      out.push(...tableText(c));
      for (const f of kids(c, 'table-wrap-foot')) out.push(...all(f, ['p']).map(words).filter(Boolean));
    } else if (c.tag === 'list') {
      const numbered = /order|number|alpha|roman/.test(c.attrs['list-type'] || '');
      out.push(kids(c, 'list-item').map((item, i) => {
        const [first = '', ...rest] = blocks({ ...item, children: item.children.filter((x) => !isNode(x) || x.tag !== 'label') }, 6);
        return [`${numbered ? `${i + 1}.` : '-'} ${first}`, ...rest].join('\n');
      }).join('\n'));
    } else if (c.tag === 'disp-formula') out.push(formula(c));
    else if (c.tag === 'supplementary-material') { const l = legend(c); if (l.label || l.title) out.push(...legendText(l)); } else out.push(...blocks(c, level));
  }
  flush();
  return out;
}

function section(sec, level) {
  const title = kid(sec, 'title');
  const inner = blocks({ ...sec, children: sec.children.filter((c) => c !== title && !(isNode(c) && c.tag === 'label')) }, level + 1);
  if (!inner.length) return [];
  const name = title ? words(title).replaceAll('*', '') : sec.tag === 'ack' ? 'Acknowledgements' : '';
  return name ? [`${'#'.repeat(Math.min(level, 6))} ${name}`, ...inner] : inner;
}

function reference(ref, i) {
  const c = kid(ref, 'mixed-citation', 'element-citation', 'citation', 'nlm-citation') || all(ref, ['mixed-citation', 'element-citation'])[0];
  if (!c) return '';
  const doi = all(c, ['pub-id']).find((x) => x.attrs['pub-id-type'] === 'doi');
  let text;
  if (c.tag === 'mixed-citation' && c.children.some((x) => !isNode(x) && /[.,;]/.test(x))) {
    text = oneLine(c.children.filter((x) => !isNode(x) || x.tag !== 'pub-id').map(refText).join('')).replace(/[\s;,]*(doi|pmid|pmcid)?[:\s.]*$/i, '');
  } else {
    const names = all(c, ['name', 'collab', 'string-name']).filter((x, k, l) => !l.slice(0, k).some((y) => all(y, ['name']).includes(x)))
      .map((x) => oneLine(x.tag === 'name' ? `${plainText(kid(x, 'surname'))} ${plainText(kid(x, 'given-names'))}` : plainText(x)));
    const part = (t) => oneLine(plainText(kid(c, t)));
    const pages = part('elocation-id') || [part('fpage'), part('lpage')].filter(Boolean).join('-');
    text = [names.length > 6 ? `${names.slice(0, 6).join(', ')}, et al` : names.join(', '), part('article-title') || part('data-title') || part('part-title'),
      [part('source'), part('year'), [part('volume'), pages].filter(Boolean).join(':')].filter(Boolean).join(' ')].filter(Boolean).map((s) => s.replace(/\.$/, '')).join('. ');
  }
  if (!text) return '';
  return `${i + 1}. ${text.replace(/\.$/, '')}.${doi && !text.includes(oneLine(plainText(doi))) ? ` https://doi.org/${oneLine(plainText(doi)).replace(/^https?:\/\/(dx\.)?doi\.org\//, '')}` : ''}`;
}

const isoOf = (d) => {
  const at = (t) => oneLine(plainText(kid(d, t)));
  return /^\d{4}$/.test(at('year')) && /^\d{1,2}$/.test(at('month')) && /^\d{1,2}$/.test(at('day')) ? `${at('year')}-${at('month').padStart(2, '0')}-${at('day').padStart(2, '0')}` : '';
};

/** The paper as { markdown, legends: [{ label, title, text }], received, accepted, availability }. markdown is '' when the
    XML holds no text of the paper, which is what a publisher that does not allow it leaves. */
export function readJats(xml) {
  const [article] = all(parseXml(xml), ['article']);
  const body = kid(article, 'body');
  const back = kid(article, 'back');
  const front = kid(article, 'front');
  const none = { markdown: '', legends: [], received: '', accepted: '', availability: '' };
  if (!article || !body) return none;
  const floats = kid(article, 'floats-group');
  const heads = body.children.filter((c) => !(isNode(c) && c.tag === 'sec' && /^(ref-list|associated-data|contrib-info)$/.test(c.attrs['sec-type'] || '')));
  const text = [...blocks({ ...body, children: heads }, 2), ...(back ? blocks({ ...back, children: back.children.filter((c) => isNode(c) && ['sec', 'ack', 'app-group', 'app', 'notes', 'glossary'].includes(c.tag)) }, 2) : [])];
  if (!text.length) return none;
  if (floats) { const f = blocks(floats, 3); if (f.length) text.push('## Figures and tables', ...f); }
  const refs = all(article, ['ref'], ['sub-article', 'response']).map(reference).filter(Boolean);
  if (refs.length) text.push('## References', refs.join('\n'));
  const dates = {};
  for (const d of all(front, ['date'])) if (d.attrs['date-type']) dates[d.attrs['date-type']] = isoOf(d);
  const markdown = text.join('\n\n') + '\n';
  return {
    markdown,
    legends: all({ children: [body, back, floats].filter(Boolean) }, ['fig']).map(legend).filter((l) => l.label || l.title),
    received: dates.received || '', accepted: dates.accepted || '',
    availability: availabilityIn(markdown),
  };
}

/** The headings of a Markdown text, each with the text up to the next heading of the same or a higher level. */
function outline(md) {
  const lines = md.split('\n');
  const heads = lines.map((l, i) => { const m = /^(#{1,6}) (.+)$/.exec(l); return m && { level: m[1].length, title: strip(m[2]), at: i }; }).filter(Boolean);
  return heads.map((h, k) => {
    const next = heads.slice(k + 1).find((x) => x.level <= h.level);
    const end = next ? next.at : lines.length;
    const own = lines.slice(h.at + 1, heads[k + 1] ? heads[k + 1].at : lines.length).join('\n');
    return { ...h, end, own: strip(own), text: strip(lines.slice(h.at + 1, end).join('\n')) };
  });
}

const RE_METHODS = /^(\d+\.?\s*)?(star\s*[★*∗]?\s*)?(online\s+)?((materials?|patients?|subjects?)(,| and| &)\s+)?(methods?|experimental (procedures?|section|methods?)|materials|methodology)( (and|&) (materials?|protocols?))?$/i;
const NOT_METHODS = /^(key resources?( table)?|resource availability|lead contact|materials availability|data (and code )?availability.*|contact for .*|ethics.*|.*consent.*)$/i;

/** The parts of the methods of a paper: [{ title, text }]. A heading with no text of its own (METHOD DETAILS) is not one. */
export function methodsIn(md) {
  const heads = outline(md);
  const top = heads.find((h) => RE_METHODS.test(h.title));
  if (!top) return [];
  const under = heads.filter((h) => h.at > top.at && h.at < top.end && h.own && !NOT_METHODS.test(h.title));
  /* a part inside another one that has text of its own comes with it */
  const out = under.filter((h) => !under.some((o) => o.at < h.at && h.at < o.end));
  return (out.length ? out : top.own ? [top] : []).map((h) => ({ title: h.title, text: h.text.replace(/^(#+) /gm, (_, m) => `${'#'.repeat(Math.max(3, Math.min(6, m.length)))} `) }));
}

function availabilityIn(md) {
  const h = outline(md).find((x) => /^data (and (code|materials?|software) )?(availability|access\w*)/i.test(x.title));
  return h ? h.text : '';
}

/** One named section of a paper's text, e.g. 'Methods', 'Results', or the title of a part of them. */
export function sectionIn(md, name) {
  const heads = outline(md);
  const wanted = name.toLowerCase();
  const h = (/^(materials and )?methods?$/.test(wanted) && heads.find((x) => RE_METHODS.test(x.title)))
    || heads.find((x) => x.title.toLowerCase() === wanted) || heads.find((x) => x.title.toLowerCase().includes(wanted));
  return h ? { title: h.title, text: h.text } : null;
}
export const headingsIn = (md) => outline(md).filter((h) => h.level <= 4 && h.title !== 'References').map((h) => `${'  '.repeat(Math.max(0, h.level - 2))}${h.title}`);
