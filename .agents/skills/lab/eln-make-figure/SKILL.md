---
name: eln-make-figure
description: Make, place, or check a figure in the lab's record (AI_ELN). Use for "plot the quantification of JSRe0002", "make this the result figure", "put this in Figure 1 as panel c", "draw the panel that is still missing", "is this figure ready to go out", "does it fit Cell's column", or any chart or figure made from notebook data.
---

# Making a figure from the notebook's data

A figure in this record always says which experiment and which file it came
from. These steps keep that true. The tools are in the `ai-eln` MCP server;
without it run `node mcp/call.mjs --root NOTEBOOK TOOL '{json}'`.

## 1. A quick chart: `plot_data`

It draws points, bars, a line over time or dose, or a scatter from a CSV in
the experiment.

1. Call it with only the experiment ID. The columns are guessed.
2. Read `used`, `summary`, `legend` and `notes`. Check that the guessed
   columns are the right ones, that `n` counts biological replicates (the
   `unit` column) and not readings, and that rows left out were meant to be.
3. Call it again with what was wrong. Use `join` only when the design is
   paired; the note's *Experimental design* says so.
4. Save it: `save_as: "result"` for the experiment's one result figure,
   `save_as: "figure"` for any other, or `figure_id` and `panel` to put it
   straight into an assembled figure.

It runs no test. For a test, use the `statistical-analysis` skill and write
the result into the note with the script that made it.

## 2. Any other chart: a script

Heatmaps, volcano plots, more than three colours, broken axes, images with
scale bars: write a script. Read the vendored `scientific-visualization`
skill first (`.agents/skills/vendor/k-dense-scientific/`). Then:

- the script goes into the experiment's `3-code/`, named with its ID;
- it reads from `4-data_processed/` or `2-data_raw/` and never changes
  `2-data_raw/`;
- the figure goes into `5-figures/` with `add_file` (`result: true` for the
  result figure), and the script's name goes into the note.

## 3. A panel of an assembled figure: `add_panel`

One call copies the picture into the figure, names it, and writes the row of
the Panels table: `source_path` for a picture already in the notebook, or
`base64`. Give `shows`, `data` and `made`. A row that is listed without a
file yet is filled in. The layout itself is made in Illustrator, PowerPoint
or a script; its file goes into `3-source/` and each finished version into
`4-exports/`.

## 4. Before saying what a figure shows: `view_figure`

Look at the picture. Do not describe a figure from its file name. Check that
the axes are labelled with units, that n and the error bars are stated in
the legend, and that the text is readable at the printed width. Take numbers
from the data file, not from the picture. `manuscript_trace` lists what else
is not ready.

## 5. Does it fit the journal: `check_figure`

Give the figure ID and the journal (by default the `target` in its header).
Report what is not OK with the numbers, the journal's page (`source`) and the
day it was looked up. `ok: null` means that the journal states no limit or
the file cannot tell: say so, and do not call it a pass. Text and lines can
only be measured in SVG and PDF; if there is only a PNG, ask for the PDF. For
a journal that is not in the list, give `width_mm` alone and compare the
numbers with its author guidelines, which you have to read, not remember.
