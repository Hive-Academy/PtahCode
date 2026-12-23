# Voice consent: one grant, one send helper

Status: agreed by the parent. It replaces the open points of
`voice-consent-flow-analysis.md` in this pull request.

## Rules

1. The consent service returns a grant `{ providerId, valid() }`. A grant is bound, when the
   question is asked, to a scope: the owner or generation of the surface, the tab, the clip slot or
   the sentence, and the capture epoch. `valid()` is true only while all of them still hold.
2. One helper, `sendWithGrant`, is the only code that calls `voice:transcribe` and
   `voice:synthesize` (the settings voice preview is the only exception, and the guard test lists it).
   The helper runs `grant.valid()` synchronously, with no `await` between that call and `rpc.call`.
   A grant that is not valid sends nothing.
3. When voice ends, the clip is dropped, the tab changes or the composer is hidden, the grant is no
   longer valid and the open question closes by itself. Nothing is sent. A dropped recording shows a
   short notice. A provider consent is stored only after an explicit Continue.
4. Each push-to-talk press has its own capture epoch. A release ends the capture of its own press. A
   late start never opens or keeps the microphone open without a held button or an active session.
5. `approve`, `approveUpload`, `isCancelled` and `isCurrent` do not exist any more. A scope object
   `SpeechScope { valid(): boolean }` replaces them. The hooks `beforeOpenCapture`, `beforeSendClip`
   and `beforeSynthesis` are required and take a scope.
6. All-local speech asks nothing and its latency does not change. `expectedProviderId` stays as the
   host-side check.

## Types (live-voice)

- `SpeechScope { valid(): boolean }`, and `scopeAnd(scope, extra)`.
- `SpeechGrant { providerId; valid() }`.
- `SpeechConsent = SpeechGrant | 'declined' | 'unknown' | 'cancelled'`. `cancelled`: the scope ended
  while the settings were read or the question was open.
- `sendWithGrant(rpc, request, grant, timeout)` returns the rpc result, or `null` when the grant is
  not valid. `sendSpeech(rpc, request, ask, timeout)` loops up to three times when the host answers
  `VOICE_PROVIDER_CHANGED`, asks again each time, and returns a `sent` or `not-sent` outcome.
  It replaces `transcribeApproved`.

## Close the open question

`ConfirmationDialogService` gets a way to close its own dialog when a caller no longer wants the
answer, and it must never close a dialog of another caller. The consent service watches the scopes
of the callers that wait for the open question, and closes it when none is valid any more.
