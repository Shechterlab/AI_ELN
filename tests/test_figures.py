"""
Charts from the notebook's data, panels, and pictures for an AI assistant (docs/app/lib/plot.js and figures.js, the
tools plot_data, add_panel and view_figure, and the page a chat shows them in). The numbers are checked against
Python's own statistics module. Skipped when Node is not installed.
"""
import base64
import csv
import hashlib
import html
import io
import json
import re
import shutil
import statistics
import subprocess
import tempfile
import unittest
import xml.etree.ElementTree as ET
from pathlib import Path

from tests.test_app_e2e import have_playwright
from tests.test_mcp import NODE, REPO_ROOT, Client

EXP = "ALXe0002"
FIG = "ALXf0001"


@unittest.skipIf(NODE is None, "node not available")
class TestFigureTools(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self._tmp.cleanup)
        self.root = Path(self._tmp.name) / "nb"
        shutil.copytree(REPO_ROOT / "sandbox" / "alex", self.root)

    def tool(self, name, args, ok=True):
        out = subprocess.run([NODE, str(REPO_ROOT / "mcp" / "call.mjs"), "--root", str(self.root), "--today", "2026-10-03", name, json.dumps(args)],
                             capture_output=True, text=True, encoding="utf-8")
        self.assertEqual(out.returncode, 0 if ok else 1, out.stderr or out.stdout[:300])
        return json.loads(out.stdout) if ok else out.stderr

    def folder(self, record):
        return next((self.root / ("Figures" if "f0" in record else "Experiments")).glob(f"{record}_*"))

    def table(self, name, text, record=EXP):
        path = self.folder(record) / "4-data_processed" / f"{record}_{name}.csv"
        path.write_text(text, encoding="utf-8")
        return path.name

    def test_the_numbers_are_right(self):
        r = self.tool("plot_data", {"id": EXP})
        rows = list(csv.DictReader(io.StringIO((self.root / r["file"]).read_text(encoding="utf-8"))))
        t = {1: 12.7062, 2: 4.30265, 3: 3.18245}   # two-sided 95 %, from a printed t table
        self.assertEqual([c["x"] for c in r["summary"]], ["DMSO", "PRMT5i"])
        for c in r["summary"]:
            v = [float(x["fraction"]) for x in rows if x["condition"] == c["x"]]
            sem = statistics.stdev(v) / len(v) ** 0.5
            for key, want in (("n", len(v)), ("mean", statistics.mean(v)), ("sd", statistics.stdev(v)), ("sem", sem), ("ci95", sem * t[len(v) - 1])):
                self.assertAlmostEqual(c[key], want, places=4, msg=f"{c['x']} {key}")
        self.assertIsNone(r["saved"])
        self.assertEqual(r["legend"], "Fraction by condition. Each point is one replicate; line: mean; error bars: SD (n = 3).")

    def test_n_counts_replicates_not_readings_and_nothing_is_dropped_in_silence(self):
        name = self.table("technical", "replicate,condition,signal\n1,a,1\n1,a,3\n2,a,4\n2,a,6\n1,b,10\n1,b,\n2,b,n.d.\n2,b,20\n")
        r = self.tool("plot_data", {"id": EXP, "file": name})
        self.assertEqual([(c["x"], c["n"], c["mean"]) for c in r["summary"]], [("a", 2, 3.5), ("b", 2, 15)])
        self.assertIn("2 rows were left out: no number in 'signal' or nothing in 'condition'.", r["notes"])
        self.assertTrue(any("averaged first, so n counts 'replicate', not rows" in n for n in r["notes"]))
        r = self.tool("plot_data", {"id": EXP, "file": name, "unit": ""})
        self.assertEqual([c["n"] for c in r["summary"]], [4, 2])
        self.assertIn("counting rows", r["legend"])

    def test_the_file_is_a_drawing_that_says_where_it_came_from_and_holds_no_markup_from_the_data(self):
        name = self.table("odd", 'condition,"y <script>alert(1)</script>"\n"</text><script>x</script>",1\n"</text><script>x</script>",2\n"a & b",3\n')
        r = self.tool("plot_data", {"id": EXP, "file": name, "save_as": "figure", "title": "<img src=x onerror=1>", "width_mm": 100, "height_mm": 70})
        saved = self.root / r["saved"]
        root = ET.fromstring(saved.read_text(encoding="utf-8"))
        self.assertEqual({e.tag.split("}")[1] for e in root.iter()}, {"svg", "title", "desc", "rect", "path", "text", "g", "circle"})
        self.assertEqual((root.get("width"), root.get("height")), ("100mm", "70mm"))
        origin = json.loads(root.find("{http://www.w3.org/2000/svg}desc").text.split("\n", 1)[1])
        self.assertEqual(origin["data"], r["file"])
        self.assertEqual(origin["data_sha256"], hashlib.sha256((self.root / r["file"]).read_bytes()).hexdigest())
        self.assertEqual(origin["experiment"], EXP)
        # the same call again does not overwrite the first file
        again = self.tool("plot_data", {"id": EXP, "file": name, "save_as": "figure", "title": "<img src=x onerror=1>"})
        self.assertNotEqual(again["saved"], r["saved"])
        self.assertTrue(again["saved"].endswith("-2.svg"))

    def test_what_cannot_be_drawn_honestly_is_refused_with_a_reason(self):
        many = self.table("many", "x,g,y\n" + "".join(f"a,g{i},{i}\n" for i in range(5)))
        dose = self.table("dose", "dose_nM,y\n0,1\n10,2\n100,3\n")
        for args, words in (({"file": many, "x": "x", "y": "y", "group": "g"}, "3 is the most that can be told apart"),
                            ({"file": dose, "log_x": True}, "a log scale needs every 'dose_nM' above 0"),
                            ({"file": dose, "y": "nope"}, "The columns are: dose_nM, y"),
                            ({"kind": "line", "file": "ALXe0002_chromatin-fraction.csv"}, "holds text"),
                            ({"file": "missing.csv"}, "It has:"),
                            ({"file": "../../etc/passwd"}, "there is no table"),
                            ({}, "Say which with")):
            self.assertIn(words, self.tool("plot_data", {"id": EXP, **args}, ok=False), args)
        self.assertIn("has no CSV file", self.tool("plot_data", {"id": "ALXe0004"}, ok=False))
        self.assertIn("no experiment ALXp0001", self.tool("plot_data", {"id": "ALXp0001"}, ok=False))

    def test_a_result_figure_is_shown_in_the_note_with_its_data_file(self):
        r = self.tool("plot_data", {"id": "ALXe0005", "save_as": "result", "description": "MDM4 isoforms"})
        self.assertTrue(r["saved"].endswith("/5-figures/ALXe0005_R_MDM4-isoforms.svg"))
        note = (self.folder("ALXe0005") / "1-notes" / "ALXe0005.md").read_text(encoding="utf-8")
        results = note.split("## Results")[1].split("## Interpretation")[0]
        self.assertIn("](../5-figures/ALXe0005_R_MDM4-isoforms.svg)", results)
        self.assertIn("Data: `4-data_processed/ALXe0005_ddCt.csv`.", results)

    def test_panels(self):
        note = self.folder(FIG) / "1-notes" / f"{FIG}.md"
        row = lambda letter: next(x for x in note.read_text(encoding="utf-8").splitlines() if x.startswith(f"| {letter} |"))  # noqa: E731
        shows = row("c").split(" | ")[1]
        # a panel that was listed without a file is filled in, and what a person wrote about it stays
        r = self.tool("plot_data", {"id": EXP, "figure_id": FIG, "panel": "c", "join": True})
        self.assertTrue((self.root / r["saved"]).is_file())
        self.assertEqual(row("c"), f"| c | {shows} | {EXP} | `4-data_processed/ALXe0002_chromatin-fraction.csv` | notebook plot (points) | `ALXf0001_c_fraction-by-condition.svg` |")
        source = next(self.folder("ALXe0001").glob("5-figures/*.png")).relative_to(self.root).as_posix()
        r = self.tool("add_panel", {"id": FIG, "panel": "e", "shows": "KCl | titration", "source_path": source})
        self.assertEqual((r["from"], r["file"]), ("ALXe0001", "ALXf0001_e_KCl-titration.png"))
        self.assertIn("KCl \\| titration", row("e"))
        self.assertIn("ALXe0001]", next(x for x in note.read_text(encoding="utf-8").splitlines() if x.startswith("experiments:")))
        before = {p: p.read_bytes() for p in self.root.rglob("*") if p.is_file()}
        for args, words in (({"panel": "a", "source_path": source}, "panel a already has a file"), ({"panel": "d", "source_path": source}, "listed as coming from JORe0001"),
                            ({"panel": "f", "source_path": "../x.png"}, "inside the notebook folder"), ({"panel": "f", "file": "nope.png"}, "there is no nope.png"),
                            ({"panel": "12", "source_path": source}, "panel letter"), ({"panel": "f", "from": "jsr2", "source_path": source}, "not an experiment ID")):
            self.assertIn(words, self.tool("add_panel", {"id": FIG, **args}, ok=False), args)
        self.assertEqual({p: p.read_bytes() for p in self.root.rglob("*") if p.is_file()}, before, "a refused panel leaves no file behind")
        out = subprocess.run(["python3", str(REPO_ROOT / "scripts" / "eln.py"), "--root", str(self.root), "validate"], capture_output=True, text=True, encoding="utf-8")
        self.assertIn("0 errors", out.stdout)

    def test_an_assistant_gets_the_pictures_themselves(self):
        client = Client(self.root, "--read-only")
        self.addCleanup(client.close)
        client.request("initialize", {"protocolVersion": "2025-06-18", "capabilities": {}, "clientInfo": {"name": "t", "version": "0"}})
        tools = {t["name"]: t for t in client.request("tools/list")["result"]["tools"]}
        self.assertIn("view_figure", tools)
        self.assertNotIn("add_panel", tools)
        self.assertNotIn("_meta", tools["plot_data"], "a client that cannot show pages is not told about one")
        r = client.call("view_figure", {"id": FIG})
        images = [c for c in r["content"] if c["type"] == "image"]
        self.assertEqual(len(images), 3)
        self.assertEqual(base64.b64decode(images[1]["data"]), next(self.folder(FIG).glob("2-panels/*_a_*.png")).read_bytes())
        self.assertNotIn("structuredContent", r, "a client that prefers it would hide the pictures from the model")
        facts = json.loads(r["content"][0]["text"])
        self.assertEqual(facts["pictures"][0]["size"], {"width": 540, "height": 200})
        self.assertEqual(facts["pictures"][0]["dpi"], round(540 / (180 / 25.4)))
        self.assertIsNone(facts["pictures"][1]["dpi"], "the width in the header is the whole figure's, not a panel's")
        drawn = client.call("plot_data", {"id": EXP})
        self.assertFalse(drawn["isError"])
        self.assertNotIn("<svg", drawn["content"][0]["text"])
        self.assertIn("<svg", drawn["_meta"]["ai-eln/pictures"]["pictures"][0]["svg"])
        self.assertIn("read-only", client.call("plot_data", {"id": EXP, "save_as": "result"})["content"][0]["text"])

    def test_the_page_for_the_chat_is_offered_to_clients_that_can_show_it(self):
        client = Client(self.root)
        self.addCleanup(client.close)
        reply = client.request("initialize", {"protocolVersion": "2025-06-18", "clientInfo": {"name": "t", "version": "0"},
                                              "capabilities": {"extensions": {"io.modelcontextprotocol/ui": {"mimeTypes": ["text/html;profile=mcp-app"]}}}})
        self.assertIn("io.modelcontextprotocol/ui", reply["result"]["capabilities"]["extensions"])
        named = {t["name"]: t["_meta"]["ui"]["resourceUri"] for t in client.request("tools/list")["result"]["tools"] if "_meta" in t}
        self.assertEqual(named, {"plot_data": "ui://ai-eln/figure", "view_figure": "ui://ai-eln/figure"})
        page = client.request("resources/read", {"uri": "ui://ai-eln/figure"})["result"]["contents"][0]
        self.assertEqual(page["mimeType"], "text/html;profile=mcp-app")
        self.assertIsNone(re.search(r"(src|href)=.https?:|@import|fetch[(]", page["text"]), "the page loads nothing from outside")
        self.assertEqual(client.request("resources/read", {"uri": "ui://other"})["error"]["code"], -32002)

    @unittest.skipUnless(have_playwright(), "node with the playwright package is not available")
    def test_a_chat_shows_the_chart_and_the_figure(self):
        for tool, args, pictures in (("plot_data", {"id": EXP}, 1), ("view_figure", {"id": FIG}, 3)):
            out = subprocess.run([NODE, str(REPO_ROOT / "tests" / "mcp_app_host.mjs"), str(self.root), tool, json.dumps(args)], capture_output=True, text=True, encoding="utf-8", timeout=60)
            self.assertEqual(out.returncode, 0, out.stderr)
            r = json.loads(out.stdout)
            self.assertEqual(r["errors"], [])
            self.assertEqual(r["seen"][0], "ui/initialize")
            self.assertEqual(len(r["pictures"]), pictures)
            self.assertTrue(all(p["width"] > 0 for p in r["pictures"]), r)
            self.assertIn("Fraction by condition." if tool == "plot_data" else "Panel a:", html.unescape(r["text"]))


if __name__ == "__main__":
    unittest.main()
