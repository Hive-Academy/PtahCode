/**
 * The session list reads the connection of a Codex row from
 * `getForWorkspace`. A legacy `openai-codex` binding with API evidence must
 * already arrive there as `codex-api` (TASK_2027_045).
 */
import 'reflect-metadata';
import type { Logger } from '@ptah-extension/vscode-core';
import {
  createMockSessionRecordRepository,
  createMockStateStorage,
} from '@ptah-extension/platform-core/testing';
import { SessionId } from '@ptah-extension/shared';
import { createMockLogger } from '@ptah-extension/shared/testing';
import { CodexSessionUsageOwner } from './codex-app-server/codex-session-usage-owner';
import {
  SessionMetadataStore,
  toSessionRecordInput,
  type SessionMetadata,
} from './session-metadata-store';

const WORKSPACE = '/workspace/codex-project';
const SESSION_ID = SessionId.from('11111111-2222-4333-8444-555555555555');
const CHECKPOINT = new CodexSessionUsageOwner(
  SESSION_ID,
  'native-root',
).serialize();
const LEGACY: SessionMetadata = {
  sessionId: SESSION_ID,
  workspaceId: WORKSPACE,
  name: 'legacy',
  createdAt: 1,
  lastActiveAt: 2,
  totalCost: null,
  totalTokens: { input: 0, output: 0 },
  providerId: 'openai-codex',
  codexExecution: {
    version: 1,
    sessionId: SESSION_ID,
    runtime: 'codex-app-server',
    providerId: 'openai-codex',
    workspaceId: WORKSPACE,
    codex: { normalizedHome: '/home/codex' },
  },
};

describe('SessionMetadataStore Codex connection in the workspace list', () => {
  const cases: [string, Partial<SessionMetadata>, string][] = [
    ['no evidence', {}, 'openai-codex'],
    ['a credential kind', { credentialKind: 'api-key' }, 'codex-api'],
    [
      'a creation seed',
      {
        providerSessionSeed: {
          providerId: 'openai-codex',
          billingMode: 'api-key',
        },
      },
      'codex-api',
    ],
    ['recorded billing', { recordedBillingModes: ['api-key'] }, 'codex-api'],
    [
      'a usage checkpoint',
      { codexUsageCheckpoint: { ...CHECKPOINT, billingMode: 'api-key' } },
      'codex-api',
    ],
  ];

  it.each(cases)(
    'reads a legacy binding with %s',
    async (_name, evidence, providerId) => {
      const records = createMockSessionRecordRepository();
      await records.upsert(toSessionRecordInput({ ...LEGACY, ...evidence }));
      const store = new SessionMetadataStore(
        createMockStateStorage(),
        createMockLogger() as unknown as Logger,
        records,
      );

      const [row] = await store.getForWorkspace(WORKSPACE);

      expect(row).toMatchObject({
        providerId,
        codexExecution: { providerId },
      });
    },
  );
});
