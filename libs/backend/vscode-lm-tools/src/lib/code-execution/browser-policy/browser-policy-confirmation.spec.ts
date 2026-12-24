import {
  BROWSER_CONFIRMED_POLICY_SECRET_KEY,
  BrowserPolicyConfirmationStore,
} from './browser-policy-confirmation';
import {
  DEFAULT_BROWSER_POLICY,
  readBrowserPolicy,
} from './browser-policy-settings';

type Protection = 'protected' | 'plaintext' | 'unknown' | 'missing';

function setup(value?: string, protection: Protection = 'protected') {
  const secrets = {
    get: jest.fn(async (): Promise<string | undefined> => value),
    getValueProtection: jest.fn((): Protection => protection),
    storeProtected: jest.fn(
      async (_key: string, next: string): Promise<void> => {
        value = next;
      },
    ),
  };
  return { secrets, store: new BrowserPolicyConfirmationStore(secrets) };
}

const stored = (policy: unknown, version = 1) =>
  JSON.stringify({ version, policy });

describe('BrowserPolicyConfirmationStore', () => {
  it('round-trips a policy through protected storage', async () => {
    const { policy } = readBrowserPolicy(
      (key) =>
        ({
          'browser.realProfile.enabled': true,
          'browser.profiles': ['constructor'],
          'browser.profile.constructor.readOrigins': ['https://a.com'],
          'browser.access.main.profile': 'constructor',
        })[key],
    );
    const { secrets, store } = setup();
    await store.save(policy);
    expect(secrets.storeProtected).toHaveBeenCalledWith(
      BROWSER_CONFIRMED_POLICY_SECRET_KEY,
      expect.any(String),
    );
    await expect(store.load()).resolves.toEqual(policy);
  });

  it.each<[string, string | undefined]>([
    ['missing', undefined],
    ['empty', ''],
    ['not JSON', '{'],
    ['null', 'null'],
    ['another version', stored(DEFAULT_BROWSER_POLICY, 2)],
    ['wrong type', stored({ ...DEFAULT_BROWSER_POLICY, enabled: 'true' })],
    ['missing field', stored({ enabled: true })],
    ['extra field', stored({ ...DEFAULT_BROWSER_POLICY, extra: 1 })],
    ['bad id', stored({ ...DEFAULT_BROWSER_POLICY, profiles: ['../x'] })],
  ])('returns undefined for a value that is %s', async (_name, value) => {
    await expect(setup(value).store.load()).resolves.toBeUndefined();
  });

  it('never takes a __proto__ key from the stored value', async () => {
    const value = stored(DEFAULT_BROWSER_POLICY).replace(
      '"profile":{}',
      '"profile":{"__proto__":{"readOrigins":["https://a.com"]}}',
    );
    const policy = await setup(value).store.load();
    expect(policy?.profile).toEqual({});
    expect(policy?.profile['readOrigins']).toBeUndefined();
  });

  it.each<Protection>(['plaintext', 'unknown', 'missing'])(
    'does not read a value with protection %s',
    async (protection) => {
      const { secrets, store } = setup(
        stored(DEFAULT_BROWSER_POLICY),
        protection,
      );
      await expect(store.load()).resolves.toBeUndefined();
      expect(secrets.get).not.toHaveBeenCalled();
    },
  );

  it('returns undefined when the protection is not reported or a read fails', async () => {
    const { secrets, store } = setup(stored(DEFAULT_BROWSER_POLICY));
    await expect(
      new BrowserPolicyConfirmationStore({ get: secrets.get }).load(),
    ).resolves.toBeUndefined();
    secrets.get.mockRejectedValue(new Error('locked'));
    await expect(store.load()).resolves.toBeUndefined();
  });

  it('refuses to save without protected storage', async () => {
    const { secrets, store } = setup();
    secrets.storeProtected.mockRejectedValue(new Error('no backend'));
    await expect(store.save(DEFAULT_BROWSER_POLICY)).rejects.toThrow(
      /OS keyring/,
    );
    await expect(
      new BrowserPolicyConfirmationStore({ get: secrets.get }).save(
        DEFAULT_BROWSER_POLICY,
      ),
    ).rejects.toThrow(/OS keyring/);
  });
});
