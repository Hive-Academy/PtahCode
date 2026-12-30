import 'reflect-metadata';
import { BotDraftDesktopControlAdapter } from './bot-draft-desktop-control.adapter';

describe('BotDraftDesktopControlAdapter', () => {
  it('returns false only when ptah.desktopControl.enabled is strictly boolean false', async () => {
    const adapter = new BotDraftDesktopControlAdapter({
      getConfiguration: <T>() => false as T,
    });
    await expect(adapter.isAgentDesktopControlActive()).resolves.toBe(false);
  });

  it('fails closed (returns true) for true, non-boolean values like "yes", and throws', async () => {
    const whenTrue = new BotDraftDesktopControlAdapter({
      getConfiguration: <T>() => true as T,
    });
    await expect(whenTrue.isAgentDesktopControlActive()).resolves.toBe(true);

    const whenString = new BotDraftDesktopControlAdapter({
      getConfiguration: <T>() => 'yes' as unknown as T,
    });
    await expect(whenString.isAgentDesktopControlActive()).resolves.toBe(true);

    const whenThrows = new BotDraftDesktopControlAdapter({
      getConfiguration: () => {
        throw new Error('config unavailable');
      },
    });
    await expect(whenThrows.isAgentDesktopControlActive()).resolves.toBe(true);
  });
});
