import {
  Ban,
  CircleCheck,
  CircleDashed,
  LoaderCircle,
  MessageCircleQuestion,
} from 'lucide-angular';
import type { CommandWorkState } from '../model/command-center.store';
import {
  stateBorder,
  stateColor,
  stateIcon,
  stateLabel,
} from './command-state-icon';

describe('command state helpers', () => {
  it('labels every work state in sentence case', () => {
    const labels: Record<CommandWorkState, string> = {
      idle: 'Idle',
      unknown: 'Unknown',
      queued: 'Queued',
      starting: 'Starting',
      running: 'Running',
      'awaiting input': 'Waiting for input',
      completed: 'Completed',
      failed: 'Failed',
      cancelled: 'Cancelled',
    };
    for (const [state, label] of Object.entries(labels)) {
      expect(stateLabel(state as CommandWorkState)).toBe(label);
    }
  });

  it('falls back to Unknown for a state outside the union', () => {
    expect(stateLabel('paused' as CommandWorkState)).toBe('Unknown');
  });

  it('keeps icon, color and border mappings', () => {
    expect(stateIcon('running')).toBe(LoaderCircle);
    expect(stateIcon('starting')).toBe(LoaderCircle);
    expect(stateIcon('completed')).toBe(CircleCheck);
    expect(stateIcon('cancelled')).toBe(Ban);
    expect(stateIcon('awaiting input')).toBe(MessageCircleQuestion);
    expect(stateIcon('queued')).toBe(CircleDashed);
    expect(stateColor('failed')).toBe('text-state-err');
    expect(stateColor('awaiting input')).toBe('text-state-need');
    expect(stateBorder('running')).toBe('border-l-state-run');
    expect(stateBorder('idle')).toBe('border-l-state-idle');
  });
});
