# Getting started

A notebook is one folder on your computer, one per person. A page in your
browser makes the files in it. Nothing is uploaded, and every file opens
without the page: `Contents.html`, at the top of the folder, lists them.

## 1. Start your notebook (Chrome or Edge)

1. Go to <https://shechterlab.github.io/AI_ELN/app/> and click **Start a new
   notebook**.
2. In the window that opens, go to where you keep your work (Dropbox,
   OneDrive, a lab share), make a **new folder**, and select it. Allow the
   page to edit it.
3. Enter your full name and your initials (three letters: first, middle,
   last). Your IDs will start with them, like `JSRe0001`.

![The first screen: open a notebook, or start one](img/start.png)

Next time, click **Reopen**. On another computer, click **Open notebook
folder** and choose the folder.

To try it without making anything, click **Try the practice notebook**.

## 2. Safari or Firefox

In these browsers the page can read a notebook but not write to it: click
**View a notebook** and choose the folder. To write, download the tools folder from GitHub,
open `launchers/`, and double-click **Open ELN**. It needs Python. The first
time, name your notebook folder in a terminal:
`python3 scripts/eln.py init --root "/path/to/my notebook"`. Without this
the records are kept in the tools folder.

- **Mac:** the first time, right-click the launcher and choose **Open**. If
  macOS offers to install developer tools, click **Install**; that installs
  Python.
- **Windows:** install Python from <https://www.python.org/downloads/> and
  tick **Add python.exe to PATH**.

The launcher page does the main jobs. It does not have Add files, public
datasets, Plot, Check size, Older folders, Print, Repeat, or the export as a
folder. The commands `adopt` and
`export` do two of these (section 11).

## 3. Your first experiment

Click **New experiment** and type a title. That is all that is needed.

![The New experiment form](img/new-experiment.png)

You get a folder named with the experiment's ID and five subfolders:

```
Experiments/JSRe0001_your-title/
  1-notes/           the note, JSRe0001.md
  2-data_raw/        instrument output, with its original names
  3-code/            scripts
  4-data_processed/  tables made from the raw data
  5-figures/         figures
```

`Contents.html`, at the top of the notebook, now lists it. Open that file in
any browser to see every record, with links to the folders and the notes.

![Contents.html](img/contents.png)

**Making a folder yourself.** You can also make the folder in Finder or
Explorer: start its name with the next ID (`JSRe0002_KCl titration`) and put
your files in it. **Tools > Check** on the page then offers **Add the note**.
You can change the words after the ID at any time, and sort experiments into
folders of your own such as `Experiments/2026/`.

## 4. Write

A new note lists the sections that are not written yet. Click one
(**+ Objective**) and write in the box. Write the **Objective** before you
start. Add **Results**, **Interpretation** and **Decision** when you have
them; a written section has its own **Edit**. The **Edit** in the line under
the title is a form for the title, the project, the protocols and the other
details.

![A filled-in note as the page shows it](img/note.png)

To refer to another record, write its ID. It becomes a link.

The line under the title is where the experiment is in the folder. Click it to
see the folder; **Copy path** copies it. A note can also be edited in any
text editor.

## 5. Add files

On the note's page, **Add files** asks what the file is, puts it into the
right subfolder and names it with the experiment ID. Raw data keeps its own
name. Never edit or rename raw data.

Choose **The result figure or table** for the one figure you would show at
lab meeting. It gets `_R_` in its name, so a search for `JSRe0001_R` finds
it, and a picture is shown under Results.

**Plot.** Add the numbers as a CSV file (**Processed data**): a line of
column names, then one row per value, with a column for the replicate. Click
**Plot** beside the file. The chart is drawn at once; change the columns or
the error bars if the guess is wrong, then **Save as the result figure**. It
is an SVG at the printed size, so its text can still be edited in
Illustrator. No statistical test is run.

![The Plot screen](img/plot.png)

**Public data.** Click **Get a public dataset** under Files and type its
accession number: GEO (`GSE68379`), SRA or ENA (`PRJNA257197`, `SRR1734988`),
ENCODE (`ENCSR000AKS`), PRIDE (`PXD000001`) or the Protein Data Bank (`4HHB`).
The page shows what the dataset is and lists its files with their sizes. Tick
the ones you want. They go unchanged into `2-data_raw/GSE68379/`, a page in
`1-notes` lists where each one came from and when, and Methods gets a line
that names the dataset. If a download stops, start it again: files that are
complete are not downloaded twice. Only the accession number is sent out.

![Choosing the files of a public dataset](img/dataset.png)

## 6. Finish

Click **Mark complete** when Results and Interpretation are written. This
sets the date and saves two files next to the note: a printable copy of the
experiment, and a list of checksums for every file. **Check files for changes** uses
that list later to show whether anything changed. If you change a complete
experiment, the page says so and offers **Update the saved copy**.

An experiment made by mistake is not deleted: set `status: abandoned` and
write one line under Decision.

## 7. The other records

| Button | What it makes |
|---|---|
| **Sample** | A plasmid, oligo, antibody, cell line, gel... with its own ID (`JSRp0001`). |
| **Protocol** | One file per protocol (`P_WesternBlot`). A dated copy is put next to each experiment that uses it. |
| **Project** | A summary page. Its conclusions cite experiment IDs. |
| **Figure** | A figure for a paper, a grant or a talk (`JSRf0001`), made in any program. Its Panels table says which experiment each panel came from. |
| **Manuscript** | A paper (`M_SNRPB-chromatin`), kept in the lead author's notebook. It lists the figures in order and what each claim rests on. The text itself is written in Word. For one that is out already, its DOI is enough. |
| **Published paper** | A paper to cite or work from (`L_Maron-2022`). Type its DOI or PubMed ID, or choose its PDF. Write its ID in any note to cite it. |

**Protocols you already have.** They can stay in Word, PDF or text. On
**Library > Protocols** click **Use that folder** and choose the folder they
are in; or put the files into the notebook's own `Protocols` folder. Each is
listed under an ID made from its file name (`Western blot v3.docx` is
`P_Western-blot-v3`). Name it under **Protocol** when you start an
experiment, and a dated copy goes into the experiment. The folder itself is
never changed.

**Make a record**, beside a Word (.docx), .txt or .md file, turns it into a
protocol you can read, edit and search in the notebook. **New protocol** does
the same with a file from anywhere. Step numbers, tables, headings and
superscripts are kept. Pictures are left out, and the page says how many.
Compare the record with the file before you use it. A PDF is not converted;
it can be used as a file.

![A figure record](img/figure.png)

These are under **Other** on Home.

A figure's page shows its panels. **Add a panel** takes the letter and a
picture, from an experiment or from your computer. A panel that has no file
yet, but whose experiment has a CSV, has a **Plot it** button. On a manuscript's page, **Add a claim** adds a
row to the Claims table, and **Trace to experiments** follows the paper to
its figures, panels and experiments and lists what is not ready. Figure 1,
Figure 2, ... are written into the figure notes in the order of the list.
**Check size for a journal**, on a figure's page, compares its width, height,
text, lines and resolution with what the journal you choose asks for. Text
and lines are measured in an SVG or PDF; for a PNG, JPEG or TIFF only the
resolution can be. Each result links to the journal's own page.
**Record a submission** makes a dated folder for the files exactly as they
were sent.

![A manuscript record](img/manuscript.png)

## 8. Home and Tools

Home lists the experiments, those flagged for lab meeting first. **Library**
in the top bar holds samples, protocols, projects and papers, and **All
files**, which is the folder itself. **Tools** holds:

- **Check** lists what does not follow the naming rules, files that cannot be
  read as records, with a button that fixes each one, and complete
  experiments that have changed since.
- **Meeting brief** collects every experiment you flagged with **Flag for
  lab meeting**.
- **Export** makes one file to paste into an AI chat, or a folder of plain
  files to hand to someone.

When the notebook folder holds folders that are not records, Home says so.
**Make this an experiment** gives one an ID and a note and moves it, unchanged,
into the new experiment's `2-data_raw`.

![The Older folders screen](img/adopt.png)

## 9. Several people

Each person has a notebook folder of their own. If the folders sit side by
side in one shared folder, open the shared folder: the page lists the notebooks and
the newest experiments. Its search box looks through the ID, title and other
columns of every record in all of them, not through the full notes.

![The notebooks in a shared folder](img/notebooks.png)

The page also writes `Contents.html` in the shared folder. It lists
everyone's records with links, and opens in any browser without the page.
After that, saving a record in any of the notebooks updates it. Without the page:
`python3 scripts/eln.py index --root "/path/to/shared folder"`.

Someone else's notebook opens for reading. **Edit this notebook** opens it for
writing.

A notebook's `notebook.md` says whose it is. Records made in it get that
person's initials. **View a notebook without changing it** on the first
screen opens any folder for reading only.

An ID with someone else's initials points at a record in that person's
notebook.

## 10. Sync

Dropbox and OneDrive keep whole files and do not merge edits. If the same
note changes on two computers before they sync, the service keeps both and
names one a copy. **Check** lists such copies: open both, keep what you
need in the original, delete the copy. A second copy of `Contents.html` can
simply be deleted.

Let the folder finish syncing before you create records on a second
computer. Otherwise two records can get the same ID.

## 11. Command line

Most of what the page does is also a command. Run them in the tools folder.

```bash
python3 scripts/eln.py init --root "/path/to/my notebook"   # once
python3 scripts/eln.py new experiment --title "KCl titration"
python3 scripts/eln.py new experiment --title "KCl titration" --dry-run   # shows the ID and names; writes nothing
python3 scripts/eln.py validate                              # Check
python3 scripts/eln.py find --status active
python3 scripts/eln.py complete JSRe0001                     # after Results and Interpretation are written
python3 scripts/eln.py verify
python3 scripts/eln.py trace M_SNRPB-chromatin               # a manuscript you have made
python3 scripts/eln.py --help
```

To start a notebook for someone else without changing your own settings:
`python3 scripts/eln.py init --root "/path/to/their notebook" --initials ALX --researcher "Alex Example" --keep-settings`.

## If something does not work

- **Mac: "unidentified developer":** right-click the launcher, then Open.
- **Mac: the launcher opens in a text editor:** run
  `python3 scripts/eln_web.py` in Terminal instead.
- **Windows: "python is not recognized":** install Python with *Add to PATH*
  ticked.
- **The browser says it no longer has permission:** click **Reopen** and
  allow it again.
- **An experiment is not in the list:** open **Tools > Check**. It names the
  files it could not read and says why.
- **Check says a folder has no ID:** its name does not start with one. If it is
  older work, click **Make it an experiment**. If it was a record, put its ID
  back at the start of the name.

More detail: [the rules](CONVENTIONS.md), [the cheat sheet](CHEATSHEET.md),
[using AI](ai-agents.md).
