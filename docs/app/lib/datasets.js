/* A public dataset into an experiment, by its accession number. The archive is asked what the dataset is and which files
   it has; the files that are chosen go, as they are, into 2-data_raw/{accession}/, and 1-notes/{ID}_{accession}-source.md
   says where each one came from. What goes out is the accession number and nothing else.

   GEO (GSE, GSM), the reads in SRA, ENA and DDBJ (PRJ, SRP, SRX, SRR, ...), ENCODE (ENCSR, ENCFF), PRIDE (PXD) and
   the Protein Data Bank. All of them let a web page read their files, so this works without a server. */

import { ElnError } from './schema.js';
import { cmp, isoDate, oneLine, strip } from './text.js';
import { exists, readText, withLock, writeStream, writeText } from '../store/base.js';
import { loadVault, sections, writeSection } from './vault.js';
import { tableCell } from './query.js';
import { Md5 } from './md5.js';

/** A test puts the address of its stand-in here; requests then go to {through}/{host}/{path}. */
export const NET = { through: '' };
const HOSTS = /^https:\/\/([a-z0-9-]+\.)*(ncbi\.nlm\.nih\.gov|ebi\.ac\.uk|encodeproject\.org|rcsb\.org)\//;

const KINDS = [
  ['geo', /\bGS[EM]\d+\b/i],
  ['encode', /\bENC(?:SR|FF)\d{3}[A-Z]{3}\b/i],
  ['pride', /\bPXD\d{6,}\b/i],
  ['ena', /\b(?:PRJ(?:NA|EB|DB)\d+|[SED]R[APXRS]\d{6,}|SAM(?:EA?|N|D)\d{6,})\b/i],
];

/** What a person typed or pasted, as { kind, id }. A link to the dataset is fine; null when it is none of these. */
export function datasetId(text) {
  const s = strip(String(text || ''));
  for (const [kind, re] of KINDS) {
    const m = re.exec(s);
    if (m) return { kind, id: m[0].toUpperCase() };
  }
  const m = /^(?:pdb[\s:]*)?(\d[a-z0-9]{3})$/i.exec(s) || /rcsb\.org\/structure\/(\d[a-z0-9]{3})\b/i.exec(s);
  return m && /[a-z]/i.test(m[1]) ? { kind: 'pdb', id: m[1].toUpperCase() } : null;
}

async function ask(url, what, { method = 'GET', signal, again = false } = {}) {
  if (!HOSTS.test(url)) throw new ElnError(`${what} gave an address that is not one of its own: ${url.slice(0, 200)}`, 'bad_address');
  let r;
  try {
    r = await fetch(NET.through ? `${NET.through}/${url.slice(8)}` : url, { method, signal, credentials: 'omit', referrerPolicy: 'no-referrer' });
  } catch (e) {
    if (signal && signal.aborted) throw new DOMException('stopped', 'AbortError');
    throw new ElnError(`${what} could not be reached. Is this computer online?`, 'offline');
  }
  if ((r.status === 429 || r.status === 503) && !again) {
    await new Promise((done) => { setTimeout(done, 1500); });
    return ask(url, what, { method, signal, again: true });
  }
  if (r.status === 404) return null;
  /* a site can ask for a check that a person is there; that is its decision, and only its own page can show it */
  if (r.headers.get('x-amzn-waf-action')) throw new ElnError(`${what} does not answer this page: it wants to check that a person is asking. Download the files on its own page and add them here under Files`, 'refused');
  if (!r.ok) throw new ElnError(`${what} answered with an error (${r.status}). Try again in a minute`, 'service_error');
  return r;
}
const json = async (url, what) => { const r = await ask(url, what); return r ? r.json() : null; };
const oneline = (s) => strip(oneLine(String(s ?? '')).replace(/\s+/g, ' '));
const secure = (url) => String(url || '').replace(/^ftp:\/\//, 'https://');
const none = (id, where) => new ElnError(`${where} has no public dataset ${id}. Check the number for a typing mistake; a dataset that is still private is not found either`, 'not_found');

/** Run fn over a list, a few at a time. */
async function some(list, fn, width = 6) {
  const out = [];
  for (let i = 0; i < list.length; i += width) out.push(...await Promise.all(list.slice(i, i + width).map(fn)));
  return out;
}

/* ---- the archives. Each gives { archive, url, title, organism, date, pmid, files: [{ name, url, bytes, md5, about }], notes }.
   about_size: the size is not that of the file as it is sent (PRIDE gives some packed files their unpacked size) ---- */

async function geo(id) {
  const what = 'GEO';
  const r = await ask(`https://www.ncbi.nlm.nih.gov/geo/query/acc.cgi?acc=${id}&targ=self&form=text&view=brief`, what);
  const text = r ? (await r.text()).replace(/\r/g, '') : '';
  if (!text.startsWith('^')) throw none(id, what);
  const all = (key) => [...text.matchAll(new RegExp(`^!(?:Series|Sample)_${key} = (.*)$`, 'gm'))].map((m) => oneline(m[1])).filter((x) => x && x !== 'NONE');
  const base = `https://ftp.ncbi.nlm.nih.gov/geo/${id.startsWith('GSE') ? 'series' : 'samples'}/${id.slice(0, 3)}${id.slice(3, -3)}nnn/${id}/`;
  const urls = [];
  if (id.startsWith('GSE')) {
    /* the folder, not the list in the text: the text leaves out the matrix files */
    for (const [dir, about] of [['matrix/', 'series matrix: values and sample descriptions'], ['suppl/', 'supplementary file']]) {
      const list = await ask(base + dir, what);
      if (list) urls.push(...[...(await list.text()).matchAll(/<a href="([^"/?]+)">/g)].map((m) => [base + dir + m[1], m[1] === 'filelist.txt' ? 'what is inside the _RAW.tar' : about]));
    }
  } else urls.push(...all('supplementary_file(?:_\\d+)?').map((u) => [secure(u), 'supplementary file']));
  const files = await some(urls, async ([url, about]) => {
    const name = decodeURIComponent(url.split('/').pop());
    /* the size of a text file is given as it is sent, packed: only that of a packed file is its own */
    const head = /\.(gz|tar|zip|tgz|bz2|xz)$/i.test(name) ? await ask(url, what, { method: 'HEAD' }).catch(() => null) : null;
    return { name, url, bytes: head ? Number(head.headers.get('content-length')) || null : null, md5: '', about };
  });
  const related = all('relation');
  const find = (re) => (re.exec(related.join('\n')) || [])[1];
  const reads = find(/term=([SED]R[PX]\d+)/) || find(/\b(PRJ[A-Z]{2}\d+)/);
  const parts = related.map((x) => (/^SuperSeries of: (GSE\d+)/.exec(x) || [])[1]).filter(Boolean);
  return {
    archive: 'GEO', url: `https://www.ncbi.nlm.nih.gov/geo/query/acc.cgi?acc=${id}`, title: all('title')[0] || id, pmid: all('pubmed_id')[0] || '',
    organism: [...new Set([...all('sample_organism'), ...all('organism_ch\\d')])].join(', '), date: (all('status')[0] || '').replace(/^Public on /, ''), files,
    notes: [...(parts.length ? [`It is made up of ${parts.join(', ')}.`] : []), ...(reads ? [`The sequencing reads, if there are any, are under ${reads}.`] : [])],
  };
}

async function ena(id) {
  const what = 'The European Nucleotide Archive';
  const fields = 'run_accession,study_accession,study_title,scientific_name,sample_title,library_strategy,first_public,fastq_ftp,fastq_bytes,fastq_md5,submitted_ftp,submitted_bytes,submitted_md5';
  const runs = await json(`https://www.ebi.ac.uk/ena/portal/api/filereport?${new URLSearchParams({ accession: id, result: 'read_run', fields, format: 'json', limit: '0' })}`, what);
  if (!Array.isArray(runs) || !runs.length) throw none(id, what);
  const files = [];
  let submitted = false;
  for (const run of runs) {
    const from = run.fastq_ftp ? 'fastq' : 'submitted';
    const part = (k) => String(run[`${from}_${k}`] || '').split(';');
    if (from === 'submitted' && run.submitted_ftp) submitted = true;
    part('ftp').forEach((path, i) => {
      if (path) files.push({ name: path.split('/').pop(), url: `https://${path}`, bytes: Number(part('bytes')[i]) || null, md5: part('md5')[i] || '', about: oneline([run.run_accession, run.library_strategy, run.sample_title].filter(Boolean).join(', ')) });
    });
  }
  files.sort((a, b) => cmp(a.name, b.name)); // the archive gives them in a different order each time
  const studies = [...new Set(runs.map((x) => x.study_accession).filter(Boolean))];
  return {
    archive: 'ENA / SRA', url: `https://www.ebi.ac.uk/ena/browser/view/${id}`, title: oneline(runs[0].study_title) || id, pmid: '',
    organism: [...new Set(runs.map((x) => oneline(x.scientific_name)).filter(Boolean))].slice(0, 5).join(', '), date: runs.map((x) => x.first_public || '').sort(cmp).pop(), files,
    notes: [`${runs.length} sequencing run${runs.length === 1 ? '' : 's'}${studies.length && !studies.includes(id) ? ` of the study ${studies.join(', ')}` : ''}.`,
      ...(submitted ? ['Some runs have no FASTQ files; the files their authors sent are listed instead.'] : [])],
  };
}

async function encode(id) {
  const what = 'ENCODE';
  const site = 'https://www.encodeproject.org';
  const d = await json(`${site}/${id}/?format=json&frame=object`, what);
  if (!d || !d.accession) throw none(id, what);
  let list = [d];
  if (!id.startsWith('ENCFF')) {
    const found = await json(`${site}/search/?${new URLSearchParams([['type', 'File'], ['dataset', d['@id']], ['status', 'released'], ['format', 'json'], ['limit', 'all'],
      ...['accession', 'href', 'file_size', 'md5sum', 'output_type', 'assembly', 'biological_replicates'].map((x) => ['field', x])])}`, what);
    list = (found && found['@graph']) || [];
  }
  const files = list.filter((f) => f.href).map((f) => ({ name: f.href.split('/').pop(), url: site + f.href, bytes: f.file_size || null, md5: f.md5sum || '',
    about: oneline([f.output_type, f.assembly, (f.biological_replicates || []).length && `replicate ${f.biological_replicates.join(', ')}`].filter(Boolean).join(', ')) }));
  return { archive: 'ENCODE', url: `${site}/${id}/`, title: oneline(d.description || [d.assay_title, d.biosample_summary || d.output_type].filter(Boolean).join(' of ')) || id, pmid: '',
    organism: '', date: d.date_released || (d.date_created || '').slice(0, 10), files: files.sort((a, b) => cmp(a.about, b.about) || cmp(a.name, b.name)), notes: d.status && d.status !== 'released' ? [`ENCODE marks it as ${oneline(d.status)}.`] : [] };
}

async function pride(id) {
  const what = 'PRIDE';
  const base = `https://www.ebi.ac.uk/pride/ws/archive/v3/projects/${id}`;
  const d = await json(base, what);
  if (!d || !d.accession) throw none(id, what);
  const files = ((await json(`${base}/files/all`, what)) || []).map((f) => {
    const at = (f.publicFileLocations || []).map((x) => x.value || '').find((x) => x.startsWith('ftp://'));
    return { name: f.fileName || '', url: secure(at), bytes: f.fileSizeBytes || null, about_size: true, md5: '', about: oneline((f.fileCategory || {}).value).toLowerCase() };
  }).filter((f) => f.url && f.name);
  return { archive: 'PRIDE', url: `https://www.ebi.ac.uk/pride/archive/projects/${id}`, title: oneline(d.title) || id, pmid: String(((d.references || [])[0] || {}).pubmedID || ''),
    organism: (d.organisms || []).map((x) => oneline(x.name)).join(', '), date: d.publicationDate || '', files: files.sort((a, b) => cmp(a.about, b.about) || cmp(a.name, b.name)), notes: [] };
}

async function pdb(id) {
  const what = 'The Protein Data Bank';
  const d = await json(`https://data.rcsb.org/rest/v1/core/entry/${id}`, what);
  if (!d) throw none(id, what);
  const about = d.rcsb_accession_info || {};
  const resolution = ((d.rcsb_entry_info || {}).resolution_combined || [])[0];
  return { archive: 'PDB', url: `https://www.rcsb.org/structure/${id}`, title: oneline((d.struct || {}).title) || id, pmid: String((d.rcsb_primary_citation || {}).pdbx_database_id_PubMed || ''), organism: '',
    date: String(about.initial_release_date || '').slice(0, 10),
    files: [{ name: `${id}.cif`, url: `https://files.rcsb.org/download/${id}.cif`, bytes: null, md5: '', about: `coordinates${about.revision_date ? `, revised ${String(about.revision_date).slice(0, 10)}` : ''}` }],
    notes: resolution ? [`Resolution ${resolution} \u00c5.`] : [] };
}

/** File names the way every computer can keep them, and no two the same (also when only the case differs). */
function usableNames(files) {
  const seen = new Set();
  return files.map((f) => {
    let name = f.name.replace(/[\\/:*?"<>|\x00-\x1f\x7f]/g, '_').replace(/^\.+/, '_').replace(/[ .]+$/, '').slice(-180) || 'file';
    for (let n = 2; seen.has(name.toLowerCase()); n++) name = name.replace(/^(\d+-)?/, `${n}-`);
    seen.add(name.toLowerCase());
    return { ...f, name };
  });
}

/** What an archive says about one dataset, with the list of its files. Nothing is saved. */
export async function lookUpDataset(text) {
  const d = datasetId(text);
  const express = /\bE-[A-Z]{4}-\d+\b/i.exec(text || '');
  if (!d && express) throw new ElnError(`${express[0].toUpperCase()} is an ArrayExpress number. If it is a sequencing dataset its page gives an ENA number (ERP...), and that one can be looked up: https://www.ebi.ac.uk/biostudies/arrayexpress/studies/${express[0].toUpperCase()}`, 'bad_name');
  if (!d) throw new ElnError(`"${strip(String(text || '')).slice(0, 80)}" is not an accession number this can look up. It reads GSE and GSM (GEO), PRJNA, SRP, SRX and SRR (reads in SRA and ENA), ENCSR and ENCFF (ENCODE), PXD (PRIDE), and PDB codes such as 4HHB`, 'bad_name');
  let found;
  try {
    found = await { geo, ena, encode, pride, pdb }[d.kind](d.id);
  } catch (e) {
    if (e.code !== 'refused') throw e;
    throw new ElnError(`${e.message}: ${{ encode: 'https://www.encodeproject.org/', pdb: 'https://www.rcsb.org/structure/' }[d.kind] || 'https://identifiers.org/'}${d.id}`, 'refused');
  }
  return { accession: d.id, ...found, files: usableNames(found.files) };
}

/* ---- the files ---- */

export const datasetFolder = (note, accession) => `${note.folder}/2-data_raw/${accession}`;
export const sourcePath = (note, accession) => `${note.folder}/1-notes/${note.id}_${accession}-source.md`;
/** The files that are ticked at first: the ones up to 100 MB. When those are more than 500 MB together none is, because
    picking some of the samples of a dataset is the person's choice. */
export function firstChoice(files) {
  const small = files.filter((f) => (f.bytes || 0) <= 1e8);
  return small.reduce((n, f) => n + (f.bytes || 0), 0) <= 5e8 ? small.map((f) => f.name) : [];
}
export const sizeText = (n) => (n === null || n === undefined ? '' : n < 1000 ? `${n} B` : n < 1e6 ? `${Math.round(n / 1e3)} kB` : n < 1e9 ? `${(n / 1e6).toFixed(n < 1e7 ? 1 : 0)} MB` : `${(n / 1e9).toFixed(1)} GB`);

/** One file, straight to the disk. It is kept only when its size and its checksum are what the archive says. */
async function download(store, f, path, { signal, onBytes } = {}) {
  const r = await ask(f.url, 'The archive', { signal });
  if (!r) throw new ElnError(`the archive lists ${f.name} but does not have it`, 'not_found');
  const md5 = new Md5();
  let bytes = 0;
  let sum = '';
  async function* pieces() {
    const reader = r.body.getReader();
    try {
      for (;;) {
        let piece;
        try {
          piece = await reader.read();
        } catch (e) {
          if (signal && signal.aborted) throw new DOMException('stopped', 'AbortError');
          throw new ElnError(`the connection was lost while ${f.name} was being downloaded. Get it again; files that are already here are not downloaded twice`, 'offline');
        }
        if (signal && signal.aborted) throw new DOMException('stopped', 'AbortError');
        if (piece.done) break;
        md5.update(piece.value);
        bytes += piece.value.length;
        if (onBytes) onBytes(bytes);
        yield piece.value;
      }
    } finally {
      reader.cancel().catch(() => {});
    }
    sum = md5.hex();
    if (f.bytes && !f.about_size && bytes !== f.bytes) throw new ElnError(`${f.name} came as ${bytes} bytes and the archive says ${f.bytes}. It was not kept. Get it again`, 'incomplete');
    if (f.md5 && sum !== f.md5.toLowerCase()) throw new ElnError(`${f.name} does not have the checksum the archive gives for it. It was not kept. Get it again`, 'incomplete');
  }
  await writeStream(store, path, pieces());
  return { bytes, md5: sum };
}

const HEAD = '| File | Size (bytes) | Downloaded | MD5 | What it is | From |\n|---|---|---|---|---|---|';
/** The page that says where the files came from. Rows of files that were downloaded earlier stay as they are. */
function sourceText(note, d, rows, today) {
  const cell = (x) => strip(tableCell(oneline(x)));
  return [`# ${d.accession}: ${d.title}`, `\`${note.id}\` · A public dataset from ${d.archive}. This page was written when its files were downloaded.`,
    [`- Dataset: <${d.url}>`, d.organism && `- Organism: ${d.organism}`, d.date && `- Date at the archive: ${d.date}`, d.pmid && `- Paper: PubMed ${d.pmid}, <https://pubmed.ncbi.nlm.nih.gov/${d.pmid}/>`,
      ...d.notes.map((x) => `- ${x}`), `- The archive listed ${d.files.length} file${d.files.length === 1 ? '' : 's'} on ${today}. The ones below are in \`2-data_raw/${d.accession}/\`, unchanged.`].filter(Boolean).join('\n'),
    `${HEAD}\n${[...rows].sort(([a], [b]) => cmp(a, b)).map(([name, r]) => (typeof r === 'string' ? r : `| \`${cell(name)}\` | ${[r.bytes, r.date, r.md5 + (r.checked ? ' (as the archive gives it)' : ''), cell(r.about), `<${r.url}>`].join(' | ')} |`)).join('\n')}`, ''].join('\n\n');
}

/** Files of a dataset into an experiment. A file that is there already is left as it is and not downloaded again.
    -> { id, accession, folder, source, added: [names], there: [names], bytes } */
export async function getDataset(store, { id, dataset, files, today = isoDate(), signal, onProgress }) {
  const vault = await loadVault(store);
  const note = vault.get(id);
  if (!note || note.kind !== 'experiment' || !note.folder) throw new ElnError(`no experiment ${id}`, 'not_found');
  const chosen = files.map((name) => {
    const f = dataset.files.find((x) => x.name === name) || dataset.files.find((x) => x.name.toLowerCase() === String(name).toLowerCase());
    if (!f) throw new ElnError(`${dataset.accession} has no file ${name}`, 'not_found');
    return f;
  });
  if (!chosen.length) throw new ElnError('choose at least one file', 'bad_arguments');
  const folder = datasetFolder(note, dataset.accession);
  const source = sourcePath(note, dataset.accession);
  const rows = new Map();
  if (await exists(store, source)) {
    for (const line of (await readText(store, source)).split('\n')) { const m = /^\| `([^`]+)` \|.*\|\s*$/.exec(line); if (m) rows.set(m[1], strip(line)); }
  }
  const out = { id: note.id, accession: dataset.accession, folder, source, added: [], there: [], bytes: 0 };
  for (const [i, f] of chosen.entries()) {
    const path = `${folder}/${f.name}`;
    const here = await store.stat(path);
    if (here) {
      if (f.bytes && !f.about_size && here.size !== f.bytes) throw new ElnError(`${path} is there already and is a different file (${here.size} bytes; the archive has ${f.bytes}). It was not changed. Move it away first`, 'exists');
      out.there.push(f.name);
      continue;
    }
    const got = await download(store, f, path, { signal, onBytes: (n) => onProgress && onProgress({ file: f.name, number: i + 1, of: chosen.length, bytes: n, total: f.bytes }) });
    out.added.push(f.name);
    out.bytes += got.bytes;
    rows.set(f.name, { ...got, date: today, checked: !!f.md5, about: f.about, url: f.url });
    await writeText(store, source, sourceText(note, dataset, rows, today)); // after each file, so that a stop half way leaves a true list
  }
  if (out.added.length) {
    await withLock(store, async () => {
      const now = (await loadVault(store)).get(note.id); // it may have been edited while the files came in
      if (!now || (sections(now.body).get('Methods') || '').includes(`2-data_raw/${dataset.accession}/`)) return;
      await writeText(store, now.path, writeSection(now.text, 'Methods', `Public dataset [${dataset.accession}](${dataset.url}) from ${dataset.archive}: ${dataset.title.replace(/\.$/, '')}. Downloaded ${today} into \`2-data_raw/${dataset.accession}/\`; \`1-notes/${note.id}_${dataset.accession}-source.md\` says where each file came from.`, 'append'));
    });
  }
  return out;
}
