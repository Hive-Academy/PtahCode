import { DOCUMENT } from '@angular/common';
import { TestBed } from '@angular/core/testing';
import { LAYOUT_BREAKPOINT_QUERIES } from './layout-breakpoints';
import { LayoutBreakpointService } from './layout-breakpoint.service';

interface FakeMql {
  media: string;
  matches: boolean;
  onchange: ((ev: MediaQueryListEvent) => void) | null;
  addEventListener: jest.Mock<void, [string, EventListenerOrEventListenerObject]>;
  removeEventListener: jest.Mock<
    void,
    [string, EventListenerOrEventListenerObject]
  >;
  addListener: jest.Mock;
  removeListener: jest.Mock;
  dispatchEvent: (ev: Event) => boolean;
  setMatches: (next: boolean) => void;
}

function createFakeMatchMedia(initial: Record<string, boolean>) {
  const lists = new Map<string, FakeMql>();

  const getOrCreate = (query: string): FakeMql => {
    const existing = lists.get(query);
    if (existing) return existing;

    const listeners = new Set<EventListenerOrEventListenerObject>();
    const mql: FakeMql = {
      media: query,
      matches: initial[query] ?? false,
      onchange: null,
      addEventListener: jest.fn(
        (type: string, cb: EventListenerOrEventListenerObject) => {
          if (type === 'change') listeners.add(cb);
        },
      ),
      removeEventListener: jest.fn(
        (type: string, cb: EventListenerOrEventListenerObject) => {
          if (type === 'change') listeners.delete(cb);
        },
      ),
      addListener: jest.fn(),
      removeListener: jest.fn(),
      dispatchEvent: () => true,
      setMatches: (next: boolean) => {
        mql.matches = next;
        const event = {
          matches: next,
          media: query,
        } as MediaQueryListEvent;
        for (const cb of [...listeners]) {
          if (typeof cb === 'function') cb(event);
          else cb.handleEvent(event);
        }
      },
    };
    lists.set(query, mql);
    return mql;
  };

  const matchMedia = jest.fn((query: string) =>
    getOrCreate(query),
  ) as unknown as jest.Mock<MediaQueryList, [string]>;

  return { matchMedia, lists };
}

describe('LayoutBreakpointService', () => {
  let originalMatchMediaDescriptor: PropertyDescriptor | undefined;
  let originalInnerWidthDescriptor: PropertyDescriptor | undefined;

  beforeEach(() => {
    originalMatchMediaDescriptor = Object.getOwnPropertyDescriptor(
      window,
      'matchMedia',
    );
    originalInnerWidthDescriptor = Object.getOwnPropertyDescriptor(
      window,
      'innerWidth',
    );
  });

  afterEach(() => {
    TestBed.resetTestingModule();
    if (originalMatchMediaDescriptor) {
      Object.defineProperty(window, 'matchMedia', originalMatchMediaDescriptor);
    } else {
      Reflect.deleteProperty(window, 'matchMedia');
    }
    if (originalInnerWidthDescriptor) {
      Object.defineProperty(window, 'innerWidth', originalInnerWidthDescriptor);
    } else {
      Reflect.deleteProperty(window, 'innerWidth');
    }
    jest.restoreAllMocks();
  });

  function setupService(initial: Record<string, boolean>) {
    const fake = createFakeMatchMedia(initial);
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      writable: true,
      value: fake.matchMedia,
    });
    const innerWidthGetter = jest.fn(() => 390);
    Object.defineProperty(window, 'innerWidth', {
      configurable: true,
      get: innerWidthGetter,
    });

    TestBed.configureTestingModule({});
    const service = TestBed.inject(LayoutBreakpointService);
    return { service, innerWidthGetter, ...fake };
  }

  it('reports compact initially when compact query matches', () => {
    const { service, matchMedia } = setupService({
      [LAYOUT_BREAKPOINT_QUERIES.compact]: true,
      [LAYOUT_BREAKPOINT_QUERIES.medium]: false,
      [LAYOUT_BREAKPOINT_QUERIES.expanded]: false,
    });

    expect(matchMedia).toHaveBeenCalledWith(LAYOUT_BREAKPOINT_QUERIES.compact);
    expect(matchMedia).toHaveBeenCalledWith(LAYOUT_BREAKPOINT_QUERIES.medium);
    expect(matchMedia).toHaveBeenCalledWith(LAYOUT_BREAKPOINT_QUERIES.expanded);
    expect(service.breakpoint()).toBe('compact');
    expect(service.isCompact()).toBe(true);
    expect(service.isMedium()).toBe(false);
    expect(service.isExpanded()).toBe(false);
    expect(service.isBelowExpanded()).toBe(true);
  });

  it('reports medium initially when medium query matches', () => {
    const { service } = setupService({
      [LAYOUT_BREAKPOINT_QUERIES.compact]: false,
      [LAYOUT_BREAKPOINT_QUERIES.medium]: true,
      [LAYOUT_BREAKPOINT_QUERIES.expanded]: false,
    });

    expect(service.breakpoint()).toBe('medium');
    expect(service.isCompact()).toBe(false);
    expect(service.isMedium()).toBe(true);
    expect(service.isExpanded()).toBe(false);
    expect(service.isBelowExpanded()).toBe(true);
  });

  it('reports expanded initially when expanded query matches', () => {
    const { service } = setupService({
      [LAYOUT_BREAKPOINT_QUERIES.compact]: false,
      [LAYOUT_BREAKPOINT_QUERIES.medium]: false,
      [LAYOUT_BREAKPOINT_QUERIES.expanded]: true,
    });

    expect(service.breakpoint()).toBe('expanded');
    expect(service.isCompact()).toBe(false);
    expect(service.isMedium()).toBe(false);
    expect(service.isExpanded()).toBe(true);
    expect(service.isBelowExpanded()).toBe(false);
  });

  it('updates signals when media query change events fire', () => {
    const { service, lists } = setupService({
      [LAYOUT_BREAKPOINT_QUERIES.compact]: false,
      [LAYOUT_BREAKPOINT_QUERIES.medium]: false,
      [LAYOUT_BREAKPOINT_QUERIES.expanded]: true,
    });

    expect(service.breakpoint()).toBe('expanded');

    lists.get(LAYOUT_BREAKPOINT_QUERIES.expanded)?.setMatches(false);
    lists.get(LAYOUT_BREAKPOINT_QUERIES.medium)?.setMatches(true);
    expect(service.breakpoint()).toBe('medium');
    expect(service.isMedium()).toBe(true);
    expect(service.isBelowExpanded()).toBe(true);

    lists.get(LAYOUT_BREAKPOINT_QUERIES.medium)?.setMatches(false);
    lists.get(LAYOUT_BREAKPOINT_QUERIES.compact)?.setMatches(true);
    expect(service.breakpoint()).toBe('compact');
    expect(service.isCompact()).toBe(true);
    expect(service.isBelowExpanded()).toBe(true);

    lists.get(LAYOUT_BREAKPOINT_QUERIES.compact)?.setMatches(false);
    lists.get(LAYOUT_BREAKPOINT_QUERIES.expanded)?.setMatches(true);
    expect(service.breakpoint()).toBe('expanded');
    expect(service.isExpanded()).toBe(true);
    expect(service.isBelowExpanded()).toBe(false);
  });

  it('removes all change listeners on destroy', () => {
    const { service, lists } = setupService({
      [LAYOUT_BREAKPOINT_QUERIES.compact]: true,
      [LAYOUT_BREAKPOINT_QUERIES.medium]: false,
      [LAYOUT_BREAKPOINT_QUERIES.expanded]: false,
    });

    const compactMql = lists.get(LAYOUT_BREAKPOINT_QUERIES.compact);
    const mediumMql = lists.get(LAYOUT_BREAKPOINT_QUERIES.medium);
    const expandedMql = lists.get(LAYOUT_BREAKPOINT_QUERIES.expanded);
    if (!compactMql || !mediumMql || !expandedMql) {
      throw new Error('Expected all breakpoint MediaQueryLists to be created');
    }

    expect(compactMql.addEventListener).toHaveBeenCalledTimes(1);
    expect(mediumMql.addEventListener).toHaveBeenCalledTimes(1);
    expect(expandedMql.addEventListener).toHaveBeenCalledTimes(1);

    const compactListener = compactMql.addEventListener.mock.calls[0][1];
    const mediumListener = mediumMql.addEventListener.mock.calls[0][1];
    const expandedListener = expandedMql.addEventListener.mock.calls[0][1];

    TestBed.resetTestingModule();

    expect(compactMql.removeEventListener).toHaveBeenCalledWith(
      'change',
      compactListener,
    );
    expect(mediumMql.removeEventListener).toHaveBeenCalledWith(
      'change',
      mediumListener,
    );
    expect(expandedMql.removeEventListener).toHaveBeenCalledWith(
      'change',
      expandedListener,
    );

    // Firing after destroy must not mutate the signal.
    compactMql.setMatches(false);
    expandedMql.setMatches(true);
    expect(service.breakpoint()).toBe('compact');
  });

  it('defaults to expanded when matchMedia is unavailable', () => {
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      writable: true,
      value: undefined,
    });

    TestBed.configureTestingModule({
      providers: [{ provide: DOCUMENT, useValue: document }],
    });
    const service = TestBed.inject(LayoutBreakpointService);

    expect(service.breakpoint()).toBe('expanded');
    expect(service.isCompact()).toBe(false);
    expect(service.isMedium()).toBe(false);
    expect(service.isExpanded()).toBe(true);
    expect(service.isBelowExpanded()).toBe(false);
  });

  it('never reads window.innerWidth', () => {
    const { innerWidthGetter, lists } = setupService({
      [LAYOUT_BREAKPOINT_QUERIES.compact]: true,
      [LAYOUT_BREAKPOINT_QUERIES.medium]: false,
      [LAYOUT_BREAKPOINT_QUERIES.expanded]: false,
    });

    lists.get(LAYOUT_BREAKPOINT_QUERIES.compact)?.setMatches(false);
    lists.get(LAYOUT_BREAKPOINT_QUERIES.expanded)?.setMatches(true);

    expect(innerWidthGetter).not.toHaveBeenCalled();
  });
});
