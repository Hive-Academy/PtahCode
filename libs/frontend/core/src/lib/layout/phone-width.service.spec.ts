import { DOCUMENT } from '@angular/common';
import { TestBed } from '@angular/core/testing';
import { PHONE_WIDTH_QUERY } from './layout-breakpoints';
import { PhoneWidthService } from './phone-width.service';

function withMatchMedia(matches: boolean): {
  doc: Document;
  change: (next: boolean) => void;
  removeEventListener: jest.Mock;
} {
  const listeners = new Set<(event: MediaQueryListEvent) => void>();
  const removeEventListener = jest.fn(
    (_type: string, cb: (event: MediaQueryListEvent) => void) =>
      listeners.delete(cb),
  );
  const mql = {
    matches,
    addEventListener: (
      _type: string,
      cb: (event: MediaQueryListEvent) => void,
    ) => listeners.add(cb),
    removeEventListener,
  };
  const matchMedia = jest.fn(() => mql);
  const doc = {
    defaultView: { matchMedia },
  } as unknown as Document;
  return {
    doc,
    removeEventListener,
    change: (next) => {
      mql.matches = next;
      for (const cb of listeners) cb({ matches: next } as MediaQueryListEvent);
    },
  };
}

describe('PhoneWidthService', () => {
  it('follows the 480 px media query and stops listening on destroy', () => {
    const media = withMatchMedia(true);
    TestBed.configureTestingModule({
      providers: [{ provide: DOCUMENT, useValue: media.doc }],
    });
    const service = TestBed.inject(PhoneWidthService);
    expect(service.isPhone()).toBe(true);
    expect(
      (media.doc.defaultView?.matchMedia as jest.Mock).mock.calls[0][0],
    ).toBe(PHONE_WIDTH_QUERY);

    media.change(false);
    expect(service.isPhone()).toBe(false);

    TestBed.resetTestingModule();
    expect(media.removeEventListener).toHaveBeenCalled();
  });

  it('reads false without matchMedia', () => {
    TestBed.configureTestingModule({
      providers: [
        {
          provide: DOCUMENT,
          useValue: { defaultView: null } as unknown as Document,
        },
      ],
    });
    expect(TestBed.inject(PhoneWidthService).isPhone()).toBe(false);
  });
});
