import { TestBed } from '@angular/core/testing';
import { ClaudeRpcService } from '@ptah-extension/core';
import { CanvasRunningCapService } from './canvas-running-cap.service';

describe('CanvasRunningCapService', () => {
  let call: jest.Mock;
  let service: CanvasRunningCapService;

  const stored = (value: unknown) =>
    call.mockResolvedValue({
      success: true,
      data: { success: true, value },
    });

  beforeEach(() => {
    call = jest.fn();
    TestBed.configureTestingModule({
      providers: [{ provide: ClaudeRpcService, useValue: { call } }],
    });
    service = TestBed.inject(CanvasRunningCapService);
  });

  it('starts at 15', () => {
    expect(service.limit()).toBe(15);
  });

  it('reads canvas.maxRunningSessions from the settings', async () => {
    stored(6);
    await service.refresh();
    expect(call).toHaveBeenCalledWith(
      'settings:get',
      { key: 'canvas.maxRunningSessions' },
      expect.objectContaining({ timeout: expect.any(Number) }),
    );
    expect(service.limit()).toBe(6);
  });

  it('keeps 0, which means no limit', async () => {
    stored(0);
    await service.refresh();
    expect(service.limit()).toBe(0);
  });

  it.each([-3, 99, 2.5, '8', null, undefined])(
    'falls back to 15 for the stored value %p',
    async (value) => {
      stored(5);
      await service.refresh();
      stored(value);
      await service.refresh();
      expect(service.limit()).toBe(15);
    },
  );

  it('keeps the current limit when the read fails', async () => {
    stored(7);
    await service.refresh();
    call.mockRejectedValue(new Error('offline'));
    await service.refresh();
    expect(service.limit()).toBe(7);
    call.mockResolvedValue({ success: false, error: 'x' });
    await service.refresh();
    expect(service.limit()).toBe(7);
  });
});
