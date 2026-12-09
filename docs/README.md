# docs/: guides and website

This folder holds the guides and the website.

**Guides** (Markdown, readable on GitHub or in any editor): [getting started](getting-started.md), the
[cheat sheet](CHEATSHEET.md), [the rules](CONVENTIONS.md), the
[lab data SOP](SOP.md), [using AI](ai-agents.md) and the
[ChatGPT briefing](ai-briefing.md), [why it is built this way](design-notes.md),
and the [overview and specification](AI_ELN_overview_and_spec.md).

**Website**: <https://shechterlab.github.io/AI_ELN/>, served by GitHub Pages
from this folder.

| file | what it is |
|---|---|
| `index.html` | the landing page |
| `guide.html` | shows a guide; it loads the `.md` file and displays it as a page, so each guide exists once |
| `lab.yaml` | the lab's name, links, colours, and fonts; the pages, the notebook, and the printouts read it. Edit this file to use the site for another lab |
| `assets/brand.js` | applies `lab.yaml` to a page |
| `assets/site.css` | styles, matching the lab's other sites (shechterlab.org and the tool pages) |
| `app/` | the notebook page that runs in the browser on a folder you choose; see [`app/README.md`](app/README.md) |
| `assets/site.js` | theme button and the "Name an experiment" box, which uses the notebook's own naming code (`app/lib/names.js`) |
| `assets/guide.js` | the list of guides and link rewriting |
| `assets/marked.min.js` | the program that turns Markdown into a page ([marked](https://github.com/markedjs/marked) 12.0.2, MIT); a copy is kept here |
| `img/` | screenshots of the browser page on the sandbox notebooks |
| `.nojekyll` | tells GitHub Pages to serve the files without a build |

## Enabling the site

Repository **Settings → Pages → Build and deployment → Deploy from a
branch**, branch `main`, folder `/docs`, Save. The site is published at the
address above. There is no build step.

## Using the site for another lab

1. Copy the repository.
2. Edit `lab.yaml`: `lab_name`, `institution`, `department`, `lab_url`,
   `repository_url`, `site_url`, the five `color_` values, the three `font_`
   names and `font_stylesheet`.
3. Replace the logo file and point `logo:` at it.
4. Turn on GitHub Pages as described above.

No page needs editing apart from the link preview (see Editing, below),
and there is no build step. Text marked
`data-lab="..."` in the HTML is filled from `lab.yaml`, and links to this
lab's repository are rewritten to yours. Run
`python3 scripts/build_js_templates.py` once so that the copy of `lab.yaml`
built into the browser page matches your file.

## Editing

- **A guide:** edit the `.md` file. The site shows the new text once it
  is on `main`.
- **A new guide:** add the `.md` file and one line to the `DOCS` list in
  `assets/guide.js`.
- **The landing page:** edit `index.html`. To preview:
  `cd docs && python3 -m http.server`, then open <http://127.0.0.1:8000/>.
- **Screenshots:** `node tests/screenshots.mjs /path/to/AI_ELN docs/img`
  retakes them from the browser page on the sandbox notebooks.
- **The link preview** (the title, text and picture a chat or mail program
  shows for a link to the site): the `og:` and `twitter:` tags in the
  `<head>` of `index.html`, `guide.html` and `app/index.html`, and the
  picture `img/preview.png`. A preview does not run scripts, so these are
  written out in the pages and do not follow `lab.yaml` by themselves.
  After changing the lab name, the product name or the site address, edit
  the tags and run `node tests/preview_card.mjs /path/to/AI_ELN` to make
  the picture again. Programs keep a copy of a preview for hours or days,
  so an old one may show for a while.

`tests/test_site.py` checks that every link on the pages points at a file
that exists, that the guide list matches the `.md` files here, and that
the list of files kept for offline use is complete.
