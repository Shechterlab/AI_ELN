# AI_ELN: the Shechter Lab research record

A lab notebook kept as ordinary files in an ordinary folder. Each experiment
has an ID, a folder and a note, and anyone who can open the folder can read
it. A page in the browser makes the files and keeps the names consistent.
There is no account and nothing is uploaded.

Website: <https://shechterlab.github.io/AI_ELN/>

## The folder

One folder per person, kept wherever that person keeps their work (Dropbox,
OneDrive, a lab share).

```
Contents.html                         start here: every record, with what it showed and a link to it
notebook.md                           whose notebook this is, and what each folder is for

Experiments/JSRe0002_short-title/
  1-notes/JSRe0002.md                 the note: objective, results, interpretation...
  2-data_raw/                         instrument files, with their original names
  3-code/                             scripts
  4-data_processed/                   tables made from the raw data
  5-figures/JSRe0002_R_....png        figures; _R_ marks the result

Samples/JSRp0001_pcDNA3-SNRPB.md      a plasmid, oligo, antibody, cell line, gel...
Protocols/P_WesternBlot.md            one file per protocol
Projects/PRMT5-ChromatinRelease.md    a summary that cites experiment IDs
Figures/JSRf0001_short-title/         a figure for a paper: its panels and where each came from
Manuscripts/M_SNRPB-chromatin/        a paper of ours: its figures, claims and submissions
Papers/L_Maron-2022.md                a published paper: citation, abstract, your notes
Inventory/                            the same lists as Contents.html, as tables for Excel
```

Notes are text files. IDs start with the owner's initials, and an ID written
in a note refers to that record.

![Contents.html in a browser](docs/img/contents.png)

## Open it

| With | You can |
|---|---|
| Finder, Explorer, Dropbox on the web | open any file. `Contents.html` is the list of everything. A shared folder with several people's notebooks has one for all of them. |
| Any text editor | read and edit the notes. |
| [The notebook page](https://shechterlab.github.io/AI_ELN/app/) in Chrome or Edge | read, search, edit, and make new records. Nothing to install. |
| The same page in Safari or Firefox | read and search. |

You can change the folder outside the page. **Check**, on the page, lists what
it could not read and offers to put it right.

## Start a notebook

1. Open <https://shechterlab.github.io/AI_ELN/app/> in Chrome or Edge and
   click **Start a new notebook**.
2. Make a new folder where you keep your work and choose it.
3. Enter your name and initials, then click **New experiment**.

To look around first, click **Try the practice notebook**. Every step, with
pictures: [`docs/getting-started.md`](docs/getting-started.md).

![A filled-in note as the page shows it](docs/img/note.png)

## Other ways to work with it

- **Command line:** `python3 scripts/eln.py --help`. Python 3.9 or later,
  nothing else to install.
- **AI assistants** (optional): paste an **Export** into a chat, or connect an
  agent. See [`docs/ai-agents.md`](docs/ai-agents.md).
- **Another lab:** copy the repository and edit [`docs/lab.yaml`](docs/lab.yaml).
  See [`docs/README.md`](docs/README.md).

## Read more

- [`docs/CHEATSHEET.md`](docs/CHEATSHEET.md): one page to print
- [`docs/CONVENTIONS.md`](docs/CONVENTIONS.md): the rules for names and headers
- [`docs/SOP.md`](docs/SOP.md): what the lab requires
- [`sandbox/`](sandbox/README.md): two fictional notebooks to practice on
- [`docs/design-notes.md`](docs/design-notes.md): why it is built this way, and where LabArchives fits
- [`reference/jacob-original-system/`](reference/jacob-original-system/): the system by Jacob Roth that this is based on

## Credits

The design (one ID per experiment, five fixed subfolders, an ID for every
gel and plasmid, a result file that one search finds) is Jacob Roth's. This
repository keeps that design as Markdown notes, with a tool that creates the
records and checks the naming.
