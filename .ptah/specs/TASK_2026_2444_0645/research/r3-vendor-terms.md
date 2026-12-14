# R3 - Vendor terms on multiple accounts (issue #1733)

This is not legal advice. Access date for all sources: 2026-12-12. Quotes come from WebFetch summaries of the pages, so wording is as reported by the fetch tool. Re-read each clause on the live page before any decision. The shipping decision is user-reserved (see Open questions).

## Summary

- OpenAI (ChatGPT + Codex): MEDIUM. No clause bans holding several accounts. Terms ban sharing credentials and circumventing rate limits. Per-account limits make "rotate to get more usage" a likely violation.
- OpenAI API keys: LOW. Pay-as-you-go; limits and billing are per org/project. No multi-account ban found. (Platform-specific terms not fetched; see Open questions.)
- Google (Antigravity / Gemini CLI / Code Assist, consumer sign-in): HIGH. Terms ban use of Antigravity/Gemini CLI OAuth credentials inside third-party tools. A forum reply says several consumer accounts on one host and automated rotation are not supported.
- Google Gemini API keys: LOW. Paid by billing account; the terms fetched have no quota-circumvention or multi-project clause. This is Google's recommended route for external tools.
- Anthropic (contrast): MEDIUM. No cap on account count in the Consumer Terms; sharing, bypass of protections and multi-account evasion are banned.

## OpenAI (ChatGPT + Codex)

- Terms of Use, effective January 1, 2026 [1]:
  - "You may not share your account credentials or make your account available to anyone else"
  - Prohibited: "Interfere with or disrupt our Services, including circumvent any rate limits or restrictions"
  - Prohibited: "Automatically or programmatically extract data or Output"
  - Multiple accounts: the page "does not address" this topic (fetch result).
- Service Terms, updated November 13, 2026 [2]: nothing on multiple accounts, rate limits or API keys. Codex output may carry third-party licenses.
- Help center, "Using Codex with your ChatGPT plan" (shows only "Updated: 6 hours ago") [3]:
  - "Usage limits vary by plan."
  - "Starting a new chat does not reset usage limits" (paraphrase of fetch result).
  - "OpenAI Support does not reset ChatGPT or Codex usage limits."
  - No statement about multiple accounts or sharing.
- Codex pricing page (redirects to learn.chatgpt.com/docs/pricing; undated) [4]:
  - Plus and Business: estimates "are not fixed message limits"; 18-150 local messages per five hours on one model tier; "Weekly limits may also apply."
  - "Pro plans currently have no five-hour limit."
  - "Enterprise/Edu users with flexible pricing have no fixed rate limits."
  - "All users may also run extra local chats using an API key, with usage charged at standard API rates."
  - No statement about multiple accounts.
- Secondary (search summary, not an official rule): OpenAI release notes say the mobile ChatGPT app lets a user stay signed in to up to 2 accounts [5]. This shows OpenAI accepts one person holding more than one account. A forum thread speculates about multi-account detection; it is unconfirmed [6, third-party].
- Reading: holding two accounts (for example personal and work) is not banned in any fetched text. Using them in turns to get around per-account limits fits "circumvent any rate limits". Using a ChatGPT sign-in through a third-party app is not addressed by the fetched pages; the App Server "Sign in with ChatGPT" flow is an official surface, but its own terms were not found.

## OpenAI API keys

- Codex page: API-key sessions are "billed at API rates and don't use your ChatGPT allowance" [4]. Codex with your own API key is stated as a supported mode [3].
- Terms of Use clause on programmatic extraction applies to the ChatGPT Services; API use is governed by the API documentation per Service Terms section 1 [2].
- Not fetched: OpenAI Platform usage policies / Services Agreement, and per-org/project rate-limit docs. No finding on several orgs or projects.
- Reading: API keys are the designed path for programmatic and parallel use. Rate limits there are tied to the org/project and tier.

## Google (Antigravity / Gemini CLI / Code Assist)

- Antigravity Terms, clause 6 (page shows no date) [7]:
  - Prohibited: "sharing, pooling, or reselling individual entitlements across multiple users."
  - Prohibited: "using entitlements or credentials (such as OAuth tokens) provided by the Antigravity service" in third-party software or tools outside the official runtime.
  - Prohibited: "modifying or bypassing the Antigravity runtime, or repurposing the Antigravity harness to act as a raw model proxy."
  - Allowed: "using the Antigravity CLI in headless mode" as the unmodified harness through supported interfaces; wrapping in a third-party interface; calling it as a tool or subagent.
  - Penalty: "Violations may result in suspension of your Antigravity access with an appeal path for re-enablement." and "no impact on your broader Google account."
  - Multiple accounts and rate-limit circumvention: not stated directly (only "Do not abuse, harm, interfere with, or disrupt the Service").
- Gemini CLI terms page, last updated Apr 10, 2026 [8]:
  - "Directly accessing the services powering Gemini CLI" through third-party software, "such as using OpenClaw with Gemini CLI OAuth, is a violation of applicable terms and policies" (may lead to suspension or termination).
  - Terms depend on sign-in: Google account (individual: Google ToS; AI Pro/Ultra: plus Google One terms; Standard/Enterprise: Cloud terms).
  - No clause on multiple accounts.
- Google developer forum, 2026-11-16, reply by a user who writes as "our consumer-plan policies"; Google staff status NOT verified [9]:
  - "Individual Antigravity plans... are licensed per individual user with per-account 5-hour and weekly rate limits"
  - "circumventing rate limits or automating account rotation/switching is not permitted under consumer plans."
  - Several paid accounts in parallel on one host: "not supported". External orchestration of Antigravity on consumer plans: "not supported". Recommended for high concurrency: a Gemini API key (AI Studio / Vertex AI).
- Secondary (search summaries, not fetched): press reports on a 2026 ban wave tied to third-party harnesses and account switchers, and on Google narrowing the penalty to the tool only [10, third-party].
- Reading: for Google, the issue is less "two accounts" and more "which client uses the OAuth token". If Ptah runs the official unmodified `agy` / Gemini CLI binary per account, headless use is allowed (Antigravity clause 6). If Ptah talks to the Google services directly with those tokens, it matches the banned pattern. Running several accounts at once or rotating is called unsupported by the (unverified) forum reply.

## Google Gemini API keys

- Gemini API Additional Terms, effective March 23, 2026 (ai.google.dev/gemini-api/terms redirects to aistudio.google.com/docs/terms) [11]:
  - No clause on multiple accounts/projects, quota circumvention or key sharing was found by the fetch.
  - Paid Services are access "through a Cloud Project associated with an active billing account"; unpaid services get different data handling ("Do not submit sensitive, confidential, or personal information to the Unpaid Services").
  - "You may not attempt to bypass these protective measures" refers to safety features, not quotas.
- Gemini CLI page: API-key sign-in falls under the Gemini API Terms; Vertex key under Cloud terms [8].
- Not fetched: Google API Terms of Service, Cloud Service Specific Terms, and the quota page. Quota rules per project likely exist there; not verified.

## Anthropic (contrast)

- Consumer Terms, effective Oct 8, 2025 [12]: Section 2: "You may not share your Account login information, Anthropic API key, or Account credentials with anyone else" and "You also may not make your Account available to anyone else." No clause caps accounts per person (fetch result). Section 3 bans "bypassing any of our systems or protective measures" and access "through automated or non-human means, whether through a bot, script, or otherwise," except by API key or where Anthropic permits it.
- Usage Policy, effective Dec 8, 2026 [13]: bans "create multiple accounts, to avoid detection" and "Circumvent a ban through the use of a different account"; bans reselling or proxying access.
- Reading: named Claude accounts for one person are not banned in the text read. The same pattern applies as for OpenAI: no rotation to defeat limits or bans. Whether Claude subscription tokens may be used by third-party apps was not examined here.

## Risk matrix

| Scenario | Vendor | Clause (quoted, URL) | Risk | Product-design mitigation |
|---|---|---|---|---|
| One person holds personal + work ChatGPT accounts, picks one per chat | OpenAI | No clause on multiple accounts [1] | Low-Medium | Explicit user choice per chat; label accounts; no pooling |
| Auto-switch to next account when limit is hit | OpenAI | "circumvent any rate limits or restrictions" [1] | High | Do not ship automatic rotation; show "limit reached" and let user decide |
| Several ChatGPT accounts run in parallel to multiply throughput | OpenAI | same [1]; limits per plan [3][4] | High | Parallel use only across different purposes, not as capacity pooling; offer API-key mode for volume |
| Sharing one account/credentials with other people | OpenAI | "may not share your account credentials" [1] | High | Per-user local credential store; never export or sync tokens |
| Pay-as-you-go API keys, several projects | OpenAI API | Usage billed at API rates [4]; Platform terms not read | Low | Prefer API-key mode for parallel/automated use |
| Official `agy` binary, one account per CODEX_HOME-like profile, headless | Google | "using the Antigravity CLI in headless mode" allowed [7] | Medium | Spawn only the unmodified official binary; no token extraction |
| Ptah calls Google services with Antigravity/Gemini CLI OAuth tokens | Google | "using entitlements or credentials (such as OAuth tokens)... outside the official runtime" [7]; [8] | High | Never read or reuse OAuth tokens in Ptah code |
| Multiple consumer Google accounts in parallel or rotated | Google | Forum: "automating account rotation/switching is not permitted" [9] (unverified staff) | High | No rotation; treat parallel multi-account as unsupported; suggest API key |
| Gemini API keys, several projects | Google API | No restricting clause found [11] | Low | Respect per-project quotas; no key sharing |
| Several named Claude accounts, user-chosen | Anthropic | No account cap [12]; "create multiple accounts, to avoid detection" banned [13] | Low-Medium | Same as OpenAI rows |
| Rotation to bypass Claude limits | Anthropic | "bypassing any of our systems or protective measures" [12] | High | No automatic rotation |

## Sources

1. OpenAI Terms of Use, effective Jan 1, 2026: https://openai.com/policies/row-terms-of-use/
2. OpenAI Service Terms, updated Nov 13, 2026: https://openai.com/policies/service-terms/
3. Using Codex with your ChatGPT plan (no absolute date): https://help.openai.com/en/articles/11369540-using-codex-with-your-chatgpt-plan
4. Codex pricing (undated): https://developers.openai.com/codex/pricing -> https://learn.chatgpt.com/docs/pricing
5. ChatGPT release notes (search summary only, not fetched): https://help.openai.com/en/articles/6825453-chatgpt-release-notes
6. Codex Rate Limits Discussion Thread, OpenAI community (third-party, unofficial, search summary only): https://community.openai.com/t/codex-rate-limits-discussion-thread/1378553
7. Antigravity Terms (undated): https://antigravity.google/terms
8. Gemini CLI Terms and Privacy, updated Apr 10, 2026: https://geminicli.com/docs/resources/tos-privacy/ (the GitHub docs path returned 404)
9. Google AI developer forum thread, 2026-11-14 / 2026-11-16 (community reply, staff status unverified): https://discuss.ai.google.dev/t/tos-clarification-parallel-antigravity-acp-sessions-across-multiple-paid-ai-pro-accounts-in-t3-code/200536
10. Press coverage (third-party, search summaries only, not fetched): https://infoworld.com/article/4255695/google-limits-antigravity-bans-to-the-coding-tool-spells-out-banned-agent-setups.html
11. Gemini API Additional Terms, effective Mar 23, 2026: https://aistudio.google.com/docs/terms (from https://ai.google.dev/gemini-api/terms)
12. Anthropic Consumer Terms, effective Oct 8, 2025: https://www.anthropic.com/legal/consumer-terms
13. Anthropic Usage Policy, effective Dec 8, 2026: https://www.anthropic.com/legal/aup

## Open questions

- Shipping decision (USER-RESERVED): whether to ship multi-account for each vendor, and with which limits (for example user-chosen per chat only, no rotation, no pooling). This report gives facts only.
- Is there an OpenAI document on third-party apps using "Sign in with ChatGPT" / Codex App Server tokens? Not found in this pass. Ask OpenAI or read the Codex App Server docs.
- OpenAI Platform usage policies and Services Agreement were not fetched.
- Is the Google forum reply [9] official policy? Staff status unverified. The Antigravity FAQ it cites was not fetched.
- Google API Terms and quota pages (per-project limits) were not fetched.
- Anthropic: policy on third-party apps using Claude subscription sign-in was not examined.
- Several fetch results said a page "does not address" a topic. That is a fetch-tool reading and may miss text; verify on the live pages.
