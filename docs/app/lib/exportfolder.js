/* Export as a folder of plain files: the chosen experiments and the records they refer to, copied in the
   notebook's own layout, with a README, one file holding every note, and an index. Same result as
   `eln.py export --format folder`. */

import { ElnError, SUBFOLDERS, FIGURE_SUBFOLDERS, MANUSCRIPT_SUBFOLDERS, VAULT_DIRS } from './schema.js';
import { loadVault } from './vault.js';
import { writeIndex } from './inventory.js';
import { folderFiles } from './closeout.js';
import { buildExport, exportReadme, relatedNotes, notHere } from './query.js';
import { knownInitials, inAnotherNotebook, notebookPerson, notebookText, issuedIds } from './create.js';
import { isoDate, cmp } from './text.js';
import { writeText, copyFile, SubStore } from '../store/base.js';

/** The files of one folder record that an export copies. A manuscript that only came along with its figures
    brings its note and nothing else: drafts, submissions, and reviews go out only when everything is exported. */
export async function exportFiles(store, n, { all = false, raw = true } = {}) {
  return (await folderFiles(store, n.folder)).filter((f) => {
    const rel = f.slice(n.folder.length + 1);
    if (!raw && n.kind === 'experiment' && rel.startsWith('2-data_raw/') && rel !== '2-data_raw/README.md') return false;
    if (n.kind === 'manuscript' && !all && f !== n.path && !/^[^/]+\/README\.md$/.test(rel)) return false;
    return true;
  });
}

/** Says whether an ID belongs to a record in another person's notebook. */
export async function elsewhereTest(store) {
  const known = await knownInitials(store);
  return (ref) => inAnotherNotebook(ref, known);
}

/** -> { path, experiments: [ids], notes, files, bytes } */
export async function exportFolder(store, vault, experiments, { dest, related = true, raw = true, today = isoDate(), lab = null, all = false, project = '' } = {}) {
  const there = await store.list(dest);
  if (there === null ? (await store.stat(dest)) !== null : there.length > 0) {
    throw new ElnError(`${dest} already exists. Delete it, or export to another place.`, 'exists');
  }
  const extras = related ? relatedNotes(vault, experiments, { all, project }) : [];
  const labName = (lab && lab.lab_name) || 'Lab';
  for (const d of VAULT_DIRS) await store.mkdir(`${dest}/${d}`);
  let files = 0;
  let bytes = 0;
  const copy = async (path) => {
    await copyFile(store, path, `${dest}/${path}`);
    files += 1;
    bytes += (await store.stat(path)).size;
  };
  for (const n of [...experiments, ...extras]) {
    if (n.folder === null) {
      await copy(n.path);
      continue;
    }
    const subs = { experiment: SUBFOLDERS, figure: FIGURE_SUBFOLDERS, manuscript: MANUSCRIPT_SUBFOLDERS }[n.kind];
    for (const sub of subs) await store.mkdir(`${dest}/${n.folder}/${sub}`);
    if (n.kind === 'manuscript' && all) { // a submission whose files are not in yet is still one
      const sent = ((await store.list(`${n.folder}/2-submissions`)) || []).filter((e) => e.kind === 'dir').sort((a, b) => cmp(a.name, b.name));
      for (const d of sent) await store.mkdir(`${dest}/${n.folder}/2-submissions/${d.name}`);
    }
    for (const f of await exportFiles(store, n, { all, raw })) await copy(f);
  }
  const elsewhere = await elsewhereTest(store);
  await writeText(store, `${dest}/all-notes.md`, buildExport(vault, experiments, { related, today, labName, all, project, elsewhere }));
  await writeText(store, `${dest}/README.md`, exportReadme(experiments, extras, { raw, today, labName, all, away: notHere(vault, [...experiments, ...extras], elsewhere) }));
  const [initials, owner] = await notebookPerson(store);
  await writeText(store, `${dest}/notebook.md`, notebookText(owner, initials, await issuedIds(store)));
  const sub = new SubStore(store, dest);
  await writeIndex(sub, await loadVault(sub));
  return { path: dest, experiments: experiments.map((e) => e.id), notes: experiments.length + extras.length, files, bytes };
}
