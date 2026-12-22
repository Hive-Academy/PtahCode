import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { getBlueprint } from '@ptah-extension/shared/schemas';
import type { Blueprint } from '@ptah-extension/shared';
import { BlueprintGapsComponent } from './blueprint-gaps.component';
import { emptyDraft, type BlueprintDraft } from './blueprint-flow.model';

const blueprint = getBlueprint('paid-community') as Blueprint;

@Component({
  standalone: true,
  imports: [BlueprintGapsComponent],
  template: `<ptah-blueprint-gaps
    [blueprint]="bp"
    [(draft)]="draft"
    (create)="created = created + 1"
    (back)="backed = backed + 1"
  />`,
})
class HostComponent {
  bp = blueprint;
  readonly draft = signal<BlueprintDraft>(emptyDraft(blueprint));
  created = 0;
  backed = 0;
}

describe('BlueprintGapsComponent', () => {
  function setup() {
    const fixture = TestBed.createComponent(HostComponent);
    fixture.detectChanges();
    const el = fixture.nativeElement as HTMLElement;
    const type = async (selector: string, value: string) => {
      // Template-driven controls attach to their form in a microtask.
      await fixture.whenStable();
      const input = el.querySelector(selector) as HTMLInputElement;
      input.value = value;
      input.dispatchEvent(new Event('input'));
      await fixture.whenStable();
      fixture.detectChanges();
    };
    const click = (selector: string) => {
      (el.querySelector(selector) as HTMLElement).click();
      fixture.detectChanges();
    };
    return { fixture, host: fixture.componentInstance, el, type, click };
  }
  afterEach(() => TestBed.resetTestingModule());

  it('requires the project name and does not create without it', () => {
    const { fixture, host, el } = setup();
    (el.querySelector('form') as HTMLFormElement).dispatchEvent(
      new Event('submit'),
    );
    fixture.detectChanges();
    expect(host.created).toBe(0);
    expect(el.textContent).toContain('Enter a project name to continue.');
  });

  it('creates once the name is given and leaves every other answer unknown', async () => {
    const { fixture, host, el, type } = setup();
    await type('[data-testid="gap-name"]', 'Pebble Club');
    (el.querySelector('form') as HTMLFormElement).dispatchEvent(
      new Event('submit'),
    );
    fixture.detectChanges();
    expect(host.created).toBe(1);
    expect(host.draft().name).toBe('Pebble Club');
    expect(host.draft().texts['countries']).toBe('');
    expect(
      el.querySelector('[data-testid="unknown-countries"]')?.textContent,
    ).toContain('Unknown');
    expect(host.draft().deadlineUnknown).toBe(true);
  });

  it('lets the user edit, add and remove groups and labels each change', async () => {
    const { fixture, host, el, type, click } = setup();
    const groupInputs = () =>
      el.querySelectorAll<HTMLInputElement>('[data-testid="gap-groups"] input');
    expect(groupInputs()).toHaveLength(3);
    expect(
      el.querySelector('[data-testid="gap-groups"]')?.textContent,
    ).toContain(blueprint.provenance.sourceLabel);
    await type('[data-testid="gap-groups"] input', 'Fans');
    expect(
      el.querySelector('[data-testid="gap-groups"]')?.textContent,
    ).toContain('You edited');
    click('[data-testid="add-groups"]');
    expect(groupInputs()).toHaveLength(4);
    expect(
      el.querySelector('[data-testid="gap-groups"]')?.textContent,
    ).toContain('You added');
    (
      el.querySelector(
        '[data-testid="gap-groups"] button[aria-label^="Remove"]',
      ) as HTMLElement
    ).click();
    fixture.detectChanges();
    expect(groupInputs()).toHaveLength(3);
    expect(host.draft().lists['groups']).toHaveLength(3);
  });

  describe('keyboard focus when an entry is removed', () => {
    const remove = (el: HTMLElement, index: number) => {
      const buttons = el.querySelectorAll<HTMLElement>(
        '[data-testid="gap-groups"] button[aria-label^="Remove"]',
      );
      buttons[index].click();
    };
    const inputs = (el: HTMLElement) =>
      Array.from(
        el.querySelectorAll<HTMLInputElement>(
          '[data-testid="gap-groups"] input',
        ),
      );

    it('moves to the next entry', async () => {
      const { fixture, el } = setup();
      remove(el, 0);
      fixture.detectChanges();
      await fixture.whenStable();
      expect(document.activeElement).toBe(inputs(el)[0]);
      expect(inputs(el)).toHaveLength(2);
    });

    it('moves to the previous entry when the last one is removed', async () => {
      const { fixture, el } = setup();
      remove(el, 2);
      fixture.detectChanges();
      await fixture.whenStable();
      expect(document.activeElement).toBe(inputs(el)[1]);
    });

    it('moves to the Add button when the list is empty', async () => {
      const { fixture, host, el } = setup();
      host.draft.update((draft) => ({
        ...draft,
        lists: { ...draft.lists, groups: draft.lists['groups'].slice(0, 1) },
      }));
      fixture.detectChanges();
      remove(el, 0);
      fixture.detectChanges();
      await fixture.whenStable();
      expect(inputs(el)).toHaveLength(0);
      expect(document.activeElement).toBe(
        el.querySelector('[data-testid="add-groups"]'),
      );
    });
  });

  it('shows Unknown for an emptied group list instead of putting the groups back', () => {
    const { fixture, host, el } = setup();
    host.draft.update((draft) => ({
      ...draft,
      lists: { ...draft.lists, groups: [] },
    }));
    fixture.detectChanges();
    expect(
      el.querySelector('[data-testid="gap-groups"]')?.textContent,
    ).toContain('Unknown');
  });

  it('keeps the deadline unknown until a number is typed and checks it', async () => {
    const { fixture, host, el, type, click } = setup();
    const tick = el.querySelector(
      '[data-testid="deadline-unknown"]',
    ) as HTMLInputElement;
    expect(tick.checked).toBe(true);
    await type('[data-testid="deadline-weeks"]', 'soon');
    expect(host.draft().deadlineUnknown).toBe(false);
    expect(el.textContent).toContain('whole number');
    await type('[data-testid="deadline-weeks"]', '12');
    expect(el.textContent).not.toContain('whole number');
    tick.checked = true;
    tick.dispatchEvent(new Event('change'));
    fixture.detectChanges();
    expect(host.draft().deadlineUnknown).toBe(true);
    expect(host.draft().deadlineWeeks).toBe('');
    click('[data-testid="gaps-back"]');
    expect(host.backed).toBe(1);
  });

  it('shows every optional feature off and toggles it', () => {
    const { fixture, host, el } = setup();
    const toggles = el.querySelectorAll<HTMLInputElement>(
      '[data-testid^="gap-feature-"]',
    );
    expect(toggles.length).toBeGreaterThan(0);
    toggles.forEach((toggle) => expect(toggle.checked).toBe(false));
    toggles[0].checked = true;
    toggles[0].dispatchEvent(new Event('change'));
    fixture.detectChanges();
    expect(Object.values(host.draft().features).filter(Boolean)).toHaveLength(
      1,
    );
  });
});
