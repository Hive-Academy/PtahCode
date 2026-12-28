import {
  REPAIR_WINDOW,
  SMALL_EDIT,
  type EditRequest,
  type LaneChangesEvent,
  type LaneEndedEvent,
  type SpawnFailureCause,
} from './delegate-first.types';

export type OpenReason =
  | { readonly kind: 'lane-no-result' }
  | { readonly kind: 'spawn-failed'; readonly cause: SpawnFailureCause };

export type GateEvent =
  | { type: 'user-message' }
  | { type: 'turn-ended' }
  | { type: 'commit-ok' }
  | { type: 'commit-failed' }
  | { type: 'lane-ended'; result: LaneEndResult }
  | { type: 'spawn-failed'; cause: SpawnFailureCause }
  | { type: 'lane-changes'; result: 'success' | 'no-result'; startedAt: number }
  | { type: 'edit-done'; toolUseId: string; at: number }
  | { type: 'edit-failed'; toolUseId: string };

export type LaneEndResult =
  'success' | 'no-result' | 'stopped' | 'text' | 'unproven';

export type EditRefusal = 'second-file' | 'lines' | 'calls' | 'repair-used';

export type EditDecision =
  | { allow: true; via: 'small-edit' | 'repair' }
  | { allow: false; refusal: EditRefusal };

interface SmallEditUsage {
  readonly files: readonly string[];
  readonly calls: number;
  readonly lines: number;
}

interface RepairWindowUsage {
  readonly id: number;
  readonly files: readonly string[];
  readonly lines: number;
}

type PendingReservation =
  | {
      readonly toolUseId: string;
      readonly via: 'small-edit';
      readonly files: readonly string[];
      readonly lines: number;
    }
  | {
      readonly toolUseId: string;
      readonly via: 'repair';
      readonly windowId: number;
      readonly files: readonly string[];
      readonly lines: number;
    };

export interface GateState {
  readonly openReason: OpenReason | null;
  readonly smallEdit: SmallEditUsage;
  readonly settledWindows: readonly RepairWindowUsage[];
  readonly unusedWindows: number;
  readonly nextWindowId: number;
  readonly reservations: readonly PendingReservation[];
  readonly commitWindowUsed: boolean;
  readonly lastEditAt: number | null;
}

const EMPTY_SMALL_EDIT: SmallEditUsage = { files: [], calls: 0, lines: 0 };

export function initialGateState(): GateState {
  return {
    openReason: null,
    smallEdit: EMPTY_SMALL_EDIT,
    settledWindows: [],
    unusedWindows: 0,
    nextWindowId: 1,
    reservations: [],
    commitWindowUsed: false,
    lastEditAt: null,
  };
}

export function phaseOf(state: GateState): 'budget' | 'repair' | 'open' {
  if (state.openReason !== null) {
    return 'open';
  }
  if (availableNewWindows(state) > 0) {
    return 'repair';
  }
  const current = currentRepairWindow(state);
  if (current !== null && current.lines < REPAIR_WINDOW.lines) {
    return 'repair';
  }
  return 'budget';
}

export function reduceGate(state: GateState, event: GateEvent): GateState {
  switch (event.type) {
    case 'user-message':
      return {
        ...state,
        smallEdit: EMPTY_SMALL_EDIT,
        settledWindows: keepOpenRepairWindows(state.settledWindows),
        reservations: [],
        commitWindowUsed: false,
      };
    case 'turn-ended':
      return state.reservations.length === 0
        ? state
        : { ...state, reservations: [] };
    case 'commit-ok':
      return {
        ...state,
        smallEdit: EMPTY_SMALL_EDIT,
        commitWindowUsed: false,
      };
    case 'commit-failed':
      return state.commitWindowUsed
        ? state
        : {
            ...state,
            unusedWindows: state.unusedWindows + 1,
            commitWindowUsed: true,
          };
    case 'lane-ended':
      return reduceLaneEnded(state, event.result);
    case 'spawn-failed':
      return {
        ...state,
        openReason: { kind: 'spawn-failed', cause: event.cause },
      };
    case 'lane-changes':
      return reduceLaneChanges(state, event.result, event.startedAt);
    case 'edit-done':
      return reduceEditDone(state, event.toolUseId, event.at);
    case 'edit-failed':
      return releaseReservation(state, event.toolUseId);
  }
}

export function requestEdit(
  state: GateState,
  toolUseId: string,
  edit: EditRequest,
): { state: GateState; decision: EditDecision } {
  const existing = state.reservations.find((r) => r.toolUseId === toolUseId);
  if (existing !== undefined) {
    return { state, decision: { allow: true, via: existing.via } };
  }

  if (state.openReason !== null) {
    return { state, decision: { allow: true, via: 'small-edit' } };
  }

  const files = uniqueStrings(edit.files);
  const lines = normalizeLines(edit.lines);

  const smallFailure = checkSmallEdit(state, files, lines);
  if (smallFailure === null) {
    return {
      state: {
        ...state,
        reservations: [
          ...state.reservations,
          { toolUseId, via: 'small-edit', files, lines },
        ],
      },
      decision: { allow: true, via: 'small-edit' },
    };
  }

  return tryRepairWindow(state, toolUseId, files, lines, smallFailure);
}

export function laneEndResult(event: LaneEndedEvent): LaneEndResult {
  switch (event.verdict) {
    case 'delivered':
      return event.textLane ? 'text' : 'success';
    case 'failed':
    case 'no-deliverable':
      return 'no-result';
    case 'stopped':
      return 'stopped';
    case 'unverified':
      if (event.toolCalls === 0) {
        return 'no-result';
      }
      return event.textLane ? 'text' : 'unproven';
  }
}

export function laneChangesResult(
  event: LaneChangesEvent,
): 'success' | 'no-result' | null {
  if (event.textLane || event.verdict !== 'unverified') {
    return null;
  }
  if (event.filesChanged === null) {
    return null;
  }
  return event.filesChanged <= 0 ? 'no-result' : 'success';
}

function reduceLaneEnded(state: GateState, result: LaneEndResult): GateState {
  if (result === 'no-result') {
    return { ...state, openReason: { kind: 'lane-no-result' } };
  }
  const nextOpenReason = result === 'success' ? null : state.openReason;
  return {
    ...state,
    openReason: nextOpenReason,
    smallEdit: EMPTY_SMALL_EDIT,
    unusedWindows: state.unusedWindows + 1,
  };
}

function reduceLaneChanges(
  state: GateState,
  result: 'success' | 'no-result',
  startedAt: number,
): GateState {
  if (result === 'no-result') {
    return { ...state, openReason: { kind: 'lane-no-result' } };
  }
  if (state.openReason === null) {
    return state;
  }
  const editedSinceStart =
    state.lastEditAt !== null && state.lastEditAt > startedAt;
  return editedSinceStart ? state : { ...state, openReason: null };
}

function reduceEditDone(
  state: GateState,
  toolUseId: string,
  at: number,
): GateState {
  const lastEditAt =
    state.lastEditAt === null ? at : Math.max(state.lastEditAt, at);
  const reservation = state.reservations.find((r) => r.toolUseId === toolUseId);
  if (reservation === undefined) {
    return { ...state, lastEditAt };
  }

  const remaining = state.reservations.filter((r) => r.toolUseId !== toolUseId);
  if (reservation.via === 'small-edit') {
    return {
      ...state,
      lastEditAt,
      reservations: remaining,
      smallEdit: {
        files: mergeUnique(state.smallEdit.files, reservation.files),
        calls: state.smallEdit.calls + 1,
        lines: state.smallEdit.lines + reservation.lines,
      },
    };
  }

  const existingIdx = state.settledWindows.findIndex(
    (w) => w.id === reservation.windowId,
  );
  if (existingIdx >= 0) {
    const settledWindows = state.settledWindows.map((w, idx) =>
      idx === existingIdx
        ? {
            ...w,
            files: mergeUnique(w.files, reservation.files),
            lines: w.lines + reservation.lines,
          }
        : w,
    );
    return { ...state, lastEditAt, reservations: remaining, settledWindows };
  }

  return {
    ...state,
    lastEditAt,
    reservations: remaining,
    unusedWindows: Math.max(0, state.unusedWindows - 1),
    settledWindows: [
      ...state.settledWindows,
      {
        id: reservation.windowId,
        files: reservation.files,
        lines: reservation.lines,
      },
    ],
  };
}

function releaseReservation(state: GateState, toolUseId: string): GateState {
  const hasReservation = state.reservations.some(
    (r) => r.toolUseId === toolUseId,
  );
  if (!hasReservation) {
    return state;
  }
  return {
    ...state,
    reservations: state.reservations.filter((r) => r.toolUseId !== toolUseId),
  };
}

function checkSmallEdit(
  state: GateState,
  files: readonly string[],
  lines: number,
): EditRefusal | null {
  let effectiveFiles = state.smallEdit.files;
  let effectiveCalls = state.smallEdit.calls;
  let effectiveLines = state.smallEdit.lines;

  for (const r of state.reservations) {
    if (r.via === 'small-edit') {
      effectiveFiles = mergeUnique(effectiveFiles, r.files);
      effectiveCalls += 1;
      effectiveLines += r.lines;
    }
  }

  const combinedFiles = mergeUnique(effectiveFiles, files);
  if (combinedFiles.length > SMALL_EDIT.files) {
    return 'second-file';
  }
  if (effectiveCalls + 1 > SMALL_EDIT.calls) {
    return 'calls';
  }
  if (effectiveLines + lines > SMALL_EDIT.lines) {
    return 'lines';
  }
  return null;
}

function tryRepairWindow(
  state: GateState,
  toolUseId: string,
  files: readonly string[],
  lines: number,
  smallFailure: EditRefusal,
): { state: GateState; decision: EditDecision } {
  const current = currentRepairWindow(state);
  if (current !== null && fitsInWindow(current, files, lines)) {
    return {
      state: {
        ...state,
        reservations: [
          ...state.reservations,
          { toolUseId, via: 'repair', windowId: current.id, files, lines },
        ],
      },
      decision: { allow: true, via: 'repair' },
    };
  }

  if (availableNewWindows(state) > 0) {
    if (lines > REPAIR_WINDOW.lines) {
      return { state, decision: { allow: false, refusal: 'lines' } };
    }
    if (files.length > REPAIR_WINDOW.files) {
      return { state, decision: { allow: false, refusal: 'second-file' } };
    }
    const windowId = state.nextWindowId;
    return {
      state: {
        ...state,
        nextWindowId: windowId + 1,
        reservations: [
          ...state.reservations,
          { toolUseId, via: 'repair', windowId, files, lines },
        ],
      },
      decision: { allow: true, via: 'repair' },
    };
  }

  if (current === null) {
    return { state, decision: { allow: false, refusal: smallFailure } };
  }
  if (lines > REPAIR_WINDOW.lines) {
    return { state, decision: { allow: false, refusal: 'lines' } };
  }
  if (files.length > REPAIR_WINDOW.files) {
    return { state, decision: { allow: false, refusal: 'second-file' } };
  }
  return { state, decision: { allow: false, refusal: 'repair-used' } };
}

function currentRepairWindow(state: GateState): RepairWindowUsage | null {
  const windows = new Map<number, RepairWindowUsage>();
  for (const w of state.settledWindows) {
    windows.set(w.id, w);
  }
  for (const r of state.reservations) {
    if (r.via !== 'repair') {
      continue;
    }
    const existing = windows.get(r.windowId);
    if (existing !== undefined) {
      windows.set(r.windowId, {
        id: r.windowId,
        files: mergeUnique(existing.files, r.files),
        lines: existing.lines + r.lines,
      });
    } else {
      windows.set(r.windowId, {
        id: r.windowId,
        files: r.files,
        lines: r.lines,
      });
    }
  }
  let latest: RepairWindowUsage | null = null;
  for (const w of windows.values()) {
    if (latest === null || w.id > latest.id) {
      latest = w;
    }
  }
  return latest;
}

function availableNewWindows(state: GateState): number {
  const settledIds = new Set(state.settledWindows.map((w) => w.id));
  const pendingNewIds = new Set<number>();
  for (const r of state.reservations) {
    if (r.via === 'repair' && !settledIds.has(r.windowId)) {
      pendingNewIds.add(r.windowId);
    }
  }
  return Math.max(0, state.unusedWindows - pendingNewIds.size);
}

function fitsInWindow(
  window: RepairWindowUsage,
  files: readonly string[],
  lines: number,
): boolean {
  const combinedFiles = mergeUnique(window.files, files);
  return (
    combinedFiles.length <= REPAIR_WINDOW.files &&
    window.lines + lines <= REPAIR_WINDOW.lines
  );
}

function keepOpenRepairWindows(
  settledWindows: readonly RepairWindowUsage[],
): readonly RepairWindowUsage[] {
  if (settledWindows.length === 0) {
    return settledWindows;
  }
  let latest = settledWindows[0];
  for (let i = 1; i < settledWindows.length; i++) {
    if (settledWindows[i].id > latest.id) {
      latest = settledWindows[i];
    }
  }
  return latest.lines < REPAIR_WINDOW.lines ? [latest] : [];
}

function uniqueStrings(items: readonly string[]): readonly string[] {
  return Array.from(new Set(items));
}

function mergeUnique(
  a: readonly string[],
  b: readonly string[],
): readonly string[] {
  if (b.length === 0) {
    return a;
  }
  const set = new Set(a);
  for (const item of b) {
    set.add(item);
  }
  return Array.from(set);
}

function normalizeLines(lines: number): number {
  return Number.isFinite(lines) && lines > 0 ? lines : 0;
}
