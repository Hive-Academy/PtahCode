VERDICT: REVISE

## 1. What the user approves and what runs

The card shows **Agent provider** `ollama-cloud` and **Agent key** `instance`, even with no lane key.
It includes name, model, tier and lane update time but omits the effective account source and host.
See agent-spawn-environment.service.ts:173-190 and permission-request-card.component.ts:93,114,145-147,173,204-226.

For a lane without its own real key, the same card covers three launches.

- With a main key and no override, the main Ollama Cloud account supplies the key and quota at `https://ollama.com`.
- A custom URL takes precedence over the main key. The configured endpoint receives a placeholder and determines any account used.
- With neither, the placeholder goes to `http://127.0.0.1:11434`. The daemon can use its own Ollama sign-in.

See ptah-cli-lane-key.ts:37-44, ptah-cli-registry.ts:290-307,979-981,1006-1012,1596-1609,1753-1767 and local-provider-entry.ts:17,76-94.

## 2. Changes after approval

No check directly compares the main key, its revision or the override. Either can change while all six fields stay equal.
The repeated checks rebuild the same lane metadata. Credential resolution reads current settings, and the placeholder path reads the URL again.
A change before resolution can therefore switch accounts or destinations without a new approval.
See ptah-cli-registry.ts:290-307,884-922,981,1006,1043-1045,1152,1757-1762 and agent-spawn-environment.service.ts:183-190.

On `feat/pi-chat-harness`, the lane key itself was also outside the comparison. A secret-only change was invisible.
Ordinary lane-key edits did update `updatedAt`, so a completed edit normally invalidated approval. The key write preceded config persistence.
The new main-key and URL settings have no such lane timestamp protection. Previously a missing lane key selected the daemon.
See that branch’s agent-spawn-environment.service.ts:183-190 and ptah-cli-registry.ts:300-308,558-572,903-910,988,1017,1767-1770.

## 3. Who receives the data

The main-key fallback stays with the named provider. A custom endpoint can belong to another operator and receive prompt data
while the card still names only Ollama Cloud. The placeholder keeps the main key out of that request.
See ptah-cli-lane-key.ts:40-44, ptah-cli-registry.ts:303-307,1757-1767 and agent-spawn-environment.service.ts:183-190.

## 4. Serious — fix before release

Approval can authorize spending on a different account or disclosure to an unnamed destination under an identical card.
Use one Ollama route resolver for approval and spawn. Show the effective source (lane, main, daemon or custom) and sanitized origin.
Bind approval privately to the exact endpoint and an opaque credential revision that changes on replacement.
Compare the resolved launch snapshot with approval and require fresh approval on mismatch. Build the environment from that same
snapshot without rereading settings. Keep secrets off the card. Apply this at ptah-cli-registry.ts:896-904,981-1012,1757-1767.
