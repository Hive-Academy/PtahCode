import {
  BOT_RUN_ATTENDANCE_BINDING_CAP,
  BOT_RUN_ATTENDED_TAB_CAP,
  BotRunAttendanceRegistry,
} from './bot-run-attendance.registry';

describe('BotRunAttendanceRegistry', () => {
  it('is unattended by default, also for a bound run', () => {
    const registry = new BotRunAttendanceRegistry();
    expect(registry.isAttended({ runId: 'run-1', routingId: 'tab-1' })).toBe(
      false,
    );
    registry.bindRun('run-1', 'tab-1');
    expect(registry.isAttended({ runId: 'run-1', routingId: 'tab-1' })).toBe(
      false,
    );
  });

  it('attends a bound run while its tab is open, read live', () => {
    const registry = new BotRunAttendanceRegistry();
    registry.bindRun('run-1', 'tab-1');
    registry.setTabAttended('tab-1', true);
    expect(registry.isAttended({ runId: 'run-1', routingId: 'tab-1' })).toBe(
      true,
    );
    registry.setTabAttended('tab-1', false);
    expect(registry.isAttended({ runId: 'run-1', routingId: 'tab-1' })).toBe(
      false,
    );
  });

  it('does not attend an unbound or released run, or a prompt routed to another tab', () => {
    const registry = new BotRunAttendanceRegistry();
    registry.setTabAttended('tab-1', true);
    registry.setTabAttended('tab-2', true);
    expect(registry.isAttended({ runId: 'run-1', routingId: 'tab-1' })).toBe(
      false,
    );
    registry.bindRun('run-1', 'tab-1');
    expect(registry.isAttended({ runId: 'run-1', routingId: 'tab-2' })).toBe(
      false,
    );
    expect(registry.isAttended({ runId: 'run-1' })).toBe(false);
    registry.releaseRun('run-1');
    expect(registry.isAttended({ runId: 'run-1', routingId: 'tab-1' })).toBe(
      false,
    );
  });

  it('drops the oldest binding and open tab above the caps (unattended, never attended)', () => {
    const registry = new BotRunAttendanceRegistry();
    registry.setTabAttended('tab-0', true);
    registry.bindRun('run-0', 'tab-0');
    for (let i = 1; i <= BOT_RUN_ATTENDANCE_BINDING_CAP; i++) {
      registry.bindRun(`run-${i}`, 'tab-0');
    }
    expect(registry.isAttended({ runId: 'run-0', routingId: 'tab-0' })).toBe(
      false,
    );
    expect(
      registry.isAttended({
        runId: `run-${BOT_RUN_ATTENDANCE_BINDING_CAP}`,
        routingId: 'tab-0',
      }),
    ).toBe(true);

    for (let i = 1; i <= BOT_RUN_ATTENDED_TAB_CAP; i++) {
      registry.setTabAttended(`tab-${i}`, true);
    }
    expect(
      registry.isAttended({
        runId: `run-${BOT_RUN_ATTENDANCE_BINDING_CAP}`,
        routingId: 'tab-0',
      }),
    ).toBe(false);
  });
});
