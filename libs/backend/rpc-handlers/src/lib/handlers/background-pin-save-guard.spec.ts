import 'reflect-metadata';
import {
  BackgroundEligibilityService,
  type BackgroundProviderFactsInput,
} from '@ptah-extension/agent-sdk';
import {
  BACKGROUND_ROLE_MATRIX,
  TEST_BACKGROUND_ADMISSION_AGREEMENT as agreement,
  decideBackgroundAdmission,
  mapBackgroundAdmissionCause,
  type BackgroundRoleMatrix,
} from '@ptah-extension/shared';
import { assertBackgroundPinSaveable } from './background-pin-save-guard';

function eligibilityWith(
  facts: BackgroundProviderFactsInput,
  matrix: BackgroundRoleMatrix = BACKGROUND_ROLE_MATRIX,
) {
  const readProviderFacts = jest.fn(async (ids: readonly string[]) =>
    new Map(ids.map(id => [id, facts])),
  );
  const eligibility = new BackgroundEligibilityService(
    {
      get: kind => ({
        kind,
        availability: () => agreement.hosts[0].availability,
        run: jest.fn(),
        shutdown: jest.fn(),
      }),
    },
    { readProviderFacts },
    { resolveInheritedTarget: async () => null },
    matrix,
  );
  return { eligibility, readProviderFacts };
}

const connected = {
  connection: agreement.connections[0],
  authenticated: true,
  stale: agreement.staleStates[0],
};

describe('assertBackgroundPinSaveable', () => {
  it.each([undefined, null, '', '  '])('allows a blank pin (%p) without probing', async value => {
    const { eligibility, readProviderFacts } = eligibilityWith(connected);
    await expect(assertBackgroundPinSaveable(eligibility, 'setup', value)).resolves.toBeUndefined();
    expect(readProviderFacts).not.toHaveBeenCalled();
  });

  it.each([
    [{ connection: agreement.connections[1] }, 'disconnected'],
    [{ authenticated: false }, 'signed-out'],
    [{ stale: agreement.staleStates[1] }, 'stale-credentials'],
  ] as const)('preserves the mapped refusal for %p', async (facts, cause) => {
    const { eligibility } = eligibilityWith({ ...connected, ...facts });
    await expect(
      assertBackgroundPinSaveable(eligibility, 'enhancement', agreement.providers.codex),
    ).rejects.toMatchObject({ cause, refusal: mapBackgroundAdmissionCause(cause) });
  });

  it('accepts optimistic Kimi auth and keeps role-specific decisions', async () => {
    const { eligibility } = eligibilityWith(connected, agreement.mixedRoleMatrix);
    const provider = agreement.providers.kimi;
    expect(await eligibility.decideRole('memory-curator', provider)).toMatchObject({
      saveable: true,
      disclosures: expect.arrayContaining(['checked-on-open']),
    });
    await expect(assertBackgroundPinSaveable(eligibility, 'memory-curator', provider)).resolves.toBeUndefined();
    await expect(assertBackgroundPinSaveable(eligibility, 'enhancement', provider)).rejects.toMatchObject({
      cause: 'approved-exception',
      blockingCell: 'enhancement',
      refusal: { router: { cause: 'role-exception' } },
    });
  });

  it('checks both Setup cells for saving and selection when tools-on alone can dispatch', async () => {
    const { eligibility } = eligibilityWith(connected, agreement.mixedSetupMatrix);
    const providerId = agreement.providers.kimi;
    const dispatch = decideBackgroundAdmission({
      providerId,
      role: 'setup-tools',
      cell: agreement.mixedSetupMatrix['setup-tools'][providerId],
      host: agreement.hosts[0],
      facts: { connection: connected.connection, stale: false, auth: agreement.authStates[1] },
      isSavedPin: false,
    });
    expect(dispatch.dispatchable).toBe(true);
    expect(await eligibility.decideCell('setup-tools', providerId)).toEqual(dispatch);
    expect(await eligibility.decideRole('setup', providerId)).toMatchObject({
      selectable: false,
      saveable: false,
      blockingCell: 'setup-tools-off',
    });
    await expect(assertBackgroundPinSaveable(eligibility, 'setup', providerId)).rejects.toMatchObject({
      cause: 'approved-exception',
      blockingCell: 'setup-tools-off',
      message: expect.stringContaining('setup-tools-off'),
    });
  });

  it('checks a legacy Kimi Code pin as supplied', async () => {
    const { eligibility, readProviderFacts } = eligibilityWith(connected);
    await expect(assertBackgroundPinSaveable(eligibility, 'memory-curator', 'kimi-code')).rejects.toMatchObject({
      cause: 'unsupported-on-host',
    });
    expect(readProviderFacts).toHaveBeenCalledWith(['kimi-code'], undefined, undefined);
  });

  it.each([agreement.providers.sdk, 'anthropic', 'z-ai'])('keeps SDK provider %s saveable before auth', async provider => {
    const { eligibility } = eligibilityWith({
      ...connected,
      connection: agreement.connections[1],
      authenticated: false,
    });
    await expect(assertBackgroundPinSaveable(eligibility, 'memory-curator', provider)).resolves.toBeUndefined();
  });

  it.each([
    ['anthropic', 'anthropic'],
    ['apiKey', 'anthropic'],
    ['claudeCli', 'claude-cli'],
    ['claude-cli', 'claude-cli'],
  ])('checks %s with the evidence for %s', async (pin, connection) => {
    const { eligibility, readProviderFacts } = eligibilityWith(connected);
    await expect(assertBackgroundPinSaveable(eligibility, 'setup', pin)).resolves.toBeUndefined();
    expect(readProviderFacts).toHaveBeenCalledWith([connection], undefined, undefined);
  });

  it('returns a fixed RPC error if the eligibility lookup throws', async () => {
    const eligibility = { decideRole: jest.fn().mockRejectedValue(new Error('upstream private response')) };
    await expect(
      assertBackgroundPinSaveable(eligibility, 'memory-curator', agreement.providers.codex),
    ).rejects.toMatchObject({
      message: 'Could not check background provider eligibility.',
      errorCode: 'MODEL_NOT_AVAILABLE',
    });
  });
});
