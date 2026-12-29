"""Step 5 (+ format conversion): convert selected segments to OpenAI/Qwen chat format,
redact secrets, normalize the repo path, and cap tool-result length.

Format per conversation:
  {"messages": [
     {"role": "user", "content": "..."},
     {"role": "assistant", "content": null,
      "tool_calls": [{"id": "...", "type": "function",
                       "function": {"name": "...", "arguments": "<json string>"}}]},
     {"role": "tool", "tool_call_id": "...", "content": "..."},
     ... (one assistant/tool pair per tool call, in call order) ...
     {"role": "assistant", "content": "<final grounded answer>"}
   ],
   "tools": [{"type": "function", "function": {"name", "description", "parameters"}}, ...],
   "segment_id": ..., "session_id": ..., "source": "transcript" | "intern-correction"}

Rules from the brief:
  - Redact API keys, Bearer/JWT tokens, high-entropy strings, emails (at the string-leaf
    level, so JSON structure and required keys survive).
  - Normalize the repo path to /workspace.
  - Cap each tool result at ~3000 chars (head + tail + a truncation marker).
  - NEVER truncate tool-call arguments. If a call's serialized arguments exceed
    ARGS_MAX_CHARS, drop the whole example instead (documented pilot threshold, since the
    brief wants SHORT segments).

Input: work/segments_selected.jsonl, work/intern_good.jsonl
Output: work/examples_formatted.jsonl, work/redaction_counts.json
"""
import json
import pathlib
import sys

from common import SCRIPT_VERSION, anthropic_tool_to_openai, redact_text, truncate_tool_result, write_jsonl

WORK_DIR = pathlib.Path.home() / ".ptah" / "intern-datasets" / "stage-a-pilot" / "work"
ARGS_MAX_CHARS = 4000


def redact_structure(obj, counts):
    if isinstance(obj, str):
        return redact_text(obj, counts)
    if isinstance(obj, dict):
        return {k: redact_structure(v, counts) for k, v in obj.items()}
    if isinstance(obj, list):
        return [redact_structure(v, counts) for v in obj]
    return obj


def convert_segment(seg, counts, global_tool_catalog):
    user_text = redact_text(seg["user_text"], counts)
    answer = redact_text(seg["answer"], counts)

    messages = [{"role": "user", "content": user_text}]
    tool_names_used = []
    total_truncations = 0

    for call in seg["tool_calls"]:
        safe_input = redact_structure(call.get("input") or {}, counts)
        args_str = json.dumps(safe_input, ensure_ascii=False)
        if len(args_str) > ARGS_MAX_CHARS:
            return None, "args_too_long"

        messages.append({
            "role": "assistant",
            "content": None,
            "tool_calls": [{
                "id": call["id"],
                "type": "function",
                "function": {"name": call["name"], "arguments": args_str},
            }],
        })
        tool_names_used.append(call["name"])

        result = seg["tool_results"].get(call["id"])
        result_text = result["content"] if result else ""
        result_text = redact_text(result_text, counts)
        result_text, was_truncated = truncate_tool_result(result_text)
        if was_truncated:
            total_truncations += 1
        messages.append({
            "role": "tool",
            "tool_call_id": call["id"],
            "content": result_text,
        })

    if not answer.strip():
        return None, "empty_answer"
    messages.append({"role": "assistant", "content": answer})

    tools = []
    seen = set()
    for name in tool_names_used:
        tool_def = seg["tools_schema"].get(name) or global_tool_catalog.get(name)
        if tool_def is None:
            return None, "no_schema_available"
        if name not in seen:
            tools.append(anthropic_tool_to_openai(tool_def))
            seen.add(name)

    out = {
        "messages": messages,
        "tools": tools,
        "segment_id": seg["segment_id"],
        "session_id": seg["session_id"],
        "source": seg.get("source", "transcript"),
        "tool_result_truncations": total_truncations,
    }
    return out, None


def main():
    selected = [json.loads(line) for line in open(WORK_DIR / "segments_selected.jsonl", encoding="utf-8")]
    intern_good = [json.loads(line) for line in open(WORK_DIR / "intern_good.jsonl", encoding="utf-8")]
    all_segments = selected + intern_good
    with open(WORK_DIR / "tool_schema_catalog.json", encoding="utf-8") as fh:
        global_tool_catalog = json.load(fh)

    counts = {}
    examples = []
    drop_reasons = {}
    for seg in all_segments:
        out, reason = convert_segment(seg, counts, global_tool_catalog)
        if out is None:
            drop_reasons[reason] = drop_reasons.get(reason, 0) + 1
            continue
        examples.append(out)

    write_jsonl(WORK_DIR / "examples_formatted.jsonl", examples)
    with open(WORK_DIR / "redaction_counts.json", "w") as fh:
        json.dump(counts, fh, indent=2)

    stats = {
        "script_version": SCRIPT_VERSION,
        "input_segments": len(all_segments),
        "output_examples": len(examples),
        "dropped": drop_reasons,
        "redaction_counts": counts,
    }
    with open(WORK_DIR / "04_redact_stats.json", "w") as fh:
        json.dump(stats, fh, indent=2)
    print(json.dumps(stats, indent=2))


if __name__ == "__main__":
    main()
