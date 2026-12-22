/* Which paper a PDF is. The text of a PDF is not read here; what is looked for is its DOI, which a publisher writes into
   the file's properties, into a link, or on every page. The file's name is used too. */

import { stem } from './text.js';

const DOI = /10\.\d{4,9}\/[^\s"<>\\{}|^`[\]]+/g;
/** A DOI without the full stop, bracket or comma that followed it in a sentence. */
export function trimDoi(s) {
  let d = s.replace(/[.,;:'"\u2019\u201d]+$/, '');
  while (/[)\]]$/.test(d) && (d.match(/\(/g) || []).length < (d.match(/\)/g) || []).length) d = d.slice(0, -1).replace(/[.,;:]+$/, '');
  return d;
}
const latin1 = (bytes) => { let s = ''; for (let i = 0; i < bytes.length; i += 32768) s += String.fromCharCode(...bytes.subarray(i, i + 32768)); return s; };

/** What can be unpacked of a compressed part, as text. Bytes after its end are ignored. */
async function unpack(bytes) {
  const stream = new DecompressionStream('deflate');
  const writer = stream.writable.getWriter();
  writer.write(bytes).catch(() => {});
  writer.close().catch(() => {});
  const reader = stream.readable.getReader();
  let out = '';
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done || out.length > 8000000) break;
      out += latin1(value);
    }
  } catch (e) { /* the end of the data was before the end of the bytes */ }
  return out;
}

const literal = (s) => s.replace(/\\(\d{1,3}|\r?\n|.)/g, (_, c) => (/^\d/.test(c) ? String.fromCharCode(parseInt(c, 8) & 255) : { n: '\n', r: '', t: '\t' }[c] ?? c.trim()));
/** A string in the file's properties: (text), or UTF-16 written as text or as hexadecimal digits. */
function property(s) {
  const raw = s.startsWith('<') ? s.slice(1, -1).replace(/\s/g, '').replace(/../g, (h) => String.fromCharCode(parseInt(h, 16))) : literal(s.slice(1, -1));
  return raw.startsWith('\xfe\xff') ? raw.slice(2).replace(/([\s\S])([\s\S])/g, (_, a, b) => String.fromCharCode(a.charCodeAt(0) * 256 + b.charCodeAt(0))) : raw;
}

/** What a file name says: a DOI written into it, a PubMed ID, or the name a publisher gives its downloads. */
export function idsInName(file) {
  const name = stem(file.split('/').pop());
  const out = [];
  const doi = /10\.\d{4,9}(?:[/_\s-]|%2F)+\S+/i.exec(name);
  if (doi) out.push(doi[0].replace(/^(10\.\d{4,9})(?:[/_\s-]|%2F)+/i, '$1/'));
  let m = /PMC\d{5,}/i.exec(name);
  if (m) out.push(m[0].toUpperCase());
  m = /pmid[\s_:-]*(\d{5,9})/i.exec(name) || /^(\d{8})$/.exec(name);
  if (m) out.push(m[1]);
  if ((m = /^(journal\.p[a-z]{3}\.\d{7})/i.exec(name))) out.push(`10.1371/${m[1].toLowerCase()}`);
  if ((m = /^(s4\d{4}-\d{3}-\d{5}-[\dxwyz])/i.exec(name))) out.push(`10.1038/${m[1].toLowerCase()}`);
  if ((m = /^elife-?(\d{5,6})/i.exec(name))) out.push(`10.7554/eLife.${m[1]}`);
  if ((m = /^(\d{4}\.\d\d\.\d\d\.\d{6,8})/.exec(name))) out.push(`10.1101/${m[1]}`, `10.64898/${m[1]}`);
  return out;
}

/** The DOIs and PubMed IDs this PDF may have, the surest first. Each is still to be looked up. */
export async function pdfIds(name, bytes) {
  const file = latin1(bytes);
  if (!file.slice(0, 1024).includes('%PDF')) return idsInName(name);
  const sure = [];
  const seen = new Map();
  const count = (text) => { for (const m of text.match(DOI) || []) { 
    /* a figure's DOI (journal.pone.0057008.g001, eLife.72867.002) counts for its paper */
    const d = trimDoi(m).toLowerCase().replace(/^(10\.1371\/journal\.p[a-z]{3}\.\d{7}).*$/, '$1').replace(/^(10\.7554\/elife\.\d{5,6}).*$/, '$1');
    seen.set(d, (seen.get(d) || 0) + 1);
  } };
  const look = (text) => {
    for (const m of text.matchAll(/<(?:prism:doi|pdfx:doi|crossmark:DOI|pdfx:WPS-ARTICLEDOI|jav:doi)>\s*(?:doi:|https?:\/\/(?:dx\.)?doi\.org\/)?([^<]+)</gi)) sure.push(m[1]);
    for (const m of text.matchAll(/<(?:dc:identifier|prism:url|dc:source)>([^<]*)</gi)) sure.push(...(m[1].match(DOI) || []));
    for (const m of text.matchAll(/\b(?:prism:doi|pdfx:doi|crossmark:DOI)="([^"]+)"/gi)) sure.push(m[1]);
    for (const m of text.matchAll(/\/(doi|DOI|WPS-ARTICLEDOI|Subject|Title|Keywords)\s*(\((?:\\[\s\S]|[^\\)])*\)|<[0-9A-Fa-f\s]+>)/g)) sure.push(...(property(m[2]).match(DOI) || []));
    for (const m of text.matchAll(/\/URI\s*(\((?:\\[\s\S]|[^\\)])*\))/g)) { const u = property(m[1]); if (/doi\.org\//.test(u)) count(decodeURIComponentSafe(u)); }
  };
  look(file);
  let left = 600;
  for (const m of file.matchAll(/<<((?:(?!stream\r?\n)[\s\S]){0,2000}?)>>\s*stream\r?\n/g)) {
    if (!/FlateDecode/.test(m[1]) || /\/Subtype\s*\/(Image|Type1C|CIDFontType0C|OpenType)|\/Length1\b/.test(m[1])) continue;
    if (left-- <= 0) break;
    const from = m.index + m[0].length;
    const end = file.indexOf('endstream', from);
    if (end < 0 || end - from > 4000000) continue;
    const text = await unpack(bytes.subarray(from, end));
    if (/\bT[jJ]\b/.test(text)) count([...text.matchAll(/\[((?:\((?:\\[\s\S]|[^\\)])*\)|[^\]()])*)\]\s*TJ|(\((?:\\[\s\S]|[^\\)])*\))\s*Tj/g)].map((t) => [...(t[1] ?? t[2]).matchAll(/\((?:\\[\s\S]|[^\\)])*\)|-\d+(?:\.\d+)?/g)]
      .map((x) => (x[0][0] === '(' ? literal(x[0].slice(1, -1)) : Number(x[0]) < -180 ? ' ' : '')).join('')).join('\n')); // a wide gap is a space
    else look(text);
  }
  const often = [...seen].sort((a, b) => b[1] - a[1]);
  const byCount = often.length === 1 || (often.length > 1 && often[0][1] > often[1][1]) ? [often[0][0]] : [];
  const all = [...sure.map((d) => (d.match(DOI) || [])[0] || '').map(trimDoi), ...idsInName(name), ...byCount].filter(Boolean);
  return all.filter((d, i) => all.findIndex((x) => x.toLowerCase() === d.toLowerCase()) === i).slice(0, 5);
}
function decodeURIComponentSafe(u) { try { return decodeURIComponent(u); } catch (e) { return u; } }
