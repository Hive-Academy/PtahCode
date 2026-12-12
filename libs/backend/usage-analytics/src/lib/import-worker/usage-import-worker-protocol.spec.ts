import { resolve } from 'node:path';
import { MAX_IMPORT_ROOTS, usageImportWorkerInboundSchema } from './usage-import-worker-protocol';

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
  ])('accepts $label and preserves the wire shape', ({ codexRoots }) => {
    expect(parse(codexRoots)).toMatchObject({ success: true, data: { type, codexRoots } });
  });

  it.each([
    { label: 'a relative legacy string', value: 'relative/codex' },
    { label: 'a relative root inside a record', value: { ...namedRoot, root: 'relative/codex' } },
    { label: 'an extra record key', value: { ...namedRoot, extra: true } },
    { label: 'an empty account reference', value: { ...namedRoot, accountRef: '' } },
    { label: 'a 129-character account reference', value: { ...namedRoot, accountRef: 'a'.repeat(129) } },
    { label: 'an uppercase fingerprint', value: { ...namedRoot, routeFingerprint: 'AB' } },
    { label: 'a non-hex fingerprint', value: { ...namedRoot, routeFingerprint: 'ag' } },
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
});
