# Manuscripts

In a notebook, `Manuscripts/` holds one folder per paper. The record is kept
in the lead author's notebook. The paper itself is written in Word or any
other program; the record says what it rests on and keeps what was sent.

Create one with **New manuscript** on the page or
`python3 scripts/eln.py new manuscript --name SNRPB-chromatin --figures JSRf0001,JSRf0003`.
The ID is `M_` plus the short name, and the folder looks like this:

```
Manuscripts/M_SNRPB-chromatin/
  M_SNRPB-chromatin.md   the manuscript note
  1-text/                the text, one file per draft: M_SNRPB-chromatin_draft_20260920.docx
  2-submissions/         one folder per submission: 20270115_eLife/, exactly what was sent
  3-reviews/             decision letters, reviews, responses
```

In the note:

- `figures` in the header lists figure IDs in order. The first is Figure 1.
  `supplementary_figures` does the same for Figure S1 onwards. To renumber,
  reorder the list and run **Number figures** (`eln.py number ID`).
- The **Claims** table has one row per claim: the claim, the figure and
  panel that shows it, and the experiment IDs it rests on.
- **Submissions** gets one line per submission, written by **New
  submission** (`eln.py submit ID --journal NAME`).

**Trace** (`eln.py trace ID`) follows the manuscript to its figures, their
panels, and the experiments, and lists what is not ready.

A co-author's figures and experiments are listed by their IDs and stay in
that person's notebook. Trace reports them as not checked.

This copy of the folder, in the tools folder, is empty unless the tools
folder itself is used as the notebook.
