/* A manuscript record: recording a submission, numbering its figures, and tracing it back to the
   experiments. Same behaviour and same text as add_submission, number_figures and build_trace in
   scripts/eln.py. */

import { ElnError, RE_EXP_ID_IN_TEXT } from './schema.js';
import { setHeaderField } from './frontmatter.js';
import { loadVault, sections, panelRows, writeSection } from './vault.js';
import { writeIndex } from './inventory.js';
import { slugify } from './names.js';
import { knownInitials, initialsOf, inAnotherNotebook } from './create.js';
import { manuscriptFigures } from './validate.js';
import { manifestPath, verifyManifest } from './closeout.js';
import { tableCell } from './query.js';
import { isoDate, oneLine, strip, validDate, pyRepr, decodeText } from './text.js';
import { writeText, exists, isFile } from '../store/base.js';

function manuscriptOrThrow(vault, id) {
  const note = vault.get(id);
  if (note === null || note.kind !== 'manuscript' || note.folder === null) throw new ElnError(`no manuscript ${id}`, 'not_found');
  return note;
}

async function known(store, vault) {
  const out = await knownInitials(store);
  for (const n of vault.allNotes()) {
    if (initialsOf(n.id)) out.add(initialsOf(n.id));
  }
  return out;
}

/** Record a submission: a folder in 2-submissions/ for the files as sent, a line under Submissions, and the
    journal, the date and the status in the header. -> { id, folder, journal, date, changed: {field: value} } */
export async function addSubmission(store, id, { journal = '', when = '', today = isoDate() } = {}) {
  const vault = await loadVault(store);
  const note = manuscriptOrThrow(vault, id);
  const name = strip(oneLine(journal || '')) || note.get('journal');
  if (!name) throw new ElnError('which journal? Give its name', 'no_journal');
  const date = when || today;
  if (!validDate(date)) throw new ElnError(`date must be YYYY-MM-DD (got ${pyRepr(date)})`, 'bad_date');
  const folderName = `${date.replaceAll('-', '')}_${slugify(name) || 'submission'}`;
  const folder = `${note.folder}/2-submissions/${folderName}`;
  if (await exists(store, folder)) {
    throw new ElnError(`${folder} already exists: that submission is recorded. Put the files that were sent into it`, 'exists');
  }
  await store.mkdir(folder);
  let text = decodeText(await store.readBytes(note.path), true);
  text = writeSection(text, 'Submissions', `- ${date}: sent to ${name}. The files as sent: \`2-submissions/${folderName}/\`. Decision: none yet.`, 'append');
  const changed = {};
  if (!note.get('journal')) changed.journal = name;
  if (!note.get('date_submitted')) changed.date_submitted = date;
  if (['outline', 'draft'].includes(note.get('status'))) changed.status = 'submitted';
  for (const [key, value] of Object.entries(changed)) text = setHeaderField(text, key, value, note.path);
  await writeText(store, note.path, text);
  await writeIndex(store, await loadVault(store));
  return { id, folder, journal: name, date, changed };
}

/** Write the label each figure has in this manuscript ('Figure 2', 'Figure S1') into the figure notes.
    The order of 'figures' and 'supplementary_figures' in the manuscript header is the numbering.
    -> { id, changed, unchanged, elsewhere, missing }, each a list of [figure ID, label] */
export async function numberFigures(store, id) {
  const vault = await loadVault(store);
  const note = manuscriptOrThrow(vault, id);
  const initials = await known(store, vault);
  const out = { id, changed: [], unchanged: [], elsewhere: [], missing: [] };
  for (const [fid, label] of manuscriptFigures(note)) {
    const fig = vault.get(fid);
    if (fig === null || fig.kind !== 'figure') out[inAnotherNotebook(fid, initials) ? 'elsewhere' : 'missing'].push([fid, label]);
    else if (fig.get('label') === label) out.unchanged.push([fid, label]);
    else {
      await writeText(store, fig.path, setHeaderField(decodeText(await store.readBytes(fig.path), true), 'label', label, fig.path));
      out.changed.push([fid, label]);
    }
  }
  if (out.changed.length) await writeIndex(store, await loadVault(store));
  return out;
}

/** What Number figures did, as text. */
export function formatNumbering(r) {
  const lines = [
    ...r.changed.map(([fid, label]) => `${fid}: label set to ${label}`),
    ...r.unchanged.map(([fid, label]) => `${fid}: already ${label}`),
    ...r.elsewhere.map(([fid, label]) => `${fid}: is ${label}, but it is in ${initialsOf(fid)}'s notebook. Its label has to be changed there`),
    ...r.missing.map(([fid, label]) => `${fid}: listed as ${label}, but there is no such figure in Figures/`),
  ];
  return (lines.length ? lines : [`${r.id} lists no figures yet. Add figure IDs to 'figures' in its header, in order`]).join('\n') + '\n';
}

/** From the manuscript to its figures, their panels, and the experiments behind them, as Markdown, with a
    list of what is not ready. It reads the records; it does not judge the science. */
export async function buildTrace(store, vault, id, { today = isoDate() } = {}) {
  const note = manuscriptOrThrow(vault, id);
  const initials = await known(store, vault);
  const cell = tableCell;
  const out = [`# Trace of ${id}`, '', note.get('title'), '',
    `Status: ${note.get('status') || '-'}. Lead author: ${note.get('lead_author') || '-'}. Made ${today}.`, ''];
  const problems = [];
  const experiments = []; // every experiment a figure of this manuscript rests on, in order of first use
  const use = (x) => { if (!experiments.includes(x)) experiments.push(x); };
  const state = (x) => {
    const e = vault.get(x);
    if (e !== null && e.kind === 'experiment') return e.get('status') || '-';
    return inAnotherNotebook(x, initials) ? 'in another notebook' : 'not found';
  };
  const idsIn = (text) => text.match(RE_EXP_ID_IN_TEXT) || [];

  const figures = manuscriptFigures(note);
  if (!figures.length) problems.push("No figures are listed. Add figure IDs to 'figures' in the header, in order.");
  for (const [fid, label] of figures) {
    const fig = vault.get(fid);
    if (fig === null || fig.kind !== 'figure') {
      out.push(`## ${label}: ${fid}`, '');
      if (inAnotherNotebook(fid, initials)) {
        out.push(`In ${initialsOf(fid)}'s notebook. It cannot be read from here.`, '');
        problems.push(`${label} (${fid}) is in ${initialsOf(fid)}'s notebook and was not checked.`);
      } else {
        out.push('There is no such figure in Figures/.', '');
        problems.push(`${label} (${fid}) does not exist in Figures/.`);
      }
      continue;
    }
    out.push(`## ${label}: ${fid}, ${fig.get('title')}`, '',
      `Figure status: ${fig.get('status') || '-'}.` + (fig.get('label') ? ` Label in the figure note: ${fig.get('label')}.` : ''), '');
    if (!['final', 'published'].includes(fig.get('status'))) problems.push(`${label} (${fid}) is ${fig.get('status') || 'without a status'}, not final.`);
    for (const x of fig.getList('experiments')) use(x);
    const rows = panelRows(sections(fig.body).get('Panels') || '').filter((r) => r.some(Boolean));
    if (!rows.length) {
      out.push('The Panels table is empty.', '');
      problems.push(`${label} (${fid}): the Panels table is empty.`);
      continue;
    }
    out.push('| Panel | Shows | From | Experiment status | File |', '|---|---|---|---|---|');
    for (const short of rows) {
      const r = [...short, '', '', '', '', '', ''].slice(0, Math.max(6, short.length));
      const panel = r[0] || '?';
      const sources = idsIn(r[2]);
      const fileCell = strip(r[5].replace(/^`+|`+$/g, ''));
      for (const x of sources) use(x);
      out.push(`| ${cell(panel)} | ${cell(r[1])} | ${cell(r[2])} | ${cell(sources.map((x) => `${x}: ${state(x)}`).join('; '))} | ${cell(fileCell)} |`);
      if (!sources.length) problems.push(`${label} (${fid}), panel ${panel}: no experiment is named under From.`);
      if (!fileCell) problems.push(`${label} (${fid}), panel ${panel}: no file yet.`);
      else if (fig.folder !== null && !(await isFile(store, `${fig.folder}/2-panels/${fileCell.split('/').pop()}`))) {
        problems.push(`${label} (${fid}), panel ${panel}: ${fileCell} is not in 2-panels/.`);
      }
    }
    out.push('');
  }
  const claims = panelRows(sections(note.body).get('Claims') || '').filter((r) => r.some(Boolean)).map((r) => [...r, '', '', ''].slice(0, Math.max(3, r.length)));
  out.push('## Claims', '');
  if (claims.length) out.push('| Claim | Figure and panel | Experiments |', '|---|---|---|');
  else {
    out.push('The Claims table is empty.', '');
    problems.push('The Claims table is empty: nothing says which figure and which experiments each claim rests on.');
  }
  claims.forEach((r, i) => {
    const cited = idsIn(r[2]);
    for (const x of cited) use(x);
    out.push(`| ${cell(r[0])} | ${cell(r[1])} | ${cell(cited.map((x) => `${x}: ${state(x)}`).join('; ') || r[2])} |`);
    if (!strip(r[1])) problems.push(`Claim ${i + 1} names no figure.`);
    if (!cited.length) problems.push(`Claim ${i + 1} names no experiment.`);
  });
  if (claims.length) out.push('');
  out.push('## Experiments', '');
  if (experiments.length) out.push('| Experiment | Title | Status | Files since completion |', '|---|---|---|---|');
  else out.push('None.', '');
  for (const x of experiments) {
    const e = vault.get(x);
    if (e === null || e.kind !== 'experiment') {
      const elsewhere = inAnotherNotebook(x, initials);
      out.push(`| ${x} | | ${elsewhere ? 'in another notebook' : 'not found'} | |`);
      problems.push(elsewhere ? `${x} is in ${initialsOf(x)}'s notebook and was not checked.` : `${x} does not exist in Experiments/.`);
      continue;
    }
    let files = '';
    if (e.get('status') !== 'complete') problems.push(`${x} is ${e.get('status') || 'without a status'}, not complete.`);
    else if (e.folder === null || !(await exists(store, manifestPath(e.folder, x)))) {
      files = 'no manifest';
      problems.push(`${x} is complete but has no manifest, so changes to its files cannot be seen.`);
    } else {
      try {
        const v = await verifyManifest(store, e.folder, x);
        const changed = v.missing.length + v.modified.length + v.added.length;
        files = changed ? `${v.modified.length} modified, ${v.missing.length} missing, ${v.added.length} added` : 'unchanged';
        if (changed) problems.push(`${x}: files changed since it was marked complete (${files}).`);
      } catch (err) {
        if (!(err instanceof ElnError)) throw err;
        files = 'manifest damaged';
        problems.push(`${x}: its manifest is damaged, so changes to its files cannot be seen.`);
      }
    }
    out.push(`| ${x} | ${cell(e.get('title'))} | ${e.get('status') || '-'} | ${files} |`);
  }
  if (experiments.length) out.push('');
  out.push('## Not ready', '');
  out.push(...(problems.length ? problems.map((p) => `- ${p}`) : ['Nothing found.']));
  out.push('', 'This list comes from the records: statuses, the Panels tables, and the file checksums written when an '
    + 'experiment was marked complete. It does not say whether an experiment was repeated, whether the '
    + 'statistics are right, or whether the text matches the figures.', '');
  return out.join('\n');
}
