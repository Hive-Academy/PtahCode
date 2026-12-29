# Decisions — TASK_2026_2517_aee2

1. Type FEATURE, depth Full. Source: host routing hook (rules). The user asked for an
   investigation and then a fix, so the flow starts with research.
2. Lane mode `enabled`, approval `lane-review`. Evidence: memory `cli-lane-delegation-preference`.
3. Research is split into three independent questions, each sent to a different CLI family
   (codex, antigravity, grok). Reason: the questions are independent, and the user asked to stop
   concentrating work on one CLI. R1 uses the host route (f10820f5, phase p4 research=codex).
   R2 and R3 are deliberate pins with pinReason (spread across families for this task).
4. R3 fallback chain: grok failed (weekly limit, unseen by router) → llama code failed
   (ECONNREFUSED, exit 0) → researcher-expert subagent (Claude). Both failures are evidence for D1/D2.
5. USER (2026-12-17, AskUserQuestion): pin policy = agent pins need a reason (`enforce` for agent
   pins; user-requested pins still pass; unpinned spawns auto-route with real phase inputs).
6. USER: benchmark sources = users can bring their own sources; Ptah's curated source is shown as
   the initial source on the settings decision-making page
   (`libs/frontend/chat/src/lib/settings/ptah-ai/decision-matrix-page.component.ts`). Implies a
   source registry (built-in curated + user sources) with UI to view/add/enable/weight sources.
   Our curated source is built by a repo script and packaged (no app network fetch for it);
   how user sources load (file vs URL) is a plan decision for the architect, flagged for Gate 2.
7. USER: delivery = epic, 4 PRs in order: PR1 failure classification + antigravity match fix;
   PR2 scoring (challenger slot, exploration, seed suppression/shadowing); PR3 base-knowledge
   layer (multi-benchmark, lineage matching, source registry + settings UI); PR4 adoption
   (pin policy, prompt, real-phase roster).
8. Plan review: antigravity r1 REVISE (3B/4S/2M/2m) → codex revision → antigravity r2 APPROVED.
9. USER Gate 2 (2026-12-17): plan APPROVED; curated content = option A (derived 0-100 priors
   with attribution, only from boards whose ToS do not forbid it, documented per board; no raw
   tables; option C remains fallback per board); user sources = local JSON import (no URL).
   Start PR1.
10. task.md status = `in_progress`, not `in_review`, while PR1 (#1919) is open. Reason: this task
    is the epic; the host closes out a task as `done` when its PR merges, which would close the
    epic after PR1. PR2-PR4 get child tasks (parent TASK_2026_2517_aee2) with their own
    worktrees; each child goes `in_review` when its PR opens. The parent goes `in_review` with
    the last PR.
