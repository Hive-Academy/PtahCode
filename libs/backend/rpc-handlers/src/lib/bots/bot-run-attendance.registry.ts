import type {
  BotRunAttendanceLookup,
  BotRunAttendancePort,
} from '@ptah-extension/agent-sdk';

/** Most run-to-tab bindings kept; the oldest is dropped (it then denies). */
export const BOT_RUN_ATTENDANCE_BINDING_CAP = 256;
/** Most tabs marked open; matches the viewport limit of the chat stream. */
export const BOT_RUN_ATTENDED_TAB_CAP = 128;

/**
 * Host-side attendance of bot runs (G25-1, R11).
 *
 * The bot session host binds each run it starts or continues to the tab of
 * that run (`bindRun`) and releases it when the run's turn settles or fails.
 * The renderer side marks a bot tab open or closed (`setTabAttended`); until
 * that feed exists nothing marks a tab open, so every run stays unattended
 * and its prompts are denied.
 *
 * A run is attended only while it is bound to the tab the prompt routes to
 * and that tab is open. Every check is live, so a tab that closes mid-run
 * makes the next prompt a deny. Both maps are capped; a dropped entry reads
 * as unattended.
 */
export class BotRunAttendanceRegistry implements BotRunAttendancePort {
  private readonly runTabs = new Map<string, string>();
  private readonly openTabs = new Set<string>();

  /** The host started or continued `runId` in `tabId`. */
  bindRun(runId: string, tabId: string): void {
    this.runTabs.delete(runId);
    if (this.runTabs.size >= BOT_RUN_ATTENDANCE_BINDING_CAP) {
      const oldest = this.runTabs.keys().next().value;
      if (oldest !== undefined) this.runTabs.delete(oldest);
    }
    this.runTabs.set(runId, tabId);
  }

  /** The run ended, failed to start, or its turn settled. */
  releaseRun(runId: string): void {
    this.runTabs.delete(runId);
  }

  /** A renderer opened (`true`) or closed (`false`) the bot tab `tabId`. */
  setTabAttended(tabId: string, attended: boolean): void {
    this.openTabs.delete(tabId);
    if (!attended) return;
    if (this.openTabs.size >= BOT_RUN_ATTENDED_TAB_CAP) {
      const oldest = this.openTabs.values().next().value;
      if (oldest !== undefined) this.openTabs.delete(oldest);
    }
    this.openTabs.add(tabId);
  }

  isAttended(lookup: BotRunAttendanceLookup): boolean {
    const tabId = this.runTabs.get(lookup.runId);
    return (
      tabId !== undefined &&
      tabId === lookup.routingId &&
      this.openTabs.has(tabId)
    );
  }
}
