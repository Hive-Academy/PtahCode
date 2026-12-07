# Decisions — TASK_2026_2421_a636

| # | Decision | Source / evidence |
|---|----------|-------------------|
| D1 | Type FEATURE, depth Full | route_decide pre-flight: taskType model 0.6168 (fallbackCause none); depth null (low-confidence, modelProposal o1 @0.267) → skill table: new UX, 5+ files. Usage 1 request / 486 input tokens. |
| D2 | Lanes `enabled`, approval mode `lane-review` | Memory `automatic-lane-routing-preference`; kimi/grok/opencode spawnable (codex + antigravity Claude/GPT at limit). |
| D3 | Install = Ptah runs each provider's **official native one-line installer** in the background, streams progress, refreshes PATH, re-checks automatically. No npm requirement where a native installer exists. | **User** (Gate 0, AskUserQuestion). |
| D4 | Sign-in = one button opens a real terminal window running the provider's **start command** (`claude`, `agy`, `codex`, `copilot`, ...); the CLI's first run handles login. Ptah shows "what happens next" guidance and re-checks automatically. No embedded terminal / node-pty. | **User** (Gate 0). |
| D5 | Scope = **all CLI providers** in the registry, through one generic, data-driven mechanism (per-provider installer + start command + next-steps text), not a Claude-only path. | **User** (Gate 0): "each provider is literally the same in terms of the native installer and first-run auto login, so support all of them". |
| D7 | Overrode architect: Get ready onboarding shows Copilot and Kimi cards too (5 CLI providers). | D5 (user: support all). Architect had limited them to Settings. |
| D8 | Copilot on Windows: "Install for me" runs `winget install --id GitHub.Copilot --exact ...` (argv only); manual fallback when winget is absent. | research-report.md:45 (official GitHub docs list winget). |
| D9 | Cursor and opencode excluded this round. | research-report.md: Cursor installer unverifiable (docs redirect); opencode has no CLI provider registry entry. |
| D10 | Gate 0.1 roster (route 1cd4ea9c): plan-review → grok lane (grok-4.7 xhigh); B1–B4 routed to codex, but codex is AT LIMIT (weekly, resets 2026-12-10; router limit lookup timed out) → fallback to built-in subagents (frontend-developer / backend-developer, Claude family). Code review → antigravity (gemini-4-neon-high), different family from the implementers. | `ptah_agent_list` 14:17 UTC; route_decide gate-0.1. |
| D6 | Treat the change as an extension of the existing "Get ready" provider panel and the Settings wizard CLI step, not a new surface: skip `design`/prototype/Gate 1.7; completion requires before/after Electron screenshots (dark + light). No capability is removed, so no parity-inventory. | Orchestrator, from Explore map: the panels, chips, install modal and re-check already exist; the task adds actions and text to them. User can redirect. |
