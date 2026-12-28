# Pi runtime and worker fix round

Changed only `apps/ptah-electron/src/di/pi/pi-{protocol,isolation,runtime,worker,isolation.spec,runtime.spec,worker.spec}.ts` and this report. All source references below are relative to that directory. No git, install, external model, build, packaging or UI commands ran. No skill was required for this backend lane.

## Findings and evidence

Line numbers after changes are in the first column. The middle column records the prior behavior found by inspection. Test names refer to the focused suites below.

| Item and location | Evidence and change | Test |
| --- | --- | --- |
| S1 changed, pi-protocol.ts:178,241–266, pi-isolation.ts:418, pi-runtime.ts:293–301,441–450 | Both transfer and request sets lived across turns and failed at 131072. Strict sequence checks remain with one previous transfer ID. Request IDs expire with the turn, retaining the 4096 per-turn guard. Removed the 16384 response chunk cutoff. Nonempty chunks are limited to 64 KiB each and 16 MiB per response, consistent with the consent relay. Transport queue and outstanding credit limits remain concurrent bounds. | pi-runtime.spec.ts:162 “delivers over 131072 records in a single session” sends 131073, :176 “renews inference progress beyond eleven minutes and 16384 chunks” sends 17000 plus end. |
| S2 changed, pi-runtime.ts:293–310,371–395,576–602,670–685, pi-worker.ts:124–148,570 | Cancellation previously counted entries as revoked effects and dropped them. Entries now commit serially, outside revoked call accounting, with no stored reply after cancellation. Abort releases worker waiters. Settlement and exit wait for the write barrier with a two-second failure bound. | pi-runtime.spec.ts:219 “drains cancelled entries in order across immediate worker exit”, pi-worker.spec.ts:345 “journals fresh, resumed and cancelled parallel turns with the same SDK leaf” interrupts four tools, checks four tool results, continues live and resumes again. |
| S3 changed, pi-runtime.ts:377–390,592–629, pi-isolation.ts:451 | Append rejection formerly sent only refused. The host overrides even a crossed successful settlement, stops the session and emits failed/broken. The shared error union uses request-failed with an explicit journal-failed message. Bookkeeping failures also stop work. | pi-runtime.spec.ts:197 “fails broken on append rejection even with a crossed completion”. |
| S4 changed, pi-worker.ts:413–425 | SDK compaction previously saw the full loaded window regardless of relay capacity. Its effective window is min(loaded, floor(1 MiB / 16)), budgeting eight bytes/token with half reserved for framing, summaries and growth. Both the registered model and compaction settings see it. Both sides still enforce actual request bytes. | pi-worker.spec.ts:525 “automatically compacts a 1M window within the relay budget” uses two long prompts, checks the summary body, retained fact and compaction entry. :584 “reports an oversized relay request as over-capacity before inference”. |
| M4 changed, pi-isolation.ts:120–184 | Overflow threw inside the receive handler. Adjacent deltas merge. At 256 items or 16 MiB the queue sheds display updates, preferring answer text over intermediate events and preserving terminal and final usage. A stalled viewer can miss display detail. Journal entries use a separate path. | pi-runtime.spec.ts:320 “bounds display backlog and delivers a terminal to a slow consumer”, :1460 “preserves 5000 queued deltas, reasoning boundaries and the byte ceiling”. |
| M5 changed, pi-runtime.ts:647–688,824 | A stopping session occupied the run slot until exit. Open now awaits the existing bounded close, then checks cancellation, generation and ownership again. An unconfirmed kill still blocks overlapping generations. | pi-runtime.spec.ts:261 “waits for retirement before reopening the same run”, :891 “holds the chat slot after a kill until the old process exits”. |
| M6 changed, pi-protocol.ts:241, pi-runtime.ts:114–120,168–173 | The frame ceiling alone permitted large copies. Charge incoming payload bytes before assembly, 32 MiB per second and 256 MiB per turn in addition to 16384 frames per second. | pi-runtime.spec.ts:348 “stops a byte flood below the frame ceiling”. |
| M7 changed, pi-protocol.ts:124, pi-worker.ts:490,573–599, pi-runtime.ts:251–260 | Only aborted and error previously failed. Checked SDK 1.10.0 pi-ai/dist/types.d.ts. Final stop succeeds, length fails visibly, toolUse may lead to another answer but final toolUse, pending and deferred are incomplete, error and aborted fail unless the host cancelled, which interrupts. | pi-worker.spec.ts:559 “reports length, preserves surrogate pairs and ignores late refusals”, pi-runtime.spec.ts:277 “shows the output limit when the final answer is truncated”. |
| M8 changed, pi-runtime.ts:219,355–359,522,760 | Without a configured prompt timeout a pong-only worker could run forever. A five-minute idle timer ignores pongs, renews on turn messages and pauses while broker calls remain open. Explicit prompt timeouts still apply. | pi-runtime.spec.ts:305 “expires after five idle minutes despite pongs”, :1134 “allows a four-minute first token, nine-minute bash and thirty-minute chat turn”. |
| Inference safety net changed, pi-isolation.ts:226, pi-runtime.ts:450 | An absolute 660 s cutoff could precede local provider completion. Each nonempty response chunk renews it. Consent owns first byte, idle and total timers. | pi-runtime.spec.ts:176 “renews inference progress beyond eleven minutes and 16384 chunks”, “expires the inference call while keeping its healthy worker”. |
| Worker minors changed, pi-worker.ts:97–148,155,212,496–505,635 | Unknown refusals previously faulted the worker, delta slicing could bisect a UTF-16 pair and only invokes waited for a free slot. All three kinds now reserve before sending and inference requests serialize. | pi-worker.spec.ts:559 “reports length, preserves surrogate pairs and ignores late refusals”, :606 “runs streamed text, validates parallel tool calls, relays refusal, and compacts through the same host”. |
| Launch minors changed, pi-isolation.ts:49–80 | Fork failure already attempted cleanup. Removal could mask that failure or reject exited. Cleanup is now best effort. | pi-isolation.spec.ts:40 “resolves exited when scratch removal fails”, :68 “cleans the scratch folder when fork throws”. |
| Short keys changed, pi-isolation.ts:264 | Missing mapping added with auth-required and the requested minimum length text. | pi-runtime.spec.ts:1237,1279 “projects only the safe host reason for key-too-short”. |
| Journal acquisition and release changed, pi-runtime.ts:44–74,665–685,852–885 | Fresh open formerly skipped the writer and attach did not restore in the worker. Create or restore precedes spawn. Release on exit or failed start is idempotent. Roll back only a new, never-opened allocation when the supplied journal supports delete. PiHistory cleans up internally on a failed acquisition. | pi-worker.spec.ts:345 “journals fresh, resumed and cancelled parallel turns with the same SDK leaf” first forces a failed fork and retries with the same run. pi-runtime.spec.ts:291 “releases a failed open once even if kill times out”. |
| Turn and accounting joins changed, pi-runtime.ts:396–405,423–438,463–469,593,747–760 | Previously only append and restore were joined. Begin before prompt or compact. A limit rejects locally with a new-chat instruction. End once after the write barrier, including crash and interruption. Host UUIDs correlate pending and settle, with counts or null. Automatic summary classification uses SDK isCompacting as accounting metadata only. | pi-runtime.spec.ts:248 “refuses a full journal before sending a prompt”, :651 “permits inference during explicit compaction and rejects summary tools”, :1312 “reports per-call counts and the turn sum without counting the 1h subset twice”, :219 exit test. |
| M9 changed, pi-worker.ts:94–148,428–481,570 | The original worker rejected nonempty history and emitted no entries. SDK core/sdk.js:290–302 appends startup model and thinking entries. Validate header, ordered parent chain and unique IDs, load the SDK manager with the native ID and journal, check identity, count and leaf, then retain any startup additions until the first admitted turn. Flush before effects and settlement. | pi-worker.spec.ts:345 “journals fresh, resumed and cancelled parallel turns with the same SDK leaf”, :354 compile-time assignment of PiHistory to PiJournalPort. |

## Coordinator interface

`PiRuntimePorts` and `PiJournalPort` are exported by pi-runtime.ts. Pass the PiHistory instance as journal. The create result is the host binding. Composition owns persistent metadata, approval for revision changes, capacity display and offline reads. The runtime relies on beginTurn's atomic admission check. No separate capacity preflight is needed. Existing PiOperation, PiToolResult, PiLiveSession and PiChatRuntime exports remain.

```ts
type Request = PiProviderSessionOpenRequest;
type Invoke = Extract<PiWorkerMessage, { type: 'invoke' }>;
type Inference = Extract<PiWorkerMessage, { type: 'inference' }>;
type Entry = Extract<PiWorkerMessage, { type: 'entry' }>;
export type { PiOperation, PiToolResult } from './pi-isolation';
type Outcome = 'completed' | 'failed' | 'interrupted';
export interface PiJournalPort {
  create(request: Request, nativeId: string): PiHistoryBinding;
  delete?(binding: PiHistoryBinding): void;
  restore(request: Request): PiOpenMessage['history'];
  beginTurn(op: PiOperation): void;
  append(op: PiOperation, entry: Entry['entry']): Promise<void>;
  endTurn(op: PiOperation, status: Outcome): void;
  pending(
    op: PiOperation,
    id: string,
    purpose: 'prompt' | 'continuation' | 'compaction',
  ): void;
  settle(op: PiOperation, id: string, counts: PiTokenCounts | null): void;
  close(nativeId: string): void;
}
export interface PiRuntimePorts {
  generation: PiChatRuntimePort['generation'];
  selection: PiChatRuntimePort['selection'];
  describe(request: Request): Pick<PiOpenMessage, 'model' | 'catalog'>;
  spawn(): PiProcess;
  gate(
    op: PiOperation,
    name: string,
    args: Invoke['args'],
  ): Promise<PiToolResult>;
  inference(
    op: PiOperation,
    body: Inference['body'],
    onChunk: (sanitizedText: string) => Promise<void>,
  ): Promise<PiTokenCounts | undefined>;
  journal: PiJournalPort;
}
```

## Focused verification

Commands use Bash brace expansion in the worktree root.

- `npx jest --config apps/ptah-electron/jest.config.ts --runInBand --coverage=false --runTestsByPath apps/ptah-electron/src/di/pi/pi-{isolation,runtime,worker,history}.spec.ts` passed 104 tests in four suites on the final files. Earlier runs found the fixture acknowledging cancelled entries, then an iterator type error in a new test. After correcting those, 101 tests passed before the final three cases were added.
- `npx jest --config apps/ptah-electron/jest.config.ts --runInBand --coverage=false --runTestsByPath apps/ptah-electron/src/di/pi/pi-worker.spec.ts` passed eight tests, then ten with the compaction and length cases.
- `npx jest --config apps/ptah-electron/jest.config.ts --runInBand --coverage=false --runTestsByPath apps/ptah-electron/src/di/pi/pi-runtime.spec.ts` first failed two timing assertions about a trailing ping and queue drain. Corrected the assertions and all 75 then-current tests passed.
- `npx tsc --noEmit --project apps/ptah-electron/tsconfig.pi-worker.json` exited 0 twice, including the final run.
- `npx eslint apps/ptah-electron/src/di/pi/pi-{protocol,isolation,runtime,worker,isolation.spec,runtime.spec,worker.spec}.ts` exited 0 twice. Final run had one max-lines warning at pi-runtime.ts:708 (885 counted lines, configured limit 700), no errors.
- `npx prettier --write apps/ptah-electron/src/di/pi/pi-{protocol,isolation,runtime,worker,isolation.spec,runtime.spec,worker.spec}.ts` exited 0 twice.
- `npx prettier --check apps/ptah-electron/src/di/pi/pi-{protocol,isolation,runtime,worker,isolation.spec,runtime.spec,worker.spec}.ts` exited 0.
- Scoped ptah_get_diagnostics twice returned unavailable after its 45-second wait, marking seven files unchecked. The focused Jest compilation and worker tsc above succeeded.

## Limits

The tests ran the installed SDK in Node child processes with a simulated Electron port, fake providers and temporary real journals. Actual Electron utilityProcess behavior, packaged resolution (M10), non-Linux systems, live credentials, renderer behavior, full composition and real-provider latency were not verified. No OS sandbox is assumed. No new permissions or authority travel on the wire. The conservative byte-to-token ratio cannot guarantee a fit for arbitrary inputs. A single oversized prompt or sudden large tool result can still hit the hard cap. Existing on-disk history limits remain. The length and ordinary stop/tool flows were exercised directly. Pending and deferred are classified by inspection. Scratch removal failure can leave a folder. Cross-lane history changes M1–M3 and packaging are outside this write set.
