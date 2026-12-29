import { TestBed } from '@angular/core/testing';
import { PromptDeliveryStore } from './prompt-delivery.store';

const KEY = 'ptah.undeliveredPrompts.v1';

describe('PromptDeliveryStore', () => {
  const reload = (): PromptDeliveryStore => {
    TestBed.resetTestingModule();
    return TestBed.inject(PromptDeliveryStore);
  };

  beforeEach(() => localStorage.clear());
  afterEach(() => jest.restoreAllMocks());

  it('counts a message it does not know as delivered', () => {
    expect(reload().isDelivered('history')).toBe(true);
  });

  it('is undelivered from the send until the backend accepts', () => {
    const store = reload();
    store.markSending('m1');
    expect(store.isDelivered('m1')).toBe(false);
    store.markAccepted('m1');
    expect(store.isDelivered('m1')).toBe(true);
    expect(localStorage.getItem(KEY)).toBeNull();
  });

  it('keeps a failed send undelivered after a reload', () => {
    reload().markSending('m1');
    expect(reload().isDelivered('m1')).toBe(false);
  });

  it('keeps what another window saved', () => {
    const store = reload();
    localStorage.setItem(KEY, JSON.stringify(['other']));
    store.markSending('m1');
    store.markAccepted('m1');
    expect(JSON.parse(localStorage.getItem(KEY) ?? '')).toEqual(['other']);
  });

  it('drops the oldest ids above the limit', () => {
    const store = reload();
    for (let i = 0; i <= 200; i++) store.markSending(`m${i}`);
    expect(store.isDelivered('m0')).toBe(true);
    expect(store.isDelivered('m1')).toBe(false);
    expect(JSON.parse(localStorage.getItem(KEY) ?? '')).toHaveLength(200);
  });

  it('works in memory and logs when storage is unusable', () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation();
    localStorage.setItem(KEY, '{broken');
    const store = reload();
    jest.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('full');
    });
    store.markSending('m1');
    expect(store.isDelivered('m1')).toBe(false);
    expect(warn).toHaveBeenCalled();
  });
});
