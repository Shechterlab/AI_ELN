"""
Published papers: added by DOI, PubMed ID or PDF, read, cited, made into a protocol, and put on record as the lab's own.
The two services they are looked up in are replaced by tests/papers_service.py, so nothing here uses the internet.
"""
import csv
import json
import os
import subprocess
import sys
import tempfile
import unittest
import zlib
from pathlib import Path

from tests.papers_service import Service
from tests.test_mcp import NODE, REPO_ROOT

sys.path.insert(0, str(REPO_ROOT / "scripts"))
import eln  # noqa: E402
import eln_web  # noqa: E402


def pdf(doi="", packed=True):
    """A PDF with a DOI in its first page's text, as a publisher prints it."""
    text = zlib.compress(f"BT /F1 9 Tf (A paper. https://doi.org/{doi}) Tj ET".encode()) if packed else b""
    return b"%%PDF-1.5\n1 0 obj <</Length %d /Filter /FlateDecode>> stream\n%s\nendstream endobj\n%%%%EOF\n" % (len(text), text)


@unittest.skipUnless(NODE, "needs Node")
class TestPapers(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.tmp = Path(tmp.name).resolve()
        self.root = self.tmp / "nb"
        self.root.mkdir()
        self.pdfs = self.tmp / "My PDFs"
        self.pdfs.mkdir()
        self.service = Service().__enter__()
        self.addCleanup(self.service.__exit__)
        eln.ensure_vault_dirs(self.root)
        eln.claim_notebook(self.root, "TST", "Test Er")

    def tool(self, name, args=None, code=0, papers=True):
        env = {k: v for k, v in os.environ.items() if not k.startswith("AI_ELN") and "proxy" not in k.lower()}
        env.update(AI_ELN_PAPER_SERVICE=self.service.url, AI_ELN_CONFIG=str(self.tmp / "none.json"), HOME=str(self.tmp), **({"AI_ELN_PAPERS": str(self.pdfs)} if papers else {}))
        p = subprocess.run([NODE, str(REPO_ROOT / "mcp" / "call.mjs"), "--root", str(self.root), "--today", "2026-10-03", name, json.dumps(args or {})],
                           capture_output=True, text=True, encoding="utf-8", env=env)
        self.assertEqual(p.returncode, code, p.stdout + p.stderr)
        return json.loads(p.stdout) if code == 0 else p.stderr

    def text(self, rel):
        return (self.root / rel).read_text(encoding="utf-8")

    def check(self):
        self.assertEqual([i.message for i in eln.validate_vault(eln.load_vault(self.root))], [])

    def test_a_paper_by_doi_or_pubmed_id(self):
        r = self.tool("add_paper", {"paper": "https://doi.org/10.5555/OPEN.1", "tags": "chromatin"})
        self.assertEqual((r["id"], r["full_text"], r["already"], r["warnings"]), ("L_Tester-2022", "Papers/full-text/L_Tester-2022_full-text.md", False, []))
        note = self.text(r["path"])
        for line in ("title: SNRPB stays on chromatin", "authors: [Tester A, Second B]", "year: 2022", "doi: 10.5555/open.1", "pmid: 11111111", "pmcid: PMC900001",
                     "license: CC BY", "date_added: 2026-10-03", "tags: [chromatin]", "Tester A, Second B. SNRPB stays on chromatin. *Journal of Tests* 11, e1 (2022). https://doi.org/10.5555/open.1", "We tested H₂O at 10⁻³ M."):
            self.assertIn(line, note)
        full = self.text(r["full_text"])
        for words in ("## Results", "Retention rose *in vitro* (Figure 1).", "## Materials and methods", "### Cell fractionation", "1.5 mM MgCl₂ for 10 min & spun at 1,500 × g", "Someone A. Earlier paper."):
            self.assertIn(words, full)
        # the same paper by its other IDs is not made twice
        for other in ("11111111", "PMC900001", "PMID: 11111111", "10.5555/open.1"):
            self.assertEqual({k: self.tool("add_paper", {"paper": other})[k] for k in ("id", "already")}, {"id": "L_Tester-2022", "already": True})
        # another of the same author and year gets a letter; a title that YAML would misread survives
        b = self.tool("add_paper", {"paper": "22222222"})
        self.assertEqual((b["id"], b["full_text"]), ("L_Tester-2022b", None))
        self.assertEqual(eln.load_vault(self.root).by_id["L_Tester-2022b"].get("title"), "A closed paper, with a comma: and a colon")
        # Crossref has what Europe PMC does not
        c = self.tool("add_paper", {"paper": "10.5555/chem.4"})
        self.assertEqual((c["id"], c["citation"]), ("L_Chemist-1994", "Chemist DE. A chemistry paper. *J. Tests* 9, 1-3 (1994)."))
        # a retraction is said and written down
        g = self.tool("add_paper", {"paper": "33333333"})
        self.assertEqual(g["warnings"], ["This paper was retracted."])
        self.assertIn("**This paper was retracted.**", self.text(g["path"]))
        self.assertIn("no paper with the DOI 10.5555/nope", self.tool("add_paper", {"paper": "10.5555/nope"}, code=1))
        self.assertIn("is not a DOI", self.tool("add_paper", {"paper": "Tester 2022"}, code=1))
        self.check()
        with (self.root / "Inventory" / "papers.csv").open(encoding="utf-8", newline="") as fh:
            self.assertEqual([x["paper_id"] for x in csv.DictReader(fh)], ["L_Chemist-1994", "L_Reader-2020", "L_Tester-2022", "L_Tester-2022b"])
        # only the ID went out: no name, no folder, no address of a page
        for path, headers in self.service.asked:
            self.assertNotIn("Test", path)
            self.assertNotRegex(str(headers).lower(), "referer|cookie|from'|mailto")
            self.assertNotIn(self.tmp.name.lower(), (path + str(headers)).lower())

    def test_citing_a_paper(self):
        self.tool("add_paper", {"paper": "11111111"})
        eln.create_project(self.root, "Repeats")
        eln.create_protocol(self.root, "Any")
        eln.create_experiment(self.root, "TST", "Test Er", "Repeat it", project="Repeats", protocol="P_Any")
        self.tool("write_section", {"id": "TSTe0001", "section": "Objective", "text": "Repeat Figure 1 of L_Tester-2022."})
        note = self.tool("read_note", {"id": "L_Tester-2022"})
        self.assertEqual((note["used_in"], note["full_text"]), (["TSTe0001"], "Papers/full-text/L_Tester-2022_full-text.md"))
        # an export of the experiment carries the paper it cites, from both tools alike
        out = self.tmp / "out.md"
        eln.main(["--root", str(self.root), "export", "--experiment", "TSTe0001", "--out", str(out)])
        self.assertIn("Papers/L_Tester-2022.md", out.read_text(encoding="utf-8"))
        self.assertIn("Papers/L_Tester-2022.md", self.tool("export_notes", {"experiment_ids": ["TSTe0001"]})["markdown"])
        self.assertEqual(self.tool("notebook_overview")["papers"], [{"id": "L_Tester-2022", "title": "SNRPB stays on chromatin", "year": "2022"}])
        app = eln_web.App(self.root)
        self.assertIn("/note/L_Tester-2022", app.papers())
        self.assertIn("SNRPB stays on chromatin", app.note("L_Tester-2022"))
        self.check()

    def test_a_folder_of_pdfs(self):
        (self.pdfs / "sub").mkdir()
        files = {"one.pdf": pdf("10.5555/open.1"), "sub/two.pdf": pdf("10.5555/gone.3"), "copy of one.pdf": pdf("10.5555/open.1"), "scan.pdf": pdf(), "PMID_22222222.pdf": pdf(), "broken.pdf": b"\x00\xff"}
        for name, data in files.items():
            (self.pdfs / name).write_bytes(data)
        (self.root / "Papers" / "chem.pdf").write_bytes(pdf("10.5555/chem.4"))
        self.assertEqual(self.tool("read_paper")["files"], sorted([*files, "chem.pdf"]))
        r = self.tool("add_paper", {"all_files": True})
        # in the order of the file names: the first PDF of a paper is the one its record names
        self.assertEqual([(m["file"], m["id"]) for m in r["made"]], [("PMID_22222222.pdf", "L_Tester-2022"), ("chem.pdf", "L_Chemist-1994"),
                                                                     ("copy of one.pdf", "L_Tester-2022b"), ("sub/two.pdf", "L_Reader-2020")])
        self.assertEqual([x["file"] for x in r["already"]], ["one.pdf"])
        self.assertEqual(sorted(x["file"] for x in r["not_made"]), ["broken.pdf", "scan.pdf"])
        self.assertEqual({n: (self.pdfs / n).read_bytes() for n in files}, files)   # the folder is only read
        self.assertEqual(sorted(p.name for p in self.pdfs.rglob("*") if p.is_file()), sorted(Path(n).name for n in files))
        # one that has no DOI in it, given by hand
        self.assertEqual(self.tool("add_paper", {"file": "scan.pdf", "paper": "10.5555/chem.4"})["id"], "L_Chemist-1994")
        self.assertIn("no DOI", self.tool("add_paper", {"file": "scan.pdf"}, code=1))
        self.assertIn("there is no PDF", self.tool("add_paper", {"file": "../../etc/passwd"}, code=1))
        self.check()

    def test_a_protocol_from_the_methods(self):
        self.tool("add_paper", {"paper": "11111111"})
        self.tool("add_paper", {"paper": "22222222"})
        self.assertEqual(self.tool("read_paper", {"id": "L_Tester-2022"})["methods"], ["Cell fractionation", "Western blotting"])
        self.assertIn("anti-SNRPB", self.tool("read_paper", {"id": "L_Tester-2022", "section": "western blotting"})["text"])
        self.assertIn("Its headings are", self.tool("read_paper", {"id": "L_Tester-2022", "section": "Nothing"}, code=1))
        r = self.tool("convert_protocol", {"paper": "L_Tester-2022", "section": "Cell fractionation"})
        self.assertEqual(r["id"], "P_Cell-fractionation-Tester-2022")
        note = self.text(r["path"])
        for words in ("references: [L_Tester-2022, 10.5555/open.1]", "As published in L_Tester-2022: Tester A, Second B.", "Cells were lysed in 10 mM Tris, 1.5 mM MgCl₂ for 10 min & spun at 1,500 × g.\n\nPellets were washed twice."):
            self.assertIn(words, note)
        self.assertNotIn("anti-SNRPB", note)
        self.assertIn("one of: Cell fractionation; Western blotting", self.tool("convert_protocol", {"paper": "L_Tester-2022"}, code=1))
        self.assertIn("not open access", self.tool("convert_protocol", {"paper": "L_Tester-2022b", "section": "x"}, code=1))
        self.assertEqual(self.tool("read_note", {"id": "L_Tester-2022"})["used_in"], [r["id"]])
        self.check()

    def test_a_paper_of_the_labs_own(self):
        r = self.tool("create_manuscript", {"doi": "10.5555/open.1"})
        self.assertEqual((r["id"], r["legends"], r["full_text"]), ("M_Tester-2022", 1, "Manuscripts/M_Tester-2022/1-text/M_Tester-2022_published_20220105.md"))
        note = self.text(r["path"])
        for words in ("status: published", "lead_author: Ana Tester", "authors: [Tester A, Second B]", "journal: Journal of Tests", "date_submitted: 2021-02-03", "date_accepted: 2021-11-14", "doi: 10.5555/open.1",
                      "## Figure legends\n\n**Figure 1. Retention of SNRPB.**\n\n(A) Blot. n = 3.", "Data are at GEO.", "We tested H₂O at 10⁻³ M."):
            self.assertIn(words, note)
        self.assertIn("M_Tester-2022 is the record of that paper already", self.tool("create_manuscript", {"doi": "11111111"}, code=1))
        self.assertIn('"name"', self.tool("create_manuscript", {}, code=1))
        self.check()   # nothing is asked of it that a paper from before the notebook cannot have
        self.assertEqual(self.tool("check_notebook")["warnings"], 0)

    def test_a_service_that_cannot_be_reached(self):
        self.service.__exit__()
        self.assertIn("could not be reached", self.tool("add_paper", {"paper": "11111111"}, code=1))
        self.assertEqual(list((self.root / "Papers").glob("L_*")), [])

    def test_the_folder_setting(self):
        env = {**os.environ, "HOME": str(self.tmp), "USERPROFILE": str(self.tmp), "AI_ELN_CONFIG": str(self.tmp / "cfg.json")}
        run = lambda *a: subprocess.run([sys.executable, str(REPO_ROOT / "scripts" / "eln.py"), "init", "--root", str(self.root), "--initials", "TST", "--researcher", "Test Er", "--yes", *a], capture_output=True, text=True, env=env)  # noqa: E731
        p = run("--papers", str(self.pdfs))
        self.assertEqual(p.returncode, 0, p.stderr)
        saved = next(f for f in (self.tmp / "cfg.json", self.tmp / ".ai_eln.json") if f.exists())
        self.assertEqual(json.loads(saved.read_text(encoding="utf-8"))["papers"], str(self.pdfs))
        self.assertIn("there is no folder", run("--papers", str(self.tmp / "nope")).stderr)
        run("--papers", "")
        self.assertNotIn("papers", json.loads(saved.read_text(encoding="utf-8")))


if __name__ == "__main__":
    unittest.main()
