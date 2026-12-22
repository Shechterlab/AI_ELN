---
type: notebook
owner: Alex Example
initials: ALX
last_ids: [ALXa0003, ALXc0002, ALXe0006, ALXf0001, ALXi0001]
---

# Lab notebook

This folder is the whole notebook, and every file in it opens in an ordinary
program. `Contents.html` lists what is here, with links.

| Folder | What is in it |
|---|---|
| `Experiments/` | one folder for each experiment |
| `Samples/` | one note for each plasmid, antibody, cell line and so on |
| `Protocols/` | the current version of each protocol |
| `Projects/` | what each project asks and what it has shown |
| `Figures/` | figures for papers, grants and talks |
| `Manuscripts/` | the text, submissions and reviews of each paper |
| `Papers/` | published papers |
| `Inventory/` | the lists in `Contents.html` as tables for Excel |

## Inside an experiment

- `1-notes/`: the note is named with the ID, such as `ALXe0001.md`. A file with
  `_P_` in its name is the protocol that was followed, in the version of that date.
- `2-data_raw/`: files as the instrument wrote them. Do not rename or change them.
- `3-code/`: scripts.
- `4-data_processed/`: tables and images made from the raw data.
- `5-figures/`: figures. A file with `_R_` in its name shows the result.

A completed experiment also has a copy of the note for printing (`_snapshot_`)
and a list of file checksums that shows later changes (`_MANIFEST.sha256`).

## IDs

`ALXe0001` is the owner's initials, a letter for the kind of record, and a
number: e experiment, f figure, p plasmid, i oligo, a antibody, c cell line,
m mouse line, t peptide, r protein, s slide, g gel. An ID written in a note
refers to that record. Numbers are not used twice.

## Adding a record by hand

Copy the folder or note of an earlier record. Put the next number in its name,
in the name of the note inside, and in the `_id` line at the top of the note.
Then replace the text. Dates are written YYYY-MM-DD. The status of an experiment
is active, complete, paused or abandoned.

https://shechterlab.github.io/AI_ELN/app/ does this for you in Chrome or Edge,
and opens this folder at any time.

`last_ids`, at the top, holds the last number given out for each kind of record.
Do not lower it.
