import { TestBed } from '@angular/core/testing';
import { ProjectBannersComponent } from './project-banners.component';

function render(inputs: Record<string, unknown>) {
  const fixture = TestBed.createComponent(ProjectBannersComponent);
  for (const [name, value] of Object.entries(inputs)) {
    fixture.componentRef.setInput(name, value);
  }
  fixture.detectChanges();
  return { fixture, root: fixture.nativeElement as HTMLElement };
}

const role = (root: HTMLElement, id: string) =>
  root.querySelector(`[data-testid="${id}"]`)?.getAttribute('role');

describe('ProjectBannersComponent', () => {
  it('shows nothing when there is nothing to say', () => {
    const { root } = render({});
    expect(root.querySelector('[role]')).toBeNull();
  });

  it('uses role="status" for stalled and resumed', () => {
    const { root } = render({ stalled: true, resumed: true });
    expect(role(root, 'banner-stalled')).toBe('status');
    expect(role(root, 'banner-resumed')).toBe('status');
  });

  it('makes "Ask Ptah to fix it" the one primary action of the stalled banner', () => {
    const { root } = render({ stalled: true });
    const primary = root.querySelectorAll(
      '[data-testid="banner-stalled"] button.btn-primary',
    );
    expect(primary).toHaveLength(1);
    expect(primary[0].textContent).toContain('Ask Ptah to fix it');
  });

  it('uses role="alert" for a refused change, a failed read and a bad file', () => {
    const { root } = render({
      rejection: { issues: [{ path: 'a', message: 'Nope' }], at: 'now' },
      readFailed: true,
      invalid: { newerVersion: false },
    });
    expect(role(root, 'banner-rejected')).toBe('alert');
    expect(role(root, 'banner-read-failed')).toBe('alert');
    expect(role(root, 'banner-invalid')).toBe('alert');
  });

  it('lists at most three issues, as text', () => {
    const issues = [1, 2, 3, 4, 5].map((n) => ({ path: `p${n}`, message: `Issue ${n}` }));
    const { root } = render({ rejection: { issues, at: 'now' } });
    const items = root.querySelectorAll('[data-testid="banner-rejected"] li');
    expect(items).toHaveLength(3);
  });

  it('reports each action once', () => {
    const { fixture, root } = render({ stalled: true });
    const out = { retry: jest.fn(), askFix: jest.fn(), stop: jest.fn() };
    fixture.componentInstance.retry.subscribe(out.retry);
    fixture.componentInstance.askFix.subscribe(out.askFix);
    fixture.componentInstance.stop.subscribe(out.stop);
    const labels = Array.from(root.querySelectorAll('button')).map((b) => b.textContent?.trim());
    expect(labels).toEqual(['Retry', 'Ask Ptah to fix it', 'Stop and keep the page']);
    root.querySelectorAll('button').forEach((b) => b.click());
    expect(out.retry).toHaveBeenCalledTimes(1);
    expect(out.askFix).toHaveBeenCalledTimes(1);
    expect(out.stop).toHaveBeenCalledTimes(1);
  });

  it('offers no Retry on the refused-change banner: a re-read cannot change it', () => {
    const { root } = render({
      rejection: { issues: [{ path: 'a', message: 'Nope' }], at: 'now' },
    });
    const labels = Array.from(
      root.querySelectorAll('[data-testid="banner-rejected"] button'),
    ).map((b) => b.textContent?.trim());
    expect(labels).toEqual(['Ask Ptah to fix it']);
  });

  it('makes the fix the only primary action for an invalid file', () => {
    const { root } = render({ invalid: { newerVersion: false } });
    const primary = root.querySelectorAll('[data-testid="banner-invalid"] button.btn-primary');
    expect(primary).toHaveLength(1);
    expect(primary[0].textContent?.trim()).toBe('Ask Ptah to fix it');
  });

  it('does not offer a fix for a file written by a newer Ptah', () => {
    const { root } = render({ invalid: { newerVersion: true } });
    expect(root.textContent).toContain('newer');
    expect(root.textContent).not.toContain('Ask Ptah to fix it');
  });
});
