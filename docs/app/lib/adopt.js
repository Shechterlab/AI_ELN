/* Adopting an older folder: it becomes an experiment record, and the folder goes, exactly as it is, into
   the new experiment's 2-data_raw/. Nothing in it is renamed or changed. Same result as `eln.py adopt`. */

import { ElnError, KIND_DIR, RE_EXP_FOLDER } from './schema.js';
import { createExperiment, looksLikeNotebook } from './create.js';
import { completeExperiment } from './closeout.js';
import { guessFromFolderName } from './names.js';
import { loadVault, writeSection, sections, notesOfKind, readNote, recordFolders, holdsRecords } from './vault.js';
import { writeIndex, toCsv } from './inventory.js';
import { basename, cmp, decodeText, isoDate, pyRepr, strip, thousands, validDate } from './text.js';
import { writeText, exists, isDir, copyFile, moveFile, removeDir, walkTree } from '../store/base.js';

export const ADOPTED_TAG = 'adopted';
const NOTEBOOK_TOP = new Set([...Object.values(KIND_DIR), 'Inventory', 'Exports', 'templates']);

/** Folders in the notebook folder that are not records: anything in Experiments/ without an ID in its name,
    and other folders at the top (not offered when the notebook folder is the tool's own repository).
    -> [{ path, title, date }] with the title and date read from the folder name */
export async function adoptableFolders(store) {
  const out = [];
  for (const { path, id } of await recordFolders(store, 'experiment')) {
    /* a folder that holds an experiment note is a record someone renamed, not older work */
    if (!id && !(await notesOfKind(store, `${path}/1-notes`, 'experiment')).length) out.push(path);
  }
  if (!(await exists(store, 'scripts/eln.py'))) {
    const top = ((await store.list('')) || []).filter((e) => e.kind === 'dir' && !e.link && !e.name.startsWith('.') && !NOTEBOOK_TOP.has(e.name)).map((e) => e.name).sort(cmp);
    for (const name of top) {
      /* someone's notebook is never offered, nor a folder that records were sorted into */
      if (!(await looksLikeNotebook(store, name)) && !(await holdsRecords(store, name, RE_EXP_FOLDER))) out.push(name);
    }
  }
  return out.map((path) => {
    const [title, date] = guessFromFolderName(basename(path));
    return { path, title, date };
  });
}

const utcStamp = (ms) => new Date(Math.floor(ms / 1000) * 1000).toISOString().slice(0, 19) + 'Z';

/** -> { id, path, folder, extra: [paths], warnings: [text] } */
export async function adoptFolder(store, {
  folder: source, initials, researcher = '', title = '', date = '', project = '', status = 'complete', copy = false,
  today = isoDate(), lab = null,
}) {
  if (!['complete', 'active'].includes(status)) throw new ElnError(`status must be complete or active (got ${pyRepr(status)})`, 'bad_status');
  if (date && !validDate(date)) throw new ElnError(`date must be YYYY-MM-DD (got ${pyRepr(date)})`, 'bad_date');
  if (!(await isDir(store, source))) throw new ElnError(`there is no folder at ${source}`, 'not_found');
  const parts = source.split('/');
  const parentList = (await store.list(parts.slice(0, -1).join('/'))) || [];
  if (parentList.some((e) => e.name === parts[parts.length - 1] && e.link)) {
    throw new ElnError(`${source} is a link to a folder, not a folder. Adopt the folder it points to`, 'bad_path');
  }
  if (/[\x00-\x1f\x7f]/.test(basename(source))) {
    throw new ElnError("the folder's name has a line break or another control character in it. Rename the folder, then adopt it", 'bad_name');
  }
  if (NOTEBOOK_TOP.has(parts[0]) && (parts[0] !== 'Experiments' || parts.length < 2)) {
    throw new ElnError(`${source} is part of the notebook, not an older folder`, 'bad_path');
  }
  const inside = parts[0] === 'Experiments' && parts.slice(1).find((x) => RE_EXP_FOLDER.test(x));
  if (inside) {
    throw new ElnError(`${source} is already in an experiment record (${inside}). If it is a stray copy `
      + 'with an ID in its name, rename it so the name no longer starts with an ID, then adopt it', 'bad_path');
  }
  if (await looksLikeNotebook(store, source)) {
    throw new ElnError(`${basename(source)} is a notebook (it has a notebook.md or an Experiments folder), not a folder of one experiment's files. It was not adopted`, 'bad_path');
  }
  if (await holdsRecords(store, source, RE_EXP_FOLDER)) {
    throw new ElnError(`${basename(source)} holds experiment records (folders with an ID in their name). It is not one experiment's files`, 'bad_path');
  }
  const held = await notesOfKind(store, `${source}/1-notes`, 'experiment');
  if (held.length) {
    const id = (await readNote(store, 'experiment', `${source}/1-notes/${held[0]}`)).id || held[0].slice(0, -3);
    throw new ElnError(`${basename(source)} is the folder of the record ${id}, renamed by hand. Give it back a name that starts with that ID; do not adopt it`, 'bad_path');
  }
  if (!copy && typeof store.remove !== 'function' && typeof store.move !== 'function') {
    throw new ElnError('files cannot be moved here; adopt with copy instead', 'cannot_move');
  }
  const name = basename(source);
  const { dirs, files, others } = await walkTree(store, source);
  const found = [];
  for (const rel of files) {
    const s = await store.stat(`${source}/${rel}`);
    if (s) found.push({ rel, size: s.size, mtime: s.mtime });
  }
  if (!found.length) throw new ElnError(`${name} has no files in it; there is nothing to adopt`, 'empty');
  const [guessedTitle, nameDate] = guessFromFolderName(name);
  const times = found.map((f) => f.mtime);
  /* file dates are read in UTC, like the list of files, so the record is the same wherever it is adopted */
  const oldest = utcStamp(times.reduce((a, b) => Math.min(a, b))).slice(0, 10);
  const newest = utcStamp(times.reduce((a, b) => Math.max(a, b))).slice(0, 10);
  const started = date || nameDate || oldest;
  const startedFrom = date ? 'the date given' : nameDate ? 'the date in the folder name' : 'the oldest file date';
  const finished = started > newest ? started : newest;

  const result = await createExperiment(store, {
    initials, researcher, title: strip(title || '') || guessedTitle || name, project, tags: ADOPTED_TAG, today: started, index: false,
  });
  const { id, folder } = result;
  const listing = `${folder}/1-notes/${id}_adopted-files.csv`;
  await writeText(store, listing, toCsv(['path', 'bytes', 'modified'],
    found.map((f) => ({ path: `2-data_raw/${name}/${f.rel}`, bytes: String(f.size), modified: utcStamp(f.mtime) }))));
  result.extra.push(listing);
  if (started > today) result.warnings.push(`date_started ${started} is in the future; correct it in the header`);

  const dest = `${folder}/2-data_raw/${name}`;
  try {
    await store.mkdir(dest);
    for (const d of dirs) await store.mkdir(`${dest}/${d}`);
    for (const rel of files) await (copy ? copyFile : moveFile)(store, `${source}/${rel}`, `${dest}/${rel}`);
    /* links and other special entries are moved as they are, never followed; a copy leaves them out */
    if (copy && others.length) result.warnings.push(`${others.length} link${others.length !== 1 ? 's' : ''} or special file${others.length !== 1 ? 's' : ''} in the folder ${others.length !== 1 ? 'were' : 'was'} not copied: ${others.slice(0, 3).join(', ')}`);
    if (!copy) {
      for (const rel of others) await moveFile(store, `${source}/${rel}`, `${dest}/${rel}`);
      for (const d of [...dirs].reverse()) await removeDir(store, `${source}/${d}`);
      if (!(await removeDir(store, source)) && await exists(store, source)) {
        result.warnings.push(`the old folder ${source} could not be removed (something in it could not be moved, or this place does not allow it). Its files are in ${dest}; delete the old folder by hand`);
      }
    }
  } catch (e) {
    if (e instanceof ElnError) throw e;
    throw new ElnError(`${id} was created, but the files could not be ${copy ? 'copied' : 'moved'} (${e.message}). `
      + `Put what is left of ${source} into ${dest} by hand, or delete the folder of ${id} and try again.`, 'move_failed');
  }

  const shown = name.replaceAll('`', "'");
  const total = found.reduce((sum, f) => sum + f.size, 0);
  const said = `Adopted on ${today} from an older folder named \`${shown}\`. The folder was ${copy ? 'copied' : 'moved'}, `
    + `as it was, into \`2-data_raw/${shown}/\`: ${found.length} file${found.length !== 1 ? 's' : ''}, ${thousands(total)} bytes. `
    + `\`1-notes/${id}_adopted-files.csv\` lists each file with its size and the time it was last modified `
    + `before that.\n\n\`date_started\` is ${startedFrom}`
    + (status === 'complete' ? '; `date_completed` is the newest file date' : '')
    + '. Correct the header if a date or the title is wrong.';
  let text = decodeText(await store.readBytes(result.path), true);
  if (!sections(text).has('Files')) text = `${text.replace(/\n+$/, '')}\n\n## Files\n`;
  text = writeSection(text, 'Files', said, 'append');
  if (status === 'complete') {
    text = writeSection(text, 'Results', 'Not written. This record was made by adopting an older folder; see Files.');
    text = writeSection(text, 'Interpretation', 'Not written.');
  }
  await writeText(store, result.path, text);
  if (status === 'complete') {
    const done = await completeExperiment(store, id, { when: finished, today, lab, generated: today });
    result.extra.push(done.snapshot, done.manifest);
    result.warnings.push(...done.warnings);
  } else await writeIndex(store, await loadVault(store));
  return result;
}
