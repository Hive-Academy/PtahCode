import 'reflect-metadata';
import { auditSpawnRefusal, auditSpawnStart } from './spawn-bypass-audit';
import type { SpawnRouteAudit } from './spawn-route-resolver';

const policies = ['off', 'advise', 'enforce'] as const;
const provenances = ['route', 'ranking', 'pin', 'native-fallback'] as const;
const intents = [
  ['pinned', ['pinned', 'pinned', 'pinned', 'pinned']],
  ['route', ['routed', 'routed', 'routed', 'routed']],
  ['route-plus-pin', ['routed', 'routed', 'routed', 'routed']],
  ['unpinned', [undefined, 'routed', undefined, undefined]],
  ['resume', [undefined, undefined, undefined, undefined]],
] as const;
const ctx = { sessionId: 'lane', workspaceRoot: () => '/workspace', debug: jest.fn() };
const enforcePin = {
  policy: 'enforce', intent: 'pinned', laneSelectedBy: 'pin', hasPinReason: false,
} as const satisfies SpawnRouteAudit;

it.each(policies.flatMap((policy) => intents.flatMap(([intent, kinds]) =>
  provenances.map((laneSelectedBy, index) => ({
    policy, intent, laneSelectedBy, expected: policy === 'off' ? undefined : kinds[index],
  })),
)))('classifies $policy / $intent / $laneSelectedBy as $expected', ({
  policy, intent, laneSelectedBy, expected,
}) => {
  const recordBypass = jest.fn();
  auditSpawnStart({ recordBypass }, ctx, { policy, intent, laneSelectedBy, hasPinReason: true }, 'child', 'codex');
  if (expected === undefined) {
    expect(recordBypass).not.toHaveBeenCalled();
  } else {
    expect(recordBypass).toHaveBeenCalledTimes(1);
    expect(recordBypass).toHaveBeenCalledWith({
      eventId: 'child', kind: expected, sessionId: 'lane', workspaceRoot: '/workspace',
      laneId: 'codex', policy, hasPinReason: true, occurredAt: expect.any(Number),
    });
  }
});

it.each([
  'unknown-lane', 'non-lane-executor', 'validation', 'route-invalid', 'route-expired', 'limit', 'quota',
])('does not record a %s refusal', (code) => {
  const recordBypass = jest.fn();
  auditSpawnRefusal({ recordBypass }, ctx, enforcePin, { code }, {});
  expect(recordBypass).not.toHaveBeenCalled();
});

it('skips unattributed calls and contains workspace and recorder failures', () => {
  const debug = jest.fn();
  const recordBypass = jest.fn();
  const unresolved = jest.fn(() => undefined);
  const fail = () => { throw new Error('audit unavailable'); };
  const recordStart = (route: Parameters<typeof auditSpawnStart>[0],
    context: Parameters<typeof auditSpawnStart>[1]) =>
    auditSpawnStart(route, context, enforcePin, 'child', 'codex');

  recordStart(undefined, { ...ctx, workspaceRoot: fail, debug });
  expect(debug).not.toHaveBeenCalled();
  recordStart({ recordBypass }, { sessionId: undefined, workspaceRoot: unresolved, debug });
  expect(unresolved).not.toHaveBeenCalled();
  recordStart({ recordBypass }, { ...ctx, workspaceRoot: unresolved, debug });
  recordStart({ recordBypass }, { ...ctx, workspaceRoot: fail, debug });
  expect(debug).toHaveBeenCalledTimes(3);
  expect(recordBypass).not.toHaveBeenCalled();
  expect(() => recordStart({ recordBypass: fail }, { ...ctx, debug: fail })).not.toThrow();
  expect(() => recordStart({ get recordBypass(): never { return fail(); } }, ctx)).not.toThrow();
});

it('counts unresolved-workspace and failed audits as dropped, not unattributed calls', () => {
  const recordBypass = jest.fn();
  const noteBypassDropped = jest.fn();
  const route = { recordBypass, noteBypassDropped };
  const debug = jest.fn();
  auditSpawnStart(route, { sessionId: undefined, workspaceRoot: () => '/workspace', debug }, enforcePin, 'a', 'codex');
  expect(noteBypassDropped).not.toHaveBeenCalled();
  auditSpawnStart(route, { ...ctx, workspaceRoot: () => undefined, debug }, enforcePin, 'b', 'codex');
  expect(noteBypassDropped).toHaveBeenCalledTimes(1);
  auditSpawnStart(route, { ...ctx, workspaceRoot: () => { throw new Error('x'); }, debug }, enforcePin, 'c', 'codex');
  expect(noteBypassDropped).toHaveBeenCalledTimes(2);
  expect(recordBypass).not.toHaveBeenCalled();
});
