# docs/app/: the notebook in the browser

Open <https://shechterlab.github.io/AI_ELN/app/> in Chrome or Edge, click
**Open notebook folder**, and choose the folder. The page reads and writes
the files in that folder. Nothing is uploaded and nothing is installed.
After the first visit the page works without a connection.

It does everything that `scripts/eln.py` and the launcher page
(`scripts/eln_web.py`) do, on the same folders and with the same results.
Tests run each operation through both and compare the files byte for byte.
Papers, plots, public datasets and the size check are here only.

## Layout

```
app/
  index.html, app.css   the page
  ui.js                 screens and buttons; calls the tools, nothing else
  sw.js                 keeps the page's own files for use without a connection
  lib/                  the notebook logic; no browser and no Node code in here
    schema.js           the conventions as data (folders, ID patterns, required fields)
    text.js             text, path, date helpers
    frontmatter.js      the note header (the `key: value` lines): read, write, set a field
    names.js            short titles for folder names, IDs, file names
    templates.js        note templates (the notebook's templates/ folder, or the built-in copy)
    vault.js            read every note in the notebook
    validate.js         Check
    inventory.js        Inventory/*.csv
    create.js           new experiment, sample, protocol, project; add a file; notebook.md
    adopt.js            an older folder becomes an experiment record
    query.js            find, lab-meeting brief, Markdown export
    exportfolder.js     export as a folder of plain files
    markdown.js         Markdown to HTML
    closeout.js         mark complete; the snapshot (the experiment as one HTML file, for printing);
                        the list of checksums (a number computed from each file's content,
                        used to detect changes); verify
    elnfile.js, zip.js  the .eln archive for other electronic notebooks (a ZIP in the RO-Crate format)
    datasets.js, md5.js a public dataset by its accession number
    figcheck.js         a figure's width, text, lines and resolution, measured in the file
    pdfpage.js          what is on the first page of a PDF: sizes of text, lines and pictures
    journals.js         what journals ask of a figure, each with its source
    sha256.js, mime.js  checksums, file types
    lab.js              lab.yaml: lab name and house style for snapshots, printouts, exports
    conventions.js      the rules as one page of text, given to AI clients
    tools.js            every operation as a named tool with a list of its arguments (JSON Schema)
  store/                where the files are
    base.js             what a store is (five methods) and helpers
    fsaccess.js         a folder picked in the browser (File System Access API)
    memory.js           in memory, for the practice notebook and tests
    node.js             files on disk through Node, for mcp/server.mjs and mcp/call.mjs
```

## One folder per person

A notebook is one folder with a `notebook.md` at its top (owner, initials,
the last IDs given out). The page opens that folder. If the folder you pick
is not a notebook but holds notebooks, the page lists them, opens the one you
choose, and can start a new one next to them. No list of people is kept
anywhere.

## Viewing, printing, repeating

- **View a notebook without changing it** asks the browser only for permission to
  view, hides every control that changes something, and refuses any tool call
  that would write. `index.html?store=opfs&view=1` does the same in tests.
- **Print / save as PDF** renders the same HTML a snapshot holds and sends it
  to the printer. Nothing is saved.
- **Repeat this experiment** opens the New experiment form filled in from an
  existing experiment.

## Extending it

- **A new operation:** write the function in `lib/`, add one entry to `TOOLS`
  in `lib/tools.js` (name, description, list of arguments, handler). The
  MCP server (`mcp/server.mjs`, through which AI programs call the tools)
  and `mcp/call.mjs` pick it up with no other change. Add a button in
  `ui.js` if people need it.
- **A new place to keep files** (a WebDAV share, a sync service's API): one
  file in `store/` with `list`, `stat`, `readBytes`, `writeBytes`, `mkdir`.
  Nothing in `lib/` changes. `remove`, `rmdir`, `copy`, and `move` are
  optional; with them, adopting and exporting do not hold large files in memory.
- **A new AI integration:** an adapter over `TOOLS`. `mcpTools()` and
  `openAiTools()` in `lib/tools.js` are the two that exist.
- **A change to a convention:** change `scripts/eln.py` and the matching
  file in `lib/` together. `tests/test_js_parity.py` fails until they agree.
- **A template change:** edit `templates/*.md`, then run
  `python3 scripts/build_js_templates.py`.

There is no build step and no dependency. The files here are the files the
browser loads.

## Browser support

Opening a folder needs the File System Access API, which Chrome and Edge
have on Windows, macOS, and Linux. Safari and Firefox do not. There the page
offers the practice notebook only, and a real notebook is opened with
`launchers/Open ELN` (the launcher page). Dropbox and OneDrive both work,
because the page writes ordinary files into the folder that their desktop
apps sync.

## Tests

```bash
python3 -m unittest tests.test_js_parity   # each operation, Python against JavaScript
python3 -m unittest tests.test_mcp         # the MCP server
python3 -m unittest tests.test_app_e2e     # the page in headless Chromium (needs the playwright package)
node tests/e2e_app.mjs                     # the same, with one line per step
```

`index.html?store=opfs` opens the page on a private folder inside the
browser instead of asking for one. The tests use it, because a folder
picker cannot be automated.
