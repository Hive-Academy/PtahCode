# Task Context - TASK_2026_2596_5000

## User Request

> So I wanted to revamp for the last time our onboarding workflow. Basically, I wanted to enhance its UI and UX for a bit and allow users to have integration with GitHub CLI so that they can clone or create new repository. Currently, we only show option to choose a folder, and this choose folder come in the third step. Actually, I think it should be our initial step or the second step after our provider installation. And basically, I can see also we are repeating the first and second step because the second step opens with the provider, not the CLI lanes. Also the providers, we can enhance them by running the install command for the user and just asking them to install it rather than having all of those information laid out in our onboarding without helping the user for running them.

## Task Type

FEATURE

## Complexity

Complex

## Strategy

Full: plan -> document-review -> design + prototype -> document-review (Gate 1.7) -> architecture ->
document-review -> batch -> implement -> review -> visual-review -> tests -> completion.

## Current state (evidence, main at a75132396f)

- Routes: `libs/frontend/onboarding/src/lib/onboarding.routes.ts:41-60`. `/onboarding/ready` is step 1
  (main connection), `/onboarding/ready/settings` is step 2, `/onboarding` Home is step 3.
- Repeat: `ready/ready-settings-step.page.ts:59-62,293` has tabs Providers and CLI tools and defaults to
  Providers, which embeds the full Settings Providers page straight after step 1.
- Folder: chosen only on Home (`home/onboarding-home.component.ts:113-137`) through
  `SetupStatusStore.openFolder()` -> `workspace:addFolder`.
- Install: `agent:installCli`, `agent:cancelCliInstall`, `agent:getCliInstallState` and
  `agent:openCliSignIn` exist (TASK_2026_2421). `CliSetupGuideComponent` has "Install for me", but it
  renders only in the expanded card. The visible collapsed-card button is "How to install"
  (`ready/provider-panel.component.ts:243-258`); its dialog tells the user to close it and press
  "Install for me" elsewhere (`ready/install-guide-modal.component.ts:41-46`).
- CLI tools: `libs/frontend/chat/src/lib/settings/ptah-ai/cli-orchestration-matrix.component.ts:57-109`
  has copy-paste install commands only.
- GitHub: `libs/backend/vscode-core/src/services/git/github-pr-status.reader.ts` is the only product
  use of `gh`. There is no gh detection, sign-in, repository list, clone or create.

## Constraints

- Electron first. Remote clients and other hosts must not reach new host-process RPC methods
  (`remote-capability-registry.ts` HOST_ONLY; cli-engine `expected-absent.ts`).
- Parallel work: PR #1985 edits `onboarding.routes.ts`, `workspace-header.component.ts` and the
  `new-project` pages. Keep changes to those files small. Do not touch `lib/proposal/**`.
- `ProvidersSettingsComponent` and the CLI matrix are shared with Settings. Settings must not regress.

## CLI Lanes

Preference source: ptah memory (user prefers CLI lanes for engineering work).
Mode: enabled
Approval: lane-review
Lanes: codex (confirmed room), llama code (confirmed room), claude, antigravity, grok, unsloth intern
(limit unknown), kimi (AT LIMIT). Not installed: copilot, cursor, opencode, pi, codex-api.
