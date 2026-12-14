import { resolve } from 'node:path';
import {
  MAX_IMPORT_ROOTS,
  toCodexImportRoot,
  toUsageImportRoots,
  usageImportWorkerInboundSchema,
} from './usage-import-worker-protocol';

const legacyRoot = resolve('synthetic/legacy-codex');
const namedRoot = {
  root: resolve('synthetic/named-codex'),
  accountRef: 'work',
  routeFingerprint: '01abcdef',
};

describe.each(['init', 'roots'] as const)('usage import %s message', (type) => {
  function parse(codexRoots: unknown[]) {
    const roots = { type, claudeRoots: [], codexRoots };
    return usageImportWorkerInboundSchema.safeParse(
      type === 'init' ? { ...roots, dbPath: resolve('synthetic/ptah.sqlite') } : roots,
    );
  }

  it.each([
    { label: 'legacy strings', codexRoots: [legacyRoot] },
    { label: 'root records', codexRoots: [namedRoot] },
    { label: 'mixed roots', codexRoots: [legacyRoot, namedRoot] },
    {
      label: 'an empty fingerprint and a 128-character account reference',
      codexRoots: [{ ...namedRoot, accountRef: 'a'.repeat(128), routeFingerprint: '' }],
    },
    { label: '64 roots', codexRoots: Array.from({ length: MAX_IMPORT_ROOTS }, () => legacyRoot) },
    { label: 'a record with a home path', codexRoots: [{ ...namedRoot, homePath: '/tmp/codex-home-a' }] },
  ])('accepts $label and preserves the wire shape', ({ codexRoots }) => {
    expect(parse(codexRoots)).toMatchObject({ success: true, data: { type, codexRoots } });
  });

  it('accepts an empty fingerprint only without a home path', () => {
    const record = { ...namedRoot, routeFingerprint: '' };
    expect(parse([record]).success).toBe(true);
    expect(parse([{ ...record, homePath: resolve('synthetic') }]).success).toBe(false);
  });

  it.each([
    { label: 'a relative legacy string', value: 'relative/codex' },
    { label: 'a relative root inside a record', value: { ...namedRoot, root: 'relative/codex' } },
    { label: 'an extra record key', value: { ...namedRoot, extra: true } },
    { label: 'an empty account reference', value: { ...namedRoot, accountRef: '' } },
    { label: 'a 129-character account reference', value: { ...namedRoot, accountRef: 'a'.repeat(129) } },
    { label: 'an uppercase fingerprint', value: { ...namedRoot, routeFingerprint: 'AB' } },
    { label: 'a non-hex fingerprint', value: { ...namedRoot, routeFingerprint: 'ag' } },
    { label: 'a relative home path', value: { ...namedRoot, homePath: 'relative/codex-home' } },
    { label: 'an empty home path', value: { ...namedRoot, homePath: '' } },
  ])('rejects $label', ({ value }) => {
    expect(parse([value]).success).toBe(false);
  });

  it.each([
    { length: 4096, accepted: true },
    { length: 4097, accepted: false },
  ])('validates $length-character paths in strings and records', ({ length, accepted }) => {
    const root = legacyRoot.padEnd(length, 'a');
    expect(parse([root]).success).toBe(accepted);
    expect(parse([{ ...namedRoot, root }]).success).toBe(accepted);
  });

  it('rejects 65 roots', () => {
    expect(parse(Array.from({ length: MAX_IMPORT_ROOTS + 1 }, () => legacyRoot)).success).toBe(false);
  });

  it('defaults a payload without coverage to complete for both providers', () => {
    expect(parse([legacyRoot])).toMatchObject({ success: true, data: { coverage: { claude: 'complete', codex: 'complete' } } });
  });

  it('defaults a coverage field left out by provider to complete', () => {
    const roots = { type, claudeRoots: [], codexRoots: [], coverage: { codex: 'partial' } };
    const result = usageImportWorkerInboundSchema.safeParse(
      type === 'init' ? { ...roots, dbPath: resolve('synthetic/ptah.sqlite') } : roots,
    );
    expect(result).toMatchObject({ success: true, data: { coverage: { claude: 'complete', codex: 'partial' } } });
  });

  it.each([
    { label: 'an unknown coverage value', coverage: { claude: 'unknown' } },
    { label: 'an unknown provider key', coverage: { gemini: 'partial' } },
  ])('rejects $label', ({ coverage }) => {
    const roots = { type, claudeRoots: [], codexRoots: [], coverage };
    const result = usageImportWorkerInboundSchema.safeParse(
      type === 'init' ? { ...roots, dbPath: resolve('synthetic/ptah.sqlite') } : roots,
    );
    expect(result.success).toBe(false);
  });
});

describe('toCodexImportRoot', () => {
  it('normalizes a plain string root to the ambient account without a home path', () => {
    const root = toCodexImportRoot('/tmp/codex-home-a/sessions');
    expect(root).toEqual({ root: '/tmp/codex-home-a/sessions', accountRef: 'ambient', routeFingerprint: '' });
    expect(root).not.toHaveProperty('homePath');
  });

  it('keeps the home path of a record', () => {
    const record = { ...namedRoot, homePath: '/tmp/codex-home-a' };
    expect(toCodexImportRoot(record)).toEqual(record);
  });
});

describe('toUsageImportRoots', () => {
  const claudeRoot = '/tmp/claude-home-a/projects';
  const codexRecord = { root: '/tmp/codex-home-a/sessions', accountRef: 'work', routeFingerprint: 'ab', homePath: '/tmp/codex-home-a' };
  const many = (prefix: string) => Array.from({ length: MAX_IMPORT_ROOTS + 1 }, (_, i) => `/tmp/${prefix}-${i}/sessions`);

  it('reports complete coverage when every root fits and is valid', () => {
    expect(toUsageImportRoots({ roots: [claudeRoot] }, { roots: [codexRecord] })).toEqual({
      claudeRoots: [claudeRoot], codexRoots: [codexRecord], coverage: { claude: 'complete', codex: 'complete' },
    });
  });

  it('truncates Claude roots and marks only Claude partial', () => {
    const result = toUsageImportRoots({ roots: many('claude') }, { roots: [codexRecord] });
    expect(result.claudeRoots).toHaveLength(MAX_IMPORT_ROOTS);
    expect(result.coverage).toEqual({ claude: 'partial', codex: 'complete' });
  });

  it('truncates Codex roots and marks only Codex partial', () => {
    const result = toUsageImportRoots({ roots: [claudeRoot] }, { roots: many('codex') });
    expect(result.codexRoots).toHaveLength(MAX_IMPORT_ROOTS);
    expect(result.coverage).toEqual({ claude: 'complete', codex: 'partial' });
  });

  it('drops an invalid Claude root and marks only Claude partial', () => {
    const result = toUsageImportRoots({ roots: [claudeRoot, 'relative/claude'] }, { roots: [codexRecord] });
    expect(result.claudeRoots).toEqual([claudeRoot]);
    expect(result.coverage).toEqual({ claude: 'partial', codex: 'complete' });
  });

  it('drops an invalid Codex root and marks only Codex partial', () => {
    const invalid = { ...codexRecord, homePath: 'relative/codex-home' };
    const result = toUsageImportRoots({ roots: [claudeRoot] }, { roots: [codexRecord, invalid, 'relative/codex'] });
    expect(result.codexRoots).toEqual([codexRecord]);
    expect(result.coverage).toEqual({ claude: 'complete', codex: 'partial' });
  });

  it('keeps a partial listing partial and strips fields the wire refuses', () => {
    const withExtra = { ...codexRecord, physicalId: 'synthetic' } as typeof codexRecord;
    const result = toUsageImportRoots({ roots: [claudeRoot], coverage: 'partial' }, { roots: [withExtra] });
    expect(result.codexRoots).toEqual([codexRecord]);
    expect(result.coverage).toEqual({ claude: 'partial', codex: 'complete' });
    expect(usageImportWorkerInboundSchema.safeParse({ type: 'roots', ...result }).success).toBe(true);
  });
});
