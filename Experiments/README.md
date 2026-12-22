# Experiments

In a notebook, `Experiments/` holds one subfolder per experiment. Make one
with **New experiment** on the page, `launchers/New Experiment`, or
`python3 scripts/eln.py new experiment`. If you make the folder yourself,
start its name with the next ID; **Check** on the page adds the note. An older
folder becomes an experiment under **Older folders** (`eln.py adopt`).
Experiments can be sorted into folders of your own, such as
`Experiments/2026/`.

```
{ID}_{short-title}/
├── 1-notes/          {ID}.md, plus the protocol copies {ID}_P_{Protocol}_{date}.md that the tool puts in;
│                     after Mark complete: {ID}_snapshot_{date}.html and {ID}_MANIFEST.sha256
├── 2-data_raw/       instrument output, original filenames, never edited
├── 3-code/           {ID}_analysis.R and the like
├── 4-data_processed/ {ID}_quantification.csv and the like
└── 5-figures/        {ID}_R_{what-it-shows}_{YYYYMMDD}.png is the results summary
```

Large raw data (microscopy, sequencing, mass spec) is not kept in
`2-data_raw/`. It stays on institutional storage, and the note's
`raw_data_path` says where.

This copy of the folder, in the tools folder, is empty. Experiments are
written here only if you use the tools folder itself as your notebook.
Once you have named your notebook folder with `eln.py init --root`, they
go into its `Experiments/` folder; see
[`docs/getting-started.md`](../docs/getting-started.md). For
filled-in examples, open the fictional notebooks in
[`sandbox/`](../sandbox/README.md) (`launchers/Try the Sandbox`);
`sandbox/alex/Experiments/ALXe0002_*` is the best example.

Rules: [`docs/CONVENTIONS.md`](../docs/CONVENTIONS.md).
