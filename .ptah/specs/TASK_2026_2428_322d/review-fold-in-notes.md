# Fold-in notes — prepared edits for the single revise round

Written by the successor session while the cross-side review lane (`07bdaa5e`, Anubis Code) was
still running, so the evidence survives another unexpected session exit. **Nothing here is applied
to `implementation-plan.md` yet** — it is applied in one revise round together with the reviewer's
findings, so the reviewer never reads a file changing underneath it.

Every citation below was re-verified in source by this session, not copied from the self-review.

---

## Baseline correction (B-1) — #1719 is OPEN, not merged

`gh pr view 1719`: `state: OPEN`, `mergedAt: null`, head `901698c9c28a647ec38439af133008b399325fc4`
(matches D-010), commits `c2b0b8b1e7` + `901698c9c2`, base `main`.

The plan's §Baseline says "It lands **before** this work" and B0 says the branch "lands on `main`".
That is still the *intent*, but the plan reads as though it were already true.

**Edit**: state in §Baseline and in B0 that #1719 is **open and unmerged** at the time of planning,
that every batch's baseline is therefore a *branch*, not `main`, and that B0 is a real blocking
precondition — PR-1 cannot open until #1719 merges, or it must be branched off
`fix/provider-key-env-fallback-leak` and rebased after.

**All four of D-010's substantive claims re-verified from `gh pr diff 1719`:**

| Claim | Verified |
| --- | --- |
| fallback narrowed to `envSnapshot?.[authEnvVar]` only | Yes — the `?? ANTHROPIC_AUTH_TOKEN ?? ANTHROPIC_API_KEY` clauses are gone; the `authEnvVar` term stays |
| both global write pairs in `configureProviderApiKey` removed | Yes — `process.env['ANTHROPIC_BASE_URL']` + `process.env[authEnvVar]` deleted at both sites |
| `ambientAuthEnv` + `captureAmbientAuthEnv()`, `??=`, returns a copy, called from `doConfigureAuthentication` **and** the top of `clearAllAuthEnvVars()` | Yes, all of it |
| `local-native.strategy.ts:211-212` real-ollama-key write removed | Yes; its comment explicitly leaves "the placeholder write in the daemon branch above" to this redesign |

---

## SR-1 — B9 needs a positive presence assertion

Premise re-verified: `lane-acp-spawn.ts:20-22` is exactly

```ts
export function laneAcpBaseEnv(): Record<string, string | undefined> {
  return { ...process.env, ...CLI_CLEAN_ENV };
}
```

so every ACP lane gets the **full host env** today. `cli-adapter.utils.ts:328` is the `spawnCli`
equivalent. B9 replaces both with the ~42-name `hostEnvAllowlist()`, and its only acceptance
criterion is negative (four provider vars must be absent).

**Edit to B9 — Accept**, add:

> **Positive presence (required, derived non-circularly).** Before the edit, record the key set each
> lane base actually produces today on a realistic Windows host env — snapshot
> `Object.keys(laneAcpBaseEnv())` and `spawnCli`'s computed env on the current `main` and commit that
> fixture as `lane-env-baseline.fixture.ts`. After the edit, assert every **platform** key in that
> recorded set is still present. Derive the expected set from the *recorded baseline*, never from
> `hostEnvAllowlist()` itself, or the test asserts only that the allowlist equals itself.
> Provider-auth/identity names and the config-home names of SR-2 are the documented, intentional
> subtractions and are listed explicitly as such in the fixture.

Rationale to keep in the plan: R1 already names this failure mode ("silent in a unit test and fatal
in Electron"); B2's superset guard does not cover B9 because the lane paths had no allowlist to be a
superset of.

---

## SR-2 — config-home variables are a third category, plus `SYSTEMDRIVE`

### (a) `SYSTEMDRIVE` is genuinely missing

`build-safe-env.ts:50-81` re-read in full. It lists **32** names: `PATH`, `HOME`, `USERPROFILE`,
`TMPDIR`, `TEMP`, `TMP`, `APPDATA`, `LOCALAPPDATA`, `SystemRoot`, `COMSPEC`, `HOMEDRIVE`,
`HOMEPATH`, `windir`, `PROGRAMFILES`, `PROGRAMFILES(X86)`, `PROGRAMDATA`, `CommonProgramFiles`,
`NUMBER_OF_PROCESSORS`, `PROCESSOR_ARCHITECTURE`, `OS`, `NODE_OPTIONS`, `NODE_PATH`, `NODE_ENV`,
`npm_config_prefix`, `npm_config_cache`, `XDG_CONFIG_HOME`, `XDG_DATA_HOME`, `XDG_CACHE_HOME`,
`LANG`, `LC_ALL`, `TERM`, `SHELL`. **No `SYSTEMDRIVE`** — confirmed. The plan's "current 32 names"
count is correct.

**Edit to B2 — Contract**: add `SYSTEMDRIVE` to the additions list, and replace the hand-written
union with a mechanical derivation:

> `hostEnvAllowlist()` is built by **unioning the two existing source lists in code**
> (`buildSafeEnv`'s platform names and the certified launch list), not by transcribing them. A test
> asserts the union is equal to the union of those two sources, so a later addition to either cannot
> silently miss the shared list. A hand-copied union is the same class of drift the key-set section
> of this plan exists to prevent.

### (b) Config-home variables — a category B2's invariant leaves unassigned

B2's invariant is "no provider-**auth** or provider-**identity** name may ever appear". Config-home
variables are neither, and lane children legitimately read them.

Verified host-side readers:

| Variable | Read at | Note |
| --- | --- | --- |
| `GROK_HOME` | `libs/backend/auth-providers/src/lib/quota/provider-owner.resolver.ts:648` | **path corrected** from the self-review: `quota/`, not `providers/` |
| `KIMI_CODE_HOME` | same file `:650` | |
| `GROK_HOME` | `libs/backend/usage-analytics/src/lib/sources/grok.source.ts:17` | **additional reader the self-review missed** — constructor default |
| `KIMI_CODE_HOME` | `libs/backend/acp-runtime/src/lib/kimi-native-turn-usage.ts:85` | reads from an **`env` parameter**, not `process.env` — already threaded |
| `CLAUDE_CONFIG_DIR` | `libs/backend/agent-sdk/src/lib/session-stats/usage-source-registry.ts:12` | |
| `CODEX_HOME` | `codex-app-server-process.ts:273` | the existing correct pattern: filter everything, then add it back explicitly |

Evidence the lanes really depend on it: `kimi-cli-usage.source.ts:74-75` documents
"`KIMI_CODE_HOME` is honoured (verified against the installed CLI) so a custom config home is read
from the same account". And `claude-ambient-login-status.spec.ts:178` is an existing test named
"passes the allowlist plus `CLAUDE_CONFIG_DIR` and never an API key" — i.e. **the codebase already
has the exact pattern SR-2 prescribes**, in two places. This is a strengthening of SR-2, not a
rebuttal: the pattern exists but is applied per call site, and B9 removes the blanket inheritance
the other lanes were silently relying on.

**Edits**:
1. **B2 — Contract**: extend the invariant to three categories — provider auth, provider identity,
   and provider **config-location** names. All three are permanently off the shared allowlist.
2. **B9 — Contract**: each lane passes its own config-home variable explicitly through
   `options.env`, following `codex-app-server-process.ts:273`. Name them per lane: `GROK_HOME`
   (grok), `KIMI_CODE_HOME` (kimi), `CLAUDE_CONFIG_DIR` (claude), the antigravity home var
   (**still UNCONFIRMED — must be resolved before B9, not assumed**), opencode via
   `openCodeDataDir()` (already a function, no env var).
3. **`parity-inventory.md`**: one row per variable, `move` (not `remove`), with the reader file:line
   and the lane that must re-thread it.
4. Add to B9's dependency note: resolving the antigravity home variable is a **precondition**, since
   `provider-owner.resolver.ts:652` falls through to `~/.gemini` with no env var at all.

**Why this matters in plain terms**: a user who points `KIMI_CODE_HOME` or `GROK_HOME` at a
non-default config directory works today and would silently lose that after B9 — the lane would read
`~/.kimi-code` instead and look signed out. That is a silent capability regression and it was **not**
in the parity inventory.

---

## SR-3 / SR-4 (minor, from the self-review)

- **SR-3** — B10 Accept says "at most 13 entries", hard-coding today's Codex allowlist size (12 + 
  `CODEX_HOME`). If B2 legitimately grows the Codex list this fails for a correct change.
  **Edit**: assert against the shared anchored regex only; drop the count.
- **SR-4** — B6 Accept should state the user-visible improvement: B6 still removes
  `delete process.env['ANTHROPIC_API_KEY']` at `api-key.strategy.ts:433`, so Ptah stops destroying a
  variable the **user** set. `parity-inventory.md` user-impact row 4 already promises this; B6 does
  not assert it.

---

## SR-5 — found by this session: the removal count is inconsistent

D-011 downgraded the `envSnapshot` row from `remove-proposed` to `move`, reducing the removals
needing user approval from **five to four**. That was never propagated:

- `implementation-plan.md` §O-2 still reads "the **five** `remove-proposed` rows" and still lists
  `envSnapshot` among them;
- `parity-inventory.md` §Count still reads "7 `remove-proposed` (2 `OWNED BY HOTFIX` ..., **5**
  requiring the user's decision)".

`parity-inventory.md` §User impact row 3 *is* already updated ("this row is **no longer a
removal**"), so the document contradicts itself.

**Edit**: O-2 and §Count both say **four** user-gated removals —
`clearAllAuthEnvVars`/`clearAllTierEnvVars`, `clearLeakedProviderIdentity`, `WorkspaceLlmResolver`
ambient degradation, `CURSOR_API_KEY` ambient-first precedence — with `envSnapshot` listed as `move`
and its user-reserved remainder carried as **O-1a** instead. Count line becomes: 6 `move`-or-
`remove` ... recompute mechanically from the rows rather than editing the number by hand.
