import { DOCUMENT } from '@angular/common';
import { TemplatePortal } from '@angular/cdk/portal';
import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { LAYOUT_BREAKPOINT_QUERIES } from './layout-breakpoints';
import { LayoutBreakpointService } from './layout-breakpoint.service';
import { NavigationDrawerService } from './navigation-drawer.service';

interface FakeMediaQueryList {
  matches: boolean;
  media: string;
  addEventListener: jest.Mock;
  removeEventListener: jest.Mock;
  dispatch: (matches: boolean) => void;
}

function createFakeMatchMedia(initialCompact: boolean) {
  const lists = new Map<string, FakeMediaQueryList>();

  const make = (query: string, matches: boolean): FakeMediaQueryList => {
    const set = new Set<() => void>();
    const mql: FakeMediaQueryList = {
      matches,
      media: query,
      addEventListener: jest.fn((_type: string, cb: () => void) => set.add(cb)),
      removeEventListener: jest.fn((_type: string, cb: () => void) =>
        set.delete(cb),
      ),
      dispatch: (next: boolean) => {
        mql.matches = next;
        for (const cb of set) cb();
      },
    };
    lists.set(query, mql);
    return mql;
  };

  make(LAYOUT_BREAKPOINT_QUERIES.compact, initialCompact);
  make(LAYOUT_BREAKPOINT_QUERIES.medium, false);
  make(LAYOUT_BREAKPOINT_QUERIES.expanded, !initialCompact);

  const matchMedia = jest.fn((query: string) => {
    return lists.get(query) ?? make(query, false);
  });

  return {
    matchMedia,
    setBreakpoint: (bp: 'compact' | 'medium' | 'expanded') => {
      lists.get(LAYOUT_BREAKPOINT_QUERIES.compact)?.dispatch(bp === 'compact');
      lists.get(LAYOUT_BREAKPOINT_QUERIES.medium)?.dispatch(bp === 'medium');
      lists
        .get(LAYOUT_BREAKPOINT_QUERIES.expanded)
        ?.dispatch(bp === 'expanded');
    },
    setCompact: (compact: boolean) => {
      lists.get(LAYOUT_BREAKPOINT_QUERIES.compact)?.dispatch(compact);
      lists.get(LAYOUT_BREAKPOINT_QUERIES.medium)?.dispatch(false);
      lists.get(LAYOUT_BREAKPOINT_QUERIES.expanded)?.dispatch(!compact);
    },
  };
}

@Component({
  standalone: true,
  template: '<div>Session list</div>',
})
class DummyPortalHostComponent {}

describe('NavigationDrawerService', () => {
  afterEach(() => {
    jest.restoreAllMocks();
    TestBed.resetTestingModule();
  });

  it('starts closed with no portal and opens/closes in memory', () => {
    TestBed.configureTestingModule({});
    const service = TestBed.inject(NavigationDrawerService);

    expect(service.isOpen()).toBe(false);
    expect(service.sessionListPortal()).toBeNull();

    service.open();
    expect(service.isOpen()).toBe(true);

    service.close();
    expect(service.isOpen()).toBe(false);
  });

  it('stores the opener element and returns focus to it on close', () => {
    TestBed.configureTestingModule({});
    const service = TestBed.inject(NavigationDrawerService);
    const doc = TestBed.inject(DOCUMENT);

    const opener = doc.createElement('button');
    opener.textContent = 'Menu';
    doc.body.appendChild(opener);
    const focusSpy = jest.spyOn(opener, 'focus');

    service.open(opener);
    expect(service.opener()).toBe(opener);
    expect(service.isOpen()).toBe(true);

    service.close();
    expect(service.isOpen()).toBe(false);
    expect(focusSpy).toHaveBeenCalledTimes(1);
    opener.remove();
  });

  it('does not return focus when restoreFocus is false', () => {
    TestBed.configureTestingModule({});
    const service = TestBed.inject(NavigationDrawerService);
    const doc = TestBed.inject(DOCUMENT);

    const opener = doc.createElement('button');
    doc.body.appendChild(opener);
    const focusSpy = jest.spyOn(opener, 'focus');

    service.open(opener);
    service.close({ restoreFocus: false });

    expect(service.isOpen()).toBe(false);
    expect(focusSpy).not.toHaveBeenCalled();
    opener.remove();
  });

  it('registers and clears the session list portal safely', () => {
    TestBed.configureTestingModule({
      imports: [DummyPortalHostComponent],
    });
    const service = TestBed.inject(NavigationDrawerService);
    const portalA = { id: 'a' } as unknown as TemplatePortal<unknown>;
    const portalB = { id: 'b' } as unknown as TemplatePortal<unknown>;

    service.registerSessionListPortal(portalA);
    expect(service.sessionListPortal()).toBe(portalA);

    // Clearing a stale portal does not remove a newer registration.
    service.registerSessionListPortal(portalB);
    service.clearSessionListPortal(portalA);
    expect(service.sessionListPortal()).toBe(portalB);

    service.clearSessionListPortal(portalB);
    expect(service.sessionListPortal()).toBeNull();
  });

  it('closes automatically when viewport grows back to expanded', () => {
    const fake = createFakeMatchMedia(true);
    const win = window as unknown as { matchMedia?: typeof window.matchMedia };
    const prev = win.matchMedia;
    win.matchMedia = fake.matchMedia as unknown as typeof window.matchMedia;

    try {
      TestBed.configureTestingModule({
        providers: [LayoutBreakpointService, NavigationDrawerService],
      });
      const breakpoints = TestBed.inject(LayoutBreakpointService);
      const service = TestBed.inject(NavigationDrawerService);

      expect(breakpoints.isCompact()).toBe(true);
      service.open();
      expect(service.isOpen()).toBe(true);

      fake.setCompact(false);
      TestBed.flushEffects();

      expect(breakpoints.isExpanded()).toBe(true);
      expect(service.isOpen()).toBe(false);
    } finally {
      win.matchMedia = prev;
    }
  });

  it('closes automatically without restoring focus when leaving compact for medium', () => {
    const fake = createFakeMatchMedia(true);
    const win = window as unknown as { matchMedia?: typeof window.matchMedia };
    const prev = win.matchMedia;
    win.matchMedia = fake.matchMedia as unknown as typeof window.matchMedia;

    try {
      TestBed.configureTestingModule({
        providers: [LayoutBreakpointService, NavigationDrawerService],
      });
      const breakpoints = TestBed.inject(LayoutBreakpointService);
      const service = TestBed.inject(NavigationDrawerService);
      const doc = TestBed.inject(DOCUMENT);

      const opener = doc.createElement('button');
      doc.body.appendChild(opener);
      const focusSpy = jest.spyOn(opener, 'focus');

      expect(breakpoints.isCompact()).toBe(true);
      service.open(opener);
      expect(service.isOpen()).toBe(true);

      fake.setBreakpoint('medium');
      TestBed.flushEffects();

      expect(breakpoints.isMedium()).toBe(true);
      expect(service.isOpen()).toBe(false);
      expect(focusSpy).not.toHaveBeenCalled();
      opener.remove();
    } finally {
      win.matchMedia = prev;
    }
  });

  it('closes automatically without restoring focus when leaving medium for expanded or compact', () => {
    const fake = createFakeMatchMedia(false);
    fake.setBreakpoint('medium');
    const win = window as unknown as { matchMedia?: typeof window.matchMedia };
    const prev = win.matchMedia;
    win.matchMedia = fake.matchMedia as unknown as typeof window.matchMedia;

    try {
      TestBed.configureTestingModule({
        providers: [LayoutBreakpointService, NavigationDrawerService],
      });
      const breakpoints = TestBed.inject(LayoutBreakpointService);
      const service = TestBed.inject(NavigationDrawerService);
      const doc = TestBed.inject(DOCUMENT);

      const opener = doc.createElement('button');
      doc.body.appendChild(opener);
      const focusSpy = jest.spyOn(opener, 'focus');

      expect(breakpoints.isMedium()).toBe(true);
      service.open(opener);
      expect(service.isOpen()).toBe(true);

      fake.setBreakpoint('expanded');
      TestBed.flushEffects();

      expect(breakpoints.isExpanded()).toBe(true);
      expect(service.isOpen()).toBe(false);
      expect(focusSpy).not.toHaveBeenCalled();

      fake.setBreakpoint('medium');
      TestBed.flushEffects();
      service.open(opener);
      expect(service.isOpen()).toBe(true);

      fake.setBreakpoint('compact');
      TestBed.flushEffects();

      expect(breakpoints.isCompact()).toBe(true);
      expect(service.isOpen()).toBe(false);
      expect(focusSpy).not.toHaveBeenCalled();
      opener.remove();
    } finally {
      win.matchMedia = prev;
    }
  });
});
