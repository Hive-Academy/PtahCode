import { TestBed } from '@angular/core/testing';
import { Clock, Hash, Users } from 'lucide-angular';
import type { CommandWorkNode } from '../model/command-center.store';
import { CommandRailHeaderComponent } from './command-rail-header.component';
import type { CommandHeaderMetric } from './command-rail-stats-rows';

describe('CommandRailHeaderComponent', () => {
  const NOW = 1_000_000;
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
  const root: CommandWorkNode = {
    id: 'root:tab',
    kind: 'root',
    parentId: null,
    label: 'Ptah',
    providerId: 'anthropic',
    state: 'running',
    tabId: 'tab',
  };
  const metrics: CommandHeaderMetric[] = [
    {
      key: 'agents',
      label: 'Agents',
      value: '3',
      unit: '/5',
      icon: Users,
      tone: 'info',
      accessibleLabel: 'Agents: 3 of 5 running',
    },
    {
      key: 'elapsed',
      label: 'Elapsed',
      value: '12m 4s',
      icon: Clock,
      tone: 'neutral',
      accessibleLabel: 'Elapsed: 12m 4s',
    },
    {
      key: 'tokens',
      label: 'Tokens',
      value: '48.2k',
      icon: Hash,
      tone: 'neutral',
      accessibleLabel: 'Tokens: 48.2k, cost $0.31',
      detail: 'Cost $0.31',
    },
  ];

  function setup(inputs: Record<string, unknown>) {
    TestBed.configureTestingModule({ imports: [CommandRailHeaderComponent] });
    const fixture = TestBed.createComponent(CommandRailHeaderComponent);
    fixture.componentRef.setInput('now', NOW);
    for (const [key, value] of Object.entries(inputs))
      fixture.componentRef.setInput(key, value);
    fixture.detectChanges();
    const host = fixture.nativeElement as HTMLElement;
    const field = (name: string) =>
      host.querySelector<HTMLElement>(`[data-test="header-${name}"]`);
    const text = (name: string) =>
      field(name)?.textContent?.replace(/\s+/g, ' ').trim() ?? '';
    return { fixture, host, field, text };
  }

  it('renders the identity row and a hero for a running CLI lane', () => {
    const { host, field, text } = setup({ node: agent });
    expect(host.querySelector('header')?.getAttribute('aria-label')).toBe(
      'Selected work',
    );
    expect(text('kind')).toBe('CLI lane');
    expect(field('kind')?.hasAttribute('data-ptah-badge')).toBe(true);
    expect(field('kind')?.getAttribute('data-appearance')).toBe('outline');
    // A lane is named by its first task line, as text; the full task is the title.
    expect(text('label')).toBe('<script>untrusted</script>');
    expect(field('label')?.getAttribute('title')).toContain('Second line');
    expect(host.querySelector('script')).toBeNull();
    expect(text('provider')).toBe('Provider: Codex');
    expect(text('hero-word')).toBe('Working');
    expect(text('hero-detail')).toBe('In progress');
    expect(field('hero')?.getAttribute('role')).toBe('status');
    expect(field('hero')?.getAttribute('data-ink')).toBe('run');
    expect(host.textContent).not.toContain('—');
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

  it('spins the hero icon only while live and motion is allowed', () => {
    const { fixture, host } = setup({ node: agent });
    const icon = () => host.querySelector('.hero-icon lucide-angular');
    expect(icon()?.classList).toContain('animate-spin');
    fixture.componentRef.setInput('reducedMotion', true);
    fixture.detectChanges();
    expect(icon()?.classList).not.toContain('animate-spin');
    fixture.componentRef.setInput('reducedMotion', false);
    fixture.componentRef.setInput('node', { ...agent, state: 'completed' });
    fixture.detectChanges();
    expect(icon()?.classList).not.toContain('animate-spin');
  });

  it.each([
    // The Ran badge shows the run time; the hero does not repeat it (VR-09).
    ['completed', 'Done', 'done', 'Finished 2m ago'],
    ['failed', 'Failed', 'err', '2m ago'],
    ['cancelled', 'Stopped', 'idle', '2m ago'],
    ['awaiting input', 'Needs you', 'need', 'Waiting for input'],
    ['idle', 'Idle', 'idle', '2m ago'],
  ] as const)('shows %s as %s', (state, word, ink, detail) => {
    const { field, text } = setup({
      node: {
        ...agent,
        state,
        startedAt: NOW - 200_000,
        updatedAt: NOW - 140_000,
      },
    });
    expect(text('hero-word')).toBe(word);
    expect(field('hero')?.getAttribute('data-ink')).toBe(ink);
    expect(text('hero-detail')).toBe(detail);
  });

  it('counts running agents and names the waiting request for the orchestrator', () => {
    const { fixture, text } = setup({ node: root, runningCount: 3 });
    expect(text('label')).toBe('Ptah');
    expect(text('hero-detail')).toBe('3 agents');
    fixture.componentRef.setInput('runningCount', 1);
    fixture.detectChanges();
    expect(text('hero-detail')).toBe('1 agent');
    fixture.componentRef.setInput('node', { ...root, state: 'awaiting input' });
    fixture.componentRef.setInput('pending', {
      id: 'q1',
      kind: 'question',
      title: 'Which provider?',
      description: '',
    });
    fixture.detectChanges();
    expect(text('hero-word')).toBe('Needs you');
    expect(text('hero-detail')).toBe('1 question');
  });

  it('renders at most three stat badges, each named once', () => {
    const { host, field, text } = setup({
      node: root,
      metrics: [...metrics, { ...metrics[1], key: 'cost' }],
    });
    const badges = host.querySelectorAll('.metric');
    expect(badges).toHaveLength(3);
    expect(field('metric-agents')?.getAttribute('role')).toBe('group');
    expect(field('metric-agents')?.getAttribute('aria-label')).toBe(
      'Agents: 3 of 5 running',
    );
    expect(field('metric-agents')?.getAttribute('data-tone')).toBe('info');
    expect(text('metric-agents')).toBe('3/5 Agents');
    expect(field('metric-tokens')?.getAttribute('title')).toBe('Cost $0.31');
    expect(field('metric-elapsed')?.getAttribute('title')).toBeNull();
    for (const badge of Array.from(badges))
      for (const child of Array.from(badge.children))
        expect(child.getAttribute('aria-hidden')).toBe('true');
    expect(
      host.querySelector<HTMLElement>('.tiles')?.style.gridTemplateColumns,
    ).toBe('minmax(0, 2fr) repeat(3, minmax(0, 1fr))');
  });

  it('lets the hero span the row when no badge is known', () => {
    const { host, text } = setup({});
    expect(text('label')).toBe('No agent selected');
    expect(host.querySelector('[data-test="header-kind"]')).toBeNull();
    expect(text('hero-word')).toBe('Idle');
    expect(text('hero-detail')).toBe('Select a node on the stage');
    expect(host.querySelectorAll('.metric')).toHaveLength(0);
    expect(
      host.querySelector<HTMLElement>('.tiles')?.style.gridTemplateColumns,
    ).toBe('minmax(0, 1fr)');
    expect(host.textContent).not.toContain('—');
  });

  it('uses a monogram for an unknown provider and nothing for none', () => {
    const { fixture, host, text } = setup({
      node: { ...agent, providerId: 'mystery-cli' },
    });
    expect(host.querySelector('ptah-monogram-tile')).not.toBeNull();
    expect(host.querySelector('ptah-provider-mark')).toBeNull();
    expect(text('provider')).toContain('mystery-cli');
    fixture.componentRef.setInput('node', { ...agent, providerId: null });
    fixture.detectChanges();
    expect(host.querySelector('[data-test="header-provider"]')).toBeNull();
    expect(host.querySelector('ptah-monogram-tile')).toBeNull();
  });

  it('caps the task headline and falls back to the label', () => {
    const { fixture, text } = setup({
      node: { ...agent, task: 'x'.repeat(400) },
    });
    expect(text('label')).toHaveLength(160);
    fixture.componentRef.setInput('node', { ...agent, task: '  \n ' });
    fixture.detectChanges();
    expect(text('label')).toBe('Review the release plan');
  });
});
