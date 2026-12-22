/* Inventory/*.csv: an index of every note, generated from the note headers. Open it in Excel.
   The notes are the record; these files can always be rebuilt from them. */

import { sortedById } from './vault.js';
import { dirname } from './text.js';
import { writeTextIfChanged } from '../store/base.js';

export const INDEX_COLUMNS = {
  experiments: ['experiment_id', 'title', 'researcher', 'project', 'experiment_type', 'protocols',
    'samples', 'notebook_reference', 'date_started', 'date_completed', 'status', 'tags', 'folder'],
  samples: ['sample_id', 'sample_type', 'title', 'source', 'storage_location', 'date_created', 'status', 'used_in_experiments'],
  protocols: ['protocol_id', 'title', 'version', 'status', 'used_in_experiments'],
  projects: ['project_id', 'title', 'lead', 'status', 'date_started', 'experiments'],
  figures: ['figure_id', 'title', 'label', 'researcher', 'project', 'experiments', 'target', 'tools',
    'date_started', 'date_final', 'status', 'tags', 'folder'],
  manuscripts: ['manuscript_id', 'title', 'lead_author', 'authors', 'project', 'journal', 'figures',
    'supplementary_figures', 'status', 'date_started', 'date_submitted', 'date_accepted', 'doi', 'tags', 'folder'],
  papers: ['paper_id', 'title', 'authors', 'journal', 'year', 'doi', 'pmid', 'pmcid', 'file', 'date_added', 'tags'],
};

const join = (items) => items.join(';');

export function buildIndex(vault) {
  const exps = sortedById(vault.notes.experiment);
  const usedBy = new Map();
  for (const e of exps) {
    for (const key of ['protocols', 'samples', 'project']) {
      for (const ref of e.getList(key)) {
        if (!usedBy.has(ref)) usedBy.set(ref, []);
        usedBy.get(ref).push(e.id);
      }
    }
  }
  const used = (id) => join(usedBy.get(id) || []);
  return {
    experiments: exps.map((e) => ({
      experiment_id: e.id, title: e.get('title'), researcher: e.get('researcher'),
      project: join(e.getList('project')), experiment_type: join(e.getList('experiment_type')),
      protocols: join(e.getList('protocols')), samples: join(e.getList('samples')),
      notebook_reference: e.get('notebook_reference'), date_started: e.get('date_started'),
      date_completed: e.get('date_completed'), status: e.get('status'), tags: join(e.getList('tags')),
      folder: e.folder || dirname(e.path),
    })),
    samples: sortedById(vault.notes.sample).map((s) => ({
      sample_id: s.id, sample_type: s.get('sample_type'), title: s.get('title'), source: s.get('source'),
      storage_location: s.get('storage_location'), date_created: s.get('date_created'), status: s.get('status'),
      used_in_experiments: used(s.id),
    })),
    protocols: sortedById(vault.notes.protocol).map((p) => ({
      protocol_id: p.id, title: p.get('title'), version: p.get('version'), status: p.get('status'),
      used_in_experiments: used(p.id),
    })),
    projects: sortedById(vault.notes.project).map((p) => ({
      project_id: p.id, title: p.get('title'), lead: p.get('lead'), status: p.get('status'),
      date_started: p.get('date_started'), experiments: used(p.id),
    })),
    figures: sortedById(vault.notes.figure).map((f) => ({
      figure_id: f.id, title: f.get('title'), label: f.get('label'), researcher: f.get('researcher'),
      project: join(f.getList('project')), experiments: join(f.getList('experiments')),
      target: f.get('target'), tools: join(f.getList('tools')), date_started: f.get('date_started'),
      date_final: f.get('date_final'), status: f.get('status'), tags: join(f.getList('tags')),
      folder: f.folder || dirname(f.path),
    })),
    manuscripts: sortedById(vault.notes.manuscript).map((m) => ({
      manuscript_id: m.id, title: m.get('title'), lead_author: m.get('lead_author'),
      authors: join(m.getList('authors')), project: join(m.getList('project')), journal: m.get('journal'),
      figures: join(m.getList('figures')), supplementary_figures: join(m.getList('supplementary_figures')),
      status: m.get('status'), date_started: m.get('date_started'), date_submitted: m.get('date_submitted'),
      date_accepted: m.get('date_accepted'), doi: m.get('doi'), tags: join(m.getList('tags')),
      folder: m.folder || dirname(m.path),
    })),
    papers: sortedById(vault.notes.paper).map((p) => ({
      ...Object.fromEntries(INDEX_COLUMNS.papers.map((k) => [k, p.get(k)])), paper_id: p.id, authors: join(p.getList('authors')), tags: join(p.getList('tags')),
    })),
  };
}

/** One CSV field, quoted only when it has to be (the csv module's QUOTE_MINIMAL). */
const csvField = (v) => (/[",\r\n]/.test(v) ? '"' + v.replaceAll('"', '""') + '"' : v);

export function toCsv(columns, rows) {
  return [columns, ...rows.map((r) => columns.map((c) => r[c] ?? ''))].map((r) => r.map(csvField).join(',') + '\n').join('');
}

/** Rewrite Inventory/*.csv. A file is written only when its content changed.
    -> [{ path, rows, written }] */
export async function writeIndex(store, vault) {
  await store.mkdir('Inventory');
  const rows = buildIndex(vault);
  const out = [];
  for (const [name, columns] of Object.entries(INDEX_COLUMNS)) {
    const path = `Inventory/${name}.csv`;
    const written = await writeTextIfChanged(store, path, toCsv(columns, rows[name]));
    out.push({ path, rows: rows[name].length, written });
  }
  return out;
}

export function formatIndexResult(result) {
  return result.map((r) => `${r.written ? 'Wrote' : 'Up to date'} ${r.path} (${r.rows} row${r.rows !== 1 ? 's' : ''})\n`).join('');
}
