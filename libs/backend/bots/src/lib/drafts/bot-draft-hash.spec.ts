import { BotDraftInputSchema } from '@ptah-extension/shared';
import { computeBotDraftHash } from './bot-draft-hash';

const draft = BotDraftInputSchema.parse({
  name: 'Helper',
  whyBot: 'Remembers review history.',
  instructions: 'Check tests.',
});

describe('computeBotDraftHash', () => {
  it('produces a deterministic 64-char hex sha256 digest sensitive to every pinned field', () => {
    const base = {
      operation: 'create' as const,
      targetBotId: null,
      baseRevision: null,
      workspaceRoot: '/workspace/a',
      rationale: null as string | null,
      proposed: draft,
    };
    const h1 = computeBotDraftHash(base);
    const h2 = computeBotDraftHash({ ...base, proposed: { ...draft } });

    expect(h1).toMatch(/^[a-f0-9]{64}$/);
    expect(h2).toBe(h1);

    expect(computeBotDraftHash({ ...base, operation: 'update' })).not.toBe(h1);
    expect(
      computeBotDraftHash({
        ...base,
        targetBotId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      }),
    ).not.toBe(h1);
    expect(computeBotDraftHash({ ...base, baseRevision: 2 })).not.toBe(h1);
    expect(
      computeBotDraftHash({ ...base, workspaceRoot: '/workspace/b' }),
    ).not.toBe(h1);
    expect(
      computeBotDraftHash({ ...base, rationale: 'Tighten checks' }),
    ).not.toBe(h1);
    const { rationale: _omitted, ...withoutRationale } = base;
    expect(computeBotDraftHash(withoutRationale)).toBe(h1);
    expect(
      computeBotDraftHash({
        ...base,
        proposed: { ...draft, name: 'Helper 2' },
      }),
    ).not.toBe(h1);
  });
});
