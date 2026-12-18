import type { IWorkspaceProvider } from '@ptah-extension/platform-core';
import { PTAH_CLI_PERMISSION_CAPABILITIES } from '@ptah-extension/shared';
import {
  nextCliLaneDefaultsWrite,
  readCliLaneDefaults,
  readRawLaneSetting,
} from '../handlers/agent-config/cli-lane-defaults-config';
import {
  introducesYolo,
  laneWriteTransition,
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
  const { before, after } = settingTransition(
    w,
    defaults,
    {},
    () => PTAH_CLI_PERMISSION_CAPABILITIES,
  );
  expect(before.get('lane:codex')).toBe(
    readCliLaneDefaults(w).codex?.permission,
  );
  expect(after.get('lane:codex')).toBe(
    readCliLaneDefaults(workspace(data)).codex?.permission,
  );
  expect(before.get('codex:sandbox')).toBe('yolo');
  expect(after.get('codex:sandbox')).toBe('yolo');
  expect(introducesYolo(before, after)).toEqual([
    'lane:codex',
    'codex:rowSandbox',
  ]);
});

it('distinguishes a built-in yolo lane from a workspace-write row sandbox', () => {
  const w = workspace({ [defaults]: { codex: { network: 'allow' } } });
  const { before, after } = settingTransition(
    w,
    defaults,
    {},
    () => PTAH_CLI_PERMISSION_CAPABILITIES,
  );
  expect(before.get('lane:codex')).toBe('yolo');
  expect(before.get('codex:sandbox')).toBe('yolo');
  expect(before.get('codex:rowSandbox')).toBe('auto-edit');
  expect(introducesYolo(before, after)).toEqual(['codex:rowSandbox']);
});

it('detects a chat-only escalation with an unchanged Codex row', () => {
  const w = workspace({
    [defaults]: { codex: { permission: 'auto-edit', network: 'allow' } },
    [legacy]: 'workspace-write-network',
  });
  const { before, after } = settingTransition(
    w,
    legacy,
    'danger-full-access',
    () => PTAH_CLI_PERMISSION_CAPABILITIES,
  );
  expect(before.get('codex:sandbox')).toBe('auto-edit');
  expect(after.get('codex:sandbox')).toBe('yolo');
  expect(introducesYolo(before, after)).toEqual(['codex:sandbox']);
});

it('checks both sandbox values when an agent write updates the row and legacy key', () => {
  const w = workspace({
    [defaults]: { codex: { permission: 'auto-edit', network: 'allow' } },
    [legacy]: 'workspace-write-network',
  });
  const capabilities = () => PTAH_CLI_PERMISSION_CAPABILITIES;
  const write = nextCliLaneDefaultsWrite(
    w,
    { codex: { permission: 'yolo' } },
    undefined,
    capabilities,
  );
  const { before, after } = laneWriteTransition(write, capabilities);
  expect(introducesYolo(before, after)).toEqual([
    'lane:codex',
    'codex:sandbox',
    'codex:rowSandbox',
  ]);
});

it('validates the saved chat sandbox even when a Codex row exists', () => {
  const w = workspace({
    [defaults]: { codex: { permission: 'auto-edit' } },
    [legacy]: 'invalid',
  });
  expect(() =>
    settingTransition(w, defaults, {}, () => PTAH_CLI_PERMISSION_CAPABILITIES),
  ).toThrow();
});

it('uses built-in ptah-cli capabilities when a row is removed', () => {
  const w = workspace({ [defaults]: { 'ptah-cli': { permission: 'ask' } } });
  const { before, after } = settingTransition(w, defaults, {}, (cli) =>
    cli === 'codex' ? PTAH_CLI_PERMISSION_CAPABILITIES : undefined,
  );
  expect(introducesYolo(before, after)).toEqual(['lane:ptah-cli']);
});

it('fails closed on a missing manifest or unsupported pair in a deleted row', () => {
  const w = workspace({ [defaults]: { claude: { network: 'deny' } } });
  for (const manifest of [undefined, PTAH_CLI_PERMISSION_CAPABILITIES]) {
    expect(() =>
      settingTransition(w, defaults, {}, (cli) =>
        cli === 'codex' ? PTAH_CLI_PERMISSION_CAPABILITIES : manifest,
      ),
    ).toThrow('Unsupported cliLaneDefaults choice for claude');
  }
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
