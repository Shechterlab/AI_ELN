/* The tool registry: everything the notebook can do, as named operations with JSON in and JSON out.

   The page calls these. The MCP server (mcp/server.mjs) lists and calls these. A function-calling
   model can be handed these (see openAiTools). A new integration is an adapter over this list;
   the operations themselves live in the other lib/ files and do not change.

     callTool(ctx, name, args) -> result object      ctx = { store, person: { initials, researcher }, today }

   Each tool has a JSON Schema for its arguments, so any client can validate or describe it. */

import { ElnError, KINDS, ID_FIELD, SUBFOLDERS, FIGURE_SUBFOLDERS, MANUSCRIPT_SUBFOLDERS, STATUS, SAMPLE_TYPES, MEETING_TAG, REQUIRED, DATE_FIELDS, REQUIRED_SECTIONS, RE_EXP_ID, ID_SHAPE } from './schema.js';
import { parseFrontMatter, setHeaderField, csvItems } from './frontmatter.js';
import { loadVault, ciIn, sortedById, writeSection, sections } from './vault.js';
import { templateKeys } from './templates.js';
import { validateVault, formatIssues, countIssues } from './validate.js';
import { writeIndex, formatIndexResult } from './inventory.js';
import { createExperiment, createSample, createProtocol, createProject, createFigure, createManuscript, addFile, requireFolder, notebookPerson, knownInitials, inAnotherNotebook, initialsOf, addMissingProtocolCopies, properIds } from './create.js';
import { needsAttention, repairRecord } from './attention.js';
import { adoptFolder, adoptableFolders } from './adopt.js';
import { addSubmission, formatSubmission, numberFigures, formatNumbering, buildTrace } from './manuscript.js';
import { exportFolder, elsewhereTest } from './exportfolder.js';
import { plotTable, plotWords, freeWords, insideExperiment, placePanel, picturesOf, readPicture, CHAT_IMAGES } from './figures.js';
import { PLOT_KINDS, ERROR_BARS } from './plot.js';
import { extension, protocolFiles, protocolFileId, protocolText, protocolSections, canConvert } from './protocols.js';
import { addPaper, addPaperFile, paperFiles, newPaperFiles, lookUp, fullText, fullTextFile, fullTextPath, savedText } from './papers.js';
import { checkFigure } from './figcheck.js';
import { JOURNALS } from './journals.js';
import { lookUpDataset, getDataset, sizeText } from './datasets.js';
import { methodsIn, sectionIn, headingsIn } from './jats.js';
import { citedIn, findNotes, buildReport, buildExport, selectForExport, exportScope } from './query.js';
import { completeExperiment, verifyExperiments, formatVerify, renderSnapshot } from './closeout.js';
import { buildEln } from './elnfile.js';
import { CONVENTIONS_SUMMARY } from './conventions.js';
import { sha256Hex } from './sha256.js';

export { writeSection };
import { loadLab } from './lab.js';
import { cleanInitials, slugify, fileNameFor } from './names.js';
import { isoDate, splitlines, strip, normpath, decodeText, fromBase64, toBase64, utf8, cmp, validDate, pyRepr, basename, stem } from './text.js';
import { writeText, walkFiles, withLock, isFile } from '../store/base.js';

const str = (description, extra = {}) => ({ type: 'string', description, ...extra });
/** one line of text for a header field */
const line = (description, extra = {}) => ({ type: 'string', description, maxLength: 500, ...extra });
const bool = (description) => ({ type: 'boolean', description });
const list = (description) => ({ type: 'array', items: { type: 'string' }, description });
const obj = (properties, required = []) => ({ type: 'object', properties, required, additionalProperties: false });

/** Who is creating this? Initials given with the call (or as a flag: ctx.explicit), then the owner named
    in the notebook's notebook.md, then the saved settings (ctx.person). A notebook that names its owner is
    that person's: settings left by someone else do not put their initials into it. Same as resolve_person
    in scripts/eln.py. */
async function person(ctx, args) {
  if (args.initials && !cleanInitials(args.initials)) {
    throw new ElnError(`initials must be 2 to 4 letters, e.g. JSR (got ${pyRepr(args.initials)})`, 'bad_initials');
  }
  const given = ctx.explicit || {};
  const flag = cleanInitials(args.initials || '') || cleanInitials(given.initials || '');
  const saved = (ctx.person && cleanInitials(ctx.person.initials || '')) || '';
  const savedName = (ctx.person && ctx.person.researcher) || '';
  const [book, owner] = await notebookPerson(ctx.store);
  if (flag && book && flag !== book) {
    throw new ElnError(`this notebook belongs to ${owner || book} (${book}), and records in it get ${book} IDs. A record for ${flag} belongs in ${flag}'s own notebook`, 'not_the_owner');
  }
  const initials = flag || book || saved;
  if (!initials) {
    throw new ElnError('initials are needed (2 to 4 letters, e.g. JSR): pass "initials", or write them into notebook.md in the notebook folder', 'no_initials');
  }
  /* a name belongs to its initials: someone else's initials do not get the saved person's name */
  const researcher = args.researcher || given.researcher || (initials === book ? owner : '') || (initials === saved ? savedName : '') || initials;
  return { initials, researcher };
}

function insidePath(path) {
  const p = normpath(String(path || '').replaceAll('\\', '/'));
  if (p === '.' || p.startsWith('..') || p.startsWith('/') || /^[A-Za-z]:/.test(p)) throw new ElnError(`path must be inside the notebook folder: ${path}`, 'bad_path');
  return p;
}

function noteOrThrow(vault, id, kind = '') {
  const note = vault.get(id);
  if (note === null || (kind && note.kind !== kind)) throw new ElnError(`no ${kind || 'note'} ${id}`, 'not_found');
  return note;
}

const brief = (n) => ({
  id: n.id, kind: n.kind, title: n.get('title'), status: n.get('status'), path: n.path,
  ...(n.kind === 'experiment' ? {
    researcher: n.get('researcher'), project: n.getList('project'), date_started: n.get('date_started'),
    date_completed: n.get('date_completed'), tags: n.getList('tags'), folder: n.folder,
  } : {}),
  ...(n.kind === 'sample' ? { sample_type: n.get('sample_type'), storage_location: n.get('storage_location') } : {}),
  ...(n.kind === 'protocol' ? { version: n.get('version') } : {}),
  ...(n.kind === 'project' ? { lead: n.get('lead') } : {}),
  ...(n.kind === 'paper' ? { authors: n.getList('authors'), journal: n.get('journal'), year: n.get('year'), doi: n.get('doi'), pmid: n.get('pmid') } : {}),
  ...(n.kind === 'figure' ? {
    researcher: n.get('researcher'), label: n.get('label'), target: n.get('target'), project: n.getList('project'),
    experiments: n.getList('experiments'), date_started: n.get('date_started'), date_final: n.get('date_final'), folder: n.folder,
  } : {}),
  ...(n.kind === 'manuscript' ? {
    lead_author: n.get('lead_author'), journal: n.get('journal'), project: n.getList('project'), figures: n.getList('figures'),
    supplementary_figures: n.getList('supplementary_figures'), date_started: n.get('date_started'), date_submitted: n.get('date_submitted'), folder: n.folder,
  } : {}),
});

/** The files of an experiment or a figure, by subfolder, as paths inside the subfolder. Files in folders below it
    (an adopted folder in 2-data_raw, for one) are included; the subfolder's README and hidden files are not. */
export async function experimentFiles(store, note) {
  const out = {};
  for (const sub of note.kind === 'figure' ? FIGURE_SUBFOLDERS : note.kind === 'manuscript' ? MANUSCRIPT_SUBFOLDERS : SUBFOLDERS) {
    const dir = `${note.folder}/${sub}`;
    out[sub] = (await walkFiles(store, dir)).map((p) => p.slice(dir.length + 1))
      .filter((rel) => rel.toLowerCase() !== 'readme.md' && !rel.split('/').some((part) => part.startsWith('.')));
  }
  return out;
}

export const MAX_NOTE = 2000000;

/** What must be right in a header before an edited note is saved: its type, the required fields, the
    status, the dates. The full check (references, sections, file names) is Check. What was wrong `before` the
    edit does not stand in its way: Check lists it. Same as note_save_errors in scripts/eln.py. */
export function noteSaveErrors(kind, fields, before = null) {
  const textOf = (key) => (Array.isArray(fields[key]) ? fields[key].join(', ') : typeof fields[key] === 'string' ? fields[key] : '');
  const out = [];
  if (textOf('type') !== kind) out.push(`'type' must stay ${kind}`);
  for (const key of REQUIRED[kind]) {
    if (!strip(textOf(key))) out.push(`'${key}' is missing or empty`);
  }
  const status = textOf('status');
  if (status && !STATUS[kind].includes(status)) out.push(`status ${pyRepr(status)} is not one of ${STATUS[kind].join(' | ')}`);
  for (const key of DATE_FIELDS[kind]) {
    if (textOf(key) && !validDate(textOf(key))) out.push(`'${key}' must be a date written YYYY-MM-DD (got ${pyRepr(textOf(key))})`);
  }
  const known = before ? noteSaveErrors(kind, before) : [];
  return out.filter((e) => !known.includes(e));
}

/** Save the whole text of a note after checking the header still parses and the ID did not change. */
/** What a note's text looked like when it was read: sent back with a save, it shows whether the file changed since. */
export const textStamp = (text) => sha256Hex(utf8(text));

export async function saveNoteText(store, vault, id, input, seen = '') {
  const note = noteOrThrow(vault, id);
  if (seen && textStamp(decodeText(await store.readBytes(note.path), false)) !== seen) {
    throw new ElnError(`Not saved: ${note.path} was changed by another program (or by a sync) after it was read. `
      + 'Read the note again and make the change in that version', 'changed_since');
  }
  const text = String(input).replace(/\r\n?/g, '\n');
  if (text.length > MAX_NOTE) throw new ElnError(`a note can be at most ${MAX_NOTE.toLocaleString('en-US')} characters; put large tables in a file in the experiment folder`, 'too_large');
  const { fields, problems } = parseFrontMatter(text);
  const added = problems.filter((p) => !note.problems.includes(p));
  if (added.length) throw new ElnError('Header problem: ' + added.join('; '), 'bad_header');
  if (fields[ID_FIELD[note.kind]] !== id) throw new ElnError(`The header's ${ID_FIELD[note.kind]} must stay ${id}.`, 'id_changed');
  const errors = noteSaveErrors(note.kind, fields, note.fields);
  if (errors.length) throw new ElnError('Not saved. In the header: ' + errors.join('; ') + '.', 'bad_header');
  /* a section every note of this kind has is not dropped by a save: that is how half a note gets lost */
  const kept = sections(text);
  const gone = REQUIRED_SECTIONS[note.kind].filter((name) => sections(note.text).has(name) && !kept.has(name));
  if (gone.length) {
    throw new ElnError(`Not saved: the line '## ${gone.join("', '## ")}' is missing. Put it back and save again; a section can stay empty`, 'sections_removed');
  }
  await writeText(store, note.path, text.endsWith('\n') ? text : text + '\n');
  const after = await loadVault(store);
  /* a protocol written into an experiment's header after the experiment was made gets its copy now */
  if (after.get(id)) await addMissingProtocolCopies(store, after.get(id));
  await writeIndex(store, after);
  return note.path;
}

/** One panel into a figure: the row is worked out first, then the file is written, then the note is saved. `source` is
    { bytes, name, words } for a new file, { there: name } for one already in 2-panels, or null for a row without one. */
async function savePanel(store, vault, id, row, source) {
  const n = noteOrThrow(vault, id);
  if (n.kind !== 'figure' || !n.folder) throw new ElnError(`${id} is not a figure. Panels go into a figure, e.g. JSRf0001`, 'not_found');
  const panel = strip(String(row.panel || ''));
  if (!/^[A-Za-z]{1,2}$/.test(panel)) throw new ElnError('"panel" is the panel letter, e.g. a', 'bad_arguments');
  const from = row.from ? await properIds(store, row.from, 'experiment') : '';
  if (from && !RE_EXP_ID.test(from)) throw new ElnError(`${pyRepr(from)} is not an experiment ID (${ID_SHAPE})`, 'bad_name');
  const dir = `${n.folder}/2-panels`;
  let file = '', words = '';
  if (source && source.there) {
    if (!(await isFile(store, `${dir}/${source.there}`))) throw new ElnError(`there is no ${source.there} in 2-panels/`, 'not_found');
    file = source.there;
  } else if (source) {
    const named = (w) => fileNameFor(id, { originalName: source.name, description: w, panel });
    words = await freeWords(store, dir, named, source.words || slugify(row.shows) || slugify(source.name.replace(/\.[^.]*$/, '').replace(/^[A-Z]{2,4}[ef][0-9]{4}_(R_)?/, '')) || 'panel');
    file = named(words);
  }
  let text = placePanel(n.text, n.text, { ...row, panel, from, file });
  if (from && !ciIn(from, n.getList('experiments'))) text = setHeaderField(text, 'experiments', [...n.getList('experiments'), from], n.path);
  if (source && !source.there) await addFile(store, vault, { id, subfolder: '2-panels', original_name: source.name, description: words, panel, bytes: source.bytes });
  await saveNoteText(store, vault, id, text);
  return { id, panel, from, file, path: file ? `${dir}/${file}` : null };
}

const CREATE_COMMON = {
  initials: str('Leave out. A notebook\'s records get its owner\'s initials (see notebook.md); other initials are refused. Needed only for the first record in a notebook that names no owner yet: that person becomes the owner.'),
  researcher: str('Full name that goes with the initials. Leave out in a notebook that names its owner.'),
};

const pickFile = (files, id) => { const found = files.filter((f) => f.id === id); return found.find((x) => canConvert(x.file)) || found[0]; };

/** A protocol file as a record. `steps`: whether anything was found for the procedure. */
async function protocolFromFile(ctx, { file, bytes, id = '', name = '', title = '', today, index = true }) {
  const short = name || (id || slugify(stem(file).replace(/^[Pp][_-]/, ''))).replace(/^P_/, '');
  const { title: found, sections: parts, notes } = await protocolSections(file, bytes);
  const line1 = `- ${today}: made from \`${file.replaceAll('`', '')}\``;
  const log = parts['Change log'] ? `${parts['Change log']}\n\n${line1}` : line1;
  const r = await createProtocol(ctx.store, { name: short, title: title || found, sections: { ...parts, 'Change log': log }, today, index });
  return { ...r, from: file, notes, steps: !!parts.Procedure };
}

/** A part of a paper's methods as a protocol record: the paper's own words, with the paper cited. */
async function methodProtocol(ctx, a, today) {
  const n = noteOrThrow(await loadVault(ctx.store), a.paper, 'paper');
  const parts = methodsIn(await savedText(ctx.store, n));
  if (!parts.length) throw new ElnError(`no methods were found in the full text of ${n.id}`, 'no_section');
  const wanted = strip(a.section || '').toLowerCase();
  const m = parts.find((p) => p.title.toLowerCase() === wanted) || (wanted && parts.find((p) => p.title.toLowerCase().includes(wanted)));
  if (!m) throw new ElnError(`give "section", one of: ${parts.map((p) => p.title).join('; ')}`, 'no_section');
  const doi = n.get('doi');
  const cite = strip(splitlines(n.body).find((l) => l.includes(doi || n.get('title')) && !l.startsWith('#')) || n.get('title'));
  const r = await createProtocol(ctx.store, {
    name: a.name || `${slugify(m.title, 45)}-${n.id.slice(2)}`, title: a.title || m.title, today, references: [n.id, doi].filter(Boolean),
    sections: { Purpose: `As published in ${n.id}: ${cite}`, Procedure: `The paper's own words:\n\n${m.text}`, 'Change log': `- ${today}: taken from "${m.title}" in ${n.id}` },
  });
  return { ...r, from: n.id, notes: [`The text is as published${n.get('license') ? ` (${n.get('license')})` : ''}. Write it as steps, and look up what the paper leaves out.`] };
}

/** A paper of the lab's own that is out, as a manuscript record: what the publisher has, the legends, and the text. */
async function manuscriptFromPaper(ctx, a, today) {
  const p = await lookUp(a.doi);
  const there = sortedById((await loadVault(ctx.store)).notes.manuscript).find((n) => [n.get('doi'), n.get('preprint')].some((d) => d && p.doi && d.toLowerCase() === p.doi.toLowerCase()));
  if (there) throw new ElnError(`${there.id} is the record of that paper already`, 'exists');
  const read = await fullText(p);
  const [first] = p.people;
  const r = await createManuscript(ctx.store, {
    ...a, name: a.name || `${slugify((first || {}).last || 'Paper')}-${p.year}`, title: a.title || p.title, lead_author: a.lead_author || (first || {}).full || '',
    authors: a.authors || p.people.map((x) => x.short.replaceAll(',', ' ')).join(', '), journal: a.journal || p.journal,
    tags: p.preprint ? a.tags : [a.tags, 'adopted'].filter(Boolean).join(', '),
    fields: p.preprint ? { preprint: p.doi } : { status: 'published', doi: p.doi, date_submitted: read ? read.received : '', date_accepted: read ? read.accepted : '' },
    sections: { Summary: p.abstract.replace(/^(#+\s)/gm, '\\$1'), 'Data and code availability': read ? read.availability.replace(/^#{1,2} /gm, '### ') : '',
      ...(p.preprint ? {} : { Submissions: `- Published${p.date ? ` ${p.date}` : ''} in ${p.journal || 'a journal'}: https://doi.org/${p.doi}. Put on record afterwards; what was submitted is not here.` }) },
    today, index: false,
  });
  if (read) {
    const file = `${r.folder}/1-text/${r.id}_${p.preprint ? 'preprint' : 'published'}${p.date ? `_${p.date.replaceAll('-', '')}` : ''}.md`;
    const note = await ctx.store.readBytes(r.path);
    if (read.legends.length) await writeText(ctx.store, r.path, `${decodeText(note, false).trimEnd()}\n\n## Figure legends\n\n${read.legends.map((l) => [`**${[l.label && `${l.label}.`, l.title].filter(Boolean).join(' ')}**`, ...l.text].join('\n\n')).join('\n\n')}\n`);
    await writeText(ctx.store, file, fullTextFile(r.id, p, read));
    r.extra.push(file);
  }
  await writeIndex(ctx.store, await loadVault(ctx.store));
  return { ...r, title: p.title, full_text: r.extra[0] || null, legends: read ? read.legends.length : 0, warnings: [...r.warnings, ...p.warnings] };
}

export const TOOLS = [
  {
    name: 'get_conventions',
    title: 'Conventions',
    description: 'The notebook\'s layout, ID patterns, file-name grammar, and the rules an AI assistant follows. Read this first.',
    readOnly: true,
    inputSchema: obj({}),
    handler: async () => ({ text: CONVENTIONS_SUMMARY }),
  },
  {
    name: 'notebook_overview',
    title: 'Overview',
    description: 'Counts of experiments, samples, protocols, projects, figures, and manuscripts; the project, protocol, figure, and manuscript IDs; published papers and PDFs not added yet (see add_paper); protocols kept as plain files (see read_protocol); experiments flagged for lab meeting; older folders that are not records yet (see adopt_folder).',
    readOnly: true,
    inputSchema: obj({}),
    handler: async (ctx) => {
      const v = await loadVault(ctx.store);
      const exps = sortedById(v.notes.experiment);
      const byStatus = {};
      for (const e of exps) byStatus[e.get('status') || '(none)'] = (byStatus[e.get('status') || '(none)'] || 0) + 1;
      return {
        person: await person(ctx, {}).catch(() => null),
        counts: Object.fromEntries(KINDS.map((k) => [k + 's', v.notes[k].filter((n) => n.id).length])),
        experiments_by_status: byStatus,
        projects: sortedById(v.notes.project).map((n) => ({ id: n.id, title: n.get('title'), status: n.get('status') })),
        protocols: sortedById(v.notes.protocol).map((n) => ({ id: n.id, title: n.get('title'), version: n.get('version') })),
        samples: sortedById(v.notes.sample).map((n) => ({ id: n.id, sample_type: n.get('sample_type'), title: n.get('title') })),
        figures: sortedById(v.notes.figure).map((n) => ({ id: n.id, label: n.get('label'), title: n.get('title'), status: n.get('status'), experiments: n.getList('experiments') })),
        manuscripts: sortedById(v.notes.manuscript).map((n) => ({ id: n.id, title: n.get('title'), status: n.get('status'), figures: n.getList('figures') })),
        notes_with_problems: v.allNotes().filter((n) => n.problems.length).map((n) => n.path),
        researchers: [...new Set(exps.map((e) => e.get('researcher')).filter(Boolean))].sort(cmp),
        flagged_for_meeting: exps.filter((e) => ciIn(MEETING_TAG, e.getList('tags'))).map((e) => e.id),
        papers: sortedById(v.notes.paper).map((n) => ({ id: n.id, title: n.get('title'), year: n.get('year') })),
        paper_files: newPaperFiles(await paperFiles(ctx.store), v).map((f) => f.file),
        protocol_files: [...new Set((await protocolFiles(ctx.store)).map((f) => f.id))],
        folders_not_yet_records: (await adoptableFolders(ctx.store)).map((f) => f.path),
      };
    },
  },
  {
    name: 'find_notes',
    title: 'Find notes',
    description: 'List notes of one kind that match every filter given. Matching ignores case. A filter that the kind does not have is refused (sample, protocol and exp_type are for experiments; experiment is for figures; figure is for manuscripts). Returns IDs, titles, status, and paths; use read_note for the content.',
    readOnly: true,
    inputSchema: obj({
      kind: str('Which records to search.', { enum: KINDS, default: 'experiment' }),
      project: str('Project ID the experiment belongs to.'),
      status: str('Status, e.g. active, complete, paused, abandoned; for a figure: draft, final, published, retired; for a manuscript: outline, draft, submitted, in-revision, accepted, published, abandoned.'),
      researcher: str('Part of the researcher\'s (or project lead\'s) name.'),
      tag: str('A tag, e.g. meeting.'),
      sample: str('A sample ID the experiment used.'),
      protocol: str('A protocol ID the experiment followed.'),
      exp_type: str('An experiment type, e.g. WesternBlot.'),
      experiment: str('With kind "figure": an experiment ID listed in the figure\'s experiments.'),
      figure: str('With kind "manuscript": a figure ID the manuscript lists.'),
      sample_type: str('With kind "sample": the type, e.g. antibody.', { enum: Object.keys(SAMPLE_TYPES) }),
      text: str('Words to look for in the ID, title, or body. Every word must appear; order does not matter.'),
    }),
    handler: async (ctx, a) => {
      const v = await loadVault(ctx.store);
      const kind = a.kind || 'experiment';
      if (a.sample_type && kind !== 'sample') throw new ElnError(`the filter 'sample_type' applies to samples, not to ${kind}s`, 'bad_filter');
      let hits = findNotes(v, kind, a);
      if (a.sample_type) hits = hits.filter((n) => n.get('sample_type') === a.sample_type);
      return { count: hits.length, notes: hits.map(brief) };
    },
  },
  {
    name: 'read_note',
    title: 'Read a note',
    description: 'One note by ID: its header fields, its full Markdown text, for an experiment, a figure or a manuscript the files in each subfolder, for an experiment the figures that use it, and for a figure the manuscripts that list it.',
    readOnly: true,
    inputSchema: obj({ id: str('The ID, e.g. JSRe0002, JSRp0001, JSRf0001, P_WesternBlot, M_SNRPB-chromatin, L_Maron-2022, or a project ID.') }, ['id']),
    handler: async (ctx, a) => {
      const v = await loadVault(ctx.store);
      if (v.get(a.id) === null && inAnotherNotebook(a.id, await knownInitials(ctx.store))) {
        throw new ElnError(`no note ${a.id} in this notebook. Its initials are ${initialsOf(a.id)}, so it is a record in that person's notebook, which this folder does not hold`, 'elsewhere');
      }
      const n = noteOrThrow(v, a.id);
      const out = { id: n.id, kind: n.kind, path: n.path, folder: n.folder, fields: { ...n.fields }, text: n.text, stamp: textStamp(n.text) };
      if (['experiment', 'figure', 'manuscript'].includes(n.kind) && n.folder) out.files = await experimentFiles(ctx.store, n);
      if (n.kind === 'figure') out.manuscripts = findNotes(v, 'manuscript', { figure: n.id }).map((m) => m.id);
      if (n.kind === 'project') out.manuscripts = findNotes(v, 'manuscript', { project: n.id }).map((m) => m.id);
      if (n.kind === 'experiment') out.figures = findNotes(v, 'figure', { experiment: n.id }).map((f) => f.id);
      else if (n.kind === 'project') out.figures = findNotes(v, 'figure', { project: n.id }).map((f) => f.id);
      if (n.kind === 'paper') {
        out.used_in = citedIn(v, n.id).map((x) => x.id);
        out.full_text = await isFile(ctx.store, fullTextPath(n.id)) ? fullTextPath(n.id) : null;
      }
      if (['sample', 'protocol', 'project'].includes(n.kind)) out.used_in = findNotes(v, 'experiment', { [n.kind]: n.id }).map((e) => e.id);
      return out;
    },
  },
  {
    name: 'read_file',
    title: 'Read a file',
    description: 'The text of a file inside the notebook folder (a CSV in 4-data_processed, a script, a protocol copy). Text files up to 400 kB.',
    readOnly: true,
    inputSchema: obj({ path: str('Path relative to the notebook folder, e.g. Experiments/JSRe0002_title/4-data_processed/JSRe0002_quant.csv') }, ['path']),
    handler: async (ctx, a) => {
      const path = insidePath(a.path);
      const s = await ctx.store.stat(path);
      if (!s || s.kind !== 'file') throw new ElnError(`no file at ${path}`, 'not_found');
      if (s.size > 400000) throw new ElnError(`${path} is ${s.size} bytes; too large to return as text`, 'too_large');
      try {
        return { path, bytes: s.size, text: decodeText(await ctx.store.readBytes(path), true) };
      } catch (e) {
        throw new ElnError(`${path} is not a text file`, 'not_text');
      }
    },
  },
  {
    name: 'read_protocol',
    title: 'Protocols kept as files',
    description: 'Protocols that are plain files (Word, PDF, text) in Protocols/ or in the folder of protocols set on this computer, not records. Without an id: the list, with the ID each is used by. With an id: the text of a Word, .txt or .md file, or where the file is when it is another type. The files are never changed.',
    readOnly: true,
    inputSchema: obj({ id: line('e.g. P_Western-blot-v3. Leave out for the list.') }),
    handler: async (ctx, a) => {
      const files = await protocolFiles(ctx.store);
      const where = (f) => (f.outside ? [f.store.root && typeof f.store.root === 'string' ? f.store.root.replaceAll('\\', '/') : f.store.label, f.path].filter(Boolean).join('/') : f.path);
      if (!a.id) return { protocols: files.map((f) => ({ id: f.id, file: where(f) })) };
      const id = protocolFileId(files, a.id);
      const found = files.filter((f) => f.id === id);
      if (!found.length) throw new ElnError(`there is no protocol file ${id}. Call read_protocol without an id for the list; a protocol record is read with read_note`, 'not_found');
      return { id, files: await Promise.all(found.map(async (f) => ({
        file: where(f), ...(canConvert(f.file) ? await protocolText(f.file, await f.store.readBytes(f.path)).catch((e) => ({ note: e.message })) : { note: 'this type cannot be read here: open it with a program that reads it' }),
      }))) };
    },
  },
  {
    name: 'convert_protocol',
    title: 'Make a protocol record from a file or a paper',
    description: 'Make a protocol record (Protocols/P_{name}.md). From a Word (.docx), .txt or .md file, with its steps, tables and headings: give "id" for one that read_protocol lists (the record gets the same ID and is used in its place), or "base64" with "original_name" for a file from elsewhere (it is kept beside the record). For every file that read_protocol lists and that has no record yet: "all": true. From a published paper: "paper" (its L_ ID) with "section" (a part of its methods, as read_paper lists them); the paper\'s own words are put under Procedure and the paper is cited, and turning them into numbered steps is then your work, with nothing added that the paper does not say. Files are never changed. Read "notes" in the result (with all, "look_at" and "not_made"), compare the record with the file, and tell the person what was left out. A PDF is not converted: read it with another program and use create_protocol and write_section.',
    inputSchema: obj({
      id: line('A protocol file\'s ID, e.g. P_Western-blot-v3.'),
      all: bool('Every protocol file without a record. Ask the person first: it can make many records.'),
      paper: line('A paper in the notebook, e.g. L_Maron-2022, with "section".'),
      section: line('With paper: the title of a part of its methods, e.g. "Cell fractionation".'),
      base64: str('The file\'s bytes, base64.'),
      original_name: line('The file\'s name, with base64, e.g. "Western blot v3.docx".'),
      name: line('Short name for the record. Leave out to use the file\'s name.'),
      title: line('Leave out to use the title in the file.'),
    }),
    handler: async (ctx, a) => {
      const today = ctx.today || isoDate();
      if (a.paper) return methodProtocol(ctx, a, today);
      const files = a.id || a.all ? await protocolFiles(ctx.store) : [];
      if (a.all) {
        const v = await loadVault(ctx.store);
        const out = { made: [], look_at: [], not_made: [] };
        for (const id of [...new Set(files.map((f) => f.id))].filter((x) => !v.get(x))) {
          const f = pickFile(files, id);
          try {
            const r = await protocolFromFile(ctx, { file: f.file, bytes: await f.store.readBytes(f.path), id, today, index: false });
            out.made.push({ id: r.id, from: f.file });
            const notes = [...r.notes, ...(r.steps ? [] : ['Nothing was found for the procedure.'])];
            if (notes.length) out.look_at.push({ id: r.id, from: f.file, notes });
          } catch (e) {
            if (!(e instanceof ElnError)) throw e;
            out.not_made.push({ file: f.file, why: e.message });
          }
        }
        if (out.made.length) await writeIndex(ctx.store, await loadVault(ctx.store));
        return out;
      }
      if (a.id) {
        const id = protocolFileId(files, a.id);
        const f = pickFile(files, id);
        if (!f) throw new ElnError(`there is no protocol file ${id}. Call read_protocol without an id for the list`, 'not_found');
        const { steps, ...r } = await protocolFromFile(ctx, { file: f.file, bytes: await f.store.readBytes(f.path), id, name: a.name, title: a.title, today });
        return r;
      }
      if (!a.base64 || !a.original_name) throw new ElnError('give "id", "all", "paper" with "section", or "base64" with "original_name"', 'bad_arguments');
      const file = basename(a.original_name);
      const bytes = fromBase64(a.base64);
      const { steps, ...r } = await protocolFromFile(ctx, { file, bytes, name: a.name, title: a.title, today });
      const kept = `Protocols/${r.id}${extension(file).toLowerCase()}`;
      if (extension(file).toLowerCase() !== '.md' && !(await isFile(ctx.store, kept))) {
        await ctx.store.writeBytes(kept, bytes);
        r.extra.push(kept);
      }
      return r;
    },
  },
  {
    name: 'add_paper',
    title: 'Add a published paper',
    openWorld: true, // it asks Europe PMC and Crossref
    description: 'Put a published paper on record as Papers/L_{Author}-{Year}.md: citation, authors, DOI, PubMed ID, abstract, and room for notes; when it is open access, also its full text as Markdown in Papers/full-text/. Give "paper" (a DOI, a PubMed ID, a PMC ID, or a link that holds one), or "file" for a PDF that read_paper lists (its DOI is read out of the file), or "all_files": true for every PDF without a record. The ID is looked up in Europe PMC, then Crossref; nothing else is sent. A paper that is there already is not added twice. Cite it anywhere in the notebook by its ID. Pass on "warnings": they say when a paper was retracted or a preprint was published. Never write a citation from memory: add the paper, and use what came back.',
    inputSchema: obj({
      paper: line('e.g. 10.7554/eLife.72867, 34984976, PMC8765754, or https://doi.org/...'),
      file: line('A PDF from read_paper\'s list. With "paper" as well: the PDF is written into that paper\'s record.'),
      all_files: bool('Every PDF without a record. Ask the person first: it can make many records.'),
      name: line('Short name, if not the first author and the year.'),
      tags: line('Tags, comma-separated.'),
    }),
    handler: async (ctx, a) => {
      const today = ctx.today || isoDate();
      if (!a.file && !a.all_files) {
        if (!a.paper) throw new ElnError('give "paper": a DOI or a PubMed ID', 'bad_arguments');
        return addPaper(ctx.store, { paper: a.paper, name: a.name, tags: a.tags, today });
      }
      const files = await paperFiles(ctx.store);
      if (a.file) {
        const f = files.find((x) => x.file === a.file) || files.find((x) => basename(x.file).toLowerCase() === basename(a.file).toLowerCase());
        if (!f) throw new ElnError(`there is no PDF ${a.file} in Papers/ or in the papers folder. Call read_paper without an id for the list`, 'not_found');
        return a.paper ? addPaper(ctx.store, { paper: a.paper, name: a.name, tags: a.tags, file: f.file, today }) : addPaperFile(ctx.store, f, { name: a.name, tags: a.tags, today });
      }
      const out = { made: [], already: [], not_made: [] };
      for (const f of newPaperFiles(files, await loadVault(ctx.store))) {
        try {
          const r = await addPaperFile(ctx.store, f, { tags: a.tags, today, index: false });
          (r.already ? out.already : out.made).push({ id: r.id, title: r.title, file: f.file, ...(r.warnings.length ? { warnings: r.warnings } : {}) });
        } catch (e) {
          if (!(e instanceof ElnError)) throw e;
          out.not_made.push({ file: f.file, why: e.message });
          if (e.code === 'offline') break;
        }
      }
      if (out.made.length || out.already.length) await writeIndex(ctx.store, await loadVault(ctx.store));
      return out;
    },
  },
  {
    name: 'read_paper',
    title: 'Read a paper',
    description: 'The text of a published paper in the notebook. Without an id: the papers on record and the PDFs that have no record yet. With an id: its citation, abstract, headings, and the parts of its methods. With "section" too (e.g. "Results", "Methods", "Cell fractionation"): that part of the full text. Say which paper a statement comes from (its L_ ID), and keep what a paper says apart from what this lab found.',
    readOnly: true,
    inputSchema: obj({ id: line('e.g. L_Maron-2022'), section: line('A heading of the paper, or "Methods", "Results", "Discussion".') }),
    handler: async (ctx, a) => {
      const v = await loadVault(ctx.store);
      if (!a.id) return { papers: sortedById(v.notes.paper).map(brief), files: newPaperFiles(await paperFiles(ctx.store), v).map((f) => f.file) };
      const n = noteOrThrow(v, a.id, 'paper');
      if (a.section) {
        const text = await savedText(ctx.store, n);
        const part = sectionIn(text, a.section);
        if (!part) throw new ElnError(`${n.id} has no section "${a.section}". Its headings are: ${headingsIn(text).map(strip).join('; ')}`, 'no_section');
        return { id: n.id, section: part.title, text: part.text };
      }
      const there = await isFile(ctx.store, fullTextPath(n.id));
      const text = there ? await savedText(ctx.store, n) : '';
      return { ...brief(n), abstract: sections(n.body).get('Abstract') || '', notes: sections(n.body).get('Notes') || '', file: n.get('file') || null, full_text: there ? fullTextPath(n.id) : null,
        ...(there ? { headings: headingsIn(text), methods: methodsIn(text).map((m) => m.title) } : {}) };
    },
  },
  {
    name: 'create_experiment',
    title: 'New experiment',
    description: 'Create an experiment: assigns the next ID for the researcher, makes the folder with its five subfolders and the note, copies each named protocol next to the note, and updates the index. Only the title is required.',
    inputSchema: obj({
      title: line('What the experiment is, in a phrase. Becomes the folder name.'),
      project: line('Project ID(s), comma-separated.'),
      exp_type: line('Experiment type(s), comma-separated, e.g. WesternBlot, Fractionation.'),
      protocol: line('Protocol ID(s), comma-separated, e.g. P_WesternBlot. A protocol kept as a plain file (see read_protocol) is used the same way: the file is copied into the experiment.'),
      samples: line('Sample ID(s), comma-separated.'),
      related: line('Related experiment ID(s), comma-separated.'),
      notebook: line('Paper notebook page, e.g. NB02-153.'),
      tags: line('Tags, comma-separated. "meeting" flags it for the next lab meeting.'),
      raw_data_path: line('Where the raw data is, if not in 2-data_raw.'),
      ...CREATE_COMMON,
    }, ['title']),
    handler: async (ctx, a) => createExperiment(ctx.store, { ...a, ...(await person(ctx, a)), today: ctx.today || isoDate() }),
  },
  {
    name: 'create_sample',
    title: 'New sample',
    description: 'Create a sample record (plasmid, oligo, antibody, cell-line, mouse-line, peptide, protein-prep, slide, gel) with the next ID for the researcher.',
    inputSchema: obj({
      sample_type: str('The kind of sample.', { enum: Object.keys(SAMPLE_TYPES) }),
      title: line('Name of the sample, e.g. pcDNA3-FLAG-SNRPB.'),
      source: line('Vendor and catalog number, the experiment that made it, or who gave it.'),
      storage: line('Where it is kept, e.g. Freezer B, box 3, A7.'),
      tags: str('Tags, comma-separated.'),
      ...CREATE_COMMON,
    }, ['sample_type', 'title']),
    handler: async (ctx, a) => createSample(ctx.store, { ...a, ...(await person(ctx, a)), today: ctx.today || isoDate() }),
  },
  {
    name: 'create_protocol',
    title: 'New protocol',
    description: 'Create Protocols/P_{name}.md from the protocol template.',
    inputSchema: obj({
      name: line('Short name: letters, digits, hyphens, e.g. WesternBlot.'),
      title: str('Full title.'),
      tags: str('Tags, comma-separated.'),
    }, ['name']),
    handler: async (ctx, a) => createProtocol(ctx.store, { ...a, today: ctx.today || isoDate() }),
  },
  {
    name: 'create_project',
    title: 'New project',
    description: 'Create Projects/{project_id}.md from the project template.',
    inputSchema: obj({
      project_id: line('Short ID: starts with a letter; letters, digits, hyphens, e.g. PRMT5-ChromatinRelease.'),
      title: str('Full title.'),
      lead: line('Who leads it. Defaults to the owner of the notebook.'),
      tags: str('Tags, comma-separated.'),
    }, ['project_id']),
    handler: async (ctx, a) => createProject(ctx.store, {
      ...a, lead: a.lead || (await notebookPerson(ctx.store))[1] || (ctx.person && ctx.person.researcher) || '', today: ctx.today || isoDate(),
    }),
  },
  {
    name: 'create_figure',
    title: 'New figure',
    description: 'Create a figure record for an assembled figure that goes out (a paper, a grant, a talk): assigns the next ID, makes Figures/{ID}_{title}/ with 1-notes, 2-panels, 3-source, 4-exports and the note, and updates the index. The note has a Panels table that says which experiment each panel came from. The program the figure is made in does not matter. A result figure for one experiment is not this: it stays in that experiment\'s 5-figures.',
    inputSchema: obj({
      title: line('What the figure shows, in a phrase. Becomes the folder name.'),
      experiments: line('The experiment ID(s) the panels come from, comma-separated.'),
      project: line('Project ID(s), comma-separated.'),
      label: line('What it is called where it is used, e.g. Figure 2. Can be filled in or changed later.'),
      target: line('Where it is going: a journal, a grant, a talk.'),
      tools: line('What it is made with, comma-separated, e.g. R, Prism, Illustrator.'),
      tags: line('Tags, comma-separated.'),
      ...CREATE_COMMON,
    }, ['title']),
    handler: async (ctx, a) => createFigure(ctx.store, { ...a, ...(await person(ctx, a)), today: ctx.today || isoDate() }),
  },
  {
    name: 'create_manuscript',
    title: 'New manuscript',
    openWorld: true, // with a DOI
    description: 'Create a manuscript record in this notebook (the lead author\'s): Manuscripts/M_{name}/ with the note, 1-text, 2-submissions and 3-reviews. The note lists the figure IDs in order (the first is Figure 1) and has a Claims table: claim, figure and panel, experiments. The text itself is written in Word or any other program and its drafts are kept in 1-text. For a paper of the lab that is out already, give "doi" alone: title, authors, journal, dates, abstract and, when it is open access, the figure legends and the text come from the publisher\'s record; its figures and claims are then linked to experiments by hand.',
    inputSchema: obj({
      doi: line('A published paper or preprint of the lab: its DOI or PubMed ID.'),
      name: line('Short name: letters, digits, hyphens, e.g. SNRPB-chromatin. The ID becomes M_SNRPB-chromatin.'),
      title: line('Working title.'),
      lead_author: line('Defaults to the owner of this notebook.'),
      authors: line('Authors, comma-separated.'),
      project: line('Project ID(s), comma-separated.'),
      figures: line('Figure IDs in order, comma-separated: the first is Figure 1.'),
      supplementary: line('Supplementary figure IDs in order, comma-separated: the first is Figure S1.'),
      journal: line('The journal it is meant for.'),
      tags: line('Tags, comma-separated.'),
    }),
    handler: async (ctx, a) => {
      if (a.doi) return manuscriptFromPaper(ctx, a, ctx.today || isoDate());
      if (!a.name) throw new ElnError('give "name", or "doi" for a paper that is out already', 'bad_arguments');
      return createManuscript(ctx.store, {
        ...a, lead_author: a.lead_author || (await notebookPerson(ctx.store))[1] || (ctx.person && ctx.person.researcher) || '', today: ctx.today || isoDate(),
      });
    },
  },
  {
    name: 'add_submission',
    title: 'New submission',
    description: 'Record that a manuscript was sent to a journal. Adds a line under Submissions and makes 2-submissions/{YYYYMMDD}_{journal}/ for the files exactly as sent (put them in with add_file; they are not changed afterwards). journal and date_submitted in the header are filled only when empty, so they keep the first submission; status becomes submitted when it was outline or draft. The decision is written later on that line under Submissions (write_section), and the letters go in 3-reviews.',
    inputSchema: obj({
      id: str('Manuscript ID, e.g. M_SNRPB-chromatin.'),
      journal: line('The journal. Defaults to the journal in the header.'),
      date: str('YYYY-MM-DD. Defaults to today.'),
    }, ['id']),
    handler: async (ctx, a) => {
      const r = await addSubmission(ctx.store, a.id, { journal: a.journal || '', when: a.date || '', today: ctx.today || isoDate() });
      return { ...r, text: formatSubmission(r) };
    },
  },
  {
    name: 'number_figures',
    title: 'Number figures',
    description: 'Write the label each figure has in a manuscript (Figure 1, Figure 2, Figure S1) into the figure notes, following the order of figures and supplementary_figures in the manuscript header. It overwrites the label a figure had from an earlier numbering. Reported and not changed: a figure in someone else\'s notebook, a figure listed a second time, and a label that was written by hand. A figure listed in two manuscripts gets the label of the one numbered last.',
    destructive: true,
    inputSchema: obj({ id: str('Manuscript ID.') }, ['id']),
    handler: async (ctx, a) => { const r = await numberFigures(ctx.store, a.id); return { ...r, text: formatNumbering(r) }; },
  },
  {
    name: 'manuscript_trace',
    title: 'Trace a manuscript',
    description: 'For one manuscript: each figure in order, its panels and the experiments they came from, the claims, and a list of what is not ready (a figure not final, a panel with no file or no experiment, an experiment not complete or whose files changed since it was completed, records in someone else\'s notebook that could not be checked). Markdown. It reads the records and does not judge the science.',
    readOnly: true,
    inputSchema: obj({ id: str('Manuscript ID.') }, ['id']),
    handler: async (ctx, a) => ({ id: a.id, markdown: await buildTrace(ctx.store, await loadVault(ctx.store), a.id, { today: ctx.today || isoDate() }) }),
  },
  {
    name: 'adopt_folder',
    title: 'Adopt an older folder',
    description: 'Make an experiment record out of an older folder that is inside the notebook folder (for example a folder dropped into Experiments/). The folder is moved, exactly as it is, into the new experiment\'s 2-data_raw/; nothing in it is renamed or changed, and links in it are moved as links, never followed. A CSV in 1-notes/ lists every file with its size and last-modified time (UTC). The title and dates are read from the folder name and the file dates unless given. Call with no folder to list the folders that are not records yet.',
    readOnlyWhen: (a) => !a.folder,
    destructive: true,
    inputSchema: obj({
      folder: str('Path of the old folder, relative to the notebook folder, e.g. "Experiments/2019-03-04 PRMT5 western". Leave out to list the candidates.'),
      title: line('Title of the record. Default: read from the folder name.'),
      date: str('Start date, YYYY-MM-DD. Default: a date in the folder name, else the oldest file date.'),
      project: line('Project ID(s), comma-separated.'),
      status: str('complete (default) also writes the snapshot and the manifest of file hashes; active leaves the record open.', { enum: ['complete', 'active'], default: 'complete' }),
      copy: bool('Copy the folder and leave the original where it is. Default false: the folder is moved.'),
      ...CREATE_COMMON,
    }),
    handler: async (ctx, a) => {
      if (!a.folder) return { folders: await adoptableFolders(ctx.store) };
      return adoptFolder(ctx.store, {
        folder: insidePath(a.folder), title: a.title || '', date: a.date || '', project: a.project || '', status: a.status || 'complete',
        copy: !!a.copy, ...(await person(ctx, a)), today: ctx.today || isoDate(), lab: await loadLab(ctx.store, ctx.labText),
      });
    },
  },
  {
    name: 'update_note',
    title: 'Save a note',
    description: 'Replace the whole text of a note: read it with read_note first and send all of it back, changed. The header must still parse, the ID must not change, and the sections every note of that kind has must stay. Prefer write_section or set_field for small changes.',
    destructive: true,
    inputSchema: obj({
      id: str('The note\'s ID.'),
      text: str('The complete new file content, header included.'),
      seen: str('The "stamp" read_note returned with the text. Send it back, and the save is refused if the file was changed in the meantime.'),
    }, ['id', 'text']),
    handler: async (ctx, a) => withLock(ctx.store, async () => ({ id: a.id, path: await saveNoteText(ctx.store, await loadVault(ctx.store), a.id, a.text, a.seen || '') })),
  },
  {
    name: 'write_section',
    title: 'Write a section',
    description: 'Replace or append to the text under one "## " heading of a note (for example Results). Rows appended to a table continue the table. Record only what the researcher provided or what the data files show.',
    destructive: true,
    inputSchema: obj({
      id: str('The note\'s ID.'),
      section: str('The heading without "## ", e.g. Results.'),
      text: str('Markdown to put under the heading.'),
      mode: str('replace the section, or append to it.', { enum: ['replace', 'append'], default: 'replace' }),
      seen: str('Optional: the SHA-256 of the section as it was read. The save is refused if the section was changed in the meantime.'),
    }, ['id', 'section', 'text']),
    handler: async (ctx, a) => withLock(ctx.store, async () => {
      const v = await loadVault(ctx.store);
      const n = noteOrThrow(v, a.id);
      if (a.seen && textStamp(sections(n.body).get(a.section) || '') !== a.seen) {
        throw new ElnError(`Not saved: ${a.section} was changed by another program (or by a sync) after it was read. Read it again and make the change in that version`, 'changed_since');
      }
      return { id: a.id, section: a.section, path: await saveNoteText(ctx.store, v, a.id, writeSection(n.text, a.section, a.text, a.mode || 'replace')) };
    }),
  },
  {
    name: 'set_field',
    title: 'Set a header field',
    description: 'Set one header field of a note, for example tags, storage_location, target, journal, or date_accepted. Other lines are untouched. For a list field such as tags, mode "add" or "remove" changes single items and keeps the rest. An empty text clears a field. An experiment is finished with complete_experiment, not by setting status to complete. A figure set to final needs date_final and a file in 4-exports; a manuscript set to accepted needs date_accepted.',
    destructive: true,
    inputSchema: obj({
      id: str('The note\'s ID.'),
      field: str('Header key in snake_case. It must be one of the keys the note kind has.'),
      value: { description: 'The new value: text, or a list of texts for list fields such as tags.', anyOf: [{ type: 'string' }, { type: 'array', items: { type: 'string' } }] },
      mode: str('set replaces the value; add and remove change items of a list field.', { enum: ['set', 'add', 'remove'], default: 'set' }),
    }, ['id', 'field', 'value']),
    handler: async (ctx, a) => withLock(ctx.store, async () => {
      const v = await loadVault(ctx.store);
      const n = noteOrThrow(v, a.id);
      if (!/^[a-z][a-z0-9_]*$/.test(a.field)) throw new ElnError('field must be snake_case', 'bad_field');
      if (a.field === ID_FIELD[n.kind] || a.field === 'type') throw new ElnError(`${a.field} cannot be changed`, 'bad_field');
      if (a.field === 'status' && !STATUS[n.kind].includes(a.value)) {
        throw new ElnError(`status must be one of ${STATUS[n.kind].join(' | ')}`, 'bad_status');
      }
      if (a.field === 'status' && n.kind === 'experiment' && a.value === 'complete' && n.get('status') !== 'complete') {
        throw new ElnError('an experiment is finished with complete_experiment: it checks that Results and Interpretation are written, '
          + 'sets the date, and writes the snapshot and the checksums', 'use_complete');
      }
      if ([a.value].flat().some((x) => typeof x === 'string' && x.length > 500)) throw new ElnError('a header value is one line of at most 500 characters; longer text goes into a section', 'too_long');
      if (['width_mm', 'height_mm'].includes(a.field) && a.value !== '' && !/^[0-9]+(\.[0-9]+)?$/.test(String(a.value))) {
        throw new ElnError(`${a.field} is a number of millimetres, e.g. 180`, 'bad_value');
      }
      if (!(typeof a.value === 'string' || (Array.isArray(a.value) && a.value.every((x) => typeof x === 'string')))) {
        throw new ElnError('set_field: "value" must be text or a list of texts', 'bad_arguments');
      }
      if (!(await templateKeys(ctx.store, n.kind)).includes(a.field)) {
        throw new ElnError(`${a.field} is not a header field of a ${n.kind}. The fields are: ${(await templateKeys(ctx.store, n.kind)).join(', ')}`, 'bad_field');
      }
      if (DATE_FIELDS[n.kind].includes(a.field) && a.value !== '' && !validDate(a.value)) {
        throw new ElnError(`${a.field} must be a date written YYYY-MM-DD`, 'bad_date');
      }
      const wasList = Array.isArray(n.fields[a.field]);
      /* a list may be given as a list, as "a, b", or as "[a, b]" */
      const asList = (x) => [...new Set(Array.isArray(x) ? x.map(strip).filter(Boolean) : csvItems(String(x).replace(/^\s*\[|\]\s*$/g, '')))];
      let value = wasList ? asList(a.value) : Array.isArray(a.value) ? a.value.join(', ') : a.value;
      if ((a.mode || 'set') !== 'set') {
        if (!wasList) throw new ElnError(`${a.field} holds one value, not a list: use mode "set"`, 'bad_arguments');
        const current = n.getList(a.field);
        const lower = value.map((x) => x.toLowerCase());
        value = a.mode === 'add' ? [...current, ...value.filter((x) => !ciIn(x, current))] : current.filter((x) => !lower.includes(x.toLowerCase()));
      }
      return { id: a.id, field: a.field, path: await saveNoteText(ctx.store, v, a.id, setHeaderField(n.text, a.field, value, n.path)) };
    }),
  },
  {
    name: 'add_file',
    title: 'Add a file',
    description: 'Put a file into a subfolder of an experiment, a figure, or a manuscript under a conforming name ({ID}[_R]_{description}[_{date}].ext; a figure panel: {ID}_{panel letter}_{description}.ext). Give the content as text, as base64, or as source_path, which copies a file that is already in the notebook (for example an experiment\'s result figure into a figure\'s 2-panels). The original name is kept in an experiment\'s 2-data_raw and in a manuscript\'s submission folders; in 3-reviews it is kept unless a description or a date is given. Never overwrites.',
    inputSchema: obj({
      id: str('Experiment, figure, or manuscript ID.'),
      subfolder: str('Which subfolder. An experiment has 1-notes, 2-data_raw, 3-code, 4-data_processed, 5-figures; a figure has 1-notes, 2-panels, 3-source, 4-exports; a manuscript has 1-text, 3-reviews, and one folder per submission, e.g. 2-submissions/20270115_eLife (made by add_submission).'),
      original_name: str('The file\'s current name, with its extension. With source_path it defaults to that file\'s name.'),
      text: str('The content, for a text file.'),
      base64: str('The content, base64-encoded, for any other file.'),
      source_path: str('Instead of the content: the path of a file in the notebook to copy, e.g. Experiments/JSRe0002_x/5-figures/JSRe0002_R_blot.png. The file itself is not changed.'),
      panel: str('For a figure\'s 2-panels: the panel letter, e.g. a. The name becomes {ID}_a_{description}.ext.'),
      description: str('A few words for the name; defaults to the original name.'),
      result: bool('True for the result figure or table (adds _R).'),
      date: str('YYYY-MM-DD to put in the name.'),
    }, ['id', 'subfolder']),
    handler: async (ctx, a) => {
      if ([a.text, a.base64, a.source_path].filter((x) => x !== undefined).length !== 1) {
        throw new ElnError('give the content as "text", as "base64", or as "source_path" (one of them)', 'bad_content');
      }
      if (a.base64 !== undefined && !/^[A-Za-z0-9+/\s]*={0,2}\s*$/.test(a.base64)) {
        throw new ElnError('"base64" is not base64 text (send only the encoded content, without a "data:" prefix)', 'bad_content');
      }
      let bytes;
      let original = a.original_name;
      if (a.source_path !== undefined) {
        const from = normpath(String(a.source_path).replaceAll('\\', '/'));
        if (from === '.' || from.startsWith('..') || from.startsWith('/') || /^[A-Za-z]:/.test(from)) throw new ElnError('source_path is a path inside the notebook folder, e.g. Experiments/JSRe0002_x/5-figures/JSRe0002_R_blot.png', 'bad_path');
        if (!(await isFile(ctx.store, from))) throw new ElnError(`there is no file at ${from}`, 'not_found');
        bytes = await ctx.store.readBytes(from);
        original = original || basename(from);
      } else bytes = a.text !== undefined ? utf8(a.text) : fromBase64(a.base64);
      if (!original) throw new ElnError('add_file: "original_name" is needed (the file\'s name, with its extension)', 'bad_arguments');
      return addFile(ctx.store, await loadVault(ctx.store), { ...a, original_name: original, bytes });
    },
  },
  {
    name: 'get_dataset',
    title: 'Get a public dataset',
    openWorld: true, // it asks the archive that holds the dataset
    description: 'Look up a public dataset by its accession number and download its files into an experiment. Reads GEO (GSE, GSM), the reads in SRA/ENA (PRJNA, SRP, SRX, SRR), ENCODE (ENCSR, ENCFF), PRIDE (PXD) and PDB codes. With "accession" alone: the title, organism, date, paper and the list of files with their sizes; nothing is saved. With "id" and "files" (names from that list) or "all_files": the files go unchanged into the experiment\'s 2-data_raw/{accession}/, their size and checksum are compared with the archive\'s, 1-notes/{ID}_{accession}-source.md lists where each came from, and Methods gets a line that cites the dataset. A file that is there already is not downloaded again. Look first, tell the person the total size, and ask before you download more than 1 GB. What is sent out is the accession number.',
    readOnlyWhen: (a) => !(a.files && a.files.length) && !a.all_files,
    inputSchema: obj({
      accession: line('e.g. GSE68379, PRJNA257197, SRR1734988, ENCSR000AKS, PXD000001, 4HHB, or a link that holds one.'),
      id: str('The experiment the files go into, e.g. JSRe0002. Make one with create_experiment if there is none.'),
      files: list('The names of the files to download, from the list.'),
      all_files: bool('Every file of the dataset.'),
    }, ['accession']),
    handler: async (ctx, a) => {
      const d = await lookUpDataset(a.accession);
      const total = d.files.reduce((n, f) => n + (f.bytes || 0), 0);
      if (!(a.files && a.files.length) && !a.all_files) {
        const most = 200;
        return { ...d, count: d.files.length, total_bytes: total, total_size: total ? sizeText(total) : 'not stated', files: d.files.slice(0, most).map(({ url, md5, about_size, ...f }) => f), ...(d.files.length > most ? { left_out: d.files.length - most } : {}) };
      }
      if (!a.id) throw new ElnError('give "id": the experiment the files go into', 'bad_arguments');
      if (!(a.files && a.files.length) && total > 20e9) throw new ElnError(`${d.accession} is ${sizeText(total)} in ${d.files.length} files. Name the files that are needed`, 'too_large');
      return getDataset(ctx.store, { id: a.id, dataset: d, files: a.files && a.files.length ? a.files : d.files.map((f) => f.name), today: ctx.today || isoDate() });
    },
  },
  {
    name: 'plot_data',
    title: 'Plot data',
    description: 'Draw a chart from a CSV table of an experiment: every value with its mean and an error bar (points), bars, a line over time or dose, or a scatter. The columns are guessed when they are not given, so start with only the experiment ID, look at the result, and then change what is wrong. It returns the numbers behind the chart (n, mean, SD, SEM and 95% confidence interval per condition) and a legend that says what was drawn. Nothing is saved unless save_as is given: "result" makes it the experiment\'s result figure and shows it under Results; "figure" puts it into 5-figures; with figure_id and panel it becomes that panel of an assembled figure, and the Panels table is filled in. The file is an SVG at the printed size, with text that can still be edited in Illustrator, and it holds the path and SHA-256 of the data. No statistical test is run. For any other kind of chart, write a script into 3-code.',
    readOnlyWhen: (a) => !a.save_as && !a.figure_id,
    ui: true,
    inputSchema: obj({
      id: str('The experiment the data belong to, e.g. JSRe0002.'),
      file: str('The table: a file name in 4-data_processed, or a path in the notebook. Not needed when the experiment has one table.'),
      kind: str('points (default), bars, line, or scatter.', { enum: PLOT_KINDS }),
      x: str('Column for the horizontal axis: a condition, or time or dose for a line.'),
      y: str('Column with the measured value.'),
      group: str('Column that splits the values by colour, at most 3 different values. "" for none.'),
      unit: str('Column that says which rows are the same biological replicate. Rows of one replicate in one condition are averaged first, so n counts replicates and not readings. "" when every row is its own replicate.'),
      join: bool('Join the values of the same replicate across conditions with thin lines (a paired design).'),
      error: str('Error bars: sd (default), sem, ci95, or none.', { enum: ERROR_BARS }),
      log_x: bool('Logarithmic horizontal axis, for a line or a scatter.'),
      x_label: line('Axis label. Default: the column name.'),
      y_label: line('Axis label, with the unit. Default: the column name.'),
      title: line('A title inside the chart. Journal figures usually have none.'),
      width_mm: { type: 'integer', description: 'Printed width. Default 85 (one journal column); about 175 is a full page.', minimum: 30 },
      height_mm: { type: 'integer', description: 'Printed height. Default 60.', minimum: 25 },
      save_as: str('result or figure. Leave out to look only.', { enum: ['result', 'figure'] }),
      figure_id: str('Save it as a panel of this figure, e.g. JSRf0001.'),
      panel: str('The panel letter, with figure_id.'),
      description: str('A few words for the file name, and for Shows in the Panels table.'),
    }, ['id']),
    handler: async (ctx, a) => {
      const saving = a.save_as || a.figure_id;
      const draw = async () => {
        const v = await loadVault(ctx.store);
        const n = v.get(a.id);
        if (n === null || n.kind !== 'experiment' || !n.folder) throw new ElnError(`no experiment ${a.id}`, 'not_found');
        const options = Object.fromEntries(['kind', 'x', 'y', 'group', 'unit', 'join', 'error', 'log_x', 'x_label', 'y_label', 'title', 'width_mm', 'height_mm'].filter((k) => a[k] !== undefined).map((k) => [k, a[k]]));
        const r = await plotTable(ctx.store, n, a.file, options);
        const out = { id: n.id, file: r.file, columns: r.columns, used: r.used, summary: r.summary, legend: r.legend, notes: r.notes, saved: null, svg: r.svg };
        if (!saving) return out;
        const words = plotWords(r, a.description);
        const bytes = utf8(r.svg);
        if (a.figure_id) {
          if (a.save_as) throw new ElnError('give save_as or figure_id, not both', 'bad_arguments');
          const saved = await savePanel(ctx.store, v, a.figure_id, {
            panel: a.panel || '', shows: a.description || r.legend.split('. ')[0], from: n.id, data: `\`${insideExperiment(r.file)}\``, made: `notebook plot (${r.used.kind})`,
          }, { bytes, name: 'plot.svg', words });
          return { ...out, saved: saved.path };
        }
        const result = a.save_as === 'result';
        const free = await freeWords(ctx.store, `${n.folder}/5-figures`, (w) => `${n.id}${result ? '_R' : ''}_${w}.svg`, words);
        const f = await addFile(ctx.store, v, { id: n.id, subfolder: '5-figures', original_name: 'plot.svg', description: free, result, bytes });
        /* the result figure is shown in the note, with a line that says what it is and which file it was drawn from */
        if (result) await saveNoteText(ctx.store, v, n.id, writeSection(n.text, 'Results', `![${r.legend.split('. ')[0]}](../5-figures/${f.name})\n\n${r.legend} Data: \`${insideExperiment(r.file)}\`.`, 'append'));
        return { ...out, saved: f.path };
      };
      return saving ? withLock(ctx.store, draw) : draw();
    },
  },
  {
    name: 'add_panel',
    title: 'Add a panel',
    description: 'Put one panel into an assembled figure in one step: the file goes into 2-panels under the figure\'s ID and the panel letter, the Panels table gets the row that says where it came from, and the experiment is added to the figure\'s header. A row that already has this letter and no file yet is filled in. Give the panel as source_path (a picture already in the notebook, for example an experiment\'s result figure), as base64 with original_name, or as file (already in 2-panels). To draw a chart straight into a panel use plot_data with figure_id.',
    inputSchema: obj({
      id: str('The figure ID, e.g. JSRf0001.'),
      panel: str('The panel letter, e.g. a.'),
      shows: line('What the panel shows.'),
      from: str('The experiment ID the data came from. With source_path it is read from the path.'),
      data: line('The file that was plotted, e.g. 4-data_processed/JSRe0002_quant.csv.'),
      made: line('The script or program it was made with.'),
      source_path: str('Path of a file in the notebook to copy, e.g. Experiments/JSRe0002_x/5-figures/JSRe0002_R_blot.png.'),
      base64: str('Or the content, base64-encoded.'),
      original_name: str('With base64: the file name, with its extension.'),
      file: str('Or the name of a file that is already in 2-panels.'),
    }, ['id', 'panel']),
    handler: async (ctx, a) => withLock(ctx.store, async () => {
      const v = await loadVault(ctx.store);
      const given = [a.source_path, a.base64, a.file].filter((x) => x !== undefined && x !== '');
      if (given.length > 1) throw new ElnError('give the panel as "source_path", as "base64", or as "file" (one of them)', 'bad_arguments');
      let from = a.from || '';
      let source = null;
      if (a.source_path) {
        const path = insidePath(a.source_path);
        if (!(await isFile(ctx.store, path))) throw new ElnError(`there is no file at ${path}`, 'not_found');
        const owner = /^Experiments\/([A-Z]{2,4}e[0-9]{4})(?:_|\/)/.exec(path);
        if (!from && owner) from = owner[1];
        source = { bytes: await ctx.store.readBytes(path), name: basename(path) };
      } else if (a.base64) {
        if (!a.original_name) throw new ElnError('"original_name" is needed with base64 (the file\'s name, with its extension)', 'bad_arguments');
        if (!/^[A-Za-z0-9+/\s]*={0,2}\s*$/.test(a.base64)) throw new ElnError('"base64" is not base64 text (send only the encoded content, without a "data:" prefix)', 'bad_content');
        source = { bytes: fromBase64(a.base64), name: a.original_name };
      } else if (a.file) source = { there: basename(a.file.replaceAll('\\', '/')) };
      return savePanel(ctx.store, v, a.id, { panel: a.panel, shows: a.shows || '', from, data: a.data || '', made: a.made || '' }, source);
    }),
  },
  {
    name: 'view_figure',
    title: 'Look at a figure',
    description: 'Look at the pictures themselves, not only their file names: the panels and the newest finished version of a figure (JSRf0001), the figures of an experiment (JSRe0002), or one picture by its path. Use it before saying what a figure shows, and to check labels, colours and layout. Gives the pixel size, and the resolution each picture has at the figure\'s printed width. What is measured from a picture is an estimate: take numbers from the data file.',
    readOnly: true,
    ui: true,
    inputSchema: obj({
      id: str('A figure ID or an experiment ID.'),
      path: str('Or the path of one picture in the notebook.'),
      width_mm: { type: 'integer', description: 'The printed width to work the resolution out for. Default: width_mm in the figure\'s header.', minimum: 10 },
      limit: { type: 'integer', description: 'How many pictures at most. Default 6.', minimum: 1 },
    }),
    handler: async (ctx, a) => {
      if (!a.id === !a.path) throw new ElnError('give "id" or "path" (one of them)', 'bad_arguments');
      let list, width = a.width_mm || 0, id = '', title = '';
      if (a.path) list = [{ path: insidePath(a.path), caption: '' }];
      else {
        const n = noteOrThrow(await loadVault(ctx.store), a.id);
        if (!['figure', 'experiment'].includes(n.kind)) throw new ElnError(`${a.id} is a ${n.kind}: only figures and experiments have pictures`, 'not_image');
        id = n.id;
        title = n.get('title');
        list = await picturesOf(ctx.store, n);
        if (!list.length) throw new ElnError(`${id} has no pictures yet`, 'empty');
        /* the header gives the width of the whole figure: a panel on its own is narrower, so no resolution is claimed for it */
        if (!width && n.kind === 'figure') width = Number(n.get('width_mm')) || 0;
      }
      const max = a.limit || 6;
      const pictures = [];
      for (const p of list.slice(0, max)) pictures.push(await readPicture(ctx.store, p, a.width_mm || !p.panel ? width : 0));
      return { id, title, count: list.length, left_out: Math.max(0, list.length - max), width_mm: width || null, pictures };
    },
  },
  {
    name: 'check_figure',
    title: 'Check a figure for a journal',
    description: 'Measure a figure and compare it with what a journal asks: width, height, the smallest and largest text, the thinnest line, and the resolution at printed width. Looks at the newest finished version in every format it was saved in, and at each panel. Text and lines are read from SVG and PDF; a PNG, JPEG or TIFF gives its resolution only. A drawing that is wider than the column is worked out as if it were made smaller to fit. "ok" is true, false, or null when the journal states no limit or the file cannot tell; say null as "not known", not as a pass. Name the journal\'s page ("source") and the day it was looked up when you report the result.',
    readOnly: true,
    inputSchema: obj({
      id: str('The figure, e.g. JSRf0001.'),
      journal: { type: 'string', description: `Default: the target in the figure's header. One of: ${JOURNALS.map((j) => j.name).join('; ')}.` },
      column: line('One of the journal\'s widths, e.g. "1 column". Default: the narrowest that holds the figure.'),
      width_mm: { type: 'number', description: 'Another printed width. Without a journal: the measurements at this width, compared with nothing.', minimum: 10 },
    }, ['id']),
    handler: async (ctx, a) => checkFigure(ctx.store, noteOrThrow(await loadVault(ctx.store), a.id), a),
  },
  {
    name: 'check_notebook',
    title: 'Check',
    description: 'Read every note and folder and list what does not follow the conventions: misnamed folders and files, missing fields, bad dates, IDs that point at nothing, sync-conflict copies. ERROR must be fixed; WARN is advice.',
    readOnly: true,
    inputSchema: obj({ strict: bool('Count warnings as failures.') }),
    handler: async (ctx, a) => {
      await requireFolder(ctx.store);
      const v = await loadVault(ctx.store);
      const issues = await validateVault(ctx.store, v);
      const { text, ok } = formatIssues(v, issues, !!a.strict);
      return { ok, ...countIssues(v, issues), issues, text };
    },
  },
  {
    name: 'rebuild_index',
    title: 'Rebuild the index',
    description: 'Regenerate Inventory/*.csv from the note headers. Files are rewritten only when their content changed.',
    inputSchema: obj({}),
    handler: async (ctx) => {
      await requireFolder(ctx.store);
      const v = await loadVault(ctx.store);
      const files = await writeIndex(ctx.store, v);
      const skipped = v.allNotes().filter((n) => !n.id).map((n) => n.path);
      return { files, skipped, text: formatIndexResult(files) + (skipped.length ? `${skipped.length} note(s) left out because their header cannot be read; run check_notebook\n` : '') };
    },
  },
  {
    name: 'meeting_brief',
    readOnlyWhen: (a) => !a.save,
    title: 'Lab meeting brief',
    description: 'The lab-meeting brief as Markdown: experiments tagged "meeting" with their Objective, Results, Interpretation, and Decision; active experiments by project; recent completions.',
    inputSchema: obj({
      days: { type: 'integer', description: 'How far back "recently completed" goes. Default 30.', minimum: 1 },
      save: bool('Also save it as Inventory/meeting-brief_{YYYYMMDD}.md.'),
    }),
    handler: async (ctx, a) => {
      const today = ctx.today || isoDate();
      const markdown = buildReport(await loadVault(ctx.store), { days: a.days || 30, today });
      const out = { markdown };
      if (a.save) {
        out.path = `Inventory/meeting-brief_${today.replaceAll('-', '')}.md`;
        await writeText(ctx.store, out.path, markdown);
      }
      return out;
    },
  },
  {
    name: 'export_notes',
    readOnlyWhen: (a) => !a.save && ((a.format || 'md') === 'md' || (a.format === 'eln' && !!a.return_bytes)),
    title: 'Export',
    description: 'Bundle experiments and the notes they refer to. format "md" gives one Markdown document to paste into a chat. format "folder" writes a folder of plain files into Exports/: the notes and their data files in the notebook layout, a README, one file with every note, and an index. format "eln" writes a .eln archive (RO-Crate) that eLabFTW, RSpace, Kadi4Mat, PASTA, SampleDB, OpenSemanticLab, and SciLog import. Choose what to export with project, experiment_ids, status, or all. A project and a status together give the experiments of that project with that status; experiment_ids are added to them; all cannot be combined with the others. A second folder export on the same day gets -2 at the end of its name.',
    inputSchema: obj({
      project: str('Export every experiment of this project.'),
      experiment_ids: list('Export these experiments.'),
      status: str('Export every experiment with this status, e.g. active.'),
      all: bool('Export every experiment.'),
      related: bool('Include the protocols, samples, and projects the experiments refer to, the figures that have a panel from them, and the notes of the manuscripts that list those figures (with the other figures those manuscripts list). A manuscript\'s drafts, submissions, and reviews are copied only with all. Default true.'),
      format: str('md, folder, or eln.', { enum: ['md', 'folder', 'eln'], default: 'md' }),
      raw: bool('For folder: include what is in 2-data_raw/. Default true.'),
      save: bool('Save into Inventory/ (always true for eln unless return_bytes is set).'),
      return_bytes: bool('For eln: return the archive as base64 instead of saving it.'),
    }),
    handler: async (ctx, a) => runExport(ctx, a),
  },
  {
    name: 'complete_experiment',
    title: 'Mark complete',
    description: 'Close out an experiment: checks Results and Interpretation are written, sets status and date_completed, writes a self-contained HTML snapshot and a sha256 manifest next to the note, and updates the index. Running it again refreshes the snapshot and manifest.',
    inputSchema: obj({
      id: str('Experiment ID.'),
      date: str('Completion date, YYYY-MM-DD. Default today.'),
      force: bool('Complete even if Results or Interpretation is empty.'),
    }, ['id']),
    handler: async (ctx, a) => completeExperiment(ctx.store, a.id, {
      when: a.date || '', force: !!a.force, today: ctx.today || isoDate(), lab: await loadLab(ctx.store, ctx.labText),
    }),
  },
  {
    name: 'repair_record',
    title: 'Repair a record',
    description: 'Files that are in the notebook but are not read as records: a note whose header is missing or damaged, a copied folder whose note still has the old ID, a folder with an ID and no note. Call with no path to list them. With a path, the note gets a header with the ID its folder or file is named with, and the sections it lacks; the text that is there stays.',
    readOnlyWhen: (a) => !a.path,
    inputSchema: obj({ path: str('Path of the note, as the list gives it. Leave out to list.') }),
    handler: async (ctx, a) => (a.path ? repairRecord(ctx.store, a.path, { researcher: (await notebookPerson(ctx.store))[1] || (ctx.person || {}).researcher || '' })
      : { files: await needsAttention(ctx.store, await loadVault(ctx.store)) }),
  },
  {
    name: 'verify_files',
    title: 'Check files for changes',
    description: 'Compare an experiment folder with the manifest written at completion and list files that were modified, removed, or added. Without an ID, checks every completed experiment.',
    readOnly: true,
    inputSchema: obj({ id: str('Experiment ID. Leave out to check all.') }),
    handler: async (ctx, a) => {
      const r = await verifyExperiments(ctx.store, await loadVault(ctx.store), a.id || '');
      return { ok: r.drift === 0, ...r, text: formatVerify(r) };
    },
  },
  {
    name: 'render_snapshot',
    title: 'Save HTML snapshot',
    description: 'Write a self-contained HTML rendering of a note next to it (images embedded). Open it in a browser and print to PDF.',
    inputSchema: obj({ id: str('The note\'s ID.') }, ['id']),
    handler: async (ctx, a) => ({
      id: a.id,
      path: await renderSnapshot(ctx.store, await loadVault(ctx.store), a.id, { when: ctx.today || isoDate(), lab: await loadLab(ctx.store, ctx.labText) }),
    }),
  },
];

async function runExport(ctx, a) {
  const today = ctx.today || isoDate();
  const v = await loadVault(ctx.store);
  const choice = { project: a.project || '', experiment_ids: a.experiment_ids || [], status: a.status || '', all: !!a.all };
  if (!(choice.project || choice.experiment_ids.length || choice.status || choice.all)) {
    throw new ElnError('choose what to export: project, experiment_ids, status, or all', 'no_scope');
  }
  const experiments = selectForExport(v, choice);
  if (!experiments.length) throw new ElnError('nothing matched', 'empty');
  const related = a.related !== false;
  const lab = await loadLab(ctx.store, ctx.labText);
  const stem = `export_${exportScope(choice)}_${today.replaceAll('-', '')}`;
  const ids = experiments.map((e) => e.id);
  if (a.format === 'folder') {
    let dest = `Exports/${stem}`;
    for (let n = 2; (await ctx.store.stat(dest)) !== null; n++) dest = `Exports/${stem}-${n}`; // a second export on the same day gets -2, -3, ...
    return exportFolder(ctx.store, v, experiments, { dest, related, raw: a.raw !== false, today, lab, all: choice.all, project: choice.project });
  }
  if ((a.format || 'md') === 'eln') {
    const { bytes, files } = await buildEln(ctx.store, v, experiments, { related, today, rootName: stem, lab, all: choice.all, project: choice.project });
    if (a.return_bytes) return { experiments: ids, files, bytes, name: `${stem}.eln` };
    const path = `Inventory/${stem}.eln`;
    await ctx.store.writeBytes(path, bytes);
    return { experiments: ids, files, size: bytes.length, path };
  }
  const markdown = buildExport(v, experiments, {
    related, today, labName: lab.lab_name, all: choice.all, project: choice.project, elsewhere: await elsewhereTest(ctx.store),
  });
  const out = { experiments: ids, characters: markdown.length, markdown };
  if (a.save) {
    out.path = `Inventory/${stem}.md`;
    await writeText(ctx.store, out.path, markdown);
  }
  return out;
}

const BY_NAME = new Map(TOOLS.map((t) => [t.name, t]));

function checkArgs(tool, args) {
  const schema = tool.inputSchema;
  for (const key of schema.required) {
    const missing = args[key] === undefined || args[key] === null || (typeof args[key] === 'string' && !strip(args[key]) && !schema.properties[key].anyOf);
    if (missing) throw new ElnError(`"${key}" is required`, 'bad_arguments');
  }
  for (const [key, value] of Object.entries(args)) {
    const spec = schema.properties[key];
    if (!spec) throw new ElnError(`${tool.name}: unknown argument "${key}" (it takes: ${Object.keys(schema.properties).join(', ') || 'nothing'})`, 'bad_arguments');
    if (value === undefined || value === null) continue;
    const ok = !spec.type
      || (spec.type === 'string' && typeof value === 'string')
      || (spec.type === 'boolean' && typeof value === 'boolean')
      || (spec.type === 'integer' && Number.isInteger(value))
      || (spec.type === 'number' && Number.isFinite(value))
      || (spec.type === 'array' && Array.isArray(value) && value.every((x) => typeof x === 'string'));
    if (!ok) throw new ElnError(`${tool.name}: "${key}" must be ${spec.type === 'array' ? 'a list of strings' : 'a ' + spec.type}`, 'bad_arguments');
    if (spec.enum && !spec.enum.includes(value)) throw new ElnError(`${tool.name}: "${key}" must be one of ${spec.enum.join(', ')}`, 'bad_arguments');
    if (spec.minimum !== undefined && value < spec.minimum) throw new ElnError(`${tool.name}: "${key}" must be at least ${spec.minimum}`, 'bad_arguments');
    if (spec.type === 'string' && spec.maxLength && value.length > spec.maxLength) throw new ElnError(`${tool.name}: "${key}" is too long (${spec.maxLength} characters at most)`, 'bad_arguments');
  }
}

export const getTool = (name) => BY_NAME.get(name) || null;

/** True when this call cannot change a file: a read-only tool, or a tool asked not to save. */
export function isReadOnlyCall(name, args = {}) {
  const tool = BY_NAME.get(name);
  return !!tool && (!!tool.readOnly || (typeof tool.readOnlyWhen === 'function' && tool.readOnlyWhen(args || {})));
}

/** Run one tool. Throws ElnError for anything the caller got wrong. */
export async function callTool(ctx, name, args = {}) {
  const tool = BY_NAME.get(name);
  if (!tool) throw new ElnError(`unknown tool: ${name}`, 'unknown_tool');
  const clean = Object.fromEntries(Object.entries(args || {}).filter(([, v]) => v !== undefined));
  checkArgs(tool, clean);
  if (name !== 'get_conventions') await requireFolder(ctx.store); // the folder is there, and is not a folder of notebooks
  return tool.handler(ctx, clean);
}

/** The page a chat window shows the pictures of plot_data and view_figure in (an MCP Apps resource). */
export const FIGURE_VIEW = 'ui://ai-eln/figure';

/** What an MCP client gets from one call: text for the model, pictures as pictures, and for the figure tools the
    same pictures under _meta for the page that shows them in the chat. */
export function mcpResult(name, result, structured = true) {
  const tool = BY_NAME.get(name);
  if (!tool || !tool.ui) {
    const text = resultToJson(result);
    return { content: [{ type: 'text', text }], isError: false, ...(structured ? { structuredContent: JSON.parse(text) } : {}) };
  }
  const content = [];
  const shown = [];
  let facts;
  if (name === 'plot_data') {
    const { svg, ...rest } = result;
    facts = rest;
    shown.push({ caption: [rest.legend, ...rest.notes].join(' '), path: rest.saved || `not saved; drawn from ${rest.file}`, type: 'image/svg+xml', svg });
  } else {
    facts = { ...result, pictures: result.pictures.map(({ data, shown: ok, ...p }) => ({ ...p, ...(ok ? {} : { not_shown: 'too large, or a type that a chat cannot show' }) })) };
    for (const p of result.pictures) {
      if (!p.shown) { shown.push({ caption: p.caption, path: p.path, type: p.type }); continue; }
      const svg = p.type === 'image/svg+xml' ? decodeText(p.data, false) : null;
      if (CHAT_IMAGES.includes(p.type)) content.push({ type: 'text', text: `${p.caption || 'Picture'}: ${p.path}` }, { type: 'image', data: toBase64(p.data), mimeType: p.type });
      else content.push({ type: 'text', text: `${p.caption || 'Picture'}: ${p.path} is an SVG. What it draws, as text:\n${svgWords(svg)}` });
      shown.push({ caption: p.caption, path: p.path, type: p.type, ...(svg ? { svg } : { data: toBase64(p.data) }) });
    }
  }
  return { content: [{ type: 'text', text: resultToJson(facts) }, ...content], isError: false, _meta: { 'ai-eln/pictures': { title: [result.id, result.title].filter(Boolean).join(' '), pictures: shown } } };
}

/** The words in an SVG (title, description, labels): what a model that cannot see an SVG can still read. */
function svgWords(svg) {
  const all = [...svg.matchAll(/<(title|desc|text|tspan)\b[^>]*>([^<]*)</g)].map((m) => strip(m[2])).filter(Boolean);
  return all.join('\n').slice(0, 4000);
}

/** The list in the shape MCP's tools/list returns. `ui`: the client can show pages, so the figure tools name theirs. */
export function mcpTools({ ui = false } = {}) {
  return TOOLS.map((t) => ({
    name: t.name, title: t.title, description: t.description, inputSchema: t.inputSchema,
    annotations: { readOnlyHint: !!t.readOnly, destructiveHint: !!t.destructive, openWorldHint: !!t.openWorld },
    ...(ui && t.ui ? { _meta: { ui: { resourceUri: FIGURE_VIEW } } } : {}),
    canBeReadOnly: !!t.readOnly || typeof t.readOnlyWhen === 'function',
  }));
}

/** The list as function-calling tool definitions.
    style 'responses': { type: 'function', name, description, parameters }
    style 'chat':      { type: 'function', function: { name, description, parameters } } */
export function openAiTools(style = 'responses') {
  return TOOLS.map((t) => {
    const fn = { name: t.name, description: t.description, parameters: t.inputSchema };
    return style === 'chat' ? { type: 'function', function: fn } : { type: 'function', ...fn };
  });
}

/** A result as JSON text, with byte arrays shown as base64. */
export function resultToJson(result, indent = 2) {
  return JSON.stringify(result, (k, v) => (v instanceof Uint8Array ? { base64: toBase64(v), bytes: v.length } : v), indent);
}
