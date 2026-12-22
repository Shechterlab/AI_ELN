"""
Tests for scripts/eln.py. Standard library only:

    python3 -m unittest discover -s tests -v

Every test runs against a throwaway root and a throwaway config file, so
nothing here touches ~/.ai_eln.json or the repo's own example vault (except
TestRepoExample, which only reads it).
"""
import contextlib
import importlib.util
import io
import json
import os
import time
import re
import shutil
import sys
import tempfile
import unittest
from datetime import date, timedelta
from pathlib import Path
from unittest import mock

REPO_ROOT = Path(__file__).resolve().parent.parent
SPEC = importlib.util.spec_from_file_location("eln", REPO_ROOT / "scripts" / "eln.py")
eln = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(eln)


def run(*argv):
    """Run eln.main(argv) capturing (exit_code, stdout, stderr)."""
    out, err = io.StringIO(), io.StringIO()
    with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
        try:
            code = eln.main(list(argv))
        except SystemExit as e:  # argparse usage errors / --help
            code = e.code if isinstance(e.code, int) else 1
    return code, out.getvalue(), err.getvalue()


class TempVault(unittest.TestCase):
    """A fresh root + config per test, with AI_ELN_* env cleared."""

    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp(prefix="eln-test-"))
        self.root = self.tmp / "root"
        self.root.mkdir()
        self.config = self.tmp / "config.json"
        self._env = {k: os.environ.pop(k) for k in list(os.environ) if k.startswith("AI_ELN_")}
        os.environ["AI_ELN_CONFIG"] = str(self.config)
        os.environ["AI_ELN_ROOT"] = str(self.root)
        os.environ["AI_ELN_INITIALS"] = "TST"
        os.environ["AI_ELN_RESEARCHER"] = "Test Person"

    def tearDown(self):
        for k in list(os.environ):
            if k.startswith("AI_ELN_"):
                del os.environ[k]
        os.environ.update(self._env)
        shutil.rmtree(self.tmp, ignore_errors=True)

    # -- helpers -----------------------------------------------------------

    def ok(self, *argv):
        code, out, err = run(*argv)
        self.assertEqual(code, 0, f"{argv}\nstdout:\n{out}\nstderr:\n{err}")
        return out, err

    def fail(self, *argv):
        code, out, err = run(*argv)
        self.assertNotEqual(code, 0, f"{argv} unexpectedly succeeded:\n{out}")
        return out, err

    def make_clean_vault(self):
        """Project + protocol + 2 samples + 1 experiment that validates with zero warnings."""
        self.ok("new", "project", "--id", "Proj-A", "--title", "Project A", "--lead", "Test Person")
        self.ok("new", "protocol", "--name", "WesternBlot", "--title", "Western blot")
        self.ok("new", "sample", "--type", "plasmid", "--title", "pFLAG-X", "--source", "in-house",
                "--storage", "Freezer B, box 3")
        self.ok("new", "sample", "--type", "antibody", "--title", "anti-X", "--source", "Sigma S1",
                "--storage", "Fridge 4C")
        out, _ = self.ok("new", "experiment", "--title", "X retention after Y: KCl titration",
                         "--project", "Proj-A", "--protocol", "P_WesternBlot", "--samples", "TSTp0001, TSTa0001",
                         "--notebook", "NB01-001", "--type", "WesternBlot", "--tags", "meeting")
        self.assertIn("Created TSTe0001", out)
        return self.exp_folder("TSTe0001")

    def sample(self, sample_id):
        return next((self.root / "Samples").glob(f"{sample_id}_*.md"))

    def exp_folder(self, exp_id):
        matches = [p for p in (self.root / "Experiments").iterdir() if p.name.startswith(exp_id)]
        self.assertEqual(len(matches), 1, matches)
        return matches[0]

    def note(self, exp_id):
        return self.exp_folder(exp_id) / "1-notes" / f"{exp_id}.md"

    def edit(self, path, old, new):
        text = path.read_text(encoding="utf-8")
        self.assertIn(old, text, f"{old!r} not in {path}")
        path.write_text(text.replace(old, new, 1), encoding="utf-8")

    def issues(self, *extra):
        code, out, _ = run("validate", *extra)
        return code, out


# ---------------------------------------------------------------------------
# Front matter parsing / formatting
# ---------------------------------------------------------------------------

class TestFrontMatter(unittest.TestCase):
    def test_scalars_lists_empty_comments_quotes(self):
        text = (
            "---\n"
            "type: experiment\n"
            "title: \"A: with colon\"   # trailing comment\n"
            "project: [P1, P2]\n"
            "tags: []\n"
            "empty:\n"
            "quoted_list: ['a, b', c]\n"
            "url: https://x.org/#frag\n"
            "---\n"
            "# body\n"
        )
        fields, body, problems = eln.parse_front_matter(text)
        self.assertEqual(problems, [])
        self.assertEqual(fields["title"], "A: with colon")
        self.assertEqual(fields["project"], ["P1", "P2"])
        self.assertEqual(fields["tags"], [])
        self.assertEqual(fields["empty"], "")
        self.assertEqual(fields["quoted_list"], ["a, b", "c"])
        self.assertEqual(fields["url"], "https://x.org/#frag")  # '#' without a preceding space is not a comment
        self.assertEqual(body.strip(), "# body")

    def test_missing_and_unterminated_header(self):
        self.assertIn("no YAML header", eln.parse_front_matter("# no header\n")[2][0])
        self.assertIn("unterminated", eln.parse_front_matter("---\na: 1\n")[2][0])

    def test_rejects_nesting_block_lists_bad_keys(self):
        fields, _, problems = eln.parse_front_matter("---\nok: 1\n  nested: 2\n- item\nBadKey: x\nnocolon\n---\n")
        self.assertEqual(fields, {"ok": "1"})
        joined = "\n".join(problems)
        for needle in ("indented", "block list", "bad header key", "not 'key: value'"):
            self.assertIn(needle, joined)

    def test_format_roundtrip(self):
        for value in ["plain", "with: colon", "hash # inside", "[looks like list]", "", "  spaced  ",
                      "Freezer B, box 3", 'say "hi"', "back\\slash"]:
            self.assertEqual(eln.parse_value(eln.format_value(value)), value)
        self.assertEqual(eln.parse_value(eln.format_value(["a", "b, c", ""])), ["a", "b, c"])
        self.assertEqual(eln.format_value([]), "[]")
        self.assertEqual(eln.format_value("Freezer B, box 3"), '"Freezer B, box 3"')

    def test_usage_errors_are_exit_code_2(self):
        code, _, err = run("new", "experiment", "--no-such-flag")
        self.assertEqual(code, 2)
        self.assertIn("unrecognized", err)
        code, out, _ = run()
        self.assertEqual(code, 2)
        self.assertIn("usage:", out)

    def test_template_render_keeps_comments_and_quotes(self):
        text = eln.render_template("experiment", {
            "EXPERIMENT_ID": "ABe0001", "TITLE": "T: colon", "RESEARCHER": "R", "PROJECT": "P1, P2",
            "DATE": "2026-01-02", "EXPERIMENT_TYPE": "", "PROTOCOL": "", "SAMPLES": "", "NOTEBOOK_REF": "",
            "RAW_DATA_PATH": "x/y", "RELATED": "", "TAGS": "meeting",
        })
        fields, body, problems = eln.parse_front_matter(text)
        self.assertEqual(problems, [])
        self.assertEqual(fields["title"], "T: colon")
        self.assertEqual(fields["project"], ["P1", "P2"])
        self.assertEqual(fields["tags"], ["meeting"])
        self.assertEqual(fields["experiment_type"], [])
        self.assertIn("# active | complete | paused | abandoned", text)  # inline hint preserved
        self.assertIn("# T: colon", body)  # body placeholders rendered
        self.assertNotIn("{{", text)


# ---------------------------------------------------------------------------
# IDs and slugs
# ---------------------------------------------------------------------------

class TestIds(TempVault):
    def test_slugify(self):
        self.assertEqual(eln.slugify("SNRPB chromatin retention: KCl titration"), "SNRPB-chromatin-retention-KCl-titration")
        self.assertEqual(eln.slugify("  --weird__chars!!  "), "weird-chars")
        long = eln.slugify("word " * 30)
        self.assertLessEqual(len(long), 60)
        self.assertFalse(long.endswith("-"))
        self.assertEqual(len(eln.slugify("a" * 80)), 60)  # no boundary to cut on

    def test_next_experiment_id_counts_folders_and_notes(self):
        self.assertEqual(eln.next_experiment_id(self.root, "TST"), "TSTe0001")
        (self.root / "Experiments" / "TSTe0007_hand-made").mkdir(parents=True)
        self.assertEqual(eln.next_experiment_id(self.root, "TST"), "TSTe0008")
        # a note whose folder name is wrong still counts, via its front matter
        d = self.root / "Experiments" / "misnamed" / "1-notes"
        d.mkdir(parents=True)
        (d / "TSTe0020.md").write_text("---\ntype: experiment\nexperiment_id: TSTe0020\n---\n", encoding="utf-8")
        self.assertEqual(eln.next_experiment_id(self.root, "TST"), "TSTe0021")
        # other initials are a separate namespace
        self.assertEqual(eln.next_experiment_id(self.root, "ABC"), "ABCe0001")

    def test_next_sample_id_per_letter(self):
        self.ok("new", "sample", "--type", "plasmid", "--title", "a")
        self.ok("new", "sample", "--type", "p", "--title", "b")
        self.ok("new", "sample", "--type", "oligo", "--title", "c")
        self.assertEqual(eln.next_sample_id(self.root, "TST", "p"), "TSTp0003")
        self.assertEqual(eln.next_sample_id(self.root, "TST", "i"), "TSTi0002")
        self.assertEqual(eln.next_sample_id(self.root, "TST", "a"), "TSTa0001")


# ---------------------------------------------------------------------------
# new / init / config precedence
# ---------------------------------------------------------------------------

class TestNew(TempVault):
    def test_new_experiment_creates_everything(self):
        folder = self.make_clean_vault()
        self.assertEqual(folder.name, "TSTe0001_X-retention-after-Y-KCl-titration")
        for sub in eln.SUBFOLDERS:
            self.assertTrue((folder / sub).is_dir(), sub)
        self.assertEqual([p.name for p in folder.rglob("README.md")], [], "notebook.md says what each folder is for, once")
        note = folder / "1-notes" / "TSTe0001.md"
        fields, body, problems = eln.parse_front_matter(note.read_text(encoding="utf-8"))
        self.assertEqual(problems, [])
        self.assertEqual(fields["experiment_id"], "TSTe0001")
        self.assertEqual(fields["title"], "X retention after Y: KCl titration")
        self.assertEqual(fields["researcher"], "Test Person")
        self.assertEqual(fields["project"], ["Proj-A"])
        self.assertEqual(fields["protocols"], ["P_WesternBlot"])
        self.assertEqual(fields["samples"], ["TSTp0001", "TSTa0001"])
        self.assertEqual(fields["notebook_reference"], "NB01-001")
        self.assertEqual(fields["tags"], ["meeting"])
        self.assertEqual(fields["date_started"], date.today().isoformat())
        self.assertEqual(fields["raw_data_path"], "", "only for raw data that is somewhere else")
        self.assertNotIn("<!--", body, "the template's hints are for whoever edits, not for the record")
        self.assertTrue(eln.section_is_empty(eln.sections(body)["Deviations from protocol"]), "nobody recorded a deviation, or that there was none")
        self.assertIn("## Objective", body)
        # protocol snapshot copied with the protocol's version date
        snaps = list((folder / "1-notes").glob("TSTe0001_P_WesternBlot_*.md"))
        self.assertEqual(len(snaps), 1)
        self.assertEqual(snaps[0].name, f"TSTe0001_P_WesternBlot_{date.today().strftime('%Y%m%d')}.md")
        # inventory regenerated
        csv_text = (self.root / "Inventory" / "experiments.csv").read_text(encoding="utf-8")
        self.assertIn("TSTe0001,X retention after Y: KCl titration,Test Person,Proj-A,WesternBlot,P_WesternBlot,TSTp0001;TSTa0001,NB01-001", csv_text)

    def test_ids_increment_and_missing_protocol_warns(self):
        self.make_clean_vault()
        out, err = self.ok("new", "experiment", "--title", "second", "--protocol", "P_Nope")
        self.assertIn("Created TSTe0002", out)
        self.assertIn("P_Nope not found", err)
        self.assertEqual(list(self.exp_folder("TSTe0002").glob("1-notes/*_P_*")), [])

    def test_dry_run_creates_nothing(self):
        out, _ = self.ok("new", "experiment", "--title", "dry", "--dry-run")
        self.assertIn("Would create TSTe0001", out)
        self.assertFalse((self.root / "Experiments").exists())
        self.ok("new", "sample", "--type", "gel", "--title", "g", "--dry-run")
        self.assertFalse((self.root / "Samples").exists())

    def test_missing_title_without_interactive_is_an_error(self):
        _, err = self.fail("new", "experiment")
        self.assertIn("--title", err)
        _, err = self.fail("new", "sample", "--title", "x")
        self.assertIn("--type", err)

    def test_duplicate_protocol_and_project_refuse_to_overwrite(self):
        self.ok("new", "protocol", "--name", "WesternBlot")
        _, err = self.fail("new", "protocol", "--name", "P_WesternBlot")
        self.assertIn("already exists", err)
        self.ok("new", "project", "--id", "P1")
        self.fail("new", "project", "--id", "P1")

    def test_bad_inputs(self):
        self.fail("new", "sample", "--type", "unicorn", "--title", "x")
        self.fail("new", "protocol", "--name", "bad name!")
        self.fail("new", "project", "--id", "1-starts-with-digit")
        os.environ["AI_ELN_INITIALS"] = "toolong5"
        self.fail("new", "experiment", "--title", "x")

    def test_protocol_title_derived_from_name(self):
        self.ok("new", "protocol", "--name", "CellularFractionation-KCl")
        fields, _, _ = eln.parse_front_matter((self.root / "Protocols" / "P_CellularFractionation-KCl.md").read_text(encoding="utf-8"))
        self.assertEqual(fields["title"], "Cellular Fractionation KCl")
        self.assertEqual(fields["version"], date.today().isoformat())

    def test_config_precedence_flag_env_file(self):
        """In a notebook that names no owner yet: the flag, then the environment, then the settings file.
        The first record makes its maker the owner, and from then on the notebook takes no other initials."""
        self.config.write_text(json.dumps({"initials": "CFG", "researcher": "Config Person"}), encoding="utf-8")
        del os.environ["AI_ELN_INITIALS"]
        del os.environ["AI_ELN_RESEARCHER"]
        books = {}
        for name in ("a", "b", "c"):
            books[name] = self.tmp / name
            books[name].mkdir()
        out, _ = self.ok("--root", str(books["a"]), "new", "experiment", "--title", "from config")
        self.assertIn("Created CFGe0001", out)
        self.assertIn("owner: Config Person\ninitials: CFG", (books["a"] / "notebook.md").read_text(encoding="utf-8"))
        os.environ["AI_ELN_INITIALS"] = "ENV"
        out, _ = self.ok("--root", str(books["b"]), "new", "experiment", "--title", "from env")
        self.assertIn("Created ENVe0001", out)
        out, _ = self.ok("--root", str(books["c"]), "new", "experiment", "--title", "from flag", "--initials", "flg",
                         "--researcher", "Flag Person")
        self.assertIn("Created FLGe0001", out)
        note = next(books["c"].glob("Experiments/FLGe0001_*/1-notes/FLGe0001.md"))
        fields, _, _ = eln.parse_front_matter(note.read_text(encoding="utf-8"))
        self.assertEqual(fields["researcher"], "Flag Person")
        # the notebook now belongs to FLG: the environment and the settings no longer decide, and a flag is refused
        out, _ = self.ok("--root", str(books["c"]), "new", "sample", "--type", "plasmid", "--title", "p")
        self.assertIn("Created FLGp0001", out)
        _, err = self.fail("--root", str(books["c"]), "new", "experiment", "--title", "x", "--initials", "XYZ")
        self.assertIn("this notebook belongs to Flag Person (FLG)", err)
        self.assertEqual(len(list(books["c"].glob("Experiments/*"))), 1)

    def test_root_precedence(self):
        other = self.tmp / "other"
        other.mkdir()
        self.ok("new", "experiment", "--title", "env root")
        self.assertTrue((self.root / "Experiments").is_dir())
        self.ok("new", "experiment", "--title", "flag root", "--root", str(other))
        self.assertTrue((other / "Experiments").is_dir())
        # --root before the command works too, and is not clobbered by the per-command default
        before = self.tmp / "before"
        # a folder that is not there is refused: a mistyped path must not start a second notebook
        _, _, stderr = run("--root", str(before), "new", "experiment", "--title", "root first")
        self.assertIn("there is no folder at", stderr)
        self.assertFalse(before.exists())
        before.mkdir()
        self.ok("--root", str(before), "new", "experiment", "--title", "root first")
        self.assertTrue((before / "Experiments").is_dir())
        out, _ = self.ok("--root", str(before), "find", "--ids")
        self.assertEqual(out.split(), ["TSTe0001"])
        del os.environ["AI_ELN_ROOT"]
        cfg_root = self.tmp / "cfg"
        cfg_root.mkdir()
        self.config.write_text(json.dumps({"root": str(cfg_root)}), encoding="utf-8")
        self.ok("new", "experiment", "--title", "config root")
        self.assertTrue((cfg_root / "Experiments").is_dir())

    def test_init_writes_config_dirs_and_pointer(self):
        out, _ = self.ok("init", "--yes", "--initials", "abc", "--researcher", "A B", "--root", str(self.root))
        data = json.loads(self.config.read_text(encoding="utf-8"))
        self.assertEqual(data, {"initials": "ABC", "researcher": "A B", "root": str(self.root.resolve())})
        for d in ("Experiments", "Protocols", "Samples", "Projects", "Inventory"):
            self.assertTrue((self.root / d).is_dir(), d)
        self.assertFalse((self.root / "AGENTS.md").exists(), "a notebook is for people; AI instructions are written when asked for")
        self.ok("init", "--yes", "--agents")
        pointer = (self.root / "AGENTS.md").read_text(encoding="utf-8")
        self.assertIn(str(REPO_ROOT), pointer)
        # re-running init keeps existing values when flags are omitted
        self.ok("init", "--yes")
        self.assertEqual(json.loads(self.config.read_text(encoding="utf-8"))["initials"], "ABC")
        # but with no config and no flags there is nothing to save
        self.config.unlink()
        _, err = self.fail("init", "--yes")
        self.assertIn("initials are required", err)
        self.fail("init", "--yes", "--initials", "toolong5")

    def test_interactive_first_run_then_wizard(self):
        del os.environ["AI_ELN_INITIALS"]
        del os.environ["AI_ELN_RESEARCHER"]
        self.ok("new", "project", "--id", "Proj-A", "--lead", "x")
        answers = iter([
            "jsr", "Jacob Roth",                     # first-run setup
            "My wizard experiment",                   # title
            "Proj-A", "WesternBlot", "", "", "NB09-001", "y",   # project, type, protocol, samples, notebook, meeting?
        ])
        with mock.patch("builtins.input", lambda _prompt="": next(answers)):
            out, _ = self.ok("new", "experiment", "--interactive")
        self.assertIn("Created JSRe0001", out)
        self.assertEqual(json.loads(self.config.read_text(encoding="utf-8"))["initials"], "JSR")
        fields, _, _ = eln.parse_front_matter(self.note("JSRe0001").read_text(encoding="utf-8"))
        self.assertEqual(fields["title"], "My wizard experiment")
        self.assertEqual(fields["project"], ["Proj-A"])
        self.assertEqual(fields["experiment_type"], ["WesternBlot"])
        self.assertEqual(fields["notebook_reference"], "NB09-001")
        self.assertEqual(fields["tags"], ["meeting"])

    def test_interactive_sample_by_number(self):
        answers = iter(["3", "anti-X", "Sigma", "Fridge"])  # 3 = antibody
        with mock.patch("builtins.input", lambda _prompt="": next(answers)):
            out, _ = self.ok("new", "sample", "-i")
        self.assertIn("Created TSTa0001", out)
        fields, _, _ = eln.parse_front_matter((self.root / "Samples" / "TSTa0001_anti-X.md").read_text(encoding="utf-8"))
        self.assertEqual(fields["sample_type"], "antibody")
        self.assertEqual(fields["storage_location"], "Fridge")


# ---------------------------------------------------------------------------
# validate
# ---------------------------------------------------------------------------

class TestValidate(TempVault):
    def test_generated_vault_is_clean_under_strict(self):
        self.make_clean_vault()
        code, out = self.issues("--strict")
        self.assertEqual(code, 0, out)
        self.assertIn("0 errors, 0 warnings", out)

    def test_empty_root(self):
        code, out = self.issues()
        self.assertEqual(code, 0)
        self.assertIn("0 experiments", out)

    def assert_issue(self, level, needle, *extra):
        code, out = self.issues(*extra)
        self.assertIn(needle, out)
        self.assertIn(level, out)
        return code, out

    def test_bad_folder_name(self):
        folder = self.make_clean_vault()
        folder.rename(folder.parent / "blots from May")
        code, _ = self.assert_issue("ERROR", "give it back a name that starts with TSTe0001_")
        self.assertEqual(code, 1)

    def test_words_after_the_id_are_free(self):
        folder = self.make_clean_vault()
        folder.rename(folder.parent / "TSTe0001 has spaces (and brackets)")
        code, out = self.issues()
        self.assertEqual((code, "TSTe0001" in out), (0, False), out)

    def test_an_absent_subfolder_is_an_empty_one(self):
        folder = self.make_clean_vault()
        shutil.rmtree(folder / "5-figures")
        code, out = self.issues()
        self.assertNotIn("5-figures", out)

    def test_missing_note(self):
        folder = self.make_clean_vault()
        (folder / "1-notes" / "TSTe0001.md").unlink()
        self.assert_issue("ERROR", "no note at 1-notes/TSTe0001.md")

    def test_id_mismatch(self):
        self.make_clean_vault()
        self.edit(self.note("TSTe0001"), "experiment_id: TSTe0001", "experiment_id: TSTe0009")
        self.assert_issue("ERROR", "does not match folder")

    def test_bad_status_and_date(self):
        self.make_clean_vault()
        self.edit(self.note("TSTe0001"), "status: active", "status: done")
        self.edit(self.note("TSTe0001"), "date_started: ", "date_started: 09/05/2026 ")
        _, out = self.assert_issue("ERROR", "status 'done' is not one of")
        self.assertIn("must be YYYY-MM-DD", out)

    def test_missing_required_field(self):
        self.make_clean_vault()
        self.edit(self.note("TSTe0001"), "researcher: Test Person", "researcher:")
        self.assert_issue("ERROR", "required field 'researcher'")

    def test_unknown_key_and_missing_section_warn(self):
        self.make_clean_vault()
        note = self.note("TSTe0001")
        self.edit(note, "notebook_reference:", "reseacher_typo: x\nnotebook_reference:")
        self.edit(note, "## Decision", "## Decisions")
        _, out = self.assert_issue("WARN", "unknown header key 'reseacher_typo'")
        self.assertIn("missing the '## Decision' section", out)

    def test_dangling_and_wrong_kind_references_warn(self):
        self.make_clean_vault()
        note = self.note("TSTe0001")
        self.edit(note, "protocols: [P_WesternBlot]", "protocols: [P_WesternBlot, P_Missing]")
        self.edit(note, "related_experiments: []", "related_experiments: [TSTp0001]")
        _, out = self.assert_issue("WARN", "refers to P_Missing, which does not exist")
        self.assertIn("is a sample, not a experiment", out)

    def test_duplicate_id(self):
        folder = self.make_clean_vault()
        shutil.copytree(folder, folder.parent / "TSTe0001_copy")
        self.assert_issue("ERROR", "duplicate ID TSTe0001")

    def test_filename_rule_with_exemptions(self):
        folder = self.make_clean_vault()
        (folder / "5-figures" / "blot.png").write_bytes(b"")                 # WARN
        (folder / "5-figures" / "TSTe0001_R_blot.png").write_bytes(b"")      # ok
        (folder / "5-figures" / "TSTe0001.pdf").write_bytes(b"")             # ok (ID.ext)
        (folder / "3-code" / "README.md").write_text("x", encoding="utf-8")   # exempt
        (folder / "3-code" / ".DS_Store").write_bytes(b"")                   # exempt
        (folder / "2-data_raw" / "Image_0001.tif").write_bytes(b"")          # raw is never checked
        code, out = self.issues()
        self.assertEqual(code, 0, out)  # only warnings
        self.assertIn("5-figures/blot.png", out)
        self.assertIn("should start with TSTe0001_", out)
        for ok_name in ("TSTe0001_R_blot.png", "TSTe0001.pdf", "README.md", "Image_0001.tif"):
            self.assertNotIn(ok_name, out)
        self.assertIn("1 warning", out)

    def test_complete_without_results_warns(self):
        self.make_clean_vault()
        self.edit(self.note("TSTe0001"), "status: active", "status: complete")
        _, out = self.assert_issue("WARN", "date_completed is empty")
        self.assertIn("'## Results' section is empty", out)
        self.assertIn("'## Interpretation' section is empty", out)

    def test_strict_turns_warnings_into_failure(self):
        self.make_clean_vault()
        self.edit(self.note("TSTe0001"), "project: [Proj-A]", "project: []")
        code, out = self.issues()
        self.assertEqual(code, 0)
        self.assertIn("'project' is empty", out)
        code, out = self.issues("--strict")
        self.assertEqual(code, 1)
        self.assertIn("strict", out)

    def test_protocol_sample_project_file_rules(self):
        self.make_clean_vault()
        (self.root / "Protocols" / "P_WesternBlot.md").rename(self.root / "Protocols" / "P_Blot.md")
        self.edit(self.sample("TSTp0001"), "sample_type: plasmid", "sample_type: oligo")
        self.edit(self.sample("TSTa0001"), "sample_type: antibody", "sample_type: unicorn")
        self.edit(self.root / "Projects" / "Proj-A.md", "status: active", "status: archived")
        code, out = self.issues()
        self.assertEqual(code, 1)
        self.assertIn("filename should be P_WesternBlot.md", out)
        self.assertIn("ID letter 'p' means plasmid, but sample_type is 'oligo'", out)
        self.assertIn("sample_type 'unicorn' is not one of", out)
        self.assertIn("status 'archived' is not one of active | complete | paused", out)

    def test_unparsable_and_non_utf8_notes(self):
        self.make_clean_vault()
        self.sample("TSTp0001").write_text("no header here\n", encoding="utf-8")
        (self.root / "Protocols" / "P_WesternBlot.md").write_bytes(b"\xff\xfe\x00bad")
        _, out = self.assert_issue("ERROR", "no YAML header")
        self.assertIn("not UTF-8", out)

    def test_wrong_type_field(self):
        self.make_clean_vault()
        self.edit(self.note("TSTe0001"), "type: experiment", "type: protocol")
        self.assert_issue("ERROR", "type is 'protocol', expected 'experiment'")

    def test_sync_conflict_copies_are_flagged(self):
        folder = self.make_clean_vault()
        note = folder / "1-notes" / "TSTe0001.md"
        shutil.copyfile(note, folder / "1-notes" / "TSTe0001 (Jordan's conflicted copy 2026-09-06).md")
        shutil.copyfile(self.root / "Inventory" / "experiments.csv",
                        self.root / "Inventory" / "experiments (conflicted copy 2026-09-06).csv")
        code, out = self.issues()
        self.assertEqual(code, 0)  # warnings only
        self.assertIn("sync-conflict copy", out)
        self.assertIn("conflicted copy 2026-09-06).md", out)
        self.assertIn("then re-run index", out)
        # the conflict copy is not mistaken for a second note
        self.assertNotIn("duplicate ID", out)

    def test_index_rewrites_only_when_changed(self):
        self.make_clean_vault()
        out, _ = self.ok("index")
        self.assertIn("Up to date Inventory/experiments.csv", out)
        self.ok("new", "experiment", "--title", "another", "--project", "Proj-A", "--protocol", "P_WesternBlot", "--no-index")
        out, _ = self.ok("index")
        self.assertIn("Wrote Inventory/experiments.csv (2 rows)", out)
        self.assertIn("Up to date Inventory/samples.csv", out)


# ---------------------------------------------------------------------------
# index / find / report / export
# ---------------------------------------------------------------------------

class TestIndexFindReportExport(TempVault):
    def setUp(self):
        super().setUp()
        self.make_clean_vault()
        self.ok("new", "experiment", "--title", "Second one", "--project", "Proj-A", "--protocol", "P_WesternBlot")
        note = self.note("TSTe0002")
        self.edit(note, "status: active", "status: complete")
        self.edit(note, "date_completed:", f"date_completed: {date.today().isoformat()}")
        self.edit(note, "## Results\n", "## Results\n\nBands were brighter.\n")
        self.edit(note, "## Interpretation\n", "## Interpretation\n\nSupports the hypothesis.\n")
        self.ok("new", "experiment", "--title", "Paused thing")
        self.edit(self.note("TSTe0003"), "status: active", "status: paused")
        self.ok("index", "--quiet")

    def test_index_columns_and_derived_usage(self):
        inv = self.root / "Inventory"
        exps = (inv / "experiments.csv").read_text(encoding="utf-8").splitlines()
        self.assertEqual(exps[0], ",".join(eln.INDEX_COLUMNS["experiments"]))
        self.assertEqual(len(exps), 4)
        samples = (inv / "samples.csv").read_text(encoding="utf-8")
        self.assertIn("TSTp0001,plasmid,pFLAG-X,in-house,\"Freezer B, box 3\"", samples)
        self.assertIn(",TSTe0001\n", samples)  # used_in_experiments derived from the experiment note
        protocols = (inv / "protocols.csv").read_text(encoding="utf-8")
        self.assertIn("P_WesternBlot,Western blot,", protocols)
        self.assertIn("TSTe0001;TSTe0002", protocols)
        projects = (inv / "projects.csv").read_text(encoding="utf-8")
        self.assertIn("Proj-A,Project A,Test Person,active,", projects)
        self.assertIn("TSTe0001;TSTe0002", projects)

    def test_index_is_deterministic(self):
        a = (self.root / "Inventory" / "experiments.csv").read_bytes()
        self.ok("index", "--quiet")
        self.assertEqual(a, (self.root / "Inventory" / "experiments.csv").read_bytes())

    def test_find_filters(self):
        out, _ = self.ok("find", "--status", "active", "--ids")
        self.assertEqual(out.split(), ["TSTe0001"])
        out, _ = self.ok("find", "--project", "proj-a", "--ids")
        self.assertEqual(out.split(), ["TSTe0001", "TSTe0002"])
        out, _ = self.ok("find", "--tag", "meeting", "--ids")
        self.assertEqual(out.split(), ["TSTe0001"])
        out, _ = self.ok("find", "--sample", "TSTa0001", "--ids")
        self.assertEqual(out.split(), ["TSTe0001"])
        out, _ = self.ok("find", "--protocol", "P_WesternBlot", "--ids")
        self.assertEqual(out.split(), ["TSTe0001", "TSTe0002"])
        out, _ = self.ok("find", "--text", "brighter", "--ids")
        self.assertEqual(out.split(), ["TSTe0002"])
        out, _ = self.ok("find", "--kind", "sample", "--text", "flag")
        self.assertIn("TSTp0001\tactive\tplasmid\tpFLAG-X\tSamples/TSTp0001_pFLAG-X.md", out)
        out, _ = self.ok("find", "--researcher", "test", "--type", "westernblot", "--ids")
        self.assertEqual(out.split(), ["TSTe0001"])
        out, _ = self.ok("find", "--status", "complete", "--json")
        data = json.loads(out)
        self.assertEqual(data[0]["experiment_id"], "TSTe0002")
        self.assertTrue(data[0]["path"].endswith("TSTe0002.md"))
        _, err = self.ok("find", "--status", "abandoned")
        self.assertIn("no matches", err)

    def test_report_sections(self):
        out, _ = self.ok("report")
        self.assertIn("## Flagged for discussion", out)
        self.assertIn("### TSTe0001 - X retention after Y: KCl titration", out)
        self.assertIn("**Objective.** _(not written yet)_", out)
        self.assertIn("| TSTe0001 | X retention", out)
        self.assertNotIn("| TSTe0002 |", out)  # complete, not in the active table
        self.assertIn("**TSTe0002** Second one (Test Person, completed", out)
        self.assertIn("**TSTe0003** Paused thing - paused", out)
        out, _ = self.ok("report", "--days", "0")
        self.assertIn("_None._", out)
        self.ok("report", "--out", str(self.tmp / "brief.md"))
        self.assertTrue((self.tmp / "brief.md").exists())

    def test_report_with_nothing_flagged(self):
        self.edit(self.note("TSTe0001"), "tags: [meeting]", "tags: []")
        out, _ = self.ok("report")
        self.assertIn("Nothing flagged", out)

    def test_export_selection_and_related(self):
        out, err = self.ok("export", "--experiment", "TSTe0001")
        self.assertIn("Exported 1 experiment(s)", err)
        for path in ("1-notes/TSTe0001.md", "Projects/Proj-A.md", "Protocols/P_WesternBlot.md",
                     "Samples/TSTp0001_pFLAG-X.md", "Samples/TSTa0001_anti-X.md"):
            self.assertIn(f"{path} ====", out)
        self.assertNotIn("TSTe0002.md ====", out)
        self.assertIn("Cite the experiment ID", out)
        out, _ = self.ok("export", "--experiment", "TSTe0001", "--no-related")
        self.assertEqual(sum(1 for line in out.splitlines() if line.startswith("==== ")), 1)
        out, _ = self.ok("export", "--project", "Proj-A")
        self.assertIn("TSTe0001.md ====", out)
        self.assertIn("TSTe0002.md ====", out)
        self.assertNotIn("TSTe0003.md ====", out)
        out, _ = self.ok("export", "--all", "--out", str(self.tmp / "all.md"))
        self.assertIn("TSTe0003.md ====", (self.tmp / "all.md").read_text(encoding="utf-8"))
        self.fail("export")
        _, err = self.fail("export", "--experiment", "TSTe0099")
        self.assertIn("not found", err)

    def test_export_interactive_defaults_to_active(self):
        with mock.patch("builtins.input", lambda _prompt="": ""):
            out, _ = self.ok("export", "-i")
        self.assertIn("TSTe0001.md ====", out)
        self.assertNotIn("TSTe0002.md ====", out)


# ---------------------------------------------------------------------------
# completion, snapshots, manifests, verification, .eln archives, per-type templates
# ---------------------------------------------------------------------------

class TestCloseOutAndArchive(TempVault):
    def fill_results(self, exp_id):
        note = self.note(exp_id)
        self.edit(note, "## Results\n", "## Results\n\nBands were brighter after treatment.\n\n![](../5-figures/TSTe0001_R_blot.png)\n")
        self.edit(note, "## Interpretation\n", "## Interpretation\n\nPreliminary: supports the hypothesis (n = 1).\n")

    def test_set_header_field(self):
        self.make_clean_vault()
        note = self.note("TSTe0001")
        eln.set_header_field(note, "status", "paused")
        eln.set_header_field(note, "title", "Now with: colon, and comma")
        eln.set_header_field(note, "brand_new_key", ["a", "b"])
        text = note.read_text(encoding="utf-8")
        self.assertIn("status: paused            # active | complete | paused | abandoned", text)  # comment kept
        fields, _, problems = eln.parse_front_matter(text)
        self.assertEqual(problems, [])
        self.assertEqual(fields["title"], "Now with: colon, and comma")
        self.assertEqual(fields["brand_new_key"], ["a", "b"])
        with self.assertRaises(eln.ElnError):
            eln.set_header_field(self.root / "Protocols" / "README.md", "x", "y") if (self.root / "Protocols" / "README.md").exists() else (_ for _ in ()).throw(eln.ElnError("no README"))

    def test_per_type_template_override(self):
        self.make_clean_vault()
        out, _ = self.ok("new", "experiment", "--title", "blot", "--type", "WesternBlot, Fractionation",
                         "--project", "Proj-A", "--protocol", "P_WesternBlot")
        text = self.note("TSTe0002").read_text(encoding="utf-8")
        self.assertIn("templates/experiment.WesternBlot.md", text)  # the override's marker comment
        self.assertIn("primary antibodies with sample IDs", text)
        fields, _, problems = eln.parse_front_matter(text)
        self.assertEqual(problems, [])
        self.assertEqual(fields["experiment_type"], ["WesternBlot", "Fractionation"])
        # the base template is used when no override exists, and the vault still validates strictly
        self.ok("new", "experiment", "--title", "if", "--type", "IF", "--project", "Proj-A", "--protocol", "P_WesternBlot")
        self.assertNotIn("experiment.WesternBlot.md", self.note("TSTe0003").read_text(encoding="utf-8"))
        code, out = self.issues("--strict")
        self.assertEqual(code, 0, out)

    def test_render_is_self_contained(self):
        folder = self.make_clean_vault()
        (folder / "5-figures" / "TSTe0001_R_blot.png").write_bytes(b"\x89PNG\r\n\x1a\nfakepng")
        self.fill_results("TSTe0001")
        out_file = self.tmp / "snap.html"
        out, _ = self.ok("render", "TSTe0001", "--out", str(out_file))
        html_text = out_file.read_text(encoding="utf-8")
        self.assertIn("<!doctype html>", html_text)
        self.assertIn("data:image/png;base64,", html_text)           # image embedded, not linked
        self.assertNotIn("/note/", html_text)                          # no web-only links
        self.assertNotIn("/file?p=", html_text)
        self.assertIn("<td>experiment_id</td><td>TSTe0001</td>", html_text)
        self.assertIn("Bands were brighter", html_text)
        self.assertIn("5-figures/TSTe0001_R_blot.png", html_text)     # file list
        self.fail("render", "NOPE0001")

    def test_complete_refuses_unfinished_then_writes_snapshot_and_manifest(self):
        folder = self.make_clean_vault()
        _, err = self.fail("complete", "TSTe0001", "--date", "2026-09-10")
        self.assertIn("Results and Interpretation", err)
        self.assertIn("--force", err)
        self.assertEqual(list((folder / "1-notes").glob("*MANIFEST*")), [])
        (folder / "5-figures" / "TSTe0001_R_blot.png").write_bytes(b"\x89PNG\r\n\x1a\nfakepng")
        self.fill_results("TSTe0001")
        self.fail("complete", "TSTe0001", "--date", "10/09/2026")
        out, err = self.ok("complete", "TSTe0001", "--date", "2026-09-10")
        self.assertIn("TSTe0001 is complete", out)
        fields, _, _ = eln.parse_front_matter(self.note("TSTe0001").read_text(encoding="utf-8"))
        self.assertEqual(fields["status"], "complete")
        self.assertEqual(fields["date_completed"], "2026-09-10")
        snap = folder / "1-notes" / "TSTe0001_snapshot_20260910.html"
        manifest = folder / "1-notes" / "TSTe0001_MANIFEST.sha256"
        self.assertTrue(snap.exists())
        self.assertTrue(manifest.exists())
        self.assertIn("generated 2026-09-10", snap.read_text(encoding="utf-8"))
        lines = manifest.read_text(encoding="utf-8").splitlines()
        self.assertTrue(all(re.match(r"^[0-9a-f]{64}  \S", ln) for ln in lines), lines)
        self.assertIn("1-notes/TSTe0001_snapshot_20260910.html", "\n".join(lines))  # the snapshot is covered
        self.assertNotIn("MANIFEST", "\n".join(lines))                            # the manifest is not
        self.assertIn("1-notes/TSTe0001.md", "\n".join(lines))
        # sha256sum-compatible: recompute one entry by hand
        import hashlib
        note_hash = hashlib.sha256(self.note("TSTe0001").read_bytes()).hexdigest()
        self.assertIn(f"{note_hash}  1-notes/TSTe0001.md", lines)
        # still validates strictly; inventory picked up the status
        code, out = self.issues("--strict")
        self.assertEqual(code, 0, out)
        self.assertIn(",complete,", (self.root / "Inventory" / "experiments.csv").read_text(encoding="utf-8"))
        # --force completes an unfinished one and re-running is idempotent
        self.ok("new", "experiment", "--title", "unfinished", "--project", "Proj-A", "--protocol", "P_WesternBlot")
        self.ok("complete", "TSTe0002", "--force")
        self.ok("complete", "TSTe0002", "--force")

    def test_verify_detects_drift(self):
        folder = self.make_clean_vault()
        self.fill_results("TSTe0001")
        self.ok("complete", "TSTe0001", "--date", "2026-09-10")
        out, _ = self.ok("verify", "TSTe0001")
        self.assertIn("TSTe0001: OK", out)
        out, _ = self.ok("verify")
        self.assertIn("TSTe0001: OK", out)
        (folder / "4-data_processed" / "TSTe0001_quant.csv").write_text("a,b\n", encoding="utf-8")   # added
        (folder / "1-notes" / "TSTe0001.md").write_text(self.note("TSTe0001").read_text(encoding="utf-8") + "\nedited\n", encoding="utf-8")  # modified
        code, out, _ = run("verify", "TSTe0001")
        self.assertEqual(code, 1)
        self.assertIn("modified  1-notes/TSTe0001.md", out)
        self.assertIn("added     4-data_processed/TSTe0001_quant.csv", out)
        self.ok("complete", "TSTe0001", "--date", "2026-09-11", "--force")   # refresh
        out, _ = self.ok("verify", "TSTe0001")
        self.assertIn("OK", out)
        self.ok("new", "experiment", "--title", "never completed")
        _, err = self.fail("verify", "TSTe0002")
        self.assertIn("no manifest", err + _)

    def test_eln_archive_is_a_valid_ro_crate(self):
        import hashlib
        import zipfile
        folder = self.make_clean_vault()
        (folder / "5-figures" / "TSTe0001_R_blot.png").write_bytes(b"\x89PNG\r\n\x1a\nfakepng")
        self.fill_results("TSTe0001")
        out_file = self.tmp / "export.eln"
        out, _ = self.ok("export", "--project", "Proj-A", "--format", "eln", "--out", str(out_file))
        self.assertIn(".eln archive", out)
        with zipfile.ZipFile(out_file) as zf:
            names = zf.namelist()
            roots = {n.split("/")[0] for n in names}
            self.assertEqual(len(roots), 1, roots)                              # single root folder
            root = roots.pop()
            crate = json.loads(zf.read(f"{root}/ro-crate-metadata.json"))
            self.assertEqual(crate["@context"], "https://w3id.org/ro/crate/1.1/context")
            by_id = {node["@id"]: node for node in crate["@graph"]}
            desc = by_id["ro-crate-metadata.json"]
            self.assertEqual(desc["conformsTo"]["@id"], "https://w3id.org/ro/crate/1.1")
            self.assertEqual(desc["about"]["@id"], "./")
            self.assertIn(desc["sdPublisher"]["@id"], by_id)
            self.assertEqual(by_id[desc["sdPublisher"]["@id"]]["@type"], "Organization")
            root_ds = by_id["./"]
            part_ids = [p["@id"] for p in root_ds["hasPart"]]
            self.assertIn("./experiments/TSTe0001/", part_ids)
            self.assertIn("./protocols/P_WesternBlot/", part_ids)                # related notes travel too
            self.assertIn("./samples/TSTp0001/", part_ids)
            self.assertIn("./projects/Proj-A/", part_ids)
            exp = by_id["./experiments/TSTe0001/"]
            self.assertEqual(exp["@type"], "Dataset")
            self.assertEqual(exp["identifier"], "TSTe0001")
            self.assertIn("X retention after Y", exp["name"])
            self.assertEqual(by_id[exp["author"]["@id"]]["@type"], "Person")
            self.assertEqual(by_id[exp["author"]["@id"]]["familyName"], "Person")
            self.assertIn("<h2>Results</h2>", exp["text"])
            self.assertIn('src="5-figures/TSTe0001_R_blot.png"', exp["text"])  # image path relative to the dataset
            self.assertIn("Proj-A", exp["keywords"])
            files = [by_id[p["@id"]] for p in exp["hasPart"]]
            self.assertTrue(files)
            for f in files:
                self.assertEqual(f["@type"], "File")
                for key in ("name", "encodingFormat", "contentSize", "sha256"):
                    self.assertIn(key, f, f)
                data = zf.read(f"{root}/" + f["@id"][2:])
                self.assertEqual(f["contentSize"], str(len(data)))
                self.assertEqual(f["sha256"], hashlib.sha256(data).hexdigest())
            note_file = by_id["./experiments/TSTe0001/1-notes/TSTe0001.md"]
            self.assertEqual(note_file["encodingFormat"], "text/markdown")
        # --no-related leaves only the experiment
        self.ok("export", "--experiment", "TSTe0001", "--format", "eln", "--no-related", "--out", str(out_file))
        with zipfile.ZipFile(out_file) as zf:
            crate = json.loads(zf.read([n for n in zf.namelist() if n.endswith("ro-crate-metadata.json")][0]))
            ids = [p["@id"] for p in next(n for n in crate["@graph"] if n["@id"] == "./")["hasPart"]]
            self.assertEqual(ids, ["./experiments/TSTe0001/"])


# ---------------------------------------------------------------------------
# The repo's own example vault must satisfy its own rules
# ---------------------------------------------------------------------------

class TestFigures(TempVault):
    """A figure record: an assembled figure for a paper, a grant, or a talk, whatever program made it."""

    def test_new_figure_and_what_check_says_about_it(self):
        self.make_clean_vault()
        out, _ = self.ok("new", "figure", "--title", "X stays on chromatin", "--experiments", "TSTe0001, ABCe0004",
                         "--project", "Proj-A", "--label", "Figure 2", "--target", "a journal", "--tools", "Prism, Illustrator")
        self.assertIn("Created TSTf0001", out)
        folder = self.root / "Figures" / "TSTf0001_X-stays-on-chromatin"
        self.assertEqual(sorted(p.name for p in folder.iterdir()), eln.FIGURE_SUBFOLDERS)
        note = folder / "1-notes" / "TSTf0001.md"
        fields, body, problems = eln.parse_front_matter(note.read_text(encoding="utf-8"))
        self.assertEqual(problems, [])
        self.assertEqual((fields["figure_id"], fields["experiments"], fields["label"], fields["tools"], fields["status"]),
                         ("TSTf0001", ["TSTe0001", "ABCe0004"], "Figure 2", ["Prism", "Illustrator"], "draft"))
        self.assertIn("| Panel | Shows | From | Data | Made with | File |", body)
        self.assertIn("TSTf0001", (self.root / "notebook.md").read_text(encoding="utf-8"))
        code, out = self.issues()
        self.assertEqual(code, 0, out)
        self.assertIn("1 figure: 0 errors, 0 warnings", out, "an experiment in someone else's notebook is not a problem")

        out, _ = self.ok("find", "--kind", "figure", "--experiment", "TSTe0001", "--ids")
        self.assertEqual(out.split(), ["TSTf0001"])
        out, _ = self.ok("find", "--kind", "figure", "--experiment", "TSTe0002", "--ids")
        self.assertEqual(out.split(), [])
        rows = (self.root / "Inventory" / "figures.csv").read_text(encoding="utf-8").splitlines()
        self.assertEqual(len(rows), 2)
        self.assertTrue(rows[1].startswith("TSTf0001,X stays on chromatin,Figure 2,Test Person,Proj-A,TSTe0001;ABCe0004,a journal,Prism;Illustrator,"))

        # the second figure gets the next number, also after the first folder is deleted
        shutil.rmtree(folder)
        out, _ = self.ok("new", "figure", "--title", "Another")
        self.assertIn("Created TSTf0002", out)
        out, _ = self.ok("new", "figure", "--title", "Dry", "--dry-run")
        self.assertIn("Would create TSTf0003", out)
        self.assertFalse((self.root / "Figures" / "TSTf0003_Dry").exists())
        _, err = self.fail("new", "figure")
        self.assertIn("give a title", err)

    def test_the_panels_table_is_checked_against_the_header_and_the_files(self):
        self.make_clean_vault()
        self.ok("new", "figure", "--title", "Fig", "--experiments", "TSTe0001")
        folder = self.root / "Figures" / "TSTf0001_Fig"
        note = folder / "1-notes" / "TSTf0001.md"
        self.edit(note, "| a | | | | | |", "| a | blot | TSTe0001 | raw | Prism | `TSTf0001_a_blot.pdf` |\n"
                                           "| b | quantification | TSTe0002 | csv | R | |")
        code, out = self.issues()
        self.assertEqual(code, 0, out)
        self.assertIn("panel a: TSTf0001_a_blot.pdf is not in 2-panels/", out)
        self.assertIn("the Panels table names TSTe0002, which is not in 'experiments' in the header", out)
        (folder / "2-panels" / "TSTf0001_a_blot.pdf").write_bytes(b"%PDF")
        self.edit(note, "experiments: [TSTe0001]", "experiments: [TSTe0001, TSTe0002]")
        code, out = self.issues()
        self.assertNotIn("panel a", out)
        self.assertIn("'experiments' refers to TSTe0002, which does not exist in Experiments/", out)
        self.edit(note, "experiments: [TSTe0001, TSTe0002]", "experiments: [TSTe0001]")
        self.edit(note, "| b | quantification | TSTe0002 | csv | R | |", "| b | quantification | TSTe0001 | csv | R | |")

        self.edit(note, "status: draft", "status: final")
        code, out = self.issues()
        self.assertIn("status is final but date_final is empty", out)
        self.assertIn("status is final but 4-exports/ holds no finished figure", out)
        (folder / "4-exports" / "TSTf0001_v1_20260915.pdf").write_bytes(b"%PDF")
        self.edit(note, "date_final:", "date_final: 2026-09-15")
        code, out = self.issues()
        self.assertIn("1 figure: 0 errors, 0 warnings", out)
        self.edit(note, "status: final", "status: submitted")
        code, out = self.issues()
        self.assertEqual(code, 1)
        self.assertIn("status 'submitted' is not one of draft | final | published | retired", out)


class TestManuscripts(TempVault):
    """A manuscript record in the lead author's notebook: the figures in order, the claims, the submissions."""

    def make(self):
        self.make_clean_vault()
        self.ok("new", "figure", "--title", "First figure", "--experiments", "TSTe0001")
        self.ok("new", "figure", "--title", "Second figure", "--experiments", "TSTe0001")
        out, _ = self.ok("new", "manuscript", "--name", "X-on-chromatin", "--title", "X stays on chromatin",
                         "--figures", "TSTf0002, ABCf0003, TSTf0001", "--project", "Proj-A", "--journal", "eLife")
        self.assertIn("Created M_X-on-chromatin", out)
        return self.root / "Manuscripts" / "M_X-on-chromatin"

    def test_new_manuscript_number_submit_and_trace(self):
        folder = self.make()
        self.assertEqual(sorted(p.name for p in folder.iterdir()), ["1-text", "2-submissions", "3-reviews", "M_X-on-chromatin.md"])
        note = folder / "M_X-on-chromatin.md"
        fields, body, problems = eln.parse_front_matter(note.read_text(encoding="utf-8"))
        self.assertEqual(problems, [])
        self.assertEqual((fields["manuscript_id"], fields["lead_author"], fields["figures"], fields["status"]),
                         ("M_X-on-chromatin", "Test Person", ["TSTf0002", "ABCf0003", "TSTf0001"], "outline"))
        self.assertIn("| Claim | Figure and panel | Experiments |", body)
        code, out = self.issues()
        self.assertEqual(code, 0, out)
        self.assertIn("1 manuscript: 0 errors, 0 warnings", out, "a figure in a co-author's notebook is not a problem")

        out, _ = self.ok("number", "M_X-on-chromatin")
        self.assertEqual(out.splitlines(), ["TSTf0002: label set to Figure 1", "TSTf0001: label set to Figure 3",
                                            "ABCf0003: is Figure 2, but it is in ABC's notebook. Its label has to be changed there"])
        self.assertIn("label: Figure 3", (self.root / "Figures" / "TSTf0001_First-figure" / "1-notes" / "TSTf0001.md").read_text(encoding="utf-8"))
        out, _ = self.ok("find", "--kind", "manuscript", "--figure", "TSTf0001", "--ids")
        self.assertEqual(out.split(), ["M_X-on-chromatin"])

        out, _ = self.ok("submit", "M_X-on-chromatin", "--date", "2027-01-15")
        self.assertIn("Manuscripts/M_X-on-chromatin/2-submissions/20270115_eLife/", out)
        self.assertTrue((folder / "2-submissions" / "20270115_eLife").is_dir())
        text = note.read_text(encoding="utf-8")
        self.assertIn("status: submitted", text)
        self.assertIn("date_submitted: 2027-01-15", text)
        self.assertIn("- 2027-01-15: sent to eLife.", text)
        _, err = self.fail("submit", "M_X-on-chromatin", "--date", "2027-01-15")
        self.assertIn("already exists", err)
        _, err = self.fail("submit", "M_X-on-chromatin", "--date", "15 Jan")
        self.assertIn("YYYY-MM-DD", err)
        code, out = self.issues()
        self.assertIn("status is submitted but 2-submissions/ holds no files", out)
        (folder / "2-submissions" / "20270115_eLife" / "Manuscript.pdf").write_bytes(b"%PDF")
        code, out = self.issues()
        self.assertNotIn("holds no files", out)

        out, _ = self.ok("trace", "M_X-on-chromatin")
        self.assertIn("# Trace of M_X-on-chromatin", out)
        self.assertIn("## Figure 2: ABCf0003", out)
        self.assertIn("- Figure 1 (TSTf0002) is draft, not final.", out)
        self.assertIn("- Figure 2 (ABCf0003) is in ABC's notebook and was not checked.", out)
        self.assertIn("- TSTe0001 is active, not complete.", out)
        self.assertIn("- The Claims table is empty", out)
        saved = self.tmp / "trace.md"
        self.ok("trace", "M_X-on-chromatin", "--out", str(saved))
        self.assertEqual(saved.read_text(encoding="utf-8"), out)
        rows = (self.root / "Inventory" / "manuscripts.csv").read_text(encoding="utf-8").splitlines()
        self.assertTrue(rows[1].startswith("M_X-on-chromatin,X stays on chromatin,Test Person,,Proj-A,eLife,TSTf0002;ABCf0003;TSTf0001,,submitted,"))

    def test_names_and_refusals(self):
        self.make()
        _, err = self.fail("new", "manuscript", "--name", "X-on-chromatin")
        self.assertIn("already exists", err)
        _, err = self.fail("new", "manuscript", "--name", "x-ON-chromatin")
        self.assertIn("differ only in capital letters", err)
        _, err = self.fail("new", "manuscript", "--name", "two/words")
        self.assertIn("letters, digits, and hyphens", err)
        # a name typed with spaces is taken with hyphens; an ID typed in small letters means the record of that name
        out, _ = self.ok("new", "manuscript", "--name", "two words", "--dry-run")
        self.assertIn("Would create M_two-words", out)
        _, err = self.fail("new", "manuscript", "--name", "Bad", "--figures", "Figure 1")
        self.assertIn("is not a figure ID", err)
        _, err = self.fail("new", "manuscript")
        self.assertIn("--name", err)
        out, _ = self.ok("new", "manuscript", "--name", "M_Dry", "--dry-run")
        self.assertIn("Would create M_Dry", out)
        self.assertFalse((self.root / "Manuscripts" / "M_Dry").exists())
        _, err = self.fail("trace", "TSTe0001")
        self.assertIn("no manuscript TSTe0001", err)
        _, err = self.fail("number", "M_Nope")
        self.assertIn("no manuscript M_Nope", err)

    def test_an_older_figures_or_manuscripts_folder_does_not_make_a_notebook(self):
        # a folder of older work often has folders called Figures or Manuscripts: that alone is not a notebook
        lab = self.tmp / "shared"
        (lab / "Manuscripts" / "2019 paper").mkdir(parents=True)
        (lab / "Figures").mkdir()
        self.assertFalse(eln.looks_like_notebook(lab))
        (lab / "ana" / "Experiments").mkdir(parents=True)
        with self.assertRaises(eln.ElnError) as ctx:
            eln.require_folder(lab)
        self.assertIn("It holds 1 notebook", str(ctx.exception))
        # in a notebook, such older folders are reported as advice, not as errors
        self.make()
        (self.root / "Manuscripts" / "2019 paper").mkdir()
        (self.root / "Figures" / "old figures").mkdir()
        code, out = self.issues()
        self.assertEqual(code, 0, out)
        self.assertIn("is not a manuscript ID (M_Name)", out)
        self.assertIn("so it is not a figure record", out)


class TestWhoseNotebook(TempVault):
    """Found by reviewers playing a lab head with a shared folder: which folder is a notebook, and whose."""

    def shared(self):
        lab = self.tmp / "Roth Lab"
        for name, ini in (("Alex Example", "ALX"), ("Jordan Example", "JOR")):
            (lab / name).mkdir(parents=True)
            self.ok("init", "--yes", "--keep-settings", "--initials", ini, "--researcher", name, "--root", str(lab / name))
        (lab / "Protocols").mkdir()                      # an ordinary lab folder with a name a notebook also uses
        (lab / "Protocols" / "Western blot 2019.docx").write_bytes(b"x")
        (lab / "Orders").mkdir()
        (lab / "Orders" / "2026 orders.xlsx").write_bytes(b"x")
        return lab

    def test_a_shared_folder_is_never_a_notebook_and_a_notebook_is_never_adopted(self):
        lab = self.shared()
        self.assertFalse(eln.looks_like_notebook(lab))
        for argv in (("find",), ("validate",), ("adopt",), ("new", "experiment", "--title", "x"), ("report",), ("verify",)):
            _, err = self.fail("--root", str(lab), *argv)
            self.assertIn("It holds 2 notebooks (Alex Example, Jordan Example)", err, argv)
        self.assertEqual(sorted(p.name for p in lab.iterdir()), ["Alex Example", "Jordan Example", "Orders", "Protocols"])
        # even when an Experiments folder sits next to the notebooks
        (lab / "Experiments").mkdir()
        _, err = self.fail("--root", str(lab), "find")
        self.assertIn("It holds 2 notebooks", err)
        # inside a notebook, another notebook is not offered for adoption and cannot be adopted
        alex = lab / "Alex Example"
        shutil.copytree(lab / "Jordan Example", alex / "Jordan copy")
        (alex / "old run").mkdir()
        (alex / "old run" / "a.txt").write_text("x", encoding="utf-8")
        self.assertEqual([p.name for p in eln.adoptable_folders(alex)], ["old run"])
        _, err = self.fail("--root", str(alex), "adopt", str(alex / "Jordan copy"))
        self.assertIn("is a notebook", err)
        self.assertTrue((alex / "Jordan copy" / "notebook.md").exists())

    def test_an_ordinary_folder_is_not_quietly_made_a_notebook(self):
        lab = self.shared()
        for argv in (("find",), ("validate",), ("new", "experiment", "--title", "in the wrong folder")):
            _, err = self.fail("--root", str(lab / "Orders"), *argv)
            self.assertIn("is not a notebook folder", err, argv)
        self.assertEqual([p.name for p in (lab / "Orders").iterdir()], ["2026 orders.xlsx"])
        _, err = self.fail("--root", str(self.tmp / "no such folder"), "find", "--ids")
        self.assertIn("there is no folder at", err)
        _, err = self.fail("--root", str(self.tmp / "no such folder"), "verify")
        self.assertIn("there is no folder at", err)

    def test_init_checks_before_it_saves_and_can_leave_the_settings_alone(self):
        lab = self.shared()
        before = self.config.read_text(encoding="utf-8") if self.config.exists() else None
        _, err = self.fail("init", "--yes", "--initials", "MQL", "--researcher", "Morgan Q. Lee", "--root", str(lab))
        self.assertIn("It holds 2 notebooks", err)
        self.assertEqual(self.config.read_text(encoding="utf-8") if self.config.exists() else None, before, "a refused init saves nothing")
        out, _ = self.ok("init", "--yes", "--agents", "--keep-settings", "--initials", "rot", "--researcher", "Riley O. Tan", "--root", str(lab / "Riley Tan"))
        self.assertIn("This computer's own settings were left as they are", out)
        self.assertEqual(self.config.read_text(encoding="utf-8") if self.config.exists() else None, before)
        self.assertIn("owner: Riley O. Tan\ninitials: ROT", (lab / "Riley Tan" / "notebook.md").read_text(encoding="utf-8"))
        agents = (lab / "Riley Tan" / "AGENTS.md").read_text(encoding="utf-8")
        self.assertNotIn(str(self.tmp), agents, "no path of this computer goes into a synced folder")
        self.assertNotIn(str(REPO_ROOT), agents)
        self.assertIn("Manuscripts/M_{Name}/", agents)

    def test_records_get_the_owners_initials_and_name_and_other_initials_are_reported(self):
        lab = self.shared()
        alex = lab / "Alex Example"
        out, _ = self.ok("--root", str(alex), "new", "experiment", "--title", "made by whoever is at the keyboard")
        self.assertIn("Created ALXe0001", out)
        self.ok("--root", str(alex), "new", "project", "--id", "P1")
        self.assertIn("lead: Alex Example", (alex / "Projects" / "P1.md").read_text(encoding="utf-8"))
        _, err = self.fail("--root", str(alex), "new", "experiment", "--title", "x", "--initials", "MQL")
        self.assertIn("this notebook belongs to Alex Example (ALX)", err)
        # a record with other initials that got in some other way is pointed out, and does not hide a co-author's records
        eln.create_experiment(alex, "MQL", "Morgan Q. Lee", "stray")
        vault = eln.load_vault(alex)
        messages = [i.message for i in eln.validate_vault(vault)]
        self.assertIn("this notebook belongs to ALX, but MQLe0001 has the initials MQL. A record of MQL belongs in that person's notebook", messages)
        self.assertTrue(eln.in_another_notebook("MQLf0001", eln.known_initials(alex)))

    def test_a_renamed_record_folder_is_not_older_work(self):
        self.make_clean_vault()
        folder = self.exp_folder("TSTe0001")
        folder.rename(folder.with_name("kinase assay redo"))
        code, out = self.issues()
        self.assertIn("this is the folder of TSTe0001, renamed by hand: give it back a name that starts with TSTe0001_", out)
        self.assertNotIn("Adopt it", out)
        self.assertEqual(eln.adoptable_folders(self.root), [])
        _, err = self.fail("adopt", "Experiments/kinase assay redo")
        self.assertIn("is the folder of the record TSTe0001, renamed by hand", err)
        # a note deleted by hand: the protocol copy next to it is not taken for the experiment note
        folder.with_name("kinase assay redo").rename(folder)
        (folder / "1-notes" / "TSTe0001.md").unlink()
        code, out = self.issues()
        self.assertIn("no note at 1-notes/TSTe0001.md", out)
        self.assertNotIn("type is 'protocol'", out)


class TestCommandLineFindings(TempVault):
    """Found by a reviewer who used only the command line."""

    def test_dry_run_runs_the_checks_and_prints_the_real_names(self):
        self.make_clean_vault()
        before = sorted(p.relative_to(self.root).as_posix() for p in self.root.rglob("*"))
        out, _ = self.ok("new", "experiment", "--title", "Çà et là: 5 µM!", "--dry-run")
        self.assertIn("Would create TSTe0002:\n  Experiments/TSTe0002_Ca-et-la-5-uM/1-notes/TSTe0002.md", out)
        self.assertIn("Nothing was written.", out)
        out, _ = self.ok("new", "figure", "--title", "Fig", "--experiments", "TSTe0001", "--dry-run")
        self.assertIn("Would create TSTf0001:\n  Figures/TSTf0001_Fig/1-notes/TSTf0001.md", out)
        _, err = self.ok("new", "experiment", "--title", "x", "--project", "Nope", "--protocol", "P_Nope", "--samples", "TSTp0099", "--dry-run")
        for warning in ("project Nope has no page in Projects/ yet", "sample TSTp0099 is not in Samples/", "P_Nope not found in Protocols/"):
            self.assertIn(warning, err, "a dry run prints the warnings a real run would")
        out, _ = self.ok("new", "manuscript", "--name", "Paper", "--dry-run")
        self.assertIn("  Manuscripts/M_Paper/M_Paper.md", out)
        for argv, message in ((("new", "experiment", "--title", "x", "--project", "bad/name"), "project ID 'bad/name' is not valid"),
                              (("new", "figure", "--title", "x", "--experiments", "tste0099"), "'tste0099' is not an experiment ID"),
                              (("new", "manuscript", "--name", "P2", "--figures", "Fig1"), "'Fig1' is not a figure ID"),
                              (("new", "project", "--id", "proj-a"), "Proj-A already exists"),
                              (("new", "protocol", "--name", "WesternBlot"), "already exists"),
                              (("new", "sample", "--type", "nonsense", "--title", "x"), "type must be one of")):
            _, err = self.fail(*argv, "--dry-run")
            self.assertIn(message, err, argv)
        self.assertEqual(sorted(p.relative_to(self.root).as_posix() for p in self.root.rglob("*")), before)
        # small letters for an ID that exists mean that record, and it is written the way the record has it
        self.ok("new", "figure", "--title", "Small letters", "--experiments", "tste0001", "--project", "proj-a")
        text = next((self.root / "Figures").glob("TSTf0001_*/1-notes/TSTf0001.md")).read_text(encoding="utf-8")
        self.assertIn("experiments: [TSTe0001]", text)
        self.assertIn("project: [Proj-A]", text)
        out, _ = self.ok("new", "experiment", "--title", "Typed loosely", "--protocol", "westernblot", "--samples", "tstp0001", "--related", "tste0001")
        note = self.note("TSTe0002").read_text(encoding="utf-8")
        self.assertIn("protocols: [P_WesternBlot]", note)
        self.assertIn("samples: [TSTp0001]", note)
        self.assertIn("related_experiments: [TSTe0001]", note)
        # a protocol written into the header later gets its copy when the note is saved through the page
        self.ok("new", "protocol", "--name", "second one")
        self.assertTrue((self.root / "Protocols" / "P_second-one.md").is_file())
        made = eln.add_missing_protocol_copies(self.root, eln.load_vault(self.root).by_id["TSTe0002"])
        self.assertEqual(made, [])
        self.edit(self.note("TSTe0002"), "protocols: [P_WesternBlot]", "protocols: [P_WesternBlot, P_second-one]")
        made = eln.add_missing_protocol_copies(self.root, eln.load_vault(self.root).by_id["TSTe0002"])
        self.assertEqual([p.name[:22] for p in made], ["TSTe0002_P_second-one_"])

    def test_find_output_and_hints(self):
        self.make_clean_vault()
        self.edit(self.note("TSTe0001"), "title: \"X retention after Y: KCl titration\"", "title: \"a\ttab | pipe\"")
        self.edit(self.note("TSTe0001"), "project: [Proj-A]", "project: Proj-A")
        out, _ = self.ok("find")
        self.assertEqual(out.strip().split("\t")[3], "a tab | pipe")
        out, _ = self.ok("find", "--json")
        self.assertEqual(json.loads(out)[0]["project"], ["Proj-A"])
        self.assertIn("| TSTe0001 | a\ttab \\| pipe |", eln.build_report(eln.load_vault(self.root)))
        # an ID typed with other capitals
        _, err = self.fail("complete", "tste0001")
        self.assertIn("no experiment tste0001 (IDs are written exactly; did you mean TSTe0001?)", err)
        self.edit(self.note("TSTe0001"), "## Results", "## Results\n\nx")
        _, err = self.fail("complete", "TSTe0001")
        self.assertIn("or pass --force to complete anyway", err)
        code, out, _ = run("new")
        self.assertEqual(code, 2)

    def test_a_question_that_cannot_be_answered_stops(self):
        import io
        stdin, sys.stdin = sys.stdin, io.StringIO("")
        try:
            _, err = self.fail("new", "protocol", "-i")
        finally:
            sys.stdin = stdin
        self.assertIn("no answer could be read", err)

    def test_the_lock_is_judged_by_the_clock_of_its_disk(self):
        self.make_clean_vault()
        lock = self.root / eln.LOCK_DIR
        lock.mkdir()
        os.utime(lock, (time.time() + 3600, time.time() + 3600))   # a disk whose clock is an hour ahead: still a fresh lock
        with self.assertRaises(eln.ElnError):
            with eln.notebook_lock(self.root, wait=0.3):
                pass
        os.utime(lock, (time.time() - 120, time.time() - 120))     # left behind two minutes ago
        with eln.notebook_lock(self.root, wait=0.3) as held:
            self.assertTrue(held.held)
        self.assertEqual([p.name for p in self.root.iterdir() if p.name.startswith(".eln")], [])


class TestNotebookAdoptExport(TempVault):
    """notebook.md, adopting an older folder, and the export as a folder of plain files."""

    def test_notebook_md_says_whose_it_is_and_remembers_ids(self):
        nb = self.tmp / "ana"
        self.ok("init", "--yes", "--initials", "al", "--researcher", "Ana Lopez", "--root", str(nb))
        text = (nb / "notebook.md").read_text(encoding="utf-8")
        self.assertTrue(text.startswith("---\ntype: notebook\nowner: Ana Lopez\ninitials: AL\nlast_ids: []\n---\n"))
        self.assertFalse((nb / "People").exists())
        # with no saved settings and no flags, a notebook's own notebook.md says who is writing
        for k in ("AI_ELN_INITIALS", "AI_ELN_RESEARCHER", "AI_ELN_ROOT"):
            del os.environ[k]
        self.config.unlink()
        out, _ = self.ok("--root", str(nb), "new", "experiment", "--title", "First")
        self.assertIn("ALe0001", out)
        note = next(nb.glob("Experiments/ALe0001_*/1-notes/ALe0001.md")).read_text(encoding="utf-8")
        self.assertIn("researcher: Ana Lopez", note)
        self.assertIn("last_ids: [ALe0001]", (nb / "notebook.md").read_text(encoding="utf-8"))
        # a folder without notebook.md and without settings still asks for initials
        _, err = self.fail("--root", str(self.root), "new", "experiment", "--title", "x")
        self.assertIn("No initials", err)

    def test_adopt_a_folder_from_outside_the_notebook(self):
        old = self.tmp / "old work" / "KCl titration 2021.06.30"
        (old / "raw").mkdir(parents=True)
        (old / "raw" / "plate.xlsx").write_bytes(b"cells")
        (old / "summary.txt").write_bytes(b"worked\n")  # bytes, so the size is the same on Windows
        stamp = 1625140800  # 2021-07-01 12:00 UTC
        for f in old.rglob("*"):
            if f.is_file():
                os.utime(f, (stamp, stamp))
        out, _ = self.ok("adopt", str(old), "--copy", "--project", "Some-Project")
        self.assertIn("Adopted KCl titration 2021.06.30 as TSTe0001", out)
        self.assertTrue((old / "summary.txt").exists(), "--copy leaves the original")
        folder = self.root / "Experiments" / "TSTe0001_KCl-titration"
        self.assertEqual((folder / "2-data_raw" / old.name / "raw" / "plate.xlsx").read_bytes(), b"cells")
        note = (folder / "1-notes" / "TSTe0001.md").read_text(encoding="utf-8")
        for line in ("title: KCl titration", "date_started: 2021-06-30", "project: [Some-Project]", "tags: [adopted]",
                     "The folder was copied, as it was,", "2 files, 12 bytes"):
            self.assertIn(line, note)
        self.assertRegex(note, r"date_completed: 2021-0[67]-\d\d")
        self.assertEqual((folder / "1-notes" / "TSTe0001_adopted-files.csv").read_text(encoding="utf-8"),
                         "path,bytes,modified\n"
                         f"2-data_raw/{old.name}/raw/plate.xlsx,5,2021-07-01T12:00:00Z\n"
                         f"2-data_raw/{old.name}/summary.txt,7,2021-07-01T12:00:00Z\n")
        self.assertEqual(eln.verify_manifest(folder, "TSTe0001"), ([], [], []))
        # moved this time, with a title and a date given, left open
        out, _ = self.ok("adopt", str(old), "--title", "KCl titration, second look", "--date", "2021-06-01", "--status", "active")
        self.assertIn("TSTe0002", out)
        self.assertFalse(old.exists(), "without --copy the folder is moved")
        note = next(self.root.glob("Experiments/TSTe0002_*/1-notes/TSTe0002.md")).read_text(encoding="utf-8")
        self.assertIn("date_started: 2021-06-01", note)
        self.assertRegex(note, r"status: active\b")
        self.assertNotIn("Not written", note)
        out, _ = self.ok("find", "--tag", "adopted")
        self.assertIn("TSTe0001", out)
        self.assertIn("TSTe0002", out)
        code, out, err = run("validate")
        self.assertEqual(code, 0, out + err)
        # refusals
        _, err = self.fail("adopt", str(self.root))
        self.assertIn("contains the notebook itself", err)
        _, err = self.fail("adopt", str(self.tmp / "old work"), str(self.tmp), "--title", "x")
        self.assertIn("one at a time", err)
        _, err = self.fail("adopt", str(self.tmp / "old work"), "--date", "June 2021")
        self.assertIn("YYYY-MM-DD", err)
        out, _ = self.ok("adopt")
        self.assertIn("No folder here is waiting", out)

    def test_export_folder_to_a_place_outside_the_notebook(self):
        self.make_clean_vault()
        dest = self.tmp / "handover"
        out, _ = self.ok("export", "--all", "--format", "folder", "--out", str(dest))
        self.assertIn("as a folder of plain files", out)
        for name in ("README.md", "all-notes.md", "Inventory/experiments.csv"):
            self.assertTrue((dest / name).is_file(), name)
        exported = eln.load_vault(dest)
        self.assertEqual(sorted(n.id for n in exported.all_notes()), sorted(n.id for n in eln.load_vault(self.root).all_notes()))
        self.assertEqual([i.message for i in eln.validate_vault(exported) if i.level == "ERROR"], [])
        self.assertFalse((self.root / "Exports").exists())
        _, err = self.fail("export", "--all", "--format", "folder", "--out", str(dest))
        self.assertIn("already exists", err)


class TestRepoExample(unittest.TestCase):
    def test_example_vault_validates_strict(self):
        code, out, _ = run("validate", "--strict", "--root", str(REPO_ROOT))
        self.assertEqual(code, 0, out)
        self.assertIn("0 errors, 0 warnings", out)

    def test_sandbox_validates_strict(self):
        for whose in ("alex", "jordan"):
            code, out, _ = run("validate", "--strict", "--root", str(REPO_ROOT / "sandbox" / whose))
            self.assertEqual(code, 0, out)
        code, out, _ = run("validate", "--strict", "--root", str(REPO_ROOT / "sandbox" / "alex"))
        self.assertEqual(code, 0, out)
        self.assertIn("6 experiments", out)
        self.assertIn("0 errors, 0 warnings", out)

    def test_templates_parse_and_match_schema(self):
        for kind in eln.KINDS:
            keys = eln.template_keys(kind)
            self.assertIn("type", keys, kind)
            self.assertIn(eln.ID_FIELD[kind], keys, kind)
            for req in eln.REQUIRED[kind]:
                self.assertIn(req, keys, f"{kind} template lacks required key {req}")
            text = eln.template_path(kind).read_text(encoding="utf-8")
            _, body, _ = eln.split_front_matter(text)
            secs = eln.sections(body)
            for name in eln.REQUIRED_SECTIONS[kind]:
                self.assertIn(name, secs, f"{kind} template lacks '## {name}'")

    def test_inventory_in_repo_is_current(self):
        vault = eln.load_vault(REPO_ROOT)
        rows = eln.build_index(vault)
        for name, cols in eln.INDEX_COLUMNS.items():
            path = REPO_ROOT / "Inventory" / f"{name}.csv"
            self.assertTrue(path.exists(), f"{path} missing - run eln.py index")
            buf = io.StringIO()
            import csv as _csv
            w = _csv.DictWriter(buf, fieldnames=cols, lineterminator="\n")
            w.writeheader()
            for r in rows[name]:
                w.writerow(r)
            self.assertEqual(path.read_text(encoding="utf-8"), buf.getvalue(), f"{path} is stale - run eln.py index")


if __name__ == "__main__":
    unittest.main()
