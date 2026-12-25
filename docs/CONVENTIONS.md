# Conventions: IDs, folders, filenames, metadata

The `eln.py` tool, the templates, Check, and the instructions for AI tools
follow this page. Where a tool disagrees with it, the tool is wrong.

## 0. Summary

1. **One folder per experiment**, five fixed subfolders, same shape every time.
2. **One Markdown note** per experiment, protocol, sample, project, figure,
   and manuscript, with a small YAML header on top.
3. **IDs are never reused.** The tool gives the next one.
4. **Filenames start with the ID they belong to.** Raw instrument output is
   never renamed.
5. **The YAML header is flat**: only `key: value` and `key: [a, b]`.
6. **The folder can be read without any of these tools.** `Contents.html`
   lists everything in it and `notebook.md` says what each folder is for.

## 1. Identifiers

| Thing | Pattern | Example | Who assigns it |
|---|---|---|---|
| Experiment | `{INITIALS}e{NNNN}` | `JSRe0002` | `eln.py new experiment` |
| Sample | `{INITIALS}{letter}{NNNN}` | `JSRp0001` | `eln.py new sample` |
| Protocol | `P_{Name}` | `P_WesternBlot` | `eln.py new protocol` |
| Project | `{Name}` | `PRMT5-ChromatinRelease` | `eln.py new project` |
| Figure | `{INITIALS}f{NNNN}` | `JSRf0001` | `eln.py new figure` |
| Manuscript | `M_{Name}` | `M_SNRPB-chromatin` | `eln.py new manuscript` |
| Published paper | `L_{Author}-{Year}` | `L_Maron-2022` | **Add a paper** on the page, or the `add_paper` tool |

- **`INITIALS`**: uppercase letters, one set per researcher (`JSR`, `DSL`).
  Use three: first, middle, and last initial. Two to four are accepted, but
  two-letter initials are more likely to be the same as someone else's, and
  the tools say so when you set them. Because your IDs start with your
  initials, nobody else's IDs can match yours, and no shared counter is
  needed.
- **An ID with someone else's initials** refers to a record in that person's
  notebook (`samples: [ALXc0001]` in a note of `JOR`). Check cannot see that
  record and does not report it as missing. It does report a missing record
  whose initials are the notebook's own. A mistyped set of initials therefore
  goes unnoticed; read them once when you write them.
- **`NNNN`**: four digits with leading zeros, counted separately for each
  researcher and each kind of record. `JSRe0002` and `JSRp0002` have nothing
  to do with each other. A number is never used again, even if the
  experiment is abandoned.
- **`e`** marks an experiment. For a sample, the letter says what kind:

  | letter | `sample_type` | letter | `sample_type` |
  |---|---|---|---|
  | `p` | plasmid | `m` | mouse-line |
  | `i` | oligo (primer, gRNA, RNA) | `t` | peptide |
  | `a` | antibody | `r` | protein-prep |
  | `c` | cell-line | `s` | slide |
  | `g` | gel / blot | | |

  A gel gets a sample ID because it is a physical thing that is kept, and
  several experiments can refer to the same gel.

- **Protocol names** are written as words run together with a capital at the
  start of each (`WesternBlot`), or joined with hyphens
  (`Cellular-Fractionation`). Letters, digits, and hyphens only. Every
  protocol ID starts with `P_`, so a search for `P_` finds them all. There
  is **one file per protocol**, edited in place. When the procedure changes,
  the `version` date in its header is changed too (see §4).
- **Paper IDs** start with `L_` (literature): the first author's last name
  and the year. A second paper of that name and year is `L_Maron-2022b`.
- **Project IDs** are a short name: letters, digits, hyphens; starts with a
  letter.

To refer to a record, write its ID (`JSRe0002`, `P_WesternBlot`, `DSLp0003`)
in the header field for it, or in the text. Nothing else is needed: no link
syntax and no path. Check looks up every ID written in a header field and
reports any that match no record.

## 2. Folders

```
<root>/
├── Experiments/
│   └── {EXPERIMENT_ID}_{slug}/
│       ├── 1-notes/            {EXPERIMENT_ID}.md lives here, plus protocol snapshots
│       ├── 2-data_raw/         instrument output, untouched (or a pointer to where it is)
│       ├── 3-code/             analysis scripts and notebooks
│       ├── 4-data_processed/   anything derived from raw by a script or by hand
│       └── 5-figures/          exported panels; the results summary lives here
├── Protocols/    P_{Name}.md
├── Papers/       L_{Author}-{Year}.md, full-text/, and PDFs under any name
├── Samples/      {SAMPLE_ID}_{slug}.md
├── Projects/     {PROJECT_ID}.md
├── Figures/
│   └── {FIGURE_ID}_{slug}/
│       ├── 1-notes/            {FIGURE_ID}.md lives here
│       ├── 2-panels/           one file per panel, as it goes into the figure
│       ├── 3-source/           the file the figure is laid out in, whatever the program
│       └── 4-exports/          the finished figure, one file per version sent out
├── Manuscripts/
│   └── {MANUSCRIPT_ID}/
│       ├── {MANUSCRIPT_ID}.md  the manuscript note, at the top of its folder
│       ├── 1-text/             the text, in Word or any other program, one file per draft
│       ├── 2-submissions/      one folder per submission: {YYYYMMDD}_{journal}/
│       └── 3-reviews/          decision letters, reviews, responses
├── Inventory/    experiments.csv, samples.csv, protocols.csv, projects.csv, figures.csv, manuscripts.csv, papers.csv  (generated)
├── Exports/      folders written by Export: copies, safe to delete
├── Contents.html every record, with what it showed and links to its folder and note  (generated)
├── notebook.md   whose notebook this is, what each folder is for, and the last IDs given out
├── AGENTS.md     optional: the rules in short, for an AI agent that works in this folder
└── lab.yaml      optional: lab name and house style for printouts
```

- The **slug** is the title with accents removed (`Résumé` becomes
  `Resume`) and anything that still isn't a letter or digit turned into
  `-`, trimmed to 60 characters. Case is kept so gene names stay
  readable (`SNRPB-chromatin-retention`). The tool makes the slug, and you may
  change it: only the ID at the start of the name is read. Words with spaces
  are accepted there.
- **Folders of your own.** Experiments and figures can be sorted into folders
  inside `Experiments/` and `Figures/`, such as `Experiments/2026/` or
  `Experiments/Splicing/`. They are found at any depth.
- **Made by hand.** A folder named with the next ID is an experiment as soon as
  it has a note. **Check** on the page lists the ones without a note and adds
  it. It does the same for a note whose header is missing or damaged, and for
  a copied folder that was given a new number while its note still has the old
  one. Your text is kept as it is.
- Do not rename the five subfolders: files are found by them. One that is
  empty may be missing.
- `<root>` is the notebook folder: one per person, kept wherever that
  person keeps their work (Dropbox, OneDrive, a lab share, a drive). The browser page
  works on the folder you open; the Python tools work on the folder named
  with `eln.py init --root`, or on the folder the tools sit in if none is
  named. Other folders may sit in `<root>` next to these, and the tools
  leave them alone. A folder inside `Experiments/` that has no ID in its name
  and holds no experiments is reported by Check, with the choice to make it
  an experiment.
- `Contents.html` and the tables in `Inventory/` are made from the notes each
  time a record is saved. Do not edit them; edit the note. After a change made in another
  program, open the page or run `eln.py index`. The meeting
  brief and single-file exports are saved in `Inventory/` too.

### notebook.md and lab.yaml

`notebook.md` is a short note at the top of the notebook folder. Its header
says whose notebook it is and remembers the last ID given out for each kind
of record:

```yaml
---
type: notebook
owner: Jacob Roth
initials: JSR
last_ids: [JSRa0003, JSRe0012, JSRp0004]
---
```

The tool writes it. The next ID is one more than the higher of the number
here and what is in the folders, so a number is not given out again when a
folder is deleted or has not synced yet. You may correct `owner` and
`initials`, and write anything you like below the header. Do not lower a
number in `last_ids`. Keep the header in the form shown: one `key: value`
per line and the list in square brackets. If the header cannot be read, the
tools leave the file alone and Check says what is wrong with it. If the file
is deleted, the next record makes it again from the IDs the folders show.

**Whose initials a new record gets.** The `initials` in `notebook.md`. A
notebook belongs to one person, and every record made in it gets that
person's initials, whoever is at the keyboard and whatever is saved on the
computer; other initials are refused. In a notebook that names nobody yet,
the first record makes its maker the owner. Check warns about a record
whose initials are not the owner's.

**What counts as a notebook.** A folder with a `notebook.md` or an
`Experiments/` folder. A folder that holds several notebooks (one per
person, side by side) is not itself one, and the tools refuse to make
records in it. They also refuse a folder that already holds other things
and is not a notebook; setting one up there is done on purpose, with
`eln.py init --root` or **Start a new notebook** on the page.

**The list for a shared folder.** A folder of notebooks can have a
`Contents.html` of its own, with everyone's records in it. The page makes it
when a folder with two or more notebooks is opened for writing, and
`eln.py index --root` with the shared folder makes it too. Once it is there,
each save in one of the notebooks updates it. It is put together from the
`Contents.html` of each notebook, and it can be deleted at any time. A
`Contents.html` in the shared folder that these tools did not make is left
alone.

**One record at a time.** While a record is being created the tools hold a
lock: an empty folder named `.eln-lock` at the top of the notebook, there
for a moment. Two programs working in the same notebook at once (two
windows, a person and an AI tool) therefore cannot give out the same ID. If
a crash leaves it behind it is taken over after a minute; it can also be
deleted by hand.

### Adopted folders

An older folder becomes a record with **Older folders** on the page (`eln.py adopt`). The
experiment gets the next ID and the tag `adopted`. The old folder is moved,
whole and unchanged, to `2-data_raw/{old folder name}/`.
`1-notes/{ID}_adopted-files.csv` lists every file with its size and the time
it was last modified before the move (in UTC). The title and `date_started`
are read from the folder name where it holds a date (`2019-03-04_PRMT5
western`), otherwise from the oldest file date; `date_completed` is the
newest file date. Links inside the folder are moved as links and never
followed. A folder that is itself a link, is named `README.md`, or has a
line break in its name is refused: rename it or adopt the real folder.
Results and Interpretation say "Not written" until someone writes them.

`lab.yaml` (optional, at the top of the notebook folder) holds the lab's
name, institution, and house style in the same flat `key: value` form. It
overrides `docs/lab.yaml` from the tools for this notebook's snapshots,
printouts, and exports.

## 3. Filenames

Every file that belongs to an experiment starts with that experiment's ID.
The full grammar:

```
{EXPERIMENT_ID}[_{KIND}]_{description}[_{YYYYMMDD}].{ext}
```

- Fields are separated by `_`. Words *inside* a field are joined with `-`.
- `{KIND}` is optional and is one uppercase letter:
  - **`R`**: the result summary, the one figure or document you would show
    in lab meeting. A search for `JSRe0002_R` finds it.
  - **`P`**: a copy of a protocol as it was run. The tool writes these when
    an experiment is created with a protocol.
- `{YYYYMMDD}` is optional. Use it when a file is made again later.
- Every other file (Illustrator, Prism, notebooks, tables) is
  `{EXPERIMENT_ID}_{description}.{ext}`. The extension says what kind of
  file it is.

Examples:

```
JSRe0002_R_fractionation-KCl-titration_20230204.png
JSRe0002_P_CellularFractionation_20220119.md
JSRe0002_quantification.csv
JSRe0002_analysis.R
JSRe0002_figure-1.ai
JSRe0002_snapshot_20230210.html      written by the tool at completion: the note as one printable file
JSRe0002_MANIFEST.sha256             written by the tool at completion: every file's checksum
```

**The one exception: `2-data_raw/`.** Instrument output keeps the name the
instrument gave it. A renamed raw file can no longer be matched to the
instrument's own records, and that cannot be undone later. If the raw data is too big to live here (microscopy, sequencing,
mass spec), it stays on institutional storage and the note's
`raw_data_path` points at it; a short `README.md` in `2-data_raw/` saying
where it went is welcome.

**Public data** (**Get a public dataset**, or the `get_dataset` tool) goes
into `2-data_raw/{accession}/`, with the file names the archive uses.
`1-notes/{ID}_{accession}-source.md` lists each file with its size, MD5, the
day it was downloaded and its address. A file is kept only when its size and
checksum are those the archive gives, where the archive gives them (PRIDE's
sizes are not used: some are of the unpacked file). A file that is there
already is never replaced.

`README.md` and dotfiles are exempt from the naming rule everywhere.

**What the manifest covers.** Every file in the experiment folder, hidden
files included (`.RData` is data). Left out: what the operating system and
Office leave around (`.DS_Store`, `._*`, `Thumbs.db`, `desktop.ini`, `~$*`,
`__pycache__`, `*.crswap`, `.*.tmp`), and links. A link is never followed, in
a manifest, a snapshot, or an export, so a file outside the notebook cannot
end up in one by accident, and a link that points outside the notebook is
not read as a record.

**What the manifest proves.** That the files match the manifest. Anyone who
can change a file can also write a new manifest, so it shows accidental
changes and honest edits, not tampering. For proof that outlasts that, keep
a copy of the manifest somewhere the notebook's owner cannot change (a
backup, an export sent to someone). Only experiments have a manifest: a
finished figure and the files of a submission have no checksums.

## 4. The YAML header (front matter)

Every note starts with a header between two `---` lines. It uses a small,
**flat** part of the YAML format, so that it can be read by `grep`, by a
short function in R or Python, by any YAML library, and by an AI model that
has never seen the file before:

```yaml
---
key: value                 # a plain scalar
another_key: [a, b, c]     # a flat list, comma-separated, in square brackets
empty_key:                 # empty is fine
---
```

Rules:

- One `key: value` per line. Keys are `snake_case`.
- Lists are always the inline `[a, b]` form. Never the `- item` block form.
- No nesting, no values that run over several lines, no anchors. Anything
  that needs those belongs in the body of the note.
- Dates are `YYYY-MM-DD`. Booleans are `true` / `false`.
- A `# comment` after a value is allowed (the templates use them as hints).
- Quotes are only needed if a value contains `:` or `#` or starts with `[`.

### 4.1 Experiment

| field | required | type / allowed values |
|---|---|---|
| `type` | yes | `experiment` |
| `experiment_id` | yes | matches the folder |
| `title` | yes | specific enough to identify it out of context |
| `researcher` | yes | full name |
| `project` | should | list of project IDs |
| `date_started` | yes | date |
| `date_completed` | when complete | date |
| `status` | yes | `active` · `complete` · `paused` · `abandoned` |
| `experiment_type` | no | list; any words, see the suggestions below |
| `protocols` | should | list of protocol IDs |
| `samples` | no | list of sample IDs |
| `notebook_reference` | no | physical notebook page, e.g. `NB02-153` |
| `raw_data_path` | no | where the raw data is, when it is not in `2-data_raw/` |
| `related_experiments` | no | list of experiment IDs |
| `tags` | no | list. `meeting` = flag for the next lab meeting |

"Should" means Check warns if it is empty; it is required by the SOP
by the time the experiment is complete, but you don't have to know it on
day one.

Suggested `experiment_type` vocabulary (free text, but sticking to a
shared list makes filtering work): `WesternBlot`, `Fractionation`,
`IP`, `IF`, `qPCR`, `RNAseq`, `ChIPseq`, `MassSpec`, `Cloning`,
`CellCulture`, `MouseWork`, `Microscopy`, `Purification`, `Kinetics`.

Body sections, in this order, always present even if a section only says
"None" (keeping them makes notes comparable across the lab):
**Objective · Experimental design · Methods · Deviations from protocol ·
Results · Interpretation · Decision · Follow-up experiments.**
Sections of your own may be added. If two sections have the same heading,
both are shown, and the page asks which one is meant before it replaces text.

In *Interpretation*, mark what is tentative as such ("Preliminary:",
"n = 1", "suggests"). AI tools are told to keep those hedges.

A per-type template may add prompts to the body: if
`templates/experiment.{Type}.md` exists for the first `experiment_type`
given, it is used instead of `templates/experiment.md`. It must keep the
same header keys and section titles; only the hints change.
`templates/experiment.WesternBlot.md` is the example to copy.

### 4.2 Protocol

| field | required | type / allowed values |
|---|---|---|
| `type` | yes | `protocol` |
| `protocol_id` | yes | `P_{Name}`, matches the filename |
| `title` | yes | |
| `version` | yes | date of the last procedural change |
| `status` | yes | `current` · `archived` |
| `supersedes` | no | ID of an older protocol this one replaces |
| `references` | no | list (DOIs, URLs, paper IDs) |
| `tags` | no | list |

One file per protocol, edited in place. When you change the *procedure*,
change `version` to the date and add a line to the **Change log** section.
When an experiment uses a protocol, the tool copies the current file into
the experiment's `1-notes/` as `{EXPERIMENT_ID}_P_{Name}_{YYYYMMDD}.md`.
That copy is the record of what was followed. Deviations on the day go in
the experiment note, not in the protocol file.

**Protocols kept as plain files.** A protocol does not have to be a record.
A Word, PDF, text, spreadsheet or slide file in `Protocols/`, or in one
other folder set on the computer (`eln.py init --protocols FOLDER`, or **Use
that folder** on the page), can be named in an experiment. Its ID is made
from the file name: `Western blot v3.docx` is `P_Western-blot-v3`. Files
with the same name in two formats are one protocol. When two subfolders
hold the same name, the subfolder goes in front (`P_Mice-Freezing`). The
experiment gets a copy, `{EXPERIMENT_ID}_P_{Name}_{YYYYMMDD}.docx`, dated
the day it was copied, and the ID in the experiment's header then stands for
that copy. The folder is read and never changed. **Make a record** (the
`convert_protocol` tool) turns a Word, .txt or .md file into a record with
the same ID, and names the file in its Change log. **Make records of all**
does it for every such file without a record, and lists the ones to look at. A record with the same ID
is used first, then a file in `Protocols/`, then the other folder.

Body sections: **Purpose · Materials · Procedure · Known failure modes /
troubleshooting · Change log.**

### 4.3 Sample

| field | required | type / allowed values |
|---|---|---|
| `type` | yes | `sample` |
| `sample_id` | yes | `{INITIALS}{t}{NNNN}`, matches the filename; letter matches `sample_type` |
| `sample_type` | yes | one of the types in §1 |
| `title` | yes | |
| `source` | should | vendor, in-house (which experiment?), gift from whom |
| `date_created` | yes | date |
| `storage_location` | should | freezer / box / position |
| `status` | yes | `active` · `depleted` · `retired` |
| `tags` | no | list |

Which experiments used a sample is not written in the sample note. It is
worked out from the experiment notes each time: see `Inventory/samples.csv`
or `eln.py find --sample ID`. So it is always current.

Body sections: **Description · Provenance · Validation · Notes.**

### 4.4 Project

| field | required | type / allowed values |
|---|---|---|
| `type` | yes | `project` |
| `project_id` | yes | matches the filename |
| `title` | yes | |
| `lead` | yes | |
| `contributors` | no | list |
| `status` | yes | `active` · `complete` · `paused` |
| `date_started` | yes | date |
| `grants` | no | list |
| `publications` | no | list |
| `tags` | no | list |

Body sections: **Aim / hypothesis · Current state** (with *Supported
conclusions*, *Open questions / conflicting observations*, *Experiments
needing replication*; every conclusion cites experiment IDs) **·
Experiments · Reagents in use · Figures · Related protocols.**

### 4.5 Figure

A figure record is for an assembled figure that goes out: into a paper, a
grant, a talk, a thesis. It draws on one or more experiments and says which
experiment each panel came from. The result figure of a single experiment is
not a figure record; it stays in that experiment's `5-figures/`. A chart made
with **Plot** is an SVG whose description holds the path and SHA-256 of the
data file and the settings it was drawn with.

The record does not depend on the program the figure is made in. Panels can
come from R, Python, Prism, or an instrument's own software, and the layout
can be an Illustrator, CanvasX, PowerPoint, or Inkscape file, or a script.
The record holds the files and says where each one came from.

| field | required | type / allowed values |
|---|---|---|
| `type` | yes | `figure` |
| `figure_id` | yes | matches the folder name |
| `title` | yes | |
| `researcher` | yes | |
| `project` | no | list of project IDs |
| `experiments` | should | list of experiment IDs the panels come from |
| `label` | no | what it is called where it is used: `Figure 2`, `Fig. S3` |
| `target` | no | where it is going: a journal, a grant, a talk |
| `tools` | no | list: `R`, `Prism`, `Illustrator`, ... |
| `width_mm`, `height_mm` | no | the finished size |
| `date_started` | yes | date |
| `date_final` | when final | date |
| `status` | yes | `draft` · `final` · `published` · `retired` |
| `tags` | no | list |

The ID does not change. The `label` does, whenever figures are renumbered,
so refer to a figure by its ID in notes and by its label in the manuscript.

Body sections: **Purpose · Panels · Legend · Size and format · Versions ·
Files.** *Panels* is a table with one row per panel:

```
| Panel | Shows | From | Data | Made with | File |
|---|---|---|---|---|---|
| a | SNRPB in each fraction, DMSO vs PRMT5i | JSRe0002 | 2-data_raw (replicate 1 scan) | Image Studio export | `JSRf0001_a_blot.png` |
| b | chromatin-bound fraction, n = 3 | JSRe0002 | `4-data_processed/JSRe0002_quantification.csv` | `3-code/JSRe0002_plot.R` | `JSRf0001_b_quantification.pdf` |
```

*From* is the experiment ID. *Data* is the file that was plotted and *Made
with* is the script or program that drew it, both as paths inside that
experiment. *File* is the panel as it sits in `2-panels/`; it can name
several files separated by commas, or one in another subfolder
(`3-source/JSRf0001_layout.ai`). A row has all six cells, empty where there
is nothing to say. A panel file is a copy; the original stays in its
experiment. Every file in a figure folder
starts with the figure ID. In `4-exports/` keep one file per version that
was sent to anyone (`JSRf0001_v2_20260930.pdf`), do not overwrite an old
one, and add a line under *Versions* saying who got it and what changed.

**Check size for a journal** (the `check_figure` tool) measures the newest
version in `4-exports/` and every panel. The limits are in
`docs/app/lib/journals.js`, each with the publisher's page it was taken from
and the day it was looked up; correct or add a journal there. A limit that
the page does not state is left out and not judged. An SVG without a unit in
its width is read at 96 to the inch, one from Illustrator at 72.

### 4.6 Manuscript

A manuscript record is kept in one notebook, the lead author's. It does not
hold the science; it points at it. `figures` lists figure IDs in order, each
figure's Panels table names experiments, and so every claim can be followed
back to an experiment and its raw data. Figures and experiments of
co-authors are listed by their IDs and stay in their owners' notebooks.

The text of the paper is written in Word, Google Docs, or anything else.
Keep a copy of each draft that goes to anyone in `1-text/`.

| field | required | type / allowed values |
|---|---|---|
| `type` | yes | `manuscript` |
| `manuscript_id` | yes | `M_{Name}`; matches the folder name |
| `title` | yes | the working title; change it freely |
| `lead_author` | yes | |
| `authors` | no | list |
| `corresponding` | no | |
| `project` | no | list of project IDs |
| `figures` | no | list of figure IDs **in order**: the first is Figure 1 |
| `supplementary_figures` | no | list of figure IDs in order: the first is Figure S1 |
| `journal` | no | |
| `status` | yes | `outline` · `draft` · `submitted` · `in-revision` · `accepted` · `published` · `abandoned` |
| `date_started` | yes | date |
| `date_submitted`, `date_accepted` | no | date |
| `doi`, `preprint` | no | |
| `tags` | no | list |

Body sections: **Summary · Claims · Submissions · Data and code
availability · Files.** *Claims* is a table with one row per claim:

```
| Claim | Figure and panel | Experiments |
|---|---|---|
| PRMT5 inhibition raises the chromatin-bound fraction of SNRPB | JSRf0001 a, c | JSRe0002 |
```

Three things the tool does with a manuscript:

- **Number figures** (`eln.py number M_X`) writes `Figure 1`, `Figure 2`,
  `Figure S1` into the `label` of each figure note, following the order of
  the lists. To renumber, reorder the list and run it again. Reported and
  left alone: a figure in a co-author's notebook (its owner changes the
  label there), a figure listed a second time, and a label written by hand
  such as `Graphical abstract`. A figure listed in two manuscripts gets the
  label of the one numbered last.
- **New submission** (`eln.py submit M_X --journal J`) makes
  `2-submissions/{YYYYMMDD}_{journal}/` and adds a line under *Submissions*.
  `journal` and `date_submitted` are filled when they are empty, so the
  header keeps the first submission; `status` becomes `submitted` when it
  was `outline` or `draft`. Put into that folder exactly the files that were
  sent, under the names they were sent with, and do not change them
  afterwards. When the decision comes, write it on that line and put the
  letters in `3-reviews/`.
- **Trace** (`eln.py trace M_X`) lists each figure in order, its panels and
  the experiments behind them, the claims, and what is not ready: a figure
  that is not final, a panel with no file or no experiment, an experiment
  that is not complete or whose files changed since its manifest was
  written, everything Check reports about the manuscript and its figures,
  and records in a co-author's notebook that could not be checked from
  here (run Trace or Check in that notebook for those). It reads the
  records. It does not say whether an experiment was repeated or whether
  the statistics are right.

**A paper that is out already.** Give its DOI (**New manuscript > It is
published already**, or `create_manuscript` with `doi`). Title, authors,
journal, dates and summary come from the publisher's record. When the paper
is open access, its text goes into `1-text/` and its legends into a *Figure
legends* section. The record gets the tag `adopted`, and Check then does not
ask for the submission and the figures it does not have.

### 4.7 Published paper

A paper you read, cite, or take a method from. It has no status.

| field | required | type / allowed values |
|---|---|---|
| `type` | yes | `paper` |
| `paper_id` | yes | `L_{Author}-{Year}`, matches the filename |
| `title` | yes | |
| `authors` | should | list, as in PubMed: `Maron MI` |
| `journal`, `year` | no | |
| `doi`, `pmid`, `pmcid` | no | |
| `license` | no | as given by Europe PMC, e.g. `CC BY` |
| `file` | no | its PDF, in `Papers/` or in the papers folder |
| `date_added` | yes | date |
| `tags` | no | list |

Body sections: **Abstract · Notes.** The tools fill in everything but
*Notes*, from [Europe PMC](https://europepmc.org/RestfulWebService) or, when
it is not there, [Crossref](https://www.crossref.org/documentation/retrieve-metadata/rest-api/).
Only the DOI or PubMed ID is sent. The full text of an open-access paper is
saved as Markdown in `Papers/full-text/{ID}_full-text.md`; it is a copy, so
write in the note and not there. A retraction, or the published version of a
preprint, is written into the note when the paper is added; it is not looked
up again later.

Cite a paper by writing its ID in any note. Its page lists where it is
cited. A part of its methods can be made into a protocol (**Make a protocol
from its methods**): *Procedure* then holds the paper's own words, and
`references` names the paper.

PDFs can stay in one other folder (**Use that folder**, or `eln.py init
--papers FOLDER`). They are read and never changed.

## 5. Dates and statuses

- Dates in headers: `YYYY-MM-DD`. Dates in filenames: `YYYYMMDD`, which
  sorts in date order.
- Keep `status` up to date; it is the one field that needs it. An experiment
  is `complete` when Results and Interpretation are written and its raw data is
  in `2-data_raw/` or on backed-up storage named in `raw_data_path`. Set it with **Mark
  complete** on the page or `eln.py complete ID`: that refuses if Results
  or Interpretation is empty, warns if `raw_data_path` cannot be found (it
  cannot check that the place is backed up; that is yours to know), sets
  `status` and `date_completed`, and writes two standard
  files next to the note, a self-contained HTML snapshot and a
  `sha256sum`-format manifest, so the state of the folder at completion is
  recorded and later changes are detectable (`eln.py verify`). Nothing is
  locked. Completing an experiment again writes a new manifest and a new
  snapshot dated that day, keeps the snapshot written at completion and the
  original `date_completed`, and reports which files changed since the last
  manifest. A snapshot saved later is not counted as a change. `paused` and `abandoned` both need one
  sentence in the note saying why.

## 6. What Check reports

**Check** (`eln.py validate`) reads every note and folder in the notebook
and lists what it finds. An error makes the command fail. A warning is
advice, unless you pass `--strict`.

**Errors**, which have to be fixed:

- An experiment folder with no `1-notes/{ID}.md`, or whose note has a
  different `experiment_id`.
- The same two for a figure folder under `Figures/`. A folder there or in
  `Manuscripts/` whose name is not an ID is a warning, not an error: older
  work may already sit in folders with those names.
- A manuscript folder with no `{ID}.md` in it.
- A header that doesn't parse, a missing required field, a `status` or
  `sample_type` outside the allowed set, a date that isn't `YYYY-MM-DD`.
- A protocol / sample / project whose filename doesn't match its ID, or a
  sample whose type letter doesn't match its `sample_type`.
- The same ID appearing twice anywhere. (A copy that a sync service made of
  a note is reported this way too, with a warning that says what to do; see
  "Sync" in the getting-started guide.)

**Warnings**, which are worth fixing soon:

- An ID in `project`, `protocols`, `samples`, `related_experiments`,
  `supersedes`, a figure's `experiments`, or a manuscript's `figures` that
  matches no record (an experiment or sample ID with
  someone else's initials is not reported; see §1).
- Something wrong with `notebook.md` (see §2), or a record whose initials
  are not the notebook owner's.
- `project` or `protocols` still empty (not reported on a record adopted from
  an older folder).
- A file in `1-notes/`, `3-code/`, `4-data_processed/`, or `5-figures/`
  that doesn't start with the experiment ID.
- An experiment marked `complete` with an empty Results or Interpretation
  section, or no `date_completed`.
- In a figure: a file that doesn't start with the figure ID; an experiment
  named in the Panels table but not in `experiments`; a Panels row without
  six cells; something written like an experiment ID that is not one
  (`jsre0002`); a panel file named in the table that is not there; `final`
  or `published` with no `date_final` or nothing in `4-exports/`.
- In a manuscript: a figure listed twice; a figure whose `label` disagrees
  with its place in the list; a Claims row without three cells; a claim
  that names a figure not in the lists, or an experiment none of its
  figures has a panel from; a draft in `1-text/` not named with the
  manuscript ID; `submitted` or later with no `date_submitted` or nothing
  in `2-submissions/`; `accepted` with no `date_accepted`; `published` with
  no `doi`.
- A required body section missing, or a header key that isn't in the
  template (usually a typo).

Run it before lab meeting, before archiving anything, and before giving a
folder to someone else.
