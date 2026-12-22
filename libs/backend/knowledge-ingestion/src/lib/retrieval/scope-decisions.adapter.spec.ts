/**
 * The decision adapter's fail-soft matrix (batch B5b, decision U12).
 *
 * Every row of this matrix is a way the decision record can be wrong, and
 * every one of them must resolve to `open` — `neutral` items only — without
 * throwing and without blocking a search. The failure direction is the point:
 * an unknown decision WITHHOLDS vendor-specific guidance rather than releasing
 * it, so a bug in the record cannot leak material the user never approved.
 */
import {
  MAX_BLOCK_CHARACTERS,
  ScopeDecisionsAdapter,
  findTechDecisionBlocks,
  type ScopeDecisionsFileReader,
} from './scope-decisions.adapter';

const logger = { debug: jest.fn(), warn: jest.fn() };

function readerOf(text: string | null): ScopeDecisionsFileReader {
  return { read: async () => text };
}

function record(decisions: unknown[], version: unknown = 2): string {
  return [
    '# Scope decisions',
    '',
    '```tech-decisions',
    JSON.stringify({ version, decisions }, null, 2),
    '```',
    '',
  ].join('\n');
}

beforeEach(() => {
  logger.debug.mockClear();
  logger.warn.mockClear();
});

describe('a well-formed v2 record', () => {
  it('resolves the branch, the tenancy model, the classes and the conditions', async () => {
    const adapter = new ScopeDecisionsAdapter(
      readerOf(
        record([
          {
            id: 'tenancy-model',
            status: 'product-accepted',
            choice: 'schema-per-tenant',
            classes: { isolation: 'schema' },
            conditions: ['no cross-tenant joins'],
          },
        ]),
      ),
      logger,
    );
    const result = await adapter.resolve('/workspace', 'tenancy-model');
    expect(result.fallback).toBeNull();
    expect(result.context).toEqual({
      branch: 'product-accepted',
      tenancyModel: 'schema-per-tenant',
      // Same value as `tenancyModel` here, and deliberately carried twice: the
      // tenancy model is the one decision whose choice has a named field, while
      // `choice` is what `vendorAllowList` reads for EVERY area.
      choice: 'schema-per-tenant',
      classes: { isolation: 'schema' },
      conditions: ['no cross-tenant joins'],
      resolvedByFallback: false,
      provenance: 'record',
    });
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it('reads the tenancy model from the tenancy row, not the asked-for row', async () => {
    const adapter = new ScopeDecisionsAdapter(
      readerOf(
        record([
          { id: 'tenancy-model', status: 'class-accepted', choice: 'row-level-security' },
          { id: 'authentication', status: 'class-accepted', choice: 'oidc' },
        ]),
      ),
      logger,
    );
    // The capability name and the P1 class dimension must not drift apart, so
    // `tenancyModel` always comes from `tenancy-model`.
    const result = await adapter.resolve('/workspace', 'authentication');
    expect(result.context.branch).toBe('class-accepted');
    expect(result.context.tenancyModel).toBe('row-level-security');
  });

  it('maps every status to a branch', async () => {
    for (const status of [
      'open',
      'proposed',
      'class-accepted',
      'product-accepted',
    ] as const) {
      const adapter = new ScopeDecisionsAdapter(
        readerOf(record([{ id: 'billing-model', status }])),
        logger,
      );
      const result = await adapter.resolve('/workspace', 'billing-model');
      expect(result.context.branch).toBe(status);
      expect(result.context.resolvedByFallback).toBe(false);
    }
  });
});

describe('every failure resolves to open, and none of them throws', () => {
  it.each([
    ['no file at all', null, 'no-file'],
    ['a file with no tech-decisions block', '# Scope decisions\n\nProse only.\n', 'no-block'],
    [
      'two tech-decisions blocks',
      `${record([{ id: 'tenancy-model', status: 'open' }])}\n${record([
        { id: 'tenancy-model', status: 'product-accepted' },
      ])}`,
      'several-blocks',
    ],
    [
      'a block that is not JSON',
      '```tech-decisions\nnot json at all\n```\n',
      'invalid-json',
    ],
    [
      'a v1 record',
      record([{ id: 'tenancy-model', status: 'open' }], 1),
      'schema-mismatch',
    ],
    [
      'an unknown status',
      record([{ id: 'tenancy-model', status: 'half-decided' }]),
      'schema-mismatch',
    ],
    [
      'an unknown key on a row',
      record([{ id: 'tenancy-model', status: 'open', surprise: true }]),
      'schema-mismatch',
    ],
    [
      'no row for the asked-for area',
      record([{ id: 'billing-model', status: 'product-accepted' }]),
      'no-such-decision',
    ],
  ] as const)('%s', async (_name, text, fallback) => {
    const adapter = new ScopeDecisionsAdapter(readerOf(text), logger);
    const result = await adapter.resolve('/workspace', 'tenancy-model');
    expect(result.fallback).toBe(fallback);
    expect(result.context).toEqual({
      branch: 'open',
      tenancyModel: null,
      classes: {},
      choice: null,
      conditions: [],
      resolvedByFallback: true,
      provenance: 'fallback',
    });
  });

  it('refuses a block over the size cap', async () => {
    const huge = `\`\`\`tech-decisions\n${'x'.repeat(MAX_BLOCK_CHARACTERS + 10)}\n\`\`\`\n`;
    const adapter = new ScopeDecisionsAdapter(readerOf(huge), logger);
    const result = await adapter.resolve('/workspace', 'tenancy-model');
    expect(result.fallback).toBe('too-large');
    expect(result.context.branch).toBe('open');
  });

  it('survives a reader that throws', async () => {
    const adapter = new ScopeDecisionsAdapter(
      {
        read: async () => {
          throw new Error('EACCES');
        },
      },
      logger,
    );
    await expect(adapter.resolve('/workspace', 'tenancy-model')).resolves.toMatchObject(
      { fallback: 'no-file' },
    );
  });

  it('stays quiet about an absent file and warns about a malformed one', async () => {
    await new ScopeDecisionsAdapter(readerOf(null), logger).resolve(
      '/workspace',
      'tenancy-model',
    );
    // An absent record is the normal state of most workspaces: debug, not warn.
    expect(logger.warn).not.toHaveBeenCalled();
    expect(logger.debug).toHaveBeenCalled();

    logger.warn.mockClear();
    await new ScopeDecisionsAdapter(
      readerOf('```tech-decisions\nnot json\n```\n'),
      logger,
    ).resolve('/workspace', 'tenancy-model');
    // A file that exists and is wrong is something the user can fix.
    expect(logger.warn).toHaveBeenCalled();
  });
});

describe('the old format is not supported, on purpose', () => {
  it('reads nothing from a details-based v1 record', async () => {
    const legacy = [
      '<details><summary>decisions</summary>',
      '',
      '```json',
      JSON.stringify({ decisions: [{ id: 'tenancy-model', status: 'accepted' }] }),
      '```',
      '',
      '</details>',
    ].join('\n');
    const adapter = new ScopeDecisionsAdapter(readerOf(legacy), logger);
    const result = await adapter.resolve('/workspace', 'tenancy-model');
    // A second parser for the old shape is exactly the drift U12 forbids, so
    // the old file resolves to `open` like any other unreadable record.
    expect(result.fallback).toBe('no-block');
    expect(result.context.branch).toBe('open');
  });
});

describe('block extraction', () => {
  it('finds only tech-decisions fences, and tolerates longer fences', () => {
    const markdown = [
      '```json',
      '{"not": "it"}',
      '```',
      '````tech-decisions',
      '{"version": 2, "decisions": []}',
      '````',
    ].join('\n');
    const blocks = findTechDecisionBlocks(markdown);
    expect(blocks).toHaveLength(1);
    expect(blocks[0]).toContain('"version": 2');
  });

  it('returns nothing for an unterminated block', () => {
    expect(findTechDecisionBlocks('```tech-decisions\n{"version": 2}')).toEqual([]);
  });
});
