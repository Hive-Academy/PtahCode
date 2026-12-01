# Bounded follow-up observations

No additional implementation is authorized by this list.

- Consider replacing shared adapter health with separate main-chat auth and SDK-runtime capability states. The present fix deliberately handles the exact known native Codex refusal; broader state redesign needs its own scope and regressions.
- Consider consolidating configured, external and packaged CLI path resolution into one contract if future call paths need it. Preserve packaged-host behavior and failure visibility.
- Setup picker availability/catalog wording remains an observed issue in the prior package. This task does not change that UI or claim it is fixed.

These are source/incident observations, not a roadmap commitment or verified runtime improvement.

- Observed in corrected packaged runtime: provider quota text is written as4 completed analysis outputs and indexed in CLAUDE.md. A separately scoped follow-up should distinguish provider failure from useful output before completion/indexing. No fix was added to this task.
