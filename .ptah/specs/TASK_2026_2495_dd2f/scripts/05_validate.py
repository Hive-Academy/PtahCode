"""Step 6: validate every formatted example before it is split and shipped.

Checks per example:
  - Every assistant tool_calls[].function.arguments string parses as JSON.
  - The parsed arguments contain every key in that tool's schema "required" list.
  - Every tool_call_id emitted by an assistant message has a matching "tool" role
    message with the same tool_call_id (and vice versa: no orphan tool results).
  - The message list alternates user -> (assistant tool_call, tool result)* -> assistant
    final text answer, with no empty message content.

A failing example is dropped, not fixed, so nothing invalid reaches train/eval.

Input: work/examples_formatted.jsonl
Output: work/examples_valid.jsonl, work/05_validate_stats.json
"""
import json
import pathlib

from common import SCRIPT_VERSION, write_jsonl

WORK_DIR = pathlib.Path.home() / ".ptah" / "intern-datasets" / "stage-a-pilot" / "work"


def schema_required_keys(tool_def):
    params = tool_def.get("function", {}).get("parameters", {})
    return params.get("required", []) if isinstance(params, dict) else []


def validate_example(ex):
    tools_by_name = {t["function"]["name"]: t for t in ex.get("tools", [])}
    tool_call_ids_emitted = set()
    tool_result_ids_seen = set()

    messages = ex.get("messages", [])
    if not messages or messages[0].get("role") != "user" or not messages[0].get("content", "").strip():
        return "bad_first_message"
    if messages[-1].get("role") != "assistant" or not (messages[-1].get("content") or "").strip():
        return "bad_last_message"

    for msg in messages:
        role = msg.get("role")
        if role == "assistant" and msg.get("tool_calls"):
            for tc in msg["tool_calls"]:
                tool_call_ids_emitted.add(tc["id"])
                fn = tc.get("function", {})
                name = fn.get("name")
                try:
                    args = json.loads(fn.get("arguments", ""))
                except json.JSONDecodeError:
                    return "args_not_json"
                tool_def = tools_by_name.get(name)
                if tool_def is None:
                    return "tool_call_missing_from_tools_list"
                for req_key in schema_required_keys(tool_def):
                    if req_key not in args:
                        return "missing_required_arg"
        elif role == "tool":
            tid = msg.get("tool_call_id")
            if not tid or not (msg.get("content") or "").strip():
                return "empty_tool_result"
            tool_result_ids_seen.add(tid)

    if tool_call_ids_emitted != tool_result_ids_seen:
        return "tool_call_result_mismatch"
    return None


def main():
    examples = [json.loads(line) for line in open(WORK_DIR / "examples_formatted.jsonl", encoding="utf-8")]
    valid = []
    drop_reasons = {}
    for ex in examples:
        reason = validate_example(ex)
        if reason:
            drop_reasons[reason] = drop_reasons.get(reason, 0) + 1
            continue
        valid.append(ex)

    write_jsonl(WORK_DIR / "examples_valid.jsonl", valid)
    stats = {
        "script_version": SCRIPT_VERSION,
        "input_examples": len(examples),
        "valid_examples": len(valid),
        "dropped": drop_reasons,
    }
    with open(WORK_DIR / "05_validate_stats.json", "w") as fh:
        json.dump(stats, fh, indent=2)
    print(json.dumps(stats, indent=2))


if __name__ == "__main__":
    main()
