import type { IWorkspaceProvider } from '@ptah-extension/platform-core';
import {
  readCliLaneDefaults,
  readRawLaneSetting,
} from '../handlers/agent-config/cli-lane-defaults-config';
import {
  introducesYolo,
  savedTransition,
  settingTransition,
  toggleTransition,
} from './permission-fields';

function workspace(values: Record<string, unknown> = {}) {
  return {
    getConfiguration: (_: string, key: string, fallback: unknown) =>
      key in values ? values[key] : fallback,
  } as unknown as IWorkspaceProvider;
}
const legacy = 'agentOrchestration.codexSandboxMode';
const defaults = 'agentOrchestration.cliLaneDefaults';
const level = 'autopilot.permissionLevel';
const enabled = 'autopilot.enabled';

it('distinguishes missing from explicitly invalid and default values', () => {
  expect(readRawLaneSetting(workspace(), enabled)).toBeUndefined();
  expect(readRawLaneSetting(workspace({ [enabled]: false }), enabled)).toBe(
    false,
  );
  for (const invalid of [null, 'bad', 1]) {
    expect(() =>
      savedTransition(workspace({ [level]: invalid }), level, 'ask'),
    ).toThrow();
    expect(() =>
      savedTransition(workspace({ [enabled]: invalid }), enabled, false),
    ).toThrow();
    expect(() =>
      settingTransition(
        workspace({ [defaults]: invalid }),
        legacy,
        'read-only',
        () => undefined,
      ),
    ).toThrow();
  }
});

it('uses the same legacy fallback and row precedence as the handler', () => {
  const data = { [legacy]: 'danger-full-access' };
  const w = workspace({
    ...data,
    [defaults]: { codex: { permission: 'plan' } },
  });
  const { before, after } = settingTransition(w, defaults, {}, () => undefined);
  expect(before.get('lane:codex')).toBe(
    readCliLaneDefaults(w).codex?.permission,
  );
  expect(after.get('lane:codex')).toBe(
    readCliLaneDefaults(workspace(data)).codex?.permission,
  );
  expect(introducesYolo(before, after)).toEqual(['lane:codex']);
});

it('distinguishes stored, effective and live selections', () => {
  const w = workspace({ [level]: 'yolo', [enabled]: false });
  const { before, after } = toggleTransition(
    w,
    { enabled: true, permissionLevel: 'yolo' },
    'ask',
    'id',
    'yolo',
  );
  expect(introducesYolo(before, after)).toEqual([
    'autopilot.effectiveDefault',
    'live:sdkHandler',
  ]);
});

it.each([
  { enabled: 1 },
  { permissionLevel: 'other' },
  { sessionId: 3 },
  { extra: true },
])('rejects invalid toggle %j', (patch) => {
  expect(() =>
    toggleTransition(
      workspace(),
      { enabled: false, permissionLevel: 'ask', ...patch },
      'ask',
    ),
  ).toThrow();
});

it('rejects unknown or unsupported lane choices', () => {
  for (const row of [
    { permission: 'other' },
    { extra: true },
    { permission: 'plan' },
  ]) {
    expect(() =>
      settingTransition(workspace(), defaults, { codex: row }, () => undefined),
    ).toThrow();
  }
});
