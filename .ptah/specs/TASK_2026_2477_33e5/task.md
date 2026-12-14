---
id: TASK_2026_2477_33e5
status: backlog
type: BUGFIX
title: "Tool-use summary is misleading when a model's tool-use support is unknown"
depends_on: []
created: "2026-12-14T15:05:12.496Z"
updated: "2026-12-14T15:05:12.496Z"
description: "ProviderModelPickerComponent.toolUseSummary (provider-model-picker.component.ts:714-721) counts supportsToolUse over every loaded model, ignoring toolUseUnknown, so a catalogue where support is unknown for every model (e.g. the Ptah CLI instance loader added in TASK_2026_2476) shows a misleading \"N models - 0 support tool use\" instead of naming the support as unknown. Found during the F1 instance-model-picker fix's cross-family code review (codex); deferred because it is cosmetic (not a lane-breaking or data-loss defect) and the shared libs/frontend/ui component is out of scope for that bugfix."
estimate: XS
relates_to:
  - TASK_2026_2476_4bd0
---

<!-- Ptah carrier: machine-owned metadata. Ptah rewrites the frontmatter above. Do NOT write prose here — prose belongs in ./context.md. -->

ProviderModelPickerComponent.toolUseSummary (provider-model-picker.component.ts:714-721) counts supportsToolUse over every loaded model, ignoring toolUseUnknown, so a catalogue where support is unknown for every model (e.g. the Ptah CLI instance loader added in TASK_2026_2476) shows a misleading "N models - 0 support tool use" instead of naming the support as unknown. Found during the F1 instance-model-picker fix's cross-family code review (codex); deferred because it is cosmetic (not a lane-breaking or data-loss defect) and the shared libs/frontend/ui component is out of scope for that bugfix.

Full context, plan and discussion live in [./context.md](./context.md).
