WORKS WITH LIMITS

Codex CLI 0.177.3 can run the API lane in a separate process sharing the same home. No login or config write was needed. **Do not ship the bare overrides.** A shell command inherited the fake key, and a preliminary run left a literal match in a shell snapshot. Threads also retain their original provider. Coexistence with a real signed-in account remains untested by design.

## 1. Installed CLI and configuration — VERIFIED

`command -v codex` returned `/home/<user>/.local/bin/codex`. The resolved executable was `/home/<user>/.codex/packages/standalone/releases/0.177.3-x86_64-unknown-linux-musl/bin/codex`. `codex --version` returned `codex-cli 0.177.3`.

The [official configuration reference](https://developers.openai.com/codex/config-reference/) describes `model_providers.<id>.env_key` as “Environment variable supplying the provider API key.” This is rolling documentation. The installed binary accepted the settings in both tests below. Its own `app-server --help` lists `-c, --config <key=value>` and says “Deprecated. Override a legacy configuration key.” Keep a compatibility test when upgrading.

## 2. exec — VERIFIED

The initial home had zero files. With the five overrides, the Node mock recorded `POST /v1/responses true true` (Authorization present, exact fake bearer match). The CLI printed `OK`, exited 0 and left neither auth.json nor config.toml. See `evidence` lines 1–9. This validates request construction and simulated Responses streaming only.

## 3. app-server and per-thread configuration — VERIFIED

The harness used stdio JSON-RPC, initialize/initialized, account/read with refreshToken false, thread/start and turn/start. The process override returned `account: null, requiresOpenaiAuth: false`. Both provider fields reported ptah-api. The turn went from inProgress to completed with `POST /v1/responses true true` (`evidence` 10–36). A null account is usable here.

A fresh app-server with **no -c flags**, the fake environment variable and the following thread/start fields also completed with the expected bearer (`evidence` 60–74). The harness substituted the actual loopback port.

```json
{
  "modelProvider": "ptah-api",
  "config": {
    "model_providers": {
      "ptah-api": {
        "name": "Ptah API",
        "base_url": "http://127.0.0.1:<port>/v1",
        "env_key": "PTAH_CODEX_API_KEY",
        "wire_api": "responses"
      }
    }
  }
}
```

The environment belongs to the process. Keep it out of the ChatGPT child even when selecting a provider per thread.

## 4. Shared home — VERIFIED default reset / FAILED zero persistence

A second app-server with neither overrides nor the variable returned `requiresOpenaiAuth: true` and selected `openai` for a fresh thread (`evidence` 40–47). No login or configuration file appeared. The provider ID does persist in thread state.

| Checkpoint in evidence | Regular files listed | Files matching provider ID | Files matching fake key |
|---|---:|---:|---:|
| Initial, 2–3 | 0 | 0 | 0 |
| After exec, 8–9 | 82 | 2 | 0 |
| After API app-server, 37–38 | 86 | 3 | 0 |
| After plain app-server, 58–59 | 84 | 3 | 0 |

Counts use recursive enumeration and literal byte matching including binary data, without following links or reading credential files. They are checkpoint observations. See §6 for a later exposure. **NOT VERIFIED** with a real ChatGPT login. The tests used an empty shared home and never accessed user login data.

## 5. Resume — VERIFIED provider binding / FAILED provider switching

* API → plain default, with or without explicit openai selection, returned -32600, `modelProviderNotConfigured` (`evidence` 48–56). Registering the provider definition without making it the default allowed the same thread to resume as ptah-api and complete another authenticated mock turn (116–138).
* Default → API process resumed the same ID as openai (100). Explicitly requesting ptah-api returned -32600, “Cannot change this thread's model provider from `openai` to `ptah-api` on resume.” (111–114). Start a new thread to switch billing lanes.
* For a persisted default fixture the built-in openai provider used `openai_base_url` pointing to loopback. The mock rejected WebSocket upgrade with 426 and accepted the unauthenticated POST (75–89). The reverse test checked resume, without sending a new default turn. A preliminary follow-up turn timed out in the isolated namespace and the watchdog killed that child. No external route existed.

## 6. Shell exposure — VERIFIED / FAILED default isolation

The [configuration reference](https://developers.openai.com/codex/config-reference/) says `shell_environment_policy.ignore_default_excludes` will “Keep variables containing KEY, SECRET, or TOKEN before other filters run (default: true).” A mock exec_command tested only non-emptiness. The command completion was `ENV_VISIBLE` (evidence 145). Use the command completion as evidence, since the tool call text itself names both possible markers.

After the preliminary sequence, the count-only scan found **1** matching shell snapshot and **0** other key matches. The matrix rerun ended with **0** matching files. Persistence was intermittent. The preliminary run included a forced timeout, so the trigger is unresolved.

With both `-c shell_environment_policy.ignore_default_excludes=false` and `-c features.shell_snapshot=false`, the command reported `ENV_ABSENT` (174). Three more protected trials all authenticated, returned ENV_ABSENT and had zero key matches (`guarded` 7–32, 36–61, 65–90). These tests cover ordinary shell inheritance. They do not establish secrecy against other subprocesses, same-user process inspection, existing snapshots or arbitrary host configuration. For a strict no-disk guarantee, keep the real secret outside Codex and consider a Ptah-owned authenticated loopback relay that injects it upstream.

## 7. Limits and usage — VERIFIED

`account/rateLimits/read` returned -32600, “codex account authentication required to read rate limits” (evidence 17–22). The client still received `account/rateLimits/updated` with null primary, secondary, credits and planType (34). Treat quota as unknown. `thread/tokenUsage/updated` reported the synthetic 12 input, 3 output, 15 total tokens (26–33). **NOT VERIFIED** for real upstream quota headers or billing.

## 8. Ptah integration — VERIFIED source locations / NOT VERIFIED end to end

* In `libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/codex/codex-app-server-lane.adapter.ts:437–452,478,730–740`, distinguish the API connection before the signed-out gate and runtime open. Require its own key and bind resume IDs to the lane. Keep current login checks for ChatGPT.
* Pass a lane discriminator and secret resolver through the runtime profile. In `libs/backend/codex-runtime/src/lib/codex-app-server-process.ts:249–279`, add the five provider overrides plus both shell protections only for the dedicated API child. Supply the resolved key directly in that child's env after the existing allowlist, keeping normalizedHome unchanged. Keep secrets out of argv, stored profiles, process diagnostics and global environment. Pin the production endpoint to the trusted OpenAI Responses base. Do not reuse this child for login, account probes or ChatGPT.
* `libs/backend/codex-runtime/src/lib/codex-context.ts:232–236,412–433,1159–1202,1616–1626` constructs the child and sends the tested methods. Keep ChatGPT payer admission scoped to ChatGPT. Process overrides allow existing thread RPC shapes. For API usage consume token events and skip account quota gating.

## Exact commands and evidence

From the repository root. The initial help invocation emitted a PATH helper warning because TMPDIR contained CODEX_HOME. Runtime scripts used a sibling scratch directory. Each test ran in a new network namespace with only loopback, a clean environment, and a random kernel-assigned mock port. All script paths below are inside the spike directory. The archived directories are sequential runs, never separate homes for the two lanes.

```sh
command -v codex; command -v node; command -v unshare; unshare -Urn true; uname -r; command -v setpriv
command -v ip; readlink -f "$(command -v codex)"
mkdir -p .ptah/tmp/codex-env-key-spike && cd .ptah/tmp/codex-env-key-spike && mkdir home && env -i HOME="$PWD/home" CODEX_HOME="$PWD/home" TMPDIR="$PWD" PATH="$PATH" unshare -Urn sh -c 'ip link set lo up && codex --version && codex app-server --help | head -30'
mkdir scratch
# Preliminary run with preliminary.mjs originally named spike.mjs
bash run.sh > results; tail -c 2200 results
mv home preliminary
mv spike.mjs preliminary.mjs
mkdir home
# Final matrix using the retained spike.mjs
bash run.sh > evidence
node count.mjs
mv home matrix && mkdir home
# Guard repeat using the retained guard.mjs
sed 's/spike.mjs/guard.mjs/' run.sh > guard.sh
bash guard.sh > guarded && node count.mjs
```

The run.sh launcher executes the following command. guard.sh substitutes guard.mjs.

```sh
exec env -i PATH="$PATH" HOME="$PWD/home" CODEX_HOME="$PWD/home" TMPDIR="$PWD/scratch" SHELL=/bin/sh unshare -Urn sh -ec 'ip link set lo up; ip -br link; node spike.mjs'
```

The retained Node scripts implement the mock, RPC payloads, environment injection and file counts. For exact argv, each labeled JSON array in results, evidence and guarded follows the executable name `codex` in spawn order. The fake variable was set by spawn except for plain and default-local. The principal commands were equivalent to the following, with PORT assigned by server.listen(0).

```bash
args=(-c 'model_providers.ptah-api.name="Ptah API"' -c "model_providers.ptah-api.base_url=\"http://127.0.0.1:$PORT/v1\"" -c 'model_providers.ptah-api.env_key="PTAH_CODEX_API_KEY"' -c 'model_providers.ptah-api.wire_api="responses"' -c 'model_provider="ptah-api"')
PTAH_CODEX_API_KEY=sk-fake-spike-000 codex exec --skip-git-repo-check -m gpt-5.4 OK "${args[@]}"
PTAH_CODEX_API_KEY=sk-fake-spike-000 codex app-server "${args[@]}"
codex app-server
```

The harness awaited child exits and closed the HTTP listener and connections in finally. Both final runs exited successfully. No repository source was modified.
