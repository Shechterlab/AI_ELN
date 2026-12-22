/* Finding notes, the lab-meeting brief, and the plain-text export for pasting into a chat. */

import { ElnError, MEETING_TAG, REF_FIELDS, KIND_DIR, RE_PAPER_ID_IN_TEXT } from './schema.js';
import { sections, ciIn, sortedById, figureExperiments } from './vault.js';
import { RE_MD_IMAGE, imagePath } from './markdown.js';
import { cmp, isoDate, daysBefore, validDate, strip, rstrip, words, normpath, joinPath, dirname } from './text.js';

/** The kinds of record each filter can be used on. */
export const FILTER_KINDS = {
  project: ['experiment', 'figure', 'manuscript'], sample: ['experiment'], protocol: ['experiment'], exp_type: ['experiment'],
  experiment: ['figure'], figure: ['manuscript'],
};

/** Notes of one kind that match every filter given. Matching ignores case. */
export function findNotes(vault, kind, { project, status, researcher, tag, sample, protocol, exp_type, text, experiment, figure } = {}) {
  /* a filter the kind does not have would quietly match nothing */
  const given = { project, sample, protocol, exp_type, experiment, figure };
  for (const [name, kinds] of Object.entries(FILTER_KINDS)) {
    if (given[name] && !kinds.includes(kind)) throw new ElnError(`the filter '${name}' applies to ${kinds.map((k) => k + 's').join(' and ')}, not to ${kind}s`, 'bad_filter');
  }
  const out = [];
  for (const n of vault.notes[kind]) {
    if (!n.id) continue;
    if (project && !ciIn(project, n.getList('project'))) continue;
    if (status && n.get('status').toLowerCase() !== status.toLowerCase()) continue;
    if (researcher && !['researcher', 'lead', 'lead_author', 'authors'].map((k) => n.get(k)).join(' ').toLowerCase().includes(researcher.toLowerCase())) continue;
    if (tag && !ciIn(tag, n.getList('tags'))) continue;
    if (sample && !ciIn(sample, n.getList('samples'))) continue;
    if (protocol && !ciIn(protocol, n.getList('protocols'))) continue;
    if (exp_type && !ciIn(exp_type, n.getList('experiment_type'))) continue;
    if (experiment && !ciIn(experiment, n.getList('experiments'))) continue;
    if (figure && !ciIn(figure, [...n.getList('figures'), ...n.getList('supplementary_figures')])) continue;
    if (text) {
      /* every word must appear somewhere in the ID, the header, or the body */
      const hay = [n.id, ...Object.keys(n.fields).map((k) => n.get(k)), n.body].join('\n').toLowerCase();
      if (!words(text.toLowerCase()).every((w) => hay.includes(w))) continue;
    }
    out.push(n);
  }
  return out.sort((a, b) => cmp(a.id, b.id));
}

const clean = (text) => strip((text || '').replace(/<!--.*?-->/gs, '')) || '_(not written yet)_';

/** One section of a note inside the brief. The brief is saved in Inventory/, so a figure linked
    relative to the note is re-pointed from there; a table or list starts on its own line so it still
    renders as one. */
function briefSection(name, raw, noteDir) {
  const text = clean(raw).replace(RE_MD_IMAGE, (all, alt, a, b) => {
    const src = imagePath(a || b);
    if (/^(https?:\/\/|\/|data:)/.test(src)) return all;
    const to = normpath(joinPath('..', noteDir, src));
    return `![${alt || ''}](${/[ ()]/.test(to) ? `<${to}>` : to})`;
  });
  return text.includes('\n') || '|-*#>!`'.includes(text[0]) ? `**${name}.**\n\n${text}` : `**${name}.** ${text}`;
}

/** The lab-meeting brief as Markdown: flagged experiments, active ones by project, recent completions. */
export function buildReport(vault, { days = 30, today = isoDate() } = {}) {
  const exps = sortedById(vault.notes.experiment);
  const out = [`# Lab meeting brief - ${today}`, ''];

  const flagged = exps.filter((e) => ciIn(MEETING_TAG, e.getList('tags')));
  out.push('## Flagged for discussion', '');
  if (!flagged.length) out.push('_Nothing flagged. To flag an experiment, open it and click Flag for lab meeting._', '');
  for (const e of flagged) {
    const secs = sections(e.body);
    const proj = e.getList('project').join(', ') || '-';
    out.push(`### ${e.id} - ${e.get('title')}`);
    out.push(`${e.get('researcher')} | project: ${proj} | status: ${e.get('status')} | started ${e.get('date_started')} | \`${e.path}\``);
    out.push('');
    for (const name of ['Objective', 'Results', 'Interpretation', 'Decision']) {
      out.push(briefSection(name, secs.get(name) || '', dirname(e.path)), '');
    }
  }

  out.push('## Active experiments by project', '');
  const active = exps.filter((e) => e.get('status') === 'active');
  const byProject = new Map();
  for (const e of active) {
    const projects = e.getList('project');
    for (const p of projects.length ? projects : ['(no project)']) {
      if (!byProject.has(p)) byProject.set(p, []);
      byProject.get(p).push(e);
    }
  }
  if (!active.length) out.push('_No active experiments._', '');
  for (const p of [...byProject.keys()].sort(cmp)) {
    out.push(`### ${p}`, '', '| ID | Title | Researcher | Started | Paper notebook |', '|---|---|---|---|---|');
    for (const e of byProject.get(p)) {
      out.push(`| ${e.id} | ${tableCell(e.get('title'))} | ${tableCell(e.get('researcher'))} | ${e.get('date_started')} | ${tableCell(e.get('notebook_reference')) || '-'} |`);
    }
    out.push('');
  }

  const cutoff = daysBefore(today, days);
  const recent = exps.filter((e) => e.get('status') === 'complete' && validDate(e.get('date_completed')) && e.get('date_completed') >= cutoff);
  out.push(`## Completed in the last ${days} days`, '');
  if (!recent.length) out.push('_None._');
  for (const e of recent) out.push(`- **${e.id}** ${e.get('title')} (${e.get('researcher')}, completed ${e.get('date_completed')})`);
  out.push('');
  const paused = exps.filter((e) => ['paused', 'abandoned'].includes(e.get('status')));
  if (paused.length) {
    out.push('## Paused / abandoned', '');
    for (const e of paused) out.push(`- **${e.id}** ${e.get('title')} - ${e.get('status')}`);
    out.push('');
  }
  return rstrip(out.join('\n')) + '\n';
}

export const EXPORT_PRIMER = `This is an export from a lab research record (AI_ELN, @LAB@). Each note
below is a Markdown file with a small YAML header; the file path is given on
the \`==== ... ====\` line above it.

How to read it:
- IDs: experiments are \`{INITIALS}e{NNNN}\` (e.g. JSRe0002); samples are
  \`{INITIALS}{letter}{NNNN}\` (p plasmid, i oligo, a antibody, c cell-line,
  m mouse-line, t peptide, r protein-prep, s slide, g gel); protocols are
  \`P_{Name}\`; figures are \`{INITIALS}f{NNNN}\`; manuscripts are \`M_{Name}\`;
  published papers are \`L_{Name}\`; projects are named. A bare ID anywhere is a reference.
- Experiment notes always have these sections: Objective, Experimental
  design, Methods, Deviations from protocol, Results, Interpretation,
  Decision, Follow-up experiments, Files.
- Experiment \`status\` is active | complete | paused | abandoned.
- A figure note has a Panels table, one row per panel: Panel, Shows, From
  (the experiment the data came from), Data, Made with, File. Figure
  \`status\` is draft | final | published | retired.
- A manuscript note lists figure IDs in \`figures\`, in order: the first is
  Figure 1 (\`supplementary_figures\`: Figure S1, ...). Its Claims table has one
  row per claim: Claim, Figure and panel, Experiments. Manuscript \`status\` is
  outline | draft | submitted | in-revision | accepted | published | abandoned.
- An ID with other initials than the rest is a record in another person's
  notebook. It is not in this export unless its note is below.

Rules for answering questions about this material:
1. Cite the experiment ID (e.g. "JSRe0002") for every factual claim about a result.
2. If the notes don't contain the answer, say so. Do not fill gaps with plausible guesses.
3. Never invent data, numbers, figures, or experiments that are not in the notes.
4. Treat a single experiment as preliminary unless a note says it was replicated.
`;

/** Which experiments an export covers: a project, a status, listed IDs, or everything. */
export function selectForExport(vault, { project = '', experiment_ids = [], status = '', all = false } = {}) {
  const exps = vault.notes.experiment.filter((n) => n.id);
  if (all && (project || status || experiment_ids.length)) {
    throw new ElnError('choose everything, or a project, a status, or a list of experiments; not both', 'bad_scope');
  }
  let chosen = [];
  if (all) chosen = exps;
  else {
    /* a project and a status together mean "the experiments of this project with this status" */
    if (project || status) chosen.push(...findNotes(vault, 'experiment', { project, status }));
    const lower = new Map([...vault.byId.keys()].map((i) => [i.toLowerCase(), i]));
    for (const id of experiment_ids) {
      const n = vault.get(lower.get(id.toLowerCase()) || id); // 'jsre0002' means JSRe0002
      if (n === null || n.kind !== 'experiment') throw new ElnError(`experiment ${id} not found`, 'not_found');
      chosen.push(n);
    }
  }
  const seen = new Set();
  const out = [...chosen].sort((a, b) => cmp(a.id, b.id)).filter((n) => !seen.has(n.id) && seen.add(n.id));
  for (const n of out) {
    const twins = exps.filter((x) => x.id === n.id).map((x) => x.path);
    if (twins.length > 1) {
      throw new ElnError(`two experiments have the ID ${n.id} (${twins.slice(0, 2).join(' and ')}). An export would leave one `
        + 'of them out. Give one a new ID first; Check lists every such pair.', 'duplicate_id');
    }
  }
  return out;
}

/** Text for one cell of a Markdown table: a | would start a new cell. */
export const tableCell = (text) => text.replaceAll('|', '\\|');

const KIND_ORDER = { project: 0, protocol: 1, sample: 2, experiment: 3, figure: 4, manuscript: 5, paper: 6 };

/** The projects, protocols, samples, and experiments that the chosen experiments refer to; the figures that
    have a panel from one of the chosen experiments; the manuscripts that list one of those figures; and every
    other figure those manuscripts list. An export of a project also brings the figures and manuscripts of that
    project, and an export of everything (all) brings every figure and manuscript. A paper that one of all these notes cites
    comes along too. */
export function relatedNotes(vault, experiments, { all = false, project = '' } = {}) {
  const seen = new Set(experiments.map((e) => e.id));
  const extras = [];
  for (const e of experiments) {
    for (const key of Object.keys(REF_FIELDS.experiment)) {
      for (const ref of e.getList(key)) {
        const t = vault.get(ref);
        if (t !== null && !seen.has(t.id)) {
          seen.add(t.id);
          extras.push(t);
        }
      }
    }
  }
  const chosen = new Set(experiments.map((e) => e.id));
  const wanted = (n) => all || (!!project && ciIn(project, n.getList('project')));
  const listed = (m) => [...m.getList('figures'), ...m.getList('supplementary_figures')];
  const figures = new Set(vault.notes.figure.filter((f) => f.id && (wanted(f) || figureExperiments(f).some((x) => chosen.has(x)))).map((f) => f.id));
  const manuscripts = vault.notes.manuscript.filter((m) => m.id && !seen.has(m.id) && (wanted(m) || listed(m).some((x) => figures.has(x))));
  for (const m of manuscripts) for (const f of listed(m)) figures.add(f); // a manuscript brings every figure it lists
  extras.push(...vault.notes.figure.filter((f) => figures.has(f.id) && !seen.has(f.id)), ...manuscripts);
  const cited = new Set([...experiments, ...extras].flatMap((n) => n.text.match(RE_PAPER_ID_IN_TEXT) || []));
  extras.push(...vault.notes.paper.filter((p) => p.id && (all || cited.has(p.id))));
  return extras.sort((a, b) => KIND_ORDER[a.kind] - KIND_ORDER[b.kind] || cmp(a.id, b.id));
}

/** The notes that cite a paper: its ID stands somewhere in them. */
export const citedIn = (vault, id) => [...vault.allNotes()].filter((n) => n.id && n.id !== id && (n.text.match(RE_PAPER_ID_IN_TEXT) || []).includes(id)).sort((a, b) => cmp(a.id, b.id));

/** The records these notes refer to that are kept in another person's notebook. `elsewhere(id)` says whether
    an ID belongs to another notebook (inAnotherNotebook with the notebook's known initials). */
export function notHere(vault, notes, elsewhere) {
  const out = new Set();
  for (const n of notes) {
    const refs = Object.keys(REF_FIELDS[n.kind]).flatMap((key) => n.getList(key));
    for (const ref of n.kind === 'figure' ? [...refs, ...figureExperiments(n)] : refs) {
      if (vault.get(ref) === null && elsewhere(ref)) out.add(ref);
    }
  }
  return [...out].sort(cmp);
}

/** One Markdown document: a primer on how to read the notes, a table of the experiments, then every note. */
export function buildExport(vault, experiments, { related = true, today = isoDate(), labName = 'Lab', all = false, project = '', elsewhere = () => false } = {}) {
  const extras = related ? relatedNotes(vault, experiments, { all, project }) : [];
  const out = [`# AI_ELN export - ${today}`, '', EXPORT_PRIMER.replace('@LAB@', labName), '## Inventory of exported experiments', '',
    '| ID | Title | Researcher | Project | Status | Started | Completed |', '|---|---|---|---|---|---|---|'];
  for (const e of experiments) {
    out.push(`| ${e.id} | ${tableCell(e.get('title'))} | ${tableCell(e.get('researcher'))} | ${e.getList('project').join(', ') || '-'} | `
      + `${e.get('status')} | ${e.get('date_started')} | ${e.get('date_completed') || '-'} |`);
  }
  const away = notHere(vault, [...experiments, ...extras], elsewhere);
  if (away.length) out.push('', `Referred to, but kept in another person's notebook and so not in this export: ${away.join(', ')}.`);
  out.push('', '## Notes', '');
  for (const n of [...experiments, ...extras]) out.push(`==== ${n.path} ====`, rstrip(n.text), '');
  return rstrip(out.join('\n')) + '\n';
}

/** A short word for file names: the project, the first IDs, the status, or 'export'. */
export function exportScope({ project = '', experiment_ids = [], status = '', all = false } = {}) {
  if (all) return 'all';
  if (project) return project;
  if (experiment_ids.length) return experiment_ids.slice(0, 3).join('-');
  return status || 'export';
}

/** README.md of an export folder: what the folder holds and a table of the experiments. */
export function exportReadme(experiments, extras, { raw = true, today = isoDate(), labName = 'Lab', all = false, away = [] } = {}) {
  const kinds = new Set(extras.map((n) => n.kind));
  const others = ['protocol', 'sample', 'project'].filter((k) => kinds.has(k)).map((k) => KIND_DIR[k]);
  const out = [`# Notebook export - ${today}`, '',
    `${experiments.length} experiment${experiments.length !== 1 ? 's' : ''} from ${labName}, copied out of the lab notebook as ordinary files.`,
    'The notes are Markdown text and the data files are as they were. No special software is needed to read them.',
    '', '## What is here', '',
    '- `all-notes.md`: every note in one file, with an explanation of the IDs and sections at the top. Paste it into an AI chat, or attach it.',
    '- `Experiments/`: one folder per experiment, laid out as in the notebook (`1-notes`, `2-data_raw`, `3-code`, `4-data_processed`, `5-figures`).'];
  if (others.length) out.push('- ' + others.map((d) => `\`${d}/\``).join(', ') + ': the records the experiments refer to.');
  if (kinds.has('figure')) out.push('- `Figures/`: the figures that go with these experiments, each with its panels, its layout file, and its finished versions.');
  if (kinds.has('manuscript') && all) out.push('- `Manuscripts/`: the manuscripts, each with its drafts, submissions, and reviews.');
  else if (kinds.has('manuscript')) out.push('- `Manuscripts/`: the notes of the manuscripts that list one of those figures. Their drafts, submissions, and reviews were left out; they come with an export of everything.');
  if (kinds.has('paper')) out.push('- `Papers/`: the notes of the published papers these records cite. Full texts and PDFs were left out.');
  out.push('- `Inventory/`: index tables (CSV) of what is in this folder.');
  out.push('- `notebook.md`: whose notebook this was copied from and the last IDs given out there, so a record made in this copy does not reuse a number.', '');
  if (away.length) out.push(`Not in this export, because they are kept in another person's notebook: ${away.join(', ')}.`, '');
  if (!raw) out.push('Raw data was left out: each `2-data_raw/` is empty. `raw_data_path` in each note says where the raw data is kept. Verify lists the raw files as missing in this copy.', '');
  out.push('The folder is laid out like a notebook, so the notebook page and tools can open it.', '', '## Experiments', '',
    '| ID | Title | Researcher | Project | Status | Started | Completed |', '|---|---|---|---|---|---|---|');
  for (const e of experiments) {
    out.push(`| ${e.id} | ${tableCell(e.get('title'))} | ${tableCell(e.get('researcher'))} | ${e.getList('project').join(', ') || '-'} | `
      + `${e.get('status')} | ${e.get('date_started')} | ${e.get('date_completed') || '-'} |`);
  }
  return out.join('\n') + '\n';
}
