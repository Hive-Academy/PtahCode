# Batch 2D-H • Electron Pi chat host

## Result

The Electron bootstrap now supplies a stable Pi runtime port to the provider-session composition. Pi remains off by default. The host checks Linux support and generation before creating services. It captures the original main window during chat preparation, checks the same window and frame at acquire, and revokes the chat on window destruction or main-frame navigation. No focused-window fallback is used. No new dependency or build step.

- One connection and one journal per composition. The runtime is replaced after retirement and the next open awaits shutdown. Each live chat has its own utility process, isolated state, grant signal, tool bridge, approval sink and history binding. The normal per-destination consent decision is reusable. The utility factory resolves `pi-worker.mjs` alongside main in development and in `app.asar.unpacked` when packaged, as specified by electron-builder.yml. It supplies piEnvironment and cleans scratch state on fork failure or exit.
- Source consent precedes tool discovery, prompt assembly, journal creation and worker start. On open the binding is remembered. History uses `userData/pi/history`, a registered canonical workspace and a revision covering the endpoint, provider protocol and loaded limits. Chat resume restores the journal. Generic provider history load is unavailable for Pi because PiChatRuntime explicitly refuses load. Dedicated offline history UI and deletion are outside this batch.
- A Gate for each operation uses the runtime’s call-specific approval sink. Decline and explicit cancel return distinct denied and cancelled outcomes. Interrupt suppresses late replies. A mode change revokes old approvals and leases permanently and replaces the bridge. The stable session object stays in the pool. Plan is read-only, other modes privileged, phase unspecified. Normal turn end and idle eviction preserve a lane lease. Interrupt, full closure, mode change, owner loss and disable invalidate it.
- The host serializes the worker body once into the connection. Existing inference validation adds OpenAI usage streaming and enforces the shared 4 MiB byte limit plus actual model capacity. Tool input retains its separate 1 MiB limit. Approved search returns JSON text, trimmed query length 1–512 and optional integer limit 1–16. Catalog entries use unique worker-compatible names and JSON object schemas. Main keeps the SDK out of the host request estimate. The estimate includes direct tools and representative coding schemas. The prompt spec separately measures actual pinned SDK bodies.
- Exact protected values observed during authorized sends are retained in process memory for journal and tool redaction until disposal. No key is passed in worker configuration, approval cards or logs. Integration tests use a fake local key, a loopback server and source with key, password, token, a data URL and long base64. No real credentials were accessed.

## Review fixes

- 3A S1 and M1–M4. Ignore unrelated secret events. Recheck the grant after pending microtasks and a setImmediate following a key read. A surviving coalesced caller retries in its own window when the first caller disappeared without answering. Explicit Cancel applies to both. Selection does no writes. Persist slot changes with grants or revocation. Disable and explicitly re-enable to retry a failed consent write. The destination stamp includes the complete stored entry.
- The fourth Gate parameter is mandatory. Pi lane messages omit delivery and the bridge refuses explicit delivery. The enforced-routing test covers a symlinked workspace, skill read and real namespace spawn. No route, routingSource or model was injected. No agent namespace edit was needed. The bridge canonicalizes registered folders, rejects unresolved matches, accepts trailing slashes and escaped leading brackets, and skips vanished files.
- Long workspace rules preserve whole leading sections and a named read-before-editing marker. Both profiles exercise this checkout’s CLAUDE.md. Long roles shorten as well. The host logs workspace shortening once per chat.
- 1A M1 and M2. Runtime disposal alone left a pool entry. The new profile-scoped retirePi removes live Pi entries, including running ones, and keeps other profiles intact. A single revoked grant can retire its individual entry. Only idle or evicted Pi entries receive the idle close option. Real-pool tests cover disable/enable, warm native ID mismatch, wrong returned ID, run ID mismatch, history admission and concurrent isolated chats. The composition suite covers real runtime, connection, Gate, bridge, tools and journal with a scripted in-process worker and fake manager. Both diagnostic and lane handlers assert async Pi dispatch context. The tests include ask → plan → ask, cancelled and denied writes, late approval after interrupt, approved bash, lane lease expiry, original-window loss, loopback inference, journal restore and secret exclusion.

## Isolated Linux development smoke procedure for the coordinator

Use an existing current development distribution containing main.mjs, pi-worker.mjs and the renderer. This procedure was not run. Start a loopback-only OpenAI-compatible Studio model first. Adjust its port, exact loaded model ID and limits below. Use only a disposable test key accepted by that server. Run in a fresh Bash subshell at the worktree root on a supported Linux desktop with an unlocked Electron keyring. The workspace must be separate from the isolated home. Keep the desktop session’s display, keyring and runtime variables.

```bash
set -euo pipefail
set +x
unset fixture_key
umask 077
sandbox=$(mktemp -d)
export HOME="$sandbox/home"
export XDG_CONFIG_HOME="$sandbox/config" XDG_CACHE_HOME="$sandbox/cache"
export XDG_DATA_HOME="$sandbox/share" XDG_STATE_HOME="$sandbox/state"
export PTAH_SETTINGS_DIR="$HOME/.ptah-dev" NODE_ENV=development
mkdir -p "$PTAH_SETTINGS_DIR" "$XDG_CONFIG_HOME/Ptah Dev" "$sandbox/work"
printf '%s\n' 'A local Pi smoke test.' > "$sandbox/work/README.md"
cat > "$PTAH_SETTINGS_DIR/settings.json" <<'JSON'
{
  "authMethod": "thirdParty",
  "anthropicProviderId": "ptah-pi",
  "provider.ptah-pi.enabled": true,
  "provider.custom.entries": [{ "id": "studio", "name": "Studio", "lane": "openai", "baseUrl": "http://127.0.0.1:8080/v1" }],
  "provider.ptah-pi.selection": {
    "sourceId": "unsloth-local",
    "connectionId": "studio",
    "model": "qwen",
    "contextWindow": 8192,
    "outputLimit": 1024,
    "toolProfile": "coding",
    "promptProfile": "small"
  }
}
JSON
cat > "$sandbox/seed.cjs" <<'JS'
const {app, safeStorage} = require('electron');
const fs = require('node:fs');
const path = require('node:path');
app.setName('Ptah Dev');
const dir = path.join(process.env.XDG_CONFIG_HOME, 'Ptah Dev');
app.setPath('userData', dir);
app.whenReady().then(() => {
  if (!safeStorage.isEncryptionAvailable() ||
      safeStorage.getSelectedStorageBackend() === 'basic_text') throw Error();
  const value = fs.readFileSync(0, 'utf8');
  if (!/^[!-~]{16,8192}$/.test(value)) throw Error();
  const encrypted = safeStorage.encryptString(value).toString('base64');
  fs.writeFileSync(path.join(dir,'secrets.json'),
    JSON.stringify({'ptah.auth.provider.studio': encrypted}),
    {flag:'wx',mode:0o600});
  app.exit(0);
}).catch(() => app.exit(1));
JS
read -rs -p 'Disposable loopback test key: ' fixture_key
printf '\n'
printf '%s' "$fixture_key" | node_modules/.bin/electron "$sandbox/seed.cjs"
unset fixture_key
node apps/ptah-electron/scripts/launch.js "$sandbox/work"
```

The script seeds a new file only, using the encrypted base64 format of ElectronSecretStorage.store. It does not echo the input or place it in arguments, the exported environment, settings or a grant. Do not continue on a seed failure. The launcher sets development mode, and main.ts selects `$XDG_CONFIG_HOME/Ptah Dev` and `$HOME/.ptah-dev`. Leave conflicting provider and workspace overrides unset. Start a new chat in the scratch folder, ask it to read README.md and report its first line, check the native dialog’s Studio destination and choose Allow. Confirm one local answer, close and resume the same chat. Approval for a command is separate from consent to the model connection. Exit the isolated instance before disposing of the scratch data.

## Verification

All checks were sequential. No builds, installation, Nx commands, live providers, packaged launch or renderer checks. The Ptah TypeScript diagnostics service timed out twice after 45 seconds. The direct compiler and focused Jest suites provide the verification below.

```bash
npx jest --config apps/ptah-electron/jest.config.ts --runInBand --coverage=false --runTestsByPath apps/ptah-electron/src/di/pi/pi-composition.spec.ts apps/ptah-electron/src/di/pi/pi-connection.spec.ts apps/ptah-electron/src/di/pi/pi-gate.spec.ts apps/ptah-electron/src/di/pi/pi-operations.spec.ts apps/ptah-electron/src/di/pi/pi-lane-policy.spec.ts apps/ptah-electron/src/di/pi/pi-tools.spec.ts apps/ptah-electron/src/di/pi/pi-prompt.spec.ts apps/ptah-electron/src/di/pi/../provider-session-composition.spec.ts
npx jest --config libs/backend/vscode-lm-tools/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/native-tool-bridge.spec.ts
npx jest --config libs/backend/rpc-handlers/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/rpc-handlers/src/lib/chat/provider-session-host/provider-session-pool.spec.ts
npx tsc --noEmit --project apps/ptah-electron/tsconfig.app.json --pretty false
npx eslint apps/ptah-electron/src/di/pi/pi-{composition,composition.spec,connection,connection.spec,gate,gate.spec,tools,prompt,prompt.spec}.ts libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/{native-tool-bridge,native-tool-bridge.spec,effective-tool-list}.ts apps/ptah-electron/src/di/pi/pi-{operations,lane-policy}.spec.ts apps/ptah-electron/src/di/provider-session-composition.ts apps/ptah-electron/src/activation/bootstrap.ts libs/backend/rpc-handlers/src/lib/chat/provider-session-host/provider-session-pool{,.spec}.ts libs/backend/provider-session-contracts/src/lib/provider-session.types.ts
npx prettier --write apps/ptah-electron/src/di/pi/pi-{composition,composition.spec,connection,connection.spec,gate,gate.spec,tools,prompt,prompt.spec}.ts libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/{native-tool-bridge,native-tool-bridge.spec,effective-tool-list}.ts
```

Electron passed 236 tests across eight suites. The native bridge passed 25 and the pool passed 52. Earlier iterations found a trailing-slash regression, call-specific approval wrapping, mock resume attachment omission, worker refusal framing and strict catalog typing. Each was corrected and the affected suites rerun. Jest emitted config module warnings for the two library suites.

The Electron application type-check passed. ESLint found zero errors and four max-lines warnings in bootstrap.ts, provider-session-composition.ts, pi-composition.ts and pi-connection.ts. Prettier was scoped to the Pi and bridge files listed above and this report to avoid unrelated formatting changes in shared files and the two fourth-argument-only specs.
