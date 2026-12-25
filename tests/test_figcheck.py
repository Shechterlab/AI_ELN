"""
A figure against the limits of a journal. The files are written here piece by piece, so that the size of every
letter, line and picture in them is known.
"""
import base64
import json
import os
import re
import struct
import subprocess
import sys
import tempfile
import unittest
import zlib
from pathlib import Path

from tests.test_mcp import NODE, REPO_ROOT

sys.path.insert(0, str(REPO_ROOT / "scripts"))
import eln  # noqa: E402

MM = 72 / 25.4


def png(width, height):
    chunk = lambda kind, data: struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data))  # noqa: E731
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", width, height, 8, 0, 0, 0, 0)) + chunk(b"IDAT", zlib.compress(b"\0" * (width + 1) * height)) + chunk(b"IEND", b"")


def tiff(width, height, order="<"):
    tags = struct.pack(order + "HHIHH", 256, 3, 1, width, 0) + struct.pack(order + "HHII", 257, 4, 1, height)
    return {"<": b"II", ">": b"MM"}[order] + struct.pack(order + "HI", 42, 8) + struct.pack(order + "H", 2) + tags + struct.pack(order + "I", 0)


def pdf(content, size=(85, 60), page="", objects=(), pack="flate", trailer=""):
    """A PDF of one page. Objects 1 to 4 are the catalog, the pages, the page and its drawing; `objects` start at 5."""
    data = content.encode("latin-1")
    dic = ""
    if pack == "flate":
        data, dic = zlib.compress(data), "/Filter /FlateDecode"
    elif pack == "85":
        data, dic = base64.a85encode(zlib.compress(data)) + b"~>", "/Filter [/ASCII85Decode /FlateDecode]"
    elif pack == "unknown":
        dic = "/Filter /LZWDecode"
    box = "[0 0 %.3f %.3f]" % (size[0] * MM, size[1] * MM)
    plain = [b"<</Type /Catalog /Pages 2 0 R>>", b"<</Type /Pages /Kids [3 0 R] /Count 1 /MediaBox " + box.encode() + b">>", ("<</Type /Page /Parent 2 0 R /Contents 4 0 R %s>>" % page).encode(),
             f"<<{dic} /Length {len(data)}>>\nstream\n".encode() + data + b"\nendstream", *[o if isinstance(o, bytes) else o.encode("latin-1") for o in objects]]
    return b"%PDF-1.5\n" + b"".join(b"%d 0 obj\n%s\nendobj\n" % (i + 1, o) for i, o in enumerate(plain)) + b"trailer <</Root 1 0 R %s>>\n%%%%EOF\n" % trailer.encode()


def stream(dic, data):
    return f"<<{dic} /Length {len(data)}>>\nstream\n".encode() + data + b"\nendstream"


SVG = '<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" %s>%s</svg>'


@unittest.skipUnless(NODE, "needs Node")
class TestMeasuring(unittest.TestCase):
    """Every file in one run of Node: { name: bytes } in, measurements out."""

    @classmethod
    def setUpClass(cls):
        font = "<</Type /Font /Subtype /Type0 /ToUnicode 6 0 R>>"
        cmap = zlib.compress(b"begincmap 1 beginbfchar <0001> <0054> endbfchar 1 beginbfrange <0002> <0004> <0061> endbfrange endcmap")
        form = b"q 0.5 0 0 0.5 0 0 cm 1 w 0 0 m 9 9 l S BT /F1 10 Tf (in a form) Tj ET Q"
        cls.files = {
            "plain.pdf": pdf("BT /F1 7 Tf (Seven) Tj 0 -9 Td (more) Tj ET q 2 0 0 2 0 0 cm 0.25 w 0 0 m 5 5 l S BT /F1 2.5 Tf (five) Tj ET Q 0.75 w 1 1 3 3 re s"),
            "matrix.pdf": pdf("BT /F1 1 Tf 6 0 0 6 10 10 Tm [(Spa) -20 (ced) -400 (out)] TJ 0 5 -5 0 1 1 Tm (turned) Tj 3 Tr 1 0 0 1 0 0 Tm (hidden) Tj ET 0 0 m 1 1 l n 4 w 0 0 5 5 re f"),
            "words.pdf": pdf("BT /F1 8 Tf <0001000200030004> Tj ET", page="/Resources <</Font <</F1 5 0 R>>>>", objects=[font, stream("/Filter /FlateDecode", cmap)]),
            "form.pdf": pdf("q 1 0 0 1 5 5 cm /X1 Do Q /G1 gs 0 0 m 1 1 l S", page="/Resources <</XObject <</X1 5 0 R>> /ExtGState <</G1 <</LW 0.3>>>>>>", objects=[stream("/Type /XObject /Subtype /Form /BBox [0 0 9 9] /Matrix [2 0 0 2 0 0]", form)]),
            "image.pdf": pdf("q 144 0 0 72 0 0 cm /I1 Do Q q 72 0 0 72 0 0 cm BI /W 100 /H 1 /BPC 8 /CS /G ID " + "S w Tf" * 9 + " EI Q 1 w 0 0 m 1 1 l S", page="/Resources <</XObject <</I1 5 0 R>>>>",
                             objects=[stream("/Type /XObject /Subtype /Image /Width 600 /Height 300", b"x")]),
            "ascii85.pdf": pdf("BT /F1 9 Tf (nine) Tj ET", pack="85"),
            "unknown.pdf": pdf("BT /F1 9 Tf (nine) Tj ET", pack="unknown"),
            "protected.pdf": pdf("BT /F1 9 Tf (nine) Tj ET", trailer="/Encrypt 9 0 R"),
            "turned.pdf": pdf("BT /F1 9 Tf (nine) Tj ET", page="/Rotate 90"),
            "cropped.pdf": pdf("BT /F1 9 Tf (nine) Tj ET", page="/CropBox [0 0 144 72]"),
            # the page is replaced by one inside a packed object, as an incremental save writes it
            "objects.pdf": pdf("BT /F1 9 Tf (nine) Tj ET", size=(50, 40)).replace(b"trailer", b"9 0 obj\n" + stream("/Type /ObjStm /N 2 /First 10 /Filter /FlateDecode", zlib.compress(b"7 0 3 10  <</a (b)>><</Type /Page /MediaBox [0 0 72 144] /Contents 4 0 R>>")) + b"\nendobj\ntrailer"),
            "not.pdf": b"hello",
            "mm.svg": SVG % ('width="85mm" height="40mm" viewBox="0 0 850 400"', '<text font-size="30">Aa<tspan style="font-size:15px">b &amp; c</tspan></text><path stroke="black" stroke-width="2" d="M0 0"/><path d="M0 0"/>'),
            "px.svg": SVG % ('width="96" height="96"', '<g transform="translate(3 4) scale(2)"><text style="font: bold 8px Arial">x</text><line stroke="#000" vector-effect="non-scaling-stroke"/></g><g style="display:none"><text>no</text></g>'),
            "classes.svg": SVG % ('width="72pt" height="72pt" viewBox="0 0 72 72"', '<style><![CDATA[text{font-size:9px} .s{font-size:5pt;} #big{font-size:12px}]]></style><text>e</text><text class="s">c</text><text class="s" id="big">i</text><!-- <text font-size="1">no</text> -->'),
            "use.svg": SVG % ('width="72pt" height="72pt" viewBox="0 0 72 72"', '<defs><path id="t" style="stroke:#000;stroke-width:0.4"/><g id="g"><path/></g></defs><use xlink:href="#t"/><use xlink:href="#g" stroke="red" stroke-width="3"/><use xlink:href="#g"/>'),
            "illustrator.svg": "<!-- Generator: Adobe Illustrator 28.0 -->" + SVG % ('viewBox="0 0 252 100"', '<text font-size="7">x</text>'),
            "unsized.svg": SVG % ('viewBox="0 0 200 100"', '<text font-size="10">x</text>'),
            "raster.svg": SVG % ('width="72pt" height="72pt" viewBox="0 0 72 72"', '<image width="36" height="36" xlink:href="data:image/png;base64,%s"/>' % base64.b64encode(png(150, 150)).decode()),
            "a.png": png(1000, 500), "a.tif": tiff(1200, 900), "b.tif": tiff(1200, 900, ">"),
        }
        with tempfile.TemporaryDirectory() as tmp:
            for name, data in cls.files.items():
                (Path(tmp) / name).write_bytes(data if isinstance(data, bytes) else data.encode())
            script = """import { measure } from './docs/app/lib/figcheck.js'; import fs from 'node:fs'; import path from 'node:path'; const out = {};
              for (const n of fs.readdirSync(process.argv[1])) out[n] = await measure(n, new Uint8Array(fs.readFileSync(path.join(process.argv[1], n))));
              console.log(JSON.stringify(out));"""
            p = subprocess.run([NODE, "--input-type=module", "-e", script, tmp], cwd=REPO_ROOT, capture_output=True, text=True, encoding="utf-8")
        assert p.returncode == 0, p.stderr
        cls.found = json.loads(p.stdout)

    def seen(self, name):
        m = self.found[name]
        r = lambda x: round(x, 2)  # noqa: E731
        return [(r(t["pt"]), t["words"]) for t in m["text"]], [r(x) for x in m["lines"]], [r(i["px"] / i["inches"]) for i in m["images"]]

    def size(self, name):
        return round(self.found[name]["width_mm"], 1), round(self.found[name]["height_mm"], 1)

    def test_pdf(self):
        self.assertEqual(self.seen("plain.pdf"), ([(7, "Seven"), (7, "more"), (5, "five")], [0.5, 0.75], []))
        self.assertEqual(self.seen("matrix.pdf"), ([(6, "Spaced out"), (5, "turned")], [], []), "text that is not drawn and shapes without a line do not count")
        self.assertEqual(self.seen("words.pdf")[0], [(8, "Tabc")])
        self.assertEqual(self.seen("form.pdf"), ([(10, "in a form")], [1, 0.3], []))
        self.assertEqual(self.seen("image.pdf"), ([], [1], [300, 100]))
        self.assertEqual(self.seen("ascii85.pdf")[0], [(9, "nine")])
        self.assertEqual([self.size(x) for x in ("plain.pdf", "turned.pdf", "cropped.pdf", "objects.pdf")], [(85, 60), (60, 85), (50.8, 25.4), (25.4, 50.8)])

    def test_pdf_that_cannot_be_read_says_so(self):
        self.assertIn("could not be read", self.found["unknown.pdf"]["unread"])
        self.assertEqual(self.size("unknown.pdf"), (85, 60))
        self.assertIn("protected", self.found["protected.pdf"]["unread"])
        self.assertEqual((self.found["not.pdf"]["kind"], self.found["not.pdf"]["unread"]), ("", "This is not a PDF."))

    def test_svg(self):
        unit = 72 / 254  # one unit of mm.svg in points
        self.assertEqual(self.seen("mm.svg"), ([(round(30 * unit, 2), "Aa"), (round(15 * unit, 2), "b & c")], [round(2 * unit, 2)], []))
        self.assertEqual(self.seen("px.svg"), ([(12, "x")], [0.75], []))
        self.assertEqual(self.seen("classes.svg")[0], [(9, "e"), (6.67, "c"), (12, "i")])
        self.assertEqual(self.seen("use.svg")[1], [0.4, 3])
        self.assertEqual(self.seen("raster.svg")[2], [300])
        self.assertEqual([self.size(x) for x in ("mm.svg", "px.svg", "illustrator.svg")], [(85, 40), (25.4, 25.4), (88.9, 35.3)])
        self.assertEqual(self.seen("illustrator.svg")[0], [(7, "x")])
        self.assertTrue(self.found["unsized.svg"]["unsized"])

    def test_pictures(self):
        self.assertEqual([(self.found[x]["width"], self.found[x]["height"]) for x in ("a.png", "a.tif", "b.tif")], [(1000, 500), (1200, 900), (1200, 900)])


@unittest.skipUnless(NODE, "needs Node")
class TestCheckFigure(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name).resolve() / "nb"
        self.root.mkdir()
        eln.ensure_vault_dirs(self.root)
        eln.claim_notebook(self.root, "TST", "Test Er")
        self.tool("create_figure", {"title": "Sizes", "target": "Mol Cell"})
        self.folder = next((self.root / "Figures").glob("TSTf0001_*"))

    def tool(self, name, args=None, code=0):
        env = {k: v for k, v in os.environ.items() if not k.startswith("AI_ELN")}
        env.update(AI_ELN_CONFIG=str(self.root / "none.json"))
        p = subprocess.run([NODE, str(REPO_ROOT / "mcp" / "call.mjs"), "--root", str(self.root), "--today", "2026-10-03", name, json.dumps(args or {})], capture_output=True, text=True, encoding="utf-8", env=env)
        # 2: the check was made, and something does not fit
        ok = 2 if name == "check_figure" and '\n  "ok": false' in p.stdout else 0
        self.assertEqual(p.returncode, code or ok, p.stdout + p.stderr)
        return p.stderr if code else json.loads(p.stdout)

    def put(self, rel, data):
        (self.folder / rel).parent.mkdir(exist_ok=True)
        (self.folder / rel).write_bytes(data)

    def results(self, **args):
        r = self.tool("check_figure", {"id": "TSTf0001", **args})
        return r, {Path(f["path"]).name: {x["about"]: x["ok"] for x in f["findings"]} for f in r["files"]}

    def test_a_figure_against_its_journal(self):
        self.put("4-exports/TSTf0001_v1_20260101.pdf", pdf("BT /F1 3 Tf (old) Tj ET"))
        self.put("4-exports/TSTf0001_v2_20260201.pdf", pdf("BT /F1 7 Tf (Good) Tj 0 -9 Td /F1 4 Tf (n = 3) Tj ET 0.5 w 0 0 m 1 1 l S"))
        self.put("4-exports/TSTf0001_v2_20260201.png", png(1100, 700))
        self.put("2-panels/TSTf0001_a_blot.png", png(600, 400))
        r, by = self.results()
        self.assertEqual((r["journal"], r["column"], r["width_mm"], r["ok"]), ("Cell Press", "1 column", 85, False), "the journal is the target in the header, the column the one that holds the figure")
        self.assertEqual(by, {"TSTf0001_v2_20260201.pdf": {"width": True, "text": False, "lines": True}, "TSTf0001_v2_20260201.png": {"resolution": True, "text": None}, "TSTf0001_a_blot.png": {"resolution": None}},
                         "only the newest version, in both formats, then the panels")
        said = " ".join(x["text"] for f in r["files"] for x in f["findings"])
        self.assertIn("Too small: \u201cn = 3\u201d", said)
        self.assertIn("good up to 50.8 mm wide at 300 dpi", said)
        self.assertTrue(r["source"].startswith("https://www.cell.com/") and re.fullmatch(r"\d{4}-\d\d-\d\d", r["checked"]))

    def test_a_drawing_that_is_too_wide_is_judged_at_the_size_it_is_printed(self):
        self.put("4-exports/TSTf0001_v1.pdf", pdf("BT /F1 8 Tf (Eight) Tj ET 0.6 w 0 0 m 1 1 l S", size=(178, 100)))
        _, by = self.results(journal="PNAS", column="2 columns")
        self.assertEqual(by["TSTf0001_v1.pdf"], {"width": True, "height": True, "text": True, "lines": True})
        r, by = self.results(journal="PNAS", column="1 column")
        self.assertEqual(by["TSTf0001_v1.pdf"], {"width": False, "height": True, "text": False, "lines": True})
        self.assertIn("Text is 3.9 pt", json.dumps(r))

    def test_what_a_journal_does_not_state_is_not_judged(self):
        self.put("4-exports/TSTf0001_v1.pdf", pdf("BT /F1 2 Tf (small) Tj ET 0.1 w 0 0 m 1 1 l S"))
        r, by = self.results(journal="Nature Communications")
        self.assertEqual(by["TSTf0001_v1.pdf"], {"width": True, "text": None, "lines": None})
        r, by = self.results(width_mm=60)
        self.assertEqual((r["journal"], by["TSTf0001_v1.pdf"]["width"]), ("Cell Press", False))

    def test_no_journal_and_what_is_refused(self):
        self.assertIn("has no finished version", self.tool("check_figure", {"id": "TSTf0001"}, code=1))
        self.put("4-exports/TSTf0001_v1.png", png(300, 200))
        self.tool("set_field", {"id": "TSTf0001", "field": "target", "value": "a talk"})
        self.assertIn('give "journal"', self.tool("check_figure", {"id": "TSTf0001"}, code=1))
        r, by = self.results(width_mm=50)
        self.assertEqual((r["journal"], r["ok"], by["TSTf0001_v1.png"]["resolution"]), ("", None, None))
        self.assertIn("are not in the list", self.tool("check_figure", {"id": "TSTf0001", "journal": "Journal of Nothing"}, code=1))
        self.assertIn("1 column (87 mm)", self.tool("check_figure", {"id": "TSTf0001", "journal": "PNAS", "column": "9 columns"}, code=1))

    def test_the_list_of_journals(self):
        script = "import { JOURNALS, journalNamed } from './docs/app/lib/journals.js'; console.log(JSON.stringify([JOURNALS, ['cell', 'JBC', 'Nature', 'nat commun', 'Nature Genetics', ''].map((x) => (journalNamed(x) || {}).name || null)]))"
        journals, named = json.loads(subprocess.run([NODE, "--input-type=module", "-e", script], cwd=REPO_ROOT, capture_output=True, text=True).stdout)
        self.assertEqual(named, ["Cell Press", "Journal of Biological Chemistry", "Nature", "Nature Communications", None, None], "a journal is never guessed from a similar name")
        for j in journals:
            with self.subTest(j["name"]):
                self.assertTrue(j["source"].startswith("https://") and re.fullmatch(r"\d{4}-\d\d-\d\d", j["checked"]))
                self.assertEqual([mm for _, mm in j["columns"]], sorted(mm for _, mm in j["columns"]))
                self.assertTrue(all(50 <= mm <= 210 for _, mm in j["columns"]))


if __name__ == "__main__":
    unittest.main()
