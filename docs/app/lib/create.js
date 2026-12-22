/* Creating records. This is the only way an experiment, sample, protocol, project, or figure comes into
   existence, so IDs, folder names, and headers are always right. */

import {
  ElnError, SUBFOLDERS, VAULT_DIRS, KIND_DIR, RE_INITIALS, RE_EXP_FOLDER, RE_EXP_ID, RE_SAMPLE_ID, RE_PROTOCOL_NAME, RE_PROJECT_ID,
  SAMPLE_LETTERS, SAMPLE_TYPES, NAMED_SUBFOLDERS, FIGURE_SUBFOLDERS, RE_FIG_FOLDER, RE_FIG_ID, MANUSCRIPT_SUBFOLDERS, ID_SHAPE, FOLDER_KINDS,
} from './schema.js';
import { parseFrontMatter, formatValue, quoteIfNeeded, setHeaderField, csvItems } from './frontmatter.js';
import { renderTemplate } from './templates.js';
import { slugify, nextNumber, fileNameFor } from './names.js';
import { loadVault, isNoteName, writeSection } from './vault.js';
import { writeIndex } from './inventory.js';
import { isLitter } from './closeout.js';
import { protocolFiles, extension } from './protocols.js';
import { isoDate, pyRepr, strip, rstrip, stem, validDate, utf8, oneLine, decodeText, cmp } from './text.js';
import { writeText, readText, exists, isFile, isDir, withLock } from '../store/base.js';

export const SUBFOLDER_READMES = {
  '1-notes': 'Your experiment note `{ID}.md` lives here, next to the protocol snapshot(s) `{ID}_P_...md`\n'
    + 'the tool copied in. Extra notes are welcome; name them `{ID}_something.md`.\n',
  '2-data_raw': 'Instrument output goes here **with its original filename**. Never edit, rename, or\n'
    + 'reorganize anything in this folder. If the data is too large to live here, leave it on\n'
    + 'institutional storage and put that location in `raw_data_path` in the note.\n',
  '3-code': 'Analysis scripts and notebooks, named `{ID}_what-it-does.R` / `.py` / `.ipynb`.\n',
  '4-data_processed': 'Anything derived from the raw data by a script or by hand (quantification tables,\n'
    + 'cropped images, normalized values), named `{ID}_what-it-is.csv` and the like.\n',
  '5-figures': 'Exported panels. The results summary you show in lab meeting is\n'
    + '`{ID}_R_what-it-shows_YYYYMMDD.png` (the `R` is what makes it findable in one search).\n',
};

export const FIGURE_READMES = {
  '1-notes': 'The figure note `{ID}.md` is here. Legend drafts and comments from co-authors can go here too;\n'
    + 'name them `{ID}_something.md`.\n',
  '2-panels': 'One file per panel, as it goes into the figure: `{ID}_a_what-it-shows.pdf`, `{ID}_b_...`.\n'
    + 'Copy each from the experiment that made it, and name that experiment in the Panels table of the note.\n',
  '3-source': 'The file the figure is laid out in, whatever the program: Illustrator, CanvasX, Prism, PowerPoint,\n'
    + 'an R or Python script. Name it `{ID}_layout.ai`, `{ID}_assemble.R`, and so on.\n',
  '4-exports': 'The finished figure as it was sent out, one file per version: `{ID}_v1_{YYYYMMDD}.pdf`.\n'
    + 'Do not overwrite an old version. Add a new file, and a line under Versions in the note.\n',
};

/** A mistyped path, or a drive or synced folder that is not there, must not quietly start a second notebook. */
export async function looksLikeNotebook(store, prefix = '') {
  /* a notebook has a notebook.md, or (an older one) an Experiments folder. Folders called Protocols, Projects,
     Samples, Figures or Manuscripts say nothing: a lab share often has folders with those names */
  const at = (name) => (prefix ? `${prefix}/${name}` : name);
  return (await isFile(store, at(NOTEBOOK_FILE))) || (await isDir(store, at('Experiments')));
}

/** The names of the folders directly inside this one that are notebooks. */
export async function notebooksInside(store) {
  const out = [];
  for (const e of ((await store.list('')) || []).filter((x) => x.kind === 'dir' && !x.name.startsWith('.')).sort((a, b) => cmp(a.name, b.name))) {
    if (await looksLikeNotebook(store, e.name)) out.push(e.name);
  }
  return out;
}

/** True when this folder is not a notebook itself but holds notebooks: a lab folder with one folder per person.
    A folder whose own folders have a notebook.md is one, whatever else it holds. */
export async function holdsNotebooks(store, inside = null) {
  if (await isFile(store, NOTEBOOK_FILE)) return false;
  const names = inside || await notebooksInside(store);
  if (!names.length) return false;
  if (!(await looksLikeNotebook(store))) return true;
  for (const n of names) {
    if (await isFile(store, `${n}/${NOTEBOOK_FILE}`)) return true;
  }
  return false;
}

/** A mistyped path, or a drive that is not there, must not quietly start a second notebook. Neither must the
    folder that holds several people's notebooks, nor an ordinary folder of other work: only `start` (the
    page's set-up) makes a notebook in a folder that already holds something. */
export async function requireFolder(store, start = false) {
  if (!(await isDir(store, ''))) {
    throw new ElnError(`there is no folder at ${store.label || 'that path'}. Check the path: is the drive or the synced folder available?`, 'no_folder');
  }
  const inside = await notebooksInside(store);
  if (await holdsNotebooks(store, inside)) {
    throw new ElnError(`${store.label || 'this folder'} is not a notebook. It holds ${inside.length} notebook${inside.length !== 1 ? 's' : ''} `
      + `(${inside.slice(0, 8).join(', ')}${inside.length > 8 ? ', ...' : ''}). Use one of them as the notebook folder, or start another next to them.`, 'not_a_notebook');
  }
  if (!start && !(await looksLikeNotebook(store))) {
    const holds = ((await store.list('')) || []).some((e) => !e.name.startsWith('.') && !isLitter(e.name));
    if (holds) {
      throw new ElnError(`${store.label || 'this folder'} is not a notebook folder: it has no notebook.md and no Experiments folder. `
        + 'To start a notebook there, use Start a new notebook on the page, or eln.py init --root.', 'not_a_notebook');
    }
  }
}

export async function ensureVaultDirs(store, start = false) {
  await requireFolder(store, start);
  for (const d of VAULT_DIRS) await store.mkdir(d);
}

const WINDOWS_RESERVED = new Set(['con', 'prn', 'aux', 'nul', ...[1, 2, 3, 4, 5, 6, 7, 8, 9].flatMap((i) => [`com${i}`, `lpt${i}`])]);
export const MAX_NAME = 80;

/** Refuse a protocol, project, or manuscript name that cannot live on every computer the folder syncs to.
    With `folders`, the records in `folder` are folders (manuscripts), not .md files. */
async function checkNewName(store, folder, name, what, folders = false) {
  if (name.length > MAX_NAME) throw new ElnError(`${what} is too long: ${MAX_NAME} characters at most`, 'bad_name');
  if (WINDOWS_RESERVED.has(name.toLowerCase())) throw new ElnError(`${name} cannot be a file name on Windows; choose another ${what}`, 'bad_name');
  for (const f of ((await store.list(folder)) || []).sort((a, b) => cmp(a.name, b.name))) {
    const existing = folders ? (f.kind === 'dir' ? f.name : null) : (f.name.endsWith('.md') ? f.name.slice(0, -3) : null);
    if (existing !== null && existing.toLowerCase() === name.toLowerCase() && existing !== name) {
      throw new ElnError(`${existing} already exists. Names that differ only in capital letters are the same file `
        + 'on Windows and macOS; use the existing one or choose another name', 'exists');
    }
  }
}

function checkInitials(initials) {
  if (!RE_INITIALS.test(initials || '')) throw new ElnError(`initials must be 2-4 letters, e.g. JSR (got ${pyRepr(initials || '')})`, 'bad_initials');
}

async function headerId(store, path, key) {
  const v = parseFrontMatter(await readText(store, path)).fields[key];
  return typeof v === 'string' ? v : null;
}

/* ---- notebook.md: one small note at the top of a notebook folder ---- */

export const NOTEBOOK_FILE = 'notebook.md';
const NOTEBOOK_BODY = `
# Lab notebook

This folder is a plain-text lab notebook. Each experiment is a folder in
\`Experiments/\` with a Markdown note. Protocols, samples, and projects are
Markdown notes in their own folders. A figure that goes into a paper, a grant
or a talk is a folder in \`Figures/\`. \`Inventory/\` is an index made from them.

The lines at the top are kept by the notebook tools. \`owner\` and \`initials\`
say whose notebook this is; correct them if they are wrong. \`last_ids\` holds
the last ID given out for each kind of record, so a number is not used twice
even if a folder is deleted. Do not lower them.
`;

export function notebookText(owner = '', initials = '', lastIds = []) {
  const lines = ['type: notebook', `owner: ${quoteIfNeeded(owner)}`, `initials: ${initials}`, `last_ids: ${formatValue([...lastIds])}`];
  return '---\n' + lines.map(rstrip).join('\n') + '\n---\n' + NOTEBOOK_BODY;
}

/** The header of notebook.md, or {} when there is none. */
export async function readNotebook(store) {
  try {
    if (!(await isFile(store, NOTEBOOK_FILE))) return {};
    return { ...parseFrontMatter(decodeText(await store.readBytes(NOTEBOOK_FILE), true)).fields };
  } catch (e) {
    return {};
  }
}

/** What is wrong with notebook.md, in words for Check. [] when it is fine or not there. */
export async function notebookProblems(store) {
  if (!(await isFile(store, NOTEBOOK_FILE))) return [];
  let parsed;
  try {
    parsed = parseFrontMatter(decodeText(await store.readBytes(NOTEBOOK_FILE), true));
  } catch (e) {
    return ['the file cannot be read as UTF-8 text; the last IDs are not being remembered'];
  }
  const out = parsed.problems.map((p) => `${p}; until the header is fixed the last IDs are not being remembered`);
  const ini = 'initials' in parsed.fields ? parsed.fields.initials : '';
  if ((Array.isArray(ini) ? ini.length : ini) && !(typeof ini === 'string' && RE_INITIALS.test(ini.toUpperCase()))) {
    out.push(`initials ${pyRepr(ini)} are not 2 to 4 letters; they are ignored`);
  }
  if ('last_ids' in parsed.fields && !Array.isArray(parsed.fields.last_ids) && parsed.fields.last_ids !== '') {
    out.push('last_ids must be a list such as [JSRe0012, JSRp0004]; it is ignored');
  }
  return out;
}

/** [initials, owner] named in notebook.md; ['', ''] when it names nobody. */
export async function notebookPerson(store) {
  const known = await readNotebook(store);
  const ini = known.initials;
  if (!(typeof ini === 'string' && RE_INITIALS.test(ini.toUpperCase()))) return ['', ''];
  return [ini.toUpperCase(), typeof known.owner === 'string' ? known.owner : ''];
}

async function lastIds(store) {
  const value = (await readNotebook(store)).last_ids;
  return Array.isArray(value) ? value.map(String) : [];
}

/** One ID per kind of record, the highest: [JSRe0002, JSRe0010, JSRp0001] -> [JSRe0010, JSRp0001]. */
export function highestIds(ids) {
  const best = new Map();
  const other = [];
  for (const x of ids) {
    if (initialsOf(x)) best.set(x.slice(0, -4), Math.max(best.get(x.slice(0, -4)) || 0, parseInt(x.slice(-4), 10)));
    else if (!other.includes(x)) other.push(x); // something a person wrote there; kept as it is
  }
  return [...[...best].map(([prefix, number]) => `${prefix}${String(number).padStart(4, '0')}`), ...other].sort(cmp);
}

/** The IDs of the records of one kind that are in the notebook, from the folder and file names. */
export async function existingIds(store, kind) {
  const out = [];
  for (const e of (await store.list(KIND_DIR[kind])) || []) {
    if (FOLDER_KINDS[kind]) {
      const m = e.kind === 'dir' ? FOLDER_KINDS[kind].exec(e.name) : null;
      if (m) out.push(m[1]);
    } else if (e.kind === 'file' && isNoteName(e.name)) out.push(e.name.slice(0, -3));
  }
  return out.sort(cmp);
}

/** A name without capitals, spaces, hyphens and underscores: 'Drug X growth' and 'drug-x-growth' are the same. */
export const loose = (name) => name.toLowerCase().replace(/[ \t_-]+/g, '');

/** IDs and names as a person types them ('mce0001', 'drug x growth', 'western blot'), written the way the record
    has them. A project or protocol that does not exist yet is written the way New project or New protocol would
    name it, so that making it later meets this reference. */
export async function properIds(store, text, kind) {
  const asked = csvItems(text || '');
  const files = kind === 'protocol' && asked.length ? (await protocolFiles(store)).map((f) => f.id) : [];
  const existing = new Map([...files, ...(await existingIds(store, kind))].map((x) => [loose(x), x]));
  const exact = new Set(existing.values());
  for (const x of files) exact.add(x);
  return asked.map((x) => {
    let found = exact.has(x) ? x : existing.get(loose(x)) || (kind === 'protocol' ? existing.get('p' + loose(x)) : undefined);
    if (!found && kind === 'project') found = typedName(x);
    if (!found && kind === 'protocol') found = 'P_' + typedName(strip(x).replace(/^[Pp]_/, ''));
    return found || x;
  }).join(', ');
}

/** A name as typed into a form: spaces become hyphens, so 'western blot' is accepted as 'western-blot'. */
export const typedName = (name) => strip(name || '').replace(/[ \t]+/g, '-');

/** The last ID of each kind that this notebook has given out: what notebook.md remembers and what the folders show. */
export const issuedIds = async (store) => highestIds([...(await idsInFolders(store)), ...(await lastIds(store))]);

/** The experiment, figure and sample IDs that the folder and file names show. */
async function idsInFolders(store) {
  const out = [];
  for (const e of (await store.list('Experiments')) || []) {
    const m = e.kind === 'dir' ? RE_EXP_FOLDER.exec(e.name) : null;
    if (m) out.push(m[1]);
  }
  for (const e of (await store.list('Figures')) || []) {
    const m = e.kind === 'dir' ? RE_FIG_FOLDER.exec(e.name) : null;
    if (m) out.push(m[1]);
  }
  for (const e of (await store.list('Samples')) || []) {
    if (e.kind === 'file' && e.name.endsWith('.md') && initialsOf(stem(e.name))) out.push(stem(e.name));
  }
  return out;
}

/** The highest number notebook.md remembers for these initials and this kind of record. */
async function lastIssued(store, initials, letter) {
  const re = new RegExp(`^${initials}${letter}(\\d{4})$`);
  let highest = 0;
  for (const known of await lastIds(store)) {
    const m = re.exec(known);
    if (m) highest = Math.max(highest, parseInt(m[1], 10));
  }
  return highest;
}

async function updateNotebook(store, values) {
  if (!(await exists(store, NOTEBOOK_FILE))) {
    /* a new (or deleted and re-made) notebook.md starts from the IDs the folders already show */
    const current = { owner: '', initials: '', last_ids: [], ...values };
    current.last_ids = highestIds([...(await idsInFolders(store)), ...current.last_ids]);
    await writeText(store, NOTEBOOK_FILE, notebookText(String(current.owner), String(current.initials), current.last_ids));
    return;
  }
  try {
    let text = decodeText(await store.readBytes(NOTEBOOK_FILE), true);
    if (parseFrontMatter(text).problems.length) return; // a header with a problem is left exactly as it is; Check says what is wrong
    for (const [key, value] of Object.entries(values)) text = setHeaderField(text, key, value, NOTEBOOK_FILE);
    await writeText(store, NOTEBOOK_FILE, text);
  } catch (e) { /* a notebook.md someone broke must not stop a record from being made */ }
}

/** Remember an ID that was just given out, in notebook.md. */
export async function recordId(store, newId) {
  const known = await lastIds(store);
  const ids = highestIds([...known, newId]);
  if (ids.join('\n') !== known.join('\n') || !(await exists(store, NOTEBOOK_FILE))) await updateNotebook(store, { last_ids: ids });
}

/** Write whose notebook this is, where notebook.md does not say yet. */
export async function setNotebookOwner(store, owner, initials, replace = false) {
  const known = await readNotebook(store);
  const values = {};
  /* `replace` is for correcting the owner of a notebook that has no records yet */
  if (owner && (replace || !known.owner)) values.owner = strip(oneLine(owner));
  if (initials && (replace || !known.initials)) values.initials = initials;
  if (Object.keys(values).length || !(await exists(store, NOTEBOOK_FILE))) await updateNotebook(store, values);
}

/** 'JSRe0002' -> 'JSR'; '' for anything that is not an experiment, sample, or figure ID. */
export function initialsOf(recordId) {
  const m = RE_EXP_ID.exec(recordId || '') || RE_SAMPLE_ID.exec(recordId || '') || RE_FIG_ID.exec(recordId || '');
  return m ? m[1] : '';
}

/** The initials this notebook holds records for: the owner's, and those on any record in it. -> Set */
export async function knownInitials(store) {
  /* the owner's, when notebook.md names one; otherwise those on the records the notebook holds */
  const out = new Set();
  const owner = (await readNotebook(store)).initials;
  if (typeof owner === 'string' && RE_INITIALS.test(owner)) return new Set([owner]);
  for (const e of (await store.list('Experiments')) || []) {
    const m = e.kind === 'dir' ? RE_EXP_FOLDER.exec(e.name) : null;
    if (m) out.add(m[1].slice(0, -5));
  }
  for (const e of (await store.list('Figures')) || []) {
    const m = e.kind === 'dir' ? RE_FIG_FOLDER.exec(e.name) : null;
    if (m) out.add(m[1].slice(0, -5));
  }
  for (const e of (await store.list('Samples')) || []) {
    if (e.kind === 'file' && e.name.endsWith('.md')) out.add(initialsOf(stem(e.name)));
  }
  out.delete('');
  return out;
}

/** The first record made in a notebook that names no owner makes its maker the owner. */
export async function claimNotebook(store, initials, researcher) {
  if (!(await notebookPerson(store))[0] && RE_INITIALS.test(initials || '')) await setNotebookOwner(store, researcher || initials, initials);
}

/** An experiment or sample ID with initials this notebook has no records for points into someone else's
    notebook. It cannot be checked from here, so it is not reported as missing. */
export const inAnotherNotebook = (ref, known) => {
  const ini = initialsOf(ref);
  return Boolean(ini) && !known.has(ini);
};

export async function nextExperimentId(store, initials) {
  const seen = [];
  for (const folder of (await store.list('Experiments')) || []) {
    if (folder.kind !== 'dir') continue;
    const m = RE_EXP_FOLDER.exec(folder.name);
    if (m) seen.push(m[1]);
    for (const f of (await store.list(`Experiments/${folder.name}/1-notes`)) || []) {
      if (f.kind !== 'file' || !f.name.endsWith('.md')) continue;
      const id = await headerId(store, `Experiments/${folder.name}/1-notes/${f.name}`, 'experiment_id');
      if (id) seen.push(id);
    }
  }
  const number = Math.max(nextNumber(seen, initials), (await lastIssued(store, initials, 'e')) + 1);
  return `${initials}e${String(number).padStart(4, '0')}`;
}

export async function nextFigureId(store, initials) {
  const seen = [];
  for (const folder of (await store.list('Figures')) || []) {
    const m = folder.kind === 'dir' ? RE_FIG_FOLDER.exec(folder.name) : null;
    if (m) seen.push(m[1]);
  }
  const number = Math.max(nextNumber(seen, initials, 'f'), (await lastIssued(store, initials, 'f')) + 1);
  return `${initials}f${String(number).padStart(4, '0')}`;
}

export async function nextSampleId(store, initials, letter) {
  const seen = [];
  for (const f of (await store.list('Samples')) || []) {
    if (f.kind !== 'file' || !f.name.endsWith('.md')) continue;
    seen.push(stem(f.name));
    const id = await headerId(store, `Samples/${f.name}`, 'sample_id');
    if (id) seen.push(id);
  }
  const number = Math.max(nextNumber(seen, initials, letter), (await lastIssued(store, initials, letter)) + 1);
  return `${initials}${letter}${String(number).padStart(4, '0')}`;
}

/** A one-paragraph README in each subfolder: says what goes there, and keeps the folder from being empty. */
export async function writeSubfolderReadmes(store, folder, expId, readmes = SUBFOLDER_READMES) {
  for (const [sub, text] of Object.entries(readmes)) {
    const p = `${folder}/${sub}/README.md`;
    if (!(await exists(store, p))) await writeText(store, p, `# ${sub}\n\n${text.replaceAll('{ID}', expId)}`);
  }
}

const reindex = async (store) => writeIndex(store, await loadVault(store));

/** Rebuild the index after a record was made. If the index cannot be written, the record still exists:
    say so as a warning, not as a failure that invites a second attempt. */
export async function indexAfterCreate(store, result) {
  try {
    await reindex(store);
  } catch (e) {
    if (e instanceof ElnError) throw e;
    result.warnings.push(`${result.id} was created, but the index in Inventory/ could not be updated (${e.message}). Rebuild the index once the folder can be written to`);
  }
}

/** -> { id, path, folder, extra: [paths], warnings: [text] } */
export const createExperiment = (store, args) => withLock(store, () => createExperimentLocked(store, args));

async function createExperimentLocked(store, {
  initials, researcher = '', title, project = '', exp_type = '', protocol = '', samples = '', related = '',
  notebook = '', tags = '', raw_data_path = '', today = isoDate(), index = true,
}) {
  const cleanTitle = strip(title || '');
  if (!cleanTitle) throw new ElnError('an experiment needs a title', 'no_title');
  checkInitials(initials);
  await requireFolder(store);
  project = await properIds(store, project, 'project');
  for (const p of csvItems(project)) {
    if (!RE_PROJECT_ID.test(p)) {
      throw new ElnError(`project ID ${pyRepr(p)} is not valid: letters, digits, and hyphens only, starting with a letter `
        + '(e.g. PRMT5-ChromatinRelease)', 'bad_name');
    }
  }
  /* names typed loosely (small letters, spaces, a protocol without its P_) mean the records of those names */
  samples = await properIds(store, samples, 'sample');
  related = await properIds(store, related, 'experiment');
  const protocols = csvItems(await properIds(store, protocol, 'protocol'));
  const protocolList = protocols.join(', ');
  await claimNotebook(store, initials, researcher);
  const expId = await nextExperimentId(store, initials);
  const slug = slugify(cleanTitle);
  const folderName = slug ? `${expId}_${slug}` : expId;
  const folder = `Experiments/${folderName}`;
  if (await exists(store, folder)) throw new ElnError(`${folder} already exists. Aborting.`, 'exists');
  await ensureVaultDirs(store);
  for (const sub of SUBFOLDERS) await store.mkdir(`${folder}/${sub}`);
  await writeSubfolderReadmes(store, folder, expId);

  /* A per-type template (templates/experiment.WesternBlot.md) may add prompts to the body;
     the header keys stay those of templates/experiment.md, which is what Check compares against. */
  const firstType = csvItems(exp_type)[0] || '';
  const notePath = `${folder}/1-notes/${expId}.md`;
  await writeText(store, notePath, await renderTemplate(store, 'experiment', {
    EXPERIMENT_ID: expId, TITLE: cleanTitle, RESEARCHER: researcher || initials, PROJECT: project || '',
    DATE: today, EXPERIMENT_TYPE: exp_type || '', PROTOCOL: protocolList, SAMPLES: samples || '',
    NOTEBOOK_REF: notebook || '', RAW_DATA_PATH: raw_data_path || `Experiments/${folderName}/2-data_raw`,
    RELATED: related || '', TAGS: tags || '',
  }, firstType));
  const result = { id: expId, path: notePath, folder, extra: [], warnings: [] };
  await recordId(store, expId);
  for (const p of csvItems(project)) {
    if (!(await exists(store, `Projects/${p}.md`))) result.warnings.push(`project ${p} has no page in Projects/ yet (create it with New project)`);
  }
  const known = await knownInitials(store);
  for (const s of csvItems(samples)) {
    if (!(await exists(store, `Samples/${s}.md`)) && !inAnotherNotebook(s, known)) result.warnings.push(`sample ${s} is not in Samples/ (check the ID, or create it with New sample)`);
  }
  const there = new Set();
  for (const e of (await store.list('Experiments')) || []) {
    const m = e.kind === 'dir' ? RE_EXP_FOLDER.exec(e.name) : null;
    if (m) there.add(m[1]);
  }
  for (const r of csvItems(related)) {
    if (!there.has(r) && !inAnotherNotebook(r, known)) result.warnings.push(`related experiment ${r} is not in Experiments/ (check the ID)`);
  }

  for (const pid of protocols) {
    const copies = await copyProtocol(store, folder, expId, pid, today);
    if (!copies.length) {
      result.warnings.push(`${pid} not found in Protocols/, no snapshot copied (create it with New protocol, name ${pid.replace(/^[Pp]_/, '')})`);
      continue;
    }
    result.extra.push(...copies);
  }
  if (index) await indexAfterCreate(store, result);
  return result;
}

/** Copy Protocols/{pid}.md into an experiment's 1-notes/, as the record of what was followed, or the
    plain file(s) of that name. Returns the copies: none when there is no such protocol. */
export async function copyProtocol(store, folder, expId, pid, today) {
  const name = pid.startsWith('P_') ? pid.slice(2) : pid;
  const src = `Protocols/${pid}.md`;
  if (await isFile(store, src)) {
    const v = parseFrontMatter(await readText(store, src)).fields.version;
    const version = (typeof v === 'string' && v ? v : today).replaceAll('-', '');
    const dst = `${folder}/1-notes/${expId}_P_${name}_${version}.md`;
    await store.writeBytes(dst, await store.readBytes(src));
    return [dst];
  }
  /* not a record: a plain file, in every format it is kept in */
  const out = [];
  for (const f of (await protocolFiles(store)).filter((x) => x.id === pid)) {
    const named = (n) => `${folder}/1-notes/${expId}_P_${name}_${today.replaceAll('-', '')}${n > 1 ? `-${n}` : ''}${extension(f.file).toLowerCase()}`;
    let n = 1;
    while (await exists(store, named(n))) n += 1;
    await store.writeBytes(named(n), await f.store.readBytes(f.path));
    out.push(named(n));
  }
  return out;
}

/** A protocol written into an experiment's header after the experiment was made gets its copy now. -> paths */
export async function addMissingProtocolCopies(store, note, today = isoDate()) {
  if (note.kind !== 'experiment' || note.folder === null) return [];
  const have = ((await store.list(`${note.folder}/1-notes`)) || []).map((e) => e.name);
  const out = [];
  for (const pid of note.getList('protocols')) {
    const name = pid.startsWith('P_') ? pid.slice(2) : pid;
    if (have.some((n) => n.startsWith(`${note.id}_P_${name}_`))) continue;
    out.push(...await copyProtocol(store, note.folder, note.id, pid, today));
  }
  return out;
}

/** A figure record: a folder for the panels, the layout file, and the finished versions, with a note that
    says which experiment each panel came from. It does not matter what program the figure is made in.
    -> { id, path, folder, extra: [], warnings: [text] } */
export async function createFigure(store, {
  initials, researcher = '', title, project = '', experiments = '', label = '', target = '', tools = '', tags = '',
  today = isoDate(), index = true,
}) {
  const cleanTitle = strip(title || '');
  if (!cleanTitle) throw new ElnError('a figure needs a title', 'no_title');
  checkInitials(initials);
  await requireFolder(store);
  project = await properIds(store, project, 'project');
  for (const p of csvItems(project)) {
    if (!RE_PROJECT_ID.test(p)) {
      throw new ElnError(`project ID ${pyRepr(p)} is not valid: letters, digits, and hyphens only, starting with a letter `
        + '(e.g. PRMT5-ChromatinRelease)', 'bad_name');
    }
  }
  project = await properIds(store, project, 'project');
  experiments = await properIds(store, experiments, 'experiment');
  for (const x of csvItems(experiments)) {
    if (!RE_EXP_ID.test(x)) throw new ElnError(`${pyRepr(x)} is not an experiment ID (${ID_SHAPE}). List experiment IDs, separated by commas`, 'bad_name');
  }
  const result = await withLock(store, async () => {
    await claimNotebook(store, initials, researcher);
    const figId = await nextFigureId(store, initials);
    const slug = slugify(cleanTitle);
    const folder = `Figures/${slug ? `${figId}_${slug}` : figId}`;
    if (await exists(store, folder)) throw new ElnError(`${folder} already exists. Aborting.`, 'exists');
    await ensureVaultDirs(store);
    for (const sub of FIGURE_SUBFOLDERS) await store.mkdir(`${folder}/${sub}`);
    await writeSubfolderReadmes(store, folder, figId, FIGURE_READMES);
    const notePath = `${folder}/1-notes/${figId}.md`;
    await writeText(store, notePath, await renderTemplate(store, 'figure', {
      FIGURE_ID: figId, TITLE: cleanTitle, RESEARCHER: researcher || initials, PROJECT: project || '',
      EXPERIMENTS: experiments || '', LABEL: label || '', TARGET: target || '', TOOLS: tools || '',
      DATE: today, TAGS: tags || '',
    }));
    await recordId(store, figId);
    return { id: figId, path: notePath, folder, extra: [], warnings: [] };
  });
  for (const p of csvItems(project)) {
    if (!(await exists(store, `Projects/${p}.md`))) result.warnings.push(`project ${p} has no page in Projects/ yet (create it with New project)`);
  }
  const known = await knownInitials(store);
  const there = new Set();
  for (const e of (await store.list('Experiments')) || []) {
    const m = e.kind === 'dir' ? RE_EXP_FOLDER.exec(e.name) : null;
    if (m) there.add(m[1]);
  }
  for (const x of csvItems(experiments)) {
    if (!there.has(x) && !inAnotherNotebook(x, known)) result.warnings.push(`experiment ${x} is not in Experiments/ (check the ID)`);
  }
  if (index) await indexAfterCreate(store, result);
  return result;
}

export const MANUSCRIPT_READMES = {
  '1-text': 'The text of the paper, in Word or whatever it is written in. One file per draft, named\n'
    + '`{ID}_draft_{YYYYMMDD}.docx`. If the text is written somewhere else (Google Docs, Overleaf), put a\n'
    + 'short `{ID}_where-the-text-is.md` here with the link, and a copy of each draft that goes to anyone.\n',
  '2-submissions': 'One folder per submission, made by New submission: `{YYYYMMDD}_{journal}/`. Put in it exactly\n'
    + 'the files that were sent, under the names they were sent with, and do not change them afterwards.\n',
  '3-reviews': 'Decision letters, reviews, and the responses to them. Start each name with the date:\n'
    + '`{YYYYMMDD}_reviews.pdf`, `{YYYYMMDD}_response.docx`.\n',
};

/** A manuscript record, in the lead author's notebook: the figures in order, what each claim rests on, and
    every submission as it was sent. The text itself is written in Word or any other program.
    -> { id, path, folder, extra: [], warnings: [text] } */
export async function createManuscript(store, {
  name, title = '', lead_author = '', authors = '', project = '', figures = '', supplementary = '', journal = '', tags = '',
  fields = {}, sections: written = {}, today = isoDate(), index = true,
}) {
  let short = typedName(name);
  if (/^[Mm]_/.test(short)) short = short.slice(2);
  if (!RE_PROTOCOL_NAME.test(short)) throw new ElnError('a manuscript name is letters, digits, and hyphens, e.g. SNRPB-chromatin', 'bad_name');
  const mid = `M_${short}`;
  await requireFolder(store);
  project = await properIds(store, project, 'project');
  for (const p of csvItems(project)) {
    if (!RE_PROJECT_ID.test(p)) {
      throw new ElnError(`project ID ${pyRepr(p)} is not valid: letters, digits, and hyphens only, starting with a letter `
        + '(e.g. PRMT5-ChromatinRelease)', 'bad_name');
    }
  }
  project = await properIds(store, project, 'project');
  figures = await properIds(store, figures, 'figure');
  supplementary = await properIds(store, supplementary, 'figure');
  const listed = [...csvItems(figures), ...csvItems(supplementary)];
  for (const f of listed) {
    if (!RE_FIG_ID.test(f)) throw new ElnError(`${pyRepr(f)} is not a figure ID (they look like JSRf0001). List figure IDs, separated by commas`, 'bad_name');
  }
  await checkNewName(store, 'Manuscripts', mid, 'manuscript name', true);
  const folder = `Manuscripts/${mid}`;
  /* a folder left without its note by an interrupted creation is finished, not refused */
  if (await exists(store, `${folder}/${mid}.md`) || await isFile(store, folder)) throw new ElnError(`${folder} already exists.`, 'exists');
  const lead = strip(oneLine(lead_author || '')) || (await notebookPerson(store))[1];
  if (!lead) throw new ElnError("who is the lead author? Give the name (lead_author; the notebook's notebook.md does not name an owner)", 'no_lead_author');
  await ensureVaultDirs(store);
  for (const sub of MANUSCRIPT_SUBFOLDERS) await store.mkdir(`${folder}/${sub}`);
  await writeSubfolderReadmes(store, folder, mid, MANUSCRIPT_READMES);
  const path = `${folder}/${mid}.md`;
  let text = await renderTemplate(store, 'manuscript', {
    MANUSCRIPT_ID: mid, TITLE: strip(title || '') || short.replaceAll('-', ' '), LEAD_AUTHOR: lead,
    AUTHORS: authors || '', PROJECT: project || '', FIGURES: figures || '', SUPPLEMENTARY: supplementary || '',
    JOURNAL: journal || '', DATE: today, TAGS: tags || '',
  });
  for (const [key, value] of Object.entries(fields)) if (value) text = setHeaderField(text, key, value, path);
  for (const [section, content] of Object.entries(written)) if (content) text = writeSection(text, section, content);
  await writeText(store, path, text);
  const result = { id: mid, path, folder, extra: [], warnings: [] };
  for (const p of csvItems(project)) {
    if (!(await exists(store, `Projects/${p}.md`))) result.warnings.push(`project ${p} has no page in Projects/ yet (create it with New project)`);
  }
  const known = await knownInitials(store);
  const there = new Set();
  for (const e of (await store.list('Figures')) || []) {
    const m = e.kind === 'dir' ? RE_FIG_FOLDER.exec(e.name) : null;
    if (m) there.add(m[1]);
  }
  for (const f of listed) {
    if (!there.has(f) && !inAnotherNotebook(f, known)) result.warnings.push(`figure ${f} is not in Figures/ (check the ID, or create it with New figure)`);
  }
  if (index) await indexAfterCreate(store, result);
  return result;
}

export const createSample = (store, args) => withLock(store, () => createSampleLocked(store, args));

async function createSampleLocked(store, { initials, researcher = '', sample_type, title, source = '', storage = '', tags = '', today = isoDate(), index = true }) {
  checkInitials(initials);
  let stype = strip(sample_type || '').toLowerCase();
  let letter;
  if (Object.hasOwn(SAMPLE_LETTERS, stype)) [letter, stype] = [stype, SAMPLE_LETTERS[stype]];
  else if (Object.hasOwn(SAMPLE_TYPES, stype)) letter = SAMPLE_TYPES[stype];
  else {
    throw new ElnError(`type must be one of ${Object.keys(SAMPLE_TYPES).join(', ')} (or a letter ${Object.keys(SAMPLE_LETTERS).join(', ')})`, 'bad_type');
  }
  if (!strip(title || '')) throw new ElnError('a sample needs a title', 'no_title');
  await claimNotebook(store, initials, researcher);
  const sampleId = await nextSampleId(store, initials, letter);
  const path = `Samples/${sampleId}.md`;
  await ensureVaultDirs(store);
  await writeText(store, path, await renderTemplate(store, 'sample', {
    SAMPLE_ID: sampleId, SAMPLE_TYPE: stype, TITLE: strip(title), DATE: today,
    SOURCE: source || '', STORAGE: storage || '', TAGS: tags || '',
  }));
  await recordId(store, sampleId);
  const result = { id: sampleId, path, extra: [], warnings: [] };
  if (index) await indexAfterCreate(store, result);
  return result;
}

export async function createProtocol(store, { name, title = '', tags = '', references = [], sections: written = {}, today = isoDate(), index = true }) {
  let short = typedName(name);
  if (/^[Pp]_/.test(short)) short = short.slice(2);
  if (!RE_PROTOCOL_NAME.test(short)) {
    throw new ElnError('a protocol name is letters, digits, and hyphens, e.g. WesternBlot or Cellular-Fractionation', 'bad_name');
  }
  const pid = `P_${short}`;
  await checkNewName(store, 'Protocols', pid, 'protocol name');
  const path = `Protocols/${pid}.md`;
  if (await exists(store, path)) throw new ElnError(`${path} already exists. Edit it in place and bump its version instead.`, 'exists');
  const fullTitle = strip(title || '') || short.replace(/(?<=[a-z])(?=[A-Z])/g, ' ').replaceAll('-', ' ');
  await ensureVaultDirs(store);
  let text = await renderTemplate(store, 'protocol', { NAME: short, TITLE: fullTitle, DATE: today, TAGS: tags || '' });
  if (references.length) text = setHeaderField(text, 'references', references, path);
  for (const [section, content] of Object.entries(written)) text = writeSection(text, section, content);
  await writeText(store, path, text);
  const result = { id: pid, path, extra: [], warnings: [] };
  if (index) await indexAfterCreate(store, result);
  return result;
}

export async function createProject(store, { project_id, title = '', lead = '', tags = '', today = isoDate(), index = true }) {
  const pid = typedName(project_id);
  if (!RE_PROJECT_ID.test(pid)) {
    throw new ElnError('a project ID starts with a letter and contains only letters, digits, and hyphens', 'bad_name');
  }
  await checkNewName(store, 'Projects', pid, 'project ID');
  const path = `Projects/${pid}.md`;
  if (await exists(store, path)) throw new ElnError(`${path} already exists.`, 'exists');
  await requireFolder(store);
  const who = strip(oneLine(lead || '')) || (await notebookPerson(store))[1];
  if (!who) throw new ElnError("who leads the project? Give a name (the notebook's notebook.md does not name an owner)", 'no_lead');
  await ensureVaultDirs(store);
  await writeText(store, path, await renderTemplate(store, 'project', {
    PROJECT_ID: pid, TITLE: strip(title || '') || strip(project_id || '') || pid, LEAD: who, DATE: today, TAGS: tags || '',
  }));
  const result = { id: pid, path, extra: [], warnings: [] };
  if (index) await indexAfterCreate(store, result);
  return result;
}

/** Put a file into an experiment's subfolder under the right name. Never overwrites.
    In 2-data_raw the original name is kept; everywhere else the name starts with the experiment ID.
    -> { path, name } */
export async function addFile(store, vault, {
  id, subfolder, original_name, bytes, description = '', result = false, date = '', panel = '',
}) {
  const note = vault.get(id);
  if (!note || !['experiment', 'figure', 'manuscript'].includes(note.kind) || !note.folder) throw new ElnError(`no experiment, figure, or manuscript ${id}`, 'not_found');
  const figure = note.kind === 'figure';
  const manuscript = note.kind === 'manuscript';
  if (manuscript) {
    /* a file of a submission goes into that submission's folder, which New submission makes */
    const m = /^2-submissions\/([^/\\]+)$/.exec(subfolder || '');
    if (subfolder === '2-submissions' || (m && (m[1].startsWith('.') || !(await isDir(store, `${note.folder}/${subfolder}`))))) {
      throw new ElnError('choose the folder of one submission, e.g. 2-submissions/20270115_eLife. New submission makes it', 'bad_subfolder');
    }
    if (!m && !['1-text', '3-reviews'].includes(subfolder)) throw new ElnError('subfolder must be 1-text, 3-reviews, or the folder of one submission in 2-submissions', 'bad_subfolder');
  } else {
    const subfolders = figure ? FIGURE_SUBFOLDERS : SUBFOLDERS;
    if (!subfolders.includes(subfolder)) throw new ElnError(`subfolder must be one of ${subfolders.join(', ')}`, 'bad_subfolder');
  }
  /* the name as the computer had it: no folders, no control characters, no trailing dots or spaces */
  const original = String(original_name || '').split(/[\\/]/).pop().replace(/[\x00-\x1f\x7f\u2028\u2029]/g, '').replace(/[ .]+$/, '');
  if (!original || original.startsWith('.')) throw new ElnError('the file needs a name', 'bad_name');
  if (date && !validDate(date)) throw new ElnError(`date must be YYYY-MM-DD (got ${pyRepr(date)})`, 'bad_date');
  /* in a figure folder every file is named with the ID; in a manuscript only the drafts in 1-text are:
     a submission and a review keep the names they were sent with */
  if (panel && !(figure && subfolder === '2-panels')) throw new ElnError('"panel" is for a file that goes into a figure\'s 2-panels', 'bad_arguments');
  if (panel && !/^[A-Za-z]{1,2}$/.test(panel)) throw new ElnError('"panel" is the panel letter, e.g. a', 'bad_arguments');
  const raw = manuscript ? subfolder !== '1-text' : (!figure && !NAMED_SUBFOLDERS.includes(subfolder));
  let name = raw ? original : fileNameFor(id, { originalName: original, description, result: result && !figure && !manuscript, date, panel });
  /* a review or a decision letter keeps its name, unless a description or a date is given: then {YYYYMMDD}_{words} */
  if (subfolder === '3-reviews' && (description || date)) {
    const ext = original.includes('.') ? original.slice(original.lastIndexOf('.')).replace(/[^A-Za-z0-9.]/g, '') : '';
    name = `${date ? date.replaceAll('-', '') + '_' : ''}${slugify(description || original.slice(0, original.length - ext.length)) || 'file'}${ext}`;
  }
  if (/[\\/:*?"<>|\x00-\x1f]/.test(name) && !raw) throw new ElnError(`"${name}" is not a usable file name`, 'bad_name');
  if (name.includes('/') || name.includes('\\') || name === '..' || name === '.') throw new ElnError(`"${name}" is not a usable file name`, 'bad_name');
  if (utf8(name).length > 200) throw new ElnError('the file name is too long: shorten the description (200 characters at most)', 'bad_name');
  const dir = `${note.folder}/${subfolder}`;
  if (!(await isDir(store, dir))) await store.mkdir(dir);
  const path = `${dir}/${name}`;
  if (await exists(store, path)) {
    throw new ElnError(`${path} already exists. Nothing was overwritten. `
      + (raw ? 'Files here keep their own names: rename the file on your computer and add it again.' : 'Choose another description.'), 'exists');
  }
  await store.writeBytes(path, bytes);
  return { path, name };
}
