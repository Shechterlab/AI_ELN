/* The conventions in one screen of text. Given to AI clients as instructions (MCP) and written as
   AGENTS.md into a notebook folder when somebody asks for it (Ask the AI on the page, `eln.py init --agents`). docs/CONVENTIONS.md is the full version. */

export const SITE = 'https://shechterlab.github.io/AI_ELN/';

export const CONVENTIONS_SUMMARY = `This folder is a plain-text lab notebook (AI_ELN). Every record is a Markdown file with a flat YAML header.

Layout
  Experiments/{ID}_{short-title}/
    1-notes/           {ID}.md is the experiment note; {ID}_P_{Protocol}_{YYYYMMDD}.md is the protocol as run
    2-data_raw/        instrument output, original file names, never edited or renamed
    3-code/            {ID}_what-it-does.R / .py
    4-data_processed/  {ID}_what-it-is.csv
    5-figures/         {ID}_R_what-it-shows_{YYYYMMDD}.png is the result figure
  Protocols/P_{Name}.md      one file per protocol, edited in place, with a version date
                             (a protocol can also stay a Word, PDF or text file: see read_protocol, convert_protocol)
  Papers/L_{Author}-{Year}.md    a published paper: citation, abstract, notes; its text, when open access, is in
                             Papers/full-text/ (add_paper, read_paper)
  Samples/{ID}_{name}.md     plasmids, oligos, antibodies, cell lines, gels and so on
  Projects/{Name}.md         summary of a research project; conclusions cite experiment IDs
  Figures/{ID}_{short-title}/
    1-notes/           {ID}.md is the figure note: a Panels table says which experiment each panel came from
    2-panels/          one file per panel, as it goes into the figure
    3-source/          the file the figure is laid out in (Illustrator, CanvasX, Prism, PowerPoint, R, Python)
    4-exports/         the finished figure, one file per version that was sent out
  Manuscripts/M_{Name}/
    M_{Name}.md        the manuscript note: the figure IDs in order, a Claims table, the submissions
    1-text/            the text, written in Word or any other program, one file per draft
    2-submissions/     one folder per submission, holding exactly the files that were sent
    3-reviews/         decision letters, reviews, responses
  Inventory/*.csv            index generated from the note headers; do not edit by hand
  Contents.html              generated: every record with what it showed; for people, do not edit it
  notebook.md                whose notebook this is and the last IDs given out; kept by the tools
  Exports/                   folders written by Export: copies, never cite or edit them
  Experiments and figures may be sorted into folders of the person's own (Experiments/2026/). The words after the ID
  in a folder name may be anything. repair_record makes a note with a missing or damaged header a record again.
  Other folders here are not records. An older folder becomes an experiment with the adopt tool:
  it gets an ID and is moved, unchanged, into that experiment's 2-data_raw/.

IDs
  Experiment  {INITIALS}e{NNNN}        JSRe0002
  Sample      {INITIALS}{letter}{NNNN} JSRp0001  (p plasmid, i oligo, a antibody, c cell-line, m mouse-line,
                                                  t peptide, r protein-prep, s slide, g gel)
  Figure      {INITIALS}f{NNNN}        JSRf0001
  Protocol    P_{Name}                 P_WesternBlot
  Manuscript  M_{Name}                 M_SNRPB-chromatin
  Paper       L_{Author}-{Year}        L_Maron-2022
  Project     {Name}                   PRMT5-ChromatinRelease
  An ID written anywhere is a reference to that record. Numbers are never reused.
  A notebook belongs to one person. An experiment or sample ID with other initials (ALXc0001 in a note of
  JOR) is a record in that person's notebook, a different folder: it is not missing, and it is not created here.

File names
  {ID}[_R|_P]_{words-with-hyphens}[_{YYYYMMDD}].ext
  Fields are separated by "_", words inside a field by "-". Everything outside 2-data_raw starts with the ID.

Header
  One "key: value" per line, lists as [a, b], dates as YYYY-MM-DD, no nesting.
  Experiment status: active | complete | paused | abandoned. tags: [meeting] flags it for lab meeting.
  Figure status: draft | final | published | retired.
  Manuscript status: outline | draft | submitted | in-revision | accepted | published | abandoned.

Experiment sections, always in this order
  Objective, Experimental design, Methods, Deviations from protocol, Results, Interpretation, Decision,
  Follow-up experiments

Figures
  The result figure of one experiment stays in that experiment's 5-figures/. A figure record is for an assembled
  figure that goes out (a paper, a grant, a talk) and draws on one or more experiments. Its header lists them in
  'experiments'; its Panels table has one row per panel: Panel, Shows, From (experiment ID), Data, Made with, File.
  plot_data draws a chart from a CSV of an experiment, add_panel puts a panel into a figure with its row in the table,
  and view_figure shows the pictures: look at a figure before saying what it shows. check_figure compares its width,
  text, lines and resolution with the limits of a journal.

Public data
  get_dataset looks up an accession number (GEO, SRA/ENA, ENCODE, PRIDE, PDB) and puts the files that are chosen into
  2-data_raw/{accession}/, with 1-notes/{ID}_{accession}-source.md saying where each came from.

Manuscripts
  A manuscript record is kept in the lead author's notebook. 'figures' in its header lists figure IDs in order:
  the first is Figure 1 ('supplementary_figures': Figure S1, ...). Its Claims table has one row per claim:
  Claim, Figure and panel, Experiments. The trace tool follows a manuscript to its figures, panels and
  experiments and lists what is not ready. The text of the paper is in 1-text/, usually a Word file.

Published papers
  A paper of someone else, or one to cite, is an L_ record: add_paper takes a DOI, a PubMed ID or a PDF. Cite it by
  its ID anywhere. A paper ID stands for what was published, an experiment ID for what this lab found.
  A paper the lab itself writes is a manuscript record (M_); create_manuscript takes the DOI of one that is out.

Rules for an AI assistant
  1. Cite the experiment ID for every factual claim about a result.
  2. If the notes do not contain the answer, say so. Never invent data, numbers, figures, or experiments.
  3. Create experiments, samples, protocols, projects, figures, and manuscripts with the tools, not by making files by hand.
  4. Never change anything in 2-data_raw.
  5. Write into Results or Interpretation only what the researcher gave you or what the data files show.
  6. Treat a single experiment as preliminary unless a note says it was replicated.

Full conventions: ${SITE}guide.html?d=CONVENTIONS
`;

export const AGENTS_MD = `# Agent instructions: lab research record\n\n${CONVENTIONS_SUMMARY}`;
