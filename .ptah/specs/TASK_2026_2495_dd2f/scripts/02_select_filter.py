"""Step 3: select short, high-quality segments for the pilot dataset.

Filters applied, in order:
  1. Drop segments whose user_text is a harness-injected wrapper (agent-report,
     task-notification, ptah-session-contract, command-message, ...) rather than a
     real user request -- detected as text starting with "<" after reminder-stripping.
  2. Keep only segments with 1-6 tool calls and a non-empty final answer.
  3. Drop segments where any tool call's schema is missing (can't validate it later).
  4. Drop segments where any Bash call runs cat/grep/find or a heredoc (per the brief).
  5. Tag error-recovery segments (an is_error result followed by a later call) and
     "dedicated-tool" segments (Read/Edit/Write/Glob/Grep/ptah_grep/ptah_read_symbol).
  6. Downsample plain-Bash segments (no error-recovery, no dedicated tool) to a cap so
     Bash does not dominate the pilot set.

Input: work/segments_raw.jsonl
Output: work/segments_selected.jsonl, work/tool_distribution_before.json,
        work/tool_distribution_after.json
"""
import collections
import json
import random
import sys

from common import SCRIPT_VERSION, bash_command_is_dropped, write_jsonl

WORK_DIR = __import__("pathlib").Path.home() / ".ptah" / "intern-datasets" / "stage-a-pilot" / "work"

DEDICATED_TOOLS = {
    "Read", "Edit", "Write", "Glob", "Grep",
    "mcp__ptah__ptah_grep", "mcp__ptah__ptah_read_symbol",
}
MAX_CALLS = 6
MAX_PLAIN_BASH_FRACTION = 0.25
RANDOM_SEED = 20261215
TARGET_POOL_SIZE = 180


def tool_distribution(segments):
    counts = collections.Counter()
    for seg in segments:
        for c in seg["tool_calls"]:
            counts[c["name"]] += 1
    return dict(counts.most_common())


def is_genuine_user_text(text):
    return bool(text) and not text.lstrip().startswith("<")


def has_error_recovery(seg):
    calls = seg["tool_calls"]
    results = seg["tool_results"]
    for i, c in enumerate(calls):
        res = results.get(c["id"])
        if res and res.get("is_error"):
            # any later call exists -> treated as a recovery attempt
            if i + 1 < len(calls):
                return True
    return False


def uses_dedicated_tool(seg):
    return any(c["name"] in DEDICATED_TOOLS for c in seg["tool_calls"])


def has_disallowed_bash(seg):
    for c in seg["tool_calls"]:
        if c["name"] == "Bash":
            cmd = (c.get("input") or {}).get("command")
            if bash_command_is_dropped(cmd):
                return True
    return False


def has_missing_schema(seg):
    return any(c["name"] not in seg["tools_schema"] for c in seg["tool_calls"])


def main():
    raw_path = WORK_DIR / "segments_raw.jsonl"
    segments = [json.loads(line) for line in open(raw_path, encoding="utf-8")]

    before_dist = tool_distribution(segments)

    stage1 = [
        s for s in segments
        if is_genuine_user_text(s["user_text"])
        and 1 <= len(s["tool_calls"]) <= MAX_CALLS
        and s["answer"]
        and not has_missing_schema(s)
        and not has_disallowed_bash(s)
    ]
    print(f"after basic filters: {len(stage1)} / {len(segments)}", file=sys.stderr)

    tiers = {"error_recovery": [], "dedicated": [], "plain_bash": [], "other": []}
    for s in stage1:
        if has_error_recovery(s):
            tiers["error_recovery"].append(s)
        elif uses_dedicated_tool(s):
            tiers["dedicated"].append(s)
        elif any(c["name"] == "Bash" for c in s["tool_calls"]):
            tiers["plain_bash"].append(s)
        else:
            tiers["other"].append(s)

    for name, lst in tiers.items():
        print(f"tier {name}: {len(lst)}", file=sys.stderr)

    rng = random.Random(RANDOM_SEED)
    selected = list(tiers["error_recovery"]) + list(tiers["dedicated"]) + list(tiers["other"])
    rng.shuffle(selected)

    plain_bash = list(tiers["plain_bash"])
    rng.shuffle(plain_bash)
    # Cap plain Bash so it is at most MAX_PLAIN_BASH_FRACTION of the final pool.
    non_bash_count = len(selected)
    max_bash_allowed = int(non_bash_count * MAX_PLAIN_BASH_FRACTION / (1 - MAX_PLAIN_BASH_FRACTION))
    selected.extend(plain_bash[:max_bash_allowed])

    rng.shuffle(selected)
    if len(selected) > TARGET_POOL_SIZE:
        selected = selected[:TARGET_POOL_SIZE]

    after_dist = tool_distribution(selected)

    write_jsonl(WORK_DIR / "segments_selected.jsonl", selected)
    with open(WORK_DIR / "tool_distribution_before.json", "w") as fh:
        json.dump(before_dist, fh, indent=2)
    with open(WORK_DIR / "tool_distribution_after.json", "w") as fh:
        json.dump(after_dist, fh, indent=2)

    stats = {
        "script_version": SCRIPT_VERSION,
        "raw_segments": len(segments),
        "after_basic_filters": len(stage1),
        "tier_sizes": {k: len(v) for k, v in tiers.items()},
        "plain_bash_kept": min(len(plain_bash), max_bash_allowed),
        "selected_total": len(selected),
    }
    with open(WORK_DIR / "02_select_stats.json", "w") as fh:
        json.dump(stats, fh, indent=2)
    print(json.dumps(stats, indent=2))


if __name__ == "__main__":
    main()
