import { TestBed } from '@angular/core/testing';
import { LoggingService } from '@ptah-extension/core';
import {
  INSPECTOR_LIMIT_VIEW_STORAGE_KEY as key,
  InspectorLimitViewStore,
} from './inspector-limit-view.store';

describe('InspectorLimitViewStore', () => {
  const warn = jest.fn();

  beforeEach(() => {
    localStorage.removeItem(key);
    warn.mockClear();
    TestBed.configureTestingModule({
      providers: [{ provide: LoggingService, useValue: { warn } }],
    });
  });

  afterEach(() => {
    jest.restoreAllMocks();
    localStorage.removeItem(key);
    TestBed.resetTestingModule();
  });

  it('defaults to dials', () => {
    expect(TestBed.inject(InspectorLimitViewStore).view()).toBe('dials');
  });

  it('restores bars', () => {
    localStorage.setItem(key, 'bars');
    expect(TestBed.inject(InspectorLimitViewStore).view()).toBe('bars');
  });

  it.each(['', ' bars ', 'BARS', 'unknown'])('falls back to dials for "%s"', raw => {
    localStorage.setItem(key, raw);
    expect(TestBed.inject(InspectorLimitViewStore).view()).toBe('dials');
  });

  it('persists both choices', () => {
    const store = TestBed.inject(InspectorLimitViewStore);
    store.setView('bars');
    expect(localStorage.getItem(key)).toBe('bars');
    store.setView('dials');
    expect(localStorage.getItem(key)).toBe('dials');
  });

  it('follows local changes from another document without echoing them', () => {
    const store = TestBed.inject(InspectorLimitViewStore);
    const change = (newValue: string | null, storageArea = localStorage, name = key) =>
      window.dispatchEvent(new StorageEvent('storage', { key: name, newValue, storageArea }));
    change('bars', sessionStorage);
    change('bars', localStorage, 'other');
    expect(store.view()).toBe('dials');
    change('bars');
    expect(store.view()).toBe('bars');
    expect(localStorage.getItem(key)).toBeNull();
    change(null);
    expect(store.view()).toBe('dials');
    TestBed.resetTestingModule();
    change('bars');
    expect(store.view()).toBe('dials');
  });

  it('returns to dials when another document clears the local storage', () => {
    localStorage.setItem(key, 'bars');
    const store = TestBed.inject(InspectorLimitViewStore);
    const clear = (storageArea: Storage) =>
      window.dispatchEvent(new StorageEvent('storage', { key: null, newValue: null, storageArea }));
    clear(sessionStorage);
    expect(store.view()).toBe('bars');
    clear(localStorage);
    expect(store.view()).toBe('dials');
  });

  it('keeps the choice in memory and warns once per storage failure kind', () => {
    const error = new Error('Storage disabled');
    const fail = (): never => {
      throw error;
    };
    jest.spyOn(Storage.prototype, 'getItem').mockImplementation(fail);
    jest.spyOn(Storage.prototype, 'setItem').mockImplementation(fail);
    const store = TestBed.inject(InspectorLimitViewStore);
    expect(store.view()).toBe('dials');
    store.setView('bars');
    store.setView('dials');
    store.setView('bars');
    expect(store.view()).toBe('bars');
    expect(warn).toHaveBeenCalledTimes(2);
    expect(warn).toHaveBeenCalledWith('InspectorLimitView', expect.stringContaining('read failed'), error);
    expect(warn).toHaveBeenCalledWith('InspectorLimitView', expect.stringContaining('write failed'), error);
  });
});
