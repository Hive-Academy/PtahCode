# Fix round 6

## Anthropic pricing

Kept the Haiku 5.5 base-tier fallback. Anthropic publishes two standard global API tariffs with an inclusive 100,000-prompt-token boundary. Above that boundary, the input, output, five-minute cache write, one-hour cache write, and cache read rates each increase fivefold. When request context is missing or invalid, the base tariff is therefore a lower-bound estimate for the recorded token buckets. [Claude Platform pricing](https://platform.claude.com/docs/en/about-claude/pricing#long-context-pricing)

- [anthropic-rate-card.ts](../../../libs/shared/src/lib/utils/anthropic-rate-card.ts#L30) implements the fallback and selects the higher tariff for valid context above the boundary.
- [anthropic-rate-card.spec.ts](../../../libs/shared/src/lib/utils/anthropic-rate-card.spec.ts#L20) checks unknown and invalid context, the inclusive boundary, and all 16 unconditional IDs. The two added IDs are `claude-opus-5` and `claude-sonnet-5`. Haiku 5.5 still resolves through its tier-aware lookup.
- [anthropic-spend-regressions.spec.ts](../../../libs/shared/src/lib/utils/anthropic-spend-regressions.spec.ts#L33) checks end-to-end spend of $0.0006 with unknown context and $0.003 above the boundary for the same 1,000 input and 1,000 output tokens.

## Codex review-lane spend

The fixture is a Codex `cli-lane`. Its 100 gross input tokens include 10 cache reads. The SQL splits those into 90 uncached input and 10 cache reads, which total 140 with the 40 output tokens. The previous 150 expectation counted the cache reads twice. The SQL limits this subtraction to canonical Codex CLI lanes with both cache buckets present. [session-stats-repository.ts](../../../libs/backend/persistence-sqlite/src/lib/session-store/session-stats-repository.ts#L74)

The message count had a separate cause. The live and replay fixtures shared a Ptah session ID but omitted the Codex native thread ID. The overlap predicate requires matching native thread evidence for Codex CLI lanes. The workspace message query counts distinct billable events, so an unmatched replay remains a separate event. [Overlap predicate](../../../libs/backend/persistence-sqlite/src/lib/session-store/session-stats-repository.ts#L37) · [Message count](../../../libs/backend/persistence-sqlite/src/lib/session-store/session-stats-repository.ts#L1049)

The revised fixture shares a native thread ID across live, replay, and disk. The replay and disk records use disjoint token buckets. The test supplies a disk record in the reviewed folder to exercise the ledger overlap check directly. It verifies one 140-token fact, one session, one message, one top session, and one repository entry in the reviewed folder, with the $1.50 provider-reported cost preserved. Existing isolation, unpriced, replay revision, finalization, and retry cases remain covered. Kimi disk reads are stubbed alongside the other external sources to keep the fixture independent of the machine's local CLI sessions. The fixes are confined to three specs. [Review-lane fixture](../../../libs/backend/usage-analytics/src/lib/review-lane-spend.spec.ts#L39) · [Disk overlap check](../../../libs/backend/usage-analytics/src/lib/usage-summary.service.ts#L257)

## Verification

| Jest scope | Suites passed | Tests passed |
| --- | ---: | ---: |
| All specs recursively under `libs/shared/src/lib/utils` | 48 | 1,243 |
| Entire `libs/backend/usage-analytics` project | 12 | 123 |
| All specs under `libs/backend/persistence-sqlite/src/lib/session-store` | 6 | 141 |

All runs used `--runInBand --coverage=false`. The shared and session-store runs passed every discovered spec explicitly via `--runTestsByPath`. Scoped TypeScript diagnostics reported zero errors. This round made no changes to `mcp-bench` and ran no Nx, builds, or `npm run verify`. No commits or pushes.
