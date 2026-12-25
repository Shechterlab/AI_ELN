/* Where the notebook is and who is using it, for the Node entry points.
   Order: command-line flag, environment (AI_ELN_ROOT, AI_ELN_INITIALS, AI_ELN_RESEARCHER),
   ~/.ai_eln.json (the file `python3 scripts/eln.py init` writes), then the folder this repository is in.
   A folder of protocols kept as plain files: AI_ELN_PROTOCOLS, then "protocols" in the same file.
   A folder of paper PDFs: AI_ELN_PAPERS, then "papers".
   labText is this repository's docs/lab.yaml, the layer under a notebook's own lab.yaml. */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { NodeStore } from '../docs/app/store/node.js';
import { SERVICES } from '../docs/app/lib/papers.js';
import { NET } from '../docs/app/lib/datasets.js';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export function parseFlags(argv, valueFlags, boolFlags = []) {
  const opt = {};
  const rest = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (valueFlags.includes(a)) opt[a.slice(2).replaceAll('-', '_')] = argv[++i];
    else if (boolFlags.includes(a)) opt[a.slice(2).replaceAll('-', '_')] = true;
    else rest.push(a);
  }
  return { opt, rest };
}

export function resolveConfig(opt = {}) {
  let saved = {};
  const configFile = process.env.AI_ELN_CONFIG || path.join(os.homedir(), '.ai_eln.json');
  try {
    saved = JSON.parse(fs.readFileSync(configFile, 'utf8').replace(/^\uFEFF/, ''));
  } catch (e) {
    /* no settings file is normal; a damaged one must not send the tools to a different folder */
    if (e.code !== 'ENOENT') throw new Error(`the settings file ${configFile} is damaged (${e.message}). Delete it and run init again`);
  }
  /* --initials on the command line is said for this run; the environment and the settings file are what
     is saved on the computer. A notebook's own notebook.md comes between the two (see person in lib/tools.js). */
  const initials = String(process.env.AI_ELN_INITIALS || saved.initials || '').toUpperCase();
  let labText = null;
  try {
    labText = fs.readFileSync(path.join(REPO, 'docs', 'lab.yaml'), 'utf8').replace(/\r\n?/g, '\n');
  } catch (e) { /* the built-in copy is used */ }
  const root = path.resolve(opt.root || process.env.AI_ELN_ROOT || saved.root || REPO);
  const protocols = process.env.AI_ELN_PROTOCOLS || saved.protocols || '';
  const store = new NodeStore(root);
  if (protocols) store.protocolFolder = new NodeStore(path.resolve(protocols.replace(/^~(?=[/\\]|$)/, os.homedir())));
  const papers = process.env.AI_ELN_PAPERS || saved.papers || '';
  if (papers) store.paperFolder = new NodeStore(path.resolve(papers.replace(/^~(?=[/\\]|$)/, os.homedir())));
  /* for the tests: a stand-in for the two services that papers are looked up in */
  if (process.env.AI_ELN_PAPER_SERVICE) for (const k of Object.keys(SERVICES)) SERVICES[k] = `${process.env.AI_ELN_PAPER_SERVICE}/${k}`;
  if (process.env.AI_ELN_PAPER_SERVICE) NET.through = process.env.AI_ELN_PAPER_SERVICE;
  return {
    labText,
    root,
    store,
    person: { initials, researcher: process.env.AI_ELN_RESEARCHER || saved.researcher || initials },
    explicit: { initials: String(opt.initials || '').toUpperCase(), researcher: opt.researcher || '' },
  };
}
