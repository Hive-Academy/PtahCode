import type { CommandWorkNode } from '../model/command-center.store';
import { StatusNarrator } from './status-narrator';

const node = (
  id: string,
  parentId: string | null,
  state: CommandWorkNode['state'],
): CommandWorkNode => ({
  id,
  kind: id.startsWith('root:')
    ? 'root'
    : id.startsWith('child:')
      ? 'child'
      : 'agent',
  parentId,
  state,
  label: 'Worker',
  providerId: null,
});

const texts = (narrator: StatusNarrator): string[] =>
  narrator.drain().map((entry) => entry.text);

describe('StatusNarrator', () => {
  it('drains entries with the work item and state they describe', () => {
    const narrator = new StatusNarrator();
    narrator.observe('root:a', [
      node('root:a', null, 'running'),
      node('child:c', 'root:a', 'running'),
      node('cli:one', 'root:a', 'running'),
    ]);
    narrator.observe('root:a', [
      node('root:a', null, 'running'),
      node('child:c', 'root:a', 'completed'),
      node('cli:one', 'root:a', 'failed'),
    ]);
    expect(narrator.drain()).toEqual([
      { workId: 'child:c', state: 'completed', text: 'Worker completed.' },
      { workId: 'cli:one', state: 'failed', text: 'Worker failed.' },
    ]);
    expect(narrator.drain()).toEqual([]);
  });

  it('enqueues nothing when the normalized status is empty', () => {
    const narrator = new StatusNarrator();
    const labelled = (
      state: CommandWorkNode['state'],
      label: string,
    ): CommandWorkNode => ({ ...node('child:b', 'root:a', state), label });
    narrator.observe('root:a', [
      node('root:a', null, 'running'),
      labelled('running', 'Budget monitor'),
    ]);
    narrator.observe('root:a', [
      node('root:a', null, 'running'),
      labelled('completed', 'Budget monitor'),
    ]);
    expect(narrator.drain()).toEqual([]);
  });

  it('normalizes Markdown in work labels before speaking them', () => {
    const narrator = new StatusNarrator();
    const linked = (state: CommandWorkNode['state']): CommandWorkNode => ({
      ...node('child:c', 'root:a', state),
      label: '[Explore](https://example.com/agents/1)',
    });
    narrator.observe('root:a', [
      node('root:a', null, 'running'),
      linked('running'),
    ]);
    narrator.observe('root:a', [
      node('root:a', null, 'running'),
      linked('completed'),
    ]);
    expect(texts(narrator)).toEqual(['Explore completed.']);
  });

  it('waits for the root before taking a silent baseline', () => {
    const narrator = new StatusNarrator();
    narrator.observe('root:a', [node('child:c', 'root:a', 'running')]);
    expect(texts(narrator)).toEqual([]);
    narrator.observe('root:a', [
      node('root:a', null, 'running'),
      node('child:c', 'root:a', 'running'),
    ]);
    expect(texts(narrator)).toEqual([]);
    narrator.observe('root:a', [
      node('root:a', null, 'running'),
      node('child:c', 'root:a', 'completed'),
    ]);
    expect(texts(narrator)).toEqual(['Worker completed.']);
  });

  it('uses the first observation as a silent baseline, then narrates a transition once', () => {
    const narrator = new StatusNarrator();
    const nodes = [
      node('root:a', null, 'running'),
      node('cli:one', 'root:a', 'running'),
    ];
    narrator.observe('root:a', nodes);
    narrator.observe('root:a', nodes);
    expect(texts(narrator)).toEqual([]);
    narrator.observe('root:a', [
      node('root:a', null, 'running'),
      node('cli:one', 'root:a', 'completed'),
    ]);
    expect(texts(narrator)).toEqual(['Worker completed.']);
    narrator.observe('root:a', [
      node('root:a', null, 'running'),
      node('cli:one', 'root:a', 'completed'),
    ]);
    expect(texts(narrator)).toEqual([]);
  });

  it('revokes stale queued states before delivery', () => {
    const narrator = new StatusNarrator();
    narrator.observe('root:a', [
      node('root:a', null, 'running'),
      node('child:c', 'root:a', 'running'),
    ]);
    narrator.observe('root:a', [
      node('root:a', null, 'running'),
      node('child:c', 'root:a', 'failed'),
    ]);
    expect(texts(narrator)).toEqual(['Worker failed.']);
  });

  it('speaks started once across starting and running boundaries, then completes', () => {
    const narrator = new StatusNarrator();
    narrator.observe('root:a', [
      node('root:a', null, 'running'),
      node('child:c', 'root:a', 'starting'),
    ]);
    expect(texts(narrator)).toEqual([]);
    narrator.observe('root:a', [
      node('root:a', null, 'running'),
      node('child:c', 'root:a', 'running'),
    ]);
    expect(texts(narrator)).toEqual(['Worker started.']);
    narrator.observe('root:a', [
      node('root:a', null, 'running'),
      node('child:c', 'root:a', 'running'),
    ]);
    expect(texts(narrator)).toEqual([]);
    narrator.observe('root:a', [
      node('root:a', null, 'running'),
      node('child:c', 'root:a', 'completed'),
    ]);
    expect(texts(narrator)).toEqual(['Worker completed.']);
  });

  it('uses a root change as a silent baseline', () => {
    const narrator = new StatusNarrator();
    narrator.observe('root:a', [node('root:a', null, 'running')]);
    narrator.observe('root:b', [
      node('root:b', null, 'running'),
      node('child:c', 'root:b', 'completed'),
    ]);
    expect(texts(narrator)).toEqual([]);
    narrator.observe('root:b', [
      node('root:b', null, 'running'),
      node('child:c', 'root:b', 'failed'),
    ]);
    expect(texts(narrator)).toEqual(['Worker failed.']);
  });

  it('uses the next observation after clear as a silent baseline', () => {
    const narrator = new StatusNarrator();
    narrator.observe('root:a', [
      node('root:a', null, 'running'),
      node('child:c', 'root:a', 'running'),
    ]);
    narrator.observe('root:a', [
      node('root:a', null, 'running'),
      node('child:c', 'root:a', 'completed'),
    ]);
    narrator.clear();
    narrator.observe('root:a', [
      node('root:a', null, 'running'),
      node('child:c', 'root:a', 'completed'),
    ]);
    expect(texts(narrator)).toEqual([]);
  });
});
