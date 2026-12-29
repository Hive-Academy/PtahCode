VERDICT: APPROVED

## 1. Pi context survives dispatch and awaits

I found no Pi-approved launch path that loses context and selects the main key or custom URL.
The bridge runs dispatch in AsyncLocalStorage (native-tool-bridge.ts:828-836, pi-call-context.ts:1-5,
agent-spawn-environment.service.ts:109-116,210-219). Consuming the instruction marks it used without clearing the store.
Queued dispatch passes the same ticket through beginSpawn and executeSpawn (protocol-dispatcher.ts:1700-1705,1744-1754).
The manager captures the call after registering the watchdog and the namespace restores it around execution
(agent-process-manager.service.ts:1096-1106, agent-spawn-environment.service.ts:119-136, agent-namespace.builder.ts:1351-1388).
The async path awaits preparation then calls the registry directly (agent-namespace.builder.ts:858-868,1074-1108).
Spawn resolves once. It reads Pi status before awaiting key lookup and carries the result into environment assembly
(ptah-cli-registry.ts:893,989-991,293-307,1016-1023). The other resolver calls are profile and connection test (672,732).

## 2. Pi parity with feat/pi-chat-harness

D10 restores the intended routing. A real lane key goes to https://ollama.com. Otherwise the placeholder goes
to http://127.0.0.1:11434. Pi skips the override and stops before the main-key lookup.
See ptah-cli-registry.ts:293-307,1765-1775, ptah-cli-lane-key.ts:32-45 and local-provider-entry.ts:17,76-83.
One edge differs from feat/pi-chat-harness ptah-cli-registry.ts:300-308,1767-1770. A whitespace-padded placeholder
now counts as absent. The baseline compared it literally and would have attempted direct cloud access.

## 3. Non-Pi launches

D4, D5a and D9 hold. An own key wins even with an override. Without one, a custom URL takes the placeholder.
Without either, the main key goes to Ollama Cloud if present, otherwise the daemon receives the placeholder.
The URL is read once and carried on the placeholder credential, so a mid-launch edit cannot change that selection
(ptah-cli-registry.ts:293-317,1613-1619,1765-1775,1962-1967 and ptah-cli-lane-key.ts:38-45).

## 4. Release assessment

No new Blocking or Serious defect found in c151291061. Showing the effective source and address remains a follow-up
(agent-spawn-environment.service.ts:183-190, decisions.md:15).
Focused Jest passed all 37 tests in ptah-cli-registry-anthropic-api.spec.ts and ptah-cli-lane-key.spec.ts.
The Pi cases assert the final SDK environment with and without an override (ptah-cli-registry-anthropic-api.spec.ts:437-456).
I verified queued context propagation by source inspection.
