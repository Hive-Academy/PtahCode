import { TestBed } from '@angular/core/testing';
import { PtahStatePanelComponent, PtahPanelState } from './state-panel.component';
import { Component } from '@angular/core';
import { Inbox } from 'lucide-angular';

it.each<PtahPanelState>(['loading', 'empty', 'error', 'partial', 'no-permission'])('renders %s state', state => {
  const fixture = TestBed.createComponent(PtahStatePanelComponent);
  fixture.componentRef.setInput('state', state);
  fixture.componentRef.setInput('title', 'Status');
  fixture.detectChanges();
  const region = fixture.nativeElement.querySelector(state === 'partial' ? '[role="status"]' : 'section') as HTMLElement;
  expect(region.getAttribute('aria-busy')).toBe(state === 'loading' ? 'true' : null);
  expect(region.classList.contains('rounded-[var(--ptah-card-radius)]')).toBe(true);
  expect(region.textContent).toContain('Status');
  if (state !== 'partial') expect(region.classList.contains('min-h-32')).toBe(true);
  if (state === 'loading') {
    expect(region.querySelector('h2.sr-only')?.textContent).toBe('Status');
    expect(region.querySelector('[aria-hidden="true"]')).not.toBeNull();
  }
  if (state === 'error') expect(region.getAttribute('role')).toBe('alert');
  if (state === 'partial') expect(region.classList.contains('alert-warning')).toBe(true);
});

@Component({ standalone: true, imports: [PtahStatePanelComponent], template: `<ptah-state-panel state="partial" title="Partial" body="Some results" actionLabel="Retry" (action)="actions = actions + 1"><div id="retained">Retained content</div></ptah-state-panel>` })
class Host { actions = 0; }

it('puts the warning above full-width retained content and emits action', () => {
  const fixture = TestBed.createComponent(Host);
  fixture.detectChanges();
  const status = fixture.nativeElement.querySelector('[role="status"]') as HTMLElement;
  const content = fixture.nativeElement.querySelector('#retained') as HTMLElement;
  expect(status.classList.contains('alert')).toBe(true);
  expect(status.contains(content)).toBe(false);
  expect(status.nextElementSibling).toBe(content);
  (status.querySelector('button') as HTMLButtonElement).click();
  expect(fixture.componentInstance.actions).toBe(1);
});

const DEFAULT_SECTION_CLASSES = ['surface-1', 'rounded-[var(--ptah-card-radius)]', 'mx-auto', 'min-h-32', 'max-w-sm', 'px-4', 'py-10', 'text-center', 'text-xs'];

function render(inputs: Record<string, unknown>) {
  const fixture = TestBed.createComponent(PtahStatePanelComponent);
  for (const [name, value] of Object.entries(inputs)) fixture.componentRef.setInput(name, value);
  fixture.detectChanges();
  return { fixture, section: fixture.nativeElement.querySelector('section') as HTMLElement };
}

it('keeps the default rendering unchanged when icon and density are not set', () => {
  const { section } = render({ state: 'empty', title: 'Nothing here', body: 'Add one to start.', actionLabel: 'Add' });
  expect([...section.classList]).toEqual(DEFAULT_SECTION_CLASSES);
  expect(section.hasAttribute('data-density')).toBe(false);
  expect(section.getAttribute('role')).toBeNull();
  expect(section.querySelector('lucide-angular')).toBeNull();
  expect([...section.children].map(child => child.tagName)).toEqual(['H2', 'P', 'BUTTON']);
  expect(section.querySelector('h2')?.className).toBe('text-sm font-semibold');
  expect(section.querySelector('p')?.className).toBe('mt-2 text-base-content-muted');
  expect(section.querySelector('button')?.classList.contains('mt-4')).toBe(true);
});

it.each(['default', 'compact'] as const)('renders the icon decoratively in %s density', density => {
  const { section } = render({ state: 'empty', body: 'Nothing yet.', icon: Inbox, density });
  const icon = section.querySelector('[data-testid="state-panel-icon"]') as HTMLElement;
  expect(icon).not.toBeNull();
  expect(icon.getAttribute('aria-hidden')).toBe('true');
  expect(icon.classList.contains('size-[var(--ptah-icon-lg)]')).toBe(true);
  expect(icon.classList.contains('text-base-content-muted')).toBe(true);
  expect(icon.querySelector('svg')).not.toBeNull();
});

it('does not render the icon while loading', () => {
  const { section } = render({ state: 'loading', icon: Inbox, density: 'compact' });
  expect(section.querySelector('[data-testid="state-panel-icon"]')).toBeNull();
  expect(section.getAttribute('aria-busy')).toBe('true');
});

it('renders compact density without a card, left-aligned, in the body type role', () => {
  const { section } = render({ state: 'empty', body: 'Start a command to see live agent output.', density: 'compact' });
  expect(section.getAttribute('data-density')).toBe('compact');
  for (const cardClass of ['surface-1', 'rounded-[var(--ptah-card-radius)]', 'mx-auto', 'min-h-32', 'max-w-sm', 'px-4', 'py-10', 'text-center', 'text-xs']) {
    expect(section.classList.contains(cardClass)).toBe(false);
  }
  expect(section.classList.contains('text-left')).toBe(true);
  expect(section.classList.contains('text-[length:var(--ptah-text-body-size)]')).toBe(true);
  expect(section.classList.contains('leading-[var(--ptah-text-body-leading)]')).toBe(true);
  expect(section.querySelector('p')?.textContent).toBe('Start a command to see live agent output.');
});

@Component({ standalone: true, imports: [PtahStatePanelComponent], template: `<ptah-state-panel state="error" density="compact" body="Could not load." actionLabel="Retry" (action)="actions = actions + 1" />` })
class CompactHost { actions = 0; }

it('keeps role semantics in compact density and places the action below the text', () => {
  const fixture = TestBed.createComponent(CompactHost);
  fixture.detectChanges();
  const section = fixture.nativeElement.querySelector('section') as HTMLElement;
  expect(section.getAttribute('role')).toBe('alert');
  const text = section.querySelector('p') as HTMLElement;
  const button = section.querySelector('button') as HTMLButtonElement;
  expect(text.parentElement).toBe(button.parentElement);
  expect(text.parentElement?.classList.contains('flex-col')).toBe(true);
  expect(text.compareDocumentPosition(button) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  button.click();
  expect(fixture.componentInstance.actions).toBe(1);
});

it('renders an optional decorative action icon in compact density only', () => {
  const compact = render({ state: 'empty', body: 'No conversation yet.', actionLabel: 'Show orchestrator', actionIcon: Inbox, density: 'compact' }).section;
  const icon = compact.querySelector('button [data-testid="state-panel-action-icon"]') as HTMLElement;
  expect(icon).not.toBeNull();
  expect(icon.getAttribute('aria-hidden')).toBe('true');
  expect(compact.querySelector('button')?.textContent?.trim()).toBe('Show orchestrator');
  const card = render({ state: 'empty', body: 'No conversation yet.', actionLabel: 'Show orchestrator', actionIcon: Inbox }).section;
  expect(card.querySelector('[data-testid="state-panel-action-icon"]')).toBeNull();
});
