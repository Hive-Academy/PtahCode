import { PhaseHintsSchema, RouteDecideArgsSchema } from './route-decide-args.schema';

const gateArgs = {
  stage: 'gate-0.1' as const,
  request: 'Implement the feature',
  taskType: 'FEATURE' as const,
  depth: 'Full' as const,
  phases: [{ id: 'implement', kind: 'implement' as const }],
};

type GateData = Extract<
  Awaited<ReturnType<typeof RouteDecideArgsSchema.parse>>,
  { stage: 'gate-0.1' }
>;

/** Parses gate-0.1 args with the given preferenceSource. */
function parseGate(preferenceSource: unknown):
  | { ok: true; data: GateData }
  | { ok: false; issues: string } {
  const result = RouteDecideArgsSchema.safeParse({
    ...gateArgs,
    preferenceSource,
  });
  if (!result.success) {
    return { ok: false, issues: JSON.stringify(result.error.issues) };
  }
  if (result.data.stage === 'gate-0.1') {
    return { ok: true, data: result.data };
  }
  throw new Error('expected the gate-0.1 branch');
}

describe('route-decide detail (R1.3)', () => {
  it('accepts brief, trace or no detail on gate-0.1', () => {
    for (const detail of ['brief', 'trace', undefined]) {
      expect(RouteDecideArgsSchema.safeParse({ ...gateArgs, detail }).success).toBe(true);
    }
  });

  it('rejects an unknown value naming the allowed values and the stage', () => {
    const result = RouteDecideArgsSchema.safeParse({ ...gateArgs, detail: 'full' });
    expect(result.success).toBe(false);
    const issues = JSON.stringify(result.error?.issues);
    expect(issues).toContain("'brief' | 'trace'");
    expect(issues).toContain('gate-0.1');
  });

  it('rejects detail on pre-flight naming the stage', () => {
    const result = RouteDecideArgsSchema.safeParse({
      stage: 'pre-flight',
      request: 'Plan it',
      detail: 'brief',
    });
    expect(result.success).toBe(false);
    expect(result.error?.issues).toEqual([
      expect.objectContaining({
        path: ['detail'],
        message: "detail applies only to stage gate-0.1 (allowed: 'brief' | 'trace')",
      }),
    ]);
  });

  it('keeps pre-flight without detail valid', () => {
    expect(
      RouteDecideArgsSchema.safeParse({ stage: 'pre-flight', request: 'Plan it' }).success,
    ).toBe(true);
  });
});

describe('route-decide preferenceSource', () => {
  it('accepts plain text', () => {
    const result = parseGate('user standing order');
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.data.preferenceSource).toBe('user standing order');
    }
  });

  it('trims surrounding whitespace', () => {
    const result = parseGate('  user-note\t');
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.data.preferenceSource).toBe('user-note');
    }
  });

  it('treats whitespace-only input as absent', () => {
    const result = parseGate('   ');
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.data.preferenceSource).toBeUndefined();
    }
  });

  it('rejects a semicolon at start, middle and end', () => {
    for (const preferenceSource of [
      ';user note',
      'user; note',
      'user note;',
    ]) {
      const result = parseGate(preferenceSource);
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.issues).toContain('semicolon');
      }
    }
  });

  it('rejects CR and LF at start, middle and end', () => {
    for (const preferenceSource of [
      '\ruser note',
      'user\r note',
      'user note\r',
      '\nuser note',
      'user\n note',
      'user note\n',
    ]) {
      const result = parseGate(preferenceSource);
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.issues).toContain('line break');
      }
    }
  });

  it('accepts 200 characters and rejects 201', () => {
    expect(parseGate('a'.repeat(200)).ok).toBe(true);
    const tooLong = parseGate('a'.repeat(201));
    expect(tooLong.ok).toBe(false);
    if (!tooLong.ok) {
      expect(tooLong.issues).toContain('200');
    }
  });
});

describe('route-decide gate pins and PhaseHints (PR4 A1/A4)', () => {
  it('accepts optional trimmed pinReason on gate pins up to 500 chars', () => {
    const ok = RouteDecideArgsSchema.safeParse({
      ...gateArgs,
      pins: [{ phaseId: 'implement', executor: 'codex', pinReason: '  user: explicitly requested this lane  ' }],
    });
    expect(ok.success).toBe(true);
    if (ok.success && ok.data.stage === 'gate-0.1') {
      expect(ok.data.pins?.[0]?.pinReason).toBe('user: explicitly requested this lane');
    }
    expect(RouteDecideArgsSchema.safeParse({
      ...gateArgs,
      pins: [{ phaseId: 'implement', executor: 'codex', pinReason: 'x'.repeat(500) }],
    }).success).toBe(true);
  });

  it('rejects whitespace-only, over-500 pinReason and forged fields on gate pins', () => {
    expect(RouteDecideArgsSchema.safeParse({
      ...gateArgs,
      pins: [{ phaseId: 'implement', executor: 'codex', pinReason: '   \t ' }],
    }).success).toBe(false);
    expect(RouteDecideArgsSchema.safeParse({
      ...gateArgs,
      pins: [{ phaseId: 'implement', executor: 'codex', pinReason: 'x'.repeat(501) }],
    }).success).toBe(false);
    expect(RouteDecideArgsSchema.safeParse({
      ...gateArgs,
      pins: [{ phaseId: 'implement', executor: 'codex', pinReason: 'valid', pinProof: true }],
    }).success).toBe(false);
  });

  it('validates PhaseHints strictly without accepting a competing kind field', () => {
    expect(PhaseHintsSchema.safeParse({
      taskType: 'BUGFIX', depth: 'Minimal', phaseId: 'batch-1', shape: 'logic',
    }).success).toBe(true);
    expect(PhaseHintsSchema.safeParse({ kind: 'implement' }).success).toBe(false);
    expect(PhaseHintsSchema.safeParse({ shape: 'invalid' }).success).toBe(false);
  });
});
