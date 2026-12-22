/* Published papers. A paper is looked up by DOI or PubMed ID in Europe PMC, then in Crossref; what goes out is the ID and
   nothing else. The record is Papers/L_{Author}-{Year}.md: the citation, the abstract, your notes. When the paper is open
   access its text is kept beside it as Markdown, Papers/full-text/L_..._full-text.md. PDFs stay where they are: in Papers/, or
   in one other folder this computer or browser was pointed at (store.paperFolder, a store). */

import { ElnError, RE_PAPER_ID } from './schema.js';
import { slugify } from './names.js';
import { cmp, isoDate, strip, oneLine, basename } from './text.js';
import { exists, isFile, readText, writeText } from '../store/base.js';
import { renderTemplate } from './templates.js';
import { writeSection, loadVault, sortedById } from './vault.js';
import { setHeaderField } from './frontmatter.js';
import { readJats, raised, lowered } from './jats.js';
import { filesIn } from './protocols.js';
import { ensureVaultDirs, indexAfterCreate, requireFolder } from './create.js';
import { pdfIds, trimDoi } from './pdf.js';

/** Where papers are looked up. A test puts its own addresses here. */
export const SERVICES = { europepmc: 'https://www.ebi.ac.uk/europepmc/webservices/rest', crossref: 'https://api.crossref.org/works' };

/** What a person typed or pasted, as { kind: 'doi' | 'pmid' | 'pmcid', id }. A link to the paper is fine; null when it is none of these. */
export function paperId(text) {
  let s = strip(String(text || ''));
  if (/^https?:/i.test(s)) { try { s = decodeURIComponent(s); } catch (e) { /* as it is */ } }
  let m = /10\.\d{4,9}\/[^\s"<>]+/.exec(s);
  if (m) {
    let id = trimDoi(m[0]);
    if (/^https?:/i.test(s) && !/doi\.org/i.test(s)) id = id.replace(/[?#].*$/, '').replace(/(v\d+)?(\.(full|abstract|article-info))?(\.pdf|\.full|\.abstract|\/(full|pdf|abstract|epdf))?$/i, '');
    return { kind: 'doi', id };
  }
  m = /\bPMC\s?(\d{4,})\b/i.exec(s);
  if (m) return { kind: 'pmcid', id: `PMC${m[1]}` };
  m = /^(?:pmid)?[\s:]*(\d{4,9})$/i.exec(s) || /pubmed[^\d]*\/(\d{4,9})/i.exec(s) || /article\/MED\/(\d+)/i.exec(s);
  return m ? { kind: 'pmid', id: m[1] } : null;
}

async function get(url, what, again = false) {
  let r;
  try {
    r = await fetch(url, { credentials: 'omit', referrerPolicy: 'no-referrer' });
  } catch (e) {
    throw new ElnError(`${what} could not be reached. Is this computer online?`, 'offline');
  }
  if (r.status === 429 && !again) { await new Promise((done) => { setTimeout(done, 1500); }); return get(url, what, true); }
  if (r.status === 404) return null;
  if (!r.ok) throw new ElnError(`${what} answered with an error (${r.status}). Try again in a minute`, 'service_error');
  return r;
}

const flat = (html) => strip(String(html || '')
  .replace(/<\/?(?:jats:)?(?:p|title|sec|h\d|br)\b[^>]*>/gi, '\n').replace(/<(?:jats:)?(sup|sub)>([^<]*)<\/(?:jats:)?\1>/gi, (_, tag, x) => (tag.toLowerCase() === 'sup' ? raised : lowered)(strip(x)))
  .replace(/<\/?[a-z][^>]*>/gi, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')
  .replace(/[ \t\u00a0]+/g, ' ').replace(/ *\n\s*/g, '\n\n'));
const flatLine = (s) => strip(oneLine(flat(s)).replace(/\s+/g, ' '));
const licence = (s) => (/^cc/i.test(s || '') ? s.toUpperCase().replace(/^CC[ -]?/, 'CC ').replace(/^CC 0$/, 'CC0') : s || '');

function fromEuropePmc(r) {
  const j = r.journalInfo || {};
  const people = ((r.authorList || {}).author || []).map((a) => ({ short: a.fullName || a.collectiveName || '', last: a.lastName || a.collectiveName || a.fullName || '', full: a.firstName && a.lastName ? `${a.firstName} ${a.lastName}` : a.fullName || a.collectiveName || '' }));
  const types = (r.pubTypeList || {}).pubType || [];
  const links = (r.commentCorrectionList || {}).commentCorrection || [];
  const later = links.find((l) => l.type === 'Preprint of');
  return {
    title: flatLine(r.title).replace(/\.$/, ''), people, preprint: r.source === 'PPR',
    journal: (j.journal || {}).title || (r.bookOrReportDetails || {}).publisher || '', short: (j.journal || {}).isoabbreviation || '',
    year: String(j.yearOfPublication || r.pubYear || ''), volume: j.volume || '', issue: j.issue || '', pages: r.pageInfo || '', date: r.firstPublicationDate || '',
    doi: r.doi || '', pmid: r.pmid || '', pmcid: r.pmcid || '', license: licence(r.license), abstract: flat(r.abstractText),
    text: r.inEPMC === 'Y' ? r.pmcid || (r.source === 'PPR' ? r.id : '') : '',
    warnings: [types.includes('Retracted Publication') && 'This paper was retracted.',
      later && `This preprint was published later: PubMed ${later.id}, ${oneLine(later.reference || '').replace(/\s+/g, ' ')}.`].filter(Boolean),
  };
}

function fromCrossref(m) {
  const first = (x) => (Array.isArray(x) ? x[0] : x) || '';
  const when = ((m.issued || {})['date-parts'] || [[]])[0];
  return {
    title: flatLine(first(m.title)), preprint: m.type === 'posted-content',
    people: (m.author || []).map((a) => ({ short: a.family ? `${a.family} ${(a.given || '').split(/[\s.-]+/).filter(Boolean).map((w) => w[0]).join('')}`.trim() : a.name || '', last: a.family || a.name || '', full: [a.given, a.family].filter(Boolean).join(' ') || a.name || '' })),
    journal: flatLine(first(m['container-title'])) || flatLine((first(m.institution) || {}).name), short: flatLine(first(m['short-container-title'])), year: String(when[0] || ''), volume: m.volume || '', issue: m.issue || '',
    pages: m.page || m['article-number'] || '', date: when.length === 3 ? when.map((x) => String(x).padStart(2, '0')).join('-') : '', doi: m.DOI || '', pmid: '', pmcid: '',
    license: licence(/creativecommons\.org\/licenses\/([a-z-]+)/.exec(JSON.stringify(m.license || ''))?.[1]?.replace(/^/, 'cc ') || ''), abstract: flat(m.abstract), text: '', warnings: [],
  };
}

/** What Europe PMC, or else Crossref, says about one paper. */
export async function lookUp(text) {
  const p = paperId(text);
  if (!p) throw new ElnError(`"${strip(String(text || ''))}" is not a DOI or a PubMed ID. A DOI looks like 10.7554/eLife.72867`, 'bad_name');
  const query = { doi: `DOI:"${p.id}"`, pmid: `EXT_ID:${p.id} AND SRC:MED`, pmcid: `PMCID:${p.id}` }[p.kind];
  const r = await get(`${SERVICES.europepmc}/search?${new URLSearchParams({ query, format: 'json', resultType: 'core', pageSize: '5' })}`, 'Europe PMC');
  const hits = (r && ((await r.json()).resultList || {}).result) || [];
  const hit = hits.filter((h) => p.kind !== 'doi' || String(h.doi || '').toLowerCase() === p.id.toLowerCase()).sort((a, b) => (a.source === 'MED' ? 0 : 1) - (b.source === 'MED' ? 0 : 1))[0];
  if (hit) return fromEuropePmc(hit);
  if (p.kind === 'doi') {
    const c = await get(`${SERVICES.crossref}/${encodeURIComponent(p.id)}`, 'Crossref');
    if (c) return fromCrossref((await c.json()).message);
  }
  throw new ElnError(`no paper with ${{ doi: 'the DOI', pmid: 'the PubMed ID', pmcid: 'the ID' }[p.kind]} ${p.id} was found in Europe PMC${p.kind === 'doi' ? ' or Crossref' : ''}. Check it for a typing mistake`, 'not_found');
}

/** The full text, read, or null when it is not open access. */
export async function fullText(paper) {
  if (!paper.text) return null;
  const r = await get(`${SERVICES.europepmc}/${encodeURIComponent(paper.text)}/fullTextXML`, 'Europe PMC').catch((e) => { if (e.code === 'offline') throw e; return null; });
  const read = r ? readJats(await r.text()) : null;
  return read && read.markdown ? read : null;
}

/** 'Maron MI, Casill AD, Gupta V, … Shechter D. Title. *eLife* 11, e72867 (2022).' */
export function citation(p) {
  const names = p.people.map((a) => a.short).filter(Boolean);
  const who = names.length > 6 ? `${names.slice(0, 3).join(', ')}, … ${names[names.length - 1]}` : names.join(', ');
  const where = [p.journal && `*${p.journal.replaceAll('*', '')}*`, [p.volume, p.pages].filter(Boolean).join(', '), p.year && `(${p.year})`].filter(Boolean).join(' ');
  return [who, p.title, where].filter(Boolean).map((s) => (/[.?!]$/.test(s) ? s : s + '.')).join(' ');
}

export const fullTextPath = (id) => `Papers/full-text/${id}_full-text.md`;

/** The text of a paper as a file of its own: where it is from, then the paper. */
export const fullTextFile = (id, p, read) => [`# ${p.title}`, `${id ? `\`${id}\` · ` : ''}${citation(p)} ${p.doi ? `https://doi.org/${p.doi}` : ''}`.trim(),
  `From Europe PMC (${p.text})${p.license ? `, ${p.license}` : ''}. Pictures are not included.`, ...(p.abstract ? ['## Abstract', p.abstract] : []), read.markdown].join('\n\n');

const same = (a, b) => !!a && !!b && String(a).toLowerCase() === String(b).toLowerCase();
const recordOf = (vault, p) => sortedById(vault.notes.paper).find((n) => same(n.get('doi'), p.doi) || same(n.get('pmid'), p.pmid) || same(n.get('pmcid'), p.pmcid)) || null;

/** One paper into the notebook. A paper that is there already is not made twice; a PDF found for it is written into its header.
    -> { id, path, title, citation, full_text, already, extra, warnings } */
export async function addPaper(store, { paper, name = '', tags = '', file = '', today = isoDate(), index = true }) {
  await requireFolder(store);
  const p = typeof paper === 'string' ? await lookUp(paper) : paper;
  const vault = await loadVault(store);
  const there = recordOf(vault, p);
  if (there) {
    if (file && !there.get('file')) await writeText(store, there.path, setHeaderField(there.text, 'file', file, there.path));
    /* a paper can become open access after it was put on record */
    const kept = fullTextPath(there.id);
    const has = await isFile(store, kept);
    const now = has ? null : await fullText(p);
    if (now) { await store.mkdir('Papers/full-text'); await writeText(store, kept, fullTextFile(there.id, p, now)); }
    return { id: there.id, path: there.path, title: there.get('title'), citation: citation(p), full_text: has || now ? kept : null, already: true, extra: now ? [kept] : [], warnings: p.warnings };
  }
  const given = strip(name).replace(/^[Ll]_/, '');
  const base = slugify(given || `${(p.people[0] || {}).last || 'Paper'}-${p.year || 'undated'}`);
  if (!base) throw new ElnError('a paper name is letters, digits, and hyphens, e.g. Maron-2022', 'bad_name');
  const taken = new Set(((await store.list('Papers')) || []).map((e) => e.name.toLowerCase()));
  let id = `L_${base}`;
  if (given && taken.has(`${id}.md`.toLowerCase())) throw new ElnError(`Papers/${id}.md already exists.`, 'exists');
  for (let k = 98; taken.has(`${id}.md`.toLowerCase()); k++) id = `L_${base}${k < 123 ? String.fromCharCode(k) : `-${k - 121}`}`;
  if (!RE_PAPER_ID.test(id)) throw new ElnError('a paper name is letters, digits, and hyphens, e.g. Maron-2022', 'bad_name');
  const read = await fullText(p);
  await ensureVaultDirs(store);
  const path = `Papers/${id}.md`;
  const extra = [];
  if (read) {
    await store.mkdir('Papers/full-text');
    await writeText(store, fullTextPath(id), fullTextFile(id, p, read));
    extra.push(fullTextPath(id));
  }
  let text = await renderTemplate(store, 'paper', {
    PAPER_ID: id, TITLE: p.title, AUTHORS: p.people.map((a) => a.short.replaceAll(',', ' ')).join(', '), JOURNAL: p.journal, YEAR: p.year,
    DOI: p.doi, PMID: p.pmid, PMCID: p.pmcid, LICENSE: p.license, FILE: file, DATE: today, TAGS: tags || '', CITATION: [citation(p), p.doi && `https://doi.org/${p.doi}`, ...p.warnings.map((w) => `**${w.replaceAll('*', '')}**`)].filter(Boolean).join(' '),
  });
  if (p.abstract) text = writeSection(text, 'Abstract', p.abstract.replace(/^(#+\s)/gm, '\\$1'));
  await writeText(store, path, text);
  const result = { id, path, title: p.title, citation: citation(p), full_text: read ? fullTextPath(id) : null, already: false, extra, warnings: [...p.warnings] };
  if (index) await indexAfterCreate(store, result);
  return result;
}

/* ---- PDFs ---- */

/** [{ file, path, store, outside }]: the PDFs in Papers/ and in the other folder, sorted by name. */
export async function paperFiles(store) {
  const out = [];
  for (const [from, base] of [[store, 'Papers'], [store.paperFolder, '']]) {
    if (from) out.push(...(await filesIn(from, base, ['.pdf'])).map((file) => ({ file, path: base ? `${base}/${file}` : file, store: from, outside: !base })));
  }
  return out.sort((a, b) => cmp(a.file, b.file));
}
export const paperFileOf = (files, note) => files.find((f) => f.file === note.get('file')) || null;
/** The PDFs that no record names. */
export const newPaperFiles = (files, vault) => { const known = new Set(vault.notes.paper.map((n) => n.get('file'))); return files.filter((f) => !known.has(f.file)); };

/** A PDF into the notebook: its DOI is read out of it and looked up. */
export async function addPaperFile(store, f, args = {}) {
  const ids = await pdfIds(f.file, await f.store.readBytes(f.path));
  for (const id of ids) {
    try {
      return { ...(await addPaper(store, { ...args, paper: await lookUp(id), file: f.file })), file: f.file };
    } catch (e) {
      if (e.code !== 'not_found') throw e;
    }
  }
  throw new ElnError(`no DOI ${ids.length ? 'that is known to Europe PMC or Crossref ' : ''}was found in ${basename(f.file)}. Look the paper up and give its DOI or PubMed ID`, 'no_doi');
}

/** The saved full text of a paper in the notebook. */
export async function savedText(store, note) {
  if (!(await exists(store, fullTextPath(note.id)))) {
    throw new ElnError(`the full text of ${note.id} is not in the notebook${note.get('pmcid') ? '' : ': the paper is not open access'}. If you have it, save it as Markdown in ${fullTextPath(note.id)}`, 'no_full_text');
  }
  return readText(store, fullTextPath(note.id));
}
