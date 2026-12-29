# Voice consent flow: open points after four reviews

Status: analysis and proposal. Nothing here is changed in this pull request. It
needs a decision.

## What holds now

Every send of reply text or audio to a speech provider passes one of four calls
(`voice:synthesize` in the voice loop; `voice:transcribe` in the voice loop and
in composer dictation). Each call is pinned with `expectedProviderId`, and the
host refuses text or audio when another provider is active. The loop asks again
after such a refusal, three times at most. A refusal, a mute, a new turn and an
ended voice drop reply text before the send. All-local speech asks nothing.

## Open points (not fixed here)

1. **Clip after the voice ended.** A clip waits for the consent question. The
   user ends live voice, and the draft is kept (all reasons in chat except a
   closed tab; only `preempted` in the Command Center). The question stays open.
   When the user answers Continue, the audio is sent. The `approve` step checks
   that the clip is still retained, and it does not check that voice is still on.
2. **Composer dictation after a tab switch.** The only check is that the composer
   is not destroyed. Hidden transcripts keep their composers alive, so an answer
   given on another tab sends the audio, and the words go to the hidden composer.
3. **Push-to-talk press, release, press** while the question is open. The older
   start fails and clears the time stamp of the newer press. The newer release
   then cancels nothing, and the microphone can stay open after the release.
4. **Provider pair.** The question text names both directions. A change of the
   other direction while the question is open does not change what is sent: each
   send is still pinned to the provider approved for that direction.
5. **After dispatch.** A request that is already on its way to the host cannot be
   recalled. The host compares the provider just before the send. A second
   upload for the same clip (key terms retry) uses the same approved provider.
6. **Optional hooks.** A surface without `beforeSendClip` or `beforeSynthesis`
   sends with no check. Both real surfaces set both hooks.
7. **Resync error.** After a successful write, a failed resync read can stay
   hidden behind an older unrelated error message (Minor).

## Proposal: one check point immediately before the send

Today each send re-creates its own checks around an `await` of the question.
Use one grant for all four sends:

- The consent service returns a grant: `{ providerId, valid(): boolean }`. The
  grant is bound, when the question is asked, to what the send depends on: the
  surface owner token or generation, the tab id, the clip slot or the sentence
  entry, and the epoch of the capture.
- One helper sends: `sendWithGrant(grant, send)`. It runs `grant.valid()`
  synchronously, with no `await` between that call and `rpc.call`. A grant that
  is no longer valid sends nothing and keeps the clip for a retry. The helper is
  the only place that calls `voice:transcribe` and `voice:synthesize`.
- A port without the hooks does not exist: the hooks become required, and the
  helper refuses a send without a grant.
- `expectedProviderId` stays as the second, host-side check.

This replaces the per-call checks (`approve` in the loop, `approveUpload` in the
composer, the `isCancelled` and `isCurrent` arguments) with one rule, and makes
points 1, 2, 3 and 6 impossible by construction. It needs a change in four
files and its tests, so it is a separate pull request.

## Resolved (Part A)

Live voice now binds each speech send to a valid scope, and the shared send helper checks the grant immediately before the RPC. Consent questions close when every waiting scope expires; cancellation drops unsent clips while keeping draft text. Each push-to-talk press has its own capture epoch. Chat and Command Center surface changes belong to Part B.

## Resolved (Part B)

Chat binds turn-on consent to the start request. Capture consent follows the selected session until it claims the microphone, and transcription and synthesis require its owner token. Command Center adds its voice generation to each loop scope. When voice ends during a clip question, the dialog closes, the audio stays local, and preemption preserves the typed draft. Chat reports dropped words to the mounted composer or remembers the notice until a composer binds.

Composer dictation checks the component lifetime, operation counter, inherited tab identity and visibility at consent time and dispatch. A recording start also checks microphone ownership. An unscoped host uses the component lifetime and operation counter without a tab comparison. The key and orb each release only their own push-to-talk hold. Losing focus, hiding the document or destroying the page cancels a held input.
