import { TestBed } from '@angular/core/testing';
import { ChangeDetectionStrategy, Component, signal } from '@angular/core';
import type { ProjectGroup } from '@ptah-extension/shared';
import { rowsFromExtraction, type FactRow } from './project-start.model';
import { UnderstoodFactsComponent } from './understood-facts.component';

@Component({
  standalone: true,
  imports: [UnderstoodFactsComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<ptah-understood-facts
    [(rows)]="rows"
    [(groups)]="groups"
    [notice]="notice()"
    [starting]="starting()"
    [blocked]="blocked()"
    [error]="error()"
    (confirm)="confirmed = confirmed + 1"
    (back)="backed = backed + 1"
  />`,
})
class HostComponent {
  readonly rows = signal<FactRow[]>(
    rowsFromExtraction([
      { id: 'what', label: 'What it is', value: 'A community', source: 'text' },
      { id: 'platform', label: 'Platform', value: null, source: 'unknown' },
    ]),
  );
  readonly groups = signal<ProjectGroup[]>([
    { id: 'creators', label: 'Creators', source: 'text' },
  ]);
  readonly notice = signal<string | null>(null);
  readonly starting = signal(false);
  readonly blocked = signal(false);
  readonly error = signal<string | null>(null);
  confirmed = 0;
  backed = 0;
}

describe('UnderstoodFactsComponent', () => {
  function setup() {
    const fixture = TestBed.createComponent(HostComponent);
    fixture.detectChanges();
    const el: HTMLElement = fixture.nativeElement;
    const q = (selector: string) => el.querySelector<HTMLElement>(selector);
    return { fixture, host: fixture.componentInstance, el, q };
  }
  const flush = async (fixture: {
    detectChanges(): void;
    whenStable(): Promise<unknown>;
  }) => {
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  };

  afterEach(() => TestBed.resetTestingModule());

  it('shows the source badge in words and keeps an empty fact Unknown', () => {
    const { q } = setup();
    expect(q('[data-testid="badge-what"]')?.textContent?.trim()).toBe(
      'From your text',
    );
    expect(q('[data-testid="badge-platform"]')?.textContent?.trim()).toBe(
      'Unknown',
    );
    expect(q('[data-testid="unknown-count"]')?.textContent?.trim()).toBe(
      '1 fact is unknown.',
    );
    const box = q(
      '[data-testid="fact-platform"] textarea',
    ) as HTMLTextAreaElement;
    expect(box.value).toBe('');
  });

  it('moves the badge when the user edits a value and when they fill an unknown one', async () => {
    const { fixture, q } = setup();
    const what = q('[data-testid="fact-what"] textarea') as HTMLTextAreaElement;
    what.value = 'A club';
    what.dispatchEvent(new Event('input'));
    await flush(fixture);
    expect(q('[data-testid="badge-what"]')?.textContent?.trim()).toBe(
      'You edited',
    );

    const platform = q(
      '[data-testid="fact-platform"] textarea',
    ) as HTMLTextAreaElement;
    platform.value = 'Web';
    platform.dispatchEvent(new Event('input'));
    await flush(fixture);
    expect(q('[data-testid="badge-platform"]')?.textContent?.trim()).toBe(
      'You added',
    );
    expect(q('[data-testid="unknown-count"]')?.textContent?.trim()).toBe(
      'Every fact has a value.',
    );
  });

  it('adds a fact and a group, and removes a group', async () => {
    const { fixture, host, el, q } = setup();
    const button = (text: string) =>
      Array.from(el.querySelectorAll('button')).find((b) =>
        b.textContent?.includes(text),
      );

    button('Add a fact')?.click();
    await flush(fixture);
    (button('Add fact') as HTMLButtonElement).click();
    await flush(fixture);
    expect(el.textContent).toContain('Enter a name for the fact.');
    const name = q('input[name="fact-name"]') as HTMLInputElement;
    name.value = 'Budget';
    name.dispatchEvent(new Event('input'));
    await flush(fixture);
    (button('Add fact') as HTMLButtonElement).click();
    await flush(fixture);
    expect(host.rows().map((row) => row.label)).toContain('Budget');
    expect(host.rows().at(-1)?.addedByUser).toBe(true);

    button('Add a user group')?.click();
    await flush(fixture);
    const group = q('input[name="group-name"]') as HTMLInputElement;
    group.value = 'Admins';
    group.dispatchEvent(new Event('input'));
    await flush(fixture);
    (button('Add group') as HTMLButtonElement).click();
    await flush(fixture);
    expect(host.groups().map((g) => g.label)).toEqual(['Creators', 'Admins']);
    expect(host.groups()[1].source).toBe('user');

    (
      q('button[aria-label="Remove group Creators"]') as HTMLButtonElement
    ).click();
    await flush(fixture);
    expect(host.groups().map((g) => g.label)).toEqual(['Admins']);
  });

  it('says so when no user group was stated, instead of assuming one', async () => {
    const { fixture, host, el } = setup();
    host.groups.set([]);
    await flush(fixture);
    expect(el.textContent).toContain(
      'No user groups were stated. Ptah does not assume any.',
    );
  });

  it('emits confirm and back, and blocks the start while busy or blocked', async () => {
    const { fixture, host, el } = setup();
    const button = (text: string) =>
      Array.from(el.querySelectorAll('button')).find((b) =>
        b.textContent?.includes(text),
      ) as HTMLButtonElement;
    button('Looks right, start').click();
    button('Back to my text').click();
    expect(host.confirmed).toBe(1);
    expect(host.backed).toBe(1);

    host.blocked.set(true);
    await flush(fixture);
    expect(button('Looks right, start').disabled).toBe(true);
    expect(button('Back to my text').disabled).toBe(false);

    host.blocked.set(false);
    host.starting.set(true);
    await flush(fixture);
    expect(button('Starting…').disabled).toBe(true);
    expect(button('Back to my text').disabled).toBe(true);
  });

  it('shows the notice and the start error as text', async () => {
    const { fixture, host, q } = setup();
    host.notice.set('Ptah did not read your text.');
    host.error.set('Could not start New Project. Try again.');
    await flush(fixture);
    expect(q('[data-testid="facts-notice"]')?.textContent).toContain(
      'Ptah did not read your text.',
    );
    expect(q('[data-testid="facts-error"]')?.textContent).toContain(
      'Could not start New Project.',
    );
  });
});
