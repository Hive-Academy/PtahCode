# Context: TASK_2026_2443_4054 — Separate Gemini API and Codex API connection cards

- Issue: #1732 (closes). Siblings: #1758 (TASK_2026_2437_229f, `refactor/flatten-provider-id`),
  #1730 (TASK_2026_2439_c68f, `fix/codex-signin-mode-card`), #1733 (multi-account Codex homes).
- Branch: `feat/gemini-codex-api-cards`. Worktree:
  `/home/dev/projects/PtahCode/.claude-worktrees/feat-gemini-codex-api-cards-fe375de21109`
  (node_modules is a symlink to the primary checkout, verified).
- Parent session: 58074372-7f41-47bc-b89a-05cb754b7367. This session
  (d51a22ad-a20e-4374-a472-5cf7e770a234) is linked to this task as `primary`
  (`ptah_session_link_task`, 2026-12-12).
- #1758 = PR #1767 (CI running as of 2026-12-12). Production code waits for the parent's
  "merged" message.
- Type: FEATURE, depth Full. Electron first (renderer `apps/ptah-extension-webview`).

## PHASE LIMIT

Run only: plan -> document-review -> design (design-spec + prototype) -> document-review ->
Gate 1.7 -> architecture -> document-review -> Gate 2. Then STOP and report to the parent.
No production code until the parent says #1758 has merged. Then rebase on origin/main and
continue with batch/implement.

## Binding inputs

- #1758 D-2..D-5: ONE PROVIDER ID PER CONNECTION (one id = one route + one credential kind).
  `anthropic` = Anthropic API key only. `claude-cli` = Claude CLI login. This task adds NEW
  ids for the Gemini API-key and Codex API-key connections (no mode field under the CLI ids).
- #1758 D-6: a shared "catalogue provider" helper maps both connection ids to one model
  catalogue. Reuse that design for `gemini-api` -> Antigravity/Gemini catalogue and
  `codex-api` -> Codex catalogue.
- #1730 adds an interim helper that derives the Codex sign-in label from billing mode. This
  task replaces that helper with the provider id.
- Issue design: not Anthropic-registry/Claude-SDK providers, no translation proxy. Build each
  card over the native runtime + credential that the key blocks use today (#1583):
  agy ACP `gemini-api-key` / `GEMINI_API_KEY`; Codex App Server `account/login/start` with
  `apiKey`. Reuse `billingMode` / `billingBasis` (#1716/#1717). Gemini first, Codex second.
  One Codex home holds one account until #1733 lands.
- Protocol rule: official surfaces only. Never private endpoints. Never read or copy another
  tool's token files or keyring.

## Current-state anchors (survey seeds, verify before use)

- Connection ids today: Codex CLI connection `openai-codex`
  (`libs/shared/src/lib/providers/entries/codex-provider-entry.ts:43`), Antigravity CLI
  connection `antigravity-cli`
  (`libs/shared/src/lib/providers/entries/provider-session-provider-entries.ts:19`).
- Secret-store slots (not provider ids): `codex`
  (`libs/backend/rpc-handlers/src/lib/handlers/auth-rpc.schema.ts:35`), `antigravity`
  (`libs/frontend/chat/src/lib/settings/providers/connection-drawer/antigravity-api-key-block.component.ts:12`).
- Key blocks: `connection-drawer/codex-api-key-block.component.ts`,
  `connection-drawer/antigravity-api-key-block.component.ts`, `credentials-tab.component.ts`.
- agy key auth: `libs/backend/acp-runtime/src/lib/profiles/antigravity-acp-profile.ts:65-67,310-331`.
- billingBasis: `libs/shared/src/lib/types/session-runtime.types.ts:119`,
  `libs/backend/auth-providers/src/lib/auth/provider-session-execution.ts:63,144`,
  `libs/backend/agent-sdk/src/lib/provider-session/provider-session-usage-ledger.ts:62-69`.
- Codex key login: `libs/backend/rpc-handlers/src/lib/handlers/auth/api-key-methods.ts:205,315`.
- Cards: `libs/frontend/chat/src/lib/settings/providers/provider-connection-card.component.ts`,
  `providers-settings.component.ts`, `connection-usage.ts`, dashboard
  `provider-account-card/*`.

## Phase table

| Phase | Executor | State |
| --- | --- | --- |
| plan (task-description + parity-inventory) | codex lane 43b81ef3 | delivered rev 2 (F1-F9, 0 removals) |
| plan document-review | claude lanes e6cae8ae (REVISE) + 2b3c3675 (APPROVED rev 2) | GATE 1 PASSED |
| design (design-spec + prototype) | subagent ui-ux-designer (runId subagent:a7ae9fa6fd351fd1d) | delivered rev 3 (11 Electron screenshots) |
| design document-review + Gate 1.7 | grok lanes 9017a49a (REVISE), bffb6a4c (REVISE), 0573b44b (APPROVED rev 3) | GATE 1.7 PASSED |
| architecture (implementation-plan) | codex lane f5d3811e + resume 42225189 (rev 2) | delivered rev 2 (14 components) |
| architecture document-review + Gate 2 | grok lanes 5e63e82a (REVISE), 0830b88f (APPROVED rev 2) | GATE 2 PASSED |
| STOP, report to parent; wait for #1758 (PR #1767) merge | — | WAITING |

## CLI Lanes (Gate 0.1)

- Preference source: parent request (use CLI lanes; codex confirmed room; claude and grok
  available; antigravity Claude/GPT and kimi AT LIMIT).
- Mode: enabled. Approval: lane-review (removals and user-reserved decisions escalate to the
  parent via ptah_agent_report).
- Route `ef78c998-96b8-4ec2-9999-aaa51d1129e0`: plan codex, plan-review claude, design
  subagent, design-review grok, architecture codex, architecture-review grok.
- Unavailable: copilot, cursor, opencode, pi (not installed), kimi (at limit).
- Permission (parent instruction, 2026-12-12): OMIT `permission` in `ptah_agent_spawn` and in
  resumes so lanes inherit yolo. Use `permission: "plan"` only for a strictly read-only lane
  (no file writes). Never pass `auto-edit` or `ask`. Review lanes write a review file, so
  they omit `permission`.

## Implementation state (coordinator loop)

- Branch rebased on origin/main `4ac417cf42` (#1758 merged). Plan commit `f376e8796d`.
- Waves (batches.md "Waves"): G-W1..G-W15 Gemini, then GEMINI gate, then C-W1..C-W10 Codex, Codex gate.
- Committed: G-W1 `9cbb21f1c4`, G-W2 `a8bc6423ca`, G-W3 `c77f7bd1a7`. Running: G-W4 (G3a codex, G4b codex, G6a claude).
- Loop per wave:
  1. Spawn each batch as a lane with `brief-<ID>.md` (codex or claude only; grok is the reviewer; omit `permission`;
     idempotencyKey `TASK_2026_2443_4054-<ID>`; deliverable `report-<ID>.md`).
  2. Read each report; check the diff; route lane open issues to their owning batch (grep the write sets in batches.md).
  3. Inner loop: `npm run verify -- --related -p <projects>` and `npm run verify -- -t lint,typecheck -p <projects>`
     (logs in `.ptah/tmp/`); add `-t typecheck-templates -p ptah-extension-webview` after template batches.
  4. Commit with `git -c user.name="$(git log -1 --format=%an origin/main)" -c user.email="$(git log -1 --format=%ae origin/main)" commit`.
  5. Record the result as a D-row in decisions.md.
- Known PRE-EXISTING local failures (not this task): platform-core file-watch specs (6), codex-account-usage `no_proxy`
  order (machine NO_PROXY). Nx cache logs: `~/.nx/d60e02896ae18ad9/cache/terminalOutputs/`.
- Pending items for later batches: G3b wires `AuthSetApiKeySchema` (keep custom ids writable, check `llm:setApiKey`);
  Gemini drawer deletes via `auth:deleteStoredKey({providerId:'antigravity'})`; G2c guards need tests (phase review).
- After G9d: GEMINI gate = grok phase review on the combined G diff, typecheck-templates, Electron visual review
  (Ptah Dev profile, never real keys), Gemini release test (plan :170).
- Delivery (D-22): one PR, Gemini commits first. Final full-diff review (grok) before the first push; then
  degradation audit, `node scripts/check-home-paths.mjs`, push in background, PR, `in_review`, watch CI + reviews.
- G-W7 committed (D-34..D-36). G-W8 committed (D-37..D-39; G4f added to G-W9 for warm-session retirement).
  G-W9 committed (D-40..D-42). G-W10 committed (D-43..D-46). G-W11 committed (D-47..D-49). G-W12 committed (D-50..D-53). G-W13 committed (D-54..D-56). G-W14 committed (G9b + G4g, D-57..D-58). G-W15 committed (D-59). All G batches complete. Gemini phase review done (D-60); fixes G10a/G10b committed (D-62). D-61 reviews done and fixed (D-63). Gemini gate closed (D-64). C-W1 committed (C1a, D-67..D-68). D-65 display names (batch N1, wave C-W1b) and D-66 (help text in N1; #1781, #1782 out of scope, cite in PR). C-W1b committed (N1, D-69). C-W2 committed (C1b, C1c, C2a, D-70). C-W3 committed (C1d, C2b, C3b, D-71). C-W4 committed (C3a, D-72; 8 rpc-handlers tests red until C3c). C-W5 committed (C3c, C4e, D-73). C-W6 committed (C4a, C4b, C4d, D-74). C-W7 committed (C4c, C5b, C5c, D-75). C-W8 committed (C5a, C5d, C6a, D-76). C-W9 committed (C6b, C6c, C6e, C3d, D-77). C-W10 + Codex phase review fixes committed (C6d, C6f, C9a, C9b, D-78). Pre-push gates done (D-79: final review fixed, degradation audit clean, check-home-paths clean). Merged origin/main (7d3d6175df), pushed, PR #1791 open, task in_review. Visual review approved (D-80); CI fixes D-80..D-82; CI green on 0b9a6efaf9. Waiting for human review and merge (not merged by agents).
