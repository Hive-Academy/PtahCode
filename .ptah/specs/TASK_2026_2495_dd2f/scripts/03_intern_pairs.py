"""Step 4: turn the intern correction pairs into Stage A examples.

The brief said "21 lessons"; the actual file has 10 "tool-call" rows (plus 2 "artifact"
rows, which are not tool calls and are skipped) -- see summary.md for this discrepancy.

Each "good" correction becomes one small OpenAI/Qwen-format conversation: a short
synthetic user instruction (there is no real preceding user turn in the ledger, so this
is hand-written per row from the row's own context and lesson) + the real "good" tool
call(s) with a short synthetic tool result + a short grounded answer.

Each "bad" correction is written to rejected.jsonl as a chosen-vs-rejected preference
pair (bad call + its real error vs. the good call), for later preference-tuning work --
not part of train/eval.

Input: training-pairs.jsonl (hardcoded path below, read-only)
Output: work/intern_good.jsonl, work/intern_rejected.jsonl
"""
import json
import pathlib

from common import SCRIPT_VERSION, write_jsonl

CLAUDE_PROJECTS_DIR = pathlib.Path.home() / ".claude" / "projects"


def find_intern_pairs_jsonl():
    """Find training-pairs.jsonl in any .claude-worktrees subdirectory."""
    for item in CLAUDE_PROJECTS_DIR.glob("-*-*-*-*"):
        pair_file = item / ".ptah" / "specs" / "TASK_2026_2492_b6ba" / "training-pairs.jsonl"
        if pair_file.exists():
            return pair_file
    raise FileNotFoundError(
        f"training-pairs.jsonl not found in any .claude/projects subdirectory under {CLAUDE_PROJECTS_DIR}"
    )


INTERN_PAIRS_PATH = find_intern_pairs_jsonl()
WORK_DIR = pathlib.Path.home() / ".ptah" / "intern-datasets" / "stage-a-pilot" / "work"

# Hand-written synthetic (instruction, synthetic_result, answer) per tool-call row, in file
# order. There is no real user turn in the ledger to recover, so these are written from the
# row's own "good"/"lesson" context -- clearly short and task-appropriate, not fabricated detail.
SYNTHETIC_CONTEXT = [
    {
        "instruction": "Check whether the pattern `\\.pill-(run|review|blocked|done|missing)` "
                       "appears in prototypes/v1.intern.html.",
        "result": "1 match found: line 142, class=\"pill-run\".",
        "answer": "Yes, the pattern is present once in the file, on the pill-run status badge.",
    },
    {
        "instruction": "Run the senior review gate on prototypes/v1.intern.html.",
        "result": "Review gate passed: 0 errors, 0 warnings.",
        "answer": "The review gate passed with no errors.",
    },
    {
        "instruction": "In prototypes/v1.intern.html, update the task row markup so the "
                       "timestamp span closes with a </div> tag to match the new wrapper.",
        "result": "Lines 396-412:\\n        <span class=\"task-fact\">4m ago</span></span>\\n        </div>",
        "answer": "The region now reads with </div>, so I applied the edit on the exact "
                  "current text instead of the stale anchor.",
    },
    {
        "instruction": "Create prototypes/v2.intern.html as a minimal HTML shell with named "
                       "placeholders for the tokens, concept CSS, sprite, controls, two "
                       "inspector sections, and the script, so each can be filled separately.",
        "result": "File written: prototypes/v2.intern.html (612 bytes).",
        "answer": "Created the shell with one placeholder per section, ready to fill one at a "
                  "time.",
    },
    {
        "instruction": "Read prototypes/provider-marks.svg.html so its <symbol> markup can be "
                       "copied into the sprite placeholder verbatim.",
        "result": "<symbol id=\"mark-claude\" viewBox=\"0 0 24 24\">...</symbol>\\n"
                   "<symbol id=\"mark-openai\" viewBox=\"0 0 24 24\">...</symbol>\\n"
                   "[truncated 7 more symbol elements]",
        "answer": "Read the source sprite. I will copy its symbols verbatim in small chunks "
                  "instead of retyping them.",
    },
    {
        "instruction": "In prototypes/v2.intern.html, replace the next unique sprite "
                       "placeholder with the antigravity-google mark, and leave a new unique "
                       "placeholder after it.",
        "result": "The file was updated.",
        "answer": "Replaced <!--SPRITE_3--> only, and left <!--SPRITE_4--> as the next unique "
                  "placeholder.",
    },
    {
        "instruction": "In prototypes/v2.intern.html, replace the next unique sprite "
                       "placeholder with a short marker comment, and leave a new unique "
                       "placeholder after it, instead of anchoring on generated SVG path data.",
        "result": "The file was updated.",
        "answer": "Replaced <!--SPRITE_5--> with a short marker and <!--SPRITE_6--> as the "
                  "next unique placeholder.",
    },
    {
        "instruction": "Read lines 1 to 60 of prototypes/v2.intern.html.",
        "result": "1: <!doctype html>\\n2: <html lang=\"en\" data-theme-mode=\"light\">\\n"
                   "[truncated 56 more lines]",
        "answer": "Here are the first 60 lines of the file.",
    },
    {
        "instruction": "In prototypes/v2.intern.html, replace the <!-- CELLS --> marker with "
                       "two unique cell placeholders.",
        "result": "The file was updated.",
        "answer": "Replaced the marker with two unique placeholders, CELL_1 and CELL_2.",
    },
    {
        "instruction": "In prototypes/v2.intern.html, find the scheduleHide function so its "
                       "body can be edited precisely.",
        "result": "Line 884: function scheduleHide() {\\n  if (overPanel) return;\\n"
                   "  clearTimer();\\n  timer = setTimeout(function () { hide(); }, "
                   "LEAVE_GRACE);\\n}",
        "answer": "Found scheduleHide at line 884. I will anchor the next edit on this exact "
                  "text.",
    },
]


def build_good_examples(rows):
    examples = []
    for i, row in enumerate(rows):
        ctx = SYNTHETIC_CONTEXT[i]
        good = row["good"]
        tool_calls = [{"name": good["tool"], "input": good["args"]}]
        results = [ctx["result"]]
        then = good.get("then")
        if isinstance(then, dict) and "tool" in then and "args" in then:
            tool_calls.append({"name": then["tool"], "input": then["args"]})
            results.append("The file was updated.")
        examples.append({
            "segment_id": f"intern-correction-{i + 1}",
            "session_id": "intern-ledger",
            "source_file": str(INTERN_PAIRS_PATH),
            "is_subagent": False,
            "session_verdicts": [],
            "user_text": ctx["instruction"],
            "tool_calls": [
                {"id": f"intern_call_{i + 1}_{j}", "name": tc["name"], "input": tc["input"],
                 "model": "claude-opus-5-5", "ts": row.get("timestamp", "")}
                for j, tc in enumerate(tool_calls)
            ],
            "tool_results": {
                f"intern_call_{i + 1}_{j}": {"content": results[j], "is_error": False, "ts": ""}
                for j in range(len(tool_calls))
            },
            "answer": ctx["answer"],
            "tools_schema": {},  # filled from a real api-request-shape tool list if the
                                  # same-named tool was seen in the mined transcripts; see
                                  # 04_redact_cap.py which carries these through unchanged.
            "start_ts": row.get("timestamp", ""),
            "end_ts": row.get("timestamp", ""),
            "source": "intern-correction",
        })
    return examples


def build_rejected(rows):
    rejected = []
    for i, row in enumerate(rows):
        bad = row["bad"]
        good = row["good"]
        rejected.append({
            "pair_id": f"intern-correction-{i + 1}",
            "instruction": SYNTHETIC_CONTEXT[i]["instruction"],
            "rejected_tool_call": {
                "name": bad.get("tool"),
                "arguments_raw_head": bad.get("args_head"),
                "arguments_bytes": bad.get("args_bytes"),
            },
            "error": bad.get("error"),
            "failure_note": bad.get("note"),
            "chosen_tool_call": {"name": good.get("tool"), "arguments": good.get("args")},
            "lesson": row.get("lesson"),
            "variant": row.get("variant"),
            "attempt": row.get("attempt"),
        })
    return rejected


def main():
    WORK_DIR.mkdir(parents=True, exist_ok=True)
    rows = [
        json.loads(line) for line in open(INTERN_PAIRS_PATH, encoding="utf-8") if line.strip()
    ]
    tool_call_rows = [r for r in rows if r.get("kind") == "tool-call"]
    if len(tool_call_rows) != len(SYNTHETIC_CONTEXT):
        raise SystemExit(
            f"training-pairs.jsonl now has {len(tool_call_rows)} tool-call rows, "
            f"but SYNTHETIC_CONTEXT in this script has {len(SYNTHETIC_CONTEXT)} entries -- "
            "update SYNTHETIC_CONTEXT to match before re-running."
        )

    good_examples = build_good_examples(tool_call_rows)
    rejected = build_rejected(tool_call_rows)

    write_jsonl(WORK_DIR / "intern_good.jsonl", good_examples)
    write_jsonl(WORK_DIR / "intern_rejected.jsonl", rejected)

    stats = {
        "script_version": SCRIPT_VERSION,
        "total_rows_in_ledger": len(rows),
        "tool_call_rows": len(tool_call_rows),
        "artifact_rows_skipped": len(rows) - len(tool_call_rows),
        "good_examples": len(good_examples),
        "rejected_examples": len(rejected),
        "note": "brief said 21 lessons; ledger actually has 10 tool-call rows + 2 artifact rows",
    }
    with open(WORK_DIR / "03_intern_pairs_stats.json", "w") as fh:
        json.dump(stats, fh, indent=2)
    print(json.dumps(stats, indent=2))


if __name__ == "__main__":
    main()
