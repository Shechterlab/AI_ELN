"""
A public dataset by its accession number: looked up, downloaded into an experiment, and listed with its source.
The archives are replaced by tests/archive_service.py, so nothing here uses the internet.
"""
import hashlib
import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

from tests import archive_service as archive
from tests.test_mcp import NODE, REPO_ROOT

sys.path.insert(0, str(REPO_ROOT / "scripts"))
import eln  # noqa: E402


@unittest.skipUnless(NODE, "needs Node")
class TestDatasets(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.tmp = Path(tmp.name).resolve()
        self.root = self.tmp / "nb"
        self.root.mkdir()
        self.service = archive.Archive().__enter__()
        self.addCleanup(self.service.__exit__)
        eln.ensure_vault_dirs(self.root)
        eln.claim_notebook(self.root, "TST", "Test Er")
        self.exp = self.tool("create_experiment", {"title": "Reanalysis"})["id"]
        self.folder = next((self.root / "Experiments").glob("TSTe0001_*"))

    def tool(self, name, args=None, code=0, today="2026-10-03"):
        env = {k: v for k, v in os.environ.items() if not k.startswith("AI_ELN") and "proxy" not in k.lower()}
        env.update(AI_ELN_PAPER_SERVICE=self.service.url, AI_ELN_CONFIG=str(self.tmp / "none.json"), HOME=str(self.tmp))
        p = subprocess.run([NODE, str(REPO_ROOT / "mcp" / "call.mjs"), "--root", str(self.root), "--today", today, name, json.dumps(args or {})], capture_output=True, text=True, encoding="utf-8", env=env)
        self.assertEqual(p.returncode, code, p.stdout + p.stderr)
        return json.loads(p.stdout) if code == 0 else p.stderr

    def raw(self, acc):
        d = self.folder / "2-data_raw" / acc
        return {p.name: p.read_bytes() for p in d.iterdir()} if d.exists() else {}

    def note(self):
        return (self.folder / "1-notes" / "TSTe0001.md").read_text(encoding="utf-8")

    def check(self):
        self.assertEqual([i.message for i in eln.validate_vault(eln.load_vault(self.root))], ["'project' is empty", "'protocols' is empty"])  # nothing about the new files

    def test_looking_up_saves_nothing(self):
        before = sorted(p for p in self.root.rglob("*"))
        d = self.tool("get_dataset", {"accession": "see https://www.ncbi.nlm.nih.gov/geo/query/acc.cgi?acc=gse900001 please"})
        self.assertEqual((d["accession"], d["archive"], d["title"], d["organism"], d["date"], d["pmid"]), ("GSE900001", "GEO", "Test of H2A | methylation", "Homo sapiens", "Jul 05 2016", "11111111"))
        self.assertEqual([(f["name"], f["bytes"]) for f in d["files"]], [("GSE900001_series_matrix.txt.gz", len(archive.MATRIX)), ("GSE900001_counts.txt.gz", len(archive.TABLE)), ("filelist.txt", None)])
        self.assertIn("SRP900001", " ".join(d["notes"]))
        self.assertEqual(sorted(p for p in self.root.rglob("*")), before)

    def test_each_archive(self):
        for acc, name, data in (("GSM900001", "GSM900001_a.txt.gz", archive.TABLE), ("SRR900002", "SRR900002.fastq.gz", archive.READS[2]), ("encsr001aaa", "ENCFF001AAA.bed.gz", archive.PEAKS),
                                ("PXD900001", "result.mztab.gz", archive.MZTAB), ("9tst", "9TST.cif", archive.CIF)):
            with self.subTest(acc):
                r = self.tool("get_dataset", {"accession": acc, "id": self.exp, "all_files": True})
                self.assertEqual((r["added"], r["bytes"]), ([name], len(data)))
                self.assertEqual(self.raw(acc.upper()), {name: data})
        self.check()

    def test_files_go_in_unchanged_with_their_source(self):
        r = self.tool("get_dataset", {"accession": "PRJNA900001", "id": self.exp, "files": ["SRR900001_1.fastq.gz"]})
        self.assertEqual(self.raw("PRJNA900001"), {"SRR900001_1.fastq.gz": archive.READS[0]})
        source = (self.root / r["source"]).read_text(encoding="utf-8")
        for part in ("Reads of a test", "Homo sapiens", "2016-07-05", "The archive listed 3 files on 2026-10-03", hashlib.md5(archive.READS[0]).hexdigest() + " (as the archive gives it)",
                     "<https://ftp.sra.ebi.ac.uk/vol1/fastq/SRR900001/SRR900001_1.fastq.gz>", r"H2A \| me"):
            self.assertIn(part, source)
        first = next(x for x in source.splitlines() if x.startswith("| `SRR900001_1"))
        # another day, the rest: the first file is not asked for again and keeps its row; Methods says it once
        asked = len(self.service.asked)
        r = self.tool("get_dataset", {"accession": "PRJNA900001", "id": self.exp, "all_files": True}, today="2026-10-09")
        self.assertEqual((r["added"], r["there"]), (["SRR900001_2.fastq.gz", "SRR900002.fastq.gz"], ["SRR900001_1.fastq.gz"]))
        self.assertFalse([p for _, p in self.service.asked[asked:] if "SRR900001_1" in p])
        source = (self.root / r["source"]).read_text(encoding="utf-8")
        self.assertIn(first, source)
        self.assertEqual(source.count("| `SRR"), 3)
        self.assertEqual(self.note().count("2-data_raw/PRJNA900001/"), 1)
        self.assertIn("## Methods\n\nPublic dataset [PRJNA900001](https://www.ebi.ac.uk/ena/browser/view/PRJNA900001)", self.note())
        self.check()

    def test_a_broken_download_is_not_kept(self):
        err = self.tool("get_dataset", {"accession": "ERR900009", "id": self.exp, "all_files": True}, code=1)
        self.assertIn("does not have the checksum", err)
        self.service.cut = 100
        err = self.tool("get_dataset", {"accession": "GSE900001", "id": self.exp, "files": ["GSE900001_series_matrix.txt.gz", "GSE900001_counts.txt.gz"]}, code=1)
        self.assertIn("GSE900001_counts.txt.gz", err)
        self.assertEqual((self.raw("ERR900009"), list(self.raw("GSE900001"))), ({}, ["GSE900001_series_matrix.txt.gz"]))
        self.service.cut = None
        self.assertEqual(self.tool("get_dataset", {"accession": "GSE900001", "id": self.exp, "all_files": True})["added"], ["GSE900001_counts.txt.gz", "filelist.txt"])
        self.check()

    def test_a_different_file_with_that_name_is_never_replaced(self):
        d = self.folder / "2-data_raw" / "SRR900002"
        d.mkdir(parents=True)
        (d / "SRR900002.fastq.gz").write_bytes(b"mine")
        self.assertIn("It was not changed", self.tool("get_dataset", {"accession": "SRR900002", "id": self.exp, "all_files": True}, code=1))
        self.assertEqual(self.raw("SRR900002"), {"SRR900002.fastq.gz": b"mine"})

    def test_what_is_refused(self):
        for args, words in (({"accession": "GSE999999"}, "no public dataset GSE999999"), ({"accession": "SRR999999"}, "no public dataset"), ({"accession": "hello"}, "is not an accession number"),
                            ({"accession": "2026"}, "is not an accession number"), ({"accession": "E-MTAB-900"}, "arrayexpress/studies/E-MTAB-900"), ({"accession": "ENCSR999AAA"}, "https://www.encodeproject.org/ENCSR999AAA"),
                            ({"accession": "GSE900001", "all_files": True}, 'give "id"'), ({"accession": "GSE900001", "id": "TSTe0009", "all_files": True}, "no experiment TSTe0009"),
                            ({"accession": "GSE900001", "id": self.exp, "files": ["../x"]}, "has no file ../x")):
            with self.subTest(args):
                self.assertIn(words, self.tool("get_dataset", args, code=1))

    def test_the_checksum_code(self):
        script = """import { Md5 } from './docs/app/lib/md5.js'; import { createHash } from 'node:crypto';
          for (let n = 0; n < 200; n++) { const b = Buffer.from(Array.from({ length: n }, (_, i) => (i * 7 + n) & 255)); const h = new Md5();
            for (let i = 0; i < n; i += 13) h.update(b.subarray(i, i + 13));
            if (h.hex() !== createHash('md5').update(b).digest('hex')) throw new Error('length ' + n); }"""
        p = subprocess.run([NODE, "--input-type=module", "-e", script], cwd=REPO_ROOT, capture_output=True, text=True)
        self.assertEqual(p.returncode, 0, p.stderr)


if __name__ == "__main__":
    unittest.main()
