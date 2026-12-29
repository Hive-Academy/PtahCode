"""Shared helpers for the Stage A tool-call pilot dataset pipeline.

Run every script with `python3 -I` (transcripts and sqlite rows are untrusted data).
"""
import json
import os
import pathlib
import re

SCRIPT_VERSION = "stage-a-pilot-1.0"

# Repo root markers are constructed at runtime to be portable. The environment
# variable WORKSPACE_ROOT or git rev-parse can override, but for standalone
# execution we default to reasonable patterns. The goal is to redact local paths
# from tool outputs without hardcoding specific home directory paths.
def build_repo_root_markers():
    markers = []
    # Try to find the workspace root via WORKSPACE_ROOT env var
    if "WORKSPACE_ROOT" in os.environ:
        ws = os.environ["WORKSPACE_ROOT"]
        markers.append(ws.rstrip("/") + "/.claude-worktrees/")
        markers.append(ws)
    # Try to find it by looking for PtahCode/.claude-worktrees in parent of current script
    script_dir = pathlib.Path(__file__).resolve().parent
    for parent in script_dir.parents:
        if parent.name == "PtahCode" and (parent / ".claude-worktrees").exists():
            markers.append(str(parent / ".claude-worktrees") + "/")
            markers.append(str(parent))
            break
    # Always add a generic pattern for paths like ~/.claude/projects/...
    # (redacted by string instead of hardcoded home)
    if not markers:
        markers.append(".claude-worktrees/")
    return markers


REPO_ROOT_MARKERS = build_repo_root_markers()

EMAIL_RE = re.compile(r"[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}")
BEARER_RE = re.compile(r"\bBearer\s+([A-Za-z0-9._\-]{10,})", re.IGNORECASE)
JWT_RE = re.compile(r"\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b")
API_KEY_RE = re.compile(
    r"\b(sk-[A-Za-z0-9]{16,}|sk-ant-[A-Za-z0-9_-]{16,}|ghp_[A-Za-z0-9]{20,}|"
    r"AIza[A-Za-z0-9_-]{20,}|xox[baprs]-[A-Za-z0-9-]{10,})\b"
)
# A generic long run of base64-looking characters, not already caught above. "-" and "/" are
# excluded from the class on purpose: slugs ("chore-credential-test-main-8cc17e530c38") and
# URL/file paths ("github.com/Hive-Academy/PtahCode/pull/1835") are not secrets, and dropping
# those separators makes the regex stop at each path/slug boundary instead of matching the
# whole thing as one "random" token.
HIGH_ENTROPY_RE = re.compile(r"\b[A-Za-z0-9+_]{40,}={0,2}\b")
PURE_HEX_RE = re.compile(r"^[0-9a-fA-F]{32,64}$")

TOOL_RESULT_CAP = 3000


def redact_text(text, counts):
    """Redact secrets in `text`, bump `counts` (a dict) per category, return new text."""
    if not isinstance(text, str) or not text:
        return text

    def _sub(pattern, label, s):
        def repl(_m):
            counts[label] = counts.get(label, 0) + 1
            return f"[REDACTED_{label}]"

        return pattern.sub(repl, s)

    text = _sub(JWT_RE, "JWT", text)
    text = _sub(API_KEY_RE, "API_KEY", text)

    def repl_bearer(m):
        token = m.group(1)
        # Reject plain English words ("bearer credential", "bearer token") that happen to be
        # 10+ letters: a real bearer token almost always has a digit in it.
        if not any(ch.isdigit() for ch in token):
            return m.group(0)
        counts["BEARER_TOKEN"] = counts.get("BEARER_TOKEN", 0) + 1
        return "Bearer [REDACTED_BEARER_TOKEN]"

    text = BEARER_RE.sub(repl_bearer, text)
    text = _sub(EMAIL_RE, "EMAIL", text)

    # High-entropy generic tokens: only count ones not already replaced (avoid double count).
    def repl_entropy(m):
        s = m.group(0)
        if "[REDACTED_" in s:
            return s
        if PURE_HEX_RE.match(s):
            # A git commit SHA or a content hash, not a credential: keep it.
            return s
        # A real random secret has mixed case and digits; an identifier or a run of words
        # glued by underscores (a path component, a constant name) usually does not.
        has_digit = any(ch.isdigit() for ch in s)
        has_upper = any(ch.isupper() for ch in s)
        has_lower = any(ch.islower() for ch in s)
        if not (has_digit and has_upper and has_lower):
            return s
        counts["HIGH_ENTROPY"] = counts.get("HIGH_ENTROPY", 0) + 1
        return "[REDACTED_HIGH_ENTROPY]"

    text = HIGH_ENTROPY_RE.sub(repl_entropy, text)
    return normalize_paths(text)


def normalize_paths(text):
    if not isinstance(text, str) or not text:
        return text
    for marker in REPO_ROOT_MARKERS:
        if marker in text:
            text = re.sub(re.escape(marker) + r"[^/\s\"']*", "/workspace", text)
    return text


def truncate_tool_result(text, cap=TOOL_RESULT_CAP):
    """Cap long tool_result text as head + tail + a truncation marker. Never used on arguments."""
    if not isinstance(text, str) or len(text) <= cap:
        return text, False
    head_len = cap * 2 // 3
    tail_len = cap - head_len
    head = text[:head_len]
    tail = text[-tail_len:]
    marker = f"\n[truncated {len(text) - head_len - tail_len} chars]\n"
    return head + marker + tail, True


BASH_DROP_PATTERNS = [
    re.compile(r"^\s*cat\b"),
    re.compile(r"^\s*grep\b"),
    re.compile(r"^\s*find\b"),
    re.compile(r"\bpython3?\s+-c\b"),
    re.compile(r"<<\s*['\"]?EOF"),
    re.compile(r"<<-?\s*['\"]?[A-Za-z_]+['\"]?\s*$", re.MULTILINE),
]


def bash_command_is_dropped(command):
    """True if a Bash call should be dropped per the pipeline's selection rules."""
    if not isinstance(command, str):
        return False
    segments = re.split(r"&&|\|\||;|\|", command)
    for seg in segments:
        seg = seg.strip()
        for pat in BASH_DROP_PATTERNS:
            if pat.search(seg):
                return True
    return False


def anthropic_tool_to_openai(tool):
    return {
        "type": "function",
        "function": {
            "name": tool["name"],
            "description": tool.get("description", ""),
            "parameters": tool.get("input_schema", {"type": "object", "properties": {}}),
        },
    }


def load_jsonl(path):
    with open(path, "r", encoding="utf-8", errors="replace") as fh:
        for line in fh:
            line = line.strip()
            if not line:
                continue
            try:
                yield json.loads(line)
            except json.JSONDecodeError:
                continue


def write_jsonl(path, rows):
    with open(path, "w", encoding="utf-8") as fh:
        for row in rows:
            fh.write(json.dumps(row, ensure_ascii=False) + "\n")
