"""Step 7 + manifest + render + final secret scan.

- Splits examples_valid.jsonl into train (85%) / eval (15%) grouped by session_id, so no
  session's examples appear in both splits. The 10 intern-correction examples are not
  from one real session, so they are split by their own segment_id instead.
- Redacts and writes rejected.jsonl (the intern "bad" calls were not redacted earlier).
- Writes manifest.json with counts, tool distribution before/after, source session ids,
  redaction counts, and script versions.
- Renders 3 train samples. The Qwen tokenizer's chat_template was not found offline in
  the local HF cache (only GGUF weights are cached, no tokenizer_config.json) -- per the
  brief this step does not download it, so samples are rendered as raw messages/tools
  JSON instead of the exact templated text. See samples_rendered.txt.
- Runs a final secret scan over every output file and writes its result into the manifest.

Input: work/examples_valid.jsonl, work/intern_rejected.jsonl, work/tool_distribution_*.json,
       work/redaction_counts.json, work/*_stats.json
Output (OUTSIDE the repo): ~/.ptah/intern-datasets/stage-a-pilot/{train,eval,rejected}.jsonl,
       manifest.json, samples_rendered.txt
"""
import hashlib
import json
import pathlib

from common import (
    API_KEY_RE, BEARER_RE, EMAIL_RE, JWT_RE, SCRIPT_VERSION,
    redact_text, write_jsonl,
)

OUT_DIR = pathlib.Path.home() / ".ptah" / "intern-datasets" / "stage-a-pilot"
WORK_DIR = OUT_DIR / "work"
TRAIN_FRACTION = 0.85


def split_groups(groups, fraction=TRAIN_FRACTION):
    """Assign each group (session_id or, for intern rows, segment_id) wholly to train or
    eval. Groups vary a lot in size (one session has 16 examples out of 155 total), so a
    plain per-key hash bucket can drift far from the target ratio; instead this does a
    deterministic nearest-fit: process groups largest-first (ties broken by a hash of the
    key, for reproducibility) and put each one wherever it lands closer to the target
    train count.
    """
    keys_sorted = sorted(
        groups,
        key=lambda k: (-len(groups[k]), hashlib.sha256(k.encode("utf-8")).hexdigest()),
    )
    total = sum(len(v) for v in groups.values())
    target_train = round(total * fraction)
    train_keys, running = [], 0
    bucket_of = {}
    for k in keys_sorted:
        size = len(groups[k])
        if abs((running + size) - target_train) <= abs(running - target_train):
            train_keys.append(k)
            running += size
            bucket_of[k] = "train"
        else:
            bucket_of[k] = "eval"
    return bucket_of


def redact_structure(obj, counts):
    if isinstance(obj, str):
        return redact_text(obj, counts)
    if isinstance(obj, dict):
        return {k: redact_structure(v, counts) for k, v in obj.items()}
    if isinstance(obj, list):
        return [redact_structure(v, counts) for v in obj]
    return obj


def scan_for_secrets(path):
    hits = {"JWT": 0, "API_KEY": 0, "BEARER": 0, "EMAIL": 0}
    text = path.read_text(encoding="utf-8", errors="replace")
    hits["JWT"] = len(JWT_RE.findall(text))
    hits["API_KEY"] = len(API_KEY_RE.findall(text))
    # Same rule as redact_text's bearer check: a real token has a digit in it; plain prose
    # ("a bearer credential") does not and is not a hit.
    hits["BEARER"] = sum(
        1 for m in BEARER_RE.finditer(text) if any(ch.isdigit() for ch in m.group(1))
    )
    hits["EMAIL"] = len(EMAIL_RE.findall(text))
    return hits


def main():
    examples = [json.loads(line) for line in open(WORK_DIR / "examples_valid.jsonl", encoding="utf-8")]

    groups = {}
    source_sessions = set()
    for ex in examples:
        key = ex["segment_id"] if ex.get("source") == "intern-correction" else ex["session_id"]
        groups.setdefault(key, []).append(ex)
        if ex.get("source") != "intern-correction":
            source_sessions.add(ex["session_id"])

    bucket_of = split_groups(groups)
    train, eval_ = [], []
    for key, items in groups.items():
        (train if bucket_of[key] == "train" else eval_).extend(items)

    write_jsonl(OUT_DIR / "train.jsonl", train)
    write_jsonl(OUT_DIR / "eval.jsonl", eval_)

    rejected_raw = [json.loads(line) for line in open(WORK_DIR / "intern_rejected.jsonl", encoding="utf-8")]
    redaction_counts_rejected = {}
    rejected_redacted = [redact_structure(r, redaction_counts_rejected) for r in rejected_raw]
    write_jsonl(OUT_DIR / "rejected.jsonl", rejected_redacted)

    def load_json(name, default=None):
        p = WORK_DIR / name
        return json.load(open(p)) if p.exists() else default

    manifest = {
        "dataset": "stage-a-pilot",
        "generated_by_scripts": [
            "01_extract_segments.py", "02_select_filter.py", "03_intern_pairs.py",
            "04_redact_cap.py", "05_validate.py", "06_split_render.py",
        ],
        "script_version": SCRIPT_VERSION,
        "counts": {
            "train": len(train),
            "eval": len(eval_),
            "rejected": len(rejected_redacted),
            "total_conversations": len(train) + len(eval_),
        },
        "tool_distribution_before_downsampling": load_json("tool_distribution_before.json", {}),
        "tool_distribution_after_downsampling": load_json("tool_distribution_after.json", {}),
        "source_session_ids": sorted(source_sessions),
        "source_session_count": len(source_sessions),
        "redaction_counts_main_dataset": load_json("redaction_counts.json", {}),
        "redaction_counts_rejected_file": redaction_counts_rejected,
        "pipeline_stage_stats": {
            "01_extract": load_json("01_extract_stats.json"),
            "02_select_filter": load_json("02_select_stats.json"),
            "03_intern_pairs": load_json("03_intern_pairs_stats.json"),
            "04_redact_cap": load_json("04_redact_stats.json"),
            "05_validate": load_json("05_validate_stats.json"),
        },
        "known_discrepancies": [
            "Task brief said the intern ledger has 21 lessons; it actually has 10 "
            "tool-call correction rows + 2 artifact rows. All 10 usable tool-call rows "
            "were converted (see 03_intern_pairs.py).",
        ],
        "qwen_chat_template_render": {
            "attempted_tokenizer_apply_chat_template": False,
            "reason": "No tokenizer_config.json for a Qwen model was found offline in "
                      "~/.cache/huggingface/hub (only unsloth/Qwen4-35B-A3B-GGUF weights are "
                      "cached, no tokenizer files). Per the brief, this step does not "
                      "download one. Rendered as raw messages/tools JSON instead -- see "
                      "samples_rendered.txt.",
        },
    }

    # Render 3 samples (raw JSON, not the real template -- see manifest note above).
    sample_lines = []
    for i, ex in enumerate(train[:3]):
        sample_lines.append(f"=== Sample {i + 1} (segment_id={ex['segment_id']}) ===")
        sample_lines.append(f"tools ({len(ex['tools'])}):")
        sample_lines.append(json.dumps(ex["tools"], indent=2, ensure_ascii=False))
        sample_lines.append("messages:")
        sample_lines.append(json.dumps(ex["messages"], indent=2, ensure_ascii=False))
        sample_lines.append("")
    (OUT_DIR / "samples_rendered.txt").write_text("\n".join(sample_lines), encoding="utf-8")

    secret_scan = {}
    for fname in ("train.jsonl", "eval.jsonl", "rejected.jsonl", "manifest.json"):
        p = OUT_DIR / fname
        if p.exists():
            secret_scan[fname] = scan_for_secrets(p)
    manifest["final_secret_scan"] = secret_scan

    with open(OUT_DIR / "manifest.json", "w") as fh:
        json.dump(manifest, fh, indent=2)
    # Re-scan manifest.json itself now that it is fully written (its own content can't be
    # scanned before it exists, so do one more pass and record if it changed anything).
    secret_scan["manifest.json"] = scan_for_secrets(OUT_DIR / "manifest.json")
    manifest["final_secret_scan"] = secret_scan
    with open(OUT_DIR / "manifest.json", "w") as fh:
        json.dump(manifest, fh, indent=2)

    print(json.dumps({
        "train": len(train), "eval": len(eval_), "rejected": len(rejected_redacted),
        "secret_scan": secret_scan,
    }, indent=2))


if __name__ == "__main__":
    main()
