"""
Protocols kept as plain files (Word, PDF, text) in Protocols/ or in one other folder: the same list, the same copies and
the same check messages from scripts/eln.py and from the JavaScript library, and the launcher page. The folder itself is
never changed.
"""
import base64
import io
import json
import os
import shutil
import subprocess
import sys
import tempfile
import unittest
import zipfile
from pathlib import Path

from tests.test_mcp import NODE, REPO_ROOT

DOCX = b"PK\x03\x04 not a real document \x00\xff"


NS = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"'
STYLES = f'<w:styles {NS}><w:style w:styleId="Title"><w:name w:val="Title"/></w:style><w:style w:styleId="H1"><w:name w:val="heading 1"/></w:style></w:styles>'
NUMBERING = (f'<w:numbering {NS}><w:abstractNum w:abstractNumId="0"><w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%1."/></w:lvl>'
             '<w:lvl w:ilvl="1"><w:start w:val="1"/><w:numFmt w:val="lowerLetter"/><w:lvlText w:val="%2)"/></w:lvl></w:abstractNum>'
             '<w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num>'
             '<w:num w:numId="2"><w:abstractNumId w:val="0"/><w:lvlOverride w:ilvl="0"><w:startOverride w:val="1"/></w:lvlOverride></w:num></w:numbering>')

SUP, SUB = ('<w:vertAlign w:val="%sscript"/>' % x for x in ("super", "sub"))
SYM = '<w:rFonts w:ascii="Symbol" w:hAnsi="Symbol"/>'


def run(text, props=""):
    return f'<w:r><w:rPr>{props}</w:rPr><w:t xml:space="preserve">{text}</w:t></w:r>'


def para(text, style="", num=None, bold=False):
    props = (f'<w:pStyle w:val="{style}"/>' if style else "") + (f'<w:numPr><w:ilvl w:val="{num[1]}"/><w:numId w:val="{num[0]}"/></w:numPr>' if num else "")
    return f'<w:p><w:pPr>{props}</w:pPr>{run(text, "<w:b/>" if bold else "")}</w:p>'


def cell(text):
    return f"<w:tc>{para(text)}</w:tc>"


def word(body, numbering=NUMBERING):
    """The parts of a .docx that matter, zipped the way Word does."""
    out = io.BytesIO()
    with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as z:
        z.writestr("[Content_Types].xml", "<Types/>")
        z.writestr("word/document.xml", f'<?xml version="1.0"?><w:document {NS}><w:body>{body}<w:sectPr/></w:body></w:document>')
        z.writestr("word/styles.xml", STYLES)
        z.writestr("word/numbering.xml", numbering)
    return out.getvalue()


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
        self.assertEqual((r["id"], r["files"][0]["text"]), ("P_qPCR", "95 C, 60 C"))
        r = self.tool(self.books[1], "read_protocol", {"id": "P_Western-blot-v3"})
        self.assertEqual([Path(f["file"]).suffix for f in r["files"]], [".docx", ".pdf"])
        self.assertTrue(Path(r["files"][0]["file"]).is_file())
        self.assertIn("there is no protocol file", self.tool(self.books[1], "read_protocol", {"id": "../../etc/passwd"}, code=1))
        self.assertIn("P_Mice-Freezing", self.tool(self.books[1], "notebook_overview", {})["protocol_files"])

    def convert(self, root, body, name="Cell lysis.docx", numbering=NUMBERING, **args):
        data = word(body, numbering)
        return self.tool(root, "convert_protocol", {"base64": base64.b64encode(data).decode(), "original_name": name, **args})

    @unittest.skipIf(NODE is None, "node not available")
    def test_a_word_file_becomes_a_record_that_says_the_same(self):
        root = self.books[1]
        r = self.convert(root, "".join([
            para("Cell lysis", style="Title"), para("Made by J. Roth"), para("Buffers", style="H1"),
            f"<w:p>{run('2 x 10')}{run('6', SUP)}{run(' cells in H')}{run('2', SUB)}{run('O, 37 ')}{run('o', SUP)}{run('C')}</w:p>",
            f"<w:p>{run('Add 5 ')}{run('m', SYM)}{run('L and 3 ')}<w:r><w:sym w:font='Symbol' w:char='F06D'/></w:r>{run('g &lt; 1 &amp; &gt; 0')}</w:p>",
            "<w:tbl><w:tr>" + cell("Salt") + cell("mM | x") + "</w:tr><w:tr>" + cell("NaCl") + cell("150") + "</w:tr></w:tbl>",
            para("Procedure", bold=True), para("Thaw.", num=(1, 0)), para("Spin.", num=(1, 0)), para("on ice", num=(1, 1)), para("at 4 C", num=(1, 1)),
            para("&gt; 90 % must be alive."), para("Lyse.", num=(1, 0)), para("Again.", num=(2, 0)),
            f"<w:p><w:del><w:r><w:delText>old</w:delText></w:r></w:del>{run('kept')}<w:ins>{run(' new')}</w:ins>{run('never do this', '<w:strike/>')}<w:r><w:drawing><a:blip/></w:drawing></w:r></w:p>",
            para("Storage", style="H1"), para("At 4 C."), para("Trouble-shooting", style="H1"), para("Troubleshooting", style="H1"), para("Clumps: more DNase."),
        ]))
        self.assertEqual((r["id"], r["extra"]), ("P_Cell-lysis", ["Protocols/P_Cell-lysis.docx"]))
        self.assertEqual(r["notes"], ["1 picture was left out.", "Crossed-out text is kept between ~~ and ~~.",
                                      "The file has tracked changes: text marked as deleted was left out, text marked as added was kept."])
        note = (root / r["path"]).read_text(encoding="utf-8")
        self.assertIn("title: Cell lysis\n", note)
        body = note.split("## Purpose")[1].split("## Change log")[0]
        self.assertEqual(body.strip(), """## Materials

### Buffers

2 x 10\u2076 cells in H\u2082O, 37 \u00b0C

Add 5 \u00b5L and 3 \u00b5g < 1 & > 0

| Salt | mM \\| x |
|---|---|
| NaCl | 150 |

## Procedure

Made by J. Roth

1. Thaw.
2. Spin.
   - a) on ice
   - b) at 4 C

\\> 90 % must be alive.

3. Lyse.
1. Again.

kept new~~never do this~~

### Storage

At 4 C.

### Trouble-shooting

## Known failure modes / troubleshooting

Clumps: more DNase.""")
        self.assertIn("made from `Cell lysis.docx`", note)
        self.assertIn(" 0 errors, 0 warnings", self.eln(root, "validate"))
        # the record is now what the ID means, and an experiment gets the record's copy
        made = self.tool(root, "create_experiment", {"title": "Uses it", "protocol": "cell lysis"})
        self.assertTrue(made["extra"][0].endswith(".md"))
        self.assertIn("already exists", self.tool(root, "convert_protocol", {"id": "P_Cell-lysis"}, code=1))

    @unittest.skipIf(NODE is None, "node not available")
    def test_what_cannot_be_converted_is_refused_and_leaves_nothing(self):
        root = self.books[1]
        before = self.tree(root)
        b64 = lambda b: base64.b64encode(b).decode()  # noqa: E731
        for args, words in (({"id": "P_Harvest"}, "cannot be converted"), ({"id": "P_Mice-Freezing"}, "not a Word file"), ({"id": "nope"}, "there is no protocol file"),
                            ({"base64": b64(b"\xd0\xcf\x11\xe0"), "original_name": "x.docx"}, "password"), ({"base64": b64(b"x"), "original_name": "x.doc"}, "save it as .docx"),
                            ({"base64": b64(word("<w:p/>")), "original_name": "scan.docx"}, "there is no text"), ({}, "give"),
                            ({"base64": b64(b"a"), "original_name": "../../\u4e2d.txt"}, "a protocol name is")):
            self.assertIn(words, self.tool(root, "convert_protocol", args, code=1), args)
        self.assertEqual(self.tree(root), before)

    @unittest.skipIf(NODE is None, "node not available")
    def test_text_files_and_an_id_that_is_nearly_a_records(self):
        root = self.books[1]
        (self.folder / "RNA extraction.txt").write_bytes("RNA\r\nMaterials:\r\nTRIzol 5 \u00b5L\r\nSteps\r\n1) Lyse.\r\n2) Spin.\r\n".encode("cp1252"))
        self.assertTrue((root / "Protocols" / "P_RNAextraction.md").is_file())
        self.assertEqual(self.tool(root, "read_protocol", {"id": "P_RNA-extraction"})["id"], "P_RNA-extraction")
        r = self.tool(root, "convert_protocol", {"id": "P_RNA-extraction"})
        note = (root / r["path"]).read_text(encoding="utf-8")
        self.assertIn("# RNA\n", note)
        self.assertIn("## Materials\n\nTRIzol 5 \u00b5L\n\n## Procedure\n\n1. Lyse.\n2. Spin.\n", note)

    @unittest.skipIf(NODE is None, "node not available")
    def test_a_whole_folder_becomes_records(self):
        """Every Word and text file that has no record; one that cannot be read does not stop the others."""
        root = self.tmp / "all"
        (root / "Protocols").mkdir(parents=True)
        (root / "Experiments").mkdir()
        (self.folder / "Lysis.docx").write_bytes(word(para("Lysis", "Title") + para("Procedure", "H1") + para("Add 10 ml.", num=(1, 0))))
        (self.folder / "Empty.txt").write_bytes(b"Materials\n\nTris\n")
        before = {p: p.read_bytes() for p in self.folder.rglob("*") if p.is_file()}
        self.tool(root, "convert_protocol", {"id": "P_qPCR"})
        r = self.tool(root, "convert_protocol", {"all": True})
        made = {m["id"]: m["from"] for m in r["made"]}
        self.assertEqual(made.get("P_Lysis"), "Lysis.docx", r)
        self.assertNotIn("P_qPCR", made)          # it has a record
        self.assertIn("Western blot v3.docx", {x["file"] for x in r["not_made"]}, r)   # a damaged Word file
        self.assertIn("R\u00e9sum\u00e9 (2).md", {x["file"] for x in r["not_made"]})   # a heading and nothing else
        self.assertTrue(all(x["why"] for x in r["not_made"]))
        self.assertIn("P_Empty", {x["id"] for x in r["look_at"]})   # nothing was found for the procedure
        self.assertNotIn("P_Lysis", {x["id"] for x in r["look_at"]})
        self.assertIn("1. Add 10 ml.", (root / "Protocols" / "P_Lysis.md").read_text(encoding="utf-8"))
        index = (root / "Inventory" / "protocols.csv").read_text(encoding="utf-8")
        self.assertTrue(all(i in index for i in [*made, "P_qPCR"]), index)
        self.assertEqual({p: p.read_bytes() for p in self.folder.rglob("*") if p.is_file()}, before)
        # a second time there is nothing left to make
        self.assertEqual(self.tool(root, "convert_protocol", {"all": True})["made"], [])


if __name__ == "__main__":
    unittest.main()
