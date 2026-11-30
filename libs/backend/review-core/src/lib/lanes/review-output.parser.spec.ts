import { ReviewOutputParser } from './review-output.parser';
import { OUTPUT_RULES } from './prompts/prompt-fence';

const sha = 'a'.repeat(40);
describe('ReviewOutputParser', () => {
  const parser = new ReviewOutputParser();
  const finding = {
    schemaVersion: 1, lens: 'correctness-lifecycle', title: 'Finding', failureMode: 'Fails',
    affectedBehavior: 'Review result', scenario: 'A lane reports coverage', path: 'src/file.ts', line: 1,
    evidence: [{ path: 'src/file.ts', line: 1, excerpt: 'example' }], affectedCaller: null,
    severity: 'Major', category: 'functional', confidence: 0.9, suggestedDiff: null, fixPrompt: 'Fix the defect',
  };

  it('keeps findings and warns when repairing coverage strings', () => {
    const warn = jest.fn();
    const tolerantParser = new ReviewOutputParser(warn);
    const payload = { schemaVersion: 1, headSha: sha, findings: [finding], coverage: [' ', 'x'.repeat(300), 'src/file.ts'] };
    expect(tolerantParser.parseLens(JSON.stringify(payload), sha)).toMatchObject({
      findings: [finding], coverage: ['x'.repeat(256), 'src/file.ts'],
    });
    expect(warn).toHaveBeenCalledWith(2);
    expect(() => tolerantParser.parseLens(JSON.stringify({
      ...payload, findings: [{ ...finding, title: 'x'.repeat(300) }],
    }), sha)).toThrow();
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('includes the per-entry coverage rules in the lane prompt', () => {
    expect(OUTPUT_RULES).toContain('each entry at most 256 characters, non-empty');
  });
  it('rejects malformed and extra-key output', () => {
    expect(() => parser.parseLens('{', sha)).toThrow('Malformed lane JSON');
    expect(() => parser.parseLens(JSON.stringify({ schemaVersion: 1, headSha: sha, findings: [], coverage: [], extra: true }), sha)).toThrow();
  });
  it('checks the head and takes the verifier family from the host', () => {
    expect(() => parser.parseLens(JSON.stringify({ schemaVersion: 1, headSha: 'b'.repeat(40), findings: [], coverage: [] }), sha)).toThrow('head mismatch');
    const verdict = { schemaVersion: 1, candidateId: 'c', headSha: sha, verdict: 'disproved', checkedEvidence: [{ path: 'src/a.ts', line: 1, observation: 'No call' }], reason: 'No caller', confidence: 0.9, verifierFamily: 'independent-source-review' };
    expect(parser.parseVerdict(JSON.stringify(verdict), sha, 'codex').verifierFamily).toBe('codex');
    expect(() => parser.parseVerdict(JSON.stringify({ ...verdict, headSha: 'b'.repeat(40) }), sha, 'codex')).toThrow('identity mismatch');
    expect(parser.parseVerdictBatch(JSON.stringify([verdict]), sha, 'codex')[0].verifierFamily).toBe('codex');
    expect(() => parser.parseVerdictBatch(JSON.stringify([{ ...verdict, headSha: 'b'.repeat(40) }]), sha, 'codex')).toThrow('identity mismatch');
    expect(() => parser.parseVerdictBatch(JSON.stringify([verdict, verdict]), sha, 'same')).toThrow('Duplicate verifier candidate ID');
  });
  it('validates semantic identity and defaults missing or invalid relations to uncertain', () => {
    const verdict = { schemaVersion: 1, candidateId: 'c', headSha: sha, verdict: 'accepted',
      checkedEvidence: [{ path: 'src/a.ts', line: 1, observation: 'Confirmed' }],
      reason: 'Confirmed', confidence: 0.9, verifierFamily: 'same' };
    const priorFindingId = '01ARZ3NDEKTSV4RRFFQ69G5FAV';
    expect(parser.parseVerdictBatch(JSON.stringify([{ ...verdict, identity: {
      relation: 'same', priorFindingId, reason: 'Same behavior after rewording' } }]), sha, 'same')[0].identity)
      .toMatchObject({ relation: 'same', priorFindingId });
    expect(parser.parseVerdictBatch(JSON.stringify([verdict]), sha, 'same')[0].identity.relation).toBe('uncertain');
    expect(parser.parseVerdictBatch(JSON.stringify([{ ...verdict, identity: {
      relation: 'same', priorFindingId: null, reason: 'Invalid' } }]), sha, 'same')[0].identity.relation)
      .toBe('uncertain');
  });
});
