/* Files that are in the notebook but are not read as records, and what makes each one a record again: a note whose
   header is missing or damaged, a copied folder whose note still has the old ID, a folder with an ID and no note.
   Nobody's text is changed by a repair: only the header is written, and the sections that are missing are added. */

import { KIND_DIR, ID_FIELD, ID_PATTERN, FOLDER_KINDS, SAMPLE_LETTERS, ElnError } from './schema.js';
import { loadVault, sections, idInName } from './vault.js';
import { parseFrontMatter, splitFrontMatter, setHeaderField } from './frontmatter.js';
import { templateText, renderTemplateText } from './templates.js';
import { nextExperimentId, nextFigureId, nextSampleId, notebookPerson } from './create.js';
import { writeIndex } from './inventory.js';
import { basename, dirname, stem, strip, decodeText } from './text.js';
import { exists, writeText, moveFile, withLock } from '../store/base.js';

/** The ID that the folder (experiment, figure, manuscript) or the file (the rest) is named with, or ''. */
function idOf(kind, path, folder) {
  if (kind === 'manuscript') return folder ? basename(folder) : '';
  if (FOLDER_KINDS[kind]) {
    const m = folder ? FOLDER_KINDS[kind].exec(basename(folder)) : null;
    return m ? m[1] : '';
  }
  const id = idInName(path, kind);
  return ID_PATTERN[kind].test(id) ? id : '';
}

async function freeId(store, kind, like) {
  const initials = (/^[A-Z]{2,4}(?=[a-z]\d{4})/.exec(like || '') || [(await notebookPerson(store))[0]])[0] || '';
  if (!initials) return '';
  if (kind === 'experiment') return nextExperimentId(store, initials);
  if (kind === 'figure') return nextFigureId(store, initials);
  const m = kind === 'sample' ? new RegExp(`^${initials}([a-z])\\d{4}$`).exec(like || '') : null;
  return m && SAMPLE_LETTERS[m[1]] ? nextSampleId(store, initials, m[1]) : '';
}

/** -> [{ path, kind, folder, id, why, can, advice }]: `can` is true when repairRecord() can make it a record with
    the ID `id`; otherwise `advice` says what a person has to do first. */
export async function needsAttention(store, vault) {
  const out = [];
  const add = async (item, like = '') => {
    if (!item.can) {
      const what = item.folder ? 'folder' : 'file';
      const next = await freeId(store, item.kind, like);
      item.advice = `Rename the ${what} so that its name starts with ${next ? `${next}, the next free number` : 'an ID of its own'}.`;
    }
    out.push(item);
  };
  for (const n of vault.allNotes()) {
    const own = idOf(n.kind, n.path, n.folder);
    const item = { path: n.path, kind: n.kind, folder: n.folder || '', id: own, advice: '' };
    if (!n.id) {
      const holder = own ? vault.get(own) : null;
      const why = n.problems.some((p) => /^no YAML header/.test(p)) ? 'Its header is missing: the lines between two --- lines at the top, with the ID, the title and the date.'
        : n.problems.length ? `Its header cannot be read: ${n.problems.join('; ')}.` : 'Its header has no ID.';
      await add({ ...item, why, can: Boolean(own) && !holder }, own);
    } else if (vault.get(n.id) !== n) {
      await add({ ...item, why: `Its note has the ID ${n.id}, which is the ID of ${vault.get(n.id).folder || vault.get(n.id).path}.`,
        can: Boolean(own) && own !== n.id && !vault.get(own) }, n.id);
    }
  }
  for (const [folder, message] of vault.folderIssues) {
    const m = /^no note at (\S+\.md) \(/.exec(message);
    if (!m) continue;
    const kind = Object.keys(KIND_DIR).find((k) => folder.startsWith(KIND_DIR[k] + '/'));
    const id = stem(basename(m[1]));
    await add({ path: `${folder}/${m[1]}`, kind, folder, id, advice: '', why: 'This folder has an ID but no note.', can: !vault.get(id) }, id);
  }
  return out;
}

/** The text of a file somebody wrote with another program: UTF-8, UTF-16 with its mark, or the Windows alphabet. */
function anyText(bytes) {
  if ((bytes[0] === 0xff && bytes[1] === 0xfe) || (bytes[0] === 0xfe && bytes[1] === 0xff)) {
    return new TextDecoder(bytes[0] === 0xff ? 'utf-16le' : 'utf-16be').decode(bytes).replace(/\r\n?/g, '\n');
  }
  try {
    return decodeText(bytes, true);
  } catch (e) {
    return new TextDecoder('windows-1252').decode(bytes).replace(/\r\n?/g, '\n');
  }
}

/** Make a file that needs attention a record: its header gets the ID its folder or file is named with, and what the
    template has and the note does not. The text stays. -> { id, path } */
export async function repairRecord(store, path, { researcher = '' } = {}) {
  return withLock(store, async () => {
    const item = (await needsAttention(store, await loadVault(store))).find((x) => x.path === path);
    if (!item) throw new ElnError(`${path} does not need a repair`, 'not_found');
    if (!item.can) throw new ElnError(item.advice, 'rename_first');
    const { kind, id, folder } = item;
    const there = await exists(store, path);
    let text = there ? anyText(await store.readBytes(path)).replace(/^\ufeff/, '').replace(/^\s*\n/, '') : '';
    /* a header that was never closed ends before the first empty line or heading */
    if (/^---[ \t]*\n/.test(text) && splitFrontMatter(text).header === null) {
      const lines = text.split('\n');
      const end = lines.findIndex((l, i) => i > 0 && (!strip(l) || l.startsWith('#')));
      lines.splice(end < 0 ? lines.length : end, 0, '---');
      text = lines.join('\n');
    }
    const parsed = parseFrontMatter(text);
    const headed = splitFrontMatter(text).header !== null;
    const heading = /^# (.+)$/m.exec(parsed.body);
    const words = basename(folder || path).replace(/\.md$/, '').slice(id.length).replace(/[_-]+/g, ' ');
    const title = strip((typeof parsed.fields.title === 'string' && parsed.fields.title) || (heading ? heading[1] : '') || words) || id;
    const names = { [`${kind.toUpperCase()}_ID`]: id, NAME: id.replace(/^P_/, ''), TITLE: title, RESEARCHER: researcher, LEAD: researcher, LEAD_AUTHOR: researcher,
      SAMPLE_TYPE: kind === 'sample' ? SAMPLE_LETTERS[ID_PATTERN.sample.exec(id)[2]] : '' };
    const template = await templateText(store, kind);
    const values = Object.fromEntries([...template.matchAll(/\{\{([A-Z_]+)\}\}/g)].map((m) => [m[1], names[m[1]] || '']));
    const blank = renderTemplateText(template, values);
    if (headed) {
      /* the lines that are there stay as they are; the ones a record needs are added */
      const wanted = parseFrontMatter(blank).fields;
      for (const [k, v] of Object.entries(wanted)) if (!(k in parsed.fields)) text = setHeaderField(text, k, v, path);
      text = setHeaderField(setHeaderField(text, 'type', kind, path), ID_FIELD[kind], id, path);
    } else {
      const header = blank.slice(0, blank.indexOf('\n---\n') + 5);
      text = `${header}\n${/^# /m.test(text) ? '' : `# ${title}\n\n`}${text}`;
    }
    const has = sections(splitFrontMatter(text).body);
    text = text.replace(/\s+$/, '') + '\n';
    for (const [name, held] of sections(splitFrontMatter(blank).body)) if (!has.has(name)) text += `\n## ${name}\n${held ? `\n${held}\n` : ''}`;
    /* a note in a copied folder is still named with the old ID */
    const to = FOLDER_KINDS[kind] ? `${folder}/1-notes/${id}.md` : path;
    if (to !== path) {
      if (await exists(store, to)) throw new ElnError(`${to} is there already. Keep one of the two notes`, 'exists');
      if (there) await moveFile(store, path, to);
    }
    await writeText(store, to, text);
    await writeIndex(store, await loadVault(store));
    return { id, path: to, folder: folder || dirname(to) };
  });
}
