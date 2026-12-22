"""
Protocols kept as plain files (Word, PDF, text) in Protocols/ or in one other folder: the same list, the same copies and
the same check messages from scripts/eln.py and from the JavaScript library, and the launcher page. The folder itself is
never changed.
"""
import json
import os
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

from tests.test_mcp import NODE, REPO_ROOT

DOCX = b"PK\x03\x04 not a real document \x00\xff"


class TestProtocolFiles(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self._tmp.cleanup)
        self.tmp = Path(self._tmp.name).resolve()
        self.folder = self.tmp / "Lab protocols"
        for rel, data in {
            "Western blot v3.docx": DOCX, "Western blot v3.pdf": b"%PDF-1.4", "P_qPCR.txt": b"95 C, 60 C\n", "R\u00e9sum\u00e9 (2).md": b"# Steps\n",
            "Cells/Freezing.docx": b"a", "Mice/Freezing.docx": b"b", "Cells/deep/er/still/x/y/Too deep.docx": b"c", "~$stern blot v3.docx": b"lock",
            ".hidden.docx": b"h", "README.md": b"r", "scan.czi": b"z", "Ana/notebook.md": b"n", "Ana/Experiments/thing.docx": b"t", "Harvest.DOCX": b"H",
        }.items():
            (self.folder / rel).parent.mkdir(parents=True, exist_ok=True)
            (self.folder / rel).write_bytes(data)
        self.config = self.tmp / "settings.json"
        self.books = [self.tmp / "py", self.tmp / "js"]
        for b in self.books:
            shutil.copytree(REPO_ROOT / "sandbox" / "alex", b)
            (b / "Protocols" / "Harvest.pdf").write_bytes(b"own")
        self.eln(None, "init", "--yes", "--initials", "ALX", "--researcher", "Alex Example", "--root", str(self.books[0]), "--protocols", str(self.folder))

    def env(self):
        env = {k: v for k, v in os.environ.items() if not k.startswith("AI_ELN_")}
        return dict(env, AI_ELN_CONFIG=str(self.config), PYTHONIOENCODING="utf-8")

    def eln(self, root, *args, code=0):
        out = subprocess.run([sys.executable, str(REPO_ROOT / "scripts" / "eln.py"), *(["--root", str(root)] if root else []), *args],
                             capture_output=True, text=True, encoding="utf-8", env=self.env())
        self.assertEqual(out.returncode, code, out.stderr + out.stdout)
        return out.stdout + out.stderr

    def tool(self, root, name, args, code=0):
        out = subprocess.run([NODE, str(REPO_ROOT / "mcp" / "call.mjs"), "--root", str(root), name, json.dumps(args)],
                             capture_output=True, text=True, encoding="utf-8", env=self.env())
        self.assertEqual(out.returncode, code, out.stderr)
        return json.loads(out.stdout) if code == 0 else out.stderr

    def tree(self, root):
        return {p.relative_to(root).as_posix(): p.read_bytes() for p in root.rglob("*") if p.is_file()}

    def test_the_setting_is_kept_changed_and_refused(self):
        self.assertEqual(json.loads(self.config.read_text(encoding="utf-8"))["protocols"], str(self.folder))
        self.eln(None, "init", "--yes")
        self.assertIn("protocols", json.loads(self.config.read_text(encoding="utf-8")))
        self.assertIn("there is no folder", self.eln(None, "init", "--yes", "--protocols", str(self.tmp / "nope"), code=1))
        self.eln(None, "init", "--yes", "--protocols", "")
        self.assertNotIn("protocols", json.loads(self.config.read_text(encoding="utf-8")))

    @unittest.skipIf(NODE is None, "node not available")
    def test_python_and_javascript_agree_and_the_folder_is_not_changed(self):
        before = self.tree(self.folder)
        code = "import sys, json; sys.path.insert(0, 'scripts'); import eln; from pathlib import Path\n" \
               "print(json.dumps([[a, b.as_posix()] for a, b in eln.protocol_files(Path(sys.argv[1]))]))"
        out = subprocess.run([sys.executable, "-c", code, str(self.books[0])], capture_output=True, text=True, cwd=REPO_ROOT, env=self.env())
        py = [[a, b.removeprefix(self.books[0].as_posix() + "/")] for a, b in json.loads(out.stdout)]
        js = [[p["id"], p["file"]] for p in self.tool(self.books[0], "read_protocol", {})["protocols"]]
        self.assertEqual(py, js, out.stderr)
        self.assertEqual([a for a, _ in py], ["P_Harvest", "P_Cells-Freezing", "P_Mice-Freezing", "P_qPCR", "P_Resume-2", "P_Western-blot-v3", "P_Western-blot-v3"])
        self.assertEqual(py[0][1], "Protocols/Harvest.pdf", "the notebook's own file wins over the folder's")

        asked = "western blot v3, P_CellularFractionation, qpcr"
        self.eln(self.books[0], "new", "experiment", "--title", "From files", "--protocol", asked)
        made = self.tool(self.books[1], "create_experiment", {"title": "From files", "protocol": asked})
        self.assertEqual(made["warnings"], [])
        a, b = (self.tree(r) for r in self.books)
        a.pop("AGENTS.md")   # written by init, which only the first notebook went through
        self.assertEqual({k: v for k, v in a.items() if b.get(k) != v}, {})
        self.assertEqual(a.keys(), b.keys())
        copies = {Path(p).name.rsplit("_", 1)[0] + Path(p).suffix: v for p, v in a.items() if "From-files/1-notes/" in p and "_P_" in p}
        new = made["id"]
        self.assertEqual(copies[f"{new}_P_Western-blot-v3.docx"], DOCX)
        self.assertEqual({k for k in copies}, {f"{new}_P_Western-blot-v3.docx", f"{new}_P_Western-blot-v3.pdf", f"{new}_P_CellularFractionation.md", f"{new}_P_qPCR.txt"})
        note = next(v for p, v in a.items() if p.endswith(f"/{new}.md")).decode()
        self.assertIn("protocols: [P_Western-blot-v3, P_CellularFractionation, P_qPCR]", note)

        # without the folder the copy in the experiment still answers for the protocol
        self.eln(None, "init", "--yes", "--protocols", "")
        for book in self.books:
            self.assertNotIn("P_Western-blot-v3", self.eln(book, "validate"))
            self.assertNotIn("P_Western-blot-v3", json.dumps(self.tool(book, "check_notebook", {})))
        self.assertIn("not found in Protocols/", " ".join(self.tool(self.books[1], "create_experiment", {"title": "Later", "protocol": "western blot v3"})["warnings"]))
        self.assertEqual(self.tree(self.folder), before)

    @unittest.skipIf(NODE is None, "node not available")
    def test_an_assistant_reads_the_text_ones_and_learns_where_the_others_are(self):
        r = self.tool(self.books[1], "read_protocol", {"id": "qpcr"})
        self.assertEqual((r["id"], r["files"][0]["text"]), ("P_qPCR", "95 C, 60 C\n"))
        r = self.tool(self.books[1], "read_protocol", {"id": "P_Western-blot-v3"})
        self.assertEqual([Path(f["file"]).suffix for f in r["files"]], [".docx", ".pdf"])
        self.assertTrue(Path(r["files"][0]["file"]).is_file())
        self.assertIn("there is no protocol file", self.tool(self.books[1], "read_protocol", {"id": "../../etc/passwd"}, code=1))
        self.assertIn("P_Mice-Freezing", self.tool(self.books[1], "notebook_overview", {})["protocol_files"])


if __name__ == "__main__":
    unittest.main()
