## Rows

| ID | Metric | Baseline | Target | Value | How computed |
| --- | --- | --- | --- | --- | --- |
| 1 | Successful spawns with complete routed facts | 0 of 105 | 100% | 100% | All four successful manager calls carried the expected route, phase, lane, source, model, effort, decision model and confidence. The fixtures exercised automatic, pinned, route-only and resumed requests. |
| 2 | Admitting-turn spawns with complete facts through R1 or R2 | 0 of 105 | 100% | 100% | Inspected the same four manager requests at admission, with no reminder delivery. Two used fresh ranking and two used stored facts. |
| 5 | At-limit lane chosen or shown as runner-up | grok ranked second, total 71 | 0 | 0 at the gate and in the available roster | Each named candidate received a blocked verdict and appeared under At limit. Cases used an active cooldown, a 100% window and owner-level Grok limit evidence. Copilot remained available as a control. Direct ranking coverage is outstanding. |
| 9 | Decision-model requests for automatic spawn routing | Path absent | 0 | 0 | Two automatic requests called the rank port once each. The decision spy on the fake route port recorded zero calls. |
| 12 | Route spawns with session classification and proposal record | No record exists | 100%, including explicit null proposal fields | 100% | The route-only and resumed manager requests both carried the stored Full depth, null task type and three explicitly null proposal fields. |

## JSONL output

```jsonl
{"id":1,"metric":"Successful spawns with complete routed facts","baseline":"0 of 105","target":"100%","value":"100%","pass":true}
{"id":2,"metric":"Admitting-turn spawns with complete facts through R1 or R2","baseline":"0 of 105","target":"100%","value":"100%","pass":true}
{"id":5,"metric":"At-limit lane chosen or shown as runner-up","baseline":"grok ranked second, total 71","target":"0","value":0,"pass":true}
{"id":9,"metric":"Decision-model requests for automatic spawn routing","baseline":"Path absent","target":"0","value":0,"pass":true}
{"id":12,"metric":"Route spawns with session classification and proposal record","baseline":"No record exists","target":"100%, including explicit null proposal fields","value":"100%","pass":true}
```

## Verification

- Both focused Jest invocations passed all six tests. The second invocation appended the five lines above to a new temporary file.
- The vscode-lm-tools spec-project TypeScript check and ESLint on the two new TypeScript files both exited 0.
- The encoding checker reported zero new non-ASCII lines in either file.
- Native reads and patch tools were used. Ptah tools and skill discovery were unavailable in this lane.

## Not done

Row 5 still needs direct observation of the ranker's winner and runner-up. Its JSONL pass covers the gate and eligible roster only. The Grok fixture uses owner-level limit evidence from the named gate spec as a stand-in for the measured state. Row 9 observes the resolver boundary with a fake rank port, so a decision call made internally by the production ranker would escape this test.
