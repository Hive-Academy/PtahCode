import { CdkTrapFocus, InteractivityChecker } from '@angular/cdk/a11y';
import { By } from '@angular/platform-browser';
import { Component, signal, ChangeDetectionStrategy } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { Placement } from '@floating-ui/dom';
import * as FloatingDom from '@floating-ui/dom';
import {
  DROPDOWN_POSITION_TIMEOUT_MS,
  NativeDropdownComponent,
} from './native-dropdown.component';

jest.mock('@floating-ui/dom', () => {
  const actual = jest.requireActual('@floating-ui/dom');
  return {
    ...actual,
    computePosition: jest.fn().mockResolvedValue({ x: 0, y: 0 }),
    autoUpdate: jest.fn().mockReturnValue(() => undefined),
  };
});

@Component({
  standalone: true,
  imports: [NativeDropdownComponent],
  changeDetection: ChangeDetectionStrategy.Eager,
  template: `
    <ptah-native-dropdown
      [isOpen]="isOpen()"
      [placement]="placement()"
      [panelRole]="panelRole()"
      [offset]="offsetValue()"
      [hasBackdrop]="hasBackdrop()"
      [backdropClass]="backdropClass()"
      [closeOnBackdropClick]="closeOnBackdropClick()"
      (opened)="onOpened()"
      (closed)="onClosed()"
      (backdropClicked)="onBackdropClicked()"
    >
      <button trigger id="trigger-btn" (keydown.enter)="isOpen.set(true)">
        Toggle
      </button>
      <div content class="menu-panel">
        <button class="menu-item">Item 1</button>
        <button class="last-item">Item 2</button>
      </div>
    </ptah-native-dropdown>
  `,
})
class HostComponent {
  isOpen = signal(false);
  panelRole = signal<'listbox' | null>('listbox');
  placement = signal<Placement>('bottom-start');
  offsetValue = signal(8);
  hasBackdrop = signal(true);
  backdropClass = signal<'transparent' | 'dark'>('transparent');
  closeOnBackdropClick = signal(true);

  openedCount = 0;
  closedCount = 0;
  backdropClickedCount = 0;

  onOpened(): void {
    this.openedCount++;
  }
  onClosed(): void {
    this.closedCount++;
  }
  onBackdropClicked(): void {
    this.backdropClickedCount++;
  }
}

describe('NativeDropdownComponent', () => {
  let fixture: ComponentFixture<HostComponent>;
  let host: HostComponent;
  const mockedCompute = FloatingDom.computePosition as unknown as jest.Mock;

  beforeEach(async () => {
    mockedCompute.mockClear();
    await TestBed.configureTestingModule({
      imports: [HostComponent],
    }).compileComponents();

    fixture = TestBed.createComponent(HostComponent);
    host = fixture.componentInstance;
    fixture.detectChanges();
  });

  const flushMicrotasks = () =>
    new Promise((r) => queueMicrotask(() => r(null)));

  /** The open microtask plus the bounded positioning race's promise hops. */
  const flushAll = async () => {
    await flushMicrotasks();
    for (let i = 0; i < 10; i++) await Promise.resolve();
  };

  const panel = () =>
    (fixture.nativeElement as HTMLElement).querySelector(
      '.dropdown-panel',
    ) as HTMLElement;

  const originalViewport = {
    width: window.innerWidth,
    height: window.innerHeight,
  };
  afterEach(() => {
    Object.defineProperty(window, 'innerWidth', {
      configurable: true,
      value: originalViewport.width,
    });
    Object.defineProperty(window, 'innerHeight', {
      configurable: true,
      value: originalViewport.height,
    });
  });
  function viewport(width: number, height: number): void {
    Object.defineProperty(window, 'innerWidth', {
      configurable: true,
      value: width,
    });
    Object.defineProperty(window, 'innerHeight', {
      configurable: true,
      value: height,
    });
  }

  it.each([
    [844, 390, true],
    [390, 844, true],
    [1024, 390, false],
  ])(
    'allows vertical viewport shifting only at compact %sx%s',
    async (width, height, compact) => {
      viewport(width, height);
      host.isOpen.set(true);
      fixture.detectChanges();
      await flushAll();
      const options = mockedCompute.mock.calls.at(-1)![2];
      const shift = options.middleware.find(
        (item: { name: string }) => item.name === 'shift',
      );
      expect(shift.options.crossAxis ?? false).toBe(compact);
    },
  );

  it('positions a 320px panel wholly inside 844x390 around a centered trigger', async () => {
    viewport(844, 390);
    host.isOpen.set(true);
    fixture.detectChanges();
    await flushAll();
    const config = mockedCompute.mock.calls.at(-1)![2];
    const actual = jest.requireActual<typeof FloatingDom>('@floating-ui/dom');
    const result = await actual.computePosition(
      document.createElement('button'),
      panel(),
      {
        ...config,
        platform: {
          getElementRects: async () => ({
            reference: { x: 200, y: 180, width: 100, height: 30 },
            floating: { x: 0, y: 0, width: 320, height: 320 },
          }),
          getClippingRect: async () => ({
            x: 0,
            y: 0,
            width: 844,
            height: 390,
          }),
          getDimensions: async () => ({ width: 320, height: 320 }),
          isElement: () => true,
        },
      },
    );
    expect(result.x).toBeGreaterThanOrEqual(8);
    expect(result.x + 320).toBeLessThanOrEqual(836);
    expect(result.y).toBeGreaterThanOrEqual(8);
    expect(result.y + 320).toBeLessThanOrEqual(382);
  });

  it('moves keyboard focus into compact dialogs and traps both Tab boundaries', async () => {
    viewport(844, 390);
    host.panelRole.set(null);
    // jsdom has no layout: expose focusable buttons to CDK's visibility check.
    jest
      .spyOn(TestBed.inject(InteractivityChecker), 'isFocusable')
      .mockImplementation((el) => el.tagName === 'BUTTON');
    jest
      .spyOn(TestBed.inject(InteractivityChecker), 'isTabbable')
      .mockImplementation((el) => el.tagName === 'BUTTON');
    const trigger = fixture.nativeElement.querySelector(
      '#trigger-btn',
    ) as HTMLButtonElement;
    trigger.focus();
    trigger.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }),
    );
    fixture.detectChanges();
    await flushAll();
    expect(document.activeElement).toBe(panel());
    const trap = fixture.debugElement
      .query(By.directive(CdkTrapFocus))
      .injector.get(CdkTrapFocus);
    expect(trap.enabled).toBe(true);
    const first = panel().querySelector<HTMLButtonElement>('.menu-item')!;
    const last = panel().querySelector<HTMLButtonElement>('.last-item')!;
    const anchors = fixture.nativeElement.querySelectorAll(
      '.cdk-focus-trap-anchor',
    ) as NodeListOf<HTMLElement>;
    first.focus();
    first.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: 'Tab',
        shiftKey: true,
        bubbles: true,
      }),
    );
    // Simulate the browser's Tab default into the adjacent CDK sentinel (jsdom does not tab).
    anchors[0].focus();
    expect(document.activeElement).toBe(last);
    last.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }),
    );
    anchors[1].focus();
    expect(document.activeElement).toBe(first);
    first.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: 'Escape',
        bubbles: true,
        cancelable: true,
      }),
    );
    expect(document.activeElement).toBe(trigger);
    expect(host.closedCount).toBe(1);
  });

  it.each([
    [844, 390, 'listbox'],
    [1024, 390, null],
  ] as const)(
    'leaves trigger-managed listboxes and desktop focus unchanged at %sx%s (%s)',
    async (width, height, role) => {
      viewport(width, height);
      host.panelRole.set(role);
      const trigger = fixture.nativeElement.querySelector(
        '#trigger-btn',
      ) as HTMLButtonElement;
      trigger.focus();
      trigger.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }),
      );
      fixture.detectChanges();
      await flushAll();
      expect(document.activeElement).toBe(trigger);
      expect(
        fixture.debugElement
          .query(By.directive(CdkTrapFocus))
          .injector.get(CdkTrapFocus).enabled,
      ).toBe(false);
    },
  );

  it('preserves desktop Escape handling and does not force focus on backdrop dismissal', async () => {
    viewport(1024, 390);
    host.panelRole.set(null);
    host.isOpen.set(true);
    fixture.detectChanges();
    await flushAll();
    const item = panel().querySelector<HTMLButtonElement>('.menu-item')!;
    item.focus();
    const escape = new KeyboardEvent('keydown', {
      key: 'Escape',
      bubbles: true,
      cancelable: true,
    });
    item.dispatchEvent(escape);
    expect(escape.defaultPrevented).toBe(false);
    expect(host.closedCount).toBe(0);
    (
      fixture.nativeElement.querySelector(
        '[role="presentation"]',
      ) as HTMLElement
    ).click();
    expect(host.closedCount).toBe(1);
    expect(document.activeElement).toBe(item);
  });

  it('should create', () => {
    expect(host).toBeTruthy();
  });

  it('should always render the trigger content', () => {
    const compiled = fixture.nativeElement as HTMLElement;
    expect(compiled.querySelector('#trigger-btn')).toBeTruthy();
  });

  it('should NOT render panel or backdrop when isOpen is false', () => {
    const compiled = fixture.nativeElement as HTMLElement;
    expect(compiled.querySelector('.menu-panel')).toBeFalsy();
    expect(compiled.querySelector('[role="presentation"]')).toBeFalsy();
  });

  it('should render panel and backdrop when isOpen is true', () => {
    host.isOpen.set(true);
    fixture.detectChanges();

    const compiled = fixture.nativeElement as HTMLElement;
    expect(compiled.querySelector('.dropdown-panel')).toBeTruthy();
    expect(compiled.querySelector('[role="presentation"]')).toBeTruthy();
    expect(compiled.querySelector('.menu-panel')).toBeTruthy();
  });

  it('returns compact focus to the trigger on Escape', async () => {
    viewport(390, 844);
    host.isOpen.set(true);
    fixture.detectChanges();
    await flushAll();
    const item = panel().querySelector<HTMLButtonElement>('.menu-item');
    item?.focus();
    expect(document.activeElement).toBe(item);
    panel().dispatchEvent(
      new KeyboardEvent('keydown', {
        key: 'Escape',
        bubbles: true,
        cancelable: true,
      }),
    );
    expect(host.closedCount).toBe(1);
    expect(document.activeElement).toBe(
      fixture.nativeElement.querySelector('#trigger-btn'),
    );
  });

  it('should give the panel role="listbox" by default', () => {
    host.isOpen.set(true);
    fixture.detectChanges();

    const panel = (fixture.nativeElement as HTMLElement).querySelector(
      '.dropdown-panel',
    );
    expect(panel?.getAttribute('role')).toBe('listbox');
  });

  it('should NOT render backdrop when hasBackdrop is false', () => {
    host.hasBackdrop.set(false);
    host.isOpen.set(true);
    fixture.detectChanges();

    const compiled = fixture.nativeElement as HTMLElement;
    expect(compiled.querySelector('[role="presentation"]')).toBeFalsy();
    expect(compiled.querySelector('.dropdown-panel')).toBeTruthy();
  });

  it('should apply dark backdrop class when backdropClass is "dark"', () => {
    host.backdropClass.set('dark');
    host.isOpen.set(true);
    fixture.detectChanges();

    const backdrop = (fixture.nativeElement as HTMLElement).querySelector(
      '[role="presentation"]',
    );
    expect(backdrop?.classList.contains('bg-black/20')).toBe(true);
  });

  it('should emit backdropClicked AND closed when backdrop clicked with closeOnBackdropClick=true', () => {
    host.isOpen.set(true);
    fixture.detectChanges();

    const backdrop = (fixture.nativeElement as HTMLElement).querySelector(
      '[role="presentation"]',
    ) as HTMLElement;
    backdrop.click();

    expect(host.backdropClickedCount).toBe(1);
    expect(host.closedCount).toBe(1);
  });

  it('should emit only backdropClicked when closeOnBackdropClick=false', () => {
    host.closeOnBackdropClick.set(false);
    host.isOpen.set(true);
    fixture.detectChanges();

    const backdrop = (fixture.nativeElement as HTMLElement).querySelector(
      '[role="presentation"]',
    ) as HTMLElement;
    backdrop.click();

    expect(host.backdropClickedCount).toBe(1);
    expect(host.closedCount).toBe(0);
  });

  it('should emit opened event after positioning completes', async () => {
    host.isOpen.set(true);
    fixture.detectChanges();

    // Wait for microtask + async positioning
    await flushAll();

    expect(host.openedCount).toBe(1);
  });

  it('should invoke computePosition from Floating UI when opened', async () => {
    host.isOpen.set(true);
    fixture.detectChanges();

    await flushMicrotasks();
    await Promise.resolve();

    expect(mockedCompute).toHaveBeenCalled();
  });

  describe('top-layer shell', () => {
    const proto = HTMLElement.prototype;

    function installPopoverApi(
      show: (this: HTMLElement) => void,
      hide: (this: HTMLElement) => void,
    ): () => void {
      const previous = {
        show: Object.getOwnPropertyDescriptor(proto, 'showPopover'),
        hide: Object.getOwnPropertyDescriptor(proto, 'hidePopover'),
      };
      Object.defineProperty(proto, 'showPopover', {
        configurable: true,
        value: show,
      });
      Object.defineProperty(proto, 'hidePopover', {
        configurable: true,
        value: hide,
      });
      return () => {
        if (previous.show)
          Object.defineProperty(proto, 'showPopover', previous.show);
        else Reflect.deleteProperty(proto, 'showPopover');
        if (previous.hide)
          Object.defineProperty(proto, 'hidePopover', previous.hide);
        else Reflect.deleteProperty(proto, 'hidePopover');
      };
    }

    it('wraps backdrop and panel in a manual popover shell only while open', () => {
      const root = fixture.nativeElement as HTMLElement;
      expect(root.querySelector('[popover]')).toBeNull();
      host.isOpen.set(true);
      fixture.detectChanges();
      const shell = root.querySelector('[popover="manual"]');
      expect(shell).not.toBeNull();
      expect(shell?.querySelector('.dropdown-panel')).not.toBeNull();
      expect(shell?.querySelector('[role="presentation"]')).not.toBeNull();
    });

    const shell = () =>
      (fixture.nativeElement as HTMLElement).querySelector(
        '[popover="manual"]',
      ) as HTMLElement;

    it('promotes the shell before positioning and hides it on close', async () => {
      const order: string[] = [];
      const shown: HTMLElement[] = [];
      const hidden: HTMLElement[] = [];
      mockedCompute.mockImplementationOnce(async () => {
        order.push('compute');
        return { x: 0, y: 0 };
      });
      const restore = installPopoverApi(
        function (this: HTMLElement) {
          order.push('show');
          shown.push(this);
        },
        function (this: HTMLElement) {
          hidden.push(this);
        },
      );
      try {
        host.isOpen.set(true);
        fixture.detectChanges();
        await flushAll();
        expect(order).toEqual(['show', 'compute']);
        expect(shown).toHaveLength(1);
        expect(shown[0].getAttribute('popover')).toBe('manual');
        // Promoted: no in-page display override.
        expect(shown[0].style.display).toBe('');

        host.isOpen.set(false);
        fixture.detectChanges();
        expect(hidden).toEqual(shown);
      } finally {
        restore();
      }
    });

    it('keeps the shell visible in place and positions when the Popover API is missing', async () => {
      const previous = Object.getOwnPropertyDescriptor(proto, 'showPopover');
      Reflect.deleteProperty(proto, 'showPopover');
      try {
        expect(typeof proto.showPopover).not.toBe('function');
        host.isOpen.set(true);
        fixture.detectChanges();
        await flushAll();
        expect(shell().style.display).toBe('block');
        expect(mockedCompute).toHaveBeenCalled();
        expect(panel().style.visibility).toBe('visible');
      } finally {
        if (previous) Object.defineProperty(proto, 'showPopover', previous);
      }
    });

    it('keeps the shell visible in place when showPopover throws', async () => {
      const restore = installPopoverApi(
        () => {
          throw new DOMException('not connected', 'InvalidStateError');
        },
        () => undefined,
      );
      try {
        host.isOpen.set(true);
        fixture.detectChanges();
        await flushAll();
        expect(shell().style.display).toBe('block');
        expect(panel().style.visibility).toBe('visible');
        expect(host.openedCount).toBe(1);
      } finally {
        restore();
      }
    });
  });

  describe('initial positioning failure and cancellation', () => {
    const settle = () => new Promise((resolve) => setTimeout(resolve));

    it('reveals the panel under the trigger when positioning rejects', async () => {
      mockedCompute.mockRejectedValueOnce(new Error('compute failed'));
      host.isOpen.set(true);
      fixture.detectChanges();
      await flushAll();

      expect(panel().style.visibility).toBe('visible');
      // Only the fallback writes top/left; the service writes them after a compute.
      expect(panel().style.top).toBe('0px');
      expect(panel().style.left).toBe('0px');
      expect(host.openedCount).toBe(1);
    });

    it('reveals the panel under the trigger once positioning overruns its bound', async () => {
      jest.useFakeTimers({ doNotFake: ['queueMicrotask', 'nextTick'] });
      try {
        mockedCompute.mockReturnValueOnce(new Promise(() => undefined));
        host.isOpen.set(true);
        fixture.detectChanges();
        await flushAll();

        expect(panel().style.visibility).toBe('hidden');
        expect(host.openedCount).toBe(0);

        jest.advanceTimersByTime(DROPDOWN_POSITION_TIMEOUT_MS);
        await flushAll();

        expect(panel().style.visibility).toBe('visible');
        expect(host.openedCount).toBe(1);
      } finally {
        jest.useRealTimers();
      }
    });

    it.each(['reject', 'timeout'] as const)(
      'clamps the compact fallback on both axes at 844x390 when positioning %s',
      async (mode) => {
        viewport(844, 390);
        const triggerBtn = fixture.nativeElement.querySelector(
          '.dropdown-trigger',
        ) as HTMLElement;
        const rectSpy = jest
          .spyOn(HTMLElement.prototype, 'getBoundingClientRect')
          .mockImplementation(function (this: HTMLElement) {
            if (this === triggerBtn) {
              return {
                x: 700,
                y: 180,
                left: 700,
                top: 180,
                right: 800,
                bottom: 210,
                width: 100,
                height: 30,
                toJSON: () => ({}),
              } as DOMRect;
            }
            return {
              x: 0,
              y: 0,
              left: 0,
              top: 0,
              right: 320,
              bottom: 320,
              width: 320,
              height: 320,
              toJSON: () => ({}),
            } as DOMRect;
          });

        try {
          if (mode === 'reject') {
            mockedCompute.mockRejectedValueOnce(new Error('compute failed'));
            host.isOpen.set(true);
            fixture.detectChanges();
            await flushAll();
          } else {
            jest.useFakeTimers({ doNotFake: ['queueMicrotask', 'nextTick'] });
            try {
              mockedCompute.mockReturnValueOnce(new Promise(() => undefined));
              host.isOpen.set(true);
              fixture.detectChanges();
              await flushAll();
              jest.advanceTimersByTime(DROPDOWN_POSITION_TIMEOUT_MS);
              await flushAll();
            } finally {
              jest.useRealTimers();
            }
          }

          const left = Number.parseFloat(panel().style.left);
          const top = Number.parseFloat(panel().style.top);
          expect(panel().style.visibility).toBe('visible');
          expect(left).toBeGreaterThanOrEqual(8);
          expect(left + 320).toBeLessThanOrEqual(844 - 8);
          expect(top).toBeGreaterThanOrEqual(8);
          expect(top + 320).toBeLessThanOrEqual(390 - 8);
        } finally {
          rectSpy.mockRestore();
        }
      },
    );

    it('does not emit opened when closed before positioning resolves', async () => {
      let resolvePosition: (value: { x: number; y: number }) => void = () =>
        undefined;
      mockedCompute.mockReturnValueOnce(
        new Promise((resolve) => (resolvePosition = resolve)),
      );
      host.isOpen.set(true);
      fixture.detectChanges();
      await flushAll();
      expect(mockedCompute).toHaveBeenCalledTimes(1);

      host.isOpen.set(false);
      fixture.detectChanges();
      resolvePosition({ x: 0, y: 0 });
      await settle();

      expect(host.openedCount).toBe(0);
    });

    it('dismisses an open dropdown when resizing across the compact breakpoint', async () => {
      viewport(844, 600);
      const triggerBtn = fixture.nativeElement.querySelector(
        '#trigger-btn',
      ) as HTMLButtonElement;
      triggerBtn.focus();
      host.isOpen.set(true);
      fixture.detectChanges();
      await flushAll();
      expect(host.closedCount).toBe(0);

      // Crossing into compact landscape (844x390) dismisses so placement/focus trap re-evaluate on next open.
      viewport(844, 390);
      window.dispatchEvent(new Event('resize'));
      fixture.detectChanges();
      expect(host.closedCount).toBe(1);

      // Reopen in compact and resize within compact (390x844): does not dismiss.
      host.isOpen.set(false);
      fixture.detectChanges();
      host.isOpen.set(true);
      fixture.detectChanges();
      await flushAll();
      viewport(390, 844);
      window.dispatchEvent(new Event('resize'));
      fixture.detectChanges();
      expect(host.closedCount).toBe(1);

      // Crossing back to non-compact dismisses and restores trigger focus.
      viewport(844, 600);
      window.dispatchEvent(new Event('resize'));
      fixture.detectChanges();
      expect(host.closedCount).toBe(2);
      expect(document.activeElement).toBe(triggerBtn);
    });

    it('emits opened once for a reopen while the first position is pending', async () => {
      let resolveFirst: (value: { x: number; y: number }) => void = () =>
        undefined;
      mockedCompute.mockReturnValueOnce(
        new Promise((resolve) => (resolveFirst = resolve)),
      );
      host.isOpen.set(true);
      fixture.detectChanges();
      await flushAll();

      host.isOpen.set(false);
      fixture.detectChanges();
      host.isOpen.set(true);
      fixture.detectChanges();
      await flushAll();
      expect(host.openedCount).toBe(1);

      resolveFirst({ x: 0, y: 0 });
      await settle();
      expect(host.openedCount).toBe(1);
    });

    it('does not emit opened when destroyed before positioning resolves', async () => {
      let resolvePosition: (value: { x: number; y: number }) => void = () =>
        undefined;
      mockedCompute.mockReturnValueOnce(
        new Promise((resolve) => (resolvePosition = resolve)),
      );
      host.isOpen.set(true);
      fixture.detectChanges();
      await flushAll();

      fixture.destroy();
      resolvePosition({ x: 0, y: 0 });
      await settle();

      expect(host.openedCount).toBe(0);
    });

    it('dismisses an open dropdown when resizing across the compact breakpoint', async () => {
      viewport(844, 600);
      const triggerBtn = fixture.nativeElement.querySelector(
        '#trigger-btn',
      ) as HTMLButtonElement;
      triggerBtn.focus();
      host.isOpen.set(true);
      fixture.detectChanges();
      await flushAll();
      expect(host.closedCount).toBe(0);

      // Crossing into compact landscape (844x390) dismisses so placement/focus trap re-evaluate on next open.
      viewport(844, 390);
      window.dispatchEvent(new Event('resize'));
      fixture.detectChanges();
      expect(host.closedCount).toBe(1);

      // Reopen in compact and resize within compact (390x844): does not dismiss.
      host.isOpen.set(false);
      fixture.detectChanges();
      host.isOpen.set(true);
      fixture.detectChanges();
      await flushAll();
      viewport(390, 844);
      window.dispatchEvent(new Event('resize'));
      fixture.detectChanges();
      expect(host.closedCount).toBe(1);

      // Crossing back to non-compact dismisses and restores trigger focus.
      viewport(844, 600);
      window.dispatchEvent(new Event('resize'));
      fixture.detectChanges();
      expect(host.closedCount).toBe(2);
      expect(document.activeElement).toBe(triggerBtn);
    });

    it('clears the positioning bound on close and destroy', async () => {
      jest.useFakeTimers({ doNotFake: ['queueMicrotask', 'nextTick'] });
      try {
        mockedCompute
          .mockReturnValueOnce(new Promise(() => undefined))
          .mockReturnValueOnce(new Promise(() => undefined));
        host.isOpen.set(true);
        fixture.detectChanges();
        await flushAll();
        expect(jest.getTimerCount()).toBe(1);

        host.isOpen.set(false);
        fixture.detectChanges();
        expect(jest.getTimerCount()).toBe(0);

        host.isOpen.set(true);
        fixture.detectChanges();
        await flushAll();
        expect(jest.getTimerCount()).toBe(1);

        fixture.destroy();
        expect(jest.getTimerCount()).toBe(0);
      } finally {
        jest.useRealTimers();
      }
    });
  });

  describe('document click outside (no backdrop)', () => {
    beforeEach(() => {
      host.hasBackdrop.set(false);
      host.isOpen.set(true);
      fixture.detectChanges();
    });

    it('should emit closed when clicking outside trigger and panel', () => {
      const outsideEl = document.createElement('div');
      document.body.appendChild(outsideEl);

      outsideEl.dispatchEvent(
        new MouseEvent('click', { bubbles: true, cancelable: true }),
      );

      expect(host.closedCount).toBe(1);
      outsideEl.remove();
    });

    it('should NOT emit closed when clicking inside panel', () => {
      const panel = (fixture.nativeElement as HTMLElement).querySelector(
        '.menu-panel',
      ) as HTMLElement;

      panel.dispatchEvent(
        new MouseEvent('click', { bubbles: true, cancelable: true }),
      );

      expect(host.closedCount).toBe(0);
    });

    it('should NOT emit closed when clicking trigger', () => {
      const trigger = (fixture.nativeElement as HTMLElement).querySelector(
        '#trigger-btn',
      ) as HTMLElement;

      trigger.dispatchEvent(
        new MouseEvent('click', { bubbles: true, cancelable: true }),
      );

      expect(host.closedCount).toBe(0);
    });
  });

  it('should not trigger document-click close when isOpen is false', () => {
    const outsideEl = document.createElement('div');
    document.body.appendChild(outsideEl);
    outsideEl.dispatchEvent(
      new MouseEvent('click', { bubbles: true, cancelable: true }),
    );
    expect(host.closedCount).toBe(0);
    outsideEl.remove();
  });
});
