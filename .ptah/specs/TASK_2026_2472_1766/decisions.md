# Decisions - TASK_2026_2472_1766

## D1. #1758 provider-id flattening is already on main

- Decision: no rebase step; build on the current `main` history.
- Evidence: `git merge-base --is-ancestor c6bf0b84f3 HEAD` exits 0;
  `c6bf0b84f3 refactor(auth-providers,agent-sdk): one provider id per
  connection` is the flattening commit.
- Reversible: n/a (fact).

## D2. The beta, settingSources and base-URL gates keep reading `effectiveAuthEnv`

- Decision: do not move the gates to the composed child env in this change.
  Only the route log's `credential` and `endpoint` follow the child env.
- Options:
  - (a) Move every launch decision to the child env - correct only if the
    child env is the authoritative route, which is the deeper unresolved
    question (the child env deliberately ignores `authEnvOverride`, #1715).
  - (b) Leave the gates and fix only the log - observational, no behavior
    change.
- Evidence:
  - `sdk-query-options-builder.ts` (comment above `effectiveAuthEnv`): "Every
    launch decision (model, base-URL validation, settingSources, betas,
    identity prompt) reads the session's OWN env: the certified named env, a
    profile override, or the auth view of this session's resolution (B14b)."
    That is a stated design, not an accident.
  - `sdk-query-options-builder.spec.ts` ("follows authEnvOverride, the same
    env settingSources is derived from") pins `settingSources` to the
    override.
  - The gates are not alone: `validateBaseUrlForProvider`,
    `validateModelAvailability`, `resolveModelId`, `autoCompactModelClass`
    and the identity prompt all read the same env. Moving only some would
    split one decision model across two envs.
  - Issue #1766 asks to decide and record; it explicitly calls a gate change
    a behavior change out of scope for #1731.
- Known risk left open (not fixed here): a first-party API-key override over
  a third-party child resolution still sends the 1M beta to the third-party
  endpoint (`betaDecision: 'sent'`). The reverse (third-party override over a
  CLI-login child) only disables the beta. A follow-up should decide which env
  is authoritative for launch decisions as a whole.
- Chosen: (b).
- Reversible: yes - the log change is independent; the gates can move later.

## D3. Widen the route summary's env input instead of casting

- Decision: `ClaudeRouteEnv = AuthEnv | Readonly<Record<string, string |
  undefined>>` in `claude-route-summary.ts`.
- Why: the summary reads only `ANTHROPIC_API_KEY`, `ANTHROPIC_AUTH_TOKEN` and
  `ANTHROPIC_BASE_URL`; both an auth view and a composed child env are valid
  sources. A cast at the call site would hide a real type mismatch, and an
  all-optional interface is a "weak type" that a `Record` cannot satisfy.
- Reversible: yes.
