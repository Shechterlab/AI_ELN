# Papers

In a notebook, `Papers/` holds one file per published paper that you want to
cite or work from.

Add one with **Library > Papers > Add a paper** on the page: type its DOI or
PubMed ID, or choose its PDF. An AI assistant does the same with the
`add_paper` tool. The ID is the first author and the year:

```
Papers/
  L_Maron-2022.md                        citation, abstract, your notes
  full-text/L_Maron-2022_full-text.md    the text, when the paper is open access
  Maron_eLife_2022.pdf                   PDFs, if you keep them here, under any name
```

Cite a paper by writing its ID in any note. The page of the paper lists
where it is cited.

PDFs can also stay in one other folder: **Use that folder** on the page, or
`python3 scripts/eln.py init --papers FOLDER`. They are read and never
changed.

This copy of the folder, in the tools folder, is empty unless the tools
folder itself is used as the notebook.
