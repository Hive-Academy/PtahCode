APPROVED

Functional merge review only. No lost behavior or tests found in libs or apps at c886a3060e.
I did not assess approval bypasses or whether the card binds the effective account and host. Security sign-off remains open.

- Of 319 changed paths, all 316 changed by only one parent match that parent's Git object exactly. HEAD^2 matches feat/pi-chat-harness.
- Electron remote-response-secrets.fixtures.ts:324 retains our instance credential source and Pi's fixture changes.
- ptah-cli-registry-anthropic-api.spec.ts:329,375 retains both endpoint and Pi approval suites in full after formatting.
- ptah-cli-registry.ts:922,980–981,1006,1043–1045,1152 retains Pi's ordering. The initial check precedes consumption, consumption precedes credential resolution, and checks repeat after preparation and at query dispatch. The drift and revocation tests at spec lines 486 and 513 pass.
- ptah-cli-registry.ts:283–305,662,722,981,1757 and helpers/ptah-cli-lane-key.ts:26–45 preserve D4, D5a, D5b and D9. Profile, connection test and spawn share resolution. A keyless lane uses the main key by default, the placeholder with a custom URL, or the daemon when neither exists. An own key keeps ollama.com. Shared Claude API still uses its host credential.
- Pi's runtime diff adds no separate lane key reader or Ollama Cloud URL builder. The D8 discovery exception predates this merge.

Focused Jest passed all 35 tests in ptah-cli-registry-anthropic-api.spec.ts and ptah-cli-lane-key.spec.ts.
