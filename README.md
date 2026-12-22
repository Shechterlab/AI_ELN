# AI_ELN: the Shechter Lab research record

A lab notebook kept as plain files in a folder of your own. Each experiment
has an ID, a folder, and a note. A page in your browser creates the files and
checks that they are named the same way every time. There is no account and
nothing is uploaded.

Website: <https://shechterlab.github.io/AI_ELN/>

## Start

**Chrome or Edge** (nothing to install):

1. Open <https://shechterlab.github.io/AI_ELN/app/> and click **Start a new
   notebook**.
2. Make a new folder where you keep your work (Dropbox, OneDrive, a lab
   share) and choose it.
3. Enter your name and initials. Then create your first experiment.

**Safari or Firefox:** download this repository, run
`python3 scripts/eln.py init --root "/path/to/my notebook"` once, then open
`launchers/` and double-click **Open ELN**. It needs Python.

**To try it first:** click **Try the practice notebook** on the page.

Every step, with pictures: [`docs/getting-started.md`](docs/getting-started.md).

## Daily use

1. **New experiment.** Type a title. The folder and the note are made.
2. **Edit**, beside each section. Write the Objective first; Results,
   Interpretation and Decision when you have them.
3. **Add files.** Figures, tables and scripts are named with the experiment
   ID for you. Raw data keeps its own names.
4. **Plot**, beside a CSV file. The chart shows every replicate with the mean
   and an error bar, and can be saved as the result figure.
5. **Mark complete** when it is written up. This saves a printable copy and a
   list of checksums next to the note.

![A filled-in note as the page shows it](docs/img/note.png)

## What is in a notebook

One folder per person. Everything in it is a text file or an ordinary data
file.

```
Experiments/JSRe0002_short-title/     1-notes, 2-data_raw, 3-code, 4-data_processed, 5-figures
Samples/JSRp0001.md                   plasmids, oligos, antibodies, cell lines, gels...
Protocols/P_WesternBlot.md            one file per protocol
Projects/PRMT5-ChromatinRelease.md    a summary that cites experiment IDs
Figures/JSRf0001_short-title/         a figure for a paper: its panels and where each came from
Papers/L_Maron-2022.md                a published paper: citation, abstract, your notes
Manuscripts/M_SNRPB-chromatin/        a paper of ours: its figures in order, its claims, its submissions
Inventory/*.csv                       an index of all of the above; opens in Excel
notebook.md                           whose notebook this is
```

Experiment, sample and figure IDs start with the owner's initials. Writing an ID in a note links to that
record. The rules are in [`docs/CONVENTIONS.md`](docs/CONVENTIONS.md); one
page to print is [`docs/CHEATSHEET.md`](docs/CHEATSHEET.md).

Several people: each keeps their own folder. Put the folders side by side in
a shared folder and the page lists them.

## Other ways to use it

- **Command line:** `python3 scripts/eln.py --help`. Python 3.9 or later,
  nothing else to install.
- **AI assistants:** paste an **Export** into a chat, or connect an agent to
  the tools. See [`docs/ai-agents.md`](docs/ai-agents.md).
- **Another lab:** copy the repository and edit [`docs/lab.yaml`](docs/lab.yaml).
  See [`docs/README.md`](docs/README.md).

## Read more

- [`docs/SOP.md`](docs/SOP.md): what the lab requires
- [`sandbox/`](sandbox/README.md): two fictional notebooks to practice on
- [`docs/design-notes.md`](docs/design-notes.md): why it is built this way, and where LabArchives fits
- [`reference/jacob-original-system/`](reference/jacob-original-system/): the system by Jacob Roth that this is based on

## Credits

The design (one ID per experiment, five fixed subfolders, an ID for every
gel and plasmid, a result file that one search finds) is Jacob Roth's. This
repository keeps that design as Markdown notes, with a tool that creates the
records and checks the naming.
