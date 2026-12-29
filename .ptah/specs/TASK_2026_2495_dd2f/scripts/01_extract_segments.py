"""Step 1-2: reconstruct conversations from Claude Agent SDK transcripts and emit raw
"segments" (one user request + 1..N tool calls + a final grounded answer each).

A segment is reconstructed by walking each transcript file in file order (the harness
already writes one file per linear session/subagent thread, so this approximates the
uuid/parentUuid chain without building the full graph -- documented simplification, see
summary.md). tool_use/tool_result pairs are deduplicated by id, keeping the *last*
occurrence of each (replay after compaction re-emits earlier entries).

Input: ~/.claude/projects/-home-abdo-projects-PtahCode* /**/*.jsonl
Output: ~/.ptah/intern-datasets/stage-a-pilot/work/segments_raw.jsonl
Run with: python3 -I 01_extract_segments.py
"""
import json
import pathlib
import re
import sqlite3
import sys

from common import SCRIPT_VERSION, anthropic_tool_to_openai, write_jsonl

HOME = pathlib.Path.home()
PROJECTS_DIR = HOME / ".claude" / "projects"
OUT_DIR = HOME / ".ptah" / "intern-datasets" / "stage-a-pilot"
WORK_DIR = OUT_DIR / "work"
SQLITE_PATH = HOME / ".ptah" / "state" / "ptah.sqlite"

SYSTEM_REMINDER_RE = re.compile(r"<system-reminder>.*?</system-reminder>", re.DOTALL)
MAX_TOOL_CALLS_PER_SEGMENT = 12  # abandon runaway segments above this


def load_session_verdicts():
    """session_id -> list of verdict strings, from lane_outcome_records (best-effort)."""
    verdicts = {}
    try:
        con = sqlite3.connect(f"file:{SQLITE_PATH}?mode=ro", uri=True)
        cur = con.cursor()
        cur.execute(
            "SELECT subagent_session_id, parent_session_id, verdict FROM lane_outcome_records"
        )
        for sub_sid, parent_sid, verdict in cur.fetchall():
            for sid in (sub_sid, parent_sid):
                if sid:
                    verdicts.setdefault(sid, []).append(verdict)
        con.close()
    except Exception as exc:  # pragma: no cover - best-effort signal only
        print(f"warn: could not read lane_outcome_records: {exc}", file=sys.stderr)
    return verdicts


def extract_text_blocks(content):
    if isinstance(content, str):
        return content
    if isinstance(content, list):
        parts = [c.get("text", "") for c in content if isinstance(c, dict) and c.get("type") == "text"]
        return "\n".join(p for p in parts if p)
    return ""


def clean_user_text(raw_text):
    cleaned = SYSTEM_REMINDER_RE.sub("", raw_text or "")
    return cleaned.strip()


def has_tool_result_block(content):
    if not isinstance(content, list):
        return False
    return any(isinstance(c, dict) and c.get("type") == "tool_result" for c in content)


def iter_transcript_files():
    if not PROJECTS_DIR.exists():
        return
    for proj_dir in sorted(PROJECTS_DIR.iterdir()):
        if not proj_dir.is_dir() or not proj_dir.name.startswith("-home-abdo-projects-PtahCode"):
            continue
        for jsonl_path in sorted(proj_dir.rglob("*.jsonl")):
            yield jsonl_path


def process_file(path, session_verdicts, global_tool_catalog):
    """Returns a list of finished segment dicts for this one transcript file."""
    tool_use_registry = {}  # id -> {"name","input","model","ts"}
    tool_result_registry = {}  # id -> {"content","is_error","ts"}
    shape_list = []  # (ts, {name: tool_dict})
    events = []  # (ts, kind, record) kind in {"user_text","user_toolresult","assistant"}
    session_id = None
    is_subagent = "subagents" in path.parts

    with open(path, "r", encoding="utf-8", errors="replace") as fh:
        for line in fh:
            line = line.strip()
            if not line:
                continue
            try:
                rec = json.loads(line)
            except json.JSONDecodeError:
                continue
            rtype = rec.get("type")
            sid = rec.get("sessionId")
            if sid:
                session_id = sid
            ts = rec.get("timestamp", "")

            if rtype == "api-request-shape":
                tools = (rec.get("shape") or {}).get("tools") or []
                by_name = {t["name"]: t for t in tools if isinstance(t, dict) and t.get("name")}
                if by_name:
                    shape_list.append((ts, by_name))
                    global_tool_catalog.update(by_name)
                continue

            if rtype not in ("user", "assistant"):
                continue
            if rec.get("isMeta") or rec.get("isCompactSummary"):
                continue

            msg = rec.get("message") or {}
            content = msg.get("content")

            if rtype == "assistant":
                tool_use_blocks = [c for c in (content or []) if isinstance(c, dict) and c.get("type") == "tool_use"]
                text = extract_text_blocks(content) if not tool_use_blocks else ""
                model = msg.get("model", "")
                for blk in tool_use_blocks:
                    tid = blk.get("id")
                    if not tid:
                        continue
                    tool_use_registry[tid] = {
                        "id": tid,
                        "name": blk.get("name"),
                        "input": blk.get("input"),
                        "model": model,
                        "ts": ts,
                    }
                events.append((ts, "assistant", {
                    "tool_use_ids": [b.get("id") for b in tool_use_blocks if b.get("id")],
                    "text": text.strip() if not tool_use_blocks else "",
                    "model": model,
                }))
            else:  # user
                if has_tool_result_block(content):
                    for c in content:
                        if not (isinstance(c, dict) and c.get("type") == "tool_result"):
                            continue
                        tid = c.get("tool_use_id")
                        if not tid:
                            continue
                        raw_content = c.get("content")
                        if isinstance(raw_content, list):
                            raw_content = "\n".join(
                                b.get("text", "") for b in raw_content
                                if isinstance(b, dict) and b.get("type") == "text"
                            ) or json.dumps(raw_content)[:500]
                        tool_result_registry[tid] = {
                            "content": raw_content if isinstance(raw_content, str) else str(raw_content),
                            "is_error": bool(c.get("is_error", False)),
                            "ts": ts,
                        }
                    continue
                raw_text = extract_text_blocks(content)
                cleaned = clean_user_text(raw_text)
                if cleaned:
                    events.append((ts, "user_text", {"text": cleaned}))

    shape_list.sort(key=lambda pair: pair[0] or "")

    def shape_for_ts(ts):
        chosen = None
        for shape_ts, by_name in shape_list:
            if not shape_ts or not ts or shape_ts <= ts:
                chosen = by_name
            else:
                break
        return chosen or (shape_list[0][1] if shape_list else {})

    segments = []
    current = None  # dict building a segment

    def close_current(end_ts, answer_text):
        if current is None:
            return
        calls = current["tool_calls"]
        if not calls or len(calls) > MAX_TOOL_CALLS_PER_SEGMENT:
            return
        if not all(c["model"].startswith("claude-") for c in calls if c.get("model")):
            return
        tools_by_name = shape_for_ts(current["start_ts"])
        used_names = {c["name"] for c in calls}
        tools_schema = {n: tools_by_name[n] for n in used_names if n in tools_by_name}
        tool_results = {}
        for c in calls:
            res = tool_result_registry.get(c["id"])
            if res:
                tool_results[c["id"]] = res
        segments.append({
            "segment_id": f"{session_id}:{current['start_ts']}",
            "session_id": session_id,
            "source_file": str(path),
            "is_subagent": is_subagent,
            "session_verdicts": session_verdicts.get(session_id, []),
            "user_text": current["user_text"],
            "tool_calls": calls,
            "tool_results": tool_results,
            "answer": answer_text.strip(),
            "tools_schema": tools_schema,
            "start_ts": current["start_ts"],
            "end_ts": end_ts,
        })

    for ts, kind, data in events:
        if kind == "user_text":
            close_current(ts, "")  # discard any still-open segment with no answer
            current = {"start_ts": ts, "user_text": data["text"], "tool_calls": []}
        elif kind == "assistant":
            if current is None:
                continue
            if data["tool_use_ids"]:
                for tid in data["tool_use_ids"]:
                    blk = tool_use_registry.get(tid)
                    if blk:
                        current["tool_calls"].append(blk)
            elif data["text"]:
                close_current(ts, data["text"])
                current = None

    return segments


def main():
    WORK_DIR.mkdir(parents=True, exist_ok=True)
    session_verdicts = load_session_verdicts()

    all_segments = []
    files_seen = 0
    sessions_seen = set()
    global_tool_catalog = {}  # tool name -> most-recently-seen full tool dict, any session
    for path in iter_transcript_files():
        files_seen += 1
        try:
            segs = process_file(path, session_verdicts, global_tool_catalog)
        except Exception as exc:  # keep going on a single bad file
            print(f"warn: failed on {path}: {exc}", file=sys.stderr)
            continue
        for s in segs:
            if s["session_id"]:
                sessions_seen.add(s["session_id"])
        all_segments.extend(segs)
        if files_seen % 50 == 0:
            print(f"...{files_seen} files, {len(all_segments)} segments so far", file=sys.stderr)

    write_jsonl(WORK_DIR / "segments_raw.jsonl", all_segments)
    with open(WORK_DIR / "tool_schema_catalog.json", "w") as fh:
        json.dump(global_tool_catalog, fh, indent=2)
    stats = {
        "script_version": SCRIPT_VERSION,
        "files_scanned": files_seen,
        "sessions_with_segments": len(sessions_seen),
        "segments_total": len(all_segments),
        "tool_schema_catalog_size": len(global_tool_catalog),
    }
    with open(WORK_DIR / "01_extract_stats.json", "w") as fh:
        json.dump(stats, fh, indent=2)
    print(json.dumps(stats, indent=2))


if __name__ == "__main__":
    main()
