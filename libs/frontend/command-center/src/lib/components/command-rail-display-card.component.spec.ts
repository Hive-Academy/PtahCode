import { TestBed } from '@angular/core/testing';
import {
  CommandRailDisplayCardComponent,
  type RailDisplayCardVm,
} from './command-rail-display-card.component';

const CARD: RailDisplayCardVm = {
  key: 'artifact:cost',
  kind: 'artifact',
  title: 'Cost report',
  meta: 'Artifact, 3m ago',
  icon: 'artifact',
  isNew: false,
  selection: { kind: 'artifact', artifactId: 'cost' },
};

describe('CommandRailDisplayCardComponent', () => {
  function mount(card: RailDisplayCardVm, selected = false) {
    const fixture = TestBed.createComponent(CommandRailDisplayCardComponent);
    fixture.componentRef.setInput('card', card);
    fixture.componentRef.setInput('selected', selected);
    fixture.detectChanges();
    const root = fixture.nativeElement as HTMLElement;
    const button = root.querySelector('button') as HTMLButtonElement;
    return { fixture, root, button };
  }

  afterEach(() => TestBed.resetTestingModule());

  it('renders the title, meta and kind icon with no source segment', () => {
    const { root, button } = mount(CARD);
    const title = root.querySelector('[data-testid="rail-display-card-title"]');
    expect(title?.textContent?.trim()).toBe('Cost report');
    expect(title?.getAttribute('title')).toBe('Cost report');
    expect(
      root.querySelector('[data-testid="rail-display-card-meta"]')?.textContent?.trim(),
    ).toBe('Artifact, 3m ago');
    expect(root.querySelector('[data-icon]')?.getAttribute('data-icon')).toBe('artifact');
    expect(button.textContent?.replace(/\s+/g, ' ').trim()).toBe(
      'Cost report, Artifact, 3m ago',
    );
    expect(button.getAttribute('data-glass-surface')).toBe('tile');
  });

  it('shows the New chip only for an unseen item', () => {
    expect(
      mount(CARD).root.querySelector('[data-testid="rail-display-card-new"]'),
    ).toBeNull();
    TestBed.resetTestingModule();
    const chip = mount({ ...CARD, isNew: true }).root.querySelector(
      '[data-testid="rail-display-card-new"]',
    );
    expect(chip?.textContent?.trim()).toBe('New');
    expect(chip?.hasAttribute('data-ptah-badge')).toBe(true);
  });

  it('marks the selected card with aria-current', () => {
    expect(mount(CARD).button.getAttribute('aria-current')).toBeNull();
    TestBed.resetTestingModule();
    expect(mount(CARD, true).button.getAttribute('aria-current')).toBe('true');
  });

  it('emits activate when the whole card is clicked', () => {
    const { fixture, button } = mount(CARD);
    const activate = jest.fn();
    fixture.componentInstance.activate.subscribe(activate);
    button.click();
    expect(activate).toHaveBeenCalledTimes(1);
    expect(button.type).toBe('button');
  });
});
