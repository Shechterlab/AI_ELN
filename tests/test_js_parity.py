"""
The JavaScript library (docs/app/lib) must do exactly what scripts/eln.py does.

Both tools read and write the same notebook folders, sometimes on the same day, so every test here
runs one operation through Python and through Node and compares the results byte for byte: the files
created, the validator's messages, the index, the brief, the export, the snapshot and the manifest.
The tests are skipped when Node is not installed.
"""
import calendar
import hashlib
import importlib.util
import io
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import unittest
import urllib.parse
import zipfile
import zlib
from contextlib import redirect_stderr, redirect_stdout
from datetime import date as real_date
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent
SPEC = importlib.util.spec_from_file_location("eln", REPO_ROOT / "scripts" / "eln.py")
eln = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(eln)

NODE = shutil.which("node")
TODAY = "2026-10-03"


class FixedDate(real_date):
    @classmethod
    def today(cls):
        return cls.fromisoformat(TODAY)


def js(name, *cases):
    """Run a library function on each argument list in `cases`; return the list of results."""
    out = subprocess.run([NODE, str(REPO_ROOT / "tests" / "js_helper.mjs"), name], input=json.dumps(list(cases)),
                         capture_output=True, text=True, encoding="utf-8")
    if out.returncode:
        raise AssertionError(out.stderr)
    return json.loads(out.stdout)


def tool(root, name, args=None, text=False, initials="", researcher="", ok_codes=(0,)):
    cmd = [NODE, str(REPO_ROOT / "mcp" / "call.mjs"), "--root", str(root), "--today", TODAY]
    if initials:
        cmd += ["--initials", initials, "--researcher", researcher]
    if text:
        cmd.append("--text")
    cmd += [name, json.dumps(args or {})]
    out = subprocess.run(cmd, capture_output=True, text=True, encoding="utf-8")
    if out.returncode not in ok_codes:
        raise AssertionError(f"{name} exited {out.returncode}: {out.stderr}")
    return out.stdout if text else json.loads(out.stdout)


def run_cli(*argv):
    """scripts/eln.py in-process with no saved settings: (exit code, stdout, stderr)."""
    out, err = io.StringIO(), io.StringIO()
    saved = {k: os.environ.pop(k) for k in list(os.environ) if k.startswith("AI_ELN_")}
    os.environ["AI_ELN_CONFIG"] = os.path.join(tempfile.gettempdir(), "ai-eln-no-such-settings.json")
    try:
        with redirect_stdout(out), redirect_stderr(err):
            try:
                code = eln.main(list(argv))
            except SystemExit as e:
                code = e.code
    finally:
        del os.environ["AI_ELN_CONFIG"]
        os.environ.update(saved)
    return code, out.getvalue(), err.getvalue()


def tree(root: Path):
    """{relative path: bytes} for every file under root."""
    return {p.relative_to(root).as_posix(): p.read_bytes() for p in sorted(root.rglob("*")) if p.is_file()}


def py_validate_text(root: Path, strict=False) -> str:
    vault = eln.load_vault(root)
    buf = io.StringIO()
    with redirect_stdout(buf):
        eln.print_issues(vault, eln.validate_vault(vault), strict)
    return buf.getvalue()


@unittest.skipIf(NODE is None, "node not available")
class ParityCase(unittest.TestCase):
    maxDiff = None

    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.tmp = Path(self._tmp.name)
        self._date = eln.date
        eln.date = FixedDate
        self.addCleanup(self._tmp.cleanup)
        self.addCleanup(lambda: setattr(eln, "date", self._date))

    def sandbox_copy(self, name: str, whose: str = "alex") -> Path:
        """A copy of one of the two sandbox notebooks (Alex's unless Jordan's is asked for)."""
        dst = self.tmp / name
        shutil.copytree(REPO_ROOT / "sandbox" / whose, dst, ignore=shutil.ignore_patterns("__pycache__"))
        # git keeps no empty folders, so a downloaded notebook has none: the tests start from that everywhere
        for folder in sorted((p for p in dst.rglob("*") if p.is_dir()), reverse=True):
            if not any(folder.iterdir()):
                folder.rmdir()
        return dst

    cli = staticmethod(run_cli)

    @staticmethod
    def cli_env(*argv):
        """scripts/eln.py in-process, keeping the AI_ELN_* environment as the test set it."""
        out, err = io.StringIO(), io.StringIO()
        with redirect_stdout(out), redirect_stderr(err):
            try:
                code = eln.main(list(argv))
            except SystemExit as e:
                code = e.code
        return code, out.getvalue(), err.getvalue()

    def assertSameTree(self, a: Path, b: Path):
        ta, tb = tree(a), tree(b)
        self.assertEqual(sorted(ta), sorted(tb))
        for rel in ta:
            if ta[rel] != tb[rel]:
                self.assertEqual(ta[rel].decode("utf-8", "replace"), tb[rel].decode("utf-8", "replace"), rel)


class TestPureFunctions(ParityCase):
    def test_built_in_templates_are_current(self):
        out = subprocess.run([sys.executable, str(REPO_ROOT / "scripts" / "build_js_templates.py"), "--check"],
                             capture_output=True, text=True)
        self.assertEqual(out.returncode, 0, out.stdout)

    def test_slugify(self):
        titles = ["SNRPB chromatin retention after PRMT5 inhibition", "a: b, c", "  --weird__chars!!  ", "word " * 30,
                  "a" * 80, "FLAG-SNRPB R107K/R111K chromatin retention, n=3 with K107R/K111R revertant", "",
                  "été α-tubulin 37°C", "x" * 60 + "-tail", "-".join(["ab"] * 40)]
        self.assertEqual(js("slugify", *[[t] for t in titles]), [eln.slugify(t) for t in titles])
        self.assertEqual(js("subfolders", [])[0], eln.SUBFOLDERS)

    def test_front_matter_parsing(self):
        cases = [
            "---\ntype: experiment\ntitle: A: B\ntags: [a, \"b, c\", 'd']\nempty:\n---\n\n# Body\n\ntext\n",
            "---\ntitle: \"quoted \\\"inner\\\" \\\\ slash\"\nstatus: active   # active | complete\nurl: http://x/#frag\n---\nbody",
            "no header at all\n",
            "---\nunterminated: yes\n",
            "---\n  indented: x\n- block\nnot key value\nBadKey: 1\ndup: 1\ndup: 2\n# comment\n\nok_key: [ ]\n---\n",
            "---\r\ntitle: crlf\r\nlist: [x,y , z]\r\n---\r\nbody\r\nmore\r\n",
            "---\nsingle: 'it''s'\nhash: a #not comment\nhash2: a # comment\ncolon: a:b\nlead:  spaced  \n---",
            "---\ntitle: café α µM\nlist: [é, \"ü, x\"]\n---\n line sep",
            "",
            "---\n---\n",
            "﻿---\ntitle: bom\n---\n",
            # found in review: \" inside quotes, then ' #' later in the value; a list written without brackets
            '---\ntitle: "He said \\"x\\" # not a comment"  # a comment\nlist: ["a \\" , b", c] # k\nslash: "x\\\\" # c\n---\n',
        ]
        got = js("parseFrontMatter", *[[c.replace("\r\n", "\n")] for c in cases])
        for case, g in zip(cases, got):
            fields, body, problems = eln.parse_front_matter(case.replace("\r\n", "\n"))
            self.assertEqual(g, {"fields": fields, "body": body, "problems": problems}, repr(case))

    def test_value_formatting(self):
        values = ["", "plain", "a: b", "a #b", "a,b", "[x", "'q", '"q', " lead", "trail ", "ends:", "back\\slash", 'has "q", comma',
                  "#hash", "&amp", "*star", "!bang", "|pipe", ">gt", "%pct", "@at", "`tick", "{brace", "café"]
        self.assertEqual(js("quoteIfNeeded", *[[v] for v in values]), [eln.quote_if_needed(v) for v in values])
        lists = [[], ["a"], ["a", "b, c", " ", ""], ['q"x', "y: z"]]
        self.assertEqual(js("formatValue", *[[v] for v in lists]), [eln.format_value(v) for v in lists])
        texts = ["", "a, b,c", " a ,, b ", "one"]
        self.assertEqual(js("csvItems", *[[t] for t in texts]), [eln.csv_items(t) for t in texts])

    def test_set_header_field(self):
        text = "---\ntype: experiment\nstatus: active            # active | complete | paused | abandoned\ntags: []          # add meeting\ndate_completed:\n---\n\n# T\n\nbody\n"
        for key, value in [("status", "complete"), ("date_completed", "2026-09-01"), ("tags", ["meeting", "a, b"]),
                           ("new_key", "added: value"), ("tags", [])]:
            p = self.tmp / "n.md"
            eln.write_text_lf(p, text)
            eln.set_header_field(p, key, value)
            self.assertEqual(js("setHeaderField", [text, key, value])[0], p.read_text(encoding="utf-8"), key)
        # the key is found the way the header is read ('label : x'), and only line ends split lines
        odd = "---\nlabel : old   # c\n  label: indented\ntitle: a\x0cb\u2028c\n---\n\nbody\x0cmore\n"
        want = "---\nlabel: Figure 2   # c\n  label: indented\ntitle: a\x0cb\u2028c\n---\n\nbody\x0cmore\n"
        self.assertEqual(eln.set_header_text(odd, "label", "Figure 2"), want)
        self.assertEqual(js("setHeaderField", [odd, "label", "Figure 2"])[0], want)

    def test_templates_render_the_same(self):
        values = {"EXPERIMENT_ID": "JSRe0001", "TITLE": 'Tricky: title, with "quotes" #1', "RESEARCHER": "Jacob Roth",
                  "PROJECT": "A, B", "DATE": TODAY, "EXPERIMENT_TYPE": "", "PROTOCOL": "P_X", "SAMPLES": "",
                  "NOTEBOOK_REF": "", "RAW_DATA_PATH": "Experiments/x/2-data_raw", "RELATED": "", "TAGS": "meeting"}
        for path in sorted((REPO_ROOT / "templates").glob("*.md")):
            text = path.read_text(encoding="utf-8")
            self.assertEqual(js("renderTemplateText", [text, values])[0], eln.render_template("experiment", values, path=path), path.name)

    def test_markdown(self):
        doc = (REPO_ROOT / "tests" / "data_markdown_cases.md").read_text(encoding="utf-8")
        blocks = doc.split("\n=====\n")
        self.assertGreater(len(blocks), 20)
        for base in ("", "Experiments/JSRe0001_x/1-notes"):
            for link_ids in (True, False):
                got = js("mdToHtml", *[[b, base, link_ids] for b in blocks])
                for block, g in zip(blocks, got):
                    want = eln.md_to_html(block, img_base=base, link_ids=link_ids, img_src=lambda rel: "/file?p=" + rel)
                    self.assertEqual(g, want, block)
        notes = [p.read_text(encoding="utf-8") for p in sorted((REPO_ROOT / "sandbox").rglob("*.md"))]
        got = js("mdToHtml", *[[n, "x/y", True] for n in notes])
        for note, g in zip(notes, got):
            self.assertEqual(g, eln.md_to_html(note, img_base="x/y", link_ids=True, img_src=lambda rel: "/file?p=" + rel))

    def test_sections(self):
        bodies = ["# T\n\n## A\ntext\n\n## B \n\n<!-- hint -->\n\n## C\n- [ ]\n-\n### sub\n", "no sections", "## Only\n", ""]
        self.assertEqual(js("sections", *[[b] for b in bodies]), [[list(kv) for kv in eln.sections(b).items()] for b in bodies])
        texts = ["", "<!-- c -->", "- [ ]\n- \n* ", "### sub\n", "real text", "<!-- a -->\nx", "- item", "#notheader"]
        self.assertEqual(js("sectionIsEmpty", *[[t] for t in texts]), [eln.section_is_empty(t) for t in texts])

    def test_small_text_helpers(self):
        strings = ["plain", "it's", 'say "hi"', "both ' and \"", "tab\there", "nl\nx", "back\\slash", "café", " nbsp", "\x1b"]
        self.assertEqual(js("pyRepr", *[[s] for s in strings]), [repr(s) for s in strings])
        texts = ["", "a", "a\n", "a\n\nb", "\n", "a\r\nb\rc", "a\x0bb\x0cc", "a b c\x85d", "a\x1cb\x1dc\x1ed"]
        self.assertEqual(js("splitlines", *[[t] for t in texts]), [t.splitlines() for t in texts])
        paths = ["", "a/b", "a/./b", "a/../b", "../a", "a/b/../../..", "a//b/", "./x", "a/../../b"]
        self.assertEqual(js("normpath", *[[p] for p in paths]), [os.path.normpath(p).replace("\\", "/") for p in paths])
        dates = ["2026-02-29", "2024-02-29", "2026-13-01", "2026-00-10", "2026-04-31", "0000-01-01", "2026-1-1", "", "2026-12-31"]
        self.assertEqual(js("validDate", *[[d] for d in dates]), [eln._valid_date(d) for d in dates])
        self.assertEqual(js("daysBefore", ["2026-03-01", 30], ["2024-03-01", 1], ["2026-01-01", 1])[0:3],
                         ["2026-01-30", "2024-02-29", "2025-12-31"])

    def test_hashes(self):
        blobs = [b"", b"abc", b"a" * 55, b"a" * 56, b"a" * 63, b"a" * 64, b"a" * 65, bytes(range(256)) * 9, os.urandom(1000)]
        for chunk in (1, 7, 64, 100000):
            got = js("sha256", *[[b.hex(), chunk] for b in blobs])
            self.assertEqual(got, [hashlib.sha256(b).hexdigest() for b in blobs], chunk)
        self.assertEqual(js("crc32", *[[b.hex()] for b in blobs]), [zlib.crc32(b) for b in blobs])
        import base64
        for b, (encoded, back) in zip(blobs, js("base64", *[[b.hex()] for b in blobs])):
            self.assertEqual(encoded, base64.b64encode(b).decode())
            self.assertEqual(back, b.hex())

    def test_csv(self):
        import csv
        cols = ["a", "b", "c"]
        rows = [{"a": "plain", "b": "with, comma", "c": 'with "quote"'}, {"a": "", "b": " spaced ", "c": "semi;colon"},
                {"a": "line\nbreak", "b": "café", "c": ""}]
        buf = io.StringIO()
        w = csv.DictWriter(buf, fieldnames=cols, lineterminator="\n")
        w.writeheader()
        w.writerows(rows)
        self.assertEqual(js("toCsv", [cols, rows])[0], buf.getvalue())


class TestOperations(ParityCase):
    def build_python(self, root: Path):
        root.mkdir()
        eln.create_project(root, "PRMT5-ChromatinRelease", title="PRMT5: chromatin release", lead="Jacob Roth")
        eln.create_project(root, "Second", lead="Jacob Roth", tags="a, b")
        eln.create_protocol(root, "WesternBlot", title="Western blot (wet transfer, PVDF)")
        eln.create_protocol(root, "Cellular-Fractionation")
        eln.create_sample(root, "JSR", "plasmid", "pcDNA3-FLAG-SNRPB", source="Addgene #12345, lot 7", storage="Freezer B, box 3, A7",
                          researcher="Jacob Roth")
        eln.create_sample(root, "JSR", "a", "anti-SNRPB (Y12)", source="in-house")
        eln.create_sample(root, "JSR", "cell-line", "A549")
        eln.create_sample(root, "JSR", "plasmid", "second plasmid")
        eln.create_experiment(root, "JSR", "Jacob Roth", 'SNRPB chromatin retention: KCl titration, "pilot" #1',
                              project="PRMT5-ChromatinRelease", exp_type="WesternBlot, Fractionation",
                              protocol="P_WesternBlot, P_Cellular-Fractionation, P_Missing", samples="JSRp0001, JSRa0001",
                              notebook="NB02-153", tags="meeting")
        eln.create_experiment(root, "JSR", "Jacob Roth", "A plain second experiment with a title that is long enough to be cut on a word boundary somewhere")
        eln.create_experiment(root, "JSR", "Jacob Roth", "!!!", related="JSRe0001", raw_data_path="smb://server/share/run 7")
        eln.create_experiment(root, "JSR", "Jacob Roth", "Third", exp_type="qPCR", project="Second, PRMT5-ChromatinRelease")
        eln.create_figure(root, "JSR", "Jacob Roth", 'SNRPB stays on chromatin: "Figure 2", draft #1', project="PRMT5-ChromatinRelease, NoSuchProject",
                          experiments="JSRe0001, JSRe0003, JSRe0099, XYZe0004", label="Figure 2", target="eLife", tools="R, Illustrator")
        eln.create_figure(root, "JSR", "Jacob Roth", "!!!")
        eln.create_manuscript(root, "SNRPB-chromatin", title='Chromatin: a "working" title #1', lead_author="Jacob Roth",
                              authors="Jacob Roth, Ana Lopez", project="PRMT5-ChromatinRelease, NoSuchProject",
                              figures="JSRf0001, XYZf0002, JSRf0044", supplementary="ABCDf0001", journal="eLife", tags="a, b")
        eln.create_manuscript(root, "M_Second", lead_author="Ana Lopez")

    def build_js(self, root: Path):
        root.mkdir()
        who = {"initials": "JSR", "researcher": "Jacob Roth"}
        tool(root, "create_project", {"project_id": "PRMT5-ChromatinRelease", "title": "PRMT5: chromatin release", "lead": "Jacob Roth"})
        tool(root, "create_project", {"project_id": "Second", "lead": "Jacob Roth", "tags": "a, b"})
        tool(root, "create_protocol", {"name": "WesternBlot", "title": "Western blot (wet transfer, PVDF)"})
        tool(root, "create_protocol", {"name": "Cellular-Fractionation"})
        tool(root, "create_sample", {"sample_type": "plasmid", "title": "pcDNA3-FLAG-SNRPB", "source": "Addgene #12345, lot 7",
                                     "storage": "Freezer B, box 3, A7", **who})
        tool(root, "create_sample", {"sample_type": "antibody", "title": "anti-SNRPB (Y12)", "source": "in-house", **who})
        tool(root, "create_sample", {"sample_type": "cell-line", "title": "A549", **who})
        tool(root, "create_sample", {"sample_type": "plasmid", "title": "second plasmid", **who})
        r = tool(root, "create_experiment", {
            "title": 'SNRPB chromatin retention: KCl titration, "pilot" #1', "project": "PRMT5-ChromatinRelease",
            "exp_type": "WesternBlot, Fractionation", "protocol": "P_WesternBlot, P_Cellular-Fractionation, P_Missing",
            "samples": "JSRp0001, JSRa0001", "notebook": "NB02-153", "tags": "meeting", **who})
        self.assertEqual(r["id"], "JSRe0001")
        self.assertEqual(len(r["extra"]), 2)
        self.assertEqual(len(r["warnings"]), 1)
        tool(root, "create_experiment", {"title": "A plain second experiment with a title that is long enough to be cut on a word boundary somewhere", **who})
        tool(root, "create_experiment", {"title": "!!!", "related": "JSRe0001", "raw_data_path": "smb://server/share/run 7", **who})
        tool(root, "create_experiment", {"title": "Third", "exp_type": "qPCR", "project": "Second, PRMT5-ChromatinRelease", **who})
        r = tool(root, "create_figure", {
            "title": 'SNRPB stays on chromatin: "Figure 2", draft #1', "project": "PRMT5-ChromatinRelease, NoSuchProject",
            "experiments": "JSRe0001, JSRe0003, JSRe0099, XYZe0004", "label": "Figure 2", "target": "eLife", "tools": "R, Illustrator", **who})
        self.assertEqual(r["id"], "JSRf0001")
        self.assertEqual(r["warnings"], ["project NoSuchProject has no page in Projects/ yet (create it with New project)",
                                         "experiment JSRe0099 is not in Experiments/ (check the ID)"],
                         "XYZe0004 is in someone else's notebook and is not reported")
        tool(root, "create_figure", {"title": "!!!", **who})
        r = tool(root, "create_manuscript", {
            "name": "SNRPB-chromatin", "title": 'Chromatin: a "working" title #1', "lead_author": "Jacob Roth",
            "authors": "Jacob Roth, Ana Lopez", "project": "PRMT5-ChromatinRelease, NoSuchProject",
            "figures": "JSRf0001, XYZf0002, JSRf0044", "supplementary": "ABCDf0001", "journal": "eLife", "tags": "a, b"})
        self.assertEqual(r["id"], "M_SNRPB-chromatin")
        self.assertEqual(r["warnings"], ["project NoSuchProject has no page in Projects/ yet (create it with New project)",
                                         "figure JSRf0044 is not in Figures/ (check the ID, or create it with New figure)"],
                         "XYZf0002 is in someone else's notebook and is not reported")
        tool(root, "create_manuscript", {"name": "M_Second", "lead_author": "Ana Lopez"})

    def test_creating_records_writes_identical_folders(self):
        py, node = self.tmp / "py", self.tmp / "js"
        self.build_python(py)
        self.build_js(node)
        self.assertSameTree(py, node)
        self.assertEqual(py_validate_text(py), tool(node, "check_notebook", text=True, ok_codes=(0, 2)))

    def test_each_tool_can_continue_the_other_tools_notebook(self):
        py = self.tmp / "py"
        self.build_python(py)
        r = tool(py, "create_experiment", {"title": "Made by the page", "initials": "JSR"})
        self.assertEqual(r["id"], "JSRe0005")
        self.assertEqual(eln.create_experiment(py, "JSR", "Jacob Roth", "Made by python again").id, "JSRe0006")
        self.assertEqual(tool(py, "create_sample", {"sample_type": "plasmid", "title": "x", "initials": "JSR"})["id"], "JSRp0003")
        self.assertEqual(py_validate_text(py), tool(py, "check_notebook", text=True, ok_codes=(0, 2)))

    def test_check_on_the_sandbox(self):
        for whose in ("alex", "jordan"):
            root = REPO_ROOT / "sandbox" / whose
            want = py_validate_text(root)
            self.assertIn("0 errors, 0 warnings", want, whose)
            self.assertEqual(want, tool(root, "check_notebook", text=True), whose)

    def test_records_in_someone_elses_notebook(self):
        """Jordan's notes cite Alex's samples and experiments. Those IDs carry initials Jordan's notebook has
        no records for, so they are not reported as missing; a wrong ID with Jordan's own initials still is."""
        py, node = self.sandbox_copy("py", "jordan"), self.sandbox_copy("js", "jordan")
        note = eln.load_vault(py).by_id["JORe0001"]
        self.assertTrue({"ALXc0001", "ALXa0003"} <= set(note.get_list("samples")))
        self.assertEqual(note.get_list("related_experiments"), ["ALXe0002"])
        self.assertEqual(eln.known_initials(py), {"JOR"})
        r_py = eln.create_experiment(py, "JOR", "Jordan Example", "Uses a sample of Alex's", samples="ALXc0002, JORp0009, QQa0001",
                                     related="ALXe0003, JORe0099", protocol="P_WesternBlot", project="PRMT5-ChromatinRelease")
        r_js = tool(node, "create_experiment", {"title": "Uses a sample of Alex's", "samples": "ALXc0002, JORp0009, QQa0001",
                                                 "related": "ALXe0003, JORe0099", "protocol": "P_WesternBlot",
                                                 "project": "PRMT5-ChromatinRelease"})
        self.assertEqual(r_js["id"], "JORe0005", "with no initials given, the owner in notebook.md is used")
        self.assertEqual(r_py.warnings, ["sample JORp0009 is not in Samples/ (check the ID, or create it with New sample)",
                                         "related experiment JORe0099 is not in Experiments/ (check the ID)"])
        self.assertEqual(r_js["warnings"], r_py.warnings)
        self.assertSameTree(py, node)
        want = py_validate_text(py)
        self.assertIn("'samples' refers to JORp0009, which does not exist in Samples/", want)
        self.assertIn("'related_experiments' refers to JORe0099", want)
        for elsewhere in ("ALXc0002", "ALXe0003", "QQa0001"):
            self.assertNotIn(elsewhere + ",", want)
        self.assertIn("0 errors, 2 warnings", want)
        self.assertEqual(want, tool(node, "check_notebook", text=True))
        # in a notebook that does hold ALX records, a missing ALX record is reported as before
        alex = self.sandbox_copy("alex")
        r = eln.create_experiment(alex, "ALX", "Alex Example", "Wrong sample", samples="ALXc0009", protocol="P_WesternBlot",
                                  project="PRMT5-ChromatinRelease")
        self.assertEqual(len(r.warnings), 1)
        self.assertIn("'samples' refers to ALXc0009", py_validate_text(alex))
        self.assertEqual(py_validate_text(alex), tool(alex, "check_notebook", text=True))

    def test_check_reports_the_same_problems(self):
        root = self.sandbox_copy("broken")
        exps = root / "Experiments"
        folders = sorted(p for p in exps.iterdir() if p.is_dir())
        a, b, c, d = folders[0], folders[1], folders[2], folders[3]
        (a / "5-figures" / "misnamed figure.png").write_bytes(b"x")
        (a / "3-code").mkdir(exist_ok=True)
        (a / "3-code" / ".hidden").write_bytes(b"x")
        (a / "1-notes" / f"{a.name.split('_')[0]} (Alex's conflicted copy 2026-09-01).md").write_text("x", encoding="utf-8")
        shutil.rmtree(b / "4-data_processed")
        note_b = b / "1-notes" / f"{b.name.split('_')[0]}.md"
        text = note_b.read_text(encoding="utf-8")
        text = text.replace("status: complete", "status: finished").replace("date_started: 2026", "date_started: 26")
        text = text.replace("## Results", "## Findings").replace("tags: [", "tagz: [x], tags: [", 1)
        eln.write_text_lf(note_b, text.replace("\n---\n", "\nmystery_key: 1\n  indented: bad\nprotocols: [P_Nope, ALXp0001]\n---\n", 1))
        c.rename(exps / "not an experiment folder")
        note_d = d / "1-notes" / f"{d.name.split('_')[0]}.md"
        note_d.rename(d / "1-notes" / "wrong-name.md")
        (exps / "ZZZe0001_empty").mkdir()
        (exps / "ZZZe0002_binary" / "1-notes").mkdir(parents=True)
        (exps / "ZZZe0002_binary" / "1-notes" / "ZZZe0002.md").write_bytes(b"\xff\xfe not utf8")
        samples = sorted((root / "Samples").glob("*.md"))
        s = samples[0].read_text(encoding="utf-8")
        eln.write_text_lf(samples[0], s.replace("sample_type: ", "sample_type: gel #", 1).replace("storage_location:", "storage_location:  # none", 1))
        shutil.copy(samples[1], root / "Samples" / "Copy-of-sample.md")
        eln.write_text_lf(samples[2], "no header here\n")
        eln.write_text_lf(samples[3], samples[3].read_text(encoding="utf-8").replace("sample_type: ", "sample_type: unicorn-", 1))
        (root / "Inventory" / "experiments (conflicted copy).csv").write_text("x", encoding="utf-8")
        proto = sorted((root / "Protocols").glob("*.md"))[0]
        eln.write_text_lf(proto, proto.read_text(encoding="utf-8").replace("type: protocol", "type: sample").replace("version: 2026", "version: 2026-99", 1))
        proj = sorted((root / "Projects").glob("*.md"))[0]
        proj.rename(root / "Projects" / "Renamed.md")
        want = py_validate_text(root, strict=True)
        self.assertIn("ERROR", want)
        self.assertGreater(want.count("\n"), 30)
        self.assertEqual(tool(root, "check_notebook", {"strict": True}, text=True, ok_codes=(2,)), want)

    def test_figure_records(self):
        py, node = self.sandbox_copy("py"), self.sandbox_copy("js")
        # the next figure number continues from the folders and from notebook.md, in either tool
        self.assertEqual(eln.create_figure(py, "ALX", "Alex Example", "Second figure", experiments="ALXe0005").id, "ALXf0002")
        self.assertEqual(tool(node, "create_figure", {"title": "Second figure", "experiments": "ALXe0005"})["id"], "ALXf0002")
        self.assertEqual(tool(py, "create_figure", {"title": "Third, made by the page"})["id"], "ALXf0003")
        self.assertEqual(eln.create_figure(node, "ALX", "Alex Example", "Third, made by the page").id, "ALXf0003")
        self.assertSameTree(py, node)
        self.assertIn("ALXf0003", eln.read_notebook(py)["last_ids"])

        # find by the experiment a figure has a panel from
        for exp, want in (("ALXe0002", ["ALXf0001"]), ("alxe0005", ["ALXf0002"]), ("ALXe0004", [])):
            self.assertEqual([n.id for n in eln.find_notes(eln.load_vault(py), "figure", experiment=exp)], want)
            self.assertEqual([n["id"] for n in tool(node, "find_notes", {"kind": "figure", "experiment": exp})["notes"]], want)
        read = tool(node, "read_note", {"id": "ALXe0002"})
        self.assertEqual(read["figures"], ["ALXf0001"])
        fig = tool(node, "read_note", {"id": "ALXf0001"})
        self.assertEqual(sorted(fig["files"]), ["1-notes", "2-panels", "3-source", "4-exports"])
        self.assertEqual(fig["files"]["2-panels"], ["ALXf0001_a_SNRPB-blot-A549.png", "ALXf0001_b_SNRPB-blot-HeLa.png"])
        self.assertNotIn("used_in", fig)
        self.assertEqual(tool(node, "notebook_overview")["counts"]["figures"], 3)

        # a file added to a figure is named with the figure ID, in every subfolder
        added = tool(node, "add_file", {"id": "ALXf0001", "subfolder": "2-panels", "original_name": "plot final.pdf",
                                        "text": "x", "description": "c quantification", "result": True})
        self.assertEqual(added["name"], "ALXf0001_c-quantification.pdf")
        refused = subprocess.run([NODE, str(REPO_ROOT / "mcp" / "call.mjs"), "--root", str(node), "add_file",
                                  json.dumps({"id": "ALXf0001", "subfolder": "2-data_raw", "original_name": "a.txt", "text": "x"})],
                                 capture_output=True, text=True)
        self.assertEqual(refused.returncode, 1)
        self.assertIn("1-notes, 2-panels, 3-source, 4-exports", refused.stderr)
        (py / added["path"]).write_bytes(b"x")

        # the same problems, in the same words
        for root in (py, node):
            folder = next(p for p in (root / "Figures").iterdir() if p.name.startswith("ALXf0001"))
            note = folder / "1-notes" / "ALXf0001.md"
            text = note.read_text(encoding="utf-8")
            text = text.replace("| `ALXf0001_b_SNRPB-blot-HeLa.png` |", "| `2-panels/ALXf0001_b_missing.png` |")
            text = text.replace("| not received yet | |", "| see ALXe0005 and JORe0002 \\| notes | |")
            text = text.replace("status: draft", "status: final").replace("experiments: [ALXe0002, ALXe0003, JORe0001]", "experiments: [ALXe0002, ALXe0003, JORe0001, ALXe0077, P_WesternBlot]")
            note.write_bytes(text.encode("utf-8"))
            (folder / "4-exports" / "ALXf0001_v1_20260915.png").unlink()
            (folder / "4-exports" / ".DS_Store").write_bytes(b"x")
            (folder / "3-source" / "layout copy.ai").write_bytes(b"x")
            shutil.rmtree(folder / "2-panels")
            (folder / "2-panels").mkdir()
            (folder / "2-panels" / "ALXf0001_a_SNRPB-blot-A549.png").write_bytes(b"x")
            second = next(p for p in (root / "Figures").iterdir() if p.name.startswith("ALXf0002"))
            shutil.rmtree(second / "3-source")
            second.rename(second.with_name("ALXf0009_Second-figure"))
            (root / "Figures" / "Fig 3 old").mkdir()
            (root / "Figures" / "ALXf0010_empty" / "1-notes").mkdir(parents=True)
        report = py_validate_text(py)
        self.assertEqual(report, tool(node, "check_notebook", text=True, ok_codes=(0, 2)))
        for line in ("WARN   folder name does not match {ID}_{slug}, so it is not a figure record",
                     "ERROR  no note at 1-notes/ALXf0010.md",
                     "ERROR  note should be named 1-notes/ALXf0009.md, found ALXf0002.md",
                     "ERROR  figure_id ALXf0002 does not match folder ALXf0009_Second-figure",
                     "WARN   filename should start with ALXf0001_",
                     "WARN   filename should start with ALXf0009_",
                     "WARN   panel b: ALXf0001_b_missing.png is not in 2-panels/",
                     "WARN   the Panels table names ALXe0005, which is not in 'experiments' in the header",
                     "WARN   the Panels table names JORe0002, which is not in 'experiments' in the header",
                     "WARN   'experiments' refers to ALXe0077, which does not exist in Experiments/",
                     "WARN   'experiments' refers to P_WesternBlot, which is a protocol, not a experiment",
                     "WARN   status is final but date_final is empty",
                     "WARN   status is final but 4-exports/ holds no finished figure"):
            self.assertIn(line, report)
        self.assertNotIn("JORe0001", report, "an experiment in someone else's notebook is not reported as missing")
        self.assertIn("3 figures", report)

    def test_manuscript_records(self):
        py, node = self.sandbox_copy("py"), self.sandbox_copy("js")
        ms = "M_SNRPB-chromatin"

        def refused(root, name, args):
            out = subprocess.run([NODE, str(REPO_ROOT / "mcp" / "call.mjs"), "--root", str(root), "--today", TODAY, name, json.dumps(args)],
                                 capture_output=True, text=True, encoding="utf-8")
            self.assertEqual(out.returncode, 1, out.stdout)
            return out.stderr

        # the trace is the same text from both tools, and it says what is not ready
        trace = eln.build_trace(eln.load_vault(py), ms, today=TODAY)
        self.assertEqual(tool(node, "manuscript_trace", {"id": ms}, text=True), trace)
        for line in ("## Figure 1: ALXf0001, PRMT5 inhibition keeps SNRPB on chromatin", "## Figure 2: JORf0001",
                     "- Figure 1 (ALXf0001) is draft, not final.", "- Figure 1 (ALXf0001), panel c: no file yet.",
                     "- Figure 2 (JORf0001) is in JOR's notebook and was not checked.", "- Claim 4 names no figure.",
                     "- ALXe0005 is active, not complete.", "| ALXe0002 | SNRPB chromatin retention after 48 h PRMT5 inhibition in A549 | complete | unchanged |"):
            self.assertIn(line, trace)

        # find, read and overview know about manuscripts
        self.assertEqual([n.id for n in eln.find_notes(eln.load_vault(py), "manuscript", figure="alxf0001")], [ms])
        self.assertEqual([n["id"] for n in tool(node, "find_notes", {"kind": "manuscript", "figure": "ALXf0001"})["notes"]], [ms])
        self.assertEqual([n["id"] for n in tool(node, "find_notes", {"kind": "manuscript", "researcher": "jordan"})["notes"]], [ms])
        self.assertEqual(tool(node, "read_note", {"id": "ALXf0001"})["manuscripts"], [ms])
        read = tool(node, "read_note", {"id": ms})
        self.assertEqual(read["files"]["1-text"], ["M_SNRPB-chromatin_draft_20260920.docx"])
        self.assertEqual(tool(node, "notebook_overview")["counts"]["manuscripts"], 1)

        # reordering the list renumbers; a figure in someone else's notebook is reported, not changed
        for root in (py, node):
            note = root / "Manuscripts" / ms / f"{ms}.md"
            note.write_bytes(note.read_bytes().replace(b"figures: [ALXf0001, JORf0001]", b"figures: [JORf0001, ALXf0001]", 1))
        self.assertIn("WARN   ALXf0001 is Figure 2 here, but its label says 'Figure 1' (Number figures sets the labels)", py_validate_text(py))
        want = "ALXf0001: label set to Figure 2\nJORf0001: is Figure 1, but it is in JOR's notebook. Its label has to be changed there\n"
        self.assertEqual(eln.format_numbering(eln.number_figures(py, ms)), want)
        self.assertEqual(tool(node, "number_figures", {"id": ms})["text"], want)
        self.assertEqual(eln.format_numbering(eln.number_figures(py, ms)).splitlines()[0], "ALXf0001: already Figure 2")
        self.assertSameTree(py, node)
        self.assertIn("ALXf0001,PRMT5 inhibition keeps SNRPB on chromatin,Figure 2,", (py / "Inventory" / "figures.csv").read_text(encoding="utf-8"))

        # a submission: the folder, the line, the header; a second one on the same day to the same journal is refused
        r_py = eln.add_submission(py, ms, journal="Molecular Cell", when="2026-10-01")
        r_js = tool(node, "add_submission", {"id": ms, "journal": "Molecular Cell", "date": "2026-10-01"})
        self.assertEqual(r_js["folder"], r_py["folder"].relative_to(py).as_posix())
        self.assertEqual(r_js["changed"], r_py["changed"])
        self.assertEqual(r_py["changed"], {"journal": "Molecular Cell", "date_submitted": "2026-10-01", "status": "submitted"})
        with self.assertRaises(eln.ElnError):
            eln.add_submission(py, ms, journal="Molecular Cell", when="2026-10-01")
        self.assertIn("already exists", refused(node, "add_submission", {"id": ms, "journal": "Molecular Cell", "date": "2026-10-01"}))
        self.assertIn("WARN   status is submitted but 2-submissions/ holds no files", py_validate_text(py))
        # files of a submission and reviews keep their names; a draft is named with the ID
        sent = tool(node, "add_file", {"id": ms, "subfolder": r_js["folder"].split(ms + "/")[1], "original_name": "Figure 1.pdf", "text": "x"})
        self.assertEqual(sent["path"], f"Manuscripts/{ms}/2-submissions/20261001_Molecular-Cell/Figure 1.pdf")
        draft = tool(node, "add_file", {"id": ms, "subfolder": "1-text", "original_name": "paper v2 FINAL.docx", "text": "x", "description": "draft 2", "date": "2026-10-01"})
        self.assertEqual(draft["name"], "M_SNRPB-chromatin_draft-2_20261001.docx")
        self.assertEqual(tool(node, "add_file", {"id": ms, "subfolder": "3-reviews", "original_name": "20261101_reviews.pdf", "text": "x"})["name"], "20261101_reviews.pdf")
        self.assertIn("folder of one submission", refused(node, "add_file", {"id": ms, "subfolder": "2-submissions", "original_name": "a.pdf", "text": "x"}))
        self.assertIn("folder of one submission", refused(node, "add_file", {"id": ms, "subfolder": "2-submissions/nope", "original_name": "a.pdf", "text": "x"}))
        self.assertIn("subfolder must be", refused(node, "add_file", {"id": ms, "subfolder": "2-data_raw", "original_name": "a.pdf", "text": "x"}))
        for path in (sent["path"], draft["path"], f"Manuscripts/{ms}/3-reviews/20261101_reviews.pdf"):
            (py / path).parent.mkdir(exist_ok=True)
            (py / path).write_bytes(b"x")
        eln.add_submission(py, ms, when="2026-11-20")
        tool(node, "add_submission", {"id": ms, "date": "2026-11-20"})
        self.assertSameTree(py, node)
        text = (py / "Manuscripts" / ms / f"{ms}.md").read_text(encoding="utf-8")
        self.assertIn("- 2026-10-01: sent to Molecular Cell. The files as sent: `2-submissions/20261001_Molecular-Cell/`. Decision: none yet.\n\n"
                      "- 2026-11-20: sent to Molecular Cell.", text)
        self.assertIn("date_submitted: 2026-10-01\n", text, "the first submission date stays")
        self.assertEqual(py_validate_text(py), tool(node, "check_notebook", text=True, ok_codes=(0, 2)))
        self.assertNotIn("2-submissions/ holds no files", py_validate_text(py))

        # an experiment that changed after completion, and a figure that went missing, show in the trace of both
        for root in (py, node):
            folder = next(p for p in (root / "Experiments").iterdir() if p.name.startswith("ALXe0002"))
            (folder / "4-data_processed" / "ALXe0002_chromatin-fraction.csv").write_text("changed\n", encoding="utf-8")
            (next(p for p in (root / "Experiments").iterdir() if p.name.startswith("ALXe0003")) / "1-notes" / "ALXe0003_MANIFEST.sha256").unlink()
            fig = next(p for p in (root / "Figures").iterdir() if p.name.startswith("ALXf0001"))
            (fig / "2-panels" / "ALXf0001_b_SNRPB-blot-HeLa.png").unlink()
            note = root / "Manuscripts" / ms / f"{ms}.md"
            note.write_bytes(note.read_bytes().replace(b"supplementary_figures: []", b"supplementary_figures: [ALXf0042, ALXf0001]", 1)
                             .replace(b"| ALXf0001 b | ALXe0003 |", b"| ALXf0001 b and ALXf0007 | ALXe0003, ALXe0004 \\| see notes |", 1)
                             .replace(b"status: submitted", b"status: published", 1))
        trace = eln.build_trace(eln.load_vault(py), ms, today=TODAY)
        self.assertEqual(tool(node, "manuscript_trace", {"id": ms}, text=True), trace)
        for line in ("- ALXe0002: files changed since its saved copy was written (1 modified, 0 missing, 0 added). Open it and update the saved copy.",
                     "- ALXe0003 is complete but has no manifest, so changes to its files cannot be seen.",
                     "- ALXf0001: panel b: ALXf0001_b_SNRPB-blot-HeLa.png is not in 2-panels/.",
                     "- M_SNRPB-chromatin: status is published but doi is empty.",
                     "- Figure S1 (ALXf0042) does not exist in Figures/.", "- ALXe0004 is active, not complete."):
            self.assertIn(line, trace)
        report = py_validate_text(py)
        self.assertEqual(report, tool(node, "check_notebook", text=True, ok_codes=(0, 2)))
        for line in ("WARN   ALXf0001 is listed more than once in 'figures' and 'supplementary_figures'",
                     "WARN   'supplementary_figures' refers to ALXf0042, which does not exist in Figures/",
                     "WARN   claim 2 names ALXf0007, which is not in 'figures' or 'supplementary_figures' in the header",
                     "WARN   status is published but doi is empty"):
            self.assertIn(line, report)
        self.assertNotIn("JORf0001", report, "a figure in someone else's notebook is not reported as missing")

        # folder problems: an older folder is advice, a manuscript folder without its note is an error
        for root in (py, node):
            (root / "Manuscripts" / "old paper drafts").mkdir()
            (root / "Manuscripts" / "M_Empty").mkdir()
            shutil.rmtree(root / "Manuscripts" / ms / "3-reviews")
            (root / "Manuscripts" / ms / "1-text" / "notes from PI.docx").write_bytes(b"x")
            second = eln.create_manuscript(root, "Other", figures="ALXf0001") if root is py else tool(root, "create_manuscript", {"name": "Other", "figures": "ALXf0001"})
        report = py_validate_text(py)
        self.assertEqual(report, tool(node, "check_notebook", text=True, ok_codes=(0, 2)))
        for line in ("WARN   folder name is not a manuscript ID (M_Name), so it is not a manuscript record",
                     "ERROR  no note at M_Empty.md",
                     "WARN   filename should start with M_SNRPB-chromatin_", "2 manuscripts"):
            self.assertIn(line, report)
        self.assertNotIn("is Figure 1 here, but its label says", report, "a figure in two manuscripts can carry only one label")
        with self.assertRaises(eln.ElnError):
            eln.create_manuscript(py, "m_other".replace("m_", "M_").replace("other", "OTHER"))
        self.assertIn("already exists", refused(node, "create_manuscript", {"name": "OTHER"}))
        self.assertIn("is not a figure ID", refused(node, "create_manuscript", {"name": "Bad", "figures": "Figure 1"}))
        self.assertIn("no manuscript ALXe0002", refused(node, "manuscript_trace", {"id": "ALXe0002"}))

    def test_findings_from_the_third_review_stay_fixed(self):
        """Figures and manuscripts: what the reviewers playing a postdoc and an AI assistant found."""
        py, node = self.sandbox_copy("py"), self.sandbox_copy("js")
        ms = "M_SNRPB-chromatin"

        def refused(root, name, args):
            out = subprocess.run([NODE, str(REPO_ROOT / "mcp" / "call.mjs"), "--root", str(root), "--today", TODAY, name, json.dumps(args)],
                                 capture_output=True, text=True, encoding="utf-8")
            self.assertEqual(out.returncode, 1, out.stdout)
            return out.stderr

        # a figure is refused when an experiment ID is mistyped
        with self.assertRaises(eln.ElnError) as e:
            eln.create_figure(py, "ALX", "Alex Example", "x", experiments="alxe0099")
        self.assertIn("'alxe0099' is not an experiment ID", str(e.exception))
        self.assertIn("'alxe0099' is not an experiment ID", refused(node, "create_figure", {"title": "x", "experiments": "alxe0099"}))
        # small letters for records that exist mean those records; both tools write them the same way
        py2, node2 = self.sandbox_copy("py2"), self.sandbox_copy("js2")
        loose = eln.create_experiment(py2, "ALX", "Alex Example", "Typed loosely", project="prmt5-chromatinrelease", protocol="westernblot",
                                      samples="alxc0001", related="alxe0002")
        tool(node2, "create_experiment", {"title": "Typed loosely", "project": "prmt5-chromatinrelease", "protocol": "westernblot",
                                          "samples": "alxc0001", "related": "alxe0002"})
        eln.create_protocol(py2, "two words")
        tool(node2, "create_protocol", {"name": "two words"})
        self.assertSameTree(py2, node2)
        text = loose.path.read_text(encoding="utf-8")
        self.assertIn("protocols: [P_WesternBlot]", text)
        self.assertIn("related_experiments: [ALXe0002]", text)
        self.assertIn("project: [PRMT5-ChromatinRelease]", text)
        self.assertEqual([e.id for e in eln.select_for_export(eln.load_vault(py2), None, ["alxe0002"], None, False)], ["ALXe0002"])
        self.assertEqual(tool(node2, "export_notes", {"experiment_ids": ["alxe0002"]})["experiments"], ["ALXe0002"])
        # a project or protocol typed in ordinary words means the record of that name; one that does not exist yet
        # is written the way New project or New protocol would name it, so making it later meets the reference
        words = eln.create_experiment(py2, "ALX", "Alex Example", "Ordinary words", project="prmt5 chromatin release, Drug X growth",
                                      protocol="two words, cell counting")
        tool(node2, "create_experiment", {"title": "Ordinary words", "project": "prmt5 chromatin release, Drug X growth", "protocol": "two words, cell counting"})
        self.assertSameTree(py2, node2)
        text = words.path.read_text(encoding="utf-8")
        self.assertIn("project: [PRMT5-ChromatinRelease, Drug-X-growth]", text)
        self.assertIn("protocols: [P_two-words, P_cell-counting]", text)
        self.assertIn("P_cell-counting not found in Protocols/, no snapshot copied (create it with New protocol, name cell-counting)", words.warnings)
        made = eln.create_project(py2, "Drug X growth")
        tool(node2, "create_project", {"project_id": "Drug X growth"})
        self.assertEqual(made.id, "Drug-X-growth")
        self.assertIn("title: Drug X growth", made.path.read_text(encoding="utf-8"), "the words typed are the title")
        self.assertSameTree(py2, node2)
        self.assertEqual([n.id for n in eln.find_notes(eln.load_vault(py2), "experiment", project="Drug-X-growth")], [words.id])
        # a protocol written into the header later gets its copy when the note is saved
        tool(node2, "set_field", {"id": loose.id, "field": "protocols", "value": ["P_WesternBlot", "P_two-words"]})
        self.assertEqual(len(list((node2 / "Experiments").glob(f"{loose.id}_*/1-notes/{loose.id}_P_two-words_*.md"))), 1)
        self.assertEqual(eln.add_missing_protocol_copies(py2, eln.load_vault(node2).by_id[loose.id]), [], "the copy the other tool made is seen")

        # numbering: listed twice, listed in a second manuscript, a label written by hand
        eln.create_figure(py, "ALX", "Alex Example", "Graphical abstract", label="Graphical abstract")
        tool(node, "create_figure", {"title": "Graphical abstract", "label": "Graphical abstract"})
        eln.create_manuscript(py, "Second", figures="ALXf0001")
        tool(node, "create_manuscript", {"name": "Second", "figures": "ALXf0001"})
        for root in (py, node):
            note = root / "Manuscripts" / ms / f"{ms}.md"
            text = note.read_text(encoding="utf-8")
            self.assertIn("figures: [ALXf0001, JORf0001]", text)
            # a list written without brackets is still a list
            note.write_bytes(text.replace("figures: [ALXf0001, JORf0001]", "figures: JORf0001, ALXf0001, ALXf0002, ALXf0001", 1).encode("utf-8"))
        r_py = eln.number_figures(py, ms)
        r_js = tool(node, "number_figures", {"id": ms})
        self.assertEqual(r_js["text"], eln.format_numbering(r_py))
        for line in ("ALXf0001: label set to Figure 2",
                     "ALXf0002: is Figure 3 here, but its label is 'Graphical abstract', written by hand. It was left as it is",
                     "ALXf0001: listed a second time, as Figure 4. It keeps its first place; remove the second entry",
                     "ALXf0001: also listed in M_Second. A figure note has one label, and it now says the place in M_SNRPB-chromatin",
                     "JORf0001: is Figure 1, but it is in JOR's notebook"):
            self.assertIn(line, r_js["text"])
        self.assertSameTree(py, node)
        self.assertEqual(py_validate_text(py), tool(node, "check_notebook", text=True, ok_codes=(0, 2)))
        self.assertNotIn("Graphical abstract' (Number figures", py_validate_text(py))

        # the Panels table: wrong number of cells, an ID written wrongly, a file in 3-source/, a backslash, capital letters
        for root in (py, node):
            fig = next(p for p in (root / "Figures").iterdir() if p.name.startswith("ALXf0001"))
            (fig / "3-source" / "ALXf0001_layout.ai").write_bytes(b"x")
            note = fig / "1-notes" / "ALXf0001.md"
            text = note.read_text(encoding="utf-8")
            rows = ("| x | short row | ALXe0002 |\n"
                    "| y | typed wrongly | alxe0002 and ALXE0003 | | | `3-source\\ALXf0001_layout.ai`; `alxf0001_A_snrpb-blot-a549.PNG`, `nope.png` |\n")
            self.assertIn("\n## Legend", text)
            note.write_bytes(text.replace("\n## Legend", rows + "\n## Legend", 1).encode("utf-8"))
        report = py_validate_text(py)
        self.assertEqual(report, tool(node, "check_notebook", text=True, ok_codes=(0, 2)))
        for line in ("WARN   panel x: the row has 3 cells, not 6 (Panel, Shows, From, Data, Made with, File)",
                     "WARN   panel y: 'alxe0002' is not an experiment ID (an experiment ID is capital initials, a small e, and four digits)",
                     "WARN   panel y: 'ALXE0003' is not an experiment ID", "WARN   panel y: nope.png is not in 2-panels/"):
            self.assertIn(line, report)
        self.assertNotIn("ALXf0001_layout.ai is not in", report)
        self.assertNotIn("alxf0001_A_snrpb-blot-a549.PNG is not in", report)
        trace = eln.build_trace(eln.load_vault(py), ms, today=TODAY)
        self.assertEqual(tool(node, "manuscript_trace", {"id": ms}, text=True), trace)
        self.assertIn("- ALXf0001: panel x: the row has 3 cells, not 6", trace)
        self.assertIn("a finished figure and the files of a submission have none", trace)

        # rows appended to a table continue it; the empty row of a new table goes
        new = eln.create_figure(py, "ALX", "Alex Example", "Appended rows")
        tool(node, "create_figure", {"title": "Appended rows"})
        row = "| a | blot | ALXe0002 | x.csv | R | |"
        eln.write_text_lf(new.path, eln.write_section(new.path.read_text(encoding="utf-8"), "Panels", row, mode="append"))
        tool(node, "write_section", {"id": new.id, "section": "Panels", "text": row, "mode": "append"})
        self.assertIn("|---|---|---|---|---|---|\n| a | blot | ALXe0002 | x.csv | R | |\n\n## Legend", new.path.read_text(encoding="utf-8"))
        self.assertSameTree(py, node)
        with self.assertRaises(eln.ElnError) as e:
            eln.write_section(new.path.read_text(encoding="utf-8"), "Nope", "x")
        self.assertIn("Its sections are: Purpose, Panels, Legend", str(e.exception))

        # a submission: the note is checked before anything is made, and an attempt that stopped half way is finished
        for root in (py, node):
            note = root / "Manuscripts" / "M_Second" / "M_Second.md"
            note.write_bytes(note.read_bytes().replace(b"## Submissions", b"## Sent", 1))
        with self.assertRaises(eln.ElnError):
            eln.add_submission(py, "M_Second", journal="eLife", when="2026-10-02")
        self.assertIn("no '## Submissions' section", refused(node, "add_submission", {"id": "M_Second", "journal": "eLife", "date": "2026-10-02"}))
        for root in (py, node):
            self.assertEqual([p.name for p in (root / "Manuscripts" / "M_Second" / "2-submissions").iterdir()], [])
            note = root / "Manuscripts" / "M_Second" / "M_Second.md"
            note.write_bytes(note.read_bytes().replace(b"## Sent", b"## Submissions", 1))
        first = eln.add_submission(py, "M_Second", journal="eLife", when="2026-10-02")
        tool(node, "add_submission", {"id": "M_Second", "journal": "eLife", "date": "2026-10-02"})
        for root in (py, node):
            (root / "Manuscripts" / "M_Second" / "2-submissions" / "20261002_eLife").rmdir()   # as if it stopped before the folder
        again = eln.add_submission(py, "M_Second", journal="eLife", when="2026-10-02")
        tool(node, "add_submission", {"id": "M_Second", "journal": "eLife", "date": "2026-10-02"})
        self.assertEqual(again["changed"], {})
        self.assertEqual((py / "Manuscripts" / "M_Second" / "M_Second.md").read_text(encoding="utf-8").count("20261002_eLife"), 1)
        later = eln.add_submission(py, "M_Second", journal="PLOS Biology", when="2026-11-02")
        r_js = tool(node, "add_submission", {"id": "M_Second", "journal": "PLOS Biology", "date": "2026-11-02"})
        self.assertEqual(later["kept"], {"journal": "eLife", "date_submitted": "2026-10-02"})
        self.assertEqual(r_js["text"], eln.format_submission(later, later["folder"].relative_to(py).as_posix()))
        self.assertIn("journal stays eLife: the header keeps the first submission", r_js["text"])
        self.assertSameTree(py, node)

        # a manuscript whose folder was made but whose note was not is finished, not refused
        for root in (py, node):
            (root / "Manuscripts" / "M_Half" / "1-text").mkdir(parents=True)
        eln.create_manuscript(py, "Half")
        tool(node, "create_manuscript", {"name": "Half"})
        self.assertSameTree(py, node)
        self.assertTrue((py / "Manuscripts" / "M_Half" / "M_Half.md").is_file())

    def test_tool_findings_from_the_third_review_stay_fixed(self):
        """What the reviewer playing an AI assistant with only the tools found."""
        node = self.sandbox_copy("js")

        def refused(name, args):
            out = subprocess.run([NODE, str(REPO_ROOT / "mcp" / "call.mjs"), "--root", str(node), "--today", TODAY, name, json.dumps(args)],
                                 capture_output=True, text=True, encoding="utf-8")
            self.assertEqual(out.returncode, 1, out.stdout)
            return out.stderr

        # an experiment is not finished by setting a field
        self.assertIn("finished with complete_experiment", refused("set_field", {"id": "ALXe0005", "field": "status", "value": "complete"}))
        tool(node, "set_field", {"id": "ALXe0005", "field": "status", "value": "paused"})
        self.assertIn("number of millimetres", refused("set_field", {"id": "ALXf0001", "field": "width_mm", "value": "wide"}))
        self.assertIn("at most 500 characters", refused("set_field", {"id": "ALXf0001", "field": "target", "value": "x" * 501}))
        # saving a whole note cannot drop a section
        text = tool(node, "read_note", {"id": "ALXe0005"})["text"]
        cut = text[:text.index("## Results")] + text[text.index("## Interpretation"):]
        self.assertIn("the line '## Results' is missing. Put it back", refused("update_note", {"id": "ALXe0005", "text": cut}))
        tool(node, "update_note", {"id": "ALXe0005", "text": text.replace("## Results", "## Results\n\nA line.")})
        # a save over a note that changed since it was read is refused
        read = tool(node, "read_note", {"id": "ALXe0004"})
        path = node / read["path"]
        path.write_bytes(path.read_bytes().replace(b"## Objective", b"## Objective\n\nChanged in another program."))
        self.assertIn("was changed by another program", refused("update_note", {"id": "ALXe0004", "text": read["text"], "seen": read["stamp"]}))
        again = tool(node, "read_note", {"id": "ALXe0004"})
        tool(node, "update_note", {"id": "ALXe0004", "text": again["text"], "seen": again["stamp"]})
        # a file already in the notebook becomes a panel, named with the panel letter
        source = next(p for p in (node / "Experiments").glob("ALXe0002_*/5-figures/*.png")).relative_to(node).as_posix()
        r = tool(node, "add_file", {"id": "ALXf0001", "subfolder": "2-panels", "source_path": source, "panel": "d", "description": "ALXf0001_SNRPB blot"})
        self.assertEqual(r["name"], "ALXf0001_d_SNRPB-blot.png")
        self.assertEqual((node / r["path"]).read_bytes(), (node / source).read_bytes())
        self.assertIn("inside the notebook folder", refused("add_file", {"id": "ALXf0001", "subfolder": "2-panels", "source_path": "../x.png"}))
        self.assertIn("one of them", refused("add_file", {"id": "ALXf0001", "subfolder": "2-panels", "source_path": source, "text": "x"}))
        self.assertIn('"panel" is for a file', refused("add_file", {"id": "ALXe0005", "subfolder": "5-figures", "original_name": "a.png", "text": "x", "panel": "a"}))
        # a review named by what it is and when it came
        r = tool(node, "add_file", {"id": "M_SNRPB-chromatin", "subfolder": "3-reviews", "original_name": "Decision Letter (2).PDF", "text": "x",
                                    "description": "decision letter", "date": "2026-11-01"})
        self.assertEqual(r["name"], "20261101_decision-letter.PDF")
        # a filter the kind does not have is refused, with the same words by both tools
        with self.assertRaises(eln.ElnError) as e:
            eln.find_notes(eln.load_vault(node), "figure", sample="ALXc0001")
        self.assertEqual(str(e.exception), "the filter 'sample' applies to experiments, not to figures")
        self.assertIn(str(e.exception), refused("find_notes", {"kind": "figure", "sample": "ALXc0001"}))
        self.assertIn("applies to samples, not to experiments", refused("find_notes", {"sample_type": "antibody"}))
        code, _, err = self.cli("--root", str(node), "find", "--kind", "manuscript", "--protocol", "P_WesternBlot")
        self.assertEqual(code, 1)
        self.assertIn("the filter 'protocol' applies to experiments, not to manuscripts", err)
        # the tools that can overwrite say so
        listed = subprocess.run([NODE, "-e", "import('" + (REPO_ROOT / "docs/app/lib/tools.js").as_uri() + "').then((m) => console.log(JSON.stringify("
                                 "m.mcpTools().filter((t) => t.annotations.destructiveHint).map((t) => t.name))))"],
                                capture_output=True, text=True, encoding="utf-8")
        self.assertEqual(json.loads(listed.stdout), ["number_figures", "adopt_folder", "update_note", "write_section", "set_field"])

    @unittest.skipIf(os.name == "nt", "making a link needs a privilege on Windows")
    def test_a_link_that_leaves_the_notebook_is_not_part_of_it(self):
        py = self.sandbox_copy("py")
        other = self.sandbox_copy("other", "jordan")
        os.symlink(str(next((other / "Experiments").glob("JORe0001_*"))), py / "Experiments" / "JORe0001_linked-in", target_is_directory=True)
        os.symlink(str(other / "Protocols" / "P_WesternBlot.md"), py / "Protocols" / "P_Linked.md")
        vault = eln.load_vault(py)
        self.assertNotIn("JORe0001", vault.by_id)
        self.assertNotIn("P_Linked", [n.path.stem for n in vault.notes["protocol"]])
        self.assertEqual(py_validate_text(py), tool(py, "check_notebook", text=True, ok_codes=(0, 2)))
        self.assertEqual([n["id"] for n in tool(py, "find_notes", {"text": "JORe0001_linked"})["notes"]], [])
        self.assertEqual(eln.md_to_html("| a \\| b | c |\n|---|---|\n| d \\| e | f |"),
                         "<table><tr><th>a | b</th><th>c</th></tr>\n<tr><td>d | e</td><td>f</td></tr>\n</table>")

    def test_exports_carry_the_figures_and_manuscripts(self):
        py, node = self.sandbox_copy("py"), self.sandbox_copy("js")
        vault = eln.load_vault(py)
        exps = eln.select_for_export(vault, None, ["ALXe0002"], None, False)
        extras = [n.id for n in eln.related_notes(vault, exps)]
        self.assertEqual(extras[-2:], ["ALXf0001", "M_SNRPB-chromatin"])
        self.assertNotIn("ALXf0001", [n.id for n in eln.related_notes(vault, eln.select_for_export(vault, None, ["ALXe0004"], None, False))])
        text = eln.build_export(vault, exps, today=FixedDate.today())
        self.assertEqual(tool(node, "export_notes", {"experiment_ids": ["ALXe0002"], "save": False})["markdown"], text)
        self.assertIn("==== Manuscripts/M_SNRPB-chromatin/M_SNRPB-chromatin.md ====", text)
        dest = py / "Exports" / f"export_ALXe0002_{TODAY.replace('-', '')}"
        r_py = eln.export_folder(vault, exps, dest, today=FixedDate.today())
        r_js = tool(node, "export_notes", {"experiment_ids": ["ALXe0002"], "format": "folder"})
        self.assertEqual((r_js["files"], r_js["bytes"]), (r_py["files"], r_py["bytes"]))
        self.assertSameTree(py, node)
        for rel in ("Figures/ALXf0001_PRMT5-inhibition-keeps-SNRPB-on-chromatin/2-panels/ALXf0001_a_SNRPB-blot-A549.png",
                    "Manuscripts/M_SNRPB-chromatin/M_SNRPB-chromatin.md", "Contents.html",
                    "Inventory/manuscripts.csv", "notebook.md"):
            self.assertTrue((dest / rel).is_file(), rel)
        # one experiment does not take the paper's drafts, submissions and reviews with it
        self.assertEqual(sorted(p.name for p in (dest / "Manuscripts" / "M_SNRPB-chromatin" / "1-text").glob("*")), [])
        self.assertEqual(sorted(p.name for p in (dest / "Manuscripts" / "M_SNRPB-chromatin" / "2-submissions").glob("*")), [])
        readme = (dest / "README.md").read_text(encoding="utf-8")
        self.assertIn("- `Figures/`: the figures that go with these experiments", readme)
        self.assertIn("- `Manuscripts/`: the notes of the manuscripts that list one of those figures. Their drafts", readme)
        self.assertIn("Not in this export, because they are kept in another person's notebook: JORe0001, JORf0001.", readme)
        self.assertIn("kept in another person's notebook and so not in this export: JORe0001, JORf0001.", text)
        self.assertIn("figures are `{INITIALS}f{NNNN}`; manuscripts are `M_{Name}`", text)
        # the copy remembers the last IDs, so a record made in it does not reuse a number
        self.assertIn("owner: Alex Example\ninitials: ALX\nlast_ids: [ALXa0003, ALXc0002, ALXe0006, ALXf0001, ALXi0001]", (dest / "notebook.md").read_text(encoding="utf-8"))
        copy = self.tmp / "copy-of-the-export"
        shutil.copytree(dest, copy)
        made = eln.create_experiment(copy, "ALX", "Alex Example", "made in the copy")
        self.assertEqual(made.id, "ALXe0007", "not ALXe0003, the next number the copied folders alone would give")
        # everything: every figure and manuscript, with the drafts, and a submission folder that is still empty
        for root in (py, node):
            (root / "Manuscripts" / "M_SNRPB-chromatin" / "2-submissions" / "20261001_eLife").mkdir(parents=True)
        eln.create_figure(py, "ALX", "Alex Example", "A figure no experiment is behind yet")
        tool(node, "create_figure", {"title": "A figure no experiment is behind yet"})
        vault = eln.load_vault(py)
        everything = eln.select_for_export(vault, None, [], None, True)
        eln.export_folder(vault, everything, py / "Exports" / f"export_all_{TODAY.replace('-', '')}", today=FixedDate.today(), everything=True)
        tool(node, "export_notes", {"all": True, "format": "folder"})
        self.assertSameTree(py, node)
        whole = py / "Exports" / f"export_all_{TODAY.replace('-', '')}"
        self.assertTrue((whole / "Manuscripts/M_SNRPB-chromatin/1-text/M_SNRPB-chromatin_draft_20260920.docx").is_file())
        self.assertTrue((whole / "Manuscripts/M_SNRPB-chromatin/2-submissions/20261001_eLife").is_dir())
        self.assertTrue(any(p.name.startswith("ALXf0002") for p in (whole / "Figures").iterdir()), "a figure with no experiment yet")
        self.assertIn("- `Manuscripts/`: the manuscripts, each with its drafts, submissions, and reviews.", (whole / "README.md").read_text(encoding="utf-8"))
        # the .eln archive follows the same rule
        names = zipfile.ZipFile(io.BytesIO(eln.build_eln(vault, exps, root_name="x", today=FixedDate.today()))).namelist()
        self.assertIn("x/manuscripts/M_SNRPB-chromatin/M_SNRPB-chromatin.md", names)
        self.assertFalse([n for n in names if n.endswith(".docx")])
        issues = eln.validate_vault(eln.load_vault(dest))
        self.assertEqual([i.message for i in issues if i.level == "ERROR"], [], "the exported folder is a notebook the tools can open")

    def test_index_brief_and_export(self):
        root = self.sandbox_copy("s")
        before, contents = tree(root / "Inventory"), (root / "Contents.html").read_bytes()
        shutil.rmtree(root / "Inventory")
        (root / "Contents.html").unlink()
        result = tool(root, "rebuild_index")
        self.assertTrue(all(f["written"] for f in result["files"]))
        self.assertEqual(tree(root / "Inventory"), before)
        self.assertEqual((root / "Contents.html").read_bytes(), contents)
        self.assertFalse(any(f["written"] for f in tool(root, "rebuild_index")["files"]))

        vault = eln.load_vault(root)
        for days in (30, 400):
            self.assertEqual(tool(root, "meeting_brief", {"days": days})["markdown"], eln.build_report(vault, days=days))
        for choice, args in [({"all": True}, (None, [], None, True)),
                             ({"status": "active"}, (None, [], "active", False)),
                             ({"project": "prmt5-chromatinrelease", "related": False}, ("prmt5-chromatinrelease", [], None, False)),
                             ({"experiment_ids": ["ALXe0003", "ALXe0002"]}, (None, ["ALXe0003", "ALXe0002"], None, False))]:
            exps = eln.select_for_export(vault, *args)
            want = eln.build_export(vault, exps, related=choice.get("related", True), everything=args[3], project=args[0] or "")
            got = tool(root, "export_notes", choice)
            self.assertEqual(got["markdown"], want, choice)
            self.assertEqual(got["experiments"], [e.id for e in exps])
        found = tool(root, "find_notes", {"status": "COMPLETE", "researcher": "alex", "text": "chromatin"})
        self.assertEqual([n["id"] for n in found["notes"]],
                         [n.id for n in eln.find_notes(vault, "experiment", status="COMPLETE", researcher="alex", text="chromatin")])
        self.assertEqual([n["id"] for n in tool(root, "find_notes", {"kind": "sample"})["notes"]],
                         [n.id for n in eln.find_notes(vault, "sample")])

    def test_complete_verify_and_snapshot(self):
        py, node = self.sandbox_copy("py"), self.sandbox_copy("js")
        self.assertEqual(eln.verify_manifest(py / next(p for p in tree(py) if p.endswith("ALXe0002.md")).split("/1-notes")[0], "ALXe0002"), ([], [], []))
        self.assertTrue(tool(node, "verify_files", {"id": "ALXe0002"})["ok"], "the manifest python wrote verifies in javascript")

        with self.assertRaises(eln.ElnError):
            eln.complete_experiment(py, "ALXe0004")
        refused = subprocess.run([NODE, str(REPO_ROOT / "mcp" / "call.mjs"), "--root", str(node), "complete_experiment", '{"id": "ALXe0004"}'],
                                 capture_output=True, text=True)
        self.assertEqual(refused.returncode, 1)
        self.assertIn("still empty", refused.stderr)

        for exp, force in (("ALXe0004", True), ("ALXe0001", False), ("ALXe0002", False)):
            r_py = eln.complete_experiment(py, exp, when="2026-09-30", force=force)
            r_js = tool(node, "complete_experiment", {"id": exp, "date": "2026-09-30", "force": force})
            self.assertEqual(r_js["snapshot"], r_py["snapshot"].relative_to(py).as_posix())
            self.assertEqual(r_js["manifest"], r_py["manifest"].relative_to(py).as_posix())
            self.assertEqual(r_js["files"], r_py["files"])
        self.assertSameTree(py, node)

        for root in (py, node):
            folder = next(p for p in (root / "Experiments").iterdir() if p.name.startswith("ALXe0002"))
            (folder / "4-data_processed" / "ALXe0002_chromatin-fraction.csv").write_text("changed\n", encoding="utf-8")
            (folder / "5-figures" / "ALXe0002_extra.txt").write_text("new\n", encoding="utf-8")
            next((folder / "3-code").glob("*.py")).unlink()
        folder = next(p for p in (py / "Experiments").iterdir() if p.name.startswith("ALXe0002"))
        missing, modified, added = eln.verify_manifest(folder, "ALXe0002")
        r = tool(node, "verify_files", {"id": "ALXe0002"}, ok_codes=(2,))["results"][0]
        self.assertEqual((r["missing"], r["modified"], r["added"]), (missing, modified, added))
        self.assertEqual(len(modified) + len(missing) + len(added), 3)
        everything = tool(node, "verify_files", {}, ok_codes=(2,))
        self.assertEqual(everything["drift"], 1)
        self.assertEqual(len(everything["results"]), 5, "every completed experiment in Alex's notebook")

        vault = eln.load_vault(py)
        for nid in ("ALXa0001", "P_WesternBlot", "ALXe0003", "ALXe0006", "ALXf0001"):
            note = vault.by_id[nid]
            want = eln.render_snapshot_html(vault, note, generated=TODAY)
            path = tool(node, "render_snapshot", {"id": nid})["path"]
            self.assertEqual((node / path).read_text(encoding="utf-8"), want, nid)

    def test_findings_from_the_role_play_stay_fixed(self):
        """Each block is a problem a role-played user found; both tools must now handle it, the same way."""
        py, node = self.sandbox_copy("py"), self.sandbox_copy("js")

        # line breaks in a title, accents in a folder name, a protocol typed without P_
        title = "R\u00e9sum\u00e9 of \u03b1-tubulin\nstatus: complete"
        r_py = eln.create_experiment(py, "ALX", "Alex Example", title, protocol="WesternBlot, P_RTqPCR", project="Nope", samples="ALXa0001, ALXz9")
        r_js = tool(node, "create_experiment", {"title": title, "protocol": "WesternBlot, P_RTqPCR", "project": "Nope",
                                                 "samples": "ALXa0001, ALXz9", "initials": "ALX", "researcher": "Alex Example"})
        self.assertEqual(r_py.path.parent.parent.name, "ALXe0007_Resume-of-tubulin-status-complete")
        self.assertEqual(r_js["warnings"], r_py.warnings)
        self.assertEqual(len(r_py.warnings), 2)
        fields, _, problems = eln.parse_front_matter(r_py.path.read_text(encoding="utf-8"))
        self.assertEqual((problems, fields["status"], fields["protocols"]), ([], "active", ["P_WesternBlot", "P_RTqPCR"]))
        for bad in ({"project": "two/words"},):
            with self.assertRaises(eln.ElnError):
                eln.create_experiment(py, "ALX", "Alex Example", "x", **bad)
        for call in (lambda: eln.create_protocol(py, "westernblot"), lambda: eln.create_project(py, "CON"),
                     lambda: eln.create_project(py, "prmt5-chromatinrelease"), lambda: eln.create_protocol(py, "B" * 200)):
            with self.assertRaises(eln.ElnError):
                call()

        # a note saved by Windows Notepad (byte-order mark, CRLF) is still a note
        for root in (py, node):
            note = next((root / "Experiments").glob("ALXe0001_*/1-notes/ALXe0001.md"))
            note.write_bytes(b"\xef\xbb\xbf" + note.read_bytes().replace(b"\n", b"\r\n"))
        self.assertEqual(eln.load_vault(py).by_id["ALXe0001"].get("status"), "complete")
        self.assertEqual(tool(node, "read_note", {"id": "ALXe0001"})["fields"]["status"], "complete")

        # sync copies under every name the services use; lock files are ignored
        for root in (py, node):
            folder = next(p for p in (root / "Experiments").iterdir() if p.name.startswith("ALXe0003"))
            for name in ("1-notes/ALXe0003-DESKTOP-AB12CD3.md", "1-notes/ALXe0003 (1).md", "5-figures/ALXe0003_fig (Case Conflict).png",
                         "2-data_raw/scan (1).tif", "3-code/~$ALXe0003_notes.docx", "2-data_raw/y.crswap"):
                (folder / name).parent.mkdir(exist_ok=True)
                (folder / name).write_text("x", encoding="utf-8")
            (root / "Inventory" / "samples (1).csv").write_text("x", encoding="utf-8")
            (root / "Projects" / "~$lock.md").write_text("x", encoding="utf-8")
            (root / "Experiments" / "ZZe0009_half-synced" / "1-notes").mkdir(parents=True)
        want = py_validate_text(py)
        self.assertEqual(tool(node, "check_notebook", text=True, ok_codes=(2,)), want)
        self.assertEqual(want.count("copy made by a sync service"), 3)
        self.assertEqual(want.count("copy of a generated file"), 1)
        self.assertNotIn("scan (1).tif", want)
        self.assertNotIn("~$", want)
        self.assertIn("wait for the sync to finish", want)

        # searching takes words in any order; the brief keeps tables and figures usable
        vault = eln.load_vault(py)
        self.assertEqual([n["id"] for n in tool(node, "find_notes", {"text": "retention chromatin SNRPB"})["notes"]],
                         [n.id for n in eln.find_notes(vault, "experiment", text="retention chromatin SNRPB")])
        self.assertGreater(len(eln.find_notes(vault, "experiment", text="retention chromatin SNRPB")), 2)
        for root in (py, node):
            note = next((root / "Experiments").glob("ALXe0004_*/1-notes/ALXe0004.md"))
            text = note.read_text(encoding="utf-8").replace("## Results\n", "## Results\n\n| lane | signal |\n|---|---|\n| 1 | 2.0 |\n\n![blot](../5-figures/ALXe0004_R_blot.png) and `_R_` stays code\n", 1)
            eln.write_text_lf(note, text)
        brief = eln.build_report(eln.load_vault(py))
        self.assertEqual(tool(node, "meeting_brief")["markdown"], brief)
        self.assertIn("**Results.**\n\n| lane | signal |", brief)
        self.assertIn("](../Experiments/ALXe0004_", brief)
        self.assertIn("<table>", eln.md_to_html(brief))
        self.assertEqual(js("mdToHtml", ["`_R_` and _i_ and `a*b*c`", "", False])[0], "<p><code>_R_</code> and <i>i</i> and <code>a*b*c</code></p>")
        self.assertEqual(eln.md_to_html("`_R_` and _i_ and `a*b*c`", link_ids=False), "<p><code>_R_</code> and <i>i</i> and <code>a*b*c</code></p>")

        # completing again keeps the completion date and says what changed since
        for root in (py, node):
            folder = next(p for p in (root / "Experiments").iterdir() if p.name.startswith("ALXe0002"))
            (folder / "4-data_processed" / "ALXe0002_late.csv").write_text("a\n", encoding="utf-8")
        r_py = eln.complete_experiment(py, "ALXe0002")
        r_js = tool(node, "complete_experiment", {"id": "ALXe0002"})
        self.assertEqual(eln.load_vault(py).by_id["ALXe0002"].get("date_completed"), "2026-07-08")
        self.assertEqual(r_js["warnings"], r_py["warnings"])
        self.assertIn("added 4-data_processed/ALXe0002_late.csv", r_py["warnings"][0])
        # the snapshot written at completion stays; the new one is dated the day it was made, and Verify is content
        for root in (py, node):
            self.assertEqual(sorted(p.name for p in (root / "Experiments").glob("ALXe0002_*/1-notes/*_snapshot_*.html")),
                             ["ALXe0002_snapshot_20260708.html", "ALXe0002_snapshot_20261003.html"])
        eln.complete_experiment(py, "ALXe0002", today="2026-10-09")
        tool(node, "render_snapshot", {"id": "ALXe0002"})
        self.assertEqual(eln.verify_manifest(next(p for p in (node / "Experiments").iterdir() if p.name.startswith("ALXe0002")), "ALXe0002"),
                         ([], [], []), "a snapshot saved later is not a change to the experiment")
        (next((py / "Experiments").glob("ALXe0002_*/1-notes")) / "ALXe0002_snapshot_20261009.html").unlink()
        eln.write_manifest(next(p for p in (py / "Experiments").iterdir() if p.name.startswith("ALXe0002")), "ALXe0002")

        # a manifest that was damaged does not verify; names ending in a space survive
        for root in (py, node):
            folder = next(p for p in (root / "Experiments").iterdir() if p.name.startswith("ALXe0002"))
            with open(folder / "1-notes" / "ALXe0002_MANIFEST.sha256", "a", encoding="utf-8") as f:
                f.write("garbage line\n")
        folder = next(p for p in (py / "Experiments").iterdir() if p.name.startswith("ALXe0002"))
        with self.assertRaises(eln.ElnError):
            eln.verify_manifest(folder, "ALXe0002")
        damaged = tool(node, "verify_files", {"id": "ALXe0002"}, ok_codes=(2,))["results"][0]
        self.assertIn("damaged", damaged["error"])

        # the two notebooks are still the same files
        for root in (py, node):
            for p in list(root.rglob("*MANIFEST.sha256")):
                pass
        self.assertSameTree(py, node)

    def test_notebook_md_remembers_the_last_ids(self):
        py, node = self.tmp / "py", self.tmp / "js"
        for root in (py, node):
            root.mkdir()
        a_py = eln.create_experiment(py, "ZZ", "Zed Zed", "first")
        a_js = tool(node, "create_experiment", {"title": "first", "initials": "ZZ", "researcher": "Zed Zed"})
        eln.create_sample(py, "ZZ", "antibody", "ab one")
        tool(node, "create_sample", {"sample_type": "antibody", "title": "ab one", "initials": "ZZ"})
        self.assertEqual((py / "notebook.md").read_text(encoding="utf-8").splitlines()[:6],
                         ["---", "type: notebook", "owner: Zed Zed", "initials: ZZ", "last_ids: [ZZa0001, ZZe0001]", "---"],
                         "the first record made the notebook Zed's")
        self.assertFalse((py / "People").exists())
        # the owner writes their name in; the tools keep it, and use it when nobody else is named
        for root in (py, node):
            text = (root / "notebook.md").read_text(encoding="utf-8")
            eln.write_text_lf(root / "notebook.md", text + "\nMy own line stays.\n")
        # the folder and the sample are deleted (or lost by a sync): their numbers are not given out again
        shutil.rmtree(a_py.path.parent.parent)
        shutil.rmtree(node / a_js["folder"])
        (py / "Samples" / "ZZa0001_ab-one.md").unlink()
        (node / "Samples" / "ZZa0001_ab-one.md").unlink()
        code, out, err = self.cli("--root", str(py), "new", "experiment", "--title", "second")
        self.assertEqual(code, 0, err)
        b_js = tool(node, "create_experiment", {"title": "second"})
        self.assertIn("ZZe0002", out)
        self.assertEqual(b_js["id"], "ZZe0002")
        self.assertIn("researcher: Zed Zed", (node / b_js["path"]).read_text(encoding="utf-8"))
        self.assertEqual(eln.create_sample(py, "ZZ", "antibody", "ab two").id, "ZZa0002")
        self.assertEqual(tool(node, "create_sample", {"sample_type": "antibody", "title": "ab two"})["id"], "ZZa0002")
        self.assertIn("My own line stays.", (node / "notebook.md").read_text(encoding="utf-8"))
        self.assertIn("last_ids: [ZZa0002, ZZe0002]", (py / "notebook.md").read_text(encoding="utf-8"))
        self.assertSameTree(py, node)
        # a sync copy of notebook.md is pointed out
        for root in (py, node):
            shutil.copy(root / "notebook.md", root / "notebook (Zed's conflicted copy 2026-10-03).md")
        want = py_validate_text(py)
        self.assertIn("copy of notebook.md made by a sync service", want)
        self.assertEqual(want, tool(node, "check_notebook", text=True, ok_codes=(0, 2)))

    def test_folders_that_people_keep_by_hand(self):
        """What people and sync programs do to a folder: records sorted into years, renamed, copied, edited in Word pad."""
        py, node = self.sandbox_copy("py"), self.sandbox_copy("js")
        for root in (py, node):
            exps, samples = root / "Experiments", root / "Samples"
            one, two, three = (next(exps.glob(f"ALXe000{n}_*")) for n in (1, 2, 3))
            (exps / "2025" / "spring").mkdir(parents=True)
            shutil.move(str(one), str(exps / "2025" / "spring" / one.name))
            two.rename(exps / "ALXe0002 SNRPB (A549), final")
            shutil.copytree(three, exps / "ALXe0033_copied-by-hand")       # the note inside still says ALXe0003
            shutil.copytree(three, exps / "ALXe0034 only the folder")
            shutil.rmtree(exps / "ALXe0034 only the folder" / "1-notes")
            (samples / "antibodies").mkdir()
            ab = next(samples.glob("ALXa0001_*.md"))
            shutil.move(str(ab), str(samples / "antibodies" / ab.name))
            c1 = next(samples.glob("ALXc0001_*.md"))
            c1.rename(samples / "ALXc0001.md")                             # the name older versions gave
            eln.write_text_lf(samples / "ALXc0001 (Ana's conflicted copy 2026-10-01).md",
                              (samples / "ALXc0001.md").read_text(encoding="utf-8").replace("A549", "SOMETHING ELSE"))
            (root / "Protocols" / "lab").mkdir()
            eln.write_text_lf(root / "Protocols" / "lab" / "P_Lab-Buffer.md",
                              (root / "Protocols" / "P_WesternBlot.md").read_text(encoding="utf-8").replace("P_WesternBlot", "P_Lab-Buffer"))
            eln.write_text_lf(root / "Protocols" / "lab" / "plain notes.md", "# Not a record\n")
        vault = eln.load_vault(py)
        self.assertEqual(sorted(k for k in vault.by_id if k.startswith("ALXe")), [f"ALXe000{n}" for n in range(1, 7)])
        self.assertIn("2025/spring", vault.by_id["ALXe0001"].path.as_posix())
        self.assertIn("ALXe0003_", vault.by_id["ALXe0003"].path.as_posix(), "the folder named with the ID is the record, not its copy")
        self.assertIn("A549", vault.by_id["ALXc0001"].get("title"), "a sync copy never stands in for the note")
        self.assertIn("P_Lab-Buffer", vault.by_id)
        for nid in ("ALXe0001", "ALXe0002", "ALXe0003", "ALXa0001", "ALXc0001", "P_Lab-Buffer"):
            got = tool(node, "read_note", {"id": nid})
            self.assertEqual(got["path"], vault.by_id[nid].path.relative_to(py).as_posix())
        report = py_validate_text(py)
        self.assertEqual(report, tool(node, "check_notebook", text=True, ok_codes=(0, 2)))
        self.assertNotIn("2025", "".join(x for x in report.splitlines() if "folder name" in x))
        waiting = ["2026-02-10_HeLa transfection test"]                    # the sandbox's own older folder, and nothing else
        self.assertEqual([x["path"] for x in tool(node, "adopt_folder", {})["folders"]], waiting)
        self.assertEqual([p.name for p in eln.adoptable_folders(py)], waiting)
        with self.assertRaises(eln.ElnError):
            eln.adopt_folder(py, py / "Experiments" / "2025", "ALX", "Alex Example")
        # the next number is after the highest one in any folder name, also one with no note in it
        made = eln.create_experiment(py, "ALX", "Alex Example", "next one", samples="ALXa0001", protocol="P_Lab-Buffer", today=TODAY)
        got = tool(node, "create_experiment", {"title": "next one", "samples": "ALXa0001", "protocol": "P_Lab-Buffer"})
        self.assertEqual((made.id, made.warnings), ("ALXe0035", []))
        self.assertEqual((got["id"], got["warnings"]), ("ALXe0035", []))
        eln.write_index(eln.load_vault(py), quiet=True)
        tool(node, "rebuild_index")
        self.assertSameTree(py, node)

        # Contents.html: every link in it opens something, wherever the folder is
        page = (py / "Contents.html").read_text(encoding="utf-8")
        links = re.findall(r'href="([^"]+)"', page)
        self.assertGreater(len(links), 20)
        for link in links:
            self.assertTrue((py / urllib.parse.unquote(link)).exists(), link)
        self.assertNotIn("<script", page)

    def test_the_list_of_everyones_records(self):
        shared = {}
        for side in ("py", "js"):
            lab = self.tmp / side
            lab.mkdir()
            for who in ("alex", "jordan"):
                self.sandbox_copy(f"{side}/{who}", who)
            # an older notebook with an awkward name and no Contents.html, one whose list was cut short, one with nothing in it yet
            (lab / "Ana & \u00c9ric #2").mkdir()
            (lab / "jordan").rename(lab / "Jordan's notebook")
            shared[side] = lab
        for lab in shared.values():
            old = lab / "Ana & \u00c9ric #2"
            eln.set_notebook_owner(old, "Ana <Lopez>", "ANL")
            eln.create_experiment(old, "ANL", "Ana <Lopez>", 'KCl "titration" & <more>', today="2026-08-25")
            (old / "Contents.html").unlink()
            cut = lab / "Jordan's notebook" / "Contents.html"
            eln.write_text_lf(cut, cut.read_text(encoding="utf-8")[:2500])
            (lab / "New person" / "Experiments").mkdir(parents=True)
        page = shared["py"] / "Contents.html"

        # a save does not start such a list; asking for one does
        eln.create_sample(shared["py"] / "alex", "ALX", "plasmid", "one")
        tool(shared["js"] / "alex", "create_sample", {"sample_type": "plasmid", "title": "one"})
        self.assertFalse(page.exists() or (shared["js"] / "Contents.html").exists())
        for lab in shared.values():
            self.assertIs(eln.write_lab_contents(lab, create=True), True)
            self.assertIs(eln.write_lab_contents(lab, create=True), False)
        self.assertSameTree(shared["py"], shared["js"])
        text = page.read_text(encoding="utf-8")
        for said in ("ALXe0002", "JORe0001", "ANLe0001", "KCl &quot;titration&quot; &amp; &lt;more&gt;", "Ana &lt;Lopez&gt;", "New person"):
            self.assertIn(said, text)
        dates = re.findall(r'<td class="n">(\d{4}-\d\d-\d\d)</td><td class="n">(?:active|complete|paused)</td></tr>', text)
        self.assertEqual(dates, sorted(dates, reverse=True))
        self.assertEqual(len(dates), 6 + 4 + 1)
        links = re.findall(r'href="([^"]+)"', text)
        for link in links:
            self.assertTrue((shared["py"] / urllib.parse.unquote(eln.html.unescape(link))).exists(), link)

        # from then on every save brings it up to date, from either tool, and both write the same
        before = text
        made = eln.create_experiment(shared["py"] / "alex", "ALX", "Alex Example", "a new one", today=TODAY)
        tool(shared["js"] / "alex", "create_experiment", {"title": "a new one"})
        self.assertNotEqual(page.read_text(encoding="utf-8"), before)
        self.assertIn(made.id, page.read_text(encoding="utf-8"))
        self.assertSameTree(shared["py"], shared["js"])

        # the command makes the lists of all the notebooks again, and then this one
        code, out, err = self.cli("index", "--root", str(shared["py"]))
        self.assertEqual(code, 0, err)
        self.assertIn("everyone's records", out)
        self.assertTrue((shared["py"] / "Ana & \u00c9ric #2" / "Contents.html").exists())
        self.assertIn("Ana%20%26%20%C3%89ric%20%232/Contents.html", page.read_text(encoding="utf-8"))

        # a Contents.html that somebody else made is never replaced
        for lab in shared.values():
            eln.write_text_lf(lab / "Contents.html", "<p>ours</p>")
        self.assertEqual(self.cli("index", "--root", str(shared["py"]))[0], 1)
        eln.create_experiment(shared["py"] / "alex", "ALX", "Alex Example", "another", today=TODAY)
        tool(shared["js"] / "alex", "create_experiment", {"title": "another"})
        for lab in shared.values():
            self.assertEqual((lab / "Contents.html").read_text(encoding="utf-8"), "<p>ours</p>")

        # only what the tool itself writes is read back: nothing else can get into the shared list
        good = (shared["js"] / "alex" / "Contents.html").read_text(encoding="utf-8")
        cases = [good, good.replace("<h2>Samples", "<h2>Things"), good.replace("</html>", ""), good.replace("<tr><td", "<tr><td onclick=x", 1),
                 good.replace('<td class="n"><a href="', '<td class="n"><a href="javascript:', 1), good.replace('<td class="n"><a href="', '<td class="n"><a href="//x.org/', 1),
                 good.replace("</td></tr>", "<script>1</script></td></tr>", 1), good.replace("</td></tr>", "</td><td>one more</td></tr>", 1), good.replace("\n", "\r\n"), ""]
        want = [eln.read_contents(x) for x in cases]
        self.assertTrue(want[0])
        self.assertEqual(want[1:], [None] * (len(cases) - 1))
        self.assertEqual([x if x is None else {k: [[list(c) for c in r] for r in v] for k, v in x.items()} for x in want],
                         js("readContents", *[[x] for x in cases]))

    def test_a_file_changed_by_hand_becomes_a_record_again(self):
        root = self.sandbox_copy("js")
        vault = eln.load_vault(root)
        words = "The bands ran at 28 kDa."
        # no header at all
        bare = vault.by_id["ALXe0003"].path
        eln.write_text_lf(bare, f"# Typed in Notepad\n\n{words}\n")
        # the second --- line is gone
        open_header = vault.by_id["ALXe0004"].path
        eln.write_text_lf(open_header, open_header.read_text(encoding="utf-8").replace("\n---\n", "\n", 1))
        # saved with the Windows alphabet
        sample = vault.by_id["ALXa0002"].path
        sample.write_bytes("# anti-U1-70K\n\nKept at \u221220 \u00b0C, 5 \u00b5g.\n".replace("\u2212", "-").encode("cp1252"))
        # a copied folder given the next number, whose note still has the old ID, and one whose number is taken
        for name in ("ALXe0031_a copy", "ALXe0002_another copy"):
            shutil.copytree(vault.by_id["ALXe0001"].folder, root / "Experiments" / name)
        (root / "Experiments" / "ALXe0032_empty").mkdir()
        for path, new in ((bare, "ALXe0003"), (open_header, "ALXe0004"), (sample, "ALXa0002"),
                          (root / "Experiments" / "ALXe0031_a copy" / "1-notes" / "ALXe0001.md", "ALXe0031"),
                          (root / "Experiments" / "ALXe0032_empty" / "1-notes" / "ALXe0032.md", "ALXe0032")):
            done = tool(root, "repair_record", {"path": path.relative_to(root).as_posix()})
            self.assertEqual(done["id"], new)
        vault = eln.load_vault(root)
        self.assertEqual(vault.by_id["ALXe0003"].get("title"), "Typed in Notepad")
        self.assertIn(words, vault.by_id["ALXe0003"].path.read_text(encoding="utf-8"))
        self.assertIn("-20 \u00b0C, 5 \u00b5g", vault.by_id["ALXa0002"].path.read_text(encoding="utf-8"))
        self.assertIn("Which transcripts change splicing", eln.sections(vault.by_id["ALXe0004"].body)["Objective"])
        self.assertEqual(vault.by_id["ALXe0001"].folder.name[:9], "ALXe0001_")
        self.assertEqual(vault.by_id["ALXe0031"].get("title"), vault.by_id["ALXe0001"].get("title"))
        for new in ("ALXe0003", "ALXe0004", "ALXa0002", "ALXe0031", "ALXe0032"):
            self.assertEqual(vault.by_id[new].problems, [], new)
        out = subprocess.run([NODE, str(REPO_ROOT / "mcp" / "call.mjs"), "--root", str(root), "repair_record",
                              json.dumps({"path": "Experiments/ALXe0002_another copy/1-notes/ALXe0001.md"})], capture_output=True, text=True, encoding="utf-8")
        self.assertEqual(out.returncode, 1)
        self.assertIn("ALXe0033, the next free number", out.stderr)

    def test_a_section_is_never_lost(self):
        py, node = self.sandbox_copy("py"), self.sandbox_copy("js")

        def refused(name, args):
            out = subprocess.run([NODE, str(REPO_ROOT / "mcp" / "call.mjs"), "--root", str(node), name, json.dumps(args)],
                                 capture_output=True, text=True, encoding="utf-8")
            self.assertEqual(out.returncode, 1, out.stdout)
            return out.stderr
        path = eln.load_vault(py).by_id["ALXe0004"].path.relative_to(py)
        twice = (py / path).read_text(encoding="utf-8") + "\n## Results\n\nThe second Results.\n"
        for root in (py, node):
            eln.write_text_lf(root / path, twice)
        body = eln.split_front_matter(twice)[1]
        self.assertTrue(eln.sections(body)["Results"].endswith("The second Results."))
        self.assertEqual([list(x) for x in eln.sections(body).items()], js("sections", [body])[0])
        with self.assertRaises(eln.ElnError) as e:
            eln.write_section(twice, "Results", "new")
        self.assertIn("has 2 sections named 'Results'", str(e.exception))
        self.assertIn(str(e.exception), refused("write_section", {"id": "ALXe0004", "section": "Results", "text": "new"}))
        # adding is safe: it goes to the last one
        eln.write_text_lf(py / path, eln.write_section(twice, "Results", "And a third line.", mode="append"))
        tool(node, "write_section", {"id": "ALXe0004", "section": "Results", "text": "And a third line.", "mode": "append"})
        self.assertEqual((py / path).read_bytes(), (node / path).read_bytes())
        # a section that changed after it was read
        old = hashlib.sha256(b"what it was").hexdigest()
        self.assertIn("was changed by another program", refused("write_section", {"id": "ALXe0002", "section": "Results", "text": "x", "seen": old}))
        # a header problem that was there before does not block a save; a new one does
        note = eln.load_vault(node).by_id["ALXe0002"].path
        eln.write_text_lf(note, note.read_text(encoding="utf-8").replace("status: complete ", "status: finished "))
        text = note.read_text(encoding="utf-8")
        tool(node, "update_note", {"id": "ALXe0002", "text": text + "\nmore\n"})
        self.assertIn("date_started", refused("update_note", {"id": "ALXe0002", "text": text.replace("date_started: 2026-06-20", "date_started: June")}))

    def test_pictures_with_ordinary_names(self):
        for body, want in (("![](../5-figures/gel 1.png)", "../5-figures/gel 1.png"), ("![blot](<../5-figures/gel (1).png>)", "../5-figures/gel (1).png"),
                           ("![x](a%20b.png)", "a b.png"), ("![[gel 1.png]]", "gel 1.png"), ("![[gel.png|300]]", "gel.png"),
                           ('![x](a.png "a title")', "a.png"), ("![](gel (1).png) and (more)", "gel (1).png")):
            html = eln.md_to_html(body, img_src=lambda rel: "/file?p=" + rel)
            self.assertIn(f'src="/file?p={want}"', html, body)
            self.assertEqual(js("mdToHtml", [body])[0], html)

    def test_adopting_an_older_folder(self):
        py, node = self.tmp / "py", self.tmp / "js"
        noon = calendar.timegm((2019, 3, 5, 12, 0, 0))
        for root in (py, node):
            old = root / "Experiments" / "2019-03-04_PRMT5 western"
            (old / "scans" / "empty").mkdir(parents=True)
            (old / "scans" / "gel 1.tif").write_bytes(b"\x00\x01gel")
            (old / "notes, final.txt").write_bytes(b"ran it\n")  # bytes, so the size is the same on Windows
            (old / "README.md").write_bytes(b"old readme\n")
            (old / ".DS_Store").write_bytes(b"x")
            (root / "blot run").mkdir()
            (root / "blot run" / "a.csv").write_bytes(b"a,b\n")
            # sorted by parts: the same order on Windows, where pathlib ignores case when comparing
            for i, f in enumerate(sorted((p for p in root.rglob("*") if p.is_file()), key=lambda p: p.parts)):
                os.utime(f, (noon + i * 86400, noon + i * 86400))
        waiting = [p.relative_to(py).as_posix() for p in eln.adoptable_folders(py)]
        self.assertEqual(waiting, ["Experiments/2019-03-04_PRMT5 western", "blot run"])
        listed = tool(node, "adopt_folder", {})["folders"]
        self.assertEqual([f["path"] for f in listed], waiting)
        self.assertEqual(listed[0], {"path": waiting[0], "title": "PRMT5 western", "date": "2019-03-04"})
        self.assertEqual(tool(node, "notebook_overview")["folders_not_yet_records"], waiting)
        self.assertEqual(eln.guess_from_folder_name("20200115-KCl_titration (2)"), ("KCl titration (2)", "2020-01-15"))
        self.assertEqual(eln.guess_from_folder_name("run 20201341 x"), ("run 20201341 x", ""))

        a_py = eln.adopt_folder(py, py / waiting[0], "ALX", "Alex Example", today=TODAY)
        a_js = tool(node, "adopt_folder", {"folder": waiting[0], "initials": "ALX", "researcher": "Alex Example"})
        self.assertEqual((a_js["id"], a_js["path"]), ("ALXe0001", a_py.path.relative_to(py).as_posix()))
        self.assertEqual(a_js["extra"], [x.relative_to(py).as_posix() for x in a_py.extra])
        b_py = eln.adopt_folder(py, py / "blot run", "ALX", "Alex Example", title="Blot, second run", when="2020-01-15",
                                project="Some-Project", status="active", copy=True, today=TODAY)
        b_js = tool(node, "adopt_folder", {"folder": "blot run", "initials": "ALX", "researcher": "Alex Example", "title": "Blot, second run",
                                           "date": "2020-01-15", "project": "Some-Project", "status": "active", "copy": True})
        self.assertEqual((b_js["id"], b_js["warnings"]), (b_py.id, b_py.warnings))
        self.assertSameTree(py, node)

        for root in (py, node):
            self.assertFalse((root / waiting[0]).exists(), "the old folder was moved")
            self.assertTrue((root / "blot run" / "a.csv").exists(), "a copied folder stays where it was")
            kept = root / "Experiments" / "ALXe0001_PRMT5-western" / "2-data_raw" / "2019-03-04_PRMT5 western"
            self.assertEqual((kept / "scans" / "gel 1.tif").read_bytes(), b"\x00\x01gel")
            self.assertTrue((kept / "scans" / "empty").is_dir() and (kept / ".DS_Store").exists(), "moved whole")
            self.assertEqual(int((kept / "scans" / "gel 1.tif").stat().st_mtime), noon + 3 * 86400, "the file date is kept")
        note = (py / "Experiments" / "ALXe0001_PRMT5-western" / "1-notes" / "ALXe0001.md").read_text(encoding="utf-8")
        for line in ("title: PRMT5 western", "date_started: 2019-03-04", "date_completed: 2019-03-08", "tags: [adopted]",
                     "Not written. This record was made by adopting an older folder; see Files.",
                     "Adopted on 2026-10-03 from an older folder named `2019-03-04_PRMT5 western`. The folder was moved, as it was,"):
            self.assertIn(line, note)
        self.assertRegex(note, r"status: complete\b")
        listing = (py / "Experiments" / "ALXe0001_PRMT5-western" / "1-notes" / "ALXe0001_adopted-files.csv").read_text(encoding="utf-8")
        self.assertEqual(listing.splitlines()[:3], ["path,bytes,modified",
                                                     "2-data_raw/2019-03-04_PRMT5 western/.DS_Store,1,2019-03-05T12:00:00Z",
                                                     "2-data_raw/2019-03-04_PRMT5 western/README.md,11,2019-03-06T12:00:00Z"])
        self.assertIn('"2-data_raw/2019-03-04_PRMT5 western/notes, final.txt",7,', listing)
        self.assertEqual(eln.verify_manifest(py / "Experiments" / "ALXe0001_PRMT5-western", "ALXe0001"), ([], [], []))
        active = (py / b_py.path.relative_to(py)).read_text(encoding="utf-8")
        self.assertIn("date_started: 2020-01-15", active)
        self.assertIn("`date_started` is the date given. Correct", active)
        self.assertNotIn("Not written", active)
        want = py_validate_text(py)
        self.assertIn("0 errors", want)
        self.assertEqual(want, tool(node, "check_notebook", text=True))

        # what cannot be adopted is refused the same way
        for root in (py, node):
            (root / "hollow" / "inner").mkdir(parents=True)
        for folder, said in (("Experiments", "is part of the notebook"), ("Experiments/ALXe0001_PRMT5-western/2-data_raw", "already in an experiment record"),
                             ("hollow", "has no files in it"), ("nowhere", "there is no folder at")):
            with self.assertRaises(eln.ElnError) as cm:
                eln.adopt_folder(py, py / folder, "ALX", "Alex Example")
            self.assertIn(said, str(cm.exception))
            refused = subprocess.run([NODE, str(REPO_ROOT / "mcp" / "call.mjs"), "--root", str(node), "--initials", "ALX", "adopt_folder",
                                      json.dumps({"folder": folder})], capture_output=True, text=True)
            self.assertEqual(refused.returncode, 1, folder)
            self.assertIn(said, refused.stderr)
        self.assertSameTree(py, node)

        # the command line: list what is waiting, then adopt by the path the list shows
        (py / "Experiments" / "third old one").mkdir()
        (py / "Experiments" / "third old one" / "x.txt").write_text("x\n", encoding="utf-8")
        code, out, _ = self.cli("--root", str(py), "adopt")
        self.assertEqual(code, 0)
        self.assertIn("Experiments/third old one    title: third old one", out)
        code, out, err = self.cli("--root", str(py), "adopt", "Experiments/third old one", "--initials", "ALX", "--status", "active")
        self.assertEqual(code, 0, err)
        self.assertIn("Adopted third old one as ALXe0003", out)

    def test_export_as_a_folder_of_plain_files(self):
        py, node = self.sandbox_copy("py"), self.sandbox_copy("js")
        vault = eln.load_vault(py)
        chosen = eln.select_for_export(vault, "PRMT5-ChromatinRelease", [], None, False)
        r_py = eln.export_folder(vault, chosen, py / "Exports" / "export_PRMT5-ChromatinRelease_20261003", raw=False,
                                 project="PRMT5-ChromatinRelease")
        r_js = tool(node, "export_notes", {"project": "PRMT5-ChromatinRelease", "format": "folder", "raw": False})
        self.assertEqual(r_js["path"], "Exports/export_PRMT5-ChromatinRelease_20261003")
        self.assertEqual((r_js["experiments"], r_js["notes"], r_js["files"], r_js["bytes"]),
                         (r_py["experiments"], r_py["notes"], r_py["files"], r_py["bytes"]))
        self.assertSameTree(py, node)
        out = py / "Exports" / "export_PRMT5-ChromatinRelease_20261003"
        names = set(tree(out))
        self.assertTrue({"README.md", "all-notes.md", "Inventory/experiments.csv", "Protocols/P_WesternBlot.md"} <= names)
        self.assertEqual((out / "all-notes.md").read_text(encoding="utf-8"), eln.build_export(vault, chosen, project="PRMT5-ChromatinRelease"))
        raw_kept = [n for n in names if "/2-data_raw/" in n]
        self.assertTrue(raw_kept and all(n.endswith("/2-data_raw/README.md") for n in raw_kept), "raw data left out")
        self.assertIn("Raw data was left out", (out / "README.md").read_text(encoding="utf-8"))
        # the export is itself a notebook folder: the check runs on it and finds no errors
        exported = py_validate_text(out)
        self.assertIn("0 errors", exported)
        self.assertEqual(exported, tool(node / "Exports" / "export_PRMT5-ChromatinRelease_20261003", "check_notebook", text=True, ok_codes=(0, 2)))
        # the notebook's own check does not read Exports/
        self.assertEqual(py_validate_text(py), py_validate_text(self.sandbox_copy("untouched")))

        # everything, raw data included; a second export to the same place is refused
        r_py = eln.export_folder(vault, eln.select_for_export(vault, None, [], None, True), py / "Exports" / "export_all_20261003", everything=True)
        r_js = tool(node, "export_notes", {"all": True, "format": "folder"})
        self.assertEqual(r_js["path"], "Exports/export_all_20261003")
        self.assertEqual((r_js["files"], r_js["bytes"]), (r_py["files"], r_py["bytes"]))
        self.assertSameTree(py, node)
        self.assertTrue(any("/2-data_raw/" in n and not n.endswith("README.md") for n in tree(py / "Exports" / "export_all_20261003")))
        with self.assertRaises(eln.ElnError):
            eln.export_folder(vault, chosen, py / "Exports" / "export_all_20261003")
        # a second export on the same day does not overwrite and does not fail: it gets -2
        code, out_text, err = self.cli("--root", str(py), "export", "--all", "--format", "folder")
        self.assertEqual(code, 0, err)
        again = tool(node, "export_notes", {"all": True, "format": "folder"})
        self.assertEqual(again["path"], "Exports/export_all_20261003-2")
        self.assertSameTree(py, node)
        # a project and a status together narrow each other; everything together with a filter is refused
        both = tool(node, "export_notes", {"project": "PRMT5-ChromatinRelease", "status": "active"})
        self.assertEqual(both["experiments"], ["ALXe0004", "ALXe0005"])
        self.assertEqual(both["experiments"], [n.id for n in eln.select_for_export(vault, "PRMT5-ChromatinRelease", [], "active", False)])
        with self.assertRaises(eln.ElnError):
            eln.select_for_export(vault, "PRMT5-ChromatinRelease", [], None, True)
        refused = subprocess.run([NODE, str(REPO_ROOT / "mcp" / "call.mjs"), "--root", str(node), "export_notes",
                                  '{"all": true, "status": "active"}'], capture_output=True, text=True)
        self.assertEqual(refused.returncode, 1)
        self.assertIn("not both", refused.stderr)
        code, out_text, err = self.cli("--root", str(py), "export", "--status", "active", "--format", "folder", "--no-raw")
        self.assertEqual(code, 0, err)
        self.assertIn("as a folder of plain files", out_text)
        self.assertTrue((py / "Exports" / "export_active_20261003" / "README.md").exists())

    def test_findings_from_the_second_review_stay_fixed(self):
        """Each block is a problem a reviewer found with made-up data; both tools must handle it the same way."""
        py, node = self.sandbox_copy("py"), self.sandbox_copy("js")

        # two programs creating records at the same moment: no ID is given out twice, no sample is overwritten
        script = ("import sys, importlib.util as u; s = u.spec_from_file_location('eln', sys.argv[1]); m = u.module_from_spec(s); "
                  "s.loader.exec_module(m); k = sys.argv[3]; "
                  "r = m.create_sample(m.Path(sys.argv[2]), 'ALX', 'plasmid', 'race ' + k) if k[0] == 's' else "
                  "m.create_experiment(m.Path(sys.argv[2]), 'ALX', 'Alex Example', 'race ' + k); print(r.id)")
        call = [NODE, str(REPO_ROOT / "mcp" / "call.mjs"), "--root", str(py)]
        jobs = []
        for i in range(4):
            jobs.append(subprocess.Popen([sys.executable, "-c", script, str(REPO_ROOT / "scripts" / "eln.py"), str(py), f"s{i}"], stdout=subprocess.PIPE, text=True))
            jobs.append(subprocess.Popen(call + ["create_sample", json.dumps({"sample_type": "plasmid", "title": f"race js {i}"})], stdout=subprocess.PIPE, text=True))
            jobs.append(subprocess.Popen([sys.executable, "-c", script, str(REPO_ROOT / "scripts" / "eln.py"), str(py), f"e{i}"], stdout=subprocess.PIPE, text=True))
            jobs.append(subprocess.Popen(call + ["create_experiment", json.dumps({"title": f"race js {i}"})], stdout=subprocess.PIPE, text=True))
        outs = [j.communicate()[0] for j in jobs]
        self.assertTrue(all(j.returncode == 0 for j in jobs))
        self.assertEqual(len(list((py / "Samples").glob("ALXp*.md"))), 8, "eight samples asked for, eight files")
        folders = [p.name[:8] for p in (py / "Experiments").iterdir() if p.name.startswith("ALXe")]
        self.assertEqual(len(folders), len(set(folders)), "no experiment ID twice")
        self.assertEqual(len(folders), 6 + 8)
        self.assertIn("0 errors", py_validate_text(py))
        self.assertFalse((py / ".eln-lock").exists())
        self.assertIn("last_ids: [ALXa0003, ALXc0002, ALXe0014, ALXf0001, ALXi0001, ALXp0008]", (py / "notebook.md").read_text(encoding="utf-8"))
        shutil.rmtree(py)
        py = self.sandbox_copy("py")

        # hidden data files are in the manifest; operating-system litter is not
        for root in (py, node):
            raw = next((root / "Experiments").glob("ALXe0003_*")) / "2-data_raw"
            (raw / ".RData").write_bytes(b"workspace")
            (raw / ".DS_Store").write_bytes(b"x")
            (raw / "._resource").write_bytes(b"x")
        eln.complete_experiment(py, "ALXe0003")
        tool(node, "complete_experiment", {"id": "ALXe0003"})
        manifest = next((py / "Experiments").glob("ALXe0003_*/1-notes/ALXe0003_MANIFEST.sha256")).read_text(encoding="utf-8")
        self.assertIn("2-data_raw/.RData", manifest)
        self.assertNotIn(".DS_Store", manifest)
        self.assertNotIn("._resource", manifest)
        self.assertSameTree(py, node)
        for root in (py, node):
            (next((root / "Experiments").glob("ALXe0003_*")) / "2-data_raw" / ".RData").write_bytes(b"changed!!")
        self.assertEqual(eln.verify_manifest(next((py / "Experiments").glob("ALXe0003_*")), "ALXe0003")[1], ["2-data_raw/.RData"])
        self.assertEqual(tool(node, "verify_files", {"id": "ALXe0003"}, ok_codes=(2,))["results"][0]["modified"], ["2-data_raw/.RData"])

        # a completed experiment whose manifest was deleted is reported, not passed over
        for root in (py, node):
            next((root / "Experiments").glob("ALXe0001_*/1-notes/ALXe0001_MANIFEST.sha256")).unlink()
        code, out, _ = self.cli("--root", str(py), "verify")
        self.assertEqual(code, 1)
        self.assertIn("ALXe0001: is complete, but there is no manifest to compare with", out)
        self.assertEqual(tool(node, "verify_files", {}, text=True, ok_codes=(2,)).replace("mark the experiment complete again", "X"),
                         out.replace("re-run `eln.py complete ID`", "X"))

        # a snapshot lists the files of the experiment, not itself or the manifest, so writing it twice gives the same file
        snap = next((py / "Experiments").glob("ALXe0002_*/1-notes/ALXe0002_snapshot_20260708.html"))
        before = snap.read_bytes()
        self.assertNotIn(b"MANIFEST.sha256</td>", before)
        eln.complete_experiment(py, "ALXe0002")
        tool(node, "complete_experiment", {"id": "ALXe0002"})
        self.assertEqual(snap.read_bytes(), before)
        self.assertEqual(next((node / "Experiments").glob("ALXe0002_*/1-notes/ALXe0002_snapshot_20260708.html")).read_bytes(), before)

        # two experiment folders with the same ID (a hand merge): an export refuses instead of dropping one
        for root in (py, node):
            src = next((root / "Experiments").glob("ALXe0004_*"))
            shutil.copytree(src, src.with_name("ALXe0004_copied-by-hand"))
        with self.assertRaises(eln.ElnError) as cm:
            eln.select_for_export(eln.load_vault(py), None, [], None, True)
        self.assertIn("two experiments have the ID ALXe0004", str(cm.exception))
        refused = subprocess.run([NODE, str(REPO_ROOT / "mcp" / "call.mjs"), "--root", str(node), "export_notes", '{"all": true}'], capture_output=True, text=True)
        self.assertEqual(refused.returncode, 1)
        self.assertIn("two experiments have the ID ALXe0004", refused.stderr)
        for root in (py, node):
            shutil.rmtree(next((root / "Experiments").glob("ALXe0004_copied-by-hand")))

        # notebook.md someone edited into a form the tools cannot keep: it is left alone, and Check says so
        for root in (py, node):
            eln.write_text_lf(root / "notebook.md", "---\ntype: notebook\nowner: Alex Example\ninitials: ALX\nlast_ids:\n  - ALXe0006\n---\nmine\n")
        r_py = eln.create_experiment(py, "ALX", "Alex Example", "after the edit")
        r_js = tool(node, "create_experiment", {"title": "after the edit"})
        self.assertEqual((r_py.id, r_js["id"]), ("ALXe0007", "ALXe0007"))
        self.assertIn("  - ALXe0006\n---\nmine\n", (py / "notebook.md").read_text(encoding="utf-8"))
        self.assertSameTree(py, node)
        want = py_validate_text(py)
        self.assertIn("notebook.md\n  WARN   indented line in header", want)
        self.assertIn("the last IDs are not being remembered", want)
        self.assertEqual(want, tool(node, "check_notebook", text=True))
        # a deleted notebook.md is made again from what the folders show, not from nothing
        for root in (py, node):
            (root / "notebook.md").unlink()
        eln.create_sample(py, "ALX", "plasmid", "after the loss")
        tool(node, "create_sample", {"sample_type": "plasmid", "title": "after the loss", "initials": "ALX"})
        self.assertIn("last_ids: [ALXa0003, ALXc0002, ALXe0007, ALXf0001, ALXi0001, ALXp0001]", (py / "notebook.md").read_text(encoding="utf-8"))
        self.assertSameTree(py, node)

        # whose record: the notebook's owner comes before settings saved on the computer; a flag comes before both
        jordan = self.sandbox_copy("jordan-notebook", "jordan")
        made = tool(jordan, "create_experiment", {"title": "saved settings say someone else"}, initials="", researcher="")
        self.assertEqual(made["id"], "JORe0005")
        env = dict(os.environ, AI_ELN_INITIALS="ALX", AI_ELN_RESEARCHER="Alex Example", AI_ELN_CONFIG=str(self.tmp / "none.json"))
        saved = subprocess.run([NODE, str(REPO_ROOT / "mcp" / "call.mjs"), "--root", str(jordan), "create_experiment", '{"title": "env says ALX"}'],
                               capture_output=True, text=True, env=env)
        self.assertEqual(json.loads(saved.stdout)["id"], "JORe0006", saved.stderr)
        self.assertIn("researcher: Jordan Example", (jordan / json.loads(saved.stdout)["path"]).read_text(encoding="utf-8"))
        os.environ.update(AI_ELN_INITIALS="ALX", AI_ELN_RESEARCHER="Alex Example")
        try:
            code, out, err = self.cli_env("--root", str(jordan), "new", "experiment", "--title", "python, env says ALX")
            self.assertIn("JORe0007", out, err)
            # other initials are refused in a notebook that names its owner: that record belongs in another notebook
            code, out, err = self.cli_env("--root", str(jordan), "new", "experiment", "--title", "a flag", "--initials", "QQQ")
            self.assertEqual(code, 1)
            self.assertIn("this notebook belongs to Jordan Example (JOR)", err)
        finally:
            del os.environ["AI_ELN_INITIALS"], os.environ["AI_ELN_RESEARCHER"]
        refused = subprocess.run([NODE, str(REPO_ROOT / "mcp" / "call.mjs"), "--root", str(jordan), "--initials", "QQQ", "create_experiment", '{"title": "js flag"}'],
                                 capture_output=True, text=True)
        self.assertEqual(refused.returncode, 1)
        self.assertIn("this notebook belongs to Jordan Example (JOR)", refused.stderr)
        self.assertEqual(list((jordan / "Experiments").glob("QQQ*")), [])

        # the folder that holds the notebooks is not a notebook
        lab = self.tmp / "lab"
        shutil.copytree(REPO_ROOT / "sandbox" / "jordan", lab / "jordan")
        shutil.copytree(REPO_ROOT / "sandbox" / "alex", lab / "alex")
        for argv in (("validate",), ("find", "--text", "SNRPB"), ("new", "experiment", "--title", "x", "--initials", "ZZZ")):
            code, out, err = self.cli("--root", str(lab), *argv)
            self.assertEqual(code, 1, argv)
            self.assertIn("is not a notebook. It holds 2 notebooks (alex, jordan)", err)
        for name, args in (("check_notebook", {}), ("find_notes", {"text": "SNRPB"}), ("create_experiment", {"title": "x", "initials": "ZZZ"})):
            refused = subprocess.run([NODE, str(REPO_ROOT / "mcp" / "call.mjs"), "--root", str(lab), name, json.dumps(args)], capture_output=True, text=True)
            self.assertEqual(refused.returncode, 1, name)
            self.assertIn("is not a notebook. It holds 2 notebooks (alex, jordan)", refused.stderr)
        self.assertEqual(sorted(p.name for p in lab.iterdir()), ["alex", "jordan"], "nothing was created next to them")

    @unittest.skipIf(os.name == "nt", "symbolic links need extra rights on Windows")
    def test_links_are_never_followed_when_adopting(self):
        py, node = self.tmp / "py", self.tmp / "js"
        outside = self.tmp / "outside"
        outside.mkdir()
        (outside / "secret.txt").write_bytes(b"not part of any notebook\n")
        for root in (py, node):
            other = root / "Experiments" / "other project"
            other.mkdir(parents=True)
            (other / "precious.csv").write_bytes(b"a,b\n1,2\n")
            old = root / "Experiments" / "2019-03-04 linked"
            old.mkdir()
            (old / "data.txt").write_bytes(b"data\n")
            os.symlink("../other project", old / "see_other")
            os.symlink(str(outside / "secret.txt"), old / "leak.txt")
            os.symlink("nowhere", old / "dangling")
        eln.adopt_folder(py, py / "Experiments" / "2019-03-04 linked", "ALX", "Alex Example", today=TODAY)
        r = tool(node, "adopt_folder", {"folder": "Experiments/2019-03-04 linked", "initials": "ALX", "researcher": "Alex Example"})
        self.assertEqual(r["warnings"], [])
        for root in (py, node):
            self.assertEqual((root / "Experiments" / "other project" / "precious.csv").read_bytes(), b"a,b\n1,2\n", "the other folder is untouched")
            self.assertFalse((root / "Experiments" / "2019-03-04 linked").exists())
            kept = root / "Experiments" / "ALXe0001_linked" / "2-data_raw" / "2019-03-04 linked"
            self.assertTrue((kept / "see_other").is_symlink() and (kept / "leak.txt").is_symlink() and (kept / "dangling").is_symlink())
            listing = (root / "Experiments" / "ALXe0001_linked" / "1-notes" / "ALXe0001_adopted-files.csv").read_text(encoding="utf-8")
            self.assertEqual(len(listing.splitlines()), 2, "only the real file is listed")
            manifest = (root / "Experiments" / "ALXe0001_linked" / "1-notes" / "ALXe0001_MANIFEST.sha256").read_text(encoding="utf-8")
            self.assertNotIn("leak.txt", manifest)
            self.assertNotIn("precious.csv", manifest)
        self.assertEqual((outside / "secret.txt").read_bytes(), b"not part of any notebook\n")
        # a link to a folder is not itself adopted
        for root in (py, node):
            os.symlink(str(outside), root / "Experiments" / "link to outside")
            os.symlink("other project", root / "Experiments" / "link inside")
        for name in ("link to outside", "link inside"):
            with self.assertRaises(eln.ElnError):
                eln.adopt_folder(py, py / "Experiments" / name, "ALX", "Alex Example", today=TODAY)
            refused = subprocess.run([NODE, str(REPO_ROOT / "mcp" / "call.mjs"), "--root", str(node), "--initials", "ALX", "adopt_folder",
                                      json.dumps({"folder": f"Experiments/{name}"})], capture_output=True, text=True)
            self.assertEqual(refused.returncode, 1, name)
        self.assertTrue((outside / "secret.txt").exists())
        # an export does not copy what a link points to
        for root in (py, node):
            os.symlink(str(outside / "secret.txt"), root / "Experiments" / "ALXe0001_linked" / "4-data_processed" / "ALXe0001_leak.txt")
        vault = eln.load_vault(py)
        eln.export_folder(vault, eln.select_for_export(vault, None, [], None, True), py / "Exports" / "export_all_20261003", everything=True)
        tool(node, "export_notes", {"all": True, "format": "folder"})
        for root in (py, node):
            self.assertFalse(any("leak" in n for n in tree(root / "Exports")), "no linked file in the export")

    def test_eln_archive(self):
        root = self.sandbox_copy("s")
        vault = eln.load_vault(root)
        exps = eln.select_for_export(vault, None, ["ALXe0002", "ALXe0003"], None, False)
        py_bytes = eln.build_eln(vault, exps, root_name=f"export_ALXe0002-ALXe0003_{TODAY.replace('-', '')}")
        r = tool(root, "export_notes", {"experiment_ids": ["ALXe0002", "ALXe0003"], "format": "eln"})
        self.assertEqual(r["path"], f"Inventory/export_ALXe0002-ALXe0003_{TODAY.replace('-', '')}.eln")
        with zipfile.ZipFile(io.BytesIO(py_bytes)) as zp, zipfile.ZipFile(root / r["path"]) as zj:
            self.assertIsNone(zj.testzip())
            self.assertEqual(sorted(zp.namelist()), sorted(zj.namelist()))
            meta_name = next(n for n in zj.namelist() if n.endswith("ro-crate-metadata.json"))
            for name in zp.namelist():
                if name != meta_name:
                    self.assertEqual(zp.read(name), zj.read(name), name)
            mp, mj = json.loads(zp.read(meta_name)), json.loads(zj.read(meta_name))

            def without_media_type(crate):
                # Python asks the operating system for media types, so they differ between machines
                return [{k: v for k, v in node.items() if k != "encodingFormat"} for node in crate["@graph"]]
            self.assertEqual(without_media_type(mj), without_media_type(mp))
            self.assertEqual(mj["@context"], mp["@context"])
            formats = {n["name"].rsplit(".", 1)[-1]: n["encodingFormat"] for n in mj["@graph"] if n.get("@type") == "File"}
            self.assertEqual(formats["md"], "text/markdown")
            self.assertEqual(formats["png"], "image/png")
            self.assertEqual(formats["csv"], "text/csv")
            self.assertEqual(formats["sha256"], "application/octet-stream")


if __name__ == "__main__":
    unittest.main()
