# Context — TASK_2026_2456_0f92

Worktree: .claude-worktrees/feat-command-center-atmospheric-nodes-3397c64b7fe1 (branch feat/command-center-atmospheric-nodes, from origin/main).
Parent task / PR 1: TASK_2026_2454_c4c3 (PR #1776). Coordinator session: ptah-research-command-center-orchestrato-a5c1900000q8n2spysl0u0m.

## Request (user, via coordinator)
Make the circular sub-agent nodes on the Command Center canvas "atmospheric" (depth, glow, soft light, gentle motion per status), not flat 2D shapes. More interactive. Needs design + review before implementation.
Current canvas (Electron, dark): Ptah root = metallic coin with orange dashed ring and a label card. Children = flat circles with a thin colored ring + icon (Codex CLI blue icon; green ring + check when completed; blue ring when running); Anthropic child sessions grey "A\" icon; session node "CC" monogram. Label plate under each node: name + "provider · state". Dotted arrow links root -> children.
Other defects seen in the same screenshot:
1. Node overlap (right: two Codex CLI + one cc-orchestrator stacked; bottom: voice-spoken-layer node and its two completed Codex children overlap, label plates collide).
2. Truncated ambiguous labels (two different nodes both read "cc-orchestrator-...").
3. "Provider unknown" on cc-canvas (fix: fall back to ChatSessionSummary.providerId in the projection source).
4. Header "idle" vs "4 running": NOT in scope (routed to cc-orchestrator-only).

## Scope
In: scene visuals (libs/frontend/command-center/src/lib/scene/*), layout overlap and label disambiguation (scene-layout.ts, label plates in components/command-overlay*), providerId fallback in command-center-projection.source.ts.
Out: right sidebar progress bars, command-center-page.controller.ts, voice/, header component, chat-state persona, chat RPC types (owned by sibling tasks).
Limit to state in PR body: a headless child with no tab, no registry entry and no livePhase shows idle (not running) until the host outcome follow-up.

## Flow
design -> prototype -> cross-side document-review (Codex lane reviews the Claude design) -> Gate 1.7 (lane-review) -> implement (Codex lanes) -> independent review (Claude) -> Electron before/after screenshots, dark + light -> PR -> CI.
Approval mode: lane-review (spawnable codex lane exists).

## Worktree location note
This worktree is nested inside the PR #1776 worktree (`.claude-worktrees/fix-command-center-canvas-status-tooltips-6f6cddcfa17c/.claude-worktrees/feat-command-center-atmospheric-nodes-3397c64b7fe1`), because `ptah_git_worktree_add` places it under the calling workspace root. `git check-ignore -v .claude-worktrees` in the outer worktree reports `.gitignore:80:.claude-worktrees`, so git (and Nx, which follows .gitignore) ignore it. Do not move or remove it without the user's approval.
