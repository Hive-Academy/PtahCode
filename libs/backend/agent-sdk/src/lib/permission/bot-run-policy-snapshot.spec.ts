import { parseBotRunPolicySnapshot } from './bot-run-policy-snapshot';

describe('parseBotRunPolicySnapshot', () => {
  const validSnapshot = {
    mode: 'ask' as const,
    initialLevel: 'ask' as const,
    allow: ['Read', 'Write'],
    deny: ['Bash'],
    hostDeny: ['Task', 'Agent'],
  };

  it('returns the parsed snapshot for valid policies across modes and initial levels', () => {
    expect(parseBotRunPolicySnapshot(validSnapshot)).toEqual(validSnapshot);

    const emptyAutoYolo = {
      mode: 'auto' as const,
      initialLevel: 'yolo' as const,
      allow: [],
      deny: [],
      hostDeny: [],
    };
    expect(parseBotRunPolicySnapshot(emptyAutoYolo)).toEqual(emptyAutoYolo);

    const denyMode = {
      mode: 'deny' as const,
      initialLevel: 'ask' as const,
      allow: ['Read'],
      deny: [],
      hostDeny: [],
    };
    expect(parseBotRunPolicySnapshot(denyMode)).toEqual(denyMode);
  });

  it.each<[string, unknown]>([
    ['null', null],
    ['undefined', undefined],
    ['primitive', 'ask'],
    ['array', []],
    [
      'missing hostDeny',
      { mode: 'ask', initialLevel: 'ask', allow: [], deny: [] },
    ],
    ['unknown extra field', { ...validSnapshot, extra: true }],
    ['wrong mode', { ...validSnapshot, mode: 'yolo' }],
    ['wrong initialLevel', { ...validSnapshot, initialLevel: 'auto' }],
    ['non-array allow', { ...validSnapshot, allow: 'Bash' }],
    ['non-string entry in allow', { ...validSnapshot, allow: [123] }],
    ['non-string entry in deny', { ...validSnapshot, deny: [null] }],
    ['non-string entry in hostDeny', { ...validSnapshot, hostDeny: [{}] }],
    ['empty string in allow', { ...validSnapshot, allow: [''] }],
    ['blank whitespace string in deny', { ...validSnapshot, deny: ['   '] }],
    [
      'tab/newline blank string in hostDeny',
      { ...validSnapshot, hostDeny: ['\t\n'] },
    ],
  ])('returns undefined for malformed snapshot: %s', (_label, input) => {
    expect(parseBotRunPolicySnapshot(input)).toBeUndefined();
  });
});
