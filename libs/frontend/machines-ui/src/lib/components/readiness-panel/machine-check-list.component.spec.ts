import { Clipboard } from '@angular/cdk/clipboard';
import { TestBed } from '@angular/core/testing';
import {
  MachineCheckListComponent,
  toMachineCheckRow,
} from './machine-check-list.component';

const ROWS = [
  toMachineCheckRow({
    id: 'runtime',
    label: 'Runtime',
    status: 'pass',
    fix: 'unused fix',
  }),
  toMachineCheckRow({
    id: 'provider',
    label: 'Provider',
    status: 'fail',
    detail: 'Sign in and check again.',
    fix: 'claude login',
  }),
  toMachineCheckRow({
    id: 'version',
    label: 'Version',
    status: 'warn',
    fix: 'Update the Ptah desktop app',
  }),
  toMachineCheckRow({
    id: 'workspaces',
    label: 'Workspaces',
    status: 'warn',
  }),
];

function getElement<T extends HTMLElement>(
  root: HTMLElement,
  selector: string,
): T {
  const element = root.querySelector<T>(selector);
  if (!element) throw new Error(`Expected an element matching ${selector}`);
  return element;
}

function setup() {
  const clipboard = { copy: jest.fn().mockReturnValue(true) };
  TestBed.configureTestingModule({
    imports: [MachineCheckListComponent],
    providers: [{ provide: Clipboard, useValue: clipboard }],
  });
  const fixture = TestBed.createComponent(MachineCheckListComponent);
  fixture.componentRef.setInput('rows', ROWS);
  fixture.detectChanges();
  const root = fixture.nativeElement as HTMLElement;
  const row = (id: string) =>
    getElement<HTMLLIElement>(root, `li[data-check-id="${id}"]`);
  const button = (id: string) => getElement<HTMLButtonElement>(row(id), 'button');
  return { fixture, clipboard, row, button };
}

describe('MachineCheckListComponent', () => {
  it('renders each status as visible text with a decorative mark and status ink', () => {
    const { row } = setup();
    const cases = [
      ['runtime', 'Pass · Runtime', '✓', 'text-state-done'],
      ['provider', 'Fail · Provider', '✗', 'text-state-err'],
      ['version', 'Warning · Version', '!', 'text-state-need'],
    ] as const;
    for (const [id, text, mark, ink] of cases) {
      const check = row(id);
      expect(check.textContent).toContain(text);
      expect(
        check.querySelector('b')?.closest('[aria-hidden="true"]'),
      ).toBeNull();
      const icon = check.querySelector(`[aria-hidden="true"].${ink}`);
      expect(icon?.textContent).toBe(mark);
    }
    expect(row('provider').textContent).toContain('Sign in and check again.');
    expect(row('runtime').querySelector('button')).toBeNull();
    expect(row('workspaces').querySelector('button')).toBeNull();
  });

  it('copies each actionable fix and shows feedback only on its successful write', () => {
    const { fixture, clipboard, button } = setup();
    const failed = button('provider');
    const warning = button('version');
    expect(failed.getAttribute('aria-label')).toBe(
      'Copy fix for Provider: claude login',
    );
    expect(warning.getAttribute('aria-label')).toBe(
      'Copy fix for Version: Update the Ptah desktop app',
    );

    failed.click();
    fixture.detectChanges();
    expect(failed.textContent?.trim()).toBe('Copied');
    expect(warning.textContent?.trim()).toBe('Copy');

    clipboard.copy.mockReturnValueOnce(false);
    warning.click();
    fixture.detectChanges();
    // B25: a failed write reports failure and never claims "Copied".
    expect(warning.textContent?.trim()).toBe('Copy failed');

    warning.click();
    fixture.detectChanges();
    expect(warning.textContent?.trim()).toBe('Copied');
    expect(clipboard.copy.mock.calls).toEqual([
      ['claude login'],
      ['Update the Ptah desktop app'],
      ['Update the Ptah desktop app'],
    ]);
  });

  it('keeps existing DOM rows attached to their check IDs across updates', () => {
    const { fixture, row } = setup();
    const provider = row('provider');
    fixture.componentRef.setInput('rows', [
      { ...ROWS[2] },
      { ...ROWS[1], detail: 'Provider detail updated.' },
    ]);
    fixture.detectChanges();
    expect(row('provider')).toBe(provider);
    expect(row('version').nextElementSibling).toBe(provider);
    expect(provider.textContent).toContain('Provider detail updated.');
  });
});
