import { TestBed } from '@angular/core/testing';
import { DelegateFirstHintService } from './delegate-first-hint.service';

const KEY = 'ptah.voice.delegateFirstHint.dismissed';
type HintTab = Parameters<DelegateFirstHintService['offerFor']>[0];
const origin = { workspaceId: '/ws', createdAt: 1, version: 1 };

describe('DelegateFirstHintService', () => {
  const create = () => {
    TestBed.resetTestingModule();
    return TestBed.inject(DelegateFirstHintService);
  };

  beforeEach(() => localStorage.removeItem(KEY));
  afterEach(() => {
    jest.restoreAllMocks();
  });
  afterAll(() => localStorage.removeItem(KEY));

  it('offers the switch in an ordinary chat where Delegate first is off', () => {
    const service = create();
    expect(service.offerFor({}, 'anthropic')).toBe(true);
    expect(service.offerFor({ delegateFirst: false }, null)).toBe(true);
  });

  it('does not offer it when the switch is already on', () => {
    expect(create().offerFor({ delegateFirst: true }, 'anthropic')).toBe(false);
  });

  it('does not offer it for a provider without the switch', () => {
    expect(create().offerFor({}, 'ptah-cli')).toBe(false);
  });

  it.each([
    ['Command Center', { commandCenterOrigin: origin }],
    [
      'an agent chat',
      {
        agentOrigin: {
          parentTabId: 'p',
          parentSessionId: null,
          label: 'child',
          branch: 'b',
        },
      },
    ],
    ['a child session', { isChildSession: true }],
    ['a bot chat', { bot: { botId: 'b' } }],
  ])('does not offer it in %s', (_name, tab) => {
    expect(create().offerFor(tab as HintTab, 'anthropic')).toBe(false);
  });

  it('does not offer it without a tab', () => {
    expect(create().offerFor(null, 'anthropic')).toBe(false);
  });

  it('stays hidden after a dismissal, also after a restart', () => {
    const service = create();
    service.dismiss();
    expect(service.offerFor({}, 'anthropic')).toBe(false);
    expect(create().offerFor({}, 'anthropic')).toBe(false);
  });

  it('offers the hint and reports a blocked read without error details', () => {
    const warn = jest
      .spyOn(console, 'warn')
      .mockImplementation(() => undefined);
    jest.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    expect(create().offerFor({}, 'anthropic')).toBe(true);
    expect(warn).toHaveBeenCalledWith(
      '[DelegateFirstHintService] could not read dismissal',
    );
  });

  it('keeps the dismissal in memory and reports a blocked write', () => {
    const service = create();
    const warn = jest
      .spyOn(console, 'warn')
      .mockImplementation(() => undefined);
    jest.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    expect(() => service.dismiss()).not.toThrow();
    expect(service.offerFor({}, 'anthropic')).toBe(false);
    expect(warn).toHaveBeenCalledWith(
      '[DelegateFirstHintService] could not save dismissal',
    );
  });
});
