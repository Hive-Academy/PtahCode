import { TestBed } from '@angular/core/testing';
import type { CommandWorkNode } from '../model/command-center.store';
import { CommandRailHeaderComponent } from './command-rail-header.component';

describe('CommandRailHeaderComponent', () => {
  const NOW = 1_000_000;
  // Muted dash (aria-hidden) plus sr-only text; Angular drops the whitespace between them.
  const MISSING = '—not available';
  const agent: CommandWorkNode = {
    id: 'cli:1',
    kind: 'agent',
    agentKind: 'cli',
    agentId: '1',
    parentId: 'root:tab',
    label: 'Review the release plan',
    providerId: 'codex',
    state: 'running',
    startedAt: NOW - 75_000,
    updatedAt: NOW - 180_000,
    task: '\n  <script>untrusted</script>\nSecond line',
  };

  function setup(inputs: Record<string, unknown>) {
    TestBed.configureTestingModule({ imports: [CommandRailHeaderComponent] });
    const fixture = TestBed.createComponent(CommandRailHeaderComponent);
    fixture.componentRef.setInput('now', NOW);
    for (const [key, value] of Object.entries(inputs))
      fixture.componentRef.setInput(key, value);
    fixture.detectChanges();
    const host = fixture.nativeElement as HTMLElement;
    const field = (name: string) =>
      host.querySelector(`[data-test="header-${name}"]`);
    const text = (name: string) =>
      field(name)?.textContent?.replace(/\s+/g, ' ').trim() ?? '';
    return { fixture, host, field, text };
  }

  it('renders all four rows for a running CLI lane', () => {
    const { host, field, text } = setup({ node: agent });
    const header = host.querySelector('header');
    expect(header?.getAttribute('aria-label')).toBe('Selected work');
    expect(host.querySelectorAll('dl')).toHaveLength(2);
    expect(text('kind')).toBe('CLI lane');
    expect(text('updated')).toBe('Updated 3m ago');
    expect(text('label')).toBe('Review the release plan');
    expect(field('label')?.getAttribute('title')).toBe(
      'Review the release plan',
    );
    expect(text('state')).toBe('Running');
    expect(field('state')?.classList).toContain('text-state-run');
    expect(text('provider')).toBe('Codex');
    expect(text('elapsed')).toBe('1m 15s');
    expect(text('task')).toBe('<script>untrusted</script>');
    expect(host.querySelector('script')).toBeNull();
    expect(host.textContent).not.toContain('Second line');
    expect(host.textContent).not.toContain('not available');
    // Every field label leads with a decorative 14 px icon.
    const labelIcons = host.querySelectorAll('dt lucide-angular[aria-hidden="true"]');
    expect(labelIcons).toHaveLength(3);
  });

  it('describes the label with kind and state', () => {
    const { host, field } = setup({ node: agent });
    const ids = field('label')?.getAttribute('aria-describedby')?.split(' ');
    expect(ids).toHaveLength(2);
    expect(host.querySelector(`#${ids?.[0]}`)?.textContent).toContain(
      'CLI lane',
    );
    expect(host.querySelector(`#${ids?.[1]}`)?.textContent).toContain(
      'Running',
    );
  });

  it.each([
    [{ kind: 'root' }, 'Orchestrator'],
    [{ kind: 'child' }, 'Child session'],
    [{ kind: 'agent', agentKind: 'sdk' }, 'Subagent'],
    [{ kind: 'agent', agentKind: 'cli' }, 'CLI lane'],
  ] as const)('labels %o as %s', (kinds, label) => {
    const { text } = setup({ node: { ...agent, ...kinds } });
    expect(text('kind')).toBe(label);
  });

  it('spins the state icon only while live and motion is allowed', () => {
    const { fixture, host } = setup({ node: agent });
    const icon = () => host.querySelector('[data-test="header-state"] lucide-angular');
    expect(icon()?.classList).toContain('animate-spin');
    fixture.componentRef.setInput('reducedMotion', true);
    fixture.detectChanges();
    expect(icon()?.classList).not.toContain('animate-spin');
    fixture.componentRef.setInput('reducedMotion', false);
    fixture.componentRef.setInput('node', { ...agent, state: 'completed' });
    fixture.detectChanges();
    expect(icon()?.classList).not.toContain('animate-spin');
  });

  it('shows the run time for finished work and a placeholder without a start', () => {
    const { fixture, text } = setup({
      node: {
        ...agent,
        state: 'completed',
        startedAt: NOW - 200_000,
        updatedAt: NOW - 140_000,
      },
    });
    expect(text('elapsed')).toBe('Ran 1m 0s');
    expect(text('state')).toBe('Completed');
    fixture.componentRef.setInput('node', { ...agent, startedAt: undefined });
    fixture.detectChanges();
    expect(text('elapsed')).toBe(MISSING);
  });

  it('uses a monogram for an unknown provider and a placeholder for none', () => {
    const { fixture, host, text } = setup({
      node: { ...agent, providerId: 'mystery-cli' },
    });
    expect(host.querySelector('ptah-monogram-tile')).not.toBeNull();
    expect(host.querySelector('ptah-provider-mark')).toBeNull();
    expect(text('provider')).toContain('mystery-cli');
    fixture.componentRef.setInput('node', { ...agent, providerId: null });
    fixture.detectChanges();
    expect(text('provider')).toBe(MISSING);
    expect(host.querySelector('ptah-monogram-tile')).toBeNull();
  });

  it('caps the task preview and marks a missing task and update time', () => {
    const long = 'x'.repeat(400);
    const { fixture, field, text } = setup({ node: { ...agent, task: long } });
    expect(text('task')).toHaveLength(160);
    expect(field('task')?.querySelector('span')?.getAttribute('title')).toBe(
      'x'.repeat(160),
    );
    fixture.componentRef.setInput('node', {
      ...agent,
      task: '  \n ',
      updatedAt: undefined,
    });
    fixture.detectChanges();
    expect(text('task')).toBe(MISSING);
    // A selected node keeps the "Updated" label beside the placeholder.
    expect(text('updated')).toBe(`Updated ${MISSING}`);
  });

  it('summarises delegated work for the orchestrator', () => {
    const root: CommandWorkNode = {
      id: 'root:tab',
      kind: 'root',
      parentId: null,
      label: 'Orchestrator',
      providerId: 'anthropic',
      state: 'running',
      tabId: 'tab',
    };
    const { fixture, host, text } = setup({
      node: root,
      delegatedCount: 3,
      runningCount: 2,
    });
    expect(host.querySelector('.row-4 dt')?.textContent?.trim()).toBe('Work');
    expect(text('task')).toBe('3 delegated, 2 running');
    fixture.componentRef.setInput('delegatedCount', 0);
    fixture.componentRef.setInput('runningCount', 0);
    fixture.detectChanges();
    expect(text('task')).toBe('None delegated');
  });

  it('keeps every row when nothing is selected', () => {
    const { host, text } = setup({});
    expect(host.querySelector('header')).not.toBeNull();
    expect(text('label')).toBe('No agent selected');
    expect(host.querySelector('[data-test="header-state"]')).toBeNull();
    for (const name of ['kind', 'updated', 'provider', 'elapsed', 'task'])
      expect(text(name)).toBe(MISSING);
    expect(host.querySelector('.row-4 dt')?.textContent?.trim()).toBe('Task');
    expect(host.querySelectorAll('.row-1, .row-2, .row-3, .row-4')).toHaveLength(
      4,
    );
  });
});
