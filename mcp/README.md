# mcp/: the notebook as tools for AI clients

MCP (the [Model Context Protocol](https://modelcontextprotocol.io)) is a way
for AI programs to call tools. The notebook's operations (create an
experiment, find notes, read a note, check the conventions, mark complete,
export) are defined once, in
[`docs/app/lib/tools.js`](../docs/app/lib/tools.js). Each has a name, a
description, and a list of its arguments (a JSON Schema). Three things use
that list:

| | what it is | needs |
|---|---|---|
| the notebook page (`docs/app/`) | the buttons and forms call the tools | Chrome or Edge |
| `mcp/server.mjs` | an MCP server that the AI program starts and talks to directly (stdio) | Node 18 or later |
| `mcp/call.mjs` | runs one tool from a terminal or a script | Node 18 or later |

Nothing is installed besides Node. The server does not open a network
port. It writes only inside the notebook folder, and reads only there and in
the folders of protocols and papers, if they are set. `add_paper` and
`create_manuscript` with a DOI send that DOI or PubMed ID to Europe PMC or
Crossref. `get_dataset` sends an accession number to the archive that holds
it (NCBI, EMBL-EBI, ENCODE or RCSB) and downloads from there. Nothing else
goes out.

## The tools

`node mcp/call.mjs --list` prints them with their arguments.

- Read: `get_conventions`, `notebook_overview`, `find_notes`, `read_note`,
  `read_file`, `read_protocol` (protocols kept as Word, PDF or text files),
  `read_paper` (a published paper: abstract, headings, one section),
  `check_notebook`, `verify_files`, `manuscript_trace`
- Create: `create_experiment`, `create_sample`, `create_protocol`,
  `convert_protocol` (a record from a Word or text file, from all
  of them, or from the methods of a paper), `add_paper` (by DOI, PubMed ID,
  or PDF), `get_dataset` (a public dataset by its accession number: looked
  up, then the chosen files into an experiment, with their source),
  `create_project`, `create_figure`, `create_manuscript` (with a DOI
  for a paper that is out), `add_submission`,
  `adopt_folder` (an older folder becomes an experiment;
  with no folder it lists the candidates)
- Edit: `write_section`, `set_field` (with `mode` add or remove for one
  tag), `update_note` (send the `stamp` from `read_note` back as `seen`,
  and a save over a note that changed meanwhile is refused), `add_file` (content as
  text, as base64, or `source_path` to copy a file already in the
  notebook), `number_figures`, `repair_record` (a note whose header is
  missing or damaged, or a copied folder, becomes a record again; the text
  is kept)
- Figures: `plot_data` (a chart from a CSV of an experiment, with the
  numbers behind it; it can be saved as the result figure or as a panel),
  `add_panel` (one panel into a figure: file, name and table row in one
  call), `view_figure` (the pictures themselves, with their size and
  resolution), `check_figure` (width, text, lines and resolution against the
  limits of a journal)
- Finish and export: `complete_experiment`, `render_snapshot`,
  `meeting_brief`, `export_notes` (one Markdown file, a folder of plain
  files, or `.eln`), `rebuild_index`

`plot_data` and `view_figure` return pictures. PNG, JPEG, GIF and WebP go to
the model as images; an SVG goes as the words in it. A client that supports
MCP Apps also shows them in the chat, on the page in `figure_view.html`,
which loads nothing from outside. This follows the
[MCP Apps specification of 2026-01-26](https://github.com/modelcontextprotocol/ext-apps/blob/main/specification/2026-01-26/apps.mdx)
and is tested with a stand-in client (`tests/mcp_app_host.mjs`).

While a record is being created the server holds the notebook's lock (an
empty `.eln-lock` folder, shared with `scripts/eln.py`), so two programs
cannot give out the same ID.

The server sends the lab's rules (cite experiment IDs, never invent a
result, never touch `2-data_raw`) to the client as its instructions.

## Connecting a client

The server takes these settings:

- `--root DIR`: the notebook folder. Without it, the server uses the
  environment variable `AI_ELN_ROOT`, then the folder saved by
  `python3 scripts/eln.py init --root`, then the folder this repository is
  in.
- `--initials` and `--researcher`: the person new records are made for,
  in a notebook that names no owner yet. A notebook that names its owner in
  `notebook.md` gives every record that person's initials. If the notebook
  names no owner, the server uses the environment variables
  `AI_ELN_INITIALS` and `AI_ELN_RESEARCHER`, then what
  `python3 scripts/eln.py init` saved.
- `AI_ELN_PROTOCOLS` (environment), or `python3 scripts/eln.py init
  --protocols FOLDER`: a folder of protocols kept as plain files.
- `AI_ELN_PAPERS` (environment), or `init --papers FOLDER`: a folder of PDFs
  of papers.
- Behind a proxy, Node needs `NODE_USE_ENV_PROXY=1` to look papers and datasets up.
- `--read-only`: offer only the tools that change nothing. The brief, the
  export, and `adopt_folder` are included; they refuse to save or to adopt.

In the examples, `/path/to/AI_ELN` is the tools folder (this repository) and
`/path/to/notebook` is your own notebook folder.

**Claude Code and Cowork.** The repository includes `.mcp.json`, so opening
the tool in the tools folder offers the `ai-eln` server and asks whether to
use it; it works on the notebook saved by `init --root`. To add it for a
particular notebook:

```bash
claude mcp add ai-eln -- node /path/to/AI_ELN/mcp/server.mjs --root /path/to/notebook
```

**Claude Desktop.** In `claude_desktop_config.json`:

```json
{ "mcpServers": { "ai-eln": { "command": "node", "args": ["/path/to/AI_ELN/mcp/server.mjs", "--root", "/path/to/notebook"] } } }
```

**Codex.** In `~/.codex/config.toml`:

```toml
[mcp_servers.ai-eln]
command = "node"
args = ["/path/to/AI_ELN/mcp/server.mjs", "--root", "/path/to/notebook"]
```

**Any other MCP client.** The command is
`node /path/to/AI_ELN/mcp/server.mjs --root /path/to/notebook`, and the
transport is stdio.

**ChatGPT on the web** connects only to MCP servers that are reachable over
the internet. This one runs on your computer, so for ChatGPT use
**Export** and paste, as described in
[`docs/ai-agents.md`](../docs/ai-agents.md).

## What the server will not do

- Read or write outside the notebook folder, including through a link
  (symbolic link) that points outside it.
- Overwrite a file with `add_file`, or put a file anywhere but the
  subfolder named. A path in front of the file name is dropped.
- Save a note whose header is broken, whose ID or type changed, or whose
  status or dates are not valid.
- Put a line break into a header value. It becomes a space.

## Without MCP

A model that supports function calling can be given the same tools:
`node mcp/call.mjs --openai` prints them as function definitions, and
`callTool(ctx, name, args)` in `tools.js` runs one. An agent with a shell can
call a tool directly:

```bash
node mcp/call.mjs find_notes '{"status": "active"}'
node mcp/call.mjs create_experiment '{"title": "SNRPB chromatin retention: KCl titration"}'
node mcp/call.mjs --text check_notebook
```

In the notebook page, the browser console and extensions can use
`await AIELN.call('find_notes', { status: 'active' })`.

## Tests

`tests/test_mcp.py` starts the server and speaks the protocol to it.
`tests/test_js_parity.py` checks that every tool produces the same files and
messages as `scripts/eln.py`.
