import { TestBed } from '@angular/core/testing';
import { VIEW_DEPTH_STORAGE_KEY, ViewDepthService } from './view-depth.service';

describe('ViewDepthService', () => {
  beforeEach(() => {
    localStorage.clear();
    TestBed.resetTestingModule();
  });
  afterEach(() => jest.restoreAllMocks());

  it('starts in Simple', () => {
    expect(TestBed.inject(ViewDepthService).depth()).toBe('simple');
  });

  it('remembers the choice under the agreed key', () => {
    TestBed.inject(ViewDepthService).set('technical');
    expect(localStorage.getItem(VIEW_DEPTH_STORAGE_KEY)).toBe('technical');
    expect(VIEW_DEPTH_STORAGE_KEY).toBe('ptah.projectView.v1');
    TestBed.resetTestingModule();
    expect(TestBed.inject(ViewDepthService).depth()).toBe('technical');
  });

  it('ignores a stored value it does not know', () => {
    localStorage.setItem(VIEW_DEPTH_STORAGE_KEY, 'expert');
    expect(TestBed.inject(ViewDepthService).depth()).toBe('simple');
  });

  it('works when storage is blocked', () => {
    jest.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    jest.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    const service = TestBed.inject(ViewDepthService);
    expect(service.depth()).toBe('simple');
    service.set('technical');
    expect(service.depth()).toBe('technical');
  });
});
