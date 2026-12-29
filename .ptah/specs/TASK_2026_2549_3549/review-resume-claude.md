# Review of the uncommitted Pi resume diff (claude)

Verdict: APPROVED (no critical or major finding; three moderate, two minor).

Focused checks run: pi-history.spec and pi-inference.spec (48 tests pass); provider-session-history-port.spec and provider-session-failure.spec (26 tests pass).

## Critical
None.

## Major
None.

## Moderate

1. pi-history.ts read() (read-only branch, ~1160-1175): the history read takes no lock, so it can run during a live turn. The reader sees an open turn, synthesizes an `interrupted` end and replays "interrupted" plus `cancelled` for every pending tool. Failure case: the user opens a chat whose turn is still running (same or another window) and sees a false interruption, then live events arrive. The old path went through the pool and kept the live process. Fix: in `readPi`, if the pool or the Pi runtime holds a live owner for the id, skip the synthetic end (or refuse with the fixed text). The state after a real crash is correct and continuable: the later writable restore appends its own interruption.
2. pi-history.ts replay() (~458-545) and read(): the whole journal (up to MAX_FILE 16 MiB, up to 16384 records) becomes one `FlatStreamEventUnion[]` in a single RPC response with no cap on the number of events. Tool output is cut to 64 KiB per result, but reasoning and text deltas are not. Failure case: a large saved chat blocks the main process and the renderer on open. Fix: cap total replayed bytes or events and keep the tail, or page the result.
3. provider-session-history-port.ts (~59-88): every read failure, including `missing`, maps to the single text "missing, damaged, or belongs to another chat or workspace". A Pi chat saved before its first turn has no journal, so the user gets a history error on an empty chat. I did not verify whether such a chat can be saved. Fix: map `missing` for a chat with zero turns to an empty history.

## Minor

1. pi-composition.ts `isPiPolicyRoot` (747) and its use in `skills()` (~845): it compares canonical paths with case-sensitive `relative`. On case-insensitive disks it fails closed (a refusal, not a widening). The policy applies to the parent root, not to a nested policy file; this widens nothing for write or execute, because the tool root stays the narrower workspace. Not verified: that `skills(root)` receives a realpath. The comment says both paths are canonical but the call site is outside the diff.
2. pi-live.main.ts: in restart mode no secrets file is written and the key must come from the first run's userData. If the first run did not persist it, `invalid` stays false only while no consent dialog appears and no request leaves, so the test fails and does not pass falsely. The needle list holds the key only in memory. I found no print or persist of the key in the diff. I did not read the whole spec.

## Questions from the brief

- Cross-chat or cross-workspace reads: closed. The path is built from a validated uuid, opened with O_NOFOLLOW, and the journal must share its inode with the per-session index (`ino` and `dev` check). The binding must match session, nativeId, workspace hash (realpath) and root. The history directory must equal its realpath, have mode 0700, and not lie under the workspace (`isPiPolicyRoot(root, directory)` refuses). The port also checks that session, provider and profile are consistent and that the workspace key matches. Race: a torn last line without a newline is ignored, and a damaged final complete line is accepted. A damaged middle line is refused.
- Hostile worker and reasoning fields: not a bypass. The three optional fields are capped at 256 KiB each, unknown fields stay refused (strict object), and the serialized body (reasoning included) counts against the 4 MiB cap and the capacity estimate (spec covers this).
- Failure texts: `piOpenMessages` is a fixed allow-list matched on `providerId === 'ptah-pi'`. Anything else keeps the generic text. No provider text or path reaches the user. The history error is a fixed text with a coded `HISTORY_UNAVAILABLE`, which exists in the shared union.
- Other providers and an app without Pi: unchanged. The new branch triggers only for profile `pi` or provider `ptah-pi`; without `readHistory` a Pi chat gets the same fixed error. 'default' maps to "no choice" only for Pi (`chat-session.service.ts:2789`). A real Pi model named "default" cannot be requested explicitly, and the selected model is used instead.
- Settings keys: `provider.ptah-pi.selection` is in both the file-based and the object-key set, so the restart keeps it.

## Not checked
The remaining body of pi-live.spec.ts (turn flow), the other spec files, redaction of reasoning text at journal write time (replay emits `thinking` as stored), who may set `provider.ptah-pi.enabled`, Windows paths, and any app start, build or e2e.
