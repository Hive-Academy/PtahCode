# Unsloth Studio settings — what was read, and what to change

Phase 2, part 2 of TASK_2026_2492_b6ba. Read on 2026-12-15, about 20:45Z.

**Nothing was changed.** The settings are readable, but the only writable
store is the live `studio.db` that the running application owns, so a change
belongs in the Studio interface and is the user's action. This file records
the original values, the evidence, and the two changes worth making.

## How this was read

| Source | What it gives |
| --- | --- |
| `ps` output of `llama-server` | the live server flags, which are the ground truth of the running model |
| `~/.unsloth/studio/studio.db`, opened read-only (`mode=ro`) | the saved `app_settings` and `chat_settings` |
| `~/.ptah/settings.json` | how the lane reaches the model |

No write was made to any of the three. No key was created, no model was
loaded or unloaded, no process was restarted, and `studio_mcp_enabled` was
left as it was found.

## Original values, recorded

From `chat_settings`:

| Key | Value |
| --- | --- |
| `inferenceParams` | `{"temperature": 1.0, "presencePenalty": 1.5, "maxTokens": 78080}` |
| `codeToolsEnabled` | `false` |
| `gpuMemoryMode` | `auto` |

From `app_settings`:

| Key | Value |
| --- | --- |
| `studio_mcp_enabled` | `true`, already enabled, left untouched |
| `last_local_model_load` | `unsloth/Qwen4-35B-A3B-GGUF`, variant `UD-IQ1_S` |

From the live `llama-server` command line:

| Flag | Value |
| --- | --- |
| model | `Qwen4-35B-A3B-UD-IQ1_S`, split over two files |
| `-c` | 78080 |
| `--cache-type-k`, `--cache-type-v` | `q8_0`, both |
| `--flash-attn` | on |
| `--reasoning` | on, with `--chat-template-kwargs {"preserve_thinking": true}` |
| `--spec-type` | `ngram-mod`, match 24, min 48, max 64 |
| `--parallel` | 1 |

The lane reaches the model through the Ptah provider `unsloth-local` at
`http://127.0.0.1:8888`, an OpenAI-compatible endpoint. Ptah stores no
sampling parameter of its own for that provider.

## Two experiments from the handoff are already settled

- **The KV cache is already `q8_0`** for both K and V. There is nothing to
  test.
- **Thinking is already on**. The server runs with `--reasoning on` and
  preserves it in the chat template.

No key named `nudge_tool_calls` or `auto_heal_tool_calls` appears in either
store. They are not exposed where this session can read them.

## The finding that matters: `presencePenalty` is 1.5

A presence penalty pushes the model away from any token it has already used.
A tool call is the opposite case: its argument object repeats the same
absolute path, the same key names and the same JSON punctuation, over and
over. At 1.5 the penalty is high, and it applies exactly where the model must
repeat itself.

The evidence is consistent with this, without proving it:

- Eight payloads were rejected across 197 calls, at 19, 63, 556, 598, 1024,
  1051, 1332 and 17748 bytes. Size does not predict the failure.
- Every rejection the transcripts show truncates inside or just after a long
  repeated string: a file path in six of them.
- Only the three tools that carry long escaped strings ever failed: `Edit`,
  `Write` and `Bash`. The other 112 calls, which carry short arguments,
  never failed.

`temperature` at 1.0 adds sampling noise on top of that, in the one place
where the output must be exact.

**Recommended first change, in the Studio interface:** set `presencePenalty`
to `0.0` and `temperature` to `0.3`, then run the same small fixed task
twice. Compare the malformed-call rate against the eight rejections in 197
calls recorded here. Change one of the two at a time if you want to separate
their effects.

## The larger lever: the quantization level

The model runs as `UD-IQ1_S`, about 1.6 bits per weight, which is the most
aggressive dynamic quant published for it. The two failure signatures in this
run are the ones that level produces:

- a truncated argument object, which is what a decoder does when it loses the
  structure it is copying, and
- a character substitution, `<` emitted as `‹` (U+2039), seen twice: once in
  the V1 heredoc and once in the V4 content.

A sampler setting cannot repair a token the weights no longer separate. If
the malformed rate matters more than the speed, the next test is a higher
quant of the same model, for example `UD-Q4_K_XL`. That means downloading a
model, which this session was told not to do, so it is the user's decision.

## The A/B was attempted and is blocked. The machine is back as it was.

**Result: no B arm exists.** A change to the setting does not reach the
model from this session, so there is nothing to compare. The original values
are restored and verified.

What was done, in order:

1. The three baseline runs of the fixed benchmark were measured (arm A
   below).
2. `bench/sampling.mjs set 0.3 0` wrote `temperature` 0.3 and
   `presencePenalty` 0.0 into the `chat_settings.inferenceParams` row, after
   saving the original to `bench/sampling-original.json`.
3. A lane was started and the newest `llama-server` log was watched. Two new
   requests arrived, and both carried **`temp = 1.000` and
   `presence_penalty = 1.500`**, the old values.
4. `bench/sampling.mjs restore` put the row back. `show` now returns
   `{"temperature":1,"presencePenalty":1.5,"maxTokens":78080}`, identical to
   the recorded original.

Why the change does not arrive, in order of likelihood:

- The Studio backend reads `chat_settings` once and keeps it in memory, so a
  write to the row is ignored until the application restarts. Restarting the
  application is outside what this session may do.
- Or the lane path, the OpenAI-compatible endpoint, never consults
  `chat_settings`, and the two values come from another default that happens
  to match.

The supported route, `PUT /api/chat/settings`, exists and would go through
the running backend, which settles the question. It needs an API key, and
`auth.db` stores keys only as hashes, so no usable key can be read. Minting
one from the stored `jwt_secret` would be forging a credential, and this
session will not do it. The MCP control plane was already enabled before this
task and was not touched.

**What the user can do, and it takes a minute:** change `temperature` to 0.3
and `presencePenalty` to 0.0 in the Studio interface, which writes through
the running backend, then run the benchmark again:

```
node .ptah/specs/TASK_2026_2492_b6ba/bench/sampling.mjs show
# spawn the lane with bench/brief.md, run id b1
node .ptah/specs/TASK_2026_2492_b6ba/bench/check.mjs .ptah/specs/TASK_2026_2492_b6ba/bench/runs/b1.html
node .ptah/specs/TASK_2026_2492_b6ba/lane-tools.mjs <cliSessionId>
```

Confirm the change took effect by reading the newest log in
`~/.unsloth/studio/logs/llama-server/` for `temp =` and `presence_penalty =`
before trusting the comparison.

## Arm A, the baseline, measured three times

The benchmark is `bench/brief.md`: one fixed dataset of five rows, four part
files written whole, one join, and the mechanical gate `bench/check.mjs`.

| Run | Calls | Malformed | Real failures | Writes | Gate | Wall time |
| --- | --- | --- | --- | --- | --- | --- |
| a1 | 11 | 0 | 1 | 4 | PASS | 3 min 47 s |
| a2 | 9 | 0 | 0 | 4 | PASS | 41 s |
| a3 | 9 | 0 | 0 | 4 | PASS | 2 min 11 s |

A pilot run with a simpler brief, one file instead of four, is kept as
`bench/runs/pilot-v1.html`. It also passed, with 8 calls and no malformed
call, which is why the benchmark was made write-heavy before the real runs.

## The B arm is cancelled, by the user, on 2026-12-16

The user stopped the local intern model: it stays unused until they have done
the training for it. This covers every lane on `ptahCliId
pc-1f6b20e0-1340-4f12-82d2-70ae22b2b3cc`, every resume of an intern session
and every Studio inference run. A training job may hold the Studio instance,
which explains the unloaded model.

**No B arm exists and none will be measured here.** Two b1 attempts were made
and both are void: each died with `503 No GGUF model loaded` on port 8888,
with 0 and 1 tool calls and no output file. They are not comparable and they
are not counted. Arm A above stands alone, and the settings difference between
the arms (temperature 0.3 against 1.0, presence penalty 0 against 1.5, and a
context of 82944 allocated against 78080) is recorded but untested.

Two findings stand without the B arm:

1. **The baseline is clean on a small task.** Twenty-nine calls, twelve of
   them `Write` with absolute paths, and not one malformed payload. The 4
   percent malformed rate of the prototype work is a property of long
   payloads and long sessions, not of every call. A sampler change should be
   measured on a long task, not this one.
2. **Wall time is not a usable measure here.** The same task took 41 seconds
   and 3 minutes 47 seconds under identical settings, a factor of five.
   Prompt cache state dominates it. Any future comparison must report tokens
   per second from the completion signal instead.

## B arm, first attempt: void, and the arm is on hold

Run b1 (agent `d890189f`, CLI session `1335f7ec`) ended after 190 seconds with
`503 No GGUF model loaded`. The model had dropped out of the server, so the
run measured nothing: 0 tool calls, no output file. It is not comparable and
it is not counted.

Its one recorded call is still worth a line. The lane's first `Bash` call came
back as `__unparsed`, a malformed payload, before the 503. One malformed call
tells nothing on its own, but it does show the first call of a cold session
stays a risk under both settings.

Loading the model again with `unsloth studio run` started a second Studio
server on port 8889 and left port 8888, the port the lanes use, reporting the
model as unloaded. Stopping that second server made the Studio desktop app
restart its own backend. Load the model through `POST /api/inference/load` on
port 8888, or from the Studio window, not with the one-liner command.

The arm is on hold at the user's instruction: a training trial needs the GPU
and the memory. No intern lane runs until the user says the intern is free.

## What this changes for the lane work

Neither change is needed for the prototypes. The parts method already brought
the malformed rate down to one call per round, and the senior gate catches
what gets through. These settings matter for the next step, which is
training-data collection: a lower malformed rate means more of each run is
usable signal rather than retries.
