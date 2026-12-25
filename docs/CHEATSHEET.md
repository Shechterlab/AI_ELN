# AI_ELN cheat sheet

Each experiment has an ID, a folder named with that ID, and one note in that
folder. `Contents.html`, at the top of the notebook, lists them all.
In a shared folder of several notebooks, the `Contents.html` there lists everyone's.

## Start

Chrome or Edge: **shechterlab.github.io/AI_ELN/app** → **Open notebook folder** (the first time: **Start a new notebook**). Safari and Firefox can read a notebook there; to write, double-click **`launchers/Open ELN`**.
Then **New experiment** → title → **Create**.
Write with **Edit**, beside each section. To practise first: **Try the practice notebook** on the page, or **`launchers/Try the Sandbox`**.

## IDs

| | pattern | example |
|---|---|---|
| Experiment | `INITIALS` + `e` + 4 digits | `JSRe0002` |
| Sample | `INITIALS` + letter + 4 digits | `JSRp0001` |
| Protocol | `P_` + Name | `P_WesternBlot` |
| Project | Name | `PRMT5-ChromatinRelease` |
| Figure | `INITIALS` + `f` + 4 digits | `JSRf0001` |
| Manuscript | `M_` + Name | `M_SNRPB-chromatin` |
| Published paper | `L_` + Author + Year | `L_Maron-2022` |

Sample letters: **p** plasmid · **i** oligo · **a** antibody · **c** cell line ·
**m** mouse line · **t** peptide · **r** protein prep · **s** slide · **g** gel

Use three initials (first, middle, last). An ID written in a note is shown
as a link. A number is never used again. An ID with someone else's initials
is a record in that person's notebook.

## The folder

```
Experiments/JSRe0002_short-title/
  1-notes/           JSRe0002.md  (+ JSRe0002_P_Protocol_date.md, copied for you)
  2-data_raw/        instrument output: original names, never edited
  3-code/            JSRe0002_analysis.R
  4-data_processed/  JSRe0002_quantification.csv
  5-figures/         JSRe0002_R_what-it-shows_20260904.png   (R = the results figure)
```

A figure for a paper, a grant or a talk gets its own record, whatever program
it is made in. The note lists which experiment each panel came from.

```
Figures/JSRf0001_short-title/
  1-notes/    JSRf0001.md  (Panels table, legend, versions)
  2-panels/   JSRf0001_a_blot.pdf, one file per panel
  3-source/   JSRf0001_layout.ai  (or .cvx, .pzfx, .pptx, .R, .py)
  4-exports/  JSRf0001_v1_20260915.pdf, one file per version sent out
```

A manuscript gets a record in the lead author's notebook. Its header lists
the figure IDs in order: the first is Figure 1. **Trace** lists what is not
ready. The text is written in Word; drafts go into `1-text/`.

```
Manuscripts/M_short-name/
  M_short-name.md   (figures in order, Claims table, submissions)
  1-text/           M_short-name_draft_20260920.docx
  2-submissions/    20270115_eLife/  (exactly what was sent)
  3-reviews/        20270301_reviews.pdf
```

Each person has one notebook folder. `notebook.md` at its top says whose it
is and remembers the last IDs. **Older folders** makes an experiment
from an older folder and moves it into `2-data_raw/` unchanged.

**By hand.** Name a new folder with the next ID and some words
(`JSRe0013_KCl titration`) and put your files in it. **Check**, on the page,
adds the note. Folders can be renamed after the ID, and sorted into folders
of your own (`Experiments/2026/`).

## Filenames

`ID` `_` `[R|P]` `_` `words-with-hyphens` `_` `[YYYYMMDD]` `.ext`

- Fields separated by `_`, words inside a field by `-`.
- `R` = results summary (the one you show in lab meeting). `P` = protocol as run.
- Everything in `2-data_raw/` keeps its instrument name. Everything else starts with the ID.

## The header (top of every note)

```yaml
status: active            # active | complete | paused | abandoned
project: [PRMT5-ChromatinRelease]
protocols: [P_WesternBlot]
samples: [JSRp0001, JSRa0003]
tags: [meeting]           # flag for the next lab meeting
date_completed: 2026-09-12
```

One `key: value` per line. Lists in `[square, brackets]`. Dates `YYYY-MM-DD`.

## Sections, in this order

Objective · Experimental design · Methods · Deviations from protocol ·
Results · Interpretation · Decision · Follow-up experiments

## Buttons on the page

**New experiment** · **New sample** · **New protocol** · **New project** · **New figure** · **New manuscript** ·
**Check** · **Meeting brief** · **Export** (one file, or a folder of plain files) · **Older folders** · **All files** ·
in **Protocols**: **Use that folder** (protocols kept in Word or PDF), **Make a record** (from a Word or text file) ·
on a note: **Edit** (beside each section) · **Add files** · **Get a public dataset** · **Plot** (beside a CSV file) · **Add a panel** and **Check size for a journal** (on a figure) · **Repeat this experiment** · **Print / save as PDF** · **Mark complete** · **Check files for changes**

The launcher page does not have Older folders, Add files, public datasets, Plot, Check size, Repeat, Print,
or the folder export. The first and the last are also commands (`adopt`, `export`). From a terminal: `python3 scripts/eln.py new experiment
--title "..."`, `validate`, `find`, `report`, `export`, `adopt`, `complete`,
`verify`, `index`, `init`; `python3 scripts/eln_web.py` for the launcher page.

## When you finish

Write Results and Interpretation. If the raw data is kept outside the
notebook, say where in `raw_data_path`. Then click **Mark complete** on the note's page. It sets the status
and date and writes `{ID}_snapshot_{date}.html` (prints to PDF) and
`{ID}_MANIFEST.sha256` (for each file, a number computed from its content;
**Check files for changes** uses them).

## With AI

Codex / Claude Code / Cowork: open it in the tools folder, which has the
rules. It works on the notebook named with `eln.py init --root`.
ChatGPT: **Export**, paste, ask. Every claim it makes should cite an ID.

Example questions: *do the numbers in JSRe0007's Results match its data file?* ·
*write that Results sentence in the standard format with effect size* ·
*check my `_R_` figure against the figure checklist* ·
*what would falsify this Interpretation?* Full list: `docs/ai-agents.md`.

## Leaving, or sending to another ELN

The notebook is plain files; to take all of it, copy the folder. **Export →
Save as a folder of plain files** copies part of it, with a README and an
index. **Export → For another electronic notebook** makes a `.eln` archive: a
ZIP file in a standard format that eLabFTW, RSpace, Kadi4Mat, PASTA,
SampleDB, OpenSemanticLab, and SciLog import.
