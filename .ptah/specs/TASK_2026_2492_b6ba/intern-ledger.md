# Intern ledger — TASK_2026_2492_b6ba

The intern is a heavily quantized local Unsloth model that runs as a Ptah CLI
lane (`ptahCliId pc-1f6b20e0-1340-4f12-82d2-70ae22b2b3cc`, "unsloth intern",
provider Unsloth Local). This is its first important task.

This ledger is the seed of future fine-tuning data. Record facts, not
impressions. One section per attempt.

## Scoring scale

| Score | Meaning |
| --- | --- |
| 5 | No correction needed. |
| 4 | One small correction. |
| 3 | Several corrections, but the shape was right. |
| 2 | The shape was wrong. The senior rebuilt most of it. |
| 1 | Unusable. The senior wrote the file. |

Three axes per attempt:

- **Fidelity** — did it follow the brief, the dataset and the kit.
- **Code quality** — valid HTML and CSS, token use, no dead code.
- **Judgment** — did it make sensible calls where the brief was silent.

## Shared inputs given to every attempt

| Input | Path |
| --- | --- |
| Design brief | `.ptah/specs/TASK_2026_2492_b6ba/design-brief.md` (section 11 is authoritative) |
| Harness and rules | `.ptah/specs/TASK_2026_2492_b6ba/prototypes/prototype-kit.md` |
| Token values | `.ptah/specs/TASK_2026_2492_b6ba/prototypes/tokens.css` |
| Provider marks | `.ptah/specs/TASK_2026_2492_b6ba/prototypes/provider-marks.svg.html` |
| Dataset | `.ptah/specs/TASK_2026_2492_b6ba/prototypes/sample-data.json` |

The senior built the four shared inputs above before the first spawn, to
remove the failure modes a quantized model is most likely to hit: retyped
colour values, invented icon paths, a hand-written tooltip, and a dataset
that drifts between variants.

---

<!-- Attempt records are appended below, newest last. -->
