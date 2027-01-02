import type {
  AskUserQuestionRequest,
  PermissionRequest,
} from '@ptah-extension/shared';
import {
  orchestratorAgent,
  type SessionAgent,
} from '../session-agents/session-agent-roster';
import { mergeInspectorRequests } from './session-inspector-requests';

const PERMISSION: PermissionRequest = {
  id: 'permission-1',
  toolName: 'Bash',
  toolInput: { command: 'git status' },
  timestamp: 1,
  description: 'Show the status',
  timeoutAt: 0,
};

const QUESTION: AskUserQuestionRequest = {
  id: 'question-1',
  toolName: 'AskUserQuestion',
  questions: [
    { question: 'Continue?', header: 'Next', options: [], multiSelect: false },
  ],
  timestamp: 2,
  timeoutAt: 0,
};

function owners(roster: readonly SessionAgent[]) {
  return mergeInspectorRequests({
    permissions: [PERMISSION],
    questions: [QUESTION],
    lanes: [],
    roster,
  }).map(({ requestId, ownerKey, ownerName }) => ({
    requestId,
    ownerKey,
    ownerName,
  }));
}

describe('mergeInspectorRequests', () => {
  it('names the main agent of the roster as the owner of an unowned request', () => {
    expect(owners([orchestratorAgent(null, [], 'Reviewer')])).toEqual([
      {
        requestId: 'permission-1',
        ownerKey: 'orchestrator',
        ownerName: 'Reviewer',
      },
      {
        requestId: 'question-1',
        ownerKey: 'orchestrator',
        ownerName: 'Reviewer',
      },
    ]);
  });

  it('falls back to "Orchestrator" when the roster has no main agent', () => {
    expect(owners([]).map((entry) => entry.ownerName)).toEqual([
      'Orchestrator',
      'Orchestrator',
    ]);
  });
});
