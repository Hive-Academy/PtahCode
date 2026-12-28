import { signal, type Provider } from '@angular/core';
import { TabManagerService } from '@ptah-extension/chat-state';
import { ClaudeRpcService } from '@ptah-extension/core';
import type {
  ProjectDecision,
  ProjectPart,
  ProjectState,
} from '@ptah-extension/shared';
import {
  applyOutbox,
  choiceFingerprint,
  emptyOutboxRecord,
  type OutboxRecord,
  type ProjectView,
} from '../state/apply-outbox';

/** Plain data and providers for the section specs. No jest globals: the lib build compiles this file. */

export const ROOT = '/work/app';
export const STATE_ID = '3f1c2d4e-5a6b-4c7d-8e9f-0a1b2c3d4e5f';

export function makeDecision(
  over: Partial<ProjectDecision> = {},
): ProjectDecision {
  return {
    id: 'auth',
    title: 'How do people sign in?',
    explain: 'x',
    expensive: true,
    affects: [],
    options: [
      {
        id: 'sso',
        label: 'Single sign-on',
        description: 'a',
        costNow: 'x',
        costLater: 'y',
      },
      {
        id: 'pw',
        label: 'Passwords',
        description: 'b',
        costNow: 'x',
        costLater: 'y',
      },
    ],
    status: 'open',
    source: 'agent',
    ...over,
  };
}

export function makePart(over: Partial<ProjectPart> = {}): ProjectPart {
  return {
    id: 'api',
    name: 'API',
    class: 'build',
    role: 'Serves the data.',
    talksTo: [],
    removable: true,
    included: true,
    color: 'c1',
    glyph: 'A',
    grid: { col: 1, row: 1 },
    source: 'agent',
    ...over,
  };
}

export function makeState(over: Partial<ProjectState> = {}): ProjectState {
  return {
    schemaVersion: 1,
    stateId: STATE_ID,
    revision: 1,
    updatedAt: '2026-01-01T00:00:00.000Z',
    stage: { index: 1, total: 4, label: 'Brief' },
    status: 'waiting',
    facts: [],
    groups: [],
    parts: [makePart()],
    decisions: [makeDecision()],
    questions: [],
    roadmap: [],
    gate: { briefConfirmed: true, created: false },
    ...over,
  };
}

export function viewOf(
  state: ProjectState,
  record: OutboxRecord = emptyOutboxRecord(),
): ProjectView {
  return applyOutbox(state, record);
}

/** A record with the confirmations the real outbox writes: the id and the fingerprint. */
export function confirmedRecord(
  state: ProjectState,
  confirmations: Record<string, string>,
): OutboxRecord {
  const confirmationFingerprints: Record<string, string> = {};
  for (const [id, optionId] of Object.entries(confirmations)) {
    const decision = state.decisions.find((item) => item.id === id);
    const option = decision?.options.find((item) => item.id === optionId);
    if (decision && option) {
      confirmationFingerprints[id] = choiceFingerprint(decision, option);
    }
  }
  return { ...emptyOutboxRecord(state.stateId), confirmations, confirmationFingerprints };
}

/** Stand-ins for the host and the tabs, so the real outbox and store can run. */
export function outboxTestProviders(): Provider[] {
  return [
    {
      provide: ClaudeRpcService,
      useValue: { call: () => Promise.resolve({ success: false }) },
    },
    {
      provide: TabManagerService,
      useValue: {
        tabs: signal<unknown[]>([]).asReadonly(),
        findTabByIdAcrossWorkspaces: () => undefined,
      },
    },
  ];
}
