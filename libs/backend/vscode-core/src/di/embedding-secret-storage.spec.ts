import 'reflect-metadata';
import { container } from 'tsyringe';
import { PLATFORM_TOKENS } from '@ptah-extension/platform-core';
import { AuthSecretsService } from '../services/auth-secrets.service';
import { registerExtensionContextShim } from './register-storage-shims';
import { TOKENS } from './tokens';

const logger = { info: jest.fn(), error: jest.fn() } as never;
function setup(backend?: string) {
  const storage = {
    store: jest.fn(),
    storeProtected: jest.fn(),
    getStorageBackend: backend ? () => backend : undefined,
  };
  const child = container.createChildContainer();
  child.registerInstance(PLATFORM_TOKENS.SECRET_STORAGE, storage);
  child.registerInstance(PLATFORM_TOKENS.STATE_STORAGE, {});
  registerExtensionContextShim(child, logger, {
    appPath: '',
    userDataPath: '',
  });
  return {
    storage,
    auth: new AuthSecretsService(
      child.resolve(TOKENS.EXTENSION_CONTEXT),
      logger,
      {} as never,
    ),
  };
}
it.each(['unavailable', 'basic_text', 'unknown', undefined])(
  'rejects %s for embedding keys without changing auth writes',
  async (backend) => {
    const { storage, auth } = setup(backend);
    expect(await auth.setProtectedProviderKey('embedding.jina', 'secret')).toBe(
      false,
    );
    expect(storage.storeProtected).not.toHaveBeenCalled();
    expect(storage.store).not.toHaveBeenCalled();
    await auth.setProviderKey('legacy', 'legacy-key');
    expect(storage.store).toHaveBeenCalledWith(
      'ptah.auth.provider.legacy',
      'legacy-key',
    );
  },
);
it('uses the protected writer without falling back after an encryption failure', async () => {
  const { storage, auth } = setup('protected');
  expect(await auth.setProtectedProviderKey('embedding.jina', 'key')).toBe(
    true,
  );
  expect(storage.storeProtected).toHaveBeenCalledWith(
    'ptah.auth.provider.embedding.jina',
    'key',
  );
  storage.storeProtected.mockRejectedValueOnce(new Error('unavailable'));
  await expect(
    auth.setProtectedProviderKey('embedding.jina', 'next'),
  ).rejects.toThrow();
  expect(storage.store).not.toHaveBeenCalled();
});
it('preserves native extension SecretStorage writes', async () => {
  const store = jest.fn();
  const auth = new AuthSecretsService(
    { extension: {}, secrets: { store } } as never,
    logger,
    {} as never,
  );
  expect(await auth.setProtectedProviderKey('embedding.jina', 'key')).toBe(
    true,
  );
  expect(store).toHaveBeenCalledWith(
    'ptah.auth.provider.embedding.jina',
    'key',
  );
});
