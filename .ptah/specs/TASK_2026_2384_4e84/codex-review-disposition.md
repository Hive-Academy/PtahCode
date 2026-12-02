# Codex review disposition (round 1)

Source: `codex-review.md` (Codex CLI lane, agent e449e7fe-be08-482e-980c-cab11fff3620).

1. Effective permission — non-issue. Confirmed, no change.
2. Registry ordering — non-issue. Confirmed, no change.
3. Plain Error and callers — non-issue. Confirmed, no change.
4. Regression test reachability — non-issue. Confirmed, no change.
5. **Credential ordering is unasserted — actionable (test coverage, low). FIXED.**
   Exposed `getProviderKey` from `buildHarness()` in
   `ptah-cli-registry-permission-routing.spec.ts` and added
   `expect(getProviderKey).not.toHaveBeenCalled()` to the three refusal cases
   in the new `plan+deliverables refusal` describe block. Re-ran
   `npm run verify -- --related -p @ptah-extension/cli-agent-runtime,@ptah-extension/vscode-lm-tools`
   — passes.
6. Call-site coverage — non-issue. Confirmed, no change.

No second revise round needed: the only actionable finding is closed.
