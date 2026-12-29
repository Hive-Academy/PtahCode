# Follow-up: inbound voice notes and cloud speech-to-text

Status: proposal, not done in this task. It needs a product decision.

## What happens now

- File and function: `libs/backend/messaging-gateway/src/lib/gateway.service.ts`,
  `GatewayService.withTranscript()`, called from `handleInbound()`.
- What is sent: the audio file of an inbound voice note (`msg.voicePath`,
  `audio/ogg`) goes to the active speech-to-text provider
  (`voiceSelector.activeStt().transcribe(...)`).
- When: for every inbound message that has a voice note, when the gateway
  voice setting (`SETTINGS_KEYS.voiceEnabled`, default on) is on. No person
  is present at that time.
- If the active provider is a cloud provider, the audio of a real user leaves
  the device. The app asks no question for this path.

## Why this task does not change it

An in-app question does not fit a path that runs without a person at the
screen. The path needs a setting and a clear notice.

## Proposal

1. Show a notice in the gateway settings. It names the active speech-to-text
   provider and says that voice notes are sent to it when it is a cloud
   provider.
2. Add an option "Transcribe voice notes with a cloud provider". It is off by
   default.
3. In `withTranscript()`, when the active provider is a cloud provider and the
   option is off, skip the transcription and keep `msg.body`. Log the skip at
   info level, without the file path.
4. Add tests: cloud provider with option off sends nothing; cloud provider
   with option on transcribes; local provider is not affected.
