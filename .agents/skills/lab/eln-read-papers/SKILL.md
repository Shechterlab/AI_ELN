---
name: eln-read-papers
description: Put published papers on record in the lab's notebook (AI_ELN) and work from them. Use for "add this paper", a DOI or PubMed ID, "add all the PDFs in this folder", "what did they do in the methods", "make a protocol from this paper", "put our eLife paper in the notebook", "compare our result with the literature".
---

# Published papers in the notebook

The tools are in the `ai-eln` MCP server; without it run
`node mcp/call.mjs --root NOTEBOOK TOOL '{json}'`. They look papers up in
Europe PMC and then Crossref, and send only the DOI or PubMed ID.

## Add a paper: `add_paper`

- `{"paper": "10.7554/eLife.72867"}`, a PubMed ID, a PMC ID or a link.
- `{"file": "name.pdf"}` for a PDF that `read_paper` lists, or
  `{"all_files": true}` for all of them. Ask first when there are many.
- No DOI in the PDF: read its first page, find the paper with the vendored
  `paper-lookup` skill, and give `paper` together with `file`.
- Pass on `warnings`: a retraction, or a preprint that has since been
  published.

Never write a citation, a DOI or an abstract from memory. If the lookup
finds nothing, say so.

## Read a paper: `read_paper`

With the ID alone it gives the headings and the parts of the methods; with
`section` it gives that part. Read the part a question is about, not the
abstract alone.

A paper that is not open access has no full text here. If the person has
its PDF, convert it with the vendored `markitdown` skill and save it as
`Papers/full-text/{ID}_full-text.md`. The methods parts are found by the
headings, so check that they came through as headings.

## A protocol from its methods: `convert_protocol`

1. `{"paper": "L_Maron-2022", "section": "Cell fractionation"}` makes the
   record. *Procedure* holds the paper's own words and the paper is cited.
2. Rewrite *Procedure* as numbered steps and move reagents to *Materials*
   with `write_section`. Keep every number and unit as printed.
3. When the methods say "as described previously", or leave out a volume, a
   time or a temperature, write "not given in the paper" at that step. Look
   the earlier paper up if the person wants it. Do not fill it in.
4. Add a Change log line and ask the person to compare it with the paper.

## The lab's own paper: `create_manuscript`

`{"doi": "..."}` makes the manuscript record with authors, journal, dates,
summary and, when open access, the legends and the text. Its figures and
claims are not linked to experiments yet. Do that with the person: only
they know which experiment a published panel came from.

## Citing

- What this lab found is cited by experiment ID (`JSRe0002`). What others
  published is cited by paper ID (`L_Maron-2022`). Never cite one for the
  other, and say which is which when you compare them.
- Quote numbers from the text of the paper, with the section they are in.
