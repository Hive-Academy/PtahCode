# Provider policy for Pi chats

Source pages were read on 2026-12-19 through a page reader. The quotes are its report. This is not legal advice.

## Rules

1. Ptah passes a key only when the user selects that provider for a Pi chat, and passes only that key.
2. Pi offers no Claude subscription login. Provider screen text: "To use a Claude subscription, select the Claude Agent SDK. Pi needs an API key."
3. A provider is an entry in a registry: data, not new product code, where its protocol is already supported.

## ChatGPT plan through Pi

Pi 1.10.0 has two routes (`docs/subscriptions.md`, https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/subscriptions.md):

- `openai`, Sign in with ChatGPT: "Pi uses the OpenAI API models on your ChatGPT plan."
- `openai-codex`: "Pi uses the Codex models through ChatGPT, the same service the Codex app uses, with your plan's Codex limits."

Pi also says: "Check the provider's own terms."

OpenAI pages:

- https://developers.openai.com/siwc/token-sharing-open-source : "These docs explain ChatGPT plan usage for open-source and locally hosted apps." and "If you're interested in offering it in a paid or remotely hosted app, complete the interest form."
- https://developers.openai.com/siwc/request-client-id : "Sign in with ChatGPT is currently offered to a select group of commercial partners."
- https://openai.com/policies/terms-of-use/ : no clause found that permits or prohibits plan login in third-party apps.

Finding: **not clear enough.** The first route matches an open-source local app. The pages do not define "open-source" or "locally hosted", they do not agree with each other on who is eligible, and they treat a paid app differently. No official page that was read permits the `openai-codex` route for a third-party app.

Ptah is MIT licensed, public, free and local (`LICENSE.md`, `README.md:210-212`), so the `openai` route is a good candidate. What is missing is a clear eligibility statement.

Result, by the user's rule for unclear terms: API key only. The current Codex lane stays unchanged. If the user later wants a plan login, only the `openai` route is a candidate.

## Provider table

"Terms checked" refers to use through a third-party harness. API-key use is the providers' normal developer route, but their API terms were not read for this task.

| Provider | Login type | Terms checked | Release |
| --- | --- | --- | --- |
| Unsloth Local | Local key | Not applicable, local server | First |
| Anthropic | API key | Yes: Anthropic directs third-party products to API keys | First (second provider) |
| OpenAI | API key | No | Later, next |
| Google Gemini | API key | No | Later, next |
| OpenRouter, custom compatible endpoints | API key | No | Later |
| ChatGPT plan (`openai`) | Sign in | Yes, likely fit but not clear | Candidate for later, user decides |
| ChatGPT plan (`openai-codex`) | Sign in | Yes, no permission found | No |
| Claude subscription | Sign in | Yes, not permitted | Never through Pi |
| GitHub Copilot, Kimi Code, SuperGrok, Google AI Ultra, others in Pi | Sign in or plan key | No | Later, after a terms check |

## Why Anthropic is the second provider

- It uses the second protocol family, so the first release proves both.
- The user approved use of the stored key, and the terms are the clearest of the three.
- A strong model is needed as the scorecard reference.
- Cost: it is paid per token, so usage display and the spend limit must be in the first release.
