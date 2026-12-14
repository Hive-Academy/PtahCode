## Verdict

REVISE — G-4 omits usage, the default can be undefined, and the security and resume rules require behavior that the documented API cannot support.

## Findings

1. **Blocking** — task-description.md:109,139–142,146,178,192 (G-4, DEC-6). U-1 forbids pooling both limits and usage. Separate owners and labels still allow a combined usage balance. The text leaves this guard open to architecture. Add usage to G-4 and close question 4 for pooled usage. Give A and B different token and spend records. Verify that each view and routing decision uses only the relevant account's usage, with no pooled balance or cross-account debit. Keep historical records attributed after import.

2. **Blocking** — task-description.md:80–81,99,114,127,130,175 (FR-5, FR-6, FR-24, AC-3). The ban on any code reading or copying API keys prevents Ptah from sending the user-entered key to App Server. It also prevents use of the existing Ptah secret slot. Distinguish Ptah's authorized secret handling from access to Codex credential stores. Permit the minimum handling needed for the selected instance's official login and approved storage. Keep the ban on direct access to Codex auth files and keyring entries, token extraction and secret disclosure. Check Ptah reads, logs, errors and analytics. The vendor process manages its own credentials.

3. **Serious** — task-description.md:84–90,98–99,127,135,151,181 (FR-12, FR-15, FR-24). One ambient home can default to its reported kind. It cannot provide both defaults. With ambient ChatGPT and two named API keys, AC-27 has no defined API target. The reverse case and signed-out state are also undefined. Specify the outcome for each kind with and without a matching default. Preserve existing ambient callers, show the selected account before launch and require selection if no compatible default exists. Reject an unavailable explicit selection. Test both directions, sign-out and a kind change. Never register one home under both ids. FR-24 can coexist with several keys if the existing slot retains its owner. Distinguish adding a second key from setting up the original slot. Verify that adding, using and signing out B leaves A's slot and login intact. Leave the storage mechanism to D-6.

4. **Serious** — task-description.md:88–89,143,170,177,180 (FR-13–14, AC-19). A changed API key in the same home can still report only `type: apiKey`. ChatGPT email can be null. See `codex-app-server-protocol.schema.json:6773–6812`. Home and kind alone cannot prove unchanged identity. Specify the observable evidence for resume, including a Ptah-managed credential change, and the safe result when identity cannot be confirmed. Do not promise detection of invisible external replacements. Test chat and lane resume after restart, relabel, replacement and removal. Verify history reads only the original home, even when another home has the same thread id. Keep history visibility separate from permission to execute.

5. **Serious** — task-description.md:94–95,144–145,170 (FR-19–20, AC-20). “No file in A or B changes” includes normal Codex session writes. Limit the assertion to persistent harness, trust and MCP changes by Ptah. Verify that both chats and lanes read the selected configuration, retain inline gateway delivery and leave both configurations unchanged. Require a mismatched `initialize` home to stop the operation before any account RPC, including login, logout and idle probes. A launch-only risk note misses these processes (R1:19,98).

6. **Serious** — task-description.md:91,100,118,141,149,165 (AC-17, AC-25). Two credential changes are covered. A late probe can still restore old limits after logout or a new sign-in. Specify ordering across Electron and CLI for the same physical home. Start an idle probe, change credentials, then deliver the old result. Verify that status, owners and limits stay current and that a concurrent launch cannot use stale credentials. Let B continue. Test signed-out and wrong-kind homes separately from a ready idle ChatGPT home. Only the latter should receive a plan read (R1:98–103).

7. **Moderate** — task-description.md:85–87,106–108,133–138 (G-1–3). A workspace preference can pass a single launch test while two pending chats overwrite each other's selection. Test overlapping chats and lanes with different selections in one workspace, for both ids and both lane hosts. Verify the displayed default when omitted. Add a lane limit case, a chat authentication failure and successive unselected starts. Check that no retry, reset or later launch silently selects a different account.

8. **Moderate** — task-description.md:79,90,98,110,128–129,135 (G-5). An upgraded ambient account has no specified user label. AC-11 requires no action. Define a visible, editable initial label for that case and test that the user can replace it. Reject blank labels on rename as well as creation. Verify the new label in history and pickers without changing the binding or spend owner.

9. **Moderate** — task-description.md:97,116,146,148 (AC-22, AC-24). Registration rejects the duplicate home used in the analytics test. Supply duplicate references to one physical root at import, alongside a second distinct root. Run import twice in Electron and CLI. Verify exact counts and stable instance attribution, including after relabel. Keep alias rejection at registration separate (R1:69–72,104).

10. **Moderate** — task-description.md:76–110,114–121 (source tags). Keep FR-1–4's account, home and label goals and G-1–5's core guards user-requested. Split out workspace persistence, shown defaults, every-surface display, schedules and auth failure behavior as derived proposals. FR-16's idle probe and FR-18's owner key are research proposals supporting U-1. Tag the provider split and readiness kind constraint as project rules under D-2/D-5. Only slot preservation in FR-24 is settled. Default ownership and omitted-account behavior are proposals. Keep official login, credential isolation, ambient compatibility, harness read policy, Electron priority and CLI compatibility as project rules. Mark cancellation and the exact fallback policy separately from those rules. Keep the other proposed lifecycle, privacy, concurrency and version choices explicit.

11. **Minor** — task-description.md:10,155–156,171. The summary gates all implementation on both merges. Dependencies gate only the API part on #1732. State one sequence consistently and retain the D-5 recheck. Include G-5 in the risk table's test list.

## Coverage of user decisions

| Decision | Requirement and check | Assessment |
| --- | --- | --- |
| U-1 several sign-ins and keys, one home each | FR-1–3, FR-5, FR-9, AC-1, AC-3, AC-8, AC-18, AC-24 | Partial. Exercise two usable keys and both kind mismatches. |
| U-1 choose per chat | FR-10, FR-12, G-1, AC-9, AC-11 | Explicit choice covered. Mixed defaults and concurrent choices need checks. |
| U-1 choose per lane | FR-11–12, G-1, AC-10, AC-27 | Both hosts named. Default case incomplete. |
| U-1 no automatic rotation | G-2, FR-13–14, AC-12, AC-19 | Bound runs covered. Check successive launches. |
| U-1 no failover on limit | G-3, AC-13–14 | Chat limit covered. Lane test uses auth failure only. |
| U-1 no pooling of limits or usage | G-4, FR-16–18, FR-22, AC-15–18, AC-22 | Limits covered. Usage guard incomplete. |
| U-1 user label | FR-4, FR-23, G-5, AC-4–5, AC-9 | New accounts covered. Upgrade and rename incomplete. |
| U-2 one consumer Antigravity sign-in | Out of scope, lines 54–56. No FR/G/AC id. | Covered by document inspection. Shared credentials and logout explain the exclusion. Multiple Google identities stay with gemini-api under #1732. |

## Lane-introduced constraints

- DEC-1 and DEC-4 couple omitted selection to an undeletable ambient account. Question 7 leaves default changes unresolved.
- DEC-2 blocks resume on mismatch. FR-23 adds removal. Neither choice authorizes deleting homes, history or spend records.
- DEC-3 limits new homes to Ptah-created directories. Mode 0700, blanket symlink rejection and physical identity checks affect which paths work.
- FR-7–8, FR-16–17 and FR-21–22 add logout, status, idle reads, observed spend, MCP directory details and multi-home import. DEC-6 restricts historical displays. Verify the effect on existing reports.
- G-2 extends to schedules. G-3 includes authentication failure. The privacy rule and version floor also go beyond U-1.

## Proposed Removals

- **Potential loss of existing ambient access** (lines 90,116,148). Blanket symlink rejection could disable an existing unique ambient override. R1:99 documents acceptance of a truthy override. Check a valid symlink to a unique home separately from duplicate paths. Preserve existing access unless the user approves its removal.
- **Potential loss of reporting** (lines 178,192). Check whether any existing historical summary disappears under DEC-6. The evidence confirms a one-home source only. Preserve existing single-account reports and flag any actual removal for user approval.
- FR-5 replaces the CLI login route with official RPC login. Preserve interactive ChatGPT sign-in and cancellation. No deletion of existing user data is approved.

## Re-review round 1

Verdict: APPROVED

The revision resolves both blockers and all serious findings. The remaining edits concern wording and references to settled decisions.

| Finding or removal item | Status | task-description.md lines and evidence |
| --- | --- | --- |
| 1. Usage pooling | resolved | 117, 154, 184–187, 212. Separate records and balances. No cross-account debit or combined routing input. |
| 2. API-key handling | resolved | 98–101, 159, 172, 175, 211. Ptah may store the entered key and send it only to the selected login RPC. Codex credential stores remain off limits. |
| 3. Defaults and slot ownership | resolved | 108–110, 124, 131–145, 196–198, 208. The table covers both kinds, sign-out, missing defaults and explicit choices. B leaves A's slot and login intact. |
| 4. Resume evidence | partly | 68, 111–113, 188, 206–207. Observable evidence and revision checks resolve the execution risk. Lines 123 and 244–245 still leave removed-account history open despite FR-14a and AC-38. Align them with D-9(d). Keep file deletion separate. |
| 5. Harness and home verification | resolved | 118–120, 189–190, 204. Normal session writes are allowed. A home mismatch stops all listed operations before account RPCs. |
| 6. Concurrent changes and probes | resolved | 115, 126, 163, 186, 194, 202–203. Both hosts discard stale results. Launch and idle cases are covered. |
| 7. Selection and failover | resolved | 106–110, 178–183, 199–201. Pending starts retain their selection. Tests cover concurrent lanes, limits, authentication failure and successive starts. |
| 8. Ambient label | resolved | 123, 127, 173–174, 205. Upgrade and rename preserve ownership and binding. |
| 9. Import deduplication | resolved | 122, 191, 193. Duplicate input roots and repeated imports are tested separately from alias rejection in both hosts. |
| 10. Source tags | partly | 96–106, 115–117, 149–155, 165. Most tags are corrected. Mark every-surface display in G-5 as derived to match FR-4a. Separate interface compatibility from the D-9(c) default policy. |
| 11. Dependencies and risk list | resolved | 10, 218–220, 239. One merge sequence and all five guards. |
| Removal 1. Ambient access | resolved | 75, 161, 193, 209. Unique ambient symlinks remain valid. D-11 settles the collision case at line 251. |
| Removal 2. Existing reports | resolved | 76, 154, 210, 250, 262. Existing reports and single-account figures stay. D-10 settles the all-provider total. |
| Removal 3. Interactive login | resolved | 74, 98–99, 170–171. Browser login and cancellation remain available through App Server. |

### New Blocking or Serious findings

None.

### Consistency of D-10 and D-11

- **D-10 is consistent with U-1.** An all-provider report may count each Codex account once and show a row for each account. No combined value may control a limit, balance, route or debit. Close question 8 at line 250 with D-10. Distinguish the all-provider report total from a Codex-only subtotal in AC-41 and DEC-6 (lines 210 and 262).
- **D-11 is consistent with U-1.** Refusing registration or launch of the colliding Ptah-created instance preserves one physical home per account. The ambient instance stays unchanged. Close question 9 at line 251 with D-11 and name the ambient collision in AC-24 (line 193).
- **Both preserve U-2.** Neither changes the single Antigravity consumer sign-in or adds Google account management to this task.
