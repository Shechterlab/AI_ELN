/* The notebook folder as a list of files, for browsers that can show a folder but cannot write in it (Safari, Firefox,
   phones that offer it). The page can read what was chosen; it cannot change anything. Same methods as the other
   stores (store/base.js). A folder without a file in it is not in the list. */

import { ElnError } from '../lib/schema.js';

const readOnly = () => { throw new ElnError('This browser can show a folder but not change it. Use Chrome or Edge on a computer to write.', 'read_only'); };

export class FileListStore {
  /** `files`: a Map of path -> File. */
  constructor(files, label) {
    this.files = files;
    this.label = label;
    this.dirs = new Map([['', new Map()]]);
    for (const path of files.keys()) {
      const parts = path.split('/');
      let at = '';
      parts.forEach((name, i) => {
        const last = i === parts.length - 1;
        this.dirs.get(at).set(name, last ? 'file' : 'dir');
        at = at ? `${at}/${name}` : name;
        if (!last && !this.dirs.has(at)) this.dirs.set(at, new Map());
      });
    }
  }

  /** From the files of <input type="file" webkitdirectory>; the first part of each path is the chosen folder. */
  static fromInput(list) {
    const files = new Map();
    let label = '';
    for (const f of list) {
      const [top, ...rest] = f.webkitRelativePath.split('/');
      label = top;
      if (rest.length) files.set(rest.join('/'), f);
    }
    return new FileListStore(files, label);
  }

  /** One folder of it, as a store of its own. */
  child(name) {
    const inside = [...this.files].filter(([p]) => p.startsWith(`${name}/`)).map(([p, f]) => [p.slice(name.length + 1), f]);
    return new FileListStore(new Map(inside), name);
  }

  async list(dir) {
    const d = this.dirs.get(dir);
    return d ? [...d].map(([name, kind]) => ({ name, kind })) : null;
  }

  async stat(path) {
    const f = this.files.get(path);
    if (f) return { kind: 'file', size: f.size, mtime: f.lastModified };
    return this.dirs.has(path) ? { kind: 'dir', size: 0, mtime: 0 } : null;
  }

  async readBytes(path) {
    const f = this.files.get(path);
    if (!f) throw new Error(`no file at ${path}`);
    return new Uint8Array(await f.arrayBuffer());
  }

  async writeBytes() { readOnly(); }
  async mkdir() { readOnly(); }
  async remove() { readOnly(); }
}
