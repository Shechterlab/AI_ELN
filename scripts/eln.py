#!/usr/bin/env python3
"""
eln.py - the one tool for the lab research record.

    python3 scripts/eln.py init                      # once per person: initials, name, where files live
    python3 scripts/eln.py new experiment --title "..."
    python3 scripts/eln.py new sample --type plasmid --title "..."
    python3 scripts/eln.py new protocol --name WesternBlot
    python3 scripts/eln.py new project --id PRMT5-ChromatinRelease
    python3 scripts/eln.py validate                  # check every note against docs/CONVENTIONS.md
    python3 scripts/eln.py index                     # regenerate Inventory/*.csv from the notes
    python3 scripts/eln.py find --project X --status active
    python3 scripts/eln.py report                    # Markdown brief for lab meeting
    python3 scripts/eln.py export --project X        # one file to paste into ChatGPT

Everything this tool does is specified in docs/CONVENTIONS.md. If they
disagree, CONVENTIONS.md is right and this file has a bug.

Pure standard-library Python 3.9+. No dependencies, nothing to install.
"""
from __future__ import annotations

import argparse
import base64
import csv
import hashlib
import html
import io
import json
import mimetypes
import os
import re
import shutil
import subprocess
import sys
import time
import unicodedata
import zipfile
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from typing import Dict, Iterable, List, Optional, Tuple
from urllib.parse import quote

__version__ = "1.0.0"

# --------------------------------------------------------------------------
# The contract (mirrors docs/CONVENTIONS.md)
# --------------------------------------------------------------------------

REPO_ROOT = Path(__file__).resolve().parent.parent
TEMPLATES_DIR = REPO_ROOT / "templates"

SUBFOLDERS = ["1-notes", "2-data_raw", "3-code", "4-data_processed", "5-figures"]
# Folders where "files start with the experiment ID" is enforced. 2-data_raw is exempt.
NAMED_SUBFOLDERS = ["1-notes", "3-code", "4-data_processed", "5-figures"]
EXEMPT_FILENAMES = {"readme.md", "thumbs.db", "desktop.ini", "__pycache__"}

KINDS = ("experiment", "protocol", "sample", "project", "figure", "manuscript", "paper")
KIND_DIR = {"experiment": "Experiments", "protocol": "Protocols", "sample": "Samples", "project": "Projects",
            "figure": "Figures", "manuscript": "Manuscripts", "paper": "Papers"}
ID_FIELD = {"experiment": "experiment_id", "protocol": "protocol_id", "sample": "sample_id", "project": "project_id",
            "figure": "figure_id", "manuscript": "manuscript_id", "paper": "paper_id"}
# A figure is a folder, like an experiment: the note, the panels, the layout file, the finished versions.
FIGURE_SUBFOLDERS = ["1-notes", "2-panels", "3-source", "4-exports"]
# A manuscript is a folder named with its ID. The note sits at the top of it, next to the text and the submissions.
MANUSCRIPT_SUBFOLDERS = ["1-text", "2-submissions", "3-reviews"]

SAMPLE_LETTERS = {
    "p": "plasmid", "i": "oligo", "a": "antibody", "c": "cell-line", "m": "mouse-line",
    "t": "peptide", "r": "protein-prep", "s": "slide", "g": "gel",
}
SAMPLE_TYPES = {v: k for k, v in SAMPLE_LETTERS.items()}

STATUS = {
    "experiment": ("active", "complete", "paused", "abandoned"),
    "protocol": ("current", "archived"),
    "sample": ("active", "depleted", "retired"),
    "project": ("active", "complete", "paused"),
    "figure": ("draft", "final", "published", "retired"),
    "manuscript": ("outline", "draft", "submitted", "in-revision", "accepted", "published", "abandoned"),
    "paper": (),
}

INITIALS = r"[A-Z]{2,4}"
RE_INITIALS = re.compile(rf"^{INITIALS}$")
RE_EXP_ID = re.compile(rf"^({INITIALS})e([0-9]{{4}})\Z")
RE_SAMPLE_ID = re.compile(rf"^({INITIALS})([{''.join(SAMPLE_LETTERS)}])([0-9]{{4}})\Z")
RE_PROTOCOL_ID = re.compile(r"^P_[A-Za-z0-9][A-Za-z0-9-]*$")
RE_PROTOCOL_NAME = re.compile(r"^[A-Za-z0-9][A-Za-z0-9-]*$")
RE_PROJECT_ID = re.compile(r"^[A-Za-z][A-Za-z0-9-]*$")
# what follows the ID in a folder or file name is for people: any words, after a _ , a space or a -
RE_EXP_FOLDER = re.compile(rf"^({INITIALS}e[0-9]{{4}})(?:[_ -].*)?\Z")
RE_FIG_ID = re.compile(rf"^({INITIALS})f([0-9]{{4}})\Z")
RE_FIG_FOLDER = re.compile(rf"^({INITIALS}f[0-9]{{4}})(?:[_ -].*)?\Z")
RE_SAMPLE_NAME = re.compile(rf"^({INITIALS}[{''.join(SAMPLE_LETTERS)}][0-9]{{4}})(?:[_ -].*)?\Z")
RE_EXP_ID_IN_TEXT = re.compile(rf"\b{INITIALS}e[0-9]{{4}}\b", re.ASCII)
RE_FIG_ID_IN_TEXT = re.compile(rf"\b{INITIALS}f[0-9]{{4}}\b", re.ASCII)
# something written like an experiment ID but not one: lower-case initials, a capital E, the wrong number of digits
RE_NEAR_EXP_ID = re.compile(r"\b[A-Za-z]{2,4}[eE][0-9]{3,5}\b", re.ASCII)
RE_AUTO_LABEL = re.compile(r"^Figure S?[0-9]+\Z")
RE_MS_ID = re.compile(r"^M_[A-Za-z0-9][A-Za-z0-9-]*\Z")
RE_PAPER_ID = re.compile(r"^L_[A-Za-z0-9][A-Za-z0-9-]*\Z")
RE_PAPER_ID_IN_TEXT = re.compile(r"(?<![A-Za-z0-9_])L_[A-Za-z0-9]+(?:-[A-Za-z0-9]+)*")
RE_DATE = re.compile(r"^\d{4}-\d{2}-\d{2}$")
RE_KEY = re.compile(r"^[a-z][a-z0-9_]*$")
RE_PLACEHOLDER = re.compile(r"\{\{([A-Z_]+)\}\}")
RE_HTML_COMMENT = re.compile(r"<!--.*?-->", re.DOTALL)

ID_PATTERN = {
    "experiment": RE_EXP_ID, "protocol": RE_PROTOCOL_ID,
    "sample": RE_SAMPLE_ID, "project": RE_PROJECT_ID, "figure": RE_FIG_ID, "manuscript": RE_MS_ID,
    "paper": RE_PAPER_ID,
}

REQUIRED = {
    "experiment": ["experiment_id", "title", "researcher", "date_started", "status"],
    "protocol": ["protocol_id", "title", "version", "status"],
    "sample": ["sample_id", "sample_type", "title", "date_created", "status"],
    "project": ["project_id", "title", "lead", "status", "date_started"],
    "figure": ["figure_id", "title", "researcher", "date_started", "status"],
    "manuscript": ["manuscript_id", "title", "lead_author", "status", "date_started"],
    "paper": ["paper_id", "title", "date_added"],
}
# "Should" fields: warn when empty.
SHOULD = {
    "experiment": ["project", "protocols"],
    "protocol": [],
    "sample": ["source", "storage_location"],
    "project": [],
    "figure": ["experiments"],
    "manuscript": [],
    "paper": [],
}
DATE_FIELDS = {
    "experiment": ["date_started", "date_completed"],
    "protocol": ["version"],
    "sample": ["date_created"],
    "project": ["date_started"],
    "figure": ["date_started", "date_final"],
    "manuscript": ["date_started", "date_submitted", "date_accepted"],
    "paper": ["date_added"],
}
# field -> kind of thing it references
REF_FIELDS = {
    "experiment": {"project": "project", "protocols": "protocol", "samples": "sample",
                   "related_experiments": "experiment"},
    "protocol": {"supersedes": "protocol"},
    "sample": {},
    "project": {},
    "figure": {"project": "project", "experiments": "experiment"},
    "manuscript": {"project": "project", "figures": "figure", "supplementary_figures": "figure"},
    "paper": {},
}
REQUIRED_SECTIONS = {
    "experiment": ["Objective", "Experimental design", "Methods", "Deviations from protocol",
                   "Results", "Interpretation", "Decision", "Follow-up experiments"],
    "protocol": ["Purpose", "Materials", "Procedure", "Known failure modes / troubleshooting", "Change log"],
    "sample": ["Description", "Provenance", "Validation", "Notes"],
    "project": ["Aim / hypothesis", "Current state", "Experiments", "Reagents in use", "Figures",
                "Related protocols"],
    "figure": ["Purpose", "Panels", "Legend", "Size and format", "Versions"],
    "manuscript": ["Summary", "Claims", "Submissions", "Data and code availability"],
    "paper": ["Abstract", "Notes"],
}
MEETING_TAG = "meeting"


class ElnError(Exception):
    """A user-facing error. main() prints it and exits 1."""


def by_parts(p: Path) -> Tuple[str, ...]:
    """Sort key for paths. pathlib compares without regard to case on Windows; this gives the same
    order on every system, and the order the JavaScript tools use."""
    return p.parts


def write_text_lf(path: Path, text: str) -> None:
    """Write UTF-8 text with LF line endings on every platform. The text goes to a temporary file that
    then takes the place of the old one, so a program reading at the same moment (another window, a sync
    service) sees the old file or the new one, never half of one."""
    path = Path(path)
    tmp = path.with_name(f".{path.name[:80]}.{os.getpid()}.tmp")
    try:
        with open(tmp, "w", encoding="utf-8", newline="\n") as f:
            f.write(text)
        for attempt in range(40):
            try:
                os.replace(tmp, path)
                break
            except PermissionError:
                # Windows refuses while another program has the old file open; that lasts a moment
                if attempt == 39:
                    raise
                time.sleep(0.025)
    except OSError:
        try:
            tmp.unlink()
        except OSError:
            pass
        raise


def err(msg: str) -> None:
    print(msg, file=sys.stderr)


# --------------------------------------------------------------------------
# Front matter: the flat YAML subset
# --------------------------------------------------------------------------

RE_LINE_BREAKS = re.compile("[\r\n\v\f\x1c\x1d\x1e\x85\u2028\u2029]+")


def one_line(value) -> str:
    """A header value is one line: any line break inside it becomes a space, so a pasted title
    cannot split the header."""
    return RE_LINE_BREAKS.sub(" ", "" if value is None else str(value))


def split_front_matter(text: str) -> Tuple[Optional[List[str]], str, Optional[str]]:
    """Return (header_lines, body, error). header_lines is None on error.
    A byte-order mark at the start (Windows Notepad writes one) is ignored."""
    if text.startswith("\ufeff"):
        text = text[1:]
    lines = text.splitlines()
    if not lines or lines[0].strip() != "---":
        return None, text, "no YAML header (file must start with a '---' line)"
    for i in range(1, len(lines)):
        if lines[i].strip() == "---":
            return lines[1:i], "\n".join(lines[i + 1:]), None
    return None, text, "unterminated YAML header (missing closing '---')"


def _strip_comment(s: str) -> str:
    """Drop a trailing ' # comment' that is outside quotes."""
    quote = None
    i = 0
    while i < len(s):
        ch = s[i]
        if quote:
            if ch == "\\" and quote == '"':
                i += 2  # an escaped character inside double quotes, \" included
                continue
            if ch == quote:
                quote = None
        elif ch in "\"'":
            quote = ch
        elif ch == "#" and (i == 0 or s[i - 1] in " \t"):
            return s[:i].rstrip()
        i += 1
    return s


def _unquote(s: str) -> str:
    s = s.strip()
    if len(s) >= 2 and s[0] == s[-1] and s[0] in "\"'":
        inner = s[1:-1]
        if s[0] == '"':
            inner = re.sub(r'\\(["\\])', r"\1", inner)
        return inner
    return s


def _split_list(inner: str) -> List[str]:
    """Split 'a, b, "c, d"' on commas that are outside quotes."""
    items, buf, quote, escaped = [], [], None, False
    for ch in inner:
        if quote:
            buf.append(ch)
            if escaped:
                escaped = False
            elif ch == "\\" and quote == '"':
                escaped = True
            elif ch == quote:
                quote = None
        elif ch in "\"'":
            quote = ch
            buf.append(ch)
        elif ch == ",":
            items.append("".join(buf))
            buf = []
        else:
            buf.append(ch)
    items.append("".join(buf))
    return [_unquote(x) for x in items if x.strip()]


def parse_value(raw: str):
    raw = raw.strip()
    if raw.startswith("[") and raw.endswith("]"):
        return _split_list(raw[1:-1])
    return _unquote(raw)


def parse_header_lines(lines: List[str]) -> Tuple[Dict[str, object], List[str]]:
    fields: Dict[str, object] = {}
    problems: List[str] = []
    for line in lines:
        raw = line.rstrip()
        if not raw.strip() or raw.lstrip().startswith("#"):
            continue
        if raw[0] in " \t":
            problems.append(f"indented line in header (nesting is not allowed): {raw.strip()!r}")
            continue
        if raw.startswith("- "):
            problems.append(f"block list in header (use [a, b] instead): {raw!r}")
            continue
        if ":" not in raw:
            problems.append(f"header line is not 'key: value': {raw!r}")
            continue
        key, _, rest = raw.partition(":")
        key = key.strip()
        if not RE_KEY.match(key):
            problems.append(f"bad header key {key!r} (use snake_case)")
            continue
        if key in fields:
            problems.append(f"duplicate header key {key!r}")
        fields[key] = parse_value(_strip_comment(rest))
    return fields, problems


def parse_front_matter(text: str) -> Tuple[Dict[str, object], str, List[str]]:
    header, body, error = split_front_matter(text)
    if header is None:
        return {}, body, [error or "bad header"]
    fields, problems = parse_header_lines(header)
    return fields, body, problems


def quote_if_needed(value: str) -> str:
    value = one_line(value)
    if value == "":
        return ""
    needs = (
        ": " in value or " #" in value or "," in value or value[0] in "[]{}#&*!|>'\"%@`"
        or value != value.strip() or value.endswith(":")
    )
    if needs:
        return '"' + value.replace("\\", "\\\\").replace('"', '\\"') + '"'
    return value


def format_value(value) -> str:
    if isinstance(value, (list, tuple)):
        return "[" + ", ".join(quote_if_needed(str(v)) for v in value if str(v).strip()) + "]"
    return quote_if_needed(str(value))


def csv_items(text: Optional[str]) -> List[str]:
    """'a, b,c' -> ['a', 'b', 'c']"""
    if not text:
        return []
    return [x.strip() for x in str(text).split(",") if x.strip()]


# --------------------------------------------------------------------------
# Templates
# --------------------------------------------------------------------------

def template_path(kind: str, root: Optional[Path] = None) -> Path:
    """templates/{kind}.md in the notebook folder when the notebook has its own, else the one that comes with
    the tools. The browser page and the AI tools look in the same order."""
    if root is not None and re.fullmatch(r"[A-Za-z0-9_.-]+", kind):
        own = Path(root) / "templates" / f"{kind}.md"
        if own.is_file():
            return own
    return TEMPLATES_DIR / f"{kind}.md"


def template_keys(kind: str, root: Optional[Path] = None) -> List[str]:
    """The header keys a note of this kind is allowed to have (= the template's keys)."""
    text = template_path(kind, root).read_text(encoding="utf-8")
    fields, _, _ = parse_front_matter(text)
    return list(fields.keys())


def _split_value_comment(rest: str) -> Tuple[str, str]:
    """'active   # a | b' -> ('active', '   # a | b')"""
    stripped = _strip_comment(rest)
    return stripped.strip(), rest[len(stripped):] if rest.startswith(stripped) else ""


def render_header_line(line: str, values: Dict[str, str]) -> str:
    m = re.match(r"^([a-z][a-z0-9_]*):(.*)$", line)
    if not m:
        return line
    key, rest = m.group(1), m.group(2)
    value, comment = _split_value_comment(rest)
    if not RE_PLACEHOLDER.search(value):
        return line

    def sub(s: str) -> str:
        return RE_PLACEHOLDER.sub(lambda mm: values.get(mm.group(1), ""), s)

    if value.startswith("[") and value.endswith("]"):
        rendered = format_value(csv_items(sub(value[1:-1])))
    else:
        rendered = quote_if_needed(sub(value))
    out = f"{key}: {rendered}".rstrip()
    if comment.strip():
        out = f"{out}{comment}" if rendered else f"{out} {comment.strip()}"
    return out


def without_hints(body: str) -> str:
    """A template's <!-- hints --> say what belongs in a section. The page shows them while a section is edited;
    they are not written into the note."""
    return re.sub(r"\n{3,}", "\n\n", RE_HTML_COMMENT.sub("", body))


def render_template(kind: str, values: Dict[str, str], path: Optional[Path] = None, root: Optional[Path] = None) -> str:
    path = path or template_path(kind, root)
    text = path.read_text(encoding="utf-8")
    header, body, error = split_front_matter(text)
    if header is None:
        raise ElnError(f"template {path} is broken: {error}")
    values = {k: one_line(v) for k, v in values.items()}
    rendered_header = [render_header_line(line, values) for line in header]
    body = without_hints(body)
    rendered_body = RE_PLACEHOLDER.sub(lambda m: values.get(m.group(1), ""), body)
    return "---\n" + "\n".join(rendered_header) + "\n---\n" + rendered_body.rstrip("\n") + "\n"


# --------------------------------------------------------------------------
# lab.yaml: who the notebook belongs to and how its printouts look
# --------------------------------------------------------------------------

# Neutral defaults. docs/lab.yaml (this lab's file) is read over them, and a lab.yaml in the
# notebook folder over that. A key that is present wins even when it is empty.
LAB_DEFAULTS = {
    "lab_name": "Lab", "institution": "", "department": "", "lab_url": "",
    "product_name": "Plain-text lab notebook", "record_name": "research record",
    "repository_url": "", "site_url": "", "logo": "",
    "color_primary": "#155e75", "color_primary_bright": "#0e7490", "color_wash": "#ecf7f9",
    "color_accent": "#c2410c", "color_accent_dark": "#9a3412",
    "font_body": "Inter", "font_heading": "IBM Plex Serif", "font_mono": "IBM Plex Mono", "font_stylesheet": "",
    "print_signatures": "yes",
}
RE_COLOR = re.compile(r"^(#[0-9A-Fa-f]{3,8}|[A-Za-z]{3,20})$")


def apply_lab_text(lab: Dict[str, str], text: str) -> None:
    fields, _ = parse_header_lines(text.splitlines())
    for key, value in fields.items():
        lab[key] = ", ".join(value) if isinstance(value, list) else value


def load_lab(root: Optional[Path] = None) -> Dict[str, str]:
    """The lab's identity and house style: defaults, then docs/lab.yaml, then {root}/lab.yaml."""
    lab = dict(LAB_DEFAULTS)
    for p in [REPO_ROOT / "docs" / "lab.yaml"] + ([Path(root) / "lab.yaml"] if root is not None else []):
        try:
            apply_lab_text(lab, p.read_text(encoding="utf-8"))
        except (OSError, UnicodeDecodeError):
            continue
    for key in [k for k in lab if k.startswith("color_")]:
        if not RE_COLOR.match(lab[key]):
            lab[key] = LAB_DEFAULTS.get(key, "#155e75")
    return lab


def lab_line(lab: Dict[str, str]) -> str:
    """'Shechter Lab, Department of Biochemistry, Albert Einstein College of Medicine'"""
    return ", ".join(x for x in (lab["lab_name"], lab["department"], lab["institution"]) if x)


def record_title(lab: Dict[str, str]) -> str:
    """'Shechter Lab research record'"""
    return f"{lab['lab_name']} {lab['record_name']}".strip()


# --------------------------------------------------------------------------
# Config and root resolution
# --------------------------------------------------------------------------

def config_path() -> Path:
    override = os.environ.get("AI_ELN_CONFIG")
    return Path(override).expanduser() if override else Path.home() / ".ai_eln.json"


def load_config() -> Dict[str, str]:
    p = config_path()
    if not p.exists():
        return {}
    try:
        data = json.loads(p.read_text(encoding="utf-8-sig"))
    except (OSError, ValueError) as e:
        raise ElnError(f"the settings file {p} is damaged ({e}). Delete it and run init again")
    return data if isinstance(data, dict) else {}


def save_config(data: Dict[str, str]) -> Path:
    p = config_path()
    p.parent.mkdir(parents=True, exist_ok=True)
    write_text_lf(p, json.dumps(data, indent=2) + "\n")
    return p


def resolve_root(flag: Optional[str], config: Optional[Dict[str, str]] = None) -> Path:
    """--root > $AI_ELN_ROOT > config['root'] > this repo."""
    config = load_config() if config is None else config
    chosen = flag or os.environ.get("AI_ELN_ROOT") or config.get("root")
    return Path(chosen).expanduser().resolve() if chosen else REPO_ROOT


def resolve_person(args, config: Dict[str, str], interactive: bool = False) -> Tuple[str, str]:
    """Who is creating this? --initials on the command, then the owner named in the notebook's notebook.md,
    then the saved settings ($AI_ELN_INITIALS, ~/.ai_eln.json). A notebook that names its owner is that
    person's: settings left on the computer by someone else do not put their initials into it.
    In interactive mode, a missing answer triggers first-run setup inline instead of an error."""
    flag = (getattr(args, "initials", None) or "").strip().upper()
    saved = (os.environ.get("AI_ELN_INITIALS") or config.get("initials") or "").strip().upper()
    saved_name = (os.environ.get("AI_ELN_RESEARCHER") or config.get("researcher") or "").strip()
    book, owner = notebook_person(resolve_root(getattr(args, "root", None), config))
    if flag and book and flag != book:
        raise ElnError(f"this notebook belongs to {owner or book} ({book}), and records in it get {book} IDs. "
                       f"A record for {flag} belongs in {flag}'s own notebook: name that folder with --root")
    initials = flag or book or saved
    if not initials and interactive:
        print("First time here. Two quick questions (asked only once):")
        while not RE_INITIALS.match(initials):
            initials = _prompt("  Your initials (three letters, e.g. JSR)").upper()
        saved, saved_name = initials, _prompt("  Your full name", saved_name or initials)
        config.update({"initials": initials, "researcher": saved_name})
        save_config(config)
        print(f"  Saved to {config_path()}\n")
    if not initials:
        raise ElnError("No initials. Run 'eln.py init' once, or pass --initials JSR.")
    if not RE_INITIALS.match(initials):
        raise ElnError(f"--initials must be 2-4 letters, e.g. JSR (got {initials!r})")
    # a name belongs to its initials: someone else's initials do not get the saved person's name
    name = ((getattr(args, "researcher", None) or "").strip() or (owner if initials == book else "")
            or (saved_name if initials == saved else "") or initials)
    return initials, name


def _prompt(label: str, default: str = "") -> str:
    suffix = f" [{default}]" if default else ""
    try:
        v = input(f"{label}{suffix}: ").strip()
    except EOFError:
        if not default:
            raise ElnError("no answer could be read (the input ended). Give the values as options instead; see --help")
        v = ""
    return v or default


def _prompt_yes(label: str, default: bool = False) -> bool:
    v = _prompt(f"{label} ({'Y/n' if default else 'y/N'})", "").lower()
    if not v:
        return default
    return v[0] == "y"


def _existing_ids(root: Path, kind: str) -> List[str]:
    """The IDs of the records of one kind that are in the notebook, from the folder and file names."""
    if kind in FOLDER_KINDS:
        return sorted(i for _, i in record_folders(root, kind) if i)
    if kind == "manuscript":
        d = root / KIND_DIR[kind]
        return sorted(p.name for p in d.iterdir() if p.is_dir() and RE_MS_ID.match(p.name)) if d.is_dir() else []
    return sorted(id_in_name(p, kind) for p in note_files(root, kind))


def id_in_name(path: Path, kind: str) -> str:
    """The ID a note's file name carries: 'RKMa0002_anti-H4K20me1.md' -> 'RKMa0002'. Only a sample has words after it."""
    m = RE_SAMPLE_NAME.match(path.stem) if kind == "sample" else None
    return m.group(1) if m else path.stem


def record_path(root: Path, kind: str, record_id: str) -> Optional[Path]:
    """The note of a sample, protocol, project or paper, wherever it is in the folder of its kind."""
    hits = [p for p in note_files(root, kind) if id_in_name(p, kind) == record_id]
    return next((p for p in hits if p.stem == record_id), hits[0] if hits else None)


def loose(name: str) -> str:
    """A name without capitals, spaces, hyphens and underscores: 'Drug X growth' and 'drug-x-growth' are the same."""
    return re.sub(r"[ \t_-]+", "", name.lower())


# Protocols kept as plain files (Word, PDF, text...) and not as records. Mirrors docs/app/lib/protocols.js.
PROTOCOL_TYPES = {".doc", ".docx", ".htm", ".html", ".md", ".odt", ".pages", ".pdf", ".ppt", ".pptx", ".rtf", ".txt", ".xls", ".xlsx"}


def protocol_folder() -> Optional[Path]:
    """The folder of plain protocol files set on this computer: $AI_ELN_PROTOCOLS > "protocols" in the settings file."""
    chosen = os.environ.get("AI_ELN_PROTOCOLS") or load_config().get("protocols")
    return Path(chosen).expanduser().resolve() if chosen else None


def _protocol_files_in(base: Path, own: bool) -> List[str]:
    out = []

    def visit(folder: Path, rel: str, depth: int) -> None:
        try:
            entries = list(folder.iterdir())
        except OSError:   # not there, or a drive that is not connected
            return
        if rel and any(p.name == "notebook.md" for p in entries):
            return   # somebody's notebook, not protocols
        for p in entries:
            if p.is_symlink() or p.name.startswith((".", "_", "~")):
                continue
            path = f"{rel}/{p.name}" if rel else p.name
            if p.is_dir():
                if depth < 5:
                    visit(p, path, depth + 1)
            elif p.is_file() and p.suffix.lower() in PROTOCOL_TYPES and not p.name.lower().startswith("readme.") \
                    and not (own and p.name.endswith(".md") and (not rel or type_in_header(p) == "protocol")):   # a record
                out.append(path)

    visit(base, "", 0)
    return sorted(out)


def protocol_files(root: Path) -> List[Tuple[str, Path]]:
    """(ID, file) of every plain protocol file: the notebook's own Protocols/, then the folder set on this computer.
    'Western blot v3.docx' is P_Western-blot-v3. The same name in two formats is one protocol; the same name in two
    subfolders is two, told apart by the subfolder."""
    out: List[Tuple[str, Path]] = []
    folder = protocol_folder()
    for base, own in [(root / "Protocols", True)] + ([(folder, False)] if folder else []):
        found = []
        for rel in _protocol_files_in(base, own):
            parent, _, name = rel.rpartition("/")
            slug = slugify(re.sub(r"^[Pp][_-]", "", Path(name).stem))
            if slug:
                found.append((rel, parent, slug))
        dirs: Dict[str, set] = {}
        for _, parent, slug in found:
            dirs.setdefault(slug.lower(), set()).add(parent)
        taken = {pid for pid, _ in out}
        for rel, parent, slug in found:
            pid = "P_" + (slugify(f"{parent}-{slug}", 90) if len(dirs[slug.lower()]) > 1 and parent else slug)
            if pid not in taken:
                out.append((pid, base / rel))
    return out


def protocol_copies(note: "Note", pid: str) -> List[Path]:
    """The copies of a protocol an experiment holds in its 1-notes/."""
    notes_dir = note.folder / "1-notes" if note.folder else None
    if notes_dir is None or not notes_dir.is_dir():
        return []
    start = f"{note.id}_P_{pid[2:] if pid.startswith('P_') else pid}_"
    return sorted(p for p in notes_dir.iterdir() if p.is_file() and p.name.startswith(start))


def proper_ids(root: Path, text: str, kind: str) -> str:
    """IDs and names as a person types them ('mce0001', 'drug x growth', 'western blot'), written the way the
    record has them. A project or protocol that does not exist yet is written the way New project or New protocol
    would name it, so that making it later meets this reference."""
    asked = csv_items(text or "")
    files = [pid for pid, _ in protocol_files(root)] if kind == "protocol" and asked else []
    ids = files + _existing_ids(root, kind)
    existing = {loose(x): x for x in ids}
    out = []
    for x in asked:
        found = (x if x in ids else None) or existing.get(loose(x)) or (existing.get("p" + loose(x)) if kind == "protocol" else None)
        if found is None and kind == "project":
            found = typed_name(x)
        if found is None and kind == "protocol":
            found = "P_" + typed_name(re.sub(r"^[Pp]_", "", x.strip()))
        out.append(found or x)
    return ", ".join(out)


def typed_name(name: str) -> str:
    """A name as typed into a form: spaces become hyphens, so 'western blot' is accepted as 'western-blot'."""
    return re.sub(r"[ \t]+", "-", (name or "").strip())


def _hint(ids: List[str], limit: int = 8) -> str:
    if not ids:
        return ""
    shown = ", ".join(ids[:limit]) + (", ..." if len(ids) > limit else "")
    return f" (existing: {shown})"


def open_path(path: Path) -> bool:
    """Open a file or folder in whatever the OS uses by default. Never raises."""
    try:
        if sys.platform == "darwin":
            subprocess.Popen(["open", str(path)])
        elif os.name == "nt":
            os.startfile(str(path))  # type: ignore[attr-defined]
        else:
            subprocess.Popen(["xdg-open", str(path)], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        return True
    except Exception:  # noqa: BLE001 - opening an editor is a convenience, never a failure
        return False


# --------------------------------------------------------------------------
# Reading the vault
# --------------------------------------------------------------------------

class Note:
    __slots__ = ("kind", "path", "folder", "fields", "body", "problems")

    def __init__(self, kind: str, path: Path, folder: Optional[Path] = None):
        self.kind = kind
        self.path = path
        self.folder = folder  # experiment folder, for experiments
        self.fields: Dict[str, object] = {}
        self.body = ""
        self.problems: List[str] = []

    @property
    def id(self) -> str:
        v = self.fields.get(ID_FIELD[self.kind], "")
        return v if isinstance(v, str) else ""

    def get(self, key: str, default: str = "") -> str:
        v = self.fields.get(key, default)
        if isinstance(v, list):
            return ", ".join(v)
        return v if isinstance(v, str) else default

    def get_list(self, key: str) -> List[str]:
        v = self.fields.get(key, [])
        if isinstance(v, list):
            return [str(x) for x in v]
        return csv_items(v) if isinstance(v, str) else []  # 'figures: A, B' written without brackets is still two


def read_note(kind: str, path: Path, folder: Optional[Path] = None) -> Note:
    note = Note(kind, path, folder)
    try:
        text = path.read_text(encoding="utf-8")
    except UnicodeDecodeError:
        note.problems.append("file is not UTF-8 text")
        return note
    except OSError as e:
        note.problems.append(f"cannot read: {e}")
        return note
    note.fields, note.body, problems = parse_front_matter(text)
    note.problems.extend(problems)
    return note


class Vault:
    def __init__(self, root: Path):
        self.root = root
        self.notes: Dict[str, List[Note]] = {k: [] for k in KINDS}
        self.by_id: Dict[str, Note] = {}
        self.folder_issues: List[Tuple[Path, str]] = []    # reported as errors
        self.folder_advice: List[Tuple[Path, str]] = []    # reported as warnings

    def all_notes(self) -> Iterable[Note]:
        for kind in KINDS:
            for n in self.notes[kind]:
                yield n

    def rel(self, path: Path) -> str:
        try:
            return path.relative_to(self.root).as_posix()
        except ValueError:
            return str(path)


def _is_note_file(p: Path) -> bool:
    return p.is_file() and p.suffix == ".md" and not p.name.startswith((".", "_", "~")) \
        and p.name.lower() != "readme.md"


FOLDER_KINDS = {"experiment": RE_EXP_FOLDER, "figure": RE_FIG_FOLDER}
GROUP_DEPTH = 4  # how deep records may be sorted into folders of someone's own, such as Experiments/2025/


def type_in_header(path: Path) -> str:
    """The `type` line of a note, or ''."""
    try:
        v = parse_front_matter(path.read_text(encoding="utf-8"))[0].get("type")
    except (OSError, UnicodeDecodeError):
        return ""
    return v if isinstance(v, str) else ""


def _here(p: Path, base: Path) -> bool:
    """False for a link that points outside the notebook folder: what it points to is not part of this notebook.
    The browser page and the AI tools leave such a link out in the same way. `base` is the resolved notebook folder."""
    if not p.is_symlink():
        return True
    try:
        target = p.resolve()
        return target == base or base in target.parents
    except OSError:
        return False


def _folders(parent: Path, base: Path) -> List[Path]:
    try:
        return sorted((p for p in parent.iterdir() if p.is_dir() and not p.name.startswith(".") and _here(p, base)), key=lambda p: p.name)
    except OSError:
        return []


def holds_records(folder: Path, pattern: re.Pattern, base: Path, depth: int = 1) -> bool:
    """True for a folder that records were sorted into: folders with an ID in their name are inside it, and no 1-notes."""
    inside = _folders(folder, base)
    return depth < GROUP_DEPTH and all(p.name != "1-notes" for p in inside) \
        and any(pattern.match(p.name) or holds_records(p, pattern, base, depth + 1) for p in inside)


def record_folders(root: Path, kind: str) -> List[Tuple[Path, Optional[str]]]:
    """Every folder in Experiments/ or Figures/, with the ID its name starts with, or None. Records may be sorted
    into folders of one's own (Experiments/2025/): a folder that holds records and is none itself is looked into."""
    base, pattern = Path(root).resolve(), FOLDER_KINDS[kind]
    out: List[Tuple[Path, Optional[str]]] = []

    def visit(parent: Path, depth: int) -> None:
        for p in _folders(parent, base):
            m = pattern.match(p.name)
            if not m and holds_records(p, pattern, base, depth):
                visit(p, depth + 1)
            else:
                out.append((p, m.group(1) if m else None))

    visit(Path(root) / KIND_DIR[kind], 1)
    return out


def is_synced_copy(name: str) -> bool:
    """'JORa0001 (Jordan's conflicted copy 2026-05-03).md': a second copy of a note is never read in place of the note."""
    return bool(RE_SYNC_CONFLICT.search(name) or RE_NUMBERED_COPY.search(name))


def note_files(root: Path, kind: str) -> List[Path]:
    """The notes of samples, protocols, projects or papers, also those sorted into folders of one's own."""
    base = Path(root).resolve()
    out: List[Path] = []

    def visit(folder: Path, depth: int) -> None:
        try:
            entries = [p for p in folder.iterdir() if _is_note_file(p) and _here(p, base) and not is_synced_copy(p.name)]
        except OSError:
            return
        # a protocol in a subfolder may be a plain text file; it is a record when its header says so
        out.extend(p for p in entries if depth == 1 or kind != "protocol" or type_in_header(p) == kind)
        if depth < GROUP_DEPTH:
            for d in _folders(folder, base):
                if not (kind == "paper" and depth == 1 and d.name == "full-text"):
                    visit(d, depth + 1)

    visit(Path(root) / KIND_DIR[kind], 1)
    return sorted(out, key=lambda p: p.relative_to(Path(root)).parts)


def notes_of_kind(notes_dir: Path, kind: str) -> List[Path]:
    """The notes in a 1-notes folder whose header says they are of this kind (a protocol copy is not)."""
    if not notes_dir.is_dir():
        return []
    out = []
    for p in sorted((p for p in notes_dir.glob("*.md") if _is_note_file(p)), key=by_parts):
        try:
            fields, _, _ = parse_front_matter(p.read_text(encoding="utf-8"))
        except (OSError, UnicodeDecodeError):
            continue
        if fields.get("type") == kind:
            out.append(p)
    return out


def name_says_id(note: Note) -> bool:
    """True when the folder (experiment, figure, manuscript) or the file (the rest) is named with the note's own ID."""
    pattern = FOLDER_KINDS.get(note.kind)
    if pattern and note.folder:
        m = pattern.match(note.folder.name)
        return bool(m) and m.group(1) == note.id
    return note.folder is not None or id_in_name(note.path, note.kind) == note.id


def load_vault(root: Path) -> Vault:
    vault = Vault(root)
    base = Path(root).resolve()
    for kind in FOLDER_KINDS:
        unnamed = "folder name does not match {ID}_{slug}" + (
            " (an older folder? Adopt it: the tool gives it an ID and moves its files in)" if kind == "experiment" else
            ", so it is not a figure record (New figure makes one; older work can stay, or be moved out)")
        for folder, folder_id in record_folders(root, kind):
            notes_dir = folder / "1-notes"
            note_path = notes_dir / f"{folder_id}.md" if folder_id else None
            candidates: List[Path] = []
            if note_path is None or not note_path.exists():
                # Fall back to a note of this kind in 1-notes (not a protocol copy), so its problems are still reported.
                candidates = notes_of_kind(notes_dir, kind)
            if not folder_id:
                if candidates:
                    held = read_note(kind, candidates[0], folder).id or candidates[0].stem
                    vault.folder_issues.append((folder, f"this is the folder of {held}, renamed by hand: give it back a "
                                                        f"name that starts with {held}_"))
                else:
                    # an older folder in Experiments/ is to be adopted; one in Figures/ may be older work left where it was
                    (vault.folder_issues if kind == "experiment" else vault.folder_advice).append((folder, unnamed))
            if note_path is None or not note_path.exists():
                if note_path is not None and not candidates:
                    vault.folder_issues.append((folder, f"no note at 1-notes/{folder_id}.md (if this folder was just made on "
                                                        "another computer, wait for the sync to finish and check again)"))
                    continue
                if not candidates:
                    continue
                note_path = candidates[0]
                if folder_id:
                    vault.folder_issues.append((folder, f"note should be named 1-notes/{folder_id}.md, found {note_path.name}"))
            vault.notes[kind].append(read_note(kind, note_path, folder))
    for kind in ("protocol", "sample", "project", "paper"):
        for p in note_files(root, kind):
            vault.notes[kind].append(read_note(kind, p))
    top = root / KIND_DIR["manuscript"]
    if top.is_dir():
        for folder in sorted((p for p in top.iterdir() if p.is_dir() and not p.name.startswith(".") and _here(p, base)), key=by_parts):
            if not RE_MS_ID.match(folder.name):
                vault.folder_advice.append((folder, "folder name is not a manuscript ID (M_Name), so it is not a manuscript "
                                                    "record (New manuscript makes one; older work can stay, or be moved out)"))
                continue
            note_path = folder / f"{folder.name}.md"
            if not note_path.is_file():
                vault.folder_issues.append((folder, f"no note at {folder.name}.md (if this folder was just made on another "
                                                    "computer, wait for the sync to finish and check again)"))
                continue
            vault.notes["manuscript"].append(read_note("manuscript", note_path, folder))
    # of two notes with one ID, the one whose folder or file has that ID in its name is the record
    for named in (True, False):
        for note in vault.all_notes():
            if note.id and note.id not in vault.by_id and (not named or name_says_id(note)):
                vault.by_id[note.id] = note
    return vault


# --------------------------------------------------------------------------
# Sections of a note body
# --------------------------------------------------------------------------

def sections(body: str) -> Dict[str, str]:
    """{'Objective': 'text...', ...} for every '## ' header in the body. Two sections with one title are read as one."""
    out: Dict[str, str] = {}
    current = None
    buf: List[str] = []

    def keep() -> None:
        if current is not None:
            out[current] = "\n\n".join(x for x in (out.get(current, ""), "\n".join(buf).strip()) if x)

    for line in body.splitlines():
        if line.startswith("## "):
            keep()
            current = line[3:].strip()
            buf = []
        elif current is not None:
            buf.append(line)
    keep()
    return out


# hints that older versions of the templates wrote into the notes themselves
OLD_HINTS = ("This note came from templa", "The live list is `eln.py f")


def section_for_edit(note: "Note", section: str, root: Optional[Path] = None) -> Optional[Tuple[str, str]]:
    """(hint, text) for the box in which one section is edited: what the template says belongs there, and the section
    without such hints. A comment somebody wrote stays in the text."""
    held = sections(note.body).get(section)
    if held is None:
        return None
    first = (note.get_list("experiment_type") or [""])[0] if note.kind == "experiment" else ""
    paths = [template_path(f"{note.kind}.{first}", root)] if re.fullmatch(r"[A-Za-z0-9_-]+", first) else []
    paths = [p for p in paths + [template_path(note.kind, root)] if p.exists()]
    bodies = [split_front_matter(p.read_text(encoding="utf-8"))[1].replace("{{%s_ID}}" % note.kind.upper(), note.id) for p in paths]
    flat = lambda c: " ".join(c.split())  # noqa: E731
    stock = {flat(c)[:25] for b in bodies for c in re.findall(r"<!--(.*?)-->", b, re.S)} | {h[:25] for h in OLD_HINTS}
    hint = " ".join(flat(c) for c in re.findall(r"<!--(.*?)-->", sections(bodies[0]).get(section, ""), re.S))
    text = RE_HTML_COMMENT.sub(lambda m: "" if flat(m.group(0)[4:-3])[:25] in stock else m.group(0), held)
    return hint, re.sub(r"\n{3,}", "\n\n", text).strip()


def section_is_empty(text: str) -> bool:
    text = RE_HTML_COMMENT.sub("", text or "")
    text = re.sub(r"^#+\s.*$", "", text, flags=re.MULTILINE)  # drop sub-headers
    text = re.sub(r"([-*]\s*(\[ \])?|[0-9]+\.)\s*$", "", text, flags=re.MULTILINE)  # empty bullets, checkboxes, list numbers
    return not text.strip()


# --------------------------------------------------------------------------
# validate
# --------------------------------------------------------------------------

def note_save_errors(kind: str, fields: Dict[str, object], before: Optional[Dict[str, object]] = None) -> List[str]:
    """What must be right in a header before an edited note is saved: its type, the required fields,
    the status, the dates. The full check (references, sections, file names) is `validate`.
    What was wrong `before` the edit does not stand in its way: Check lists it."""
    def text_of(key):
        v = fields.get(key, "")
        return ", ".join(v) if isinstance(v, list) else (v if isinstance(v, str) else "")

    out = []
    if text_of("type") != kind:
        out.append(f"'type' must stay {kind}")
    for key in REQUIRED[kind]:
        if not text_of(key).strip():
            out.append(f"'{key}' is missing or empty")
    status = text_of("status")
    if status and status not in STATUS[kind]:
        out.append(f"status {status!r} is not one of {' | '.join(STATUS[kind])}")
    for key in DATE_FIELDS[kind]:
        if text_of(key) and not _valid_date(text_of(key)):
            out.append(f"'{key}' must be a date written YYYY-MM-DD (got {text_of(key)!r})")
    known = note_save_errors(kind, before) if before is not None else []
    return [e for e in out if e not in known]


class Issue:
    __slots__ = ("level", "path", "message")

    def __init__(self, level: str, path: str, message: str):
        self.level, self.path, self.message = level, path, message


def _valid_date(s: str) -> bool:
    if not RE_DATE.match(s):
        return False
    try:
        date.fromisoformat(s)
        return True
    except ValueError:
        return False


# Names sync services give the second copy when a file changed in two places:
# Dropbox "name (Ana's conflicted copy 2026-11-12).md" and "name (Case Conflict).md";
# OneDrive "name-DESKTOP-AB12CD3.md" (the Windows computer name). The " (1)" pattern (OneDrive, and
# also browsers and Finder) is checked everywhere except 2-data_raw, where instruments use it too.
RE_SYNC_CONFLICT = re.compile(r"conflicted copy|\(case conflict\)|-(?:DESKTOP|LAPTOP)-[A-Z0-9]{6,8}(?=\.[^.]*$|$)", re.IGNORECASE)
RE_NUMBERED_COPY = re.compile(r" \(\d+\)(?=\.[^.]*$|$)")


# folders whose files keep the names they came with, "Figure 1 (2).pdf" included
KEPT_AS_RECEIVED = {"2-data_raw", "2-submissions", "3-reviews"}


def sync_conflict_files(root: Path) -> List[Path]:
    """Files a sync service made when the same file changed on two computers."""
    out: List[Path] = []
    for d in list(KIND_DIR.values()) + ["Inventory"]:
        base = root / d
        if base.is_dir():
            # "gel (1).png" is only a copy when gel.png is there too; many programs number their files like this
            out.extend(p for p in base.rglob("*") if p.is_file() and (
                RE_SYNC_CONFLICT.search(p.name) or (RE_NUMBERED_COPY.search(p.name) and not KEPT_AS_RECEIVED.intersection(p.parts)
                                                    and (p.suffix in (".md", ".csv") or p.with_name(RE_NUMBERED_COPY.sub("", p.name)).exists()))))
    if root.is_dir():  # copies of notebook.md at the top of the folder
        out.extend(p for p in root.iterdir() if p.is_file() and p.name.lower().startswith("notebook")
                   and (RE_SYNC_CONFLICT.search(p.name) or RE_NUMBERED_COPY.search(p.name)))
    return sorted(out, key=by_parts)


def sync_conflict_advice(parts) -> str:
    if "Inventory" in parts:
        return "copy of a generated file, made by a sync service: delete it (the index is rebuilt from the notes)"
    if len(parts) == 1:
        return ("copy of notebook.md made by a sync service: records were created on two computers before they synced. "
                "Check for two records with the same ID, then delete this copy")
    return ("copy made by a sync service when the same file changed on two computers: open both, move anything you "
            "need into the original, then delete this copy. If they are two different records that got the same ID, "
            "keep both and ask for one to be renumbered")


def validate_vault(vault: Vault) -> List[Issue]:
    issues: List[Issue] = []
    E = lambda path, msg: issues.append(Issue("ERROR", path, msg))  # noqa: E731
    W = lambda path, msg: issues.append(Issue("WARN", path, msg))  # noqa: E731

    for folder, msg in vault.folder_issues:
        E(vault.rel(folder), msg)
    for folder, msg in vault.folder_advice:
        W(vault.rel(folder), msg)
    for p in sync_conflict_files(vault.root):
        W(vault.rel(p), sync_conflict_advice(Path(vault.rel(p)).parts))
    for problem in notebook_problems(vault.root):
        W(NOTEBOOK_FILE, problem)

    known_keys = {kind: set(template_keys(kind, vault.root)) | {"type"} for kind in KINDS}
    seen_ids: Dict[str, str] = {}
    known = known_initials(vault.root)
    owner = notebook_person(vault.root)[0]

    for note in vault.all_notes():
        rel = vault.rel(note.path)
        kind = note.kind
        for p in note.problems:
            E(rel, p)
        if not note.fields:
            continue

        typ = note.get("type")
        if typ != kind:
            E(rel, f"type is {typ!r}, expected {kind!r}")

        for key in REQUIRED[kind]:
            if not note.get(key).strip():
                E(rel, f"required field '{key}' is missing or empty")
        # an adopted older folder has no protocol or project on record; that is not something to fix
        adopted = kind == "experiment" and _ci_in("adopted", note.get_list("tags"))
        for key in SHOULD[kind]:
            if key in note.fields and not note.get(key).strip() and not (adopted and key in ("project", "protocols")):
                W(rel, f"'{key}' is empty")
        for key in note.fields:
            if key not in known_keys[kind]:
                W(rel, f"unknown header key '{key}' (not in templates/{kind}.md - typo?)")

        nid = note.id
        if nid:
            if not ID_PATTERN[kind].match(nid):
                E(rel, f"{ID_FIELD[kind]} {nid!r} does not match the {kind} ID pattern")
            if nid in seen_ids:
                E(rel, f"duplicate ID {nid} (also in {seen_ids[nid]})")
            else:
                seen_ids[nid] = rel
            if owner and initials_of(nid) and initials_of(nid) != owner:
                W(rel, f"this notebook belongs to {owner}, but {nid} has the initials {initials_of(nid)}. "
                       f"A record of {initials_of(nid)} belongs in that person's notebook")

        status = note.get("status")
        if status and status not in STATUS[kind]:
            E(rel, f"status {status!r} is not one of {' | '.join(STATUS[kind])}")
        for key in DATE_FIELDS[kind]:
            v = note.get(key)
            if v and not _valid_date(v):
                E(rel, f"'{key}' must be YYYY-MM-DD (got {v!r})")

        for key, target_kind in REF_FIELDS[kind].items():
            for ref in note.get_list(key):
                target = vault.by_id.get(ref)
                if target is None and in_another_notebook(ref, known):
                    continue
                # a protocol kept as a plain file is on record as the copy in the experiment's folder
                if target is None and target_kind == "protocol" and protocol_copies(note, ref):
                    continue
                if target is None:
                    W(rel, f"'{key}' refers to {ref}, which does not exist in {KIND_DIR[target_kind]}/")
                elif target.kind != target_kind:
                    W(rel, f"'{key}' refers to {ref}, which is a {target.kind}, not a {target_kind}")

        secs = sections(note.body)
        for name in REQUIRED_SECTIONS[kind]:
            if name not in secs:
                W(rel, f"body is missing the '## {name}' section")

        if kind == "experiment":
            _validate_experiment(vault, note, secs, E, W)
        elif kind == "figure":
            _validate_figure(vault, note, secs, E, W)
        elif kind == "manuscript":
            _validate_manuscript(vault, note, secs, E, W, known)
        elif kind == "sample":
            m = RE_SAMPLE_ID.match(nid) if nid else None
            stype = note.get("sample_type")
            if stype and stype not in SAMPLE_TYPES:
                E(rel, f"sample_type {stype!r} is not one of {', '.join(SAMPLE_TYPES)}")
            elif m and stype and SAMPLE_LETTERS[m.group(2)] != stype:
                E(rel, f"ID letter '{m.group(2)}' means {SAMPLE_LETTERS[m.group(2)]}, but sample_type is {stype!r}")
            if nid and id_in_name(note.path, kind) != nid:
                E(rel, f"filename should start with {nid}")
        elif kind in ("protocol", "project", "paper"):
            if nid and note.path.stem != nid:
                E(rel, f"filename should be {nid}.md")

    return issues


def _validate_experiment(vault: Vault, note: Note, secs: Dict[str, str], E, W) -> None:
    rel = vault.rel(note.path)
    folder = note.folder
    nid = note.id
    if folder is not None:
        m = RE_EXP_FOLDER.match(folder.name)
        folder_id = m.group(1) if m else None
        if folder_id and nid and folder_id != nid:
            E(rel, f"experiment_id {nid} does not match folder {folder.name}")
        check_id = folder_id or nid
        if check_id:
            for sub in NAMED_SUBFOLDERS:
                d = folder / sub
                if not d.is_dir():
                    continue
                for f in sorted(d.iterdir(), key=by_parts):
                    name = f.name
                    if not f.is_file() or name.startswith((".", "~$")) or name.lower() in EXEMPT_FILENAMES:
                        continue
                    if not (name.startswith(check_id + "_") or name.startswith(check_id + ".")):
                        W(vault.rel(f), f"filename should start with {check_id}_ (see CONVENTIONS.md section 3)")
    if note.get("status") == "complete":
        if not note.get("date_completed"):
            W(rel, "status is complete but date_completed is empty")
        for name in ("Results", "Interpretation"):
            if name in secs and section_is_empty(secs[name]):
                W(rel, f"status is complete but the '## {name}' section is empty")


def panel_rows(section: str) -> List[List[str]]:
    """The rows of the table under '## Panels', as lists of cells, without the heading row and the rule."""
    rows = []
    for line in RE_HTML_COMMENT.sub("", section).splitlines():
        line = line.strip()
        if not line.startswith("|"):
            continue
        cells = [c.strip().replace("\x00", "|") for c in line.replace("\\|", "\x00").strip("|").split("|")]
        if all(re.fullmatch(r":?-+:?", c) for c in cells if c) and any(cells):
            continue
        rows.append(cells)
    return rows[1:]


def panel_files(cell: str) -> List[Tuple[str, str]]:
    """The files a File cell names, as [(subfolder, file name)]. A cell can name several, separated by commas
    or semicolons; a bare name is in 2-panels/; a path can be written with either slash."""
    out = []
    for item in re.split(r"[,;]", cell):
        parts = [x for x in item.strip().strip("`").strip().replace("\\", "/").split("/") if x]
        if parts:
            out.append((next((x for x in parts[:-1] if x in FIGURE_SUBFOLDERS), "2-panels"), parts[-1]))
    return out


def missing_panel_files(folder: Path, cell: str) -> List[str]:
    """'X is not in 2-panels/' for each file a File cell names that is not there. Capital and small letters are
    not told apart, so the answer is the same on every computer."""
    out = []
    for sub, name in panel_files(cell):
        d = folder / sub
        there = {f.name.lower() for f in d.iterdir() if f.is_file()} if d.is_dir() else set()
        if name.lower() not in there:
            out.append(f"{name} is not in {sub}/")
    return out


PANEL_COLUMNS = "Panel, Shows, From, Data, Made with, File"
ID_SHAPE = "an experiment ID is capital initials, a small e, and four digits"


def near_ids(text: str) -> List[str]:
    """Words written like an experiment ID that are not one ('jsre0002', 'JSRE0002', 'JSRe002')."""
    return [x for x in RE_NEAR_EXP_ID.findall(text) if not RE_EXP_ID.match(x)]


def figure_experiments(fig: Note) -> List[str]:
    """Every experiment a figure rests on: its header list, then any other its Panels table names."""
    out = fig.get_list("experiments")
    for cells in panel_rows(sections(fig.body).get("Panels", "")):
        out += [x for x in RE_EXP_ID_IN_TEXT.findall(" ".join(cells)) if x not in out]
    return out


def _validate_figure(vault: Vault, note: Note, secs: Dict[str, str], E, W) -> None:
    rel = vault.rel(note.path)
    folder = note.folder
    nid = note.id
    if folder is None:
        return
    m = RE_FIG_FOLDER.match(folder.name)
    folder_id = m.group(1) if m else None
    if folder_id and nid and folder_id != nid:
        E(rel, f"figure_id {nid} does not match folder {folder.name}")
    check_id = folder_id or nid
    for sub in FIGURE_SUBFOLDERS if check_id else []:
        d = folder / sub
        if not d.is_dir():
            continue
        for f in sorted(d.iterdir(), key=by_parts):
            name = f.name
            if not f.is_file() or name.startswith((".", "~$")) or name.lower() in EXEMPT_FILENAMES:
                continue
            if not (name.startswith(check_id + "_") or name.startswith(check_id + ".")):
                W(vault.rel(f), f"filename should start with {check_id}_ (see CONVENTIONS.md section 3)")
    # the Panels table: every experiment it names is in the header, every file it names is in 2-panels/
    listed = note.get_list("experiments")
    named: List[str] = []
    for cells in panel_rows(secs.get("Panels", "")):
        if not any(cells):
            continue
        panel = cells[0] or "?"
        for x in RE_EXP_ID_IN_TEXT.findall(" ".join(cells)):
            if x not in listed and x not in named:
                named.append(x)
        if len(cells) != 6:
            W(rel, f"panel {panel}: the row has {len(cells)} cells, not 6 ({PANEL_COLUMNS})")
            continue
        for x in near_ids(cells[2]):
            W(rel, f"panel {panel}: {x!r} is not an experiment ID ({ID_SHAPE})")
        for message in missing_panel_files(folder, cells[5]):
            W(rel, f"panel {panel}: {message}")
    for x in named:
        W(rel, f"the Panels table names {x}, which is not in 'experiments' in the header")
    if note.get("status") in ("final", "published"):
        if not note.get("date_final"):
            W(rel, f"status is {note.get('status')} but date_final is empty")
        exports = folder / "4-exports"
        if not (exports.is_dir() and any(f.is_file() and f.name.lower() not in EXEMPT_FILENAMES and not is_litter(f.name)
                                          for f in exports.iterdir())):
            W(rel, f"status is {note.get('status')} but 4-exports/ holds no finished figure")


def figure_label(position: int, supplementary: bool = False) -> str:
    return f"Figure {'S' if supplementary else ''}{position}"


def manuscript_figures(note: Note) -> List[Tuple[str, str]]:
    """[(figure ID, the label its place in the lists gives it)]: figures first, then the supplementary ones."""
    return ([(f, figure_label(i)) for i, f in enumerate(note.get_list("figures"), 1)]
            + [(f, figure_label(i, True)) for i, f in enumerate(note.get_list("supplementary_figures"), 1)])


def _holds_files(folder: Path) -> bool:
    """True when a folder holds at least one file that a person put there (at any depth)."""
    return folder.is_dir() and any(f.name.lower() not in EXEMPT_FILENAMES for f in folder_files(folder))


def _validate_manuscript(vault: Vault, note: Note, secs: Dict[str, str], E, W, known: set) -> None:
    rel = vault.rel(note.path)
    folder = note.folder
    nid = note.id
    if folder is None:
        return
    if nid and folder.name != nid:
        E(rel, f"manuscript_id {nid} does not match folder {folder.name}")
    # the drafts in 1-text/ are named with the manuscript ID; a submission keeps the names the journal got
    text_dir = folder / "1-text"
    for f in sorted(text_dir.iterdir(), key=by_parts) if text_dir.is_dir() else []:
        name = f.name
        if not f.is_file() or name.startswith((".", "~$")) or name.lower() in EXEMPT_FILENAMES:
            continue
        if not (name.startswith(folder.name + "_") or name.startswith(folder.name + ".")):
            W(vault.rel(f), f"filename should start with {folder.name}_ (see CONVENTIONS.md section 3)")
    listed = manuscript_figures(note)
    ids = [f for f, _ in listed]
    for f in sorted({x for x in ids if ids.count(x) > 1}):
        W(rel, f"{f} is listed more than once in 'figures' and 'supplementary_figures'")
    # a figure in this notebook carries a label; it should say the place the figure has here
    others = [m for m in vault.notes["manuscript"] if m is not note]
    for f, label in listed:
        fig = vault.by_id.get(f)
        if fig is None or fig.kind != "figure" or ids.count(f) > 1:
            continue
        elsewhere = any(f in [x for x, _ in manuscript_figures(m)] for m in others)
        # a label somebody wrote by hand ('Graphical abstract') is left alone
        if RE_AUTO_LABEL.match(fig.get("label")) and fig.get("label") != label and not elsewhere:
            W(rel, f"{f} is {label} here, but its label says {fig.get('label')!r} (Number figures sets the labels)")
    # the Claims table: a figure it names is in the lists; an experiment it names has a panel in one of those figures
    for n, cells in enumerate([c for c in panel_rows(secs.get("Claims", "")) if any(c)], 1):
        if len(cells) != 3:
            W(rel, f"claim {n}: the row has {len(cells)} cells, not 3 (Claim, Figure and panel, Experiments)")
            continue
        for x in near_ids(cells[2]):
            W(rel, f"claim {n}: {x!r} is not an experiment ID ({ID_SHAPE})")
        figs = RE_FIG_ID_IN_TEXT.findall(cells[1])
        for f in figs:
            if f not in ids:
                W(rel, f"claim {n} names {f}, which is not in 'figures' or 'supplementary_figures' in the header")
        here = [vault.by_id[f] for f in figs if f in vault.by_id and vault.by_id[f].kind == "figure"]
        if figs and len(here) == len(figs):
            behind = {x for fig in here for x in figure_experiments(fig)}
            for x in RE_EXP_ID_IN_TEXT.findall(cells[2]):
                if x not in behind:
                    W(rel, f"claim {n} cites {x}, but {', '.join(figs)} "
                           f"{'has' if len(figs) == 1 else 'have'} no panel from it")
    status = note.get("status")
    # a paper that was out before it was put on record has no submission here to complete
    before = _ci_in("adopted", note.get_list("tags"))
    if status in ("submitted", "in-revision", "accepted", "published") and not before:
        if not note.get("date_submitted"):
            W(rel, f"status is {status} but date_submitted is empty")
        if not _holds_files(folder / "2-submissions"):
            W(rel, f"status is {status} but 2-submissions/ holds no files")
    if status in ("accepted", "published") and not before and not note.get("date_accepted"):
        W(rel, f"status is {status} but date_accepted is empty")
    if status == "published" and not note.get("doi"):
        W(rel, "status is published but doi is empty")


def print_issues(vault: Vault, issues: List[Issue], strict: bool) -> int:
    by_path: Dict[str, List[Issue]] = {}
    for i in issues:
        by_path.setdefault(i.path, []).append(i)
    for path in sorted(by_path):
        print(path)
        for i in by_path[path]:
            print(f"  {i.level:<5}  {i.message}")
    n_err = sum(1 for i in issues if i.level == "ERROR")
    n_warn = sum(1 for i in issues if i.level == "WARN")
    counts = ", ".join(f"{len(vault.notes[k])} {k}{'s' if len(vault.notes[k]) != 1 else ''}" for k in KINDS)
    print(f"Checked {counts}: {n_err} error{'s' if n_err != 1 else ''}, "
          f"{n_warn} warning{'s' if n_warn != 1 else ''}"
          + (" (strict: warnings count as errors)" if strict and n_warn else ""))
    return 1 if n_err or (strict and n_warn) else 0


# --------------------------------------------------------------------------
# index
# --------------------------------------------------------------------------

INDEX_COLUMNS = {
    "experiments": ["experiment_id", "title", "researcher", "project", "experiment_type", "protocols",
                    "samples", "notebook_reference", "date_started", "date_completed", "status", "tags", "folder"],
    "samples": ["sample_id", "sample_type", "title", "source", "storage_location", "date_created", "status",
                "used_in_experiments"],
    "protocols": ["protocol_id", "title", "version", "status", "used_in_experiments"],
    "projects": ["project_id", "title", "lead", "status", "date_started", "experiments"],
    "figures": ["figure_id", "title", "label", "researcher", "project", "experiments", "target", "tools",
                "date_started", "date_final", "status", "tags", "folder"],
    "manuscripts": ["manuscript_id", "title", "lead_author", "authors", "project", "journal", "figures",
                    "supplementary_figures", "status", "date_started", "date_submitted", "date_accepted", "doi", "tags",
                    "folder"],
    "papers": ["paper_id", "title", "authors", "journal", "year", "doi", "pmid",
               "pmcid", "file", "date_added", "tags"],
}


def _join(items: List[str]) -> str:
    return ";".join(items)


def build_index(vault: Vault) -> Dict[str, List[Dict[str, str]]]:
    exps = sorted((n for n in vault.notes["experiment"] if n.id), key=lambda n: n.id)
    used_by: Dict[str, List[str]] = {}
    for e in exps:
        for key in ("protocols", "samples", "project"):
            for ref in e.get_list(key):
                used_by.setdefault(ref, []).append(e.id)

    rows: Dict[str, List[Dict[str, str]]] = {k: [] for k in INDEX_COLUMNS}
    for e in exps:
        rows["experiments"].append({
            "experiment_id": e.id, "title": e.get("title"), "researcher": e.get("researcher"),
            "project": _join(e.get_list("project")), "experiment_type": _join(e.get_list("experiment_type")),
            "protocols": _join(e.get_list("protocols")), "samples": _join(e.get_list("samples")),
            "notebook_reference": e.get("notebook_reference"), "date_started": e.get("date_started"),
            "date_completed": e.get("date_completed"), "status": e.get("status"),
            "tags": _join(e.get_list("tags")),
            "folder": vault.rel(e.folder) if e.folder else vault.rel(e.path.parent),
        })
    for s in sorted((n for n in vault.notes["sample"] if n.id), key=lambda n: n.id):
        rows["samples"].append({
            "sample_id": s.id, "sample_type": s.get("sample_type"), "title": s.get("title"),
            "source": s.get("source"), "storage_location": s.get("storage_location"),
            "date_created": s.get("date_created"), "status": s.get("status"),
            "used_in_experiments": _join(used_by.get(s.id, [])),
        })
    for p in sorted((n for n in vault.notes["protocol"] if n.id), key=lambda n: n.id):
        rows["protocols"].append({
            "protocol_id": p.id, "title": p.get("title"), "version": p.get("version"),
            "status": p.get("status"), "used_in_experiments": _join(used_by.get(p.id, [])),
        })
    for p in sorted((n for n in vault.notes["project"] if n.id), key=lambda n: n.id):
        rows["projects"].append({
            "project_id": p.id, "title": p.get("title"), "lead": p.get("lead"), "status": p.get("status"),
            "date_started": p.get("date_started"), "experiments": _join(used_by.get(p.id, [])),
        })
    for f in sorted((n for n in vault.notes["figure"] if n.id), key=lambda n: n.id):
        rows["figures"].append({
            "figure_id": f.id, "title": f.get("title"), "label": f.get("label"), "researcher": f.get("researcher"),
            "project": _join(f.get_list("project")), "experiments": _join(f.get_list("experiments")),
            "target": f.get("target"), "tools": _join(f.get_list("tools")), "date_started": f.get("date_started"),
            "date_final": f.get("date_final"), "status": f.get("status"), "tags": _join(f.get_list("tags")),
            "folder": vault.rel(f.folder) if f.folder else vault.rel(f.path.parent),
        })
    for m in sorted((n for n in vault.notes["manuscript"] if n.id), key=lambda n: n.id):
        rows["manuscripts"].append({
            "manuscript_id": m.id, "title": m.get("title"), "lead_author": m.get("lead_author"),
            "authors": _join(m.get_list("authors")), "project": _join(m.get_list("project")), "journal": m.get("journal"),
            "figures": _join(m.get_list("figures")), "supplementary_figures": _join(m.get_list("supplementary_figures")),
            "status": m.get("status"), "date_started": m.get("date_started"), "date_submitted": m.get("date_submitted"),
            "date_accepted": m.get("date_accepted"), "doi": m.get("doi"), "tags": _join(m.get_list("tags")),
            "folder": vault.rel(m.folder) if m.folder else vault.rel(m.path.parent),
        })
    for p in sorted((n for n in vault.notes["paper"] if n.id), key=lambda n: n.id):
        rows["papers"].append(dict({k: p.get(k) for k in INDEX_COLUMNS["papers"]}, paper_id=p.id,
                                   authors=_join(p.get_list("authors")), tags=_join(p.get_list("tags"))))
    return rows


CONTENTS_FILE = "Contents.html"
CONTENTS_STYLE = """
  :root { color-scheme: light dark }
  body { font: 15px/1.5 system-ui, sans-serif; max-width: 1200px; margin: 32px auto; padding: 0 20px }
  h1 { font-size: 26px; margin: 0 0 4px } h2 { font-size: 18px; margin: 32px 0 6px }
  p { margin: 0 0 12px } .soft { opacity: .7 }
  .wide { overflow-x: auto } table { border-collapse: collapse; width: 100% }
  th, td { text-align: left; vertical-align: top; padding: 6px 14px 6px 0; border-bottom: 1px solid rgba(128, 128, 128, .3) }
  th { font-weight: 600; font-size: 13px } td.n { white-space: nowrap }
"""


def _link(path: str) -> str:
    """A path in the notebook as a link that works from the top of it."""
    return "/".join(quote(part, safe="!'()*-._~") for part in path.split("/"))


def first_words(text: str, limit: int = 180) -> str:
    """The first paragraph of a section, in one line: what the list of contents says an experiment showed."""
    for block in re.split(r"\n[ \t]*\n", RE_HTML_COMMENT.sub("", text or "")):
        lines = [x for x in block.split("\n") if x.strip(" \t") and not re.match(r"[ \t]*(\||#|!\[|```|[-*] \[[ xX]?\])", x)]
        words = re.sub(r"\*\*|`", "", re.sub(r"^([-*]|[0-9]+\.)[ \t]+", "", " ".join(re.split(r"[ \t\n]+", "\n".join(lines).strip(" \t\n")))))
        if not words or words.startswith("Not written"):
            continue
        if len(words) > limit:
            cut = words[:limit]
            words = (cut[:cut.rfind(" ")] if " " in cut else cut).rstrip(".,;:") + "\u2026"
        return words
    return ""


# The tables of a contents page and their columns, in order. The lab-wide page reads them back from each notebook's own.
CONTENTS_TABLES = {
    "Experiments": ["ID", "Title", "What it showed", "Project", "Started", "Status"],
    "Projects": ["ID", "Title", "Lead", "Status"],
    "Figures": ["ID", "Title", "Label", "Experiments", "Status"],
    "Manuscripts": ["ID", "Title", "Journal", "Status"],
    "Protocols": ["ID", "Title", "Version", "Status"],
    "Samples": ["ID", "Title", "Type", "Where it is", "Status"],
    "Papers": ["ID", "Title", "Journal", "Year"],
}


def _contents_table(title: str, heads: List[str], rows: List[str]) -> List[str]:
    return [f"<h2>{title} <span class=\"soft\">{len(rows)}</span></h2>", '<div class="wide"><table>',
            "<tr>" + "".join(f"<th>{h}</th>" for h in heads) + "</tr>", *rows, "</table></div>"] if rows else []


def _contents_page(title: str, intro: str, body: List[str], outro: str, head: Iterable[str] = ()) -> str:
    return "\n".join(["<!doctype html>", '<html lang="en">', "<head>", '<meta charset="utf-8">',
                      '<meta name="viewport" content="width=device-width, initial-scale=1">', *head, f"<title>{esc(title)}</title>",
                      f"<style>{CONTENTS_STYLE}</style>", "</head>", "<body>", f"<h1>{esc(title)}</h1>", f"<p>{intro}</p>", *body,
                      f'<p class="soft" style="margin-top:32px">{outro}</p>', "</body>", "</html>", ""])


def contents_html(vault: Vault) -> str:
    """Contents.html: every record with links to its folder and its note. It needs no program but a browser."""
    def by_id(kind):
        return sorted((n for n in vault.notes[kind] if n.id), key=lambda n: n.id)

    def cell(text, cls=""):
        return f"<td{cls}>{text}</td>"

    def a(path, text):
        return f'<a href="{esc(_link(path))}">{esc(text)}</a>'

    def shown(e):
        secs = sections(e.body)
        return next((w for w in (first_words(secs.get(k, "")) for k in ("Interpretation", "Results", "Decision")) if w), "")

    n_ = ' class="n"'

    def row(n, fields, title_link=True):
        rel = vault.rel(n.path)
        cells = [cell(a(vault.rel(n.folder) if n.folder else rel, n.id), n_), cell(a(rel, n.get("title")) if title_link else esc(n.get("title")))]
        return "<tr>" + "".join(cells + [cell(esc(v), c) for v, c in fields]) + "</tr>"

    owner = notebook_person(vault.root)[1]
    title = f"{owner}'s notebook" if owner else "Lab notebook"
    rows = {
        "Experiments": [row(e, [(shown(e), ""), (e.get("project"), ""), (e.get("date_started"), n_), (e.get("status"), n_)])
                        for e in reversed(by_id("experiment"))],
        "Projects": [row(p, [(p.get("lead"), ""), (p.get("status"), n_)], False) for p in by_id("project")],
        "Figures": [row(f, [(f.get("label"), n_), (f.get("experiments"), ""), (f.get("status"), n_)]) for f in by_id("figure")],
        "Manuscripts": [row(m, [(m.get("journal"), ""), (m.get("status"), n_)]) for m in by_id("manuscript")],
        "Protocols": [row(p, [(p.get("version"), n_), (p.get("status"), n_)], False) for p in by_id("protocol")],
        "Samples": [row(s, [(s.get("sample_type"), n_), (s.get("storage_location"), ""), (s.get("status"), n_)], False) for s in by_id("sample")],
        "Papers": [row(p, [(p.get("journal"), ""), (p.get("year"), n_)], False) for p in by_id("paper")],
    }
    return _contents_page(
        title, 'An ID opens the folder or file. A title opens the note. <a href="notebook.md">notebook.md</a> explains the folders.',
        [line for name, heads in CONTENTS_TABLES.items() for line in _contents_table(name, heads, rows[name])],
        "This list is made from the notes each time a record is saved. The folders are the record: if something is missing here, look there.")


# ---- the contents page of a folder that holds several people's notebooks ----

LAB_MARK = '<meta name="generator" content="AI_ELN, a folder of notebooks">'
_CELL = r'<td(?: class="n")?>(?:<a href="(?!/)[^"<>:]+">[^<>]*</a>|[^<>]*)</td>'
RE_CONTENTS_ROW = re.compile(f"<tr>(?:{_CELL})+</tr>")
RE_CONTENTS_CELL = re.compile(r'<td( class="n")?>(?:<a href="([^"]+)">)?([^<>]*)')
RE_CONTENTS_HEAD = re.compile(r'<h2>([A-Za-z]+) <span class="soft">([0-9]+)</span></h2>')


def read_contents(text: str) -> Optional[Dict[str, List[List[Tuple[str, str, str]]]]]:
    """The rows of a notebook's Contents.html, as {table: [[(class, link, text), ...], ...]} with the text as it is
    written there; None when it is not exactly what contents_html() writes (cut short, edited, another version)."""
    lines = text.split("\n")
    if "</html>" not in lines:
        return None
    out: Dict[str, List[List[Tuple[str, str, str]]]] = {}
    for i, line in enumerate(lines):
        m = RE_CONTENTS_HEAD.fullmatch(line)
        if not m:
            if line.startswith("<h2"):
                return None
            continue
        name, end = m.group(1), i + 3 + int(m.group(2))
        heads = CONTENTS_TABLES.get(name)
        if not heads or end >= len(lines) or lines[end] != "</table></div>" or lines[i + 2] != "<tr>" + "".join(f"<th>{h}</th>" for h in heads) + "</tr>":
            return None
        out[name] = []
        for x in lines[i + 3:end]:
            cells = RE_CONTENTS_CELL.findall(x) if RE_CONTENTS_ROW.fullmatch(x) else []
            if len(cells) != len(heads):
                return None
            out[name].append(cells)
    return out


def lab_contents(root: Path) -> List[dict]:
    """The notebooks in a folder and what each holds. Read from their own Contents.html, which is one file per
    person; a notebook that has none, or one that cannot be read, is read note by note."""
    out = []
    for name in notebooks_inside(root):
        folder = root / name
        try:
            rows = read_contents((folder / CONTENTS_FILE).read_text(encoding="utf-8"))
        except (OSError, UnicodeDecodeError):
            rows = None
        listed = rows is not None
        out.append({"folder": name, "owner": notebook_person(folder)[1] or name, "listed": listed,
                    "rows": rows if listed else read_contents(contents_html(load_vault(folder))) or {}})
    return out


def lab_contents_html(books: List[dict]) -> str:
    """Contents.html for a folder of notebooks: everyone's records, each with the person whose notebook it is in."""
    def td(cls, text):
        return f"<td{cls}>{text}</td>"

    def person(b):
        return f'<a href="{esc(_link(b["folder"]))}/{CONTENTS_FILE if b["listed"] else ""}">{esc(b["owner"])}</a>'

    def moved(b, cell):
        cls, link, text = cell
        return td(cls, f'<a href="{esc(_link(b["folder"]))}/{link}">{text}</a>' if link else text)

    started = CONTENTS_TABLES["Experiments"].index("Started")
    n_ = ' class="n"'
    body = _contents_table("Notebooks", ["Name", "Folder", "Experiments", "Latest"], [
        "<tr>" + td(n_, person(b)) + td("", esc(b["folder"])) + td(n_, str(len(b["rows"].get("Experiments", []))))
        + td(n_, max([r[started][2] for r in b["rows"].get("Experiments", [])], default="")) + "</tr>" for b in books])
    for name, heads in CONTENTS_TABLES.items():
        rows = [(r, b) for b in books for r in b["rows"].get(name, [])]
        # experiments with the newest first, the rest by ID
        rows.sort(key=(lambda x: x[0][started][2]) if name == "Experiments" else (lambda x: x[0][0][2]), reverse=name == "Experiments")
        body += _contents_table(name, heads[:2] + ["Notebook"] + heads[2:], [
            "<tr>" + "".join([moved(b, c) for c in r[:2]] + [td(n_, person(b))] + [moved(b, c) for c in r[2:]]) + "</tr>" for r, b in rows])
    return _contents_page("Lab notebooks", "A name opens that person's own list. An ID opens the folder or file. A title opens the note.", body,
                          "This list is put together from the Contents.html of each notebook in this folder. The folders are the record: "
                          "if something is missing here, look there.", [LAB_MARK])


def write_lab_contents(root: Path, create: bool = False) -> Optional[bool]:
    """Bring the lab-wide Contents.html of a folder of notebooks up to date. True: written; False: it was up to date;
    None: there is none (and `create` was not asked for), or the file with that name is somebody else's."""
    path = Path(root) / CONTENTS_FILE
    old = path.read_text(encoding="utf-8", errors="replace") if path.is_file() else None
    if (old is None and not create) or (old is not None and LAB_MARK not in old) or not holds_notebooks(root):
        return None
    new = lab_contents_html(lab_contents(Path(root)))
    if new == old:
        return False
    write_text_lf(path, new)
    return True


def write_index(vault: Vault, quiet: bool = False) -> None:
    """Regenerate Contents.html and Inventory/*.csv. A file is only rewritten when its content changes, so a synced
    folder does not see four modified files every time someone creates a record."""
    require_folder(vault.root)
    inv = vault.root / "Inventory"
    inv.mkdir(parents=True, exist_ok=True)
    rows = build_index(vault)
    files = []
    for name, cols in INDEX_COLUMNS.items():
        path = inv / f"{name}.csv"
        if not rows[name] and not path.exists():
            continue  # no empty table for a kind of record this notebook does not have
        buf = io.StringIO()
        w = csv.DictWriter(buf, fieldnames=cols, lineterminator="\n")
        w.writeheader()
        for r in rows[name]:
            w.writerow(r)
        files.append((path, len(rows[name]), buf.getvalue()))
    contents, total = vault.root / CONTENTS_FILE, sum(len(x) for x in rows.values())
    if total or contents.exists():
        files.append((contents, total, contents_html(vault)))
    for path, count, new in files:
        try:
            old = path.read_text(encoding="utf-8")
        except (OSError, UnicodeDecodeError):
            old = None
        label = f"{vault.rel(path)} ({count} row{'s' if count != 1 else ''})"
        if old == new:
            if not quiet:
                print(f"Up to date {label}")
            continue
        write_text_lf(path, new)
        if not quiet:
            print(f"Wrote {label}")
    try:  # the list of everyone's records, where the folder above has one; a save never fails because of it
        write_lab_contents(vault.root.parent)
    except (OSError, ElnError):
        pass


# --------------------------------------------------------------------------
# new
# --------------------------------------------------------------------------

def slugify(text: str, max_len: int = 60) -> str:
    """'SNRPB chromatin retention: KCl' -> 'SNRPB-chromatin-retention-KCl'. Case kept; cut on a word boundary."""
    # accents are dropped, not the letter: "Résumé" -> "Resume"
    text = "".join(c for c in unicodedata.normalize("NFKD", text) if not unicodedata.category(c).startswith("M"))
    slug = re.sub(r"[^A-Za-z0-9]+", "-", text).strip("-")
    if len(slug) > max_len:
        cut = slug[:max_len + 1]
        slug = cut[:cut.rfind("-")] if "-" in cut else slug[:max_len]
    return slug.strip("-")


def next_number(existing: Iterable[str], pattern: re.Pattern, initials: str, letter: str = "e") -> int:
    highest = 0
    for candidate in existing:
        m = pattern.match(candidate)
        if m and m.group(1) == initials and (letter == "e" or m.group(2) == letter):
            highest = max(highest, int(m.group(m.lastindex)))
    return highest + 1


# --------------------------------------------------------------------------
# notebook.md: one small note at the top of a notebook folder
# --------------------------------------------------------------------------

NOTEBOOK_FILE = "notebook.md"
NOTEBOOK_BODY = """
# Lab notebook

This folder is the whole notebook, and every file in it opens in an ordinary
program. `Contents.html` lists what is here, with links.

| Folder | What is in it |
|---|---|
| `Experiments/` | one folder for each experiment |
| `Samples/` | one note for each plasmid, antibody, cell line and so on |
| `Protocols/` | the current version of each protocol |
| `Projects/` | what each project asks and what it has shown |
| `Figures/` | figures for papers, grants and talks |
| `Manuscripts/` | the text, submissions and reviews of each paper |
| `Papers/` | published papers |
| `Inventory/` | the lists in `Contents.html` as tables for Excel |

## Inside an experiment

- `1-notes/`: the note is named with the ID, such as `JSRe0001.md`. A file with
  `_P_` in its name is the protocol that was followed, in the version of that date.
- `2-data_raw/`: files as the instrument wrote them. Do not rename or change them.
- `3-code/`: scripts.
- `4-data_processed/`: tables and images made from the raw data.
- `5-figures/`: figures. A file with `_R_` in its name shows the result.

A completed experiment also has a copy of the note for printing (`_snapshot_`)
and a list of file checksums that shows later changes (`_MANIFEST.sha256`).

## IDs

`JSRe0001` is the owner's initials, a letter for the kind of record, and a
number: e experiment, f figure, p plasmid, i oligo, a antibody, c cell line,
m mouse line, t peptide, r protein, s slide, g gel. An ID written in a note
refers to that record. Numbers are not used twice.

## Adding a record by hand

Copy the folder or note of an earlier record. Put the next number in its name,
in the name of the note inside, and in the `_id` line at the top of the note.
Then replace the text. Dates are written YYYY-MM-DD. The status of an experiment
is active, complete, paused or abandoned.

https://shechterlab.github.io/AI_ELN/app/ does this for you in Chrome or Edge,
and opens this folder at any time.

`last_ids`, at the top, holds the last number given out for each kind of record.
Do not lower it.
"""


def notebook_text(owner: str = "", initials: str = "", last_ids: Iterable[str] = ()) -> str:
    lines = ["type: notebook", f"owner: {quote_if_needed(owner)}", f"initials: {initials}", f"last_ids: {format_value(list(last_ids))}"]
    return "---\n" + "\n".join(line.rstrip() for line in lines) + "\n---\n" + NOTEBOOK_BODY.replace("JSR", initials or "JSR")


def read_notebook(root: Path) -> Dict[str, object]:
    """The header of notebook.md, or {} when there is none."""
    try:
        return parse_front_matter((Path(root) / NOTEBOOK_FILE).read_text(encoding="utf-8"))[0]
    except (OSError, UnicodeDecodeError):
        return {}


def notebook_problems(root: Path) -> List[str]:
    """What is wrong with notebook.md, in words for Check. [] when it is fine or not there."""
    path = Path(root) / NOTEBOOK_FILE
    if not path.is_file():
        return []
    try:
        fields, _, problems = parse_front_matter(path.read_text(encoding="utf-8"))
    except (OSError, UnicodeDecodeError):
        return ["the file cannot be read as UTF-8 text; the last IDs are not being remembered"]
    out = [f"{p}; until the header is fixed the last IDs are not being remembered" for p in problems]
    ini = fields.get("initials", "")
    if ini and not (isinstance(ini, str) and RE_INITIALS.match(ini.upper())):
        out.append(f"initials {ini!r} are not 2 to 4 letters; they are ignored")
    if "last_ids" in fields and not isinstance(fields["last_ids"], list) and fields["last_ids"] != "":
        out.append("last_ids must be a list such as [JSRe0012, JSRp0004]; it is ignored")
    return out


def notebook_person(root: Path) -> Tuple[str, str]:
    """(initials, owner) named in notebook.md; ('', '') when it names nobody."""
    known = read_notebook(root)
    ini = known.get("initials")
    if not (isinstance(ini, str) and RE_INITIALS.match(ini.upper())):
        return "", ""
    owner = known.get("owner")
    return ini.upper(), owner if isinstance(owner, str) else ""


def _last_ids(root: Path) -> List[str]:
    value = read_notebook(root).get("last_ids", [])
    return [str(x) for x in value] if isinstance(value, list) else []


def highest_ids(ids: Iterable[str]) -> List[str]:
    """One ID per kind of record, the highest: [JSRe0002, JSRe0010, JSRp0001] -> [JSRe0010, JSRp0001]."""
    best: Dict[str, int] = {}
    other: List[str] = []
    for x in ids:
        if initials_of(x):
            best[x[:-4]] = max(best.get(x[:-4], 0), int(x[-4:]))
        elif x not in other:
            other.append(x)  # something a person wrote there; kept as it is
    return sorted([f"{prefix}{number:04d}" for prefix, number in best.items()] + other)


def ids_in_folders(root: Path) -> List[str]:
    """The experiment, figure and sample IDs that the folder and file names show."""
    return [i for kind in ("experiment", "figure", "sample") for i in _existing_ids(root, kind) if initials_of(i)]


def last_issued(root: Path, initials: str, letter: str) -> int:
    """The highest number notebook.md remembers for these initials and this kind of record."""
    numbers = [int(m.group(1)) for known in _last_ids(root)
               for m in [re.match(rf"^{re.escape(initials)}{letter}(\d{{4}})$", known)] if m]
    return max(numbers, default=0)


def _update_notebook(root: Path, values: Dict[str, object]) -> None:
    path = Path(root) / NOTEBOOK_FILE
    if not path.exists():
        # a new (or deleted and re-made) notebook.md starts from the IDs the folders already show
        current = {"owner": "", "initials": "", "last_ids": []}
        current.update(values)
        current["last_ids"] = highest_ids(ids_in_folders(root) + list(current["last_ids"]))
        write_text_lf(path, notebook_text(str(current["owner"]), str(current["initials"]), current["last_ids"]))
        return
    try:
        if parse_front_matter(path.read_text(encoding="utf-8"))[2]:
            return  # a header with a problem is left exactly as it is; Check says what is wrong
    except (OSError, UnicodeDecodeError):
        return
    try:
        for key, value in values.items():
            set_header_field(path, key, value)
    except (ElnError, OSError, UnicodeDecodeError):
        pass  # a notebook.md someone broke must not stop a record from being made


def record_id(root: Path, new_id: str) -> None:
    """Remember an ID that was just given out, in notebook.md."""
    ids = highest_ids(_last_ids(root) + [new_id])
    if ids != _last_ids(root) or not (Path(root) / NOTEBOOK_FILE).exists():
        _update_notebook(root, {"last_ids": ids})


def set_notebook_owner(root: Path, owner: str, initials: str) -> None:
    """Write whose notebook this is, where notebook.md does not say yet."""
    known = read_notebook(root)
    values = {}
    if owner and not known.get("owner"):
        values["owner"] = one_line(owner).strip()
    if initials and not known.get("initials"):
        values["initials"] = initials
    if values or not (Path(root) / NOTEBOOK_FILE).exists():
        _update_notebook(root, values)


SHORT_INITIALS = ("Two-letter initials are more likely to be the same as someone else's. "
                  "Three letters (first, middle, last name) are recommended.")


LOCK_DIR = ".eln-lock"


class notebook_lock:
    """Held while an ID is chosen and its record is written, so two programs working in the same notebook
    (two windows, a person and an AI tool) cannot give out the same ID. It is an empty folder, made and
    removed within a moment; the JavaScript tools use the same one. One left behind by a crash is taken
    over after a minute."""

    def __init__(self, root: Path, wait: float = 20.0):
        self.path, self.wait, self.held = Path(root) / LOCK_DIR, wait, False

    def _age(self) -> float:
        """Seconds since the lock was made, by the clock of the disk it is on: a file made now is compared with
        it, because a network drive's clock and this computer's can differ by more than a minute."""
        probe = self.path.with_name(f".eln-probe-{os.getpid()}.tmp")
        try:
            probe.write_bytes(b"")
            return probe.stat().st_mtime - self.path.stat().st_mtime
        finally:
            try:
                probe.unlink()
            except OSError:
                pass

    def __enter__(self):
        started = time.time()
        checked = refused = 0.0
        while True:
            try:
                os.mkdir(self.path)
                self.held = True
                return self
            except FileExistsError:
                if time.time() - checked > 2:  # looking at its age writes a file, so not on every turn
                    checked = time.time()
                    try:
                        if self._age() > 60:
                            os.rmdir(self.path)
                            continue
                    except OSError:
                        pass
                if time.time() - started > self.wait:
                    raise ElnError(f"another program is creating a record in this notebook ({self.path} is there). "
                                   "Try again in a moment. If nothing else is running, delete that folder.")
                time.sleep(0.03)
            except PermissionError:
                # Windows says this for a moment while another program removes the lock; a folder that is
                # read-only says it for ever, and then the creation itself reports it
                refused = refused or time.time()
                if time.time() - refused > 1:
                    return self
                time.sleep(0.03)
            except OSError:
                return self  # a folder that cannot be written to: the creation itself will say so

    def __exit__(self, *exc):
        if self.held:
            try:
                os.rmdir(self.path)
            except OSError:
                pass
        return False


def initials_of(record_id: str) -> str:
    """'JSRe0002' -> 'JSR'; '' for anything that is not an experiment, sample, or figure ID."""
    m = RE_EXP_ID.match(record_id or "") or RE_SAMPLE_ID.match(record_id or "") or RE_FIG_ID.match(record_id or "")
    return m.group(1) if m else ""


def known_initials(root: Path) -> set:
    """The initials whose records belong in this notebook: the owner's, when notebook.md names one;
    otherwise those on the records it holds."""
    out = set()
    owner = read_notebook(root).get("initials")
    if isinstance(owner, str) and RE_INITIALS.match(owner):
        return {owner}
    out.update(initials_of(i) for i in ids_in_folders(root))
    return out


def claim_notebook(root: Path, initials: str, researcher: str) -> None:
    """The first record made in a notebook that names no owner makes its maker the owner."""
    if not notebook_person(root)[0] and RE_INITIALS.match(initials or ""):
        set_notebook_owner(root, researcher or initials, initials)


def default_name(root: Path, config: Dict[str, str]) -> str:
    """The name to put on a record when none is given: the notebook's owner, then $AI_ELN_RESEARCHER, then the
    saved settings. The same order as resolve_person."""
    return notebook_person(root)[1] or (os.environ.get("AI_ELN_RESEARCHER") or config.get("researcher") or "").strip()


def in_another_notebook(ref: str, known: set) -> bool:
    """An experiment or sample ID with initials this notebook has no records for points into someone
    else's notebook. It cannot be checked from here, so it is not reported as missing."""
    ini = initials_of(ref)
    return bool(ini) and ini not in known


def next_experiment_id(root: Path, initials: str) -> str:
    seen: List[str] = []
    for folder, folder_id in record_folders(root, "experiment"):
        if folder_id:
            seen.append(folder_id)
        for note_path in (folder / "1-notes").glob("*.md") if (folder / "1-notes").is_dir() else []:
            fields, _, _ = parse_front_matter(note_path.read_text(encoding="utf-8", errors="replace"))
            v = fields.get("experiment_id")
            if isinstance(v, str):
                seen.append(v)
    return f"{initials}e{max(next_number(seen, RE_EXP_ID, initials), last_issued(root, initials, 'e') + 1):04d}"


def next_figure_id(root: Path, initials: str) -> str:
    seen = _existing_ids(root, "figure")
    return f"{initials}f{max(next_number(seen, RE_FIG_ID, initials), last_issued(root, initials, 'f') + 1):04d}"


def next_sample_id(root: Path, initials: str, letter: str) -> str:
    seen: List[str] = []
    for p in note_files(root, "sample"):
        seen.append(id_in_name(p, "sample"))
        fields, _, _ = parse_front_matter(p.read_text(encoding="utf-8", errors="replace"))
        v = fields.get("sample_id")
        if isinstance(v, str):
            seen.append(v)
    number = max(next_number(seen, RE_SAMPLE_ID, initials, letter), last_issued(root, initials, letter) + 1)
    return f"{initials}{letter}{number:04d}"


def looks_like_notebook(folder: Path) -> bool:
    """A notebook has a notebook.md, or (an older one) an Experiments folder. Folders called Protocols, Projects,
    Samples, Figures or Manuscripts say nothing: a lab share often has folders with those names."""
    return (folder / NOTEBOOK_FILE).is_file() or (folder / "Experiments").is_dir()


def notebooks_inside(folder: Path) -> List[str]:
    """The names of the folders directly inside `folder` that are notebooks."""
    return sorted(p.name for p in folder.iterdir() if p.is_dir() and not p.name.startswith(".") and looks_like_notebook(p))


def holds_notebooks(root: Path, inside: Optional[List[str]] = None) -> bool:
    """True when this folder is not a notebook itself but holds notebooks: a shared folder with one folder per person.
    A folder whose own folders have a notebook.md is one, whatever else it holds."""
    if (root / NOTEBOOK_FILE).is_file():
        return False
    inside = notebooks_inside(root) if inside is None else inside
    return any((root / n / NOTEBOOK_FILE).is_file() for n in inside) or bool(inside and not looks_like_notebook(root))


def _holds_anything(folder: Path) -> bool:
    return any(not p.name.startswith(".") and not is_litter(p.name) for p in folder.iterdir())


def require_folder(root: Path, start: bool = False) -> None:
    """A mistyped path, or a drive or synced folder that is not there, must not quietly start a second notebook.
    Neither must the folder that holds several people's notebooks, nor an ordinary folder of other work:
    only `start` (init, or the page's set-up) makes a notebook in a folder that already holds something."""
    root = Path(root)
    if not root.is_dir():
        raise ElnError(f"there is no folder at {root}. Check the path: is the drive or the synced folder available?")
    inside = notebooks_inside(root)
    if holds_notebooks(root, inside):
        raise ElnError(f"{root} is not a notebook. It holds {len(inside)} notebook{'s' if len(inside) != 1 else ''} "
                       f"({', '.join(inside[:8])}{', ...' if len(inside) > 8 else ''}). "
                       f"Name one of them as the notebook folder (--root \"{root / 'NAME'}\"), "
                       f"or start another next to them with init --root.")
    if not start and not looks_like_notebook(root) and _holds_anything(root):
        raise ElnError(f"{root} is not a notebook folder: it has no notebook.md and no Experiments folder. "
                       f"To start a notebook there: python3 scripts/eln.py init --root \"{root}\"")


def ensure_vault_dirs(root: Path, start: bool = False) -> None:
    require_folder(root, start)
    for d in list(KIND_DIR.values()) + ["Inventory"]:
        (root / d).mkdir(parents=True, exist_ok=True)


def _wizard_experiment(args, root: Path) -> None:
    """Fill in args by asking plain questions. Enter skips anything optional."""
    print("New experiment. Only the title is required; press Enter to skip the rest.\n")
    while not (args.title or "").strip():
        args.title = _prompt("  Title (what are you doing?)")
    args.project = args.project or _prompt("  Project ID" + _hint(_existing_ids(root, "project")))
    args.exp_type = args.exp_type or _prompt("  Experiment type (e.g. WesternBlot, IF, qPCR)")
    args.protocol = args.protocol or _prompt("  Protocol ID" + _hint(_existing_ids(root, "protocol")))
    args.samples = args.samples or _prompt("  Sample IDs, comma-separated" + _hint(_existing_ids(root, "sample")))
    args.notebook = args.notebook or _prompt("  Physical notebook page (e.g. NB02-153)")
    if not args.tags and _prompt_yes("  Flag this for the next lab meeting?"):
        args.tags = MEETING_TAG
    print()


WINDOWS_RESERVED = {"con", "prn", "aux", "nul"} | {f"com{i}" for i in range(1, 10)} | {f"lpt{i}" for i in range(1, 10)}
MAX_NAME = 80
MAX_TITLE = 500


def check_new_name(folder: Path, name: str, what: str, folders: bool = False) -> None:
    """Refuse a protocol, project, or manuscript name that cannot live on every computer the folder syncs to.
    With `folders`, the records in `folder` are folders (manuscripts), not .md files."""
    if len(name) > MAX_NAME:
        raise ElnError(f"{what} is too long: {MAX_NAME} characters at most")
    if name.lower() in WINDOWS_RESERVED:
        raise ElnError(f"{name} cannot be a file name on Windows; choose another {what}")
    if folder.is_dir():
        taken = [p.name for p in folder.iterdir() if p.is_dir()] if folders else [p.stem for p in folder.glob("*.md")]
        for existing in sorted(taken):
            if existing.lower() == name.lower() and existing != name:
                raise ElnError(f"{existing} already exists. Names that differ only in capital letters are the same file "
                               "on Windows and macOS; use the existing one or choose another name")


class Created:
    """What a create_* call produced: the ID, the note path, extra files, and any warnings."""
    __slots__ = ("id", "path", "extra", "warnings")

    def __init__(self, id_: str, path: Path):
        self.id, self.path = id_, path
        self.extra: List[Path] = []
        self.warnings: List[str] = []


def reference_warnings(root: Path, project: str = "", samples: str = "", related: str = "", experiments: str = "",
                       figures: str = "", protocols: str = "") -> List[str]:
    """What a new record refers to that is not in this notebook, as warnings. The same for a dry run and a real one."""
    out = [f"project {p} has no page in Projects/ yet (create it with New project)"
           for p in csv_items(project) if record_path(root, "project", p) is None]
    known = known_initials(root)
    out += [f"sample {x} is not in Samples/ (check the ID, or create it with New sample)"
            for x in csv_items(samples) if record_path(root, "sample", x) is None and not in_another_notebook(x, known)]
    there = set(_existing_ids(root, "experiment"))
    out += [f"related experiment {x} is not in Experiments/ (check the ID)"
            for x in csv_items(related) if x not in there and not in_another_notebook(x, known)]
    out += [f"experiment {x} is not in Experiments/ (check the ID)"
            for x in csv_items(experiments) if x not in there and not in_another_notebook(x, known)]
    figs = set(_existing_ids(root, "figure"))
    out += [f"figure {x} is not in Figures/ (check the ID, or create it with New figure)"
            for x in csv_items(figures) if x not in figs and not in_another_notebook(x, known)]
    out += [f"{pid} not found in Protocols/, no snapshot copied (create it with New protocol, name {re.sub(r'^[Pp]_', '', pid)})"
            for pid in csv_items(protocols)
            if record_path(root, "protocol", pid) is None and pid not in {p for p, _ in protocol_files(root)}]
    return out


def copy_protocol(root: Path, folder: Path, exp_id: str, pid: str, today: str) -> List[Path]:
    """Copy a protocol into an experiment's 1-notes/, as the record of what was followed: Protocols/{pid}.md, or the
    plain file(s) of that name. Empty when there is no such protocol."""
    name = pid[2:] if pid.startswith("P_") else pid
    src = record_path(root, "protocol", pid)
    if src is not None:
        fields, _, _ = parse_front_matter(src.read_text(encoding="utf-8"))
        version = str(fields.get("version") or today).replace("-", "")
        dst = folder / "1-notes" / f"{exp_id}_P_{name}_{version}.md"
        shutil.copyfile(src, dst)
        return [dst]
    out = []
    for _, file in [f for f in protocol_files(root) if f[0] == pid]:
        start, ext, n = f"{exp_id}_P_{name}_{today.replace('-', '')}", file.suffix.lower(), 1
        dst = folder / "1-notes" / f"{start}{ext}"
        while dst.exists():
            n += 1
            dst = folder / "1-notes" / f"{start}-{n}{ext}"
        shutil.copyfile(file, dst)
        out.append(dst)
    return out


def add_missing_protocol_copies(root: Path, note: "Note", today: Optional[str] = None) -> List[Path]:
    """A protocol written into an experiment's header after the experiment was made gets its copy now."""
    if note.kind != "experiment" or note.folder is None:
        return []
    notes_dir = note.folder / "1-notes"
    have = [p.name for p in notes_dir.iterdir()] if notes_dir.is_dir() else []
    out = []
    for pid in note.get_list("protocols"):
        name = pid[2:] if pid.startswith("P_") else pid
        if not any(n.startswith(f"{note.id}_P_{name}_") for n in have):
            out += copy_protocol(root, note.folder, note.id, pid, today or date.today().isoformat())
    return out


def create_experiment(root: Path, initials: str, researcher: str, title: str, project: str = "",
                      exp_type: str = "", protocol: str = "", samples: str = "", related: str = "",
                      notebook: str = "", tags: str = "", raw_data_path: str = "", index: bool = True,
                      today: Optional[str] = None, dry_run: bool = False) -> Created:
    """The one way an experiment comes into existence. Used by the CLI, the wizard, and the web page.
    `today` is the start date written into the note (default: today)."""
    title = (title or "").strip()
    if not title:
        raise ElnError("an experiment needs a title")
    if len(title) > MAX_TITLE:
        raise ElnError(f"a title is one line of at most {MAX_TITLE} characters")
    if not RE_INITIALS.match(initials or ""):
        raise ElnError(f"initials must be 2-4 letters, e.g. JSR (got {initials!r})")
    require_folder(root)
    # names typed loosely (small letters, spaces, a protocol without its P_) mean the records of those names
    project, samples, related, protocol = (proper_ids(root, project, "project"), proper_ids(root, samples, "sample"),
                                           proper_ids(root, related, "experiment"), proper_ids(root, protocol, "protocol"))
    for p in csv_items(project):
        if not RE_PROJECT_ID.match(p):
            raise ElnError(f"project ID {p!r} is not valid: letters, digits, and hyphens only, starting with a letter "
                           "(e.g. PRMT5-ChromatinRelease)")
    today = today or date.today().isoformat()
    if dry_run:  # every check, the ID and the names, and nothing written
        return _create_experiment_locked(root, initials, researcher, title, project, exp_type, protocol, samples, related,
                                         notebook, tags, raw_data_path, index, today, dry_run=True)
    with notebook_lock(root):
        return _create_experiment_locked(root, initials, researcher, title, project, exp_type, protocol, samples, related,
                                         notebook, tags, raw_data_path, index, today)


def _create_experiment_locked(root, initials, researcher, title, project, exp_type, protocol, samples, related,
                              notebook, tags, raw_data_path, index, today, dry_run=False) -> Created:
    if not dry_run:
        claim_notebook(root, initials, researcher)
    exp_id = next_experiment_id(root, initials)
    slug = slugify(title)
    folder_name = f"{exp_id}_{slug}" if slug else exp_id
    folder = root / "Experiments" / folder_name
    if folder.exists():
        raise ElnError(f"{folder} already exists. Aborting.")
    if dry_run:
        plan = Created(exp_id, folder / "1-notes" / f"{exp_id}.md")
        plan.warnings += reference_warnings(root, project, samples, related, protocols=protocol)
        return plan
    ensure_vault_dirs(root)
    for sub in SUBFOLDERS:
        (folder / sub).mkdir(parents=True, exist_ok=True)

    # A per-type template (templates/experiment.WesternBlot.md) may add prompts to the body;
    # the header keys stay those of templates/experiment.md, which is what the validator checks.
    first_type = (csv_items(exp_type) or [""])[0]
    override = template_path(f"experiment.{first_type}", root) if first_type and re.fullmatch(r"[A-Za-z0-9_-]+", first_type) else None
    note_path = folder / "1-notes" / f"{exp_id}.md"
    write_text_lf(note_path, render_template("experiment", {
        "EXPERIMENT_ID": exp_id, "TITLE": title, "RESEARCHER": researcher or initials,
        "PROJECT": project or "", "DATE": today, "EXPERIMENT_TYPE": exp_type or "",
        "PROTOCOL": protocol or "", "SAMPLES": samples or "", "NOTEBOOK_REF": notebook or "",
        "RAW_DATA_PATH": raw_data_path or "",
        "RELATED": related or "", "TAGS": tags or "",
    }, path=override if override and override.exists() else None, root=root))
    result = Created(exp_id, note_path)
    record_id(root, exp_id)
    result.warnings += reference_warnings(root, project, samples, related)

    for pid in csv_items(protocol):
        copies = copy_protocol(root, folder, exp_id, pid, today)
        if not copies:
            result.warnings.append(f"{pid} not found in Protocols/, no snapshot copied "
                                   f"(create it with New protocol, name {re.sub(r'^[Pp]_', '', pid)})")
            continue
        result.extra += copies

    if index:
        index_after_create(root, result)
    return result


def create_figure(root: Path, initials: str, researcher: str, title: str, project: str = "", experiments: str = "",
                  label: str = "", target: str = "", tools: str = "", tags: str = "", index: bool = True,
                  today: Optional[str] = None, dry_run: bool = False) -> Created:
    """A figure record: a folder for the panels, the layout file, and the finished versions, with a note that
    says which experiment each panel came from. It does not matter what program the figure is made in."""
    title = (title or "").strip()
    if not title:
        raise ElnError("a figure needs a title")
    if not RE_INITIALS.match(initials or ""):
        raise ElnError(f"initials must be 2-4 letters, e.g. JSR (got {initials!r})")
    require_folder(root)
    project = proper_ids(root, project, "project")
    for p in csv_items(project):
        if not RE_PROJECT_ID.match(p):
            raise ElnError(f"project ID {p!r} is not valid: letters, digits, and hyphens only, starting with a letter "
                           "(e.g. PRMT5-ChromatinRelease)")
    project, experiments = proper_ids(root, project, "project"), proper_ids(root, experiments, "experiment")
    for x in csv_items(experiments):
        if not RE_EXP_ID.match(x):
            raise ElnError(f"{x!r} is not an experiment ID ({ID_SHAPE}). List experiment IDs, separated by commas")
    today = today or date.today().isoformat()
    if dry_run:  # every check, the ID and the names, and nothing written
        fig_id = next_figure_id(root, initials)
        slug = slugify(title)
        plan = Created(fig_id, root / "Figures" / (f"{fig_id}_{slug}" if slug else fig_id) / "1-notes" / f"{fig_id}.md")
        plan.warnings += reference_warnings(root, project, experiments=experiments)
        return plan
    with notebook_lock(root):
        claim_notebook(root, initials, researcher)
        fig_id = next_figure_id(root, initials)
        slug = slugify(title)
        folder = root / "Figures" / (f"{fig_id}_{slug}" if slug else fig_id)
        if folder.exists():
            raise ElnError(f"{folder} already exists. Aborting.")
        ensure_vault_dirs(root)
        for sub in FIGURE_SUBFOLDERS:
            (folder / sub).mkdir(parents=True, exist_ok=True)
        note_path = folder / "1-notes" / f"{fig_id}.md"
        write_text_lf(note_path, render_template("figure", {
            "FIGURE_ID": fig_id, "TITLE": title, "RESEARCHER": researcher or initials, "PROJECT": project or "",
            "EXPERIMENTS": experiments or "", "LABEL": label or "", "TARGET": target or "", "TOOLS": tools or "",
            "DATE": today, "TAGS": tags or "",
        }, root=root))
        result = Created(fig_id, note_path)
        record_id(root, fig_id)
    result.warnings += reference_warnings(root, project, experiments=experiments)
    if index:
        index_after_create(root, result)
    return result


def create_manuscript(root: Path, name: str, title: str = "", lead_author: str = "", authors: str = "",
                      project: str = "", figures: str = "", supplementary: str = "", journal: str = "", tags: str = "",
                      index: bool = True, today: Optional[str] = None, dry_run: bool = False) -> Created:
    """A manuscript record, in the lead author's notebook: the figures in order, what each claim rests on, and
    every submission as it was sent. The text itself is written in Word or any other program."""
    name = typed_name(name)
    if name[:2] in ("M_", "m_"):
        name = name[2:]
    if not RE_PROTOCOL_NAME.match(name):
        raise ElnError("a manuscript name is letters, digits, and hyphens, e.g. SNRPB-chromatin")
    mid = f"M_{name}"
    require_folder(root)
    project = proper_ids(root, project, "project")
    for p in csv_items(project):
        if not RE_PROJECT_ID.match(p):
            raise ElnError(f"project ID {p!r} is not valid: letters, digits, and hyphens only, starting with a letter "
                           "(e.g. PRMT5-ChromatinRelease)")
    project, figures, supplementary = (proper_ids(root, project, "project"), proper_ids(root, figures, "figure"),
                                       proper_ids(root, supplementary, "figure"))
    for f in csv_items(figures) + csv_items(supplementary):
        if not RE_FIG_ID.match(f):
            raise ElnError(f"{f!r} is not a figure ID (they look like JSRf0001). List figure IDs, separated by commas")
    check_new_name(root / "Manuscripts", mid, "manuscript name", folders=True)
    folder = root / "Manuscripts" / mid
    if (folder / f"{mid}.md").exists() or (folder.exists() and not folder.is_dir()):
        raise ElnError(f"{folder} already exists.")
    title = (title or "").strip() or name.replace("-", " ")
    today = today or date.today().isoformat()
    lead_author = one_line(lead_author or "").strip() or notebook_person(root)[1]
    if not lead_author:
        raise ElnError("who is the lead author? Give the name (--lead-author on the command line; "
                       "the notebook's notebook.md does not name an owner)")
    if dry_run:
        plan = Created(mid, folder / f"{mid}.md")
        plan.warnings += reference_warnings(root, project, figures=", ".join(csv_items(figures) + csv_items(supplementary)))
        return plan
    ensure_vault_dirs(root)
    for sub in MANUSCRIPT_SUBFOLDERS:
        (folder / sub).mkdir(parents=True, exist_ok=True)
    path = folder / f"{mid}.md"
    write_text_lf(path, render_template("manuscript", {
        "MANUSCRIPT_ID": mid, "TITLE": title, "LEAD_AUTHOR": lead_author,
        "AUTHORS": authors or "", "PROJECT": project or "", "FIGURES": figures or "", "SUPPLEMENTARY": supplementary or "",
        "JOURNAL": journal or "", "DATE": today, "TAGS": tags or "",
    }, root=root))
    result = Created(mid, path)
    result.warnings += reference_warnings(root, project, figures=", ".join(csv_items(figures) + csv_items(supplementary)))
    if index:
        index_after_create(root, result)
    return result


def _manuscript(vault: Vault, ms_id: str) -> Note:
    note = vault.by_id.get(ms_id)
    if note is None or note.kind != "manuscript" or note.folder is None:
        raise ElnError(f"no manuscript {ms_id}")
    return note


def _index_or_warn(root: Path, what: str) -> List[str]:
    """Rebuild the index. If it cannot be written, the change itself was still made: say so as a warning."""
    try:
        write_index(load_vault(root), quiet=True)
        return []
    except OSError as e:
        return [f"{what}, but the index in Inventory/ could not be updated ({e.strerror or e}). "
                "Run 'eln.py index' once the folder can be written to"]


def add_submission(root: Path, ms_id: str, journal: str = "", when: Optional[str] = None) -> Dict[str, object]:
    """Record a submission: a line under Submissions, the journal, the date and the status in the header (the
    journal and the date only if they were empty: they keep the first submission), and a folder in
    2-submissions/ for the files as sent. The note is checked and written first, the folder is made last."""
    with notebook_lock(root):
        vault = load_vault(root)
        note = _manuscript(vault, ms_id)
        journal = one_line(journal or "").strip() or note.get("journal")
        if not journal:
            raise ElnError("which journal? Give its name")
        when = when or date.today().isoformat()
        if not _valid_date(when):
            raise ElnError(f"date must be YYYY-MM-DD (got {when!r})")
        name = f"{when.replace('-', '')}_{slugify(journal) or 'submission'}"
        folder = note.folder / "2-submissions" / name
        if folder.exists():
            raise ElnError(f"{vault.rel(folder)} already exists: that submission is recorded. Put the files that were sent into it")
        text = note.path.read_text(encoding="utf-8")
        changed, kept = {}, {}
        if f"`2-submissions/{name}/`" not in text:  # the line is there already when an earlier attempt stopped before the folder
            text = write_section(text, "Submissions", f"- {when}: sent to {journal}. The files as sent: `2-submissions/{name}/`. "
                                                      "Decision: none yet.", mode="append")
            for key, value in (("journal", journal), ("date_submitted", when)):
                if not note.get(key):
                    changed[key] = value
                elif note.get(key) != value:
                    kept[key] = note.get(key)
            if note.get("status") in ("outline", "draft"):
                changed["status"] = "submitted"
            for key, value in changed.items():
                text = set_header_text(text, key, value, note.path)
            write_text_lf(note.path, text)
        folder.mkdir(parents=True)
    return {"id": ms_id, "folder": folder, "journal": journal, "date": when, "changed": changed, "kept": kept,
            "warnings": _index_or_warn(root, f"The submission of {ms_id} was recorded")}


def format_submission(r: Dict[str, object], folder: str) -> str:
    """What New submission did, as text."""
    lines = [f"Recorded: {r['id']} sent to {r['journal']} on {r['date']}",
             f"  {folder}/  (put the files that were sent here, unchanged)"]
    lines += [f"  {key} set to {value}" for key, value in r["changed"].items()]
    lines += [f"  {key} stays {value}: the header keeps the first submission" for key, value in r["kept"].items()]
    lines += ["  When the decision comes, write it on this submission's line under Submissions, and put the letters in 3-reviews/"]
    return "\n".join(lines + [f"WARNING: {w}" for w in r["warnings"]]) + "\n"


def number_figures(root: Path, ms_id: str) -> Dict[str, object]:
    """Write the label each figure has in this manuscript ('Figure 2', 'Figure S1') into the figure notes.
    The order of 'figures' and 'supplementary_figures' in the manuscript header is the numbering. A figure
    listed twice keeps its first place; a label somebody wrote by hand is left as it is."""
    out = {"id": ms_id, "changed": [], "unchanged": [], "kept": [], "twice": [], "also": [], "elsewhere": [], "missing": [],
           "warnings": []}
    with notebook_lock(root):
        vault = load_vault(root)
        note = _manuscript(vault, ms_id)
        known = known_initials(root)
        seen = set()
        for fid, label in manuscript_figures(note):
            fig = vault.by_id.get(fid)
            if fid in seen:
                out["twice"].append([fid, label])
                continue
            seen.add(fid)
            if fig is None or fig.kind != "figure":
                out["elsewhere" if in_another_notebook(fid, known) else "missing"].append([fid, label])
                continue
            out["also"] += [[fid, m.id] for m in vault.notes["manuscript"]
                            if m is not note and fid in [x for x, _ in manuscript_figures(m)]]
            current = fig.get("label")
            if current == label:
                out["unchanged"].append([fid, label])
            elif current and not RE_AUTO_LABEL.match(current):
                out["kept"].append([fid, label, current])
            else:
                set_header_field(fig.path, "label", label)
                out["changed"].append([fid, label])
    if out["changed"]:
        out["warnings"] = _index_or_warn(root, "The labels were written")
    return out


def format_numbering(r: Dict[str, object]) -> str:
    """What Number figures did, as text."""
    lines = [f"{fid}: label set to {label}" for fid, label in r["changed"]]
    lines += [f"{fid}: already {label}" for fid, label in r["unchanged"]]
    lines += [f"{fid}: is {label} here, but its label is {current!r}, written by hand. It was left as it is; "
              "empty the label in the figure note to have it set" for fid, label, current in r["kept"]]
    lines += [f"{fid}: listed a second time, as {label}. It keeps its first place; remove the second entry"
              for fid, label in r["twice"]]
    lines += [f"{fid}: also listed in {other}. A figure note has one label, and it now says the place in {r['id']}"
              for fid, other in r["also"]]
    lines += [f"{fid}: is {label}, but it is in {initials_of(fid)}'s notebook. Its label has to be changed there"
              for fid, label in r["elsewhere"]]
    lines += [f"{fid}: listed as {label}, but there is no such figure in Figures/" for fid, label in r["missing"]]
    lines += [f"WARNING: {w}" for w in r["warnings"]]
    return "\n".join(lines or [f"{r['id']} lists no figures yet. Add figure IDs to 'figures' in its header, in order"]) + "\n"


def build_trace(vault: Vault, ms_id: str, today: Optional[str] = None) -> str:
    """From the manuscript to its figures, their panels, and the experiments behind them, as Markdown, with a
    list of what is not ready. It reads the records; it does not judge the science."""
    note = _manuscript(vault, ms_id)
    today = today or date.today().isoformat()
    known = known_initials(vault.root)
    cell = table_cell
    out = [f"# Trace of {ms_id}", "", note.get("title"), "",
           f"Status: {note.get('status') or '-'}. Lead author: {note.get('lead_author') or '-'}. Made {today}.", ""]
    problems: List[str] = []
    records: List[Note] = [note]  # the manuscript and its figures in this notebook
    experiments: List[str] = []   # every experiment a figure of this manuscript rests on, in order of first use

    def use(x: str) -> None:
        if x not in experiments:
            experiments.append(x)

    def state(x: str) -> str:
        e = vault.by_id.get(x)
        if e is not None and e.kind == "experiment":
            return e.get("status") or "-"
        return "in another notebook" if in_another_notebook(x, known) else "not found"

    figures = manuscript_figures(note)
    if not figures:
        problems.append("No figures are listed. Add figure IDs to 'figures' in the header, in order.")
    for fid, label in figures:
        fig = vault.by_id.get(fid)
        if fig is None or fig.kind != "figure":
            out += [f"## {label}: {fid}", ""]
            if in_another_notebook(fid, known):
                out += [f"In {initials_of(fid)}'s notebook. It cannot be read from here.", ""]
                problems.append(f"{label} ({fid}) is in {initials_of(fid)}'s notebook and was not checked.")
            else:
                out += ["There is no such figure in Figures/.", ""]
                problems.append(f"{label} ({fid}) does not exist in Figures/.")
            continue
        out += [f"## {label}: {fid}, {fig.get('title')}", "",
                f"Figure status: {fig.get('status') or '-'}." + (f" Label in the figure note: {fig.get('label')}." if fig.get("label") else ""), ""]
        if fig.get("status") not in ("final", "published"):
            problems.append(f"{label} ({fid}) is {fig.get('status') or 'without a status'}, not final.")
        records.append(fig)
        for x in fig.get_list("experiments"):
            use(x)
        rows = [r for r in panel_rows(sections(fig.body).get("Panels", "")) if any(r)]
        if not rows:
            out += ["The Panels table is empty.", ""]
            problems.append(f"{label} ({fid}): the Panels table is empty.")
            continue
        out += ["| Panel | Shows | From | Experiment status | File |", "|---|---|---|---|---|"]
        for r in rows:
            whole = len(r) == 6  # Check reports a row with another number of cells
            r = r + [""] * (6 - len(r))
            panel = r[0] or "?"
            sources = RE_EXP_ID_IN_TEXT.findall(r[2])
            file_cell = r[5].strip("`").strip()
            for x in sources:
                use(x)
            out.append(f"| {cell(panel)} | {cell(r[1])} | {cell(r[2])} | {cell('; '.join(f'{x}: {state(x)}' for x in sources))} "
                       f"| {cell(file_cell)} |")
            if not sources and not near_ids(r[2]):  # something written like an ID is reported by Check, once
                problems.append(f"{label} ({fid}), panel {panel}: no experiment is named under From.")
            if not file_cell and whole:
                problems.append(f"{label} ({fid}), panel {panel}: no file yet.")
        out.append("")
    claims = [r + [""] * (3 - len(r)) for r in panel_rows(sections(note.body).get("Claims", "")) if any(r)]
    out += ["## Claims", ""]
    if claims:
        out += ["| Claim | Figure and panel | Experiments |", "|---|---|---|"]
    else:
        out += ["The Claims table is empty.", ""]
        problems.append("The Claims table is empty: nothing says which figure and which experiments each claim rests on.")
    for n, r in enumerate(claims, 1):
        cited = RE_EXP_ID_IN_TEXT.findall(r[2])
        for x in cited:
            use(x)
        out.append(f"| {cell(r[0])} | {cell(r[1])} | {cell('; '.join(f'{x}: {state(x)}' for x in cited) or r[2])} |")
        if not r[1].strip():
            problems.append(f"Claim {n} names no figure.")
        if not cited and not near_ids(r[2]):
            problems.append(f"Claim {n} names no experiment.")
    if claims:
        out.append("")
    out += ["## Experiments", ""]
    if experiments:
        out += ["| Experiment | Title | Status | Files since the saved copy |", "|---|---|---|---|"]
    else:
        out += ["None.", ""]
    for x in experiments:
        e = vault.by_id.get(x)
        if e is None or e.kind != "experiment":
            where = "in another notebook" if in_another_notebook(x, known) else "not found"
            out.append(f"| {x} | | {where} | |")
            problems.append(f"{x} is in {initials_of(x)}'s notebook and was not checked." if where == "in another notebook"
                            else f"{x} does not exist in Experiments/.")
            continue
        files = ""
        if e.get("status") != "complete":
            problems.append(f"{x} is {e.get('status') or 'without a status'}, not complete.")
        elif e.folder is None or not manifest_path(e.folder, x).exists():
            files = "no manifest"
            problems.append(f"{x} is complete but has no manifest, so changes to its files cannot be seen.")
        else:
            try:
                missing, modified, added = verify_manifest(e.folder, x)
                changed = len(missing) + len(modified) + len(added)
                files = "unchanged" if not changed else f"{len(modified)} modified, {len(missing)} missing, {len(added)} added"
                if changed:
                    problems.append(f"{x}: files changed since its saved copy was written ({files}). Open it and update the saved copy.")
            except ElnError:
                files = "manifest damaged"
                problems.append(f"{x}: its manifest is damaged, so changes to its files cannot be seen.")
        out.append(f"| {x} | {cell(e.get('title'))} | {e.get('status') or '-'} | {files} |")
    if experiments:
        out.append("")
    # what Check says about the manuscript and its figures belongs in the same list
    for i in validate_vault(vault):
        for n in records:
            if i.path in (vault.rel(n.path), vault.rel(n.folder)):
                problems.append(f"{n.id}: {i.message}.")
            elif i.path.startswith(vault.rel(n.folder) + "/"):
                problems.append(f"{n.id}, {i.path[len(vault.rel(n.folder)) + 1:]}: {i.message}.")
    out += ["## Not ready", ""]
    out += [f"- {p}" for p in problems] or ["Nothing found."]
    out += ["", "This list comes from the records: statuses, the Panels and Claims tables, what Check reports about "
                "the manuscript and its figures, and the file checksums written when an experiment was marked complete. "
                "Those checksums cover experiments only: a finished figure and the files of a submission have none, so "
                "a change to them is not seen here. The list does not say whether an experiment was repeated, whether "
                "the statistics are right, or whether the text matches the figures.", ""]
    return "\n".join(out)


def index_after_create(root: Path, result: "Created") -> None:
    """Rebuild the index after a record was made. If the index cannot be written, the record still exists:
    say so as a warning, not as a failure that invites a second attempt."""
    try:
        write_index(load_vault(root), quiet=True)
    except OSError as e:
        result.warnings.append(f"{result.id} was created, but the index in Inventory/ could not be updated "
                               f"({e.strerror or e}). Run 'eln.py index' once the folder can be written to")


def sample_file(sample_id: str, title: str) -> str:
    """'RKMa0002_anti-H4K20me1.md': the ID, then the title in a few words, so the folder can be read without opening it."""
    slug = slugify(title, 40)
    return f"{sample_id}_{slug}.md" if slug else f"{sample_id}.md"


def create_sample(root: Path, initials: str, sample_type: str, title: str, source: str = "",
                  storage: str = "", tags: str = "", index: bool = True, researcher: str = "",
                  dry_run: bool = False) -> Created:
    if not RE_INITIALS.match(initials or ""):
        raise ElnError(f"initials must be 2-4 letters, e.g. JSR (got {initials!r})")
    stype = (sample_type or "").strip().lower()
    if stype in SAMPLE_LETTERS:
        letter, stype = stype, SAMPLE_LETTERS[stype]
    elif stype in SAMPLE_TYPES:
        letter = SAMPLE_TYPES[stype]
    else:
        raise ElnError(f"type must be one of {', '.join(SAMPLE_TYPES)} (or a letter {', '.join(SAMPLE_LETTERS)})")
    if not (title or "").strip():
        raise ElnError("a sample needs a title")
    require_folder(root)
    if dry_run:
        sample_id = next_sample_id(root, initials, letter)
        return Created(sample_id, root / "Samples" / sample_file(sample_id, title))
    with notebook_lock(root):
        claim_notebook(root, initials, researcher)
        sample_id = next_sample_id(root, initials, letter)
        path = root / "Samples" / sample_file(sample_id, title)
        ensure_vault_dirs(root)
        write_text_lf(path, render_template("sample", {
            "SAMPLE_ID": sample_id, "SAMPLE_TYPE": stype, "TITLE": title.strip(), "DATE": date.today().isoformat(),
            "SOURCE": source or "", "STORAGE": storage or "", "TAGS": tags or "",
        }, root=root))
        record_id(root, sample_id)
    result = Created(sample_id, path)
    if index:
        index_after_create(root, result)
    return result


def create_protocol(root: Path, name: str, title: str = "", tags: str = "", index: bool = True,
                    dry_run: bool = False) -> Created:
    name = typed_name(name)
    if name[:2] in ("P_", "p_"):
        name = name[2:]
    if not RE_PROTOCOL_NAME.match(name):
        raise ElnError("a protocol name is letters, digits, and hyphens, e.g. WesternBlot or Cellular-Fractionation")
    pid = f"P_{name}"
    check_new_name(root / "Protocols", pid, "protocol name")
    path = record_path(root, "protocol", pid) or root / "Protocols" / f"{pid}.md"
    if path.exists():
        raise ElnError(f"{path} already exists. Edit it in place and bump its version instead.")
    title = (title or "").strip() or re.sub(r"(?<=[a-z])(?=[A-Z])", " ", name).replace("-", " ")
    require_folder(root)
    if dry_run:
        return Created(pid, path)
    ensure_vault_dirs(root)
    write_text_lf(path, render_template("protocol", {
        "NAME": name, "TITLE": title, "DATE": date.today().isoformat(), "TAGS": tags or "",
    }, root=root))
    result = Created(pid, path)
    if index:
        index_after_create(root, result)
    return result


def create_project(root: Path, project_id: str, title: str = "", lead: str = "", tags: str = "",
                   index: bool = True, dry_run: bool = False) -> Created:
    pid = typed_name(project_id)
    if not RE_PROJECT_ID.match(pid):
        raise ElnError("a project ID starts with a letter and contains only letters, digits, and hyphens")
    check_new_name(root / "Projects", pid, "project ID")
    path = record_path(root, "project", pid) or root / "Projects" / f"{pid}.md"
    if path.exists():
        raise ElnError(f"{path} already exists.")
    require_folder(root)
    lead = one_line(lead or "").strip() or notebook_person(root)[1]
    if not lead:
        raise ElnError("who leads the project? Give a name (--lead on the command line; the notebook's notebook.md "
                       "does not name an owner)")
    if dry_run:
        return Created(pid, path)
    ensure_vault_dirs(root)
    write_text_lf(path, render_template("project", {
        "PROJECT_ID": pid, "TITLE": (title or "").strip() or (project_id or "").strip() or pid, "LEAD": lead,
        "DATE": date.today().isoformat(), "TAGS": tags or "",
    }, root=root))
    result = Created(pid, path)
    if index:
        index_after_create(root, result)
    return result


def _report_created(root: Path, result: Created, label: Optional[str] = None) -> None:
    print(f"Created {result.id}")
    print(f"  {result.path.relative_to(root).as_posix()}")
    for p in result.extra:
        print(f"  {p.relative_to(root).as_posix()}  (snapshot)")
    for w in result.warnings:
        err(f"  warning: {w}")


def _report_dry(root: Path, result: Created, more: Iterable[str] = ()) -> int:
    """What --dry-run prints: the checks were run and the ID and names are the real ones; nothing was written."""
    print(f"Root:   {root}\nWould create {result.id}:\n  {result.path.relative_to(root).as_posix()}")
    for line in more:
        print(line)
    for w in result.warnings:
        err(f"  warning: {w}")
    print("Nothing was written.")
    return 0


def cmd_new_experiment(args) -> int:
    config = load_config()
    root = resolve_root(args.root, config)
    interactive = bool(args.interactive)
    if not (args.title or "").strip() and not interactive:
        raise ElnError("give a title with --title \"...\", or run with --interactive to be asked")
    initials, researcher = resolve_person(args, config, interactive=interactive)
    if interactive:
        _wizard_experiment(args, root)
    result = create_experiment(root, initials, researcher, args.title, project=args.project or "",
                               exp_type=args.exp_type or "", protocol=args.protocol or "",
                               samples=args.samples or "", related=args.related or "",
                               notebook=args.notebook or "", tags=args.tags or "", dry_run=args.dry_run,
                               raw_data_path=args.raw_data_path or "", index=not args.no_index)
    if args.dry_run:
        return _report_dry(root, result, [f"  Experiments/{result.path.parent.parent.name}/{{{','.join(SUBFOLDERS)}}}"]
                           + [f"  a copy of {pid} into 1-notes/ (if there is such a protocol)" for pid in csv_items(args.protocol)])
    _report_created(root, result)
    if args.open and open_path(result.path):
        print("Opening the note. Fill in the Objective; everything else can wait.")
    else:
        print("Open the note and fill in the Objective. Everything else can wait.")
    return 0


def _wizard_sample(args, root: Path) -> None:
    print("New sample record (a plasmid, oligo, antibody, cell line, ...).\n")
    types = list(SAMPLE_TYPES)
    while not (args.sample_type or "").strip():
        print("  Type: " + "  ".join(f"{i + 1}={t}" for i, t in enumerate(types)))
        v = _prompt("  Number or name")
        if v.isdigit() and 1 <= int(v) <= len(types):
            v = types[int(v) - 1]
        args.sample_type = v
    while not (args.title or "").strip():
        args.title = _prompt("  Title (what is it, unambiguously?)")
    args.source = args.source or _prompt("  Source (vendor / made in-house in which experiment / gift from whom)")
    args.storage = args.storage or _prompt("  Storage location (freezer / box / position)")
    print()


def cmd_new_sample(args) -> int:
    config = load_config()
    root = resolve_root(args.root, config)
    interactive = bool(args.interactive)
    initials, researcher = resolve_person(args, config, interactive=interactive)
    if interactive:
        _wizard_sample(args, root)
    if not (args.sample_type or "").strip() or not (args.title or "").strip():
        raise ElnError("give --type and --title, or run with --interactive to be asked")
    result = create_sample(root, initials, args.sample_type, args.title, researcher=researcher, source=args.source or "",
                           storage=args.storage or "", tags=args.tags or "", index=not args.no_index, dry_run=args.dry_run)
    if args.dry_run:
        return _report_dry(root, result)
    _report_created(root, result)
    if args.open:
        open_path(result.path)
    return 0


def cmd_new_protocol(args) -> int:
    root = resolve_root(args.root)
    if args.interactive:
        print("New protocol. One living file per protocol; bump its version when the procedure changes.\n")
        while not (args.name or "").strip():
            args.name = _prompt("  Short name, letters/digits/hyphens (e.g. WesternBlot)" + _hint(_existing_ids(root, "protocol")))
        args.title = args.title or _prompt("  Full title", "")
        print()
    if not (args.name or "").strip():
        raise ElnError("give --name, or run with --interactive to be asked")
    result = create_protocol(root, args.name, title=args.title or "", tags=args.tags or "", index=not args.no_index,
                             dry_run=args.dry_run)
    if args.dry_run:
        return _report_dry(root, result)
    _report_created(root, result)
    if args.open:
        open_path(result.path)
    return 0


def cmd_new_figure(args) -> int:
    config = load_config()
    root = resolve_root(args.root, config)
    interactive = bool(args.interactive)
    if interactive:
        print("New figure record (an assembled figure for a paper, a grant, or a talk).\n")
        while not (args.title or "").strip():
            args.title = _prompt("  Title, e.g. PRMT5 inhibition keeps SNRPB on chromatin")
        args.experiments = args.experiments or _prompt("  Experiment IDs the panels come from, comma-separated"
                                                       + _hint(_existing_ids(root, "experiment")))
        args.project = args.project or _prompt("  Project ID" + _hint(_existing_ids(root, "project")))
        args.label = args.label or _prompt("  What it is called where it is used (e.g. Figure 2)", "")
        print()
    if not (args.title or "").strip():
        raise ElnError("give a title with --title \"...\", or run with --interactive to be asked")
    initials, researcher = resolve_person(args, config, interactive=interactive)
    result = create_figure(root, initials, researcher, args.title, project=args.project or "",
                           experiments=args.experiments or "", label=args.label or "", target=args.target or "",
                           tools=args.tools or "", tags=args.tags or "", index=not args.no_index, dry_run=args.dry_run)
    if args.dry_run:
        return _report_dry(root, result, [f"  Figures/{result.path.parent.parent.name}/{{{','.join(FIGURE_SUBFOLDERS)}}}"])
    _report_created(root, result)
    if args.open:
        open_path(result.path)
    print("Put each panel in 2-panels/ and fill in the Panels table: which experiment each panel came from.")
    return 0


def cmd_new_manuscript(args) -> int:
    config = load_config()
    root = resolve_root(args.root, config)
    if args.interactive:
        print("New manuscript record (kept in the lead author's notebook; the text itself is written in Word).\n")
        while not (args.name or "").strip():
            args.name = _prompt("  Short name, letters/digits/hyphens (e.g. SNRPB-chromatin)" + _hint(_existing_ids_ms(root)))
        args.title = args.title or _prompt("  Working title", "")
        args.figures = args.figures or _prompt("  Figure IDs in order, comma-separated" + _hint(_existing_ids(root, "figure")))
        args.project = args.project or _prompt("  Project ID" + _hint(_existing_ids(root, "project")))
        print()
    if not (args.name or "").strip():
        raise ElnError("give a short name with --name, or run with --interactive to be asked")
    lead = args.lead_author or default_name(root, config)
    result = create_manuscript(root, args.name, title=args.title or "", lead_author=lead, authors=args.authors or "",
                               project=args.project or "", figures=args.figures or "",
                               supplementary=args.supplementary or "", journal=args.journal or "", tags=args.tags or "",
                               index=not args.no_index, dry_run=args.dry_run)
    if args.dry_run:
        return _report_dry(root, result, [f"  Manuscripts/{result.id}/{{{','.join(MANUSCRIPT_SUBFOLDERS)}}}"])
    _report_created(root, result)
    if args.open:
        open_path(result.path)
    print("Put each draft of the text in 1-text/. `eln.py trace ID` lists what is not ready; `eln.py submit ID` records a submission.")
    return 0


def _existing_ids_ms(root: Path) -> List[str]:
    d = root / "Manuscripts"
    return sorted(p.name for p in d.iterdir() if p.is_dir() and RE_MS_ID.match(p.name)) if d.is_dir() else []


def cmd_submit(args) -> int:
    root = resolve_root(args.root)
    r = add_submission(root, args.id, journal=args.journal or "", when=args.date)
    sys.stdout.write(format_submission(r, r["folder"].relative_to(root).as_posix()))
    return 0


def cmd_number(args) -> int:
    root = resolve_root(args.root)
    sys.stdout.write(format_numbering(number_figures(root, args.id)))
    return 0


def cmd_trace(args) -> int:
    root = resolve_root(args.root)
    text = build_trace(load_vault(root), args.id)
    if args.out:
        write_text_lf(Path(args.out), text)
        print(f"Wrote {args.out}")
    else:
        sys.stdout.write(text)
    return 0


def cmd_new_project(args) -> int:
    config = load_config()
    root = resolve_root(args.root, config)
    if args.interactive:
        print("New project page (the rolled-up current state of one research thread).\n")
        while not (args.project_id or "").strip():
            args.project_id = _prompt("  Short ID, letters/digits/hyphens (e.g. PRMT5-ChromatinRelease)"
                                      + _hint(_existing_ids(root, "project")))
        args.title = args.title or _prompt("  Full title", "")
        args.lead = args.lead or _prompt("  Lead", default_name(root, config))
        print()
    if not (args.project_id or "").strip():
        raise ElnError("give --id, or run with --interactive to be asked")
    result = create_project(root, args.project_id, title=args.title or "",
                            lead=args.lead or default_name(root, config), tags=args.tags or "",
                            index=not args.no_index, dry_run=args.dry_run)
    if args.dry_run:
        return _report_dry(root, result)
    _report_created(root, result)
    if args.open:
        open_path(result.path)
    return 0


# --------------------------------------------------------------------------
# find
# --------------------------------------------------------------------------

def _ci_in(needle: str, items: List[str]) -> bool:
    return needle.lower() in [x.lower() for x in items]


# header fields that hold a list
LIST_FIELDS = {"project", "experiment_type", "protocols", "samples", "related_experiments", "tags", "experiments", "tools",
               "authors", "figures", "supplementary_figures", "contributors", "grants", "publications", "references"}

# the kinds of record each filter can be used on
FILTER_KINDS = {"project": ["experiment", "figure", "manuscript"], "sample": ["experiment"], "protocol": ["experiment"],
                "exp_type": ["experiment"], "experiment": ["figure"], "figure": ["manuscript"]}


def find_notes(vault: Vault, kind: str, project: Optional[str] = None, status: Optional[str] = None,
               researcher: Optional[str] = None, tag: Optional[str] = None, sample: Optional[str] = None,
               protocol: Optional[str] = None, exp_type: Optional[str] = None,
               text: Optional[str] = None, experiment: Optional[str] = None,
               figure: Optional[str] = None) -> List[Note]:
    # a filter the kind does not have would quietly match nothing
    given = {"project": project, "sample": sample, "protocol": protocol, "exp_type": exp_type, "experiment": experiment, "figure": figure}
    for name, kinds in FILTER_KINDS.items():
        if given[name] and kind not in kinds:
            raise ElnError(f"the filter '{name}' applies to {' and '.join(k + 's' for k in kinds)}, not to {kind}s")
    out = []
    for n in vault.notes[kind]:
        if not n.id:
            continue
        if project and not _ci_in(project, n.get_list("project")):
            continue
        if status and n.get("status").lower() != status.lower():
            continue
        if researcher and researcher.lower() not in " ".join(n.get(k) for k in ("researcher", "lead", "lead_author", "authors")).lower():
            continue
        if tag and not _ci_in(tag, n.get_list("tags")):
            continue
        if sample and not _ci_in(sample, n.get_list("samples")):
            continue
        if protocol and not _ci_in(protocol, n.get_list("protocols")):
            continue
        if exp_type and not _ci_in(exp_type, n.get_list("experiment_type")):
            continue
        if experiment and not _ci_in(experiment, n.get_list("experiments")):
            continue
        if figure and not _ci_in(figure, n.get_list("figures") + n.get_list("supplementary_figures")):
            continue
        if text:
            hay = "\n".join([n.id] + [n.get(k) for k in n.fields] + [n.body]).lower()
            if not all(word in hay for word in text.lower().split()):
                continue
        out.append(n)
    return sorted(out, key=lambda n: n.id)


def cmd_find(args) -> int:
    vault = load_vault(resolve_root(args.root))
    hits = find_notes(vault, args.kind, args.project, args.status, args.researcher, args.tag,
                      args.sample, args.protocol, args.exp_type, args.text, args.experiment, args.figure)
    if args.json:
        # a list field is a list even when the note has it without brackets or empty
        print(json.dumps([dict({k: n.get_list(k) if k in LIST_FIELDS else v for k, v in n.fields.items()}, path=vault.rel(n.path))
                          for n in hits], indent=2, ensure_ascii=False))
        _say_left_out(vault)
        return 0
    for n in hits:
        if args.ids:
            print(n.id)
        else:
            who = n.get("researcher") or n.get("lead") or n.get("lead_author") or n.get("sample_type") or "-"
            # the columns are separated by tabs, so a tab inside a title becomes a space
            print("\t".join(re.sub(r"\s+", " ", x) for x in (n.id, n.get("status"), who, n.get("title"), vault.rel(n.path))))
    _say_left_out(vault)
    if not hits and not args.ids:
        err("(no matches)")
    return 0


# --------------------------------------------------------------------------
# report
# --------------------------------------------------------------------------

def _clean(text: str) -> str:
    return RE_HTML_COMMENT.sub("", text or "").strip() or "_(not written yet)_"


# ![words](path), also with spaces or (1) in the path, with the path in <>, and Obsidian's ![[name.png]]
RE_MD_IMAGE = re.compile(r"!\[([^\]]*)\]\([ \t]*(<[^<>\n]+>|(?:[^()\n]|\([^()\n]*\))+?)[ \t]*\)|!\[\[([^\[\]|\n]+)(?:\|[^\]\n]*)?\]\]")


def image_path(m, escaped: bool = False) -> str:
    """The path in a RE_MD_IMAGE match, as a path on disk. `escaped`: the text it was found in is HTML already."""
    src = m.group(2) or m.group(3)
    src = re.sub(r'[ \t]+"[^"]*"\Z', "", html.unescape(src) if escaped else src).strip()  # a title after the path
    if src.startswith("<") and src.endswith(">"):
        src = src[1:-1]
    for code, char in (("%20", " "), ("%28", "("), ("%29", ")")):
        src = src.replace(code, char)
    return src


def _brief_section(name: str, text: str, note_dir: str) -> str:
    """One section of a note inside the brief. The brief is saved in Inventory/, so a figure linked
    relative to the note is re-pointed from there; a table or list starts on its own line so it still
    renders as one."""
    def fix(m):
        src = image_path(m)
        if src.startswith(("http://", "https://", "/", "data:")):
            return m.group(0)
        to = os.path.normpath(os.path.join("..", note_dir, src)).replace(os.sep, "/")
        return f"![{m.group(1) or ''}]({f'<{to}>' if re.search('[ ()]', to) else to})"

    text = RE_MD_IMAGE.sub(fix, _clean(text))
    return f"**{name}.**\n\n{text}" if "\n" in text or text[:1] in "|-*#>!`" else f"**{name}.** {text}"


def build_report(vault: Vault, days: int = 30, today: Optional[date] = None) -> str:
    today = today or date.today()
    exps = sorted((n for n in vault.notes["experiment"] if n.id), key=lambda n: n.id)
    out = [f"# Lab meeting brief - {today.isoformat()}", ""]

    flagged = [e for e in exps if _ci_in(MEETING_TAG, e.get_list("tags"))]
    out.append("## Flagged for discussion")
    out.append("")
    if not flagged:
        out.append("_Nothing flagged. To flag an experiment, open it and click Flag for lab meeting._")
        out.append("")
    for e in flagged:
        secs = sections(e.body)
        proj = ", ".join(e.get_list("project")) or "-"
        out.append(f"### {e.id} - {e.get('title')}")
        out.append(f"{e.get('researcher')} | project: {proj} | status: {e.get('status')} | "
                   f"started {e.get('date_started')} | `{vault.rel(e.path)}`")
        out.append("")
        for name in ("Objective", "Results", "Interpretation", "Decision"):
            out.append(_brief_section(name, secs.get(name, ""), vault.rel(e.path.parent)))
            out.append("")

    out.append("## Active experiments by project")
    out.append("")
    active = [e for e in exps if e.get("status") == "active"]
    by_project: Dict[str, List[Note]] = {}
    for e in active:
        for p in e.get_list("project") or ["(no project)"]:
            by_project.setdefault(p, []).append(e)
    if not active:
        out.append("_No active experiments._")
        out.append("")
    for p in sorted(by_project):
        out.append(f"### {p}")
        out.append("")
        out.append("| ID | Title | Researcher | Started | Paper notebook |")
        out.append("|---|---|---|---|---|")
        for e in by_project[p]:
            out.append(f"| {e.id} | {table_cell(e.get('title'))} | {table_cell(e.get('researcher'))} | {e.get('date_started')} | "
                       f"{table_cell(e.get('notebook_reference')) or '-'} |")
        out.append("")

    cutoff = today - timedelta(days=days)
    recent = []
    for e in exps:
        if e.get("status") == "complete" and _valid_date(e.get("date_completed")):
            if date.fromisoformat(e.get("date_completed")) >= cutoff:
                recent.append(e)
    out.append(f"## Completed in the last {days} days")
    out.append("")
    if not recent:
        out.append("_None._")
    for e in recent:
        out.append(f"- **{e.id}** {e.get('title')} ({e.get('researcher')}, completed {e.get('date_completed')})")
    out.append("")
    paused = [e for e in exps if e.get("status") in ("paused", "abandoned")]
    if paused:
        out.append("## Paused / abandoned")
        out.append("")
        for e in paused:
            out.append(f"- **{e.id}** {e.get('title')} - {e.get('status')}")
        out.append("")
    return "\n".join(out).rstrip() + "\n"


def cmd_report(args) -> int:
    root = resolve_root(args.root)
    vault = load_vault(root)
    text = build_report(vault, days=args.days)
    out = args.out
    if not out and args.open:
        (root / "Inventory").mkdir(parents=True, exist_ok=True)
        out = str(root / "Inventory" / f"meeting-brief_{date.today().strftime('%Y%m%d')}.md")
    if out:
        write_text_lf(Path(out), text)
        print(f"Wrote {out}")
        if args.open:
            open_path(Path(out))
    else:
        print(text, end="")
    return 0


# --------------------------------------------------------------------------
# export (a bundle to paste into ChatGPT or upload to a chat)
# --------------------------------------------------------------------------

EXPORT_PRIMER = """\
This is an export from a lab research record (AI_ELN, @LAB@). Each note
below is a Markdown file with a small YAML header; the file path is given on
the `==== ... ====` line above it.

How to read it:
- IDs: experiments are `{INITIALS}e{NNNN}` (e.g. JSRe0002); samples are
  `{INITIALS}{letter}{NNNN}` (p plasmid, i oligo, a antibody, c cell-line,
  m mouse-line, t peptide, r protein-prep, s slide, g gel); protocols are
  `P_{Name}`; figures are `{INITIALS}f{NNNN}`; manuscripts are `M_{Name}`;
  published papers are `L_{Name}`; projects are named. A bare ID anywhere is a reference.
- Experiment notes always have these sections: Objective, Experimental
  design, Methods, Deviations from protocol, Results, Interpretation,
  Decision, Follow-up experiments.
- Experiment `status` is active | complete | paused | abandoned.
- A figure note has a Panels table, one row per panel: Panel, Shows, From
  (the experiment the data came from), Data, Made with, File. Figure
  `status` is draft | final | published | retired.
- A manuscript note lists figure IDs in `figures`, in order: the first is
  Figure 1 (`supplementary_figures`: Figure S1, ...). Its Claims table has one
  row per claim: Claim, Figure and panel, Experiments. Manuscript `status` is
  outline | draft | submitted | in-revision | accepted | published | abandoned.
- An ID with other initials than the rest is a record in another person's
  notebook. It is not in this export unless its note is below.

Rules for answering questions about this material:
1. Cite the experiment ID (e.g. "JSRe0002") for every factual claim about a result.
2. If the notes don't contain the answer, say so. Do not fill gaps with plausible guesses.
3. Never invent data, numbers, figures, or experiments that are not in the notes.
4. Treat a single experiment as preliminary unless a note says it was replicated.
"""


def select_for_export(vault: Vault, project: Optional[str], experiment_ids: List[str], status: Optional[str],
                      all_: bool) -> List[Note]:
    exps = [n for n in vault.notes["experiment"] if n.id]
    if all_ and (project or status or experiment_ids):
        raise ElnError("choose everything, or a project, a status, or a list of experiments; not both")
    if all_:
        chosen = exps
    else:
        # a project and a status together mean "the experiments of this project with this status"
        chosen = find_notes(vault, "experiment", project=project or None, status=status or None) if project or status else []
        lower = {i.lower(): i for i in vault.by_id}
        for eid in experiment_ids:
            n = vault.by_id.get(lower.get(eid.lower(), eid))  # 'jsre0002' means JSRe0002
            if n is None or n.kind != "experiment":
                raise ElnError(f"experiment {eid} not found")
            chosen.append(n)
    seen, out = set(), []
    for n in sorted(chosen, key=lambda n: n.id):
        if n.id not in seen:
            seen.add(n.id)
            out.append(n)
    for n in out:
        twins = [vault.rel(x.path) for x in exps if x.id == n.id]
        if len(twins) > 1:
            raise ElnError(f"two experiments have the ID {n.id} ({' and '.join(twins[:2])}). An export would leave one "
                           "of them out. Give one a new ID first; Check lists every such pair.")
    return out


def build_export(vault: Vault, experiments: List[Note], related: bool = True,
                 today: Optional[date] = None, everything: bool = False, project: str = "") -> str:
    today = today or date.today()
    extras = related_notes(vault, experiments, everything, project) if related else []
    primer = EXPORT_PRIMER.replace("@LAB@", load_lab(vault.root)["lab_name"])
    out = [f"# AI_ELN export - {today.isoformat()}", "", primer, "## Inventory of exported experiments", "",
           "| ID | Title | Researcher | Project | Status | Started | Completed |", "|---|---|---|---|---|---|---|"]
    for e in experiments:
        out.append(f"| {e.id} | {table_cell(e.get('title'))} | {table_cell(e.get('researcher'))} | {', '.join(e.get_list('project')) or '-'} | "
                   f"{e.get('status')} | {e.get('date_started')} | {e.get('date_completed') or '-'} |")
    elsewhere = not_here(vault, experiments + extras)
    if elsewhere:
        out += ["", f"Referred to, but kept in another person's notebook and so not in this export: {', '.join(elsewhere)}."]
    out += ["", "## Notes", ""]
    for n in experiments + extras:
        out.append(f"==== {vault.rel(n.path)} ====")
        out.append(n.path.read_text(encoding="utf-8").rstrip())
        out.append("")
    return "\n".join(out).rstrip() + "\n"


def table_cell(text: str) -> str:
    """Text for one cell of a Markdown table: a | would start a new cell."""
    return text.replace("|", "\\|")


KIND_ORDER = {"project": 0, "protocol": 1, "sample": 2, "experiment": 3, "figure": 4, "manuscript": 5, "paper": 6}
KIND_SUBFOLDERS = {"experiment": SUBFOLDERS, "figure": FIGURE_SUBFOLDERS, "manuscript": MANUSCRIPT_SUBFOLDERS}


def related_notes(vault: Vault, experiments: List[Note], everything: bool = False, project: str = "") -> List[Note]:
    """The projects, protocols, samples, and experiments that the chosen experiments refer to; the figures
    that have a panel from one of the chosen experiments; the manuscripts that list one of those figures;
    and every other figure those manuscripts list. An export of a project also brings the figures and
    manuscripts of that project, and an export of everything brings every figure and manuscript. A paper that
    one of all these notes cites comes along too."""
    seen = {e.id for e in experiments}
    extras: List[Note] = []
    for e in experiments:
        for key in REF_FIELDS["experiment"]:
            for ref in e.get_list(key):
                t = vault.by_id.get(ref)
                if t is not None and t.id not in seen:
                    seen.add(t.id)
                    extras.append(t)
    chosen = {e.id for e in experiments}

    def wanted(n: Note) -> bool:
        return everything or (bool(project) and _ci_in(project, n.get_list("project")))

    def listed(m: Note) -> List[str]:
        return m.get_list("figures") + m.get_list("supplementary_figures")

    figures = {f.id for f in vault.notes["figure"] if f.id and (wanted(f) or chosen & set(figure_experiments(f)))}
    manuscripts = [m for m in vault.notes["manuscript"] if m.id and m.id not in seen and (wanted(m) or figures & set(listed(m)))]
    for m in manuscripts:
        figures.update(listed(m))  # a manuscript brings every figure it lists
    extras += [f for f in vault.notes["figure"] if f.id in figures and f.id not in seen]
    extras += manuscripts
    cited = {x for n in experiments + extras for x in RE_PAPER_ID_IN_TEXT.findall(n.path.read_text(encoding="utf-8", errors="replace"))}
    extras += [p for p in vault.notes["paper"] if p.id and (everything or p.id in cited)]
    extras.sort(key=lambda n: (KIND_ORDER[n.kind], n.id))
    return extras


def not_here(vault: Vault, notes: List[Note]) -> List[str]:
    """The records these notes refer to that are kept in another person's notebook."""
    known = known_initials(vault.root)
    out = {ref for n in notes for key in REF_FIELDS[n.kind] for ref in n.get_list(key)
           if ref not in vault.by_id and in_another_notebook(ref, known)}
    for n in notes:
        if n.kind == "figure":
            out.update(x for x in figure_experiments(n) if x not in vault.by_id and in_another_notebook(x, known))
    return sorted(out)


def export_files(n: Note, everything: bool = False, raw: bool = True) -> List[Path]:
    """The files of one folder record that an export copies. A manuscript that only came along with its
    figures brings its note and nothing else: drafts, submissions, and reviews go out only when everything
    is exported."""
    out = []
    for f in folder_files(n.folder):
        parts = f.relative_to(n.folder).parts
        if not raw and n.kind == "experiment" and parts[0] == "2-data_raw" and parts[1:] != ("README.md",):
            continue
        if n.kind == "manuscript" and not everything and f != n.path and not (len(parts) == 2 and parts[1] == "README.md"):
            continue
        out.append(f)
    return out


def export_readme(vault: Vault, experiments: List[Note], extras: List[Note], raw: bool, today: str,
                  everything: bool = False) -> str:
    kinds = {n.kind for n in extras}
    others = [KIND_DIR[k] for k in ("protocol", "sample", "project") if k in kinds]
    out = [f"# Notebook export - {today}", "",
           f"{len(experiments)} experiment{'s' if len(experiments) != 1 else ''} from {load_lab(vault.root)['lab_name']}, "
           "copied out of the lab notebook as ordinary files.",
           "The notes are Markdown text and the data files are as they were. No special software is needed to read them.",
           "", "## What is here", "",
           "- `all-notes.md`: every note in one file, with an explanation of the IDs and sections at the top. "
           "Paste it into an AI chat, or attach it.",
           "- `Experiments/`: one folder per experiment, laid out as in the notebook "
           "(`1-notes`, `2-data_raw`, `3-code`, `4-data_processed`, `5-figures`)."]
    if others:
        out.append("- " + ", ".join(f"`{d}/`" for d in others) + ": the records the experiments refer to.")
    if "figure" in kinds:
        out.append("- `Figures/`: the figures that go with these experiments, each with its panels, its layout file, "
                   "and its finished versions.")
    if "manuscript" in kinds and everything:
        out.append("- `Manuscripts/`: the manuscripts, each with its drafts, submissions, and reviews.")
    elif "manuscript" in kinds:
        out.append("- `Manuscripts/`: the notes of the manuscripts that list one of those figures. Their drafts, "
                   "submissions, and reviews were left out; they come with an export of everything.")
    if "paper" in kinds:
        out.append("- `Papers/`: the notes of the published papers these records cite. Full texts and PDFs were left out.")
    out.append("- `Inventory/`: index tables (CSV) of what is in this folder.")
    out.append("- `notebook.md`: whose notebook this was copied from and the last IDs given out there, so a record "
               "made in this copy does not reuse a number.")
    out.append("")
    elsewhere = not_here(vault, experiments + extras)
    if elsewhere:
        out += [f"Not in this export, because they are kept in another person's notebook: {', '.join(elsewhere)}.", ""]
    if not raw:
        out += ["Raw data was left out: each `2-data_raw/` is empty. "
                "`raw_data_path` in each note says where the raw data is kept. "
                "Verify lists the raw files as missing in this copy.", ""]
    out += ["The folder is laid out like a notebook, so the notebook page and tools can open it.", "",
            "## Experiments", "",
            "| ID | Title | Researcher | Project | Status | Started | Completed |", "|---|---|---|---|---|---|---|"]
    for e in experiments:
        out.append(f"| {e.id} | {table_cell(e.get('title'))} | {table_cell(e.get('researcher'))} | {', '.join(e.get_list('project')) or '-'} | "
                   f"{e.get('status')} | {e.get('date_started')} | {e.get('date_completed') or '-'} |")
    return "\n".join(out) + "\n"


def export_folder(vault: Vault, experiments: List[Note], dest: Path, related: bool = True, raw: bool = True,
                  today: Optional[date] = None, everything: bool = False, project: str = "") -> Dict[str, object]:
    """Copy the chosen experiments, and the records they refer to, into `dest` as plain files in the
    notebook's own layout, with a README, one file holding every note, and an index."""
    today = today or date.today()
    root = vault.root
    if dest.exists() and (not dest.is_dir() or any(dest.iterdir())):
        raise ElnError(f"{vault.rel(dest)} already exists. Delete it, or export to another place.")
    extras = related_notes(vault, experiments, everything, project) if related else []
    dest.mkdir(parents=True, exist_ok=True)
    for d in list(KIND_DIR.values()) + ["Inventory"]:
        (dest / d).mkdir(exist_ok=True)
    files = size = 0
    for n in experiments + extras:
        if n.folder is None:
            target = dest / n.path.relative_to(root)
            target.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(n.path, target)
            files, size = files + 1, size + target.stat().st_size
            continue
        for sub in KIND_SUBFOLDERS[n.kind]:
            (dest / n.folder.relative_to(root) / sub).mkdir(parents=True, exist_ok=True)
        submissions = n.folder / "2-submissions"
        if n.kind == "manuscript" and everything and submissions.is_dir():
            for d in sorted(submissions.iterdir(), key=by_parts):  # a submission whose files are not in yet is still one
                if d.is_dir() and not d.is_symlink():
                    (dest / d.relative_to(root)).mkdir(parents=True, exist_ok=True)
        for f in export_files(n, everything, raw):
            target = dest / f.relative_to(root)
            target.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(f, target)
            files, size = files + 1, size + target.stat().st_size
    write_text_lf(dest / "all-notes.md", build_export(vault, experiments, related=related, today=today,
                                                      everything=everything, project=project))
    write_text_lf(dest / "README.md", export_readme(vault, experiments, extras, raw, today.isoformat(), everything))
    initials, owner = notebook_person(root)
    write_text_lf(dest / NOTEBOOK_FILE, notebook_text(owner, initials, highest_ids(ids_in_folders(root) + _last_ids(root))))
    write_index(load_vault(dest), quiet=True)
    return {"path": dest, "experiments": [e.id for e in experiments], "notes": len(experiments) + len(extras),
            "files": files, "bytes": size}


def cmd_export(args) -> int:
    root = resolve_root(args.root)
    vault = load_vault(root)
    scope = "export"
    if args.interactive and not (args.project or args.experiment or args.status or args.all):
        print("Export notes into one file you can paste into ChatGPT (or attach to a chat).\n")
        projects = _existing_ids(root, "project")
        v = _prompt("  A project ID, one or more experiment IDs, or Enter for all active experiments"
                    + _hint(projects))
        if not v:
            args.status = "active"
        elif v in projects:
            args.project = v
        else:
            args.experiment = csv_items(v.replace(" ", ","))
        print()
    if not (args.project or args.experiment or args.status or args.all):
        raise ElnError("choose what to export: --project ID, --experiment ID [ID...], --status active, or --all")
    experiments = select_for_export(vault, args.project, args.experiment or [], args.status, args.all)
    if not experiments:
        raise ElnError("nothing matched")
    if args.project:
        scope = args.project
    elif args.experiment:
        scope = "-".join(args.experiment[:3])
    elif args.status:
        scope = args.status
    if args.all:
        scope = "all"
    if args.format == "folder":
        dest = Path(args.out).expanduser() if args.out else root / "Exports" / f"export_{scope}_{date.today().strftime('%Y%m%d')}"
        n = 1
        while not args.out and dest.exists():  # a second export on the same day gets -2, -3, ...
            n += 1
            dest = root / "Exports" / f"export_{scope}_{date.today().strftime('%Y%m%d')}-{n}"
        r = export_folder(vault, experiments, dest, related=not args.no_related, raw=not args.no_raw,
                          everything=bool(args.all), project=args.project or "")
        print(f"Exported {len(experiments)} experiment(s) as a folder of plain files: {r['files']} files, {r['bytes']:,} bytes -> {dest}")
        print("Start with README.md in it. all-notes.md is the one file to paste into a chat.")
        if args.open:
            open_path(dest)
        return 0
    if args.format == "eln":
        out = args.out
        if not out:
            (root / "Inventory").mkdir(parents=True, exist_ok=True)
            out = str(root / "Inventory" / f"export_{scope}_{date.today().strftime('%Y%m%d')}.eln")
        data = build_eln(vault, experiments, related=not args.no_related, root_name=Path(out).stem,
                         everything=bool(args.all), project=args.project or "")
        Path(out).write_bytes(data)
        print(f"Exported {len(experiments)} experiment(s) as an .eln archive ({len(data):,} bytes) -> {out}")
        print("Import it into eLabFTW, RSpace, Kadi4Mat, PASTA, SampleDB, OpenSemanticLab, or SciLog.")
        if args.open:
            open_path(Path(out).parent)
        return 0
    text = build_export(vault, experiments, related=not args.no_related, everything=bool(args.all), project=args.project or "")
    out = args.out
    if not out and args.open:
        (root / "Inventory").mkdir(parents=True, exist_ok=True)
        out = str(root / "Inventory" / f"export_{scope}_{date.today().strftime('%Y%m%d')}.md")
    if out:
        write_text_lf(Path(out), text)
        print(f"Exported {len(experiments)} experiment(s), {len(text):,} characters -> {out}")
        if args.open:
            open_path(Path(out))
            print("Select all, copy, and paste into a ChatGPT conversation (or attach the file).")
    else:
        print(text, end="")
        err(f"Exported {len(experiments)} experiment(s), {len(text):,} characters")
    return 0


# --------------------------------------------------------------------------
# A small, safe Markdown renderer (headers, lists, tables, images, links, emphasis, code).
# Used by the web page, by HTML snapshots, and by the .eln archive's `text` field.
# --------------------------------------------------------------------------

def esc(s) -> str:
    return html.escape("" if s is None else str(s), quote=True)


RE_ID_LINK = re.compile(r"\b([A-Z]{2,4}[eipacmtrsgf]\d{4}|[PML]_[A-Za-z0-9][A-Za-z0-9-]*)\b")


def _web_img_src(rel: str) -> str:
    return "/file?p=" + quote(rel)


class _Render:
    __slots__ = ("img_base", "link_ids", "img_src")

    def __init__(self, img_base: str, link_ids: bool, img_src):
        self.img_base, self.link_ids, self.img_src = img_base, link_ids, img_src


def _inline(s: str, r: "_Render") -> str:
    s = esc(s)

    def img(m):
        src, alt = image_path(m, escaped=True), m.group(1) or ""
        if src.startswith(("http://", "https://", "/", "data:")):
            return f'<img alt="{alt}" src="{esc(src)}">'
        rel = os.path.normpath(os.path.join(r.img_base, src)).replace("\\", "/")
        return f'<img alt="{alt}" src="{esc(r.img_src(rel) if r.img_src else rel)}">'

    s = RE_MD_IMAGE.sub(img, s)
    s = re.sub(r"\[([^\]]+)\]\((https?://[^)\s]+)\)", r'<a href="\2" target=_blank rel=noopener>\1</a>', s)
    # code spans are set aside while emphasis is applied, so `_R_` stays `_R_`
    code: List[str] = []

    def keep(m):
        code.append(m.group(1))
        return f"\x00{len(code) - 1}\x00"

    s = re.sub(r"`([^`]+)`", keep, s.replace("\x00", ""))
    s = re.sub(r"\*\*([^*]+)\*\*", r"<b>\1</b>", s)
    s = re.sub(r"(?<![\w*])\*([^*\n]+)\*(?![\w*])", r"<i>\1</i>", s)
    s = re.sub(r"(?<![\w_])_([^_\n]+)_(?![\w_])", r"<i>\1</i>", s)
    s = re.sub(r"\x00(\d+)\x00", lambda m: f"<code>{code[int(m.group(1))]}</code>", s)
    if r.link_ids:
        s = RE_ID_LINK.sub(r'<a href="/note/\1">\1</a>', s)
    return s


def _table_cells(row: str) -> List[str]:
    """The cells of one table row. '\\|' is a | inside a cell, not the end of the cell."""
    return [c.strip().replace("\x00", "|") for c in row.replace("\x00", "").replace("\\|", "\x00").strip("|").split("|")]


def md_to_html(text: str, img_base: str = "", link_ids: bool = True, img_src=_web_img_src) -> str:
    """Markdown -> HTML. Everything is escaped first; nothing in a note can inject markup.
    img_src maps a note-relative image path to the src attribute (web route, data URI, or archive path)."""
    r = _Render(img_base, link_ids, img_src)
    text = RE_HTML_COMMENT.sub("", text or "")
    out: List[str] = []
    lines = text.splitlines()
    i, n = 0, len(lines)
    para: List[str] = []

    def flush():
        if para:
            out.append("<p>" + _inline(" ".join(para), r) + "</p>")
            para.clear()

    while i < n:
        line = lines[i]
        s = line.strip()
        if s.startswith("```"):
            flush()
            i += 1
            buf = []
            while i < n and not lines[i].strip().startswith("```"):
                buf.append(lines[i])
                i += 1
            out.append("<pre>" + esc("\n".join(buf)) + "</pre>")
            i += 1
            continue
        m = re.match(r"^(#{1,6})\s+(.*)$", s)
        if m:
            flush()
            lvl = len(m.group(1))
            out.append(f"<h{lvl}>{_inline(m.group(2), r)}</h{lvl}>")
            i += 1
            continue
        if re.match(r"^(-{3,}|\*{3,})$", s):
            flush()
            out.append("<hr>")
            i += 1
            continue
        if s.startswith("|") and i + 1 < n and re.match(r"^\|?\s*:?-{2,}", lines[i + 1].strip()):
            flush()
            header = _table_cells(s)
            out.append("<table><tr>" + "".join(f"<th>{_inline(c, r)}</th>" for c in header) + "</tr>")
            i += 2
            while i < n and lines[i].strip().startswith("|"):
                cells = _table_cells(lines[i].strip())
                out.append("<tr>" + "".join(f"<td>{_inline(c, r)}</td>" for c in cells) + "</tr>")
                i += 1
            out.append("</table>")
            continue
        if re.match(r"^\s*[-*]\s+(.*)$", line):
            flush()
            out.append("<ul>")
            while i < n and re.match(r"^\s*[-*]\s+", lines[i]):
                item = re.sub(r"^\s*[-*]\s+", "", lines[i])
                box = ""
                mm = re.match(r"^\[([ xX])\]\s*(.*)$", item)
                if mm:
                    box = "&#9745; " if mm.group(1).strip() else "&#9744; "
                    item = mm.group(2)
                out.append(f"<li>{box}{_inline(item, r)}</li>")
                i += 1
            out.append("</ul>")
            continue
        if re.match(r"^\s*[0-9]+\.\s+", line):
            flush()
            # a list that goes on after a note or a table keeps its numbers: step 4 is not shown as 1
            first = int(line.split(".")[0])
            out.append(f"<ol start={first}>" if first > 1 else "<ol>")
            while i < n and re.match(r"^\s*[0-9]+\.\s+", lines[i]):
                item = re.sub(r"^\s*[0-9]+\.\s+", "", lines[i])
                out.append(f"<li>{_inline(item, r)}</li>")
                i += 1
            out.append("</ol>")
            continue
        if s.startswith(">"):
            flush()
            out.append(f"<blockquote>{_inline(s.lstrip('> '), r)}</blockquote>")
            i += 1
            continue
        if not s:
            flush()
            i += 1
            continue
        para.append(re.sub(r"^\\(?=[>#])", "", s))
        i += 1
    flush()
    return "\n".join(out)


# --------------------------------------------------------------------------
# Editing a header line in place
# --------------------------------------------------------------------------

def lf_lines(text: str) -> List[str]:
    """The lines of a file, split only where a line ends (LF, CRLF, CR). A form feed or U+2028 inside a
    line stays where it is, so rewriting one line changes nothing else."""
    lines = text.replace("\r\n", "\n").replace("\r", "\n").split("\n")
    if lines and lines[-1] == "":
        lines.pop()
    return lines


def set_header_text(text: str, key: str, value, what="the note") -> str:
    """The note text with one header line's value replaced, keeping any trailing comment; the key is added
    if absent. Line-level, so nothing else in the file is touched."""
    lines = lf_lines(text[1:] if text.startswith("\ufeff") else text)
    if not lines or lines[0].strip() != "---":
        raise ElnError(f"{what} has no YAML header")
    end = next((i for i in range(1, len(lines)) if lines[i].strip() == "---"), None)
    if end is None:
        raise ElnError(f"{what} has an unterminated YAML header")
    for i in range(1, end):
        head, colon, rest = lines[i].partition(":")
        if colon and head.strip() == key and lines[i][:1] not in (" ", "\t"):  # 'label : x' is the key 'label'
            _, comment = _split_value_comment(rest)
            lines[i] = f"{key}: {format_value(value)}{comment}".rstrip()
            break
    else:
        lines.insert(end, f"{key}: {format_value(value)}".rstrip())
    return "\n".join(lines) + "\n"


def set_header_field(path: Path, key: str, value) -> None:
    write_text_lf(path, set_header_text(path.read_text(encoding="utf-8"), key, value, path))


# --------------------------------------------------------------------------
# Snapshots (self-contained HTML), manifests (sha256sum format), completion, verification
# --------------------------------------------------------------------------

def css_string(s) -> str:
    """Text as a CSS string literal."""
    return '"' + re.sub(r"[\r\n]+", " ", str(s)).replace("\\", "\\\\").replace('"', '\\"').replace("<", "\\3c ") + '"'


def snapshot_css(lab: Dict[str, str], note_id: str) -> str:
    """The snapshot's whole stylesheet: readable on screen, laid out for paper when printed
    (page margins, page numbers, no broken tables or figures, signature lines)."""
    primary, accent = lab["color_primary"], lab["color_accent"]
    return (
        "body{max-width:860px;margin:32px auto;padding:0 20px;font:15px/1.5 -apple-system,BlinkMacSystemFont,"
        "'Segoe UI',Helvetica,Arial,sans-serif;color:#1f2933}"
        f".lab{{display:flex;justify-content:space-between;gap:16px;font-size:13px;color:#5f6b7a;"
        f"border-bottom:3px solid {accent};padding-bottom:6px;margin-bottom:18px}}.lab b{{color:{primary}}}"
        f"h1{{font-size:22px;margin:0 0 6px;color:{primary}}}"
        "h2{border-bottom:1px solid #e3e8ee;padding-bottom:4px;margin-top:24px;font-size:18px}"
        "table{border-collapse:collapse;margin:8px 0;max-width:100%}th,td{text-align:left;padding:5px 9px;border-bottom:1px solid #e3e8ee;"
        "vertical-align:top;overflow-wrap:anywhere}p,li{overflow-wrap:anywhere}.meta td:first-child{color:#5f6b7a;white-space:nowrap}img{max-width:100%;border:1px solid #e3e8ee}"
        "code{background:#f1f5f9;padding:1px 4px;border-radius:4px;overflow-wrap:anywhere}pre{background:#f1f5f9;padding:10px;overflow-x:auto}"
        ".sub{color:#5f6b7a;font-weight:400}.sign{display:none}"
        ".foot{color:#5f6b7a;font-size:13px;margin-top:40px;border-top:1px solid #e3e8ee;padding-top:10px}"
        "@page{margin:16mm 15mm 18mm}"
        f"@page{{@bottom-left{{content:{css_string(lab_line(lab))};font:8pt Helvetica,Arial,sans-serif;color:#5f6b7a}}"
        f"@bottom-right{{content:{css_string(note_id)} \"  page \" counter(page) \" of \" counter(pages);"
        "font:8pt Helvetica,Arial,sans-serif;color:#5f6b7a}}"
        "@media print{body{max-width:none;margin:0;padding:0;font-size:10.5pt}a{color:inherit;text-decoration:none}"
        "h1{font-size:16pt}h2{font-size:12.5pt;break-after:avoid}h3,h4{break-after:avoid}"
        "tr,img,pre,blockquote,.sign,.prov{break-inside:avoid}pre{white-space:pre-wrap}code,pre{background:none;padding:0}"
        ".sign{display:grid;grid-template-columns:1fr 1fr;gap:10mm 12mm;margin-top:14mm;font-size:9.5pt;color:#5f6b7a}"
        ".sign div{border-top:1px solid #1f2933;padding-top:3px}.foot{margin-top:8mm;font-size:8.5pt}}"
    )


SKIP_NAMES = {".ds_store", "thumbs.db", "desktop.ini", "__pycache__"}


IMAGE_TYPES = {"png": "image/png", "jpg": "image/jpeg", "jpeg": "image/jpeg", "jpe": "image/jpeg", "gif": "image/gif",
               "svg": "image/svg+xml", "webp": "image/webp", "bmp": "image/bmp", "ico": "image/vnd.microsoft.icon",
               "tif": "image/tiff", "tiff": "image/tiff", "avif": "image/avif"}


def _data_uri(path: Path, limit: int = 8_000_000) -> Optional[str]:
    mime = IMAGE_TYPES.get(path.suffix[1:].lower())
    try:
        if not mime or not path.is_file() or path.stat().st_size == 0 or path.stat().st_size > limit:
            return None
        return f"data:{mime};base64," + base64.b64encode(path.read_bytes()).decode("ascii")
    except OSError:
        return None


def folder_files(folder: Path) -> List[Path]:
    """Every regular file under an experiment folder, sorted. Links are not followed and not listed."""
    out = []
    for base, dirs, names in os.walk(folder):  # os.walk does not go into folders that are links
        dirs[:] = [d for d in dirs if d != "__pycache__" and d != LOCK_DIR]
        out += [Path(base) / n for n in names if not is_litter(n) and not (Path(base) / n).is_symlink()
                and (Path(base) / n).is_file()]
    return sorted(out, key=by_parts)


def is_litter(name: str) -> bool:
    """Files the operating system, Office, or a half-finished save leaves around. Everything else counts,
    hidden files included: .RData is data."""
    return (name.lower() in SKIP_NAMES or name.startswith(("~$", "._")) or name.endswith(".crswap")
            or (name.startswith(".") and name.endswith(".tmp")))


def render_snapshot_html(vault: Vault, note: Note, generated: Optional[str] = None,
                         lab: Optional[Dict[str, str]] = None) -> str:
    """One note as a single HTML file: lab line, header table, body with images embedded as data URIs,
    file list, provenance (path and SHA-256 of the note). It opens in any browser and prints to PDF
    with page numbers and signature lines; it needs nothing else. This is the archival rendering."""
    generated = generated or date.today().isoformat()
    lab = lab or load_lab(vault.root)
    base_dir = note.path.parent

    def img_src(rel: str) -> str:
        return _data_uri(base_dir / rel) or rel

    raw = note.path.read_bytes()
    text = raw.decode("utf-8", errors="replace").replace("\r\n", "\n").replace("\r", "\n")
    _, body_md, _ = split_front_matter(text)
    meta = "".join(f"<tr><td>{esc(k)}</td><td>{esc(', '.join(v) if isinstance(v, list) else v) or '-'}</td></tr>"
                   for k, v in note.fields.items())
    files_html = ""
    provenance = [("Record", f"<code>{esc(vault.rel(note.path))}</code>"),
                  ("SHA-256 of the note", f"<code>{hashlib.sha256(raw).hexdigest()}</code>"),
                  ("Snapshot generated", esc(generated))]
    if note.folder is not None:
        rows = []
        own = re.compile(rf"^(1-notes/)?{re.escape(note.id)}_(MANIFEST\.sha256|snapshot_\d{{8}}\.html)$")
        for p in folder_files(note.folder):
            rel = p.relative_to(note.folder).as_posix()
            if own.match(rel):
                continue  # the snapshot and the manifest describe the folder; they are not listed in it
            rows.append(f"<tr><td>{esc(rel)}</td><td>{p.stat().st_size:,}</td></tr>")
        files_html = f"<h2>Files in this {note.kind} folder</h2><table><tr><th>path</th><th>bytes</th></tr>" + "".join(rows) + "</table>"
        if note.kind == "experiment":
            provenance.append(("Checksums of every file", f"<code>1-notes/{esc(note.id)}_MANIFEST.sha256</code> (written when the experiment is marked complete)"))
    prov_html = "<h2>Provenance</h2><table class=\"meta prov\">" + "".join(f"<tr><td>{k}</td><td>{v}</td></tr>" for k, v in provenance) + "</table>"
    sign_html = ""
    if lab["print_signatures"].strip().lower() not in ("no", "false", "0", "off", ""):
        sign_html = "<div class=sign><div>Recorded by (signature, date)</div><div>Reviewed by (signature, date)</div></div>"
    return (f"<!doctype html><html lang=en><head><meta charset=utf-8><meta name=viewport content=\"width=device-width,initial-scale=1\">"
            f"<title>{esc(note.id)} {esc(note.get('title'))}</title>"
            f"<style>{snapshot_css(lab, note.id)}</style></head><body>"
            f"<div class=lab><span><b>{esc(lab['lab_name'])}</b>{esc(''.join(', ' + x for x in (lab['department'], lab['institution']) if x))}</span>"
            f"<span>{esc(note.id)}</span></div>"
            f"<h1>{esc(note.id)} <span class=sub>{esc(note.get('title'))}</span></h1>"
            f"<table class=meta>{meta}</table>"
            f"{md_to_html(body_md, img_base='', link_ids=False, img_src=img_src)}"
            f"{files_html}{prov_html}{sign_html}"
            f"<div class=foot>Snapshot of <code>{esc(vault.rel(note.path))}</code> generated {esc(generated)} by AI_ELN. "
            f"The Markdown file is the record; this rendering is for reading, printing, and archiving.</div>"
            f"</body></html>")


def snapshot_path(note: Note, when: str) -> Path:
    return note.path.parent / f"{note.id}_snapshot_{when.replace('-', '')}.html"


def manifest_path(folder: Path, exp_id: str) -> Path:
    return folder / "1-notes" / f"{exp_id}_MANIFEST.sha256"


def hash_folder(folder: Path, exp_id: str) -> Dict[str, str]:
    """{relative path: sha256} for every file in the folder except the manifest itself."""
    out = {}
    mpath = manifest_path(folder, exp_id)
    for p in folder_files(folder):
        if p == mpath:
            continue
        h = hashlib.sha256()
        with open(p, "rb") as f:
            for chunk in iter(lambda: f.read(1 << 20), b""):
                h.update(chunk)
        out[p.relative_to(folder).as_posix()] = h.hexdigest()
    return out


def write_manifest(folder: Path, exp_id: str) -> Path:
    """sha256sum-compatible: `<hash>  <path>` per line. `sha256sum -c` can check it with no tool of ours."""
    hashes = hash_folder(folder, exp_id)
    p = manifest_path(folder, exp_id)
    write_text_lf(p, "".join(f"{h}  {rel}\n" for rel, h in sorted(hashes.items())))
    return p


def read_manifest(folder: Path, exp_id: str, strict: bool = False) -> Optional[Dict[str, str]]:
    """{path: sha256} from the manifest, or None when there is none. With strict, a manifest that is
    empty or has lines that are not `<hash>  <path>` is an error instead of being read as far as it goes."""
    p = manifest_path(folder, exp_id)
    if not p.exists():
        return None
    out = {}
    bad = 0
    text = p.read_text(encoding="utf-8", errors="replace")
    for line in (text[1:] if text.startswith("\ufeff") else text).splitlines():
        m = re.match(r"^([0-9a-f]{64})[ \t]+\*?(.+)$", line)
        if m:
            out[m.group(2)] = m.group(1)
        elif line.strip():
            bad += 1
    if strict and (bad or not out):
        raise ElnError(f"{exp_id}: the manifest is damaged ({bad} unreadable line{'s' if bad != 1 else ''}, {len(out)} "
                       "entries). Mark the experiment complete again to write a new one")
    return out


def verify_manifest(folder: Path, exp_id: str) -> Tuple[List[str], List[str], List[str]]:
    """(missing, modified, added) relative to the manifest written at completion."""
    recorded = read_manifest(folder, exp_id, strict=True)
    if recorded is None:
        raise ElnError(f"{exp_id} {NO_MANIFEST}")
    now = hash_folder(folder, exp_id)
    missing = sorted(p for p in recorded if p not in now)
    modified = sorted(p for p in recorded if p in now and now[p] != recorded[p])
    # a snapshot the tool wrote later (Save HTML snapshot) is a rendering of the note, not a change to the experiment
    later = re.compile(rf"1-notes/{re.escape(exp_id)}_snapshot_[0-9]{{8}}\.html\Z")
    added = sorted(p for p in now if p not in recorded and not later.match(p))
    return missing, modified, added


def complete_experiment(root: Path, exp_id: str, when: Optional[str] = None, force: bool = False,
                        generated: Optional[str] = None, today: Optional[str] = None) -> Dict[str, object]:
    """The close-out: check the note is finished, set status/date_completed, write a snapshot and a
    manifest, re-index. Nothing is locked; the manifest makes later changes detectable (`verify`)."""
    vault = load_vault(root)
    note = vault.by_id.get(exp_id)
    if note is None or note.kind != "experiment" or note.folder is None:
        raise ElnError(f"no experiment {exp_id}")
    # completing again refreshes the snapshot and manifest; the completion date stays unless one is given
    already = note.get("status") == "complete" and _valid_date(note.get("date_completed"))
    today = today or date.today().isoformat()
    # a date somebody wrote is kept, whatever the status was
    when = when or (note.get("date_completed") if _valid_date(note.get("date_completed")) else today)
    if not _valid_date(when):
        raise ElnError(f"date must be YYYY-MM-DD (got {when!r})")
    secs = sections(note.body)
    empty = [s for s in ("Results", "Interpretation") if section_is_empty(secs.get(s, ""))]
    if empty and not force:
        raise ElnError(f"{exp_id}: the {' and '.join(empty)} section{'s are' if len(empty) > 1 else ' is'} still empty. "
                       f"Write {'them' if len(empty) > 1 else 'it'} first, or complete anyway (force).")
    warnings: List[str] = []
    if note.get("status") == "abandoned":
        warnings.append("the status was abandoned; it is now complete")
    if _valid_date(note.get("date_started")) and when < note.get("date_started"):
        warnings.append(f"the completion date {when} is before the start date {note.get('date_started')}")
    if already and manifest_path(note.folder, exp_id).exists():
        try:
            missing, modified, added = verify_manifest(note.folder, exp_id)
            changed = [f"modified {p}" for p in modified] + [f"missing {p}" for p in missing] + [f"added {p}" for p in added]
            if changed:
                warnings.append(f"{len(changed)} file{'s' if len(changed) != 1 else ''} changed since the previous manifest "
                                f"({'; '.join(changed[:5])}{'; ...' if len(changed) > 5 else ''}). The new manifest records the current state")
        except ElnError as e:
            warnings.append(str(e))
    raw = note.get("raw_data_path")
    if raw and not re.match(r"^[A-Za-z][A-Za-z0-9+.-]*://", raw) and not raw.startswith("\\\\") \
            and not (root / raw).exists() and not Path(raw).expanduser().exists():
        warnings.append(f"raw_data_path {raw!r} was not found from this machine; fine if it is on a mounted drive, "
                        f"but make sure the data is somewhere backed up")
    set_header_field(note.path, "status", "complete")
    set_header_field(note.path, "date_completed", when)
    vault = load_vault(root)
    note = vault.by_id[exp_id]
    # completing again writes a snapshot dated the day it is made: the one written at completion stays as it was
    made = generated or (today if already else when)
    snap = snapshot_path(note, made)
    write_text_lf(snap, render_snapshot_html(vault, note, generated=made))
    manifest = write_manifest(note.folder, exp_id)
    write_index(vault, quiet=True)
    return {"snapshot": snap, "manifest": manifest, "warnings": warnings,
            "files": len(read_manifest(note.folder, exp_id) or {})}


RE_TEMPLATE_ROW = re.compile(r"[ \t]*\|[ \t]*a[ \t]*\|[ \t|]*")  # '| a | | | | | |', the first row of a new Panels table


def write_section(text: str, section: str, content: str, mode: str = "replace") -> str:
    """Replace or extend the text under one '## ' heading. Returns the new note text."""
    lines = lf_lines(text)
    wanted = section.strip().lower()
    found = [i for i, l in enumerate(lines) if l.startswith("## ") and l[3:].strip().lower() == wanted]
    if len(found) > 1 and mode != "append":
        raise ElnError(f"the note has {len(found)} sections named '{section.strip()}', so it is not clear which one to replace. "
                       "Edit the whole file and make them one")
    start = found[-1] if found else None
    if start is None:
        raise ElnError(f"the note has no '## {section.strip()}' section. Its sections are: {', '.join(sections(text))}")
    fresh = lf_lines(content.strip())
    if any(re.match(r"^#{1,2}\s", l) for l in fresh):
        raise ElnError("the text contains a line starting with '# ' or '## ', which would start a new section. "
                       "Use '### ' for a sub-heading")
    end = next((i for i in range(start + 1, len(lines)) if lines[i].startswith("## ")), len(lines))
    middle = [""] + fresh + [""]
    if mode == "append":
        kept = lines[start + 1:end]
        while kept and not kept[-1].strip():
            kept.pop()
        if "".join(kept).strip():
            if fresh and fresh[0].lstrip().startswith("|") and kept[-1].lstrip().startswith("|"):
                # rows added to a table: no empty line in between, and the empty row of the template goes
                while kept and (re.fullmatch(r"[ \t]*\|[ \t|]*", kept[-1]) or RE_TEMPLATE_ROW.fullmatch(kept[-1])):
                    kept.pop()
                middle = kept + fresh + [""]
            else:
                middle = kept + [""] + fresh + [""]
    return "\n".join(lines[:start + 1] + middle + lines[end:]).rstrip("\n") + "\n"


# --------------------------------------------------------------------------
# Adopting an older folder: it becomes an experiment record and its files move in unchanged
# --------------------------------------------------------------------------

ADOPTED_TAG = "adopted"
NOTEBOOK_TOP = set(KIND_DIR.values()) | {"Inventory", "Exports", "templates"}
RE_DATE_IN_NAME = re.compile(r"(?<!\d)((?:19|20)\d{2})[-_.]?(0[1-9]|1[0-2])[-_.]?(0[1-9]|[12]\d|3[01])(?!\d)")


def guess_from_folder_name(name: str) -> Tuple[str, str]:
    """(title, date or '') read from an old folder's name: '2019-03-04_PRMT5 western' -> ('PRMT5 western', '2019-03-04')."""
    when = ""
    m = RE_DATE_IN_NAME.search(name)
    if m and _valid_date("-".join(m.groups())):
        when = "-".join(m.groups())
        name = name[:m.start()] + " " + name[m.end():]
    return re.sub(r"[\s_]+", " ", name).strip(" -_.,"), when


def adoptable_folders(root: Path) -> List[Path]:
    """Folders in the notebook folder that are not records: anything in Experiments/ without an ID in its
    name, and other folders at the top (not offered when the notebook folder is the tool's own repository)."""
    base = Path(root).resolve()
    out = [p for p, i in record_folders(root, "experiment") if not i and not notes_of_kind(p / "1-notes", "experiment")]
    if not (root / "scripts" / "eln.py").exists():
        out += [p for p in _folders(root, base) if p.name not in NOTEBOOK_TOP and not looks_like_notebook(p)
                and not holds_records(p, RE_EXP_FOLDER, base)]
    return out


def _utc_stamp(seconds: float) -> str:
    t = datetime.fromtimestamp(int(seconds), tz=timezone.utc)
    return t.strftime("%Y-%m-%dT%H:%M:%SZ")


def adopt_folder(root: Path, source: Path, initials: str, researcher: str, title: str = "", when: str = "",
                 project: str = "", status: str = "complete", copy: bool = False,
                 today: Optional[str] = None) -> Created:
    """Make an experiment record out of an older folder. The folder goes, as it is, into the new
    experiment's 2-data_raw/ (moved, or copied with copy=True); nothing in it is renamed or changed.
    A CSV in 1-notes/ lists every file with its size and the time it was last modified."""
    require_folder(root)
    today = today or date.today().isoformat()
    if status not in ("complete", "active"):
        raise ElnError(f"status must be complete or active (got {status!r})")
    if when and not _valid_date(when):
        raise ElnError(f"date must be YYYY-MM-DD (got {when!r})")
    if Path(source).expanduser().is_symlink():
        raise ElnError(f"{source} is a link to a folder, not a folder. Adopt the folder it points to")
    src = Path(source).expanduser().resolve()
    root_r = root.resolve()
    if not src.is_dir():
        raise ElnError(f"there is no folder at {source}")
    if re.search(r"[\x00-\x1f\x7f]", src.name):
        raise ElnError("the folder's name has a line break or another control character in it. Rename the folder, then adopt it")
    if src == root_r or src in root_r.parents:
        raise ElnError(f"{src} contains the notebook itself; adopt a folder of one experiment's files")
    if looks_like_notebook(src):
        raise ElnError(f"{src.name} is a notebook (it has a notebook.md or an Experiments folder), not a folder of one "
                       "experiment's files. It was not adopted")
    held = notes_of_kind(src / "1-notes", "experiment")
    if held:
        raise ElnError(f"{src.name} is the folder of the record {read_note('experiment', held[0]).id or held[0].stem}, "
                       f"renamed by hand. Give it back a name that starts with that ID; do not adopt it")
    if root_r in src.parents:
        parts = src.relative_to(root_r).parts
        if parts[0] in NOTEBOOK_TOP and (parts[0] != "Experiments" or len(parts) < 2):
            raise ElnError(f"{'/'.join(parts)} is part of the notebook, not an older folder")
        inside = next((x for x in parts[1:] if RE_EXP_FOLDER.match(x)), None) if parts[0] == "Experiments" else None
        if inside:
            raise ElnError(f"{'/'.join(parts)} is already in an experiment record ({inside}). If it is a stray copy "
                           "with an ID in its name, rename it so the name no longer starts with an ID, then adopt it")
    if holds_records(src, RE_EXP_FOLDER, src.resolve()):
        raise ElnError(f"{src.name} holds experiment records (folders with an ID in their name). It is not one experiment's files")
    name = src.name
    found: List[Tuple[str, int, float]] = []
    for base, _dirs, names in os.walk(src):
        for fname in names:
            f = Path(base) / fname
            if f.is_symlink() or not f.is_file():
                continue
            st = f.stat()
            found.append((f.relative_to(src).as_posix(), st.st_size, st.st_mtime))
    if not found:
        raise ElnError(f"{name} has no files in it; there is nothing to adopt")
    found.sort(key=lambda r: tuple(r[0].split("/")))
    guessed_title, name_date = guess_from_folder_name(name)
    # file dates are read in UTC, like the list of files, so the record is the same wherever it is adopted
    oldest = _utc_stamp(min(r[2] for r in found))[:10]
    newest = _utc_stamp(max(r[2] for r in found))[:10]
    started = when or name_date or oldest
    started_from = "the date given" if when else "the date in the folder name" if name_date else "the oldest file date"
    finished = max(started, newest)

    result = create_experiment(root, initials, researcher, (title or "").strip() or guessed_title or name,
                               project=project, tags=ADOPTED_TAG, today=started, index=False)
    exp_id, folder = result.id, result.path.parent.parent
    listing = folder / "1-notes" / f"{exp_id}_adopted-files.csv"
    buf = io.StringIO()
    w = csv.writer(buf, lineterminator="\n")
    w.writerow(["path", "bytes", "modified"])
    for rel, size, mtime in found:
        w.writerow([f"2-data_raw/{name}/{rel}", size, _utc_stamp(mtime)])
    write_text_lf(listing, buf.getvalue())
    result.extra.append(listing)
    if started > today:
        result.warnings.append(f"date_started {started} is in the future; correct it in the header")

    dest = folder / "2-data_raw" / name
    try:
        if copy:
            shutil.copytree(src, dest, symlinks=True)
        else:
            shutil.move(str(src), str(dest))
    except OSError as e:
        raise ElnError(f"{exp_id} was created, but the files could not be {'copied' if copy else 'moved'} ({e}). "
                       f"Put what is left of {src} into {dest} by hand, or delete the folder of {exp_id} and try again.")

    shown = name.replace("`", "'")
    total = sum(r[1] for r in found)
    said = (f"Adopted on {today} from an older folder named `{shown}`. The folder was {'copied' if copy else 'moved'}, "
            f"as it was, into `2-data_raw/{shown}/`: {len(found)} file{'s' if len(found) != 1 else ''}, {total:,} bytes. "
            f"`1-notes/{exp_id}_adopted-files.csv` lists each file with its size and the time it was last modified "
            f"before that.\n\n`date_started` is {started_from}"
            + ("; `date_completed` is the newest file date" if status == "complete" else "")
            + ". Correct the header if a date or the title is wrong.")
    text = result.path.read_text(encoding="utf-8")
    if "Files" not in sections(text):
        text = text.rstrip("\n") + "\n\n## Files\n"
    text = write_section(text, "Files", said, mode="append")
    if status == "complete":
        text = write_section(text, "Results", "Not written. This record was made by adopting an older folder; see Files.")
        text = write_section(text, "Interpretation", "Not written.")
    write_text_lf(result.path, text)
    if status == "complete":
        done = complete_experiment(root, exp_id, when=finished, generated=today)
        result.extra += [done["snapshot"], done["manifest"]]
        result.warnings += done["warnings"]
    else:
        write_index(load_vault(root), quiet=True)
    return result


def cmd_adopt(args) -> int:
    config = load_config()
    root = resolve_root(args.root, config)
    require_folder(root)
    if not args.folder:
        waiting = adoptable_folders(root)
        if not waiting:
            print("No folder here is waiting to be adopted. To adopt one from somewhere else: eln.py adopt PATH")
            return 0
        print("Folders that are not records yet (adopt one with: eln.py adopt \"PATH\"):")
        for p in waiting:
            title, when = guess_from_folder_name(p.name)
            print(f"  {p.relative_to(root).as_posix()}" + (f"    title: {title}" if title else "") + (f"    date: {when}" if when else ""))
        return 0
    if len(args.folder) > 1 and (args.title or args.date):
        raise ElnError("--title and --date describe one folder; adopt the folders one at a time to use them")
    initials, researcher = resolve_person(args, config)
    for given in args.folder:
        src = Path(given).expanduser()
        if not src.is_absolute() and not src.is_dir() and (root / given).is_dir():
            src = root / given  # a path written the way the list above shows it
        result = adopt_folder(root, src, initials, researcher, title=args.title or "", when=args.date or "",
                              project=args.project or "", status=args.status, copy=args.copy)
        print(f"Adopted {Path(given).name} as {result.id}")
        print(f"  {result.path.relative_to(root).as_posix()}")
        for p in result.extra:
            print(f"  {p.relative_to(root).as_posix()}")
        for w in result.warnings:
            err(f"  warning: {w}")
    print("Open the note and write what the experiment was for. The dates and title were guessed; correct them if needed.")
    return 0


def cmd_render(args) -> int:
    root = resolve_root(args.root)
    vault = load_vault(root)
    note = vault.by_id.get(args.id)
    if note is None:
        raise ElnError(f"no note {args.id}")
    when = date.today().isoformat()
    out = Path(args.out) if args.out else snapshot_path(note, when)
    write_text_lf(out, render_snapshot_html(vault, note, generated=when))
    print(f"Wrote {vault.rel(out) if args.out is None else out}")
    if args.open:
        open_path(out)
    return 0


def cmd_complete(args) -> int:
    root = resolve_root(args.root)
    r = complete_experiment(root, args.id, when=args.date, force=args.force)
    vault = load_vault(root)
    print(f"{args.id} is complete.")
    print(f"  {vault.rel(r['snapshot'])}  (self-contained HTML; print it to PDF for LabArchives)")
    print(f"  {vault.rel(r['manifest'])}  ({r['files']} files hashed; `eln.py verify {args.id}` detects later changes)")
    for w in r["warnings"]:
        err(f"  warning: {w}")
    if args.open:
        open_path(r["snapshot"])
    return 0


NO_MANIFEST_COMPLETE = "is complete, but there is no manifest to compare with. Mark it complete again to write one"
NO_MANIFEST = "has no manifest yet (one is written when the experiment is marked complete)"


def cmd_verify(args) -> int:
    root = resolve_root(args.root)
    vault = load_vault(root)
    if args.id:
        targets = [vault.by_id.get(args.id)]
        if targets[0] is None or targets[0].kind != "experiment":
            raise ElnError(f"no experiment {args.id}")
    else:
        targets = [n for n in vault.notes["experiment"] if n.folder and n.id
                   and (manifest_path(n.folder, n.id).exists() or n.get("status") == "complete")]
        if not targets:
            print("No experiment has a manifest yet (manifests are written by `eln.py complete`).")
            return 0
    drift = 0
    for n in targets:
        if not manifest_path(n.folder, n.id).exists():
            print(f"{n.id}: {NO_MANIFEST_COMPLETE if n.get('status') == 'complete' else NO_MANIFEST}")
            drift += 1
            continue
        try:
            missing, modified, added = verify_manifest(n.folder, n.id)
        except ElnError as e:
            print(f"{n.id}: {e}")
            drift += 1
            continue
        if not (missing or modified or added):
            print(f"{n.id}: OK, all {len(read_manifest(n.folder, n.id) or {})} files match the manifest")
            continue
        drift += 1
        print(f"{n.id}: changed since completion")
        for p in modified:
            print(f"  modified  {p}")
        for p in missing:
            print(f"  missing   {p}")
        for p in added:
            print(f"  added     {p}")
    if drift:
        print("Changes after completion are allowed; re-run `eln.py complete ID` to refresh the snapshot and manifest.")
    return 1 if drift else 0


# --------------------------------------------------------------------------
# The .eln archive: RO-Crate 1.1 in a ZIP, per TheELNConsortium/TheELNFileFormat.
# Importable by eLabFTW, RSpace, Kadi4Mat, PASTA, SampleDB, OpenSemanticLab, SciLog.
# --------------------------------------------------------------------------

ELN_MEDIA_TYPE = "application/vnd.eln+zip"


def _person_node(name: str) -> Dict[str, str]:
    parts = (name or "").strip().split()
    given, family = (" ".join(parts[:-1]), parts[-1]) if len(parts) > 1 else ("", parts[0] if parts else "unknown")
    slug = re.sub(r"[^A-Za-z0-9]+", "-", (name or "unknown").strip()).strip("-").lower() or "unknown"
    return {"@id": f"#person-{slug}", "@type": "Person", "name": (name or "unknown").strip(),
            "givenName": given, "familyName": family}


def build_eln(vault: Vault, experiments: List[Note], related: bool = True, today: Optional[date] = None,
              publisher: Optional[str] = None, publisher_url: Optional[str] = None,
              root_name: Optional[str] = None, everything: bool = False, project: str = "") -> bytes:
    """Bytes of a .eln archive containing the selected experiments (whole folders) plus, if related,
    the protocols, samples, and projects they reference (their notes) and the figures and manuscripts
    that use them (whole folders). root_name should match the
    archive's filename stem, as the specification prefers."""
    today = today or date.today()
    lab = load_lab(vault.root)
    publisher = publisher or f"{record_title(lab)} (AI_ELN)"
    publisher_url = publisher_url if publisher_url is not None else (lab["repository_url"] or lab["lab_url"])
    stamp = today.strftime("%Y%m%d")
    root_name = re.sub(r"[^A-Za-z0-9._-]+", "-", root_name or f"ai-eln-export-{stamp}").strip("-") or "eln-export"
    notes: List[Note] = list(experiments) + (related_notes(vault, experiments, everything, project) if related else [])

    persons: Dict[str, Dict[str, str]] = {}
    graph: List[Dict] = []
    parts: List[Dict[str, str]] = []
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as zf:
        for n in notes:
            ds_dir = f"./{n.kind}s/{n.id}/"
            if n.folder is not None:   # an experiment, a figure, or a manuscript: the whole folder
                files = [(p, p.relative_to(n.folder).as_posix()) for p in export_files(n, everything)]
                note_rel = n.path.relative_to(n.folder).as_posix()
            else:
                files = [(n.path, n.path.name)]
                note_rel = n.path.name
            file_nodes = []
            latest = ""
            for p, rel in files:
                data = p.read_bytes()
                arc = f"{root_name}/{n.kind}s/{n.id}/{rel}"
                zf.writestr(arc, data)
                mtime = date.fromtimestamp(p.stat().st_mtime).isoformat()
                latest = max(latest, mtime)
                mime, _ = mimetypes.guess_type(p.name)
                file_nodes.append({
                    "@id": ds_dir + rel, "@type": "File", "name": p.name,
                    "encodingFormat": mime or "application/octet-stream",
                    "contentSize": str(len(data)), "sha256": hashlib.sha256(data).hexdigest(),
                    "dateModified": mtime,
                })
            who = n.get("researcher") or n.get("lead") or n.get("lead_author") or "unknown"
            person = _person_node(who)
            persons.setdefault(person["@id"], person)
            _, body_md, _ = split_front_matter(n.path.read_text(encoding="utf-8", errors="replace"))
            img_base = os.path.dirname(note_rel)
            keywords = [n.kind] + n.get_list("tags") + n.get_list("experiment_type") + n.get_list("project")
            dataset = {
                "@id": ds_dir, "@type": "Dataset",
                "name": f"{n.id} {n.get('title')}".strip(), "identifier": n.id,
                "author": {"@id": person["@id"]},
                "dateCreated": n.get("date_started") or n.get("date_created") or n.get("version") or latest,
                "dateModified": n.get("date_completed") or latest,
                "keywords": ", ".join(k for k in keywords if k),
                "text": md_to_html(body_md, img_base=img_base, link_ids=False, img_src=lambda rel: rel),
                "hasPart": [{"@id": f["@id"]} for f in file_nodes],
            }
            if n.get("status"):
                dataset["creativeWorkStatus"] = n.get("status")
            graph.append(dataset)
            graph.extend(file_nodes)
            parts.append({"@id": ds_dir})

        descriptor = {
            "@id": "ro-crate-metadata.json", "@type": "CreativeWork",
            "about": {"@id": "./"}, "conformsTo": {"@id": "https://w3id.org/ro/crate/1.1"},
            "dateCreated": today.isoformat(), "sdPublisher": {"@id": "#publisher"},
            "version": "1.0",
        }
        root_ds = {"@id": "./", "@type": "Dataset", "name": publisher, "datePublished": today.isoformat(),
                   "hasPart": parts}
        org = {"@id": "#publisher", "@type": "Organization", "name": publisher, "url": publisher_url}
        crate = {"@context": "https://w3id.org/ro/crate/1.1/context",
                 "@graph": [descriptor, root_ds, org] + graph + list(persons.values())}
        zf.writestr(f"{root_name}/ro-crate-metadata.json", json.dumps(crate, indent=2, ensure_ascii=False))
    return buf.getvalue()


# --------------------------------------------------------------------------
# init
# --------------------------------------------------------------------------

POINTER_AGENTS_MD = """\
# Agent instructions: lab research record

This folder is a lab notebook kept as plain files: experiments, samples, protocols, projects, figures and
manuscripts. `notebook.md` says whose it is. The tools and the full rules are in the AI_ELN repository
(scripts/eln.py, AGENTS.md, docs/CONVENTIONS.md). Read those before changing anything here.

Create records only with the tools, never by making folders or files by hand. Never edit files in
`2-data_raw/`. Cite the experiment ID for any statement about a result. `Exports/` holds copies: do not cite
or edit them. Other folders here are not records until the adopt tool makes them one.
"""


def notebook_agents_md() -> str:
    """The AGENTS.md a notebook gets with init --agents: the same text the browser page writes (the conventions in
    one screen, kept in docs/app/lib/conventions.js). No paths of this computer go into it: the folder syncs."""
    try:
        js = (REPO_ROOT / "docs" / "app" / "lib" / "conventions.js").read_text(encoding="utf-8")
        site = re.search(r"export const SITE = '([^']*)'", js).group(1)
        text = re.search(r"export const CONVENTIONS_SUMMARY = `(.*?)`;", js, re.S).group(1)
        return "# Agent instructions: lab research record\n\n" + text.replace("${SITE}", site)
    except (OSError, AttributeError):
        return POINTER_AGENTS_MD


def cmd_init(args) -> int:
    config = load_config()
    interactive = sys.stdin.isatty() and not args.yes
    initials = (args.initials or config.get("initials") or "")
    researcher = (args.researcher or config.get("researcher") or "")
    root_in = args.root or os.environ.get("AI_ELN_ROOT") or config.get("root") or ""
    if interactive:
        print("AI_ELN setup. Press Enter to keep a default.")
        initials = _prompt("Your initials (three letters, e.g. JSR)", initials)
        researcher = _prompt("Your full name", researcher)
        root_in = _prompt("Where should Experiments/ etc. live? (blank = this repo)", root_in)
    initials = initials.strip().upper()
    if not initials or not RE_INITIALS.match(initials):
        raise ElnError("initials are required: 2-4 letters, e.g. --initials JSR")
    researcher = researcher.strip() or initials
    root = Path(root_in).expanduser().resolve() if root_in.strip() else REPO_ROOT
    protocols = config.get("protocols", "")
    if args.protocols is not None:
        protocols = str(Path(args.protocols).expanduser().resolve()) if args.protocols.strip() else ""
        if protocols and not Path(protocols).is_dir():
            raise ElnError(f"there is no folder {protocols}")
    papers = config.get("papers", "")
    if args.papers is not None:
        papers = str(Path(args.papers).expanduser().resolve()) if args.papers.strip() else ""
        if papers and not Path(papers).is_dir():
            raise ElnError(f"there is no folder {papers}")

    # the folder is checked and set up first: a refusal leaves the saved settings as they were
    root.mkdir(parents=True, exist_ok=True)  # init is the one command that may create the notebook folder
    ensure_vault_dirs(root, start=True)
    if root != REPO_ROOT:
        set_notebook_owner(root, researcher, initials)
        book, owner = notebook_person(root)
        if book and book != initials:
            err(f"  note: notebook.md in {root} says this notebook belongs to {owner or book} ({book}). It was not "
                f"changed, and records made there get {book} IDs. Edit notebook.md if that is wrong.")
    if args.agents and root != REPO_ROOT and not (root / "AGENTS.md").exists():
        write_text_lf((root / "AGENTS.md"), notebook_agents_md())
    if getattr(args, "keep_settings", False):
        print(f"Set up the notebook of {researcher} ({initials}) at {root}")
        print("  This computer's own settings were left as they are. To work in that notebook, name it with --root.")
        return 0
    before = (config.get("initials"), config.get("researcher"), config.get("root"))
    data = {"initials": initials, "researcher": researcher}
    if root != REPO_ROOT:
        data["root"] = str(root)
    if protocols:
        data["protocols"] = protocols
    if papers:
        data["papers"] = papers
    p = save_config(data)
    print(f"Saved {p}")
    if before[0] and (before[0] != initials or (before[2] or "") != data.get("root", "")):
        err(f"  note: this computer's settings were {before[1] or before[0]} ({before[0]}), notebook "
            f"{before[2] or REPO_ROOT}. They now name the person and notebook below. To start a notebook for "
            "someone else without changing your own settings, use init --keep-settings.")
    if len(initials) == 2:
        err(f"  note: {SHORT_INITIALS}")
    print(f"  initials:   {initials}")
    print(f"  researcher: {researcher}")
    print(f"  root:       {root}{'' if root != REPO_ROOT else '  (this repo)'}")
    if protocols:
        print(f"  protocols:  {protocols}  ({len({pid for pid, _ in protocol_files(root)})} in it and in Protocols/)")
    if papers:
        print(f"  papers:     {papers}  (PDFs, read by the browser page and by AI assistants)")
    print("Next: python3 scripts/eln.py new experiment --title \"what you're doing today\"")
    return 0


# --------------------------------------------------------------------------
# CLI
# --------------------------------------------------------------------------

def cmd_validate(args) -> int:
    require_folder(resolve_root(args.root))
    vault = load_vault(resolve_root(args.root))
    issues = validate_vault(vault)
    return print_issues(vault, issues, args.strict)


def cmd_index(args) -> int:
    root = resolve_root(args.root)
    if root.is_dir() and holds_notebooks(root):
        for name in notebooks_inside(root):
            if not args.quiet:
                print(f"{name}:")
            write_index(load_vault(root / name), quiet=args.quiet)
        wrote = write_lab_contents(root, create=True)
        if wrote is None:
            raise ElnError(f"{root / CONTENTS_FILE} was not made by this tool, so it was left as it is. Rename it, then run this again.")
        if not args.quiet:
            print(f"{'Wrote' if wrote else 'Up to date'} {root / CONTENTS_FILE} (everyone's records)")
        return 0
    vault = load_vault(root)
    write_index(vault, quiet=args.quiet)
    _say_left_out(vault)
    return 0


def _say_left_out(vault: Vault) -> None:
    left = [vault.rel(n.path) for n in vault.all_notes() if not n.id]
    if left:
        err(f"note: {len(left)} note{'s are' if len(left) != 1 else ' is'} left out because the header cannot be read "
            f"({', '.join(left[:3])}{', ...' if len(left) > 3 else ''}). Run validate to see why.")


def build_parser() -> argparse.ArgumentParser:
    root_help = "the notebook folder (default: $AI_ELN_ROOT, then the one saved by init, then the folder the tools are in)"
    # --root is accepted both before and after the subcommand. SUPPRESS on the per-command copy
    # keeps argparse from overwriting a value given before the subcommand with None.
    common = argparse.ArgumentParser(add_help=False)
    common.add_argument("--root", default=argparse.SUPPRESS, help=root_help)

    p = argparse.ArgumentParser(
        prog="eln.py", description="The one tool for the lab research record. See docs/CONVENTIONS.md.",
        formatter_class=argparse.RawDescriptionHelpFormatter,
        epilog="examples:\n"
               "  eln.py init\n"
               "  eln.py new experiment --title \"SNRPB chromatin retention after PRMT5i\" --project PRMT5-ChromatinRelease --protocol P_WesternBlot\n"
               "  eln.py new sample --type plasmid --title \"pcDNA3-FLAG-SNRPB\"\n"
               "  eln.py new figure --title \"SNRPB stays on chromatin\" --experiments JSRe0002,JSRe0003\n"
               "  eln.py new manuscript --name SNRPB-chromatin --figures JSRf0001,JSRf0002\n"
               "  eln.py number M_SNRPB-chromatin      # write Figure 1, Figure 2, ... into the figure notes\n"
               "  eln.py trace M_SNRPB-chromatin       # figures, panels, experiments, and what is not ready\n"
               "  eln.py submit M_SNRPB-chromatin --journal eLife\n"
               "  eln.py validate --strict\n"
               "  eln.py find --status active --tag meeting\n"
               "  eln.py --root sandbox/alex find --text SNRPB      # --root works before or after the command\n"
               "  eln.py export --project PRMT5-ChromatinRelease --out brief.md\n")
    p.add_argument("--version", action="version", version=f"eln.py {__version__}")
    p.add_argument("--root", default=None, help=root_help)
    sub = p.add_subparsers(dest="command", metavar="command")

    s = sub.add_parser("init", parents=[common], help="one-time setup: your initials, name, and where files live")
    s.add_argument("--initials", help="2-4 letters, three recommended, e.g. JSR")
    s.add_argument("--researcher", help="full name")
    s.add_argument("--protocols", metavar="FOLDER", help="a folder of protocols kept as plain files (Word, PDF...), to use as they are; "
                                                         "'' to stop using it")
    s.add_argument("--papers", metavar="FOLDER", help="a folder of PDFs of published papers, to use as they are; '' to stop using it")
    s.add_argument("--yes", action="store_true", help="do not prompt; use flags and existing config only")
    s.add_argument("--agents", action="store_true",
                   help="also write AGENTS.md, which tells an AI tool opened in the folder how the notebook works")
    s.add_argument("--keep-settings", dest="keep_settings", action="store_true",
                   help="set up the notebook folder for the person named, without making it this computer's default "
                        "(for starting a notebook for someone else)")
    s.set_defaults(func=cmd_init)

    n = sub.add_parser("new", help="create an experiment, sample, protocol, project, figure, or manuscript")
    nsub = n.add_subparsers(dest="kind", metavar="kind")

    wizard = argparse.ArgumentParser(add_help=False)
    wizard.add_argument("-i", "--interactive", action="store_true",
                        help="ask questions instead of requiring flags (what the double-click launchers use)")
    wizard.add_argument("--open", action="store_true", help="open the new note in your default editor")
    wizard.add_argument("--no-index", action="store_true", help=argparse.SUPPRESS)
    wizard.add_argument("--dry-run", action="store_true",
                        help="run every check and print the ID and the names it would get; write nothing")

    e = nsub.add_parser("experiment", parents=[common, wizard], help="new experiment (assigns the next ID for you)")
    e.add_argument("--title")
    e.add_argument("--initials", help="only for the first record in a notebook that names no owner yet")
    e.add_argument("--researcher", help="the full name that goes with --initials")
    e.add_argument("--project", help="project ID(s), comma-separated")
    e.add_argument("--type", dest="exp_type", help="experiment type(s), e.g. WesternBlot")
    e.add_argument("--protocol", help="protocol ID(s), e.g. P_WesternBlot; a snapshot is copied into 1-notes/")
    e.add_argument("--samples", help="sample ID(s), comma-separated")
    e.add_argument("--related", help="related experiment ID(s), comma-separated")
    e.add_argument("--notebook", help="physical notebook page, e.g. NB02-153")
    e.add_argument("--tags", help="tags, comma-separated (use 'meeting' to flag for lab meeting)")
    e.add_argument("--raw-data-path", help="where raw data lives if not in 2-data_raw/")
    e.set_defaults(func=cmd_new_experiment)

    sm = nsub.add_parser("sample", parents=[common, wizard], help="new sample record (plasmid, oligo, antibody, ...)")
    sm.add_argument("--type", dest="sample_type",
                    help="one of: " + ", ".join(f"{v} ({k})" for k, v in SAMPLE_LETTERS.items()))
    sm.add_argument("--title")
    sm.add_argument("--initials")
    sm.add_argument("--source")
    sm.add_argument("--storage", help="freezer / box / position")
    sm.add_argument("--tags")
    sm.set_defaults(func=cmd_new_sample)

    pr = nsub.add_parser("protocol", parents=[common, wizard], help="new living protocol file")
    pr.add_argument("--name", help="e.g. WesternBlot -> Protocols/P_WesternBlot.md")
    pr.add_argument("--title")
    pr.add_argument("--tags")
    pr.set_defaults(func=cmd_new_protocol)

    pj = nsub.add_parser("project", parents=[common, wizard], help="new project page")
    pj.add_argument("--id", dest="project_id", help="e.g. PRMT5-ChromatinRelease")
    pj.add_argument("--title")
    pj.add_argument("--lead")
    pj.add_argument("--tags")
    pj.set_defaults(func=cmd_new_project)

    ms = nsub.add_parser("manuscript", parents=[common, wizard],
                         help="new manuscript record: the figures in order, what each claim rests on, every submission")
    ms.add_argument("--name", help="short name, e.g. SNRPB-chromatin (the ID becomes M_SNRPB-chromatin)")
    ms.add_argument("--title", help="working title")
    ms.add_argument("--lead-author", dest="lead_author", help="default: the owner of this notebook")
    ms.add_argument("--authors", help="comma-separated")
    ms.add_argument("--project", help="project ID(s), comma-separated")
    ms.add_argument("--figures", help="figure IDs in order, comma-separated: the first is Figure 1")
    ms.add_argument("--supplementary", help="supplementary figure IDs in order, comma-separated")
    ms.add_argument("--journal")
    ms.add_argument("--tags")
    ms.set_defaults(func=cmd_new_manuscript)

    fg = nsub.add_parser("figure", parents=[common, wizard],
                         help="new figure record: an assembled figure for a paper, grant, or talk, and where its panels came from")
    fg.add_argument("--title")
    fg.add_argument("--initials", help="only for the first record in a notebook that names no owner yet")
    fg.add_argument("--researcher", help="the full name that goes with --initials")
    fg.add_argument("--project", help="project ID(s), comma-separated")
    fg.add_argument("--experiments", help="the experiment ID(s) the panels come from, comma-separated")
    fg.add_argument("--label", help="what it is called where it is used, e.g. \"Figure 2\"")
    fg.add_argument("--target", help="where it is going: a journal, a grant, a talk")
    fg.add_argument("--tools", help="what it is made with, comma-separated: R, Prism, Illustrator, ...")
    fg.add_argument("--tags")
    fg.set_defaults(func=cmd_new_figure)

    v = sub.add_parser("validate", parents=[common], help="check every note and folder against docs/CONVENTIONS.md")
    v.add_argument("--strict", action="store_true", help="treat warnings as errors")
    v.set_defaults(func=cmd_validate)

    i = sub.add_parser("index", parents=[common], help="regenerate Contents.html and Inventory/*.csv from the notes; for a folder of several notebooks, all of them and one list of everyone's records")
    i.add_argument("--quiet", action="store_true")
    i.set_defaults(func=cmd_index)

    f = sub.add_parser("find", parents=[common], help="list notes matching filters")
    f.add_argument("--kind", choices=KINDS, default="experiment")
    f.add_argument("--project")
    f.add_argument("--status")
    f.add_argument("--researcher", help="substring, case-insensitive")
    f.add_argument("--tag")
    f.add_argument("--sample", help="experiments that used this sample ID")
    f.add_argument("--protocol", help="experiments that used this protocol ID")
    f.add_argument("--type", dest="exp_type", help="experiment type")
    f.add_argument("--experiment", help="with --kind figure: figures that use this experiment ID")
    f.add_argument("--figure", help="with --kind manuscript: manuscripts that list this figure ID")
    f.add_argument("--text", help="substring in title or body, case-insensitive")
    f.add_argument("--ids", action="store_true", help="print IDs only")
    f.add_argument("--json", action="store_true", help="print full header fields as JSON")
    f.set_defaults(func=cmd_find)

    ad = sub.add_parser("adopt", parents=[common],
                        help="make an experiment record from an older folder; its files move in unchanged")
    ad.add_argument("folder", nargs="*", help="the old folder(s). With none, list the folders in the notebook that are not records yet")
    ad.add_argument("--title", help="title for the record (default: read from the folder name)")
    ad.add_argument("--date", help="start date, YYYY-MM-DD (default: a date in the folder name, else the oldest file date)")
    ad.add_argument("--project", help="project ID(s), comma-separated")
    ad.add_argument("--status", choices=["complete", "active"], default="complete",
                    help="complete (default) also writes the snapshot and the manifest of file hashes")
    ad.add_argument("--copy", action="store_true", help="copy the folder and leave the original where it is (default: move it)")
    ad.add_argument("--initials", help="only for the first record in a notebook that names no owner yet")
    ad.add_argument("--researcher", help="the full name that goes with --initials")
    ad.set_defaults(func=cmd_adopt)

    rn = sub.add_parser("render", parents=[common], help="write one note as a self-contained HTML file (images embedded)")
    rn.add_argument("id", metavar="ID")
    rn.add_argument("--out", help="the file to write (default: {ID}_snapshot_{date}.html next to the note)")
    rn.add_argument("--open", action="store_true")
    rn.set_defaults(func=cmd_render)

    cp = sub.add_parser("complete", parents=[common],
                        help="close out an experiment: set status and date, write an HTML snapshot and a sha256 manifest")
    cp.add_argument("id", metavar="ID")
    cp.add_argument("--date", help="completion date YYYY-MM-DD (default: today)")
    cp.add_argument("--force", action="store_true", help="complete even if Results or Interpretation are empty")
    cp.add_argument("--open", action="store_true", help="open the snapshot afterwards")
    cp.set_defaults(func=cmd_complete)

    vf = sub.add_parser("verify", parents=[common],
                        help="list the files of completed experiments that were changed, removed or added since the "
                             "checksums were written at completion. Exit status 1 when there are any")
    vf.add_argument("id", nargs="?", metavar="ID", help="one experiment (default: every experiment with a manifest)")
    vf.set_defaults(func=cmd_verify)

    tr = sub.add_parser("trace", parents=[common],
                        help="a manuscript's figures, panels and experiments, and what is not ready")
    tr.add_argument("id", metavar="ID", help="a manuscript ID, e.g. M_SNRPB-chromatin")
    tr.add_argument("--out", help="write to a file instead of stdout")
    tr.set_defaults(func=cmd_trace)

    nm = sub.add_parser("number", parents=[common],
                        help="write 'Figure 1', 'Figure 2', ... into the figure notes, in the order the manuscript lists them")
    nm.add_argument("id", metavar="ID", help="a manuscript ID")
    nm.set_defaults(func=cmd_number)

    sb = sub.add_parser("submit", parents=[common],
                        help="record a submission of a manuscript: a folder for the files as sent, and the date")
    sb.add_argument("id", metavar="ID", help="a manuscript ID")
    sb.add_argument("--journal", help="default: the journal in the manuscript's header")
    sb.add_argument("--date", help="YYYY-MM-DD (default: today)")
    sb.set_defaults(func=cmd_submit)

    r = sub.add_parser("report", parents=[common], help="Markdown brief for lab meeting")
    r.add_argument("--out", help="write to a file instead of stdout")
    r.add_argument("--open", action="store_true", help="write to Inventory/meeting-brief_<date>.md and open it")
    r.add_argument("--days", type=int, default=30, help="window for 'recently completed'")
    r.set_defaults(func=cmd_report)

    x = sub.add_parser("export", parents=[common],
                       help="bundle notes: one Markdown file for an AI chat, a folder of plain files, or a .eln archive")
    x.add_argument("--project", help="every experiment in this project")
    x.add_argument("--experiment", nargs="+", metavar="ID", help="specific experiment ID(s)")
    x.add_argument("--status", help="every experiment with this status")
    x.add_argument("--all", action="store_true", help="every experiment")
    x.add_argument("--no-related", action="store_true", help="only the chosen experiments: leave out the protocols, samples and projects they "
                                                              "refer to and the figures and manuscripts that use them")
    x.add_argument("--format", choices=["md", "folder", "eln"], default="md",
                   help="md: one Markdown file to paste into a chat (default); folder: a folder of plain files "
                        "(the notes, their data files, a README, and an index) in Exports/; eln: a .eln archive "
                        "(RO-Crate) that eLabFTW, RSpace, Kadi4Mat, PASTA, SampleDB, OpenSemanticLab, and SciLog import")
    x.add_argument("--no-raw", action="store_true", help="with --format folder: leave out what is in 2-data_raw/")
    x.add_argument("--out", help="write to this file (or, with --format folder, this folder) instead of the default")
    x.add_argument("-i", "--interactive", action="store_true", help="ask what to export")
    x.add_argument("--open", action="store_true", help="write to Inventory/export_<scope>_<date>.md and open it")
    x.set_defaults(func=cmd_export)
    return p


def lenient_console() -> None:
    """Never crash on a title with a character the console can't show (older Windows consoles)."""
    for stream in (sys.stdout, sys.stderr):
        if hasattr(stream, "reconfigure"):
            try:
                # into a file or a pipe the text is UTF-8 on every system, as the notes are; a console keeps its own encoding
                if stream.isatty():
                    stream.reconfigure(errors="replace")
                else:
                    stream.reconfigure(encoding="utf-8", errors="replace")
            except (ValueError, OSError):
                pass


def _case_hint(args) -> str:
    """When an ID was typed with other capitals than the record has, say which record was probably meant."""
    try:
        given = [x for x in [getattr(args, "id", None)] + list(getattr(args, "experiment", None) or []) if isinstance(x, str)]
        if not given:
            return ""
        known = {i.lower(): i for i in load_vault(resolve_root(getattr(args, "root", None))).by_id}
        meant = [known[x.lower()] for x in given if x.lower() in known and known[x.lower()] != x]
        return f" (IDs are written exactly; did you mean {', '.join(meant)}?)" if meant else ""
    except Exception:  # a hint must never hide the error it belongs to
        return ""


def main(argv: Optional[List[str]] = None) -> int:
    lenient_console()
    parser = build_parser()
    args = parser.parse_args(argv)
    if not getattr(args, "func", None):
        if getattr(args, "command", None) == "new":
            try:
                parser.parse_args(["new", "--help"])  # prints the kinds, then exits
            except SystemExit:
                pass
            return 2
        parser.print_help()
        return 2
    try:
        if getattr(args, "command", None) != "init":
            # every command but init needs a notebook that is there: a mistyped path must not read as "nothing found"
            root = resolve_root(getattr(args, "root", None))
            if args.command != "index" or not root.is_dir() or not holds_notebooks(root):  # index also takes a folder of notebooks
                require_folder(root)
        return args.func(args)
    except ElnError as e:
        message = str(e)
        if getattr(args, "command", None) == "complete":
            message = message.replace("complete anyway (force)", "pass --force to complete anyway")
        err(f"error: {message}{_case_hint(args)}")
        return 1
    except BrokenPipeError:
        # the reader went away (output piped to `head`): nothing is wrong
        try:
            sys.stdout = open(os.devnull, "w")
        except OSError:
            pass
        return 0
    except OSError as e:
        where = f": {e.filename}" if e.filename else ""
        err(f"error: {e.strerror or e}{where}. Is the folder there, synced, and not read-only? Are the names too long?")
        return 1


if __name__ == "__main__":
    sys.exit(main())
