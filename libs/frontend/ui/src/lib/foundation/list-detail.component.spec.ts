import { ChangeDetectionStrategy, Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { LIST_DETAIL_COMPACT_QUERY, PtahListDetailComponent } from './list-detail.component';

class TestResizeObserver implements ResizeObserver {
  static instances: TestResizeObserver[] = [];
  readonly observe = jest.fn<void, [Element, ResizeObserverOptions?]>();
  readonly unobserve = jest.fn<void, [Element]>();
  readonly disconnect = jest.fn<void, []>();
  constructor(private readonly callback: ResizeObserverCallback) {
    TestResizeObserver.instances.push(this);
  }
  resize(target: Element, width: number): void {
    this.callback([{
      target,
      contentRect: { width, height: 0, x: 0, y: 0, top: 0, right: width, bottom: 0, left: 0, toJSON: () => ({ width }) },
      borderBoxSize: [], contentBoxSize: [], devicePixelContentBoxSize: [],
    }], this);
  }
  empty(): void { this.callback([], this); }
}

function query<T extends Element = HTMLElement>(root: Element, selector: string): T {
  const element = root.querySelector<T>(selector);
  if (!element) throw new Error(`Missing ${selector}`);
  return element;
}

@Component({
  standalone: true, imports: [PtahListDetailComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<ptah-list-detail [splitAt]="splitAt()" [selectedId]="selected()" (back)="selected.set(null)"><button list ngOption type="button" aria-selected="true">Row</button><div detail>Detail</div><div empty>Empty</div></ptah-list-detail>`,
})
class Host {
  readonly splitAt = signal<768 | 960>(768);
  readonly selected = signal<string | null>(null);
}

const originalObserver = globalThis.ResizeObserver;
beforeEach(() => {
  TestResizeObserver.instances = [];
  globalThis.ResizeObserver = TestResizeObserver;
});
afterEach(() => {
  TestBed.resetTestingModule();
  globalThis.ResizeObserver = originalObserver;
});

describe.each([768, 960] as const)('splitAt %i', (splitAt) => {
  it('wires all six split queries and preserves the optional 1200px metadata column', () => {
    const fixture = TestBed.createComponent(PtahListDetailComponent);
    if (splitAt === 960) fixture.componentRef.setInput('splitAt', splitAt);
    fixture.componentRef.setInput('selectedId', 'row');
    fixture.detectChanges();
    const host: HTMLElement = fixture.nativeElement;
    const root = query(host, ':scope > div');
    const [list, detail] = root.querySelectorAll('section');
    const back = query<HTMLButtonElement>(root, 'button');
    expect(root.classList.contains('compact:gap-3')).toBe(true);
    expect(list.classList.contains('compact:p-3')).toBe(true);
    expect(detail.classList.contains('compact:p-3')).toBe(true);
    expect(back.hasAttribute('data-ptah-button')).toBe(true);
    expect(back.parentElement?.classList.contains('compact:mb-3')).toBe(true);
    // A landscape phone is wider than the split, so compact must win over the container rule that hides Back.
    expect(back.parentElement?.classList.contains('compact:!block')).toBe(true);
    expect(fixture.componentInstance.splitAt()).toBe(splitAt);
    expect(root.classList.contains(`[@container(min-width:${splitAt}px)]:grid`)).toBe(true);
    expect(root.classList.contains(`[@container(min-width:${splitAt}px)]:grid-cols-[320px_minmax(0,1fr)]`)).toBe(true);
    for (const pane of [list, detail]) {
      expect(pane.classList.contains(`[@container(min-width:${splitAt}px)]:!block`)).toBe(true);
    }
    expect(list.classList.contains(`[@container(min-width:${splitAt}px)]:border-r`)).toBe(true);
    expect(back.parentElement?.classList.contains(`[@container(min-width:${splitAt}px)]:hidden`)).toBe(true);
    expect(root.querySelector('aside')).toBeNull();
    fixture.componentRef.setInput('withMeta', true);
    fixture.detectChanges();
    expect(root.classList.contains(`[@container(min-width:${splitAt}px)_and_(max-width:1199.98px)]:grid-cols-[320px_minmax(0,1fr)]`)).toBe(true);
    expect(root.classList.contains(`[@container(min-width:${splitAt}px)]:grid-cols-[320px_minmax(0,1fr)]`)).toBe(false);
    expect(root.classList.contains('[@container(min-width:1200px)]:grid-cols-[320px_minmax(0,1fr)_280px]')).toBe(true);
    expect(query(root, 'aside').classList.contains('[@container(min-width:1200px)]:block')).toBe(true);
    const other = splitAt === 768 ? 960 : 768;
    expect(host.innerHTML).not.toContain(`min-width:${other}px`);
  });

  it('focuses Back below the split and restores the option, treating empty id as no selection', async () => {
    const fixture = TestBed.createComponent(Host);
    fixture.componentInstance.splitAt.set(splitAt);
    fixture.detectChanges();
    const host: HTMLElement = fixture.nativeElement;
    const root = query(host, 'ptah-list-detail > div');
    Object.defineProperty(query(host, 'ptah-list-detail'), 'clientWidth', { value: splitAt - 1 });
    const row = query<HTMLButtonElement>(host, '[list]');
    row.focus();
    fixture.componentInstance.selected.set('row');
    fixture.detectChanges();
    await fixture.whenStable();
    const back = query<HTMLButtonElement>(host, 'button:not([list])');
    expect(back.textContent).toContain('Back to list');
    expect(document.activeElement).toBe(back);
    expect(query(root, 'section').classList.contains('hidden')).toBe(true);
    back.click();
    fixture.detectChanges();
    await fixture.whenStable();
    expect(document.activeElement).toBe(row);
    expect(fixture.componentInstance.selected()).toBeNull();
    fixture.componentInstance.selected.set('');
    fixture.detectChanges();
    expect(query(root, 'section').classList.contains('hidden')).toBe(false);
    expect(host.querySelector('button:not([list])')).toBeNull();
    expect(query(host, '[empty]').textContent).toBe('Empty');
  });

  it('keeps list focus at the split, moves it only when crossing below, and disconnects', async () => {
    const fixture = TestBed.createComponent(Host);
    fixture.componentInstance.splitAt.set(splitAt);
    fixture.detectChanges();
    const host: HTMLElement = fixture.nativeElement;
    const container = query(host, 'ptah-list-detail');
    // The bordered inner panel is 2 px narrower; the host width decides, as in the container queries.
    Object.defineProperty(container, 'clientWidth', { value: splitAt });
    Object.defineProperty(query(container, ':scope > div'), 'clientWidth', { value: splitAt - 2 });
    const observer = TestResizeObserver.instances[0];
    expect(observer.observe).toHaveBeenCalledWith(container);
    observer.empty();
    observer.resize(container, splitAt);
    const row = query<HTMLButtonElement>(host, '[list]');
    row.focus();
    fixture.componentInstance.selected.set('row');
    fixture.detectChanges();
    await fixture.whenStable();
    expect(document.activeElement).toBe(row);
    observer.resize(container, splitAt);
    expect(document.activeElement).toBe(row);
    observer.resize(container, splitAt - 1);
    const back = query<HTMLButtonElement>(host, 'button:not([list])');
    expect(document.activeElement).toBe(back);
    row.focus();
    observer.resize(container, splitAt - 2);
    expect(document.activeElement).toBe(row);
    back.focus();
    observer.resize(container, splitAt);
    observer.resize(container, splitAt - 1);
    expect(document.activeElement).toBe(back);
    fixture.destroy();
    expect(observer.disconnect).toHaveBeenCalledTimes(1);
  });
});

it('updates split classes when the input changes', () => {
  const fixture = TestBed.createComponent(PtahListDetailComponent);
  fixture.detectChanges();
  fixture.componentRef.setInput('splitAt', 960);
  fixture.componentRef.setInput('backLabel', 'Bots');
  fixture.componentRef.setInput('selectedId', 'bot');
  fixture.detectChanges();
  const host: HTMLElement = fixture.nativeElement;
  expect(host.innerHTML).not.toContain('min-width:768px');
  expect(query(host, 'button').textContent).toBe('Bots');
});

it('keeps the focus query and component styles aligned with the core compact breakpoint', () => {
  const breakpointSource = readFileSync(join(__dirname, '../../../../core/src/lib/layout/layout-breakpoints.ts'), 'utf8');
  const componentSource = readFileSync(join(__dirname, 'list-detail.component.ts'), 'utf8');
  expect(LIST_DETAIL_COMPACT_QUERY).toBe(breakpointSource.match(/compact:\s*'([^']+)'/)?.[1]);
  expect(componentSource).toContain(`@media ${LIST_DETAIL_COMPACT_QUERY} {`);
});

it('moves focus to Back and returns it to the row in landscape compact mode', async () => {
  const original = Object.getOwnPropertyDescriptor(window, 'matchMedia');
  let matches = true;
  const listeners = new Set<() => void>();
  const media = {
    get matches() { return matches; },
    addEventListener: jest.fn((_event: string, listener: () => void) => listeners.add(listener)),
    removeEventListener: jest.fn((_event: string, listener: () => void) => listeners.delete(listener)),
  } as unknown as MediaQueryList;
  Object.defineProperty(window, 'matchMedia', { configurable: true, value: jest.fn(() => media) });
  try {
    const fixture = TestBed.createComponent(Host);
    fixture.detectChanges();
    const host: HTMLElement = fixture.nativeElement;
    const container = query(host, 'ptah-list-detail');
    Object.defineProperty(container, 'clientWidth', { value: 844 });
    const row = query<HTMLButtonElement>(host, '[list]');
    row.focus();
    fixture.componentInstance.selected.set('row');
    fixture.detectChanges();
    await fixture.whenStable();
    const back = query<HTMLButtonElement>(host, 'button:not([list])');
    expect(document.activeElement).toBe(back);
    back.click();
    fixture.detectChanges();
    await fixture.whenStable();
    expect(document.activeElement).toBe(row);

    matches = false;
    listeners.forEach((listener) => listener());
    row.focus();
    fixture.componentInstance.selected.set('row');
    fixture.detectChanges();
    await fixture.whenStable();
    expect(document.activeElement).toBe(row);
    matches = true;
    listeners.forEach((listener) => listener());
    expect(document.activeElement).toBe(query(host, 'button:not([list])'));
    fixture.destroy();
    expect(media.removeEventListener).toHaveBeenCalledWith('change', expect.any(Function));
  } finally {
    if (original) Object.defineProperty(window, 'matchMedia', original);
    else Reflect.deleteProperty(window, 'matchMedia');
  }
});
