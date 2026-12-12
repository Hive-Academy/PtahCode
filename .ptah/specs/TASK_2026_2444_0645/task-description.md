# Requirements - TASK_2026_2444_0645

## Summary

Ptah supports one Codex account today because the code resolves one `CODEX_HOME`.
This task lets the user add several ChatGPT sign-ins under `openai-codex` and several API keys under `codex-api`.
Each account is a connection instance with its own `CODEX_HOME` and a user label.
The user picks the account for each chat and each lane. Ptah never rotates, fails over or pools accounts. "Pools" covers limits and usage.
The ambient home is the default instance of the one provider id that matches its reported account kind. Antigravity consumer multi-account stays out of scope.
#1758 gates all implementation. #1732 gates only the `codex-api` part. Re-check D-5 when #1732 merges. See Dependencies.

## Background

- Issue #1733: "feat: multiple Codex accounts via one CODEX_HOME each" (this task).
- Issue #1758 (TASK_2026_2437_229f): one provider id per connection (D-2..D-5). Blocks implementation.
- Issue #1732 (TASK_2026_2443_4054): owns the ids `codex-api` and `gemini-api`. Secret-store slots `codex` and `antigravity` stay unchanged.
- Issue #1730 (TASK_2026_2439_c68f): the Codex card reads the provider id, not a mode field.
- Evidence: `research-report.md` and `research/r1-codex-homes.md`, `research/r2-antigravity-probe.md`, `research/r3-vendor-terms.md`.
- Decisions: `decisions.md` (D-1..D-9, U-1, U-2). U-1 and U-2 are user decisions and are binding. D-9 settles the round-1 review choices.

Current state, from research §1.2:

- About 25 call sites resolve one home. `register-providers.ts:75-113` captures one path once (`SDK_CODEX_HOME_RESOLVER`).
- ChatGPT sign-in still spawns the CLI login (`codex-login.service.ts`), not the App Server RPC.
- The plan-usage read passes home `undefined` (`plan-usage.service.ts:257`).
- The Electron usage profile factory throws for a home with no live session (`codex-runtime-composition.ts:491-497`).
- Harness sync writes no MCP config for any target (`rival-targets.ts:19-28`). Lanes get the Ptah MCP gateway inline at launch (`codex-lane-config.builder.ts:138-153`).
- Named Claude accounts already have a store, per-scope selection, leases, private dirs (`provider-account.service.ts:225-245`) and run bindings. They filter on `claude`.

## Classification

- Type: FEATURE. It adds a user-visible capability (several Codex accounts).
- Estimate: XL. It touches sign-in, readiness, usage, quota owners, chat routing, resume, lanes in two hosts, harness reads and analytics.
- Priority: not defined here.

## Source tags

- user-requested: stated in U-1 (core goals and core guards only).
- project-rule: CLAUDE.md, current policy in code, or #1758/#1732 decisions (D-2, D-5).
- proposed: derived by this document or by research (R1) to support U-1. Architecture or the user can change it.

## Scope

In scope:

1. Several `openai-codex` instances (ChatGPT sign-in), one `CODEX_HOME` each.
2. Several `codex-api` instances (API key), one `CODEX_HOME` each.
3. A user label for each instance, shown on the account surfaces listed in AC-5.
4. Add, sign in, sign out, relabel and remove an instance.
5. Account selection per chat and per lane, in the Electron app and in the CLI lane host (`cli-engine`).
6. Sign-in of each home only through App Server `account/login/start` (`chatgpt` and `apiKey`).
7. Account status, usage probe and quota/spend owner for each registered instance, also when idle.
8. Run binding: history and resume stay on the account that started the run.
9. Per-home read of `config.toml` (user MCP servers, project trust) for launch overrides and the MCP directory UI.
10. Usage analytics that read each registered home's sessions and attribute each record to one account.
11. The ambient home as the default instance of its matching provider id, with no user action.

## Out of scope

- Antigravity consumer multi-account. One consumer sign-in stays (U-2). Why: R2 proved that `agy --app-data-dir` does not isolate sign-in. A fresh data dir with an empty `HOME` still signed in through the shared OS keyring, and `agy logout` clears every profile. R3 rated Google consumer multi-account risk HIGH: Antigravity Terms cl. 6 ban OAuth token use outside the official runtime and pooling. Several Google identities go only through `gemini-api` keys.
- `gemini-api` multi-key. Owned by #1732 and a follow-up.
- Google Application Default Credentials (ADC). Named follow-up.
- Persistent writes of MCP servers, trust or other settings into any Codex home. This changes the current policy (`rival-targets.ts:19-28`). It needs a separate user decision.
- Vendor-side limit changes, plan purchases or any action that raises a vendor limit.
- Migration of mixed `openai-codex` records into `codex-api`. Owned by #1732.
- Data migration of the ambient home. The ambient home stays where it is.
- Attaching an arbitrary existing directory as a new account home. See Decisions DEC-3.
- Detection of a credential change that a process outside Ptah makes and that `account/read` does not report (D-9 d).

## Preserved capabilities

This task removes no existing capability. These stay (review "Proposed Removals", D-9 g):

- Interactive ChatGPT sign-in in the browser, and cancel of that sign-in. The route moves from the CLI login to App Server RPC (FR-5). Test: AC-1, AC-2.
- The existing ambient override (`$CODEX_HOME`), also when it is a symlink to a unique directory. Today's resolver accepts a truthy override (R1:99). Test: AC-40.
- Every existing usage and analytics report. For a single-account user, each report shows the same figures as before. Test: AC-41.
- The `codex` secret-store slot, its name and its owner (FR-24). Test: AC-39.
- CLI lanes, `platform-cli` and `cli-engine` interfaces. Test: AC-27.

## User stories

1. As a user with a personal and a work ChatGPT plan, I want to sign in to both, so that I can choose which plan pays for a chat.
2. As a user with several OpenAI API keys, I want to add each key as its own labelled account, so that spend stays separate per key.
3. As a user, I want to pick the account when I start a chat, so that I know which account a run uses.
4. As a user who spawns lanes, I want to pick the account for each lane, so that background work uses the account I chose.
5. As a user, I want to see the status and limits of each account, also an idle one, so that I can choose before I start.
6. As a user who hits a limit, I want Ptah to stop and tell me, so that Ptah never moves my work to another account without my choice.
7. As an existing single-account user, I want my current Codex sign-in to keep working, so that I need no action after the update.
8. As a user, I want my MCP servers and project trust of each home respected, so that one account's settings do not leak into another.

## Functional requirements

- FR-1 (user-requested): The system shall let the user add an `openai-codex` instance and sign it in with a ChatGPT account.
- FR-2 (user-requested): The system shall let the user add a `codex-api` instance and sign it in with an API key.
- FR-3 (user-requested): Each new instance shall have its own `CODEX_HOME`. No two instances shall share one physical home.
- FR-4 (user-requested): Each instance shall have a user label.
- FR-4a (proposed): The label shall show on the account surfaces listed in AC-5 and in run history.
- FR-5 (project-rule): The system shall sign in each home only through App Server JSON-RPC `account/login/start`.
- FR-5a (proposed, parity): ChatGPT sign-in shall stay interactive in the browser and shall support cancel (`account/login/cancel`), as the CLI login route does today.
- FR-6 (project-rule): The system shall never read, copy or parse a Codex `auth.json` file or a Codex keyring entry. It shall never extract an OAuth token. It shall use only official App Server methods and documented env vars.
- FR-6a (project-rule, D-9 b): Ptah's own secret store may hold the API key that the user enters. Ptah may send that key only to the selected home's App Server, in `account/login/start` with type `apiKey`. Ptah shall never log, show or analyze the key, and shall never put it in an error, an owner key or a file name.
- FR-7 (proposed): Sign out of an instance shall use `account/logout` against that instance's home only.
- FR-8 (proposed): The system shall show each instance's status (signed in, signed out, error) from `account/read` against that home.
- FR-9 (project-rule, D-2/D-5): An `openai-codex` instance shall be ready only when its home reports a ChatGPT account. A `codex-api` instance shall be ready only when its home reports an API-key account.
- FR-10 (user-requested): The user shall select the account for a new chat.
- FR-10a (proposed): The picker shall remember the last selection per workspace, provider id and scope. Each chat and lane start shall capture its account when it starts. A later change of the remembered selection shall not change the account of a start that is pending or running.
- FR-11 (user-requested): The user shall select the account for a lane, in the Electron app and in the `cli-engine` lane host.
- FR-12 (proposed, D-9 c): Without an explicit selection, a new chat or lane shall use the default instance of the provider id, as the default table below says. When the provider id has no compatible default, the system shall require an explicit selection and start nothing. The system shall never pick an account silently.
- FR-12a (proposed): Before each launch, the system shall show the label of the account that the launch will use, both for an explicit selection and for a default.
- FR-12b (proposed): When an explicit selection names an instance that is removed, signed out, of the wrong kind or fails the home check, the system shall reject the start with a message that names that instance. It shall not use another instance.
- FR-13 (proposed): A run shall bind to the instance that started it. Resume and history shall use that binding.
- FR-14 (proposed, D-9 d): At run start the system shall record resume evidence: the physical home, the account kind, the account id or email when `account/read` reports one, and the home's Ptah credential revision. Resume shall execute only when all recorded evidence matches the current values. When a value differs, or the system cannot read a value, resume shall block execution with a message that names the bound account. It shall not use another instance.
- FR-14a (proposed, D-9 d): History of a run shall stay readable when execution is blocked. History shall read only the bound home's sessions, also when another home holds the same thread id.
- FR-15 (project-rule): The ambient home (`$CODEX_HOME` or `~/.codex`) shall keep working with no user action for every existing caller that passes no account.
- FR-16 (proposed, R1, supports U-1): The usage probe shall read `account/rateLimits/read` for every registered `openai-codex` instance that is signed in with a ChatGPT account, also when no chat runs on it. It shall send no plan read to a signed-out home or to a home of the wrong kind.
- FR-17 (proposed): For `codex-api` instances the system shall show observed spend only. It shall not show ChatGPT plan limits for them.
- FR-18 (proposed, R1, supports U-1): The quota and spend owner shall be keyed per account instance. API-key spend shall be keyed by a stable, non-secret connection reference, never by the key. Each instance shall have its own token and spend records.
- FR-19 (project-rule): Before a launch, the system shall read the selected home's `config.toml` for user MCP server names and project trust.
- FR-20 (project-rule, D-9 e): The system shall never copy a trust decision or MCP setting from one home to another. Ptah shall make no persistent harness, trust or MCP write into any home. Normal session writes by the Codex process are allowed. Lanes shall keep the inline Ptah MCP gateway delivery.
- FR-20a (proposed, D-9 e): When `initialize` reports a home that differs from the selected home, the system shall stop the operation before any `account/*` RPC. This applies to login, logout, status read, usage probe, chat and lane.
- FR-21 (proposed): The MCP directory UI shall show each instance's `config.toml` path and that home's user MCP servers.
- FR-22 (proposed): Usage analytics shall read the sessions of every distinct physical home in the import root list. Each record shall belong to exactly one instance. Duplicate references to one physical root shall not count twice. A second import shall add no record.
- FR-23 (proposed): The user shall be able to relabel and remove an instance. The default (ambient) instance shall not be removable. Relabel shall reject a blank label. Relabel shall not change the run binding or the spend owner. Removal keeps the run history of that instance readable (D-9 d) and blocks execution of its runs (FR-14). Removal deletes no file: deletion of the home is open question 2.
- FR-24 (project-rule): The secret-store slot `codex` shall keep its name and its owner: the `codex-api` instance that the #1732 single-key setup binds to it. Adding, using or signing out another `codex-api` instance shall leave that slot and that instance's login intact. Where another instance keeps its key is D-6.
- FR-25 (proposed): A failed sign-in, logout or probe on one instance shall not change the state of any other instance.
- FR-26 (proposed, D-9 f): Each probe result shall carry the credential revision of its home at probe start. When the home's revision changed before the result arrives, the system shall drop the result. This applies across the Electron host and the CLI host for one physical home.
- FR-27 (proposed, D-9 h): After the update, the ambient account shall get a visible, non-empty initial label that the user can edit. The exact text is a design choice.

### Default table (FR-12, D-9 c)

The ambient home is registered under one provider id only: the id that matches the kind that `account/read` reports. It is never registered under both ids.

| Ambient home reports | `openai-codex` default | `codex-api` default |
| --- | --- | --- |
| ChatGPT account | ambient home | none until the user marks one |
| API-key account | none until the user marks one | ambient home |
| signed out | ambient home (today's behavior: not ready, sign-in offered) | none until the user marks one |

| Start | Compatible default exists | No compatible default |
| --- | --- | --- |
| Explicit selection, instance usable | use the selection | use the selection |
| Explicit selection, instance not usable | reject, name the instance (FR-12b) | reject, name the instance (FR-12b) |
| No selection | use the default, show its label before launch | require a selection, start nothing |

When the ambient home's reported kind changes, its registration moves to the matching id. A default that the user marked on that id stays. Runs bound to the old id block on resume (FR-14).

## Guards

The core of each guard comes from U-1 (user-requested). Parts marked "derived" are proposed. Each guard is an acceptance criterion.

- G-1 Explicit choice: every chat and lane runs on the account the user selected, or on the default that Ptah showed before launch. Derived: with no compatible default, Ptah requires a selection. Test: AC-9, AC-10, AC-11, AC-28, AC-29, AC-30, AC-31.
- G-2 No automatic rotation: Ptah never changes the account of a chat or lane by itself. Derived: this also covers schedules and successive unselected starts. Test: AC-12, AC-30, AC-31.
- G-3 No failover: when an account hits a limit, the run stops or waits on that account. Ptah does not retry on another account. Derived: the same applies to an authentication failure, a reset and a retry. Test: AC-13, AC-14, AC-32.
- G-4 No pooling of limits or usage: no surface shows a combined limit, remaining capacity or usage balance across accounts. No router or owner treats several accounts as one capacity. Usage of one account is never debited against another. Each account has its own token and spend records, and imported history stays attributed to one account. Test: AC-15, AC-16, AC-18, AC-22, AC-43.
- G-5 Label: every account has a non-empty user label, and every account surface shows it. Derived: the upgraded ambient account gets an editable initial label. Test: AC-4, AC-5, AC-36.

## Non-functional requirements

- Security (project-rule): No code path reads, copies or logs a Codex `auth.json` file or keyring entry, or extracts an OAuth token. Ptah's own handling of a user-entered API key is limited to FR-6a. API keys never appear in logs, analytics, owner keys, file names or error text.
- Security (proposed): Each Ptah-created home is a private directory with mode 0700 on POSIX systems.
- Security (proposed, D-9 g): The system rejects a Ptah-created home that is a symlink, an alias of another registered home, or a home whose physical identity changed since registration. The ambient override keeps today's behavior. The system never falls back to the ambient home silently.
- Privacy (proposed): Account email and plan come only from `account/read`. They show only in Ptah surfaces of that user.
- Concurrency (proposed): At most one credential change (sign-in, logout, key change) runs per physical home at a time, across the Electron host and the CLI host. Each change increments the home's credential revision. A completion from an older attempt is rejected. Independent homes progress in parallel.
- Electron first (project-rule): All multi-account UI ships and is reviewed in the Electron app (`apps/ptah-electron`, renderer `apps/ptah-extension-webview`).
- Compatibility (project-rule): CLI lanes, `platform-cli` and `cli-engine` keep working with an unchanged interface. A caller that passes no account follows the default table.
- Compatibility (proposed): The minimum supported Codex version stays as today (floor 0.165.0, research §4 risk 6).

## Acceptance criteria

- AC-1 (FR-1, FR-3, FR-5, FR-5a): Given one signed-in default instance, when the user adds an `openai-codex` account, then Ptah creates a new home and starts `account/login/start` with type `chatgpt` against it. Given the browser flow completes, then the new instance shows "signed in" and the default instance stays signed in.
- AC-2 (FR-5a): Given a ChatGPT sign-in in progress, when the user cancels, then Ptah sends `account/login/cancel`, the instance shows "signed out" and no other instance changes.
- AC-3 (FR-2, FR-5, FR-6a, FR-24): Given the user enters an API key for a new `codex-api` account, when Ptah signs it in, then the key reaches the App Server only as `account/login/start` type `apiKey` against that instance's home. The `codex` secret-store slot keeps its prior value and owner.
- AC-4 (FR-4, FR-23, G-5): Given the user adds an account, or renames one, with an empty or whitespace-only label, when they confirm, then Ptah rejects the input and asks for a label. The previous label stays on rename.
- AC-5 (FR-4a, G-5): Given two accounts labelled "personal" and "work", when the user opens the chat account picker, the lane account picker, the usage view, the MCP directory and run history, then each surface shows both labels.
- AC-6 (FR-6, FR-6a, NFR Security): Given sign-in, status, usage, harness and analytics flows, when a reviewer traces Ptah file reads, logs, error text, owner keys and analytics records, then no code reads a Codex `auth.json` or keyring entry, no token is extracted, and no log line, error, owner key or record contains a key or token. The only key transfer is the FR-6a `account/login/start` call.
- AC-7 (FR-7, FR-25): Given two signed-in `openai-codex` accounts, when the user signs out of one, then only that one shows "signed out" and the other still runs a chat.
- AC-8 (FR-9): Given an `openai-codex` instance whose home reports an API-key account, and a `codex-api` instance whose home reports a ChatGPT account, when Ptah checks readiness, then each shows "not ready" with the reason. Ptah starts no run on either.
- AC-9 (FR-10, FR-12a, G-1): Given accounts A and B under `openai-codex`, when the user selects B and starts a chat, then the App Server for that chat runs with B's home, the launch shows B's label before start, and the chat header shows B's label.
- AC-10 (FR-11, G-1): Given accounts A and B, when the user spawns a lane with account B in Electron, then the lane runs with B's home. Given the same request through `cli-engine`, then the result is the same.
- AC-11 (FR-12, FR-15, FR-27, G-1): Given an existing user with only the ambient home signed in with ChatGPT, when they update Ptah and start a chat with no action, then the chat runs on the ambient home as before, and the launch shows the ambient account's label.
- AC-12 (G-2): Given a chat or lane bound to account A, when time passes, a limit resets, or a new chat starts, then no code path changes the account of that run. Given three successive starts with no selection, then each uses the same shown default. Only a user selection changes the account of later runs.
- AC-13 (G-3): Given a chat on account A, when A hits a usage limit, then Ptah shows the limit error with A's label and stops or waits. It starts no request on account B.
- AC-14 (G-3): Given a lane on account A, and separately a chat on account A, when A fails authentication, then the run fails with A's label in the error. No retry runs on another account.
- AC-15 (G-4, FR-16): Given accounts A and B with plan limits and past usage, when the user opens the usage view, then Ptah shows each account's limits and usage separately. No total, combined remaining value or combined usage balance appears.
- AC-16 (G-4, FR-18): Given two homes signed in to the same subscription, when Ptah builds quota owners, then it keeps two owners, does not add their limits as capacity, and does not debit A's usage against B.
- AC-17 (FR-16): Given a ready ChatGPT account B with no live session, when the usage probe runs, then it reads B's limits without an error, and the Electron host does not throw for B. Given a signed-out home C and a wrong-kind home D, then the probe sends no `account/rateLimits/read` to C or D, and each shows its status instead.
- AC-18 (FR-17, FR-18, G-4): Given two usable `codex-api` accounts, when each runs a request, then token and spend records go to each account's own owner. No owner key contains the API key. No plan limits show for them.
- AC-19 (FR-13, FR-14): Given a chat started on account A, when the user selects account B and resumes that chat, then the resume uses A. For chats and for lanes in both hosts: given a restart, or a relabel of A, then resume runs on A. Given A is signed out, removed, its home check fails, or Ptah changed A's credentials (revision changed), then resume blocks execution with a message that names A. It does not run on B.
- AC-20 (FR-19, FR-20): Given home A trusts the workspace and home B does not, when the user starts a chat and a lane on B, then each launch uses B's trust and MCP names, and the lane keeps the inline Ptah MCP gateway. Ptah makes no persistent harness, trust or MCP write: `config.toml` of A and of B is unchanged.
- AC-21 (FR-19, FR-21): Given home A lists an MCP server that B does not list, when the user opens the MCP directory, then A's server shows under A's config path only. A launch on B does not include it.
- AC-22 (FR-22, G-4): Given an import root list with two references to physical root R1 (n1 sessions) and one reference to a distinct root R2 (n2 sessions), when import runs twice in Electron and twice in the CLI host, then exactly n1 records belong to R1's instance and n2 to R2's, and the second run adds zero. After a relabel, the same records show the new label.
- AC-23 (NFR Security): Given a new account, when Ptah creates its home on Linux or macOS, then the directory mode is 0700.
- AC-24 (NFR Security): Given a Ptah-created home path that is a symlink or resolves to another registered home, when Ptah registers or launches it, then Ptah rejects it with a message. It does not use the ambient home instead. This check is separate from AC-22.
- AC-25 (NFR Concurrency): Given a sign-in in progress on home A, when a second sign-in or logout starts on A in the same host or in the other host, then Ptah blocks or rejects the second action. A late completion of a stale attempt does not change A's state. A sign-in on home B proceeds at the same time.
- AC-26 (FR-23): Given the default instance, when the user tries to remove it, then Ptah does not offer removal. Given a non-default instance, when the user removes it, then it no longer shows in any picker.
- AC-27 (NFR Compatibility): Given a lane or benchmark caller in `platform-cli` or `cli-engine` that passes no account, when it runs, then it follows the default table, and its interface is unchanged. Given no compatible default, then it fails with a message that asks for an account and starts nothing.
- AC-28 (FR-12, default table, G-1): For each case, Ptah never registers the ambient home under both ids. (a) Ambient ChatGPT and two named `codex-api` keys, no `codex-api` default: an unselected `codex-api` start asks for a selection and starts nothing. (b) Ambient API key and two named ChatGPT accounts: the same for `openai-codex`. (c) Ambient signed out: an unselected `openai-codex` start uses the ambient home and shows today's sign-in prompt. (d) The user marks B as the `codex-api` default: an unselected `codex-api` start uses B and shows B's label before launch. (e) The ambient kind changes from ChatGPT to API key: the ambient home leaves the `openai-codex` default and shows under `codex-api` only.
- AC-29 (FR-12b, G-1): Given an explicit selection of an instance that is removed, signed out or of the wrong kind, when a chat or lane starts, then Ptah rejects it with a message that names that instance. No other instance runs.
- AC-30 (FR-10a, G-1, G-2): In one workspace, for `openai-codex` (A, B) and for `codex-api` (C, D): given chat 1 starts with A and chat 2 starts with B before chat 1's App Server is up, then chat 1 runs on A and chat 2 on B. The same holds for C and D. Neither start changes the other's account.
- AC-31 (FR-10a, FR-11, G-1, G-2): Given two lanes in one workspace with different selections, started at the same time in Electron and in `cli-engine`, then each lane runs on its own selected home in both hosts.
- AC-32 (G-3): Given a lane on account A, when A hits a usage limit, then the lane stops or waits with A's label. No retry, reset or later lane start uses B unless the user selects B.
- AC-33 (FR-26, NFR Concurrency): Given an idle probe started on home A, when the user signs out of A, or signs A in to a new account, before the probe result arrives, then Ptah drops the old result. A's status, owner and limits show the current state. A launch on A at that time does not use the old credentials or old owner. A probe and a chat on home B continue.
- AC-34 (FR-26, NFR Concurrency): Given a probe on home A started by the CLI host, when the Electron host changes A's credentials, then the CLI probe result is dropped, and the reverse holds.
- AC-35 (FR-20a): Given `initialize` reports a home that differs from the selected home, when login, logout, status read, usage probe, chat or lane starts, then Ptah stops it with a message before any `account/*` RPC.
- AC-36 (FR-27, FR-23, G-5): Given an existing single-account user who updates Ptah, then the ambient account shows a non-empty initial label in the pickers. When the user renames it to "personal", then pickers and run history show "personal". The run binding and the spend owner of that account do not change, and resume of an older run on it still runs.
- AC-37 (FR-14): Given a `codex-api` instance whose key a process outside Ptah replaced, and `account/read` still reports the same kind and no id, then Ptah makes no claim that it detects the change. The document and UI text do not promise this detection.
- AC-38 (FR-14a): Given a run on A is blocked on resume, then its history is still readable. Given home B holds a session with the same thread id, then history of the run on A shows only A's session.
- AC-39 (FR-24): Given the `codex` slot holds the key of instance A, when the user adds instance B with another key, runs a request on B and signs out of B, then the `codex` slot value is unchanged and A still signs in and runs.
- AC-40 (Preserved, NFR Security): Given `$CODEX_HOME` is a symlink to a unique directory that no other instance uses, when Ptah starts after the update, then the ambient account works as before.
- AC-41 (Preserved, G-4): Given a user with only the ambient account, when they open each existing usage and analytics report, then the report exists and shows the same figures as before the update. Given two accounts, then each Codex figure carries one account label and no report shows a cross-account Codex total.
- AC-42 (FR-6a, FR-25): Given a failed API-key sign-in on B, then the error text contains no part of the key, and A's state does not change.
- AC-43 (G-4, FR-18): Given A and B each ran requests, when Ptah records and shows usage, then A's records change only A's figures and B's records change only B's figures. No routing decision reads a combined value.

## Dependencies

One sequence:

1. #1758 must merge first. It sets one provider id per connection (D-2..D-5). All implementation is blocked until then.
2. After #1758, the `openai-codex` part may start.
3. #1732 must merge before the `codex-api` part (FR-2, FR-6a, FR-17, FR-18 API spend, FR-24, AC-3, AC-18, AC-39, AC-42 and the `codex-api` cases of AC-28 and AC-30). It defines `codex-api`, the naming rule and the migration of mixed `openai-codex` records. Re-check D-5 when it merges.

Other dependencies:

- #1730 sets how the Codex card reads the provider id. The account UI follows it.
- Codex App Server methods `initialize`, `account/login/start`, `account/login/cancel`, `account/read`, `account/logout`, `account/rateLimits/read`.
- The named Claude account model (store, selection, leases, bindings) is the reuse base (research §1.4).

## Risks

| Risk | Likelihood | Impact | Mitigation |
| --- | --- | --- | --- |
| Sign-in, probe and chat run at once on one home and race (research §4.1). | MEDIUM | HIGH | Architect defines per-home serialization and credential revisions across both hosts. Tester covers AC-25, AC-33, AC-34. |
| Two paths alias one real dir and share one keyring entry (§4.2). | LOW | HIGH | Canonicalize and reject aliases of Ptah-created homes (AC-24). Tester adds an alias case and the ambient symlink case (AC-40). |
| Idle account usage throws in Electron (§4.3). | HIGH | MEDIUM | Developer supplies an idle profile per registered home. Tester covers AC-17. |
| Two homes on one subscription look like two capacities (§4.4). | MEDIUM | MEDIUM | Keep separate owners and never sum or debit across (G-4, AC-16, AC-43). |
| API-key spend keyed by a secret or mixed across instances (§4.5). | MEDIUM | HIGH | Key spend by a stable non-secret reference (FR-18, AC-18). Security review checks AC-6, AC-42. |
| Upstream keyring key scheme changes between Codex versions (§4.6). | LOW | HIGH | Architect adds the `initialize` home check before every account RPC (FR-20a, AC-35). |
| Ambient kind changes and leaves an id without a default. | MEDIUM | MEDIUM | Follow the default table. Tester covers AC-28 (e) and AC-27. |
| Vendor terms: ChatGPT multi-account is MEDIUM risk (R3). | MEDIUM | HIGH | Guards G-1..G-5 ship as tests. The user accepted this risk in U-1. |

## Open questions for architecture

1. D-6: where does each `codex-api` instance other than the `codex` slot owner keep its key? Options: a per-instance secret-store slot, or only in the home after `account/login/start`. The `codex` slot keeps its name and owner.
2. Removal (deletion of user data is user-reserved): should Ptah offer to delete a removed account's Ptah-owned home or sign it out first? Default until the user decides: keep the home on disk, delete nothing, sign nothing out. History stays readable (D-9 d), spend records stay attributed, and execution of its runs is blocked (FR-14).
3. Closed in round 1 by D-9 d: resume of a removed account blocks execution. History visibility follows question 2.
4. Closed in round 1 by D-9 a: no cross-account Codex total of limits or usage (G-4).
5. Should the user be able to attach an existing external directory as an account home? Default: no (DEC-3). (Scope is user-reserved.)
6. How does key replacement inside one `codex-api` instance affect its spend history?
7. Can the user move the default of the ambient home's matching id to another instance? (Marking a default on an id with no default is allowed, D-9 c.)
8. Closed by D-10: an all-provider report total may include each Codex account once, with one row per account. A Codex-only subtotal is a report figure only. No limit, balance, route or debit uses a combined value (G-4).
9. Closed by D-11: when the ambient home and a Ptah-created home resolve to the same physical directory, Ptah refuses to register or launch the Ptah-created instance (AC-24). The ambient instance stays unchanged.

## Decisions

| # | Decision | Options | Evidence | Reversible |
| --- | --- | --- | --- | --- |
| DEC-1 | Defaults follow the default table. With no compatible default, a start requires a selection. The launch shows the account before start (FR-12, FR-12a). | Force a choice on every chat; use the matching default; use the last used account. | D-9 c. G-1 needs a visible choice. "Last used" can act like silent rotation. Claude named accounts already select per workspace and scope (research §1.4). | Yes |
| DEC-2 | Resume stays on the bound account. It executes only when the FR-14 evidence matches. History stays readable when execution is blocked (FR-14, FR-14a). | Fail; switch to the current selection. | D-9 d. G-3 forbids failover. `claude-named-account-persistence.ts` already fails on mismatch (research §1.4). Schema `codex-app-server-protocol.schema.json:6773-6812`: an API-key account reports no id, and email can be null. | Yes |
| DEC-3 | New accounts get Ptah-created homes only. Attaching an external dir is out of scope and listed as open question 5. | Ptah-created only; allow any path. | Mode 0700 and alias rules are simplest to enforce on Ptah-owned dirs (`provider-account.service.ts:225-245`). U-1 does not ask for external paths. | Yes |
| DEC-4 | The default (ambient) instance cannot be removed (FR-23). | Removable; not removable. | FR-15: the ambient home must keep working with no user action. No data migration of the ambient home (research §3). | Yes |
| DEC-5 | Readiness checks the account kind against the provider id (FR-9). | Check kind; accept any signed-in home. | #1758 D-2: one provider id = one credential kind. | Yes |
| DEC-6 | Analytics and usage show per-account figures only, with no cross-account Codex total (G-4). Existing reports stay (AC-41). | Per-account only; allow a total. | D-9 a and g. U-1 forbids pooling of usage. | Yes |
| DEC-7 | When the ambient kind changes, its registration moves to the matching id. A user-marked default stays. | Move; keep the old id; register under both. | D-9 c: one id that matches the reported kind, never both. | Yes |
| DEC-8 | The upgraded ambient account gets an editable initial label (FR-27). | Initial label; ask the user at first start. | D-9 h. AC-11 requires no user action. | Yes |

## Handoff

- Next specialist: software-architect.
- Why: the shape is the question (per-instance key location, home registry, credential revisions across two hosts, per-home serialization and two-host lane selection), and the research already answered the external unknowns.

## Revision log

Round 1 (review `task-description-review.md`, direction D-9):

- F-1: G-4 covers limits and usage. FR-18 adds per-account token and spend records. AC-15, AC-16, AC-18, AC-22, AC-41, AC-43. Open question 4 closed. DEC-6 updated.
- F-2: Credential rule split into FR-6 and FR-6a. NFR Security, AC-3, AC-6, AC-42.
- F-3: Default table, FR-12, FR-12a, FR-12b, FR-15 narrowed. FR-24 keeps the slot owner. AC-11, AC-27, AC-28, AC-29, AC-39. DEC-1, DEC-7.
- F-4: FR-14 resume evidence and safe result, FR-14a history. AC-19, AC-37, AC-38. Out of scope: external replacement detection. DEC-2.
- F-5: FR-20 narrowed to Ptah persistent writes. FR-20a `initialize` check. AC-20, AC-35.
- F-6: FR-16 probes only ready ChatGPT homes. FR-26 drops stale results. NFR Concurrency across hosts. AC-17, AC-25, AC-33, AC-34.
- F-7: FR-10a captures the selection at start. AC-12, AC-14, AC-30, AC-31, AC-32.
- F-8: FR-27 initial label, FR-23 blank relabel rejected. AC-4, AC-36. DEC-8.
- F-9: FR-22 and AC-22 use duplicate import roots, two runs, both hosts. AC-24 stays separate.
- F-10: Source tags section. FR-4a, FR-5a, FR-10a split out. FR-9 tagged D-2/D-5. FR-16, FR-18 tagged R1. Guard parts marked "derived".
- F-11: One dependency sequence in Summary and Dependencies. G-5 in the vendor-terms risk row.
- Proposed Removals: Preserved capabilities section. NFR Security limits symlink rejection to Ptah-created homes. AC-40, AC-41. FR-5a keeps interactive sign-in and cancel. Open questions 8 and 9 added.
