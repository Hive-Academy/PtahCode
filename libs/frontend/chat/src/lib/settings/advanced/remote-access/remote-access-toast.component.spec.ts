import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { REMOTE_ACCESS_TOAST_MS, RemoteAccessToastComponent } from './remote-access-toast.component';
import { RemoteAccessStore, type RemoteAccessToast } from './remote-access.store';

describe('RemoteAccessToastComponent (U5)', () => {
  const toast = signal<RemoteAccessToast | null>(null);
  const dismissToast = jest.fn((id: number) => {
    if (toast()?.id === id) toast.set(null);
  });

  beforeEach(() => {
    jest.useFakeTimers();
    toast.set(null);
    dismissToast.mockClear();
    TestBed.configureTestingModule({
      imports: [RemoteAccessToastComponent],
      providers: [{ provide: RemoteAccessStore, useValue: { toast, dismissToast } }],
    });
  });

  afterEach(() => {
    jest.useRealTimers();
    TestBed.resetTestingModule();
  });

  it('shows the text-only toast inside a polite live region, then clears it after 5 s', () => {
    const fixture = TestBed.createComponent(RemoteAccessToastComponent);
    fixture.detectChanges();
    const element = fixture.nativeElement as HTMLElement;
    const region = element.querySelector('[data-testid="remote-access-toast-region"]');
    expect(region?.getAttribute('role')).toBe('status');
    expect(element.querySelector('[data-testid="remote-access-toast"]')).toBeNull();

    toast.set({ id: 1, message: 'New device paired: My phone' });
    fixture.detectChanges();
    const card = element.querySelector('[data-testid="remote-access-toast"]');
    expect(card?.textContent?.trim()).toBe('New device paired: My phone');
    expect(card?.querySelector('button')).toBeNull();

    jest.advanceTimersByTime(REMOTE_ACCESS_TOAST_MS - 1);
    expect(dismissToast).not.toHaveBeenCalled();
    jest.advanceTimersByTime(1);
    expect(dismissToast).toHaveBeenCalledWith(1);
    fixture.detectChanges();
    expect(element.querySelector('[data-testid="remote-access-toast"]')).toBeNull();
    fixture.destroy();
  });

  it('releases the timer when the component is destroyed', () => {
    const fixture = TestBed.createComponent(RemoteAccessToastComponent);
    toast.set({ id: 2, message: 'New device paired' });
    fixture.detectChanges();
    fixture.destroy();
    jest.advanceTimersByTime(REMOTE_ACCESS_TOAST_MS);
    expect(dismissToast).not.toHaveBeenCalled();
  });
});
