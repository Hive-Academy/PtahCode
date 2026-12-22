import { Component, signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { PtahTitleTooltipService } from './title-tooltip.service';
import { PtahTooltipDirective } from './tooltip.directive';

@Component({
  standalone: true,
  imports: [PtahTooltipDirective],
  template: `
    <section title="Outer">
      <button id="icon" type="button" [title]="text()"><i id="inner"></i></button>
      <button id="named" type="button" title="More detail">Name</button>
      <button id="both" type="button" title="Native" ptahTooltip="In page">Both</button>
    </section>
    <iframe id="frame" title="Preview"></iframe>
    <p id="plain">Plain</p>
  `,
})
class Host {
  readonly text = signal('Add attachments');
}

let fixture: ComponentFixture<Host>;
const el = (id: string): HTMLElement => fixture.nativeElement.querySelector(`#${id}`);
const tooltip = (): string | null => document.querySelector('[role="tooltip"]')?.textContent ?? null;
const over = (id: string): boolean =>
  el(id).dispatchEvent(new MouseEvent('pointerover', { bubbles: true, clientX: 40, clientY: 60 }));

beforeEach(() => {
  jest.useFakeTimers();
  Object.defineProperty(HTMLElement.prototype, 'showPopover', { configurable: true, value: jest.fn() });
  Object.defineProperty(HTMLElement.prototype, 'hidePopover', { configurable: true, value: jest.fn() });
  fixture = TestBed.createComponent(Host);
  document.body.appendChild(fixture.nativeElement);
  fixture.detectChanges();
  TestBed.inject(PtahTitleTooltipService).start();
});
afterEach(() => {
  fixture.destroy();
  TestBed.resetTestingModule();
  jest.useRealTimers();
  document.querySelectorAll('.cdk-overlay-container').forEach((node) => node.remove());
  Reflect.deleteProperty(HTMLElement.prototype, 'showPopover');
  Reflect.deleteProperty(HTMLElement.prototype, 'hidePopover');
});

it('blanks the native title, shows it in the page and restores it on leave', () => {
  over('inner');
  expect(el('icon').getAttribute('title')).toBe('');
  expect(el('icon').getAttribute('aria-label')).toBe('Add attachments');
  expect(tooltip()).toBeNull();
  jest.advanceTimersByTime(500);
  expect(tooltip()).toBe('Add attachments');
  over('plain');
  expect(tooltip()).toBeNull();
  expect(el('icon').getAttribute('title')).toBe('Add attachments');
  expect(el('icon').hasAttribute('aria-label')).toBe(false);
});

it('does not rename an element that has text', () => {
  over('named');
  expect(el('named').hasAttribute('aria-label')).toBe(false);
});

it('stays hidden after a press until the pointer enters again', () => {
  over('icon');
  jest.advanceTimersByTime(500);
  el('icon').dispatchEvent(new Event('pointerdown', { bubbles: true }));
  over('inner');
  jest.advanceTimersByTime(1000);
  expect(tooltip()).toBeNull();
  expect(el('icon').getAttribute('title')).toBe('');
  over('plain');
  over('icon');
  jest.advanceTimersByTime(500);
  expect(tooltip()).toBe('Add attachments');
});

/** Waits for the observer callback: jsdom does not deliver it in a fixed number of microtasks. */
const observed = async (): Promise<void> => {
  jest.useRealTimers();
  await new Promise((done) => setTimeout(done, 20));
  jest.useFakeTimers();
};

it('updates an open tooltip when the title changes', async () => {
  over('icon');
  jest.advanceTimersByTime(500);
  fixture.componentInstance.text.set('2 files');
  fixture.detectChanges();
  await observed();
  expect(tooltip()).toBe('2 files');
  fixture.componentInstance.text.set('');
  fixture.detectChanges();
  await observed();
  expect(tooltip()).toBeNull();
});

it('keeps an aria-label that the application writes during the hover', () => {
  over('icon');
  el('icon').setAttribute('aria-label', 'Own label');
  over('plain');
  expect(el('icon').getAttribute('aria-label')).toBe('Own label');
});

it('ignores the blur of an element and closes on the blur of the window', () => {
  over('icon');
  el('named').dispatchEvent(new Event('blur'));
  jest.advanceTimersByTime(500);
  expect(tooltip()).toBe('Add attachments');
  window.dispatchEvent(new Event('blur'));
  expect(tooltip()).toBeNull();
});

it('leaves an iframe alone', () => {
  over('frame');
  jest.advanceTimersByTime(500);
  expect(el('frame').getAttribute('title')).toBe('Preview');
  expect(tooltip()).toBeNull();
});

it('closes on a scroll that moves the element, not on a scroll elsewhere', () => {
  over('icon');
  el('plain').dispatchEvent(new Event('scroll'));
  jest.advanceTimersByTime(500);
  expect(tooltip()).toBe('Add attachments');
  el('icon').parentElement?.dispatchEvent(new Event('scroll'));
  expect(tooltip()).toBeNull();
});

it('suppresses the native title of a ptahTooltip host without a second tooltip', () => {
  over('both');
  jest.advanceTimersByTime(500);
  expect(el('both').getAttribute('title')).toBe('');
  expect(tooltip()).toBeNull();
});

it.each([['before', false], ['after', true]])(
  'keeps a title that a binding writes during the hover, read %s the observer runs',
  async (_when, flush) => {
    over('icon');
    fixture.componentInstance.text.set('Remove attachments');
    fixture.detectChanges();
    if (flush) {
      await Promise.resolve();
      expect(el('icon').getAttribute('title')).toBe('');
      expect(el('icon').getAttribute('aria-label')).toBe('Remove attachments');
    }
    over('plain');
    expect(el('icon').getAttribute('title')).toBe('Remove attachments');
    expect(el('icon').hasAttribute('aria-label')).toBe(false);
  },
);

it('restores the title when the pointer leaves the document', () => {
  over('icon');
  el('icon').dispatchEvent(new MouseEvent('pointerout', { bubbles: true, relatedTarget: null }));
  expect(el('icon').getAttribute('title')).toBe('Add attachments');
});
