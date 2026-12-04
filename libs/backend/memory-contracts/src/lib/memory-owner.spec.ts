import {
  assertAdmitted,
  createAdmittedBotAccess,
  isAdmittedBotAccess,
  MemoryOwnershipError,
  resolveMemoryPartition,
  type MemoryOwnerContext,
  type MemoryPartition,
} from './memory-owner';

const W1 = '/work/w1';
const W2 = '/work/w2';

function codeOf(fn: () => unknown): string | undefined {
  try {
    fn();
  } catch (err) {
    if (err instanceof MemoryOwnershipError) return err.code;
    throw err;
  }
  return undefined;
}

const privateCtx = (root: string, botId = 'bot-a'): MemoryOwnerContext => ({
  botId,
  memoryScope: { kind: 'private' },
  workspaceRoot: root,
});
const workspaceCtx = (w: string, root: string): MemoryOwnerContext => ({
  botId: 'bot-c',
  memoryScope: { kind: 'workspace', workspaceRoot: w },
  workspaceRoot: root,
});

describe('resolveMemoryPartition', () => {
  const ok: ReadonlyArray<
    [
      string,
      MemoryOwnerContext | undefined,
      string | null | undefined,
      MemoryPartition,
    ]
  > = [
    ['no context, root', undefined, W1, { kind: 'unowned', root: W1 }],
    ['no context, null root', undefined, null, { kind: 'unowned', root: null }],
    [
      'no context, omitted root',
      undefined,
      undefined,
      { kind: 'unowned', root: undefined },
    ],
    [
      'private at run root',
      privateCtx(W1),
      undefined,
      { kind: 'owned', ownerBotId: 'bot-a', root: W1 },
    ],
    [
      'private, matching root arg',
      privateCtx(W1),
      W1,
      { kind: 'owned', ownerBotId: 'bot-a', root: W1 },
    ],
    [
      'workspace W1 at W1',
      workspaceCtx(W1, W1),
      undefined,
      { kind: 'workspace', root: W1 },
    ],
    [
      'workspace W1, matching root arg',
      workspaceCtx(W1, W1),
      W1,
      { kind: 'workspace', root: W1 },
    ],
  ];
  it.each(ok)('%s', (_name, ctx, rootArg, expected) => {
    expect(resolveMemoryPartition(ctx, rootArg)).toEqual(expected);
  });

  const refused: ReadonlyArray<
    [string, MemoryOwnerContext, string | null | undefined, string]
  > = [
    [
      'private, empty run root',
      privateCtx(''),
      undefined,
      'ROOT_RULE_VIOLATION',
    ],
    [
      'private, blank run root',
      privateCtx('   '),
      undefined,
      'ROOT_RULE_VIOLATION',
    ],
    [
      'private, missing run root',
      {
        botId: 'bot-a',
        memoryScope: { kind: 'private' },
      } as unknown as MemoryOwnerContext,
      undefined,
      'ROOT_RULE_VIOLATION',
    ],
    [
      'private, NULL-only root arg',
      privateCtx(W1),
      null,
      'ROOT_RULE_VIOLATION',
    ],
    ['private, other root arg', privateCtx(W1), W2, 'ROOT_RULE_VIOLATION'],
    ['private, empty root arg', privateCtx(W1), '', 'ROOT_RULE_VIOLATION'],
    [
      'workspace W1 at run root W2',
      workspaceCtx(W1, W2),
      undefined,
      'ROOT_RULE_VIOLATION',
    ],
    [
      'workspace with empty W',
      workspaceCtx('', W1),
      undefined,
      'ROOT_RULE_VIOLATION',
    ],
    [
      'workspace W1, root arg W2',
      workspaceCtx(W1, W1),
      W2,
      'ROOT_RULE_VIOLATION',
    ],
    [
      'non-canonical spelling is refused',
      workspaceCtx(W1, `${W1}/`),
      undefined,
      'ROOT_RULE_VIOLATION',
    ],
    ['empty bot id', privateCtx(W1, ''), undefined, 'OWNER_CONTEXT_MISSING'],
    [
      'unknown memory scope',
      {
        botId: 'bot-a',
        memoryScope: { kind: 'global' },
        workspaceRoot: W1,
      } as unknown as MemoryOwnerContext,
      undefined,
      'OWNER_CONTEXT_MISSING',
    ],
  ];
  it.each(refused)('%s -> %s', (_name, ctx, rootArg, code) => {
    expect(codeOf(() => resolveMemoryPartition(ctx, rootArg))).toBe(code);
  });
});

describe('MemoryOwnershipError', () => {
  it('carries its code and name', () => {
    const err = new MemoryOwnershipError('OWNER_NOT_LIVE', 'gone');
    expect(err).toBeInstanceOf(Error);
    expect(err.code).toBe('OWNER_NOT_LIVE');
    expect(err.name).toBe('MemoryOwnershipError');
    expect(err.message).toBe('gone');
  });
});

describe('AdmittedBotAccess', () => {
  const owned = { kind: 'owned', ownerBotId: 'bot-a', root: W1 } as const;

  it('mints a frozen, admitted value', () => {
    const access = createAdmittedBotAccess({
      principalBotId: 'bot-a',
      partition: owned,
      runRoot: W1,
    });
    expect(Object.isFrozen(access)).toBe(true);
    expect(Object.isFrozen(access.partition)).toBe(true);
    expect(access.partition).toEqual(owned);
    expect(isAdmittedBotAccess(access)).toBe(true);
    expect(() => assertAdmitted(access)).not.toThrow();
  });

  it('keeps the principal apart from a workspace partition', () => {
    const access = createAdmittedBotAccess({
      principalBotId: 'bot-c',
      partition: { kind: 'workspace', root: W1 },
      runRoot: W1,
    });
    expect(access.principalBotId).toBe('bot-c');
    expect(access.partition).toEqual({ kind: 'workspace', root: W1 });
  });

  it.each<[string, Parameters<typeof createAdmittedBotAccess>[0], string]>([
    [
      'empty principal',
      { principalBotId: '', partition: owned, runRoot: W1 },
      'OWNER_CONTEXT_MISSING',
    ],
    [
      'unowned partition',
      {
        principalBotId: 'bot-a',
        partition: { kind: 'unowned', root: W1 },
        runRoot: W1,
      },
      'OWNER_CONTEXT_MISSING',
    ],
    [
      'partition root other than run root',
      { principalBotId: 'bot-a', partition: owned, runRoot: W2 },
      'ROOT_RULE_VIOLATION',
    ],
    [
      'empty run root',
      {
        principalBotId: 'bot-a',
        partition: { kind: 'workspace', root: '' },
        runRoot: '',
      },
      'ROOT_RULE_VIOLATION',
    ],
  ])('refuses to mint with %s', (_name, input, code) => {
    expect(codeOf(() => createAdmittedBotAccess(input))).toBe(code);
  });

  it.each<[string, unknown]>([
    ['undefined', undefined],
    ['null', null],
    ['a string', 'bot-a'],
    [
      'a plain literal',
      { principalBotId: 'bot-a', partition: owned, runRoot: W1 },
    ],
    [
      'a spread copy',
      {
        ...createAdmittedBotAccess({
          principalBotId: 'bot-a',
          partition: owned,
          runRoot: W1,
        }),
      },
    ],
    [
      'a JSON round trip',
      JSON.parse(
        JSON.stringify(
          createAdmittedBotAccess({
            principalBotId: 'bot-a',
            partition: owned,
            runRoot: W1,
          }),
        ),
      ),
    ],
  ])('assertAdmitted refuses %s with OWNER_CONTEXT_MISSING', (_name, value) => {
    expect(isAdmittedBotAccess(value)).toBe(false);
    expect(codeOf(() => assertAdmitted(value))).toBe('OWNER_CONTEXT_MISSING');
  });
});
