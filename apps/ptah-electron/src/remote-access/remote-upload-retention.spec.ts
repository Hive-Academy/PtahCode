import {
  lstatSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'fs';
import { tmpdir } from 'os';
import { join, relative } from 'path';
import type { SdkAdapterTurnFailedEvent } from '@ptah-extension/agent-sdk';
import type { AgentMessageEnvelope } from '@ptah-extension/cli-agent-runtime';
import type {
  EnvelopeReopenResult,
  TurnStateObservation,
  UploadLivenessProbe,
} from '@ptah-extension/remote-access';
import {
  SessionId,
  type QueuedFollowUpStateChange,
  type TurnStateEvent,
} from '@ptah-extension/shared';
import {
  RemoteUploadRetention,
  type RetentionClaims,
  type RetentionSources,
} from './remote-upload-retention';

/** A bus that counts its live listeners. */
class FakeBus<T> {
  readonly listeners = new Set<(value: T) => void>();
  subscribe(listener: (value: T) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
  emit(value: T): void {
    for (const listener of [...this.listeners]) listener(value);
  }
}

type EnvelopeListener = Parameters<RetentionSources['envelopes']['subscribe']>[0];

const ROOT = '/data/remote-access/uploads';

function harness(
  options: {
    queueStates?: boolean;
    probe?: boolean;
    root?: string;
    resolveUploadPath?: (path: string) => Promise<string>;
  } = {},
) {
  const turnStates = new FakeBus<TurnStateObservation>();
  const queueStates = new FakeBus<QueuedFollowUpStateChange>();
  const turnFailures = new FakeBus<SdkAdapterTurnFailedEvent>();
  const envelopeListeners = new Set<EnvelopeListener>();
  const hasLiveClientMessage = jest.fn(() => false);
  let probe: UploadLivenessProbe | undefined;
  const reopenResult = jest.fn<EnvelopeReopenResult, []>(() => ({
    ok: true,
    charged: true,
  }));
  const ptahCliKeys = new Set<string>();
  const withdrawHeldFiles = jest.fn();
  const offHeldFiles = jest.fn();
  let heldFilesCheck:
    | ((files: readonly string[]) => Promise<boolean>)
    | undefined;
  const claims = {
    root: options.root ?? ROOT,
    observeTurnState: jest.fn(),
    observeQueueState: jest.fn(),
    observeTurnFailed: jest.fn(),
    observeEnvelopeTerminal: jest.fn(),
    observeEnvelopeReopened: jest.fn((_: unknown) => reopenResult()),
    useLivenessProbe: jest.fn((next: UploadLivenessProbe) => {
      probe = next;
      return () => {
        if (probe === next) probe = undefined;
      };
    }),
    resolveUploadPath: jest.fn(
      options.resolveUploadPath ?? ((path: string) => Promise.resolve(path)),
    ),
  } satisfies RetentionClaims;
  const adapter: RetentionSources['adapter'] = {
    ...(options.queueStates === false
      ? {}
      : {
          onQueuedFollowUpState: (listener) => queueStates.subscribe(listener),
        }),
    ...(options.probe === false ? {} : { hasLiveClientMessage }),
  };
  const sources: RetentionSources = {
    broadcaster: { onTurnState: (listener) => turnStates.subscribe(listener) },
    adapter,
    sdkAdapterEvents: {
      onTurnFailed: (listener) => turnFailures.subscribe(listener),
    },
    envelopes: {
      subscribe: (listener) => {
        envelopeListeners.add(listener);
        return () => envelopeListeners.delete(listener);
      },
    },
    lanes: {
      withdrawHeldFiles,
      useHeldFilesCheck: jest.fn(
        (check: (files: readonly string[]) => Promise<boolean>) => {
          heldFilesCheck = check;
          return offHeldFiles;
        },
      ),
    },
    ptahCliSessions: { isPtahCliSession: (id) => ptahCliKeys.has(id) },
  };
  return {
    turnStates,
    queueStates,
    turnFailures,
    envelopeListeners,
    hasLiveClientMessage,
    reopenResult,
    ptahCliKeys,
    withdrawHeldFiles,
    claims,
    sources,
    probe: () => probe,
    heldFilesCheck: () => heldFilesCheck,
    offHeldFiles,
  };
}

const SESSION = '3f2b8c1e-5a4d-4e6f-9b7a-1c2d3e4f5a6b';

function envelope(state: AgentMessageEnvelope['state']): AgentMessageEnvelope {
  // Only `id` and `state` are read; the rest of the record is irrelevant here.
  return { id: 'env-1', state } as AgentMessageEnvelope;
}

const turnEvent: TurnStateEvent = {
  id: 'evt-1',
  eventType: 'turn_state',
  messageId: 'turn-state-session-1',
  sessionId: 'session-1',
  timestamp: 1000,
  phase: 'idle',
  revision: 2,
  backgroundTasks: [],
  sessionCrons: [],
  terminalReason: null,
};

const failedEvent: SdkAdapterTurnFailedEvent = {
  sessionId: 'session-1',
  cwd: '/work',
  lastAssistantMessage: null,
  error: 'unknown',
  errorDetails: 'boom',
  terminalReason: null,
  timestamp: 1234,
  turnRevision: 3,
  source: 'hook',
};

describe('RemoteUploadRetention', () => {
  it('forwards each turn_state observation to the store unchanged', () => {
    const h = harness();
    new RemoteUploadRetention(h.sources, h.claims);
    const observation: TurnStateObservation = {
      tabId: 'tab-1',
      sessionId: 'session-1',
      event: turnEvent,
    };

    h.turnStates.emit(observation);

    expect(h.claims.observeTurnState).toHaveBeenCalledTimes(1);
    expect(h.claims.observeTurnState.mock.calls[0][0]).toBe(observation);
  });

  it('forwards each queued follow-up state change to the store unchanged', () => {
    const h = harness();
    new RemoteUploadRetention(h.sources, h.claims);
    const change: QueuedFollowUpStateChange = {
      sessionId: SessionId.from('3f2b8c1e-5a4d-4e6f-9b7a-1c2d3e4f5a6b'),
      clientMessageId: 'cm-1',
      state: 'failed',
      reason: 'Session ended',
    };

    h.queueStates.emit(change);

    expect(h.claims.observeQueueState).toHaveBeenCalledTimes(1);
    expect(h.claims.observeQueueState.mock.calls[0][0]).toBe(change);
  });

  it('forwards a turn failure as its session id and timestamp', () => {
    const h = harness();
    new RemoteUploadRetention(h.sources, h.claims);

    h.turnFailures.emit(failedEvent);

    expect(h.claims.observeTurnFailed).toHaveBeenCalledTimes(1);
    expect(h.claims.observeTurnFailed.mock.calls[0][0]).toStrictEqual({
      sessionId: 'session-1',
      timestamp: 1234,
    });
  });

  it('forwards lane envelope terminal and reopen events as id and state', () => {
    const h = harness();
    new RemoteUploadRetention(h.sources, h.claims);
    expect(h.envelopeListeners.size).toBe(1);
    const [listener] = [...h.envelopeListeners];

    listener.terminal?.(envelope('settled'));
    listener.reopened?.(envelope('not-started'));

    expect(h.claims.observeEnvelopeTerminal).toHaveBeenCalledWith({
      id: 'env-1',
      state: 'settled',
    });
    expect(h.claims.observeEnvelopeReopened).toHaveBeenCalledWith({
      id: 'env-1',
      state: 'not-started',
    });
  });

  it('answers the liveness probe from the agent adapter', () => {
    const h = harness();
    new RemoteUploadRetention(h.sources, h.claims);

    const probe = h.probe();
    expect(probe).toBeDefined();
    expect(probe?.(SESSION, 'cm-1')).toBe(false);
    expect(h.hasLiveClientMessage).toHaveBeenCalledWith(SESSION, 'cm-1');
  });

  it('gives no liveness answer without a probe or for a non-session id', () => {
    const h = harness({ probe: false });
    new RemoteUploadRetention(h.sources, h.claims);
    expect(h.probe()?.(SESSION, 'cm-1')).toBeUndefined();

    const withProbe = harness();
    new RemoteUploadRetention(withProbe.sources, withProbe.claims);
    expect(withProbe.probe()?.('tab-1', 'cm-1')).toBeUndefined();
    expect(withProbe.hasLiveClientMessage).not.toHaveBeenCalled();
  });

  it('gives no liveness answer for a Ptah CLI session, whose sends carry no id (C)', () => {
    const h = harness();
    h.ptahCliKeys.add(SESSION);
    new RemoteUploadRetention(h.sources, h.claims);

    expect(h.probe()?.(SESSION, 'cm-1')).toBeUndefined();
    expect(h.hasLiveClientMessage).not.toHaveBeenCalled();

    // Another, SDK-routed session still gets the adapter's answer.
    const other = '9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d';
    expect(h.probe()?.(other, 'cm-2')).toBe(false);
    expect(h.hasLiveClientMessage).toHaveBeenCalledWith(other, 'cm-2');
  });

  it('asks the SDK probe for an ordinary session even while a Ptah CLI tab is registered (C)', () => {
    const h = harness();
    h.ptahCliKeys.add('0d1e2f3a-4b5c-4d6e-8f7a-8b9c0d1e2f3a');
    new RemoteUploadRetention(h.sources, h.claims);

    // A definite "gone" stays reachable for a session no CLI tab owns.
    expect(h.probe()?.(SESSION, 'cm-1')).toBe(false);
    expect(h.hasLiveClientMessage).toHaveBeenCalledWith(SESSION, 'cm-1');
  });

  describe('Retry of an envelope whose claim is gone (E)', () => {
    function reopenWith(files: string[] | undefined, result: EnvelopeReopenResult) {
      const h = harness();
      h.reopenResult.mockReturnValue(result);
      new RemoteUploadRetention(h.sources, h.claims);
      const [listener] = [...h.envelopeListeners];
      listener.reopened?.({
        id: 'env-1',
        state: 'not-started',
        ...(files ? { turn: { files } } : {}),
      } as AgentMessageEnvelope);
      return h;
    }
    const gone = { ok: false, reason: 'gone' } as const;

    it('withdraws the files of a turn that names an evicted upload', () => {
      const h = reopenWith(['/work/notes.md', `${ROOT}/dev-1/u-1/report.pdf`], gone);
      expect(h.withdrawHeldFiles).toHaveBeenCalledWith('env-1');
    });

    it('leaves a desktop lane, whose files were never uploads, to retry', () => {
      const h = reopenWith(['/work/notes.md', `${ROOT}-other/x.txt`], gone);
      expect(h.withdrawHeldFiles).not.toHaveBeenCalled();
    });

    it('leaves a turn with no files, or one whose claim still holds them, to retry', () => {
      expect(reopenWith(undefined, gone).withdrawHeldFiles).not.toHaveBeenCalled();
      expect(
        reopenWith([`${ROOT}/dev-1/u-1/report.pdf`], { ok: true, charged: false })
          .withdrawHeldFiles,
      ).not.toHaveBeenCalled();
    });

    it('does not treat a path that climbs out of the uploads root as an upload', () => {
      const h = reopenWith([`${ROOT}/../secrets.txt`], gone);
      expect(h.withdrawHeldFiles).not.toHaveBeenCalled();
    });
  });

  describe('real file check for every Retry (E)', () => {
    let root: string;
    let outside: string;

    beforeEach(() => {
      root = mkdtempSync(join(tmpdir(), 'ptah-uploads-'));
      outside = mkdtempSync(join(tmpdir(), 'ptah-uploads-outside-'));
    });

    afterEach(() => {
      rmSync(root, { recursive: true, force: true });
      rmSync(outside, { recursive: true, force: true });
    });

    /**
     * Stand-in for the store's guard (covered in remote-upload-store.spec.ts):
     * refuses a path whose real path leaves its lexical place under the root,
     * which any symlinked component causes; a missing path rejects ENOENT.
     */
    async function resolveUploadPath(path: string): Promise<string> {
      const real = realpathSync(path);
      if (real !== join(realpathSync(root), relative(root, path)))
        throw new Error('refused');
      return real;
    }

    function installedCheck(): (files: readonly string[]) => Promise<boolean> {
      const h = harness({ root, resolveUploadPath });
      new RemoteUploadRetention(h.sources, h.claims);
      const check = h.heldFilesCheck();
      if (!check) throw new Error('held-file check was not installed');
      return check;
    }

    function writeUpload(): string {
      mkdirSync(join(root, 'dev-1', 'u-1'), { recursive: true });
      const file = join(root, 'dev-1', 'u-1', 'report.pdf');
      writeFileSync(file, 'x');
      return file;
    }

    it('fails an upload the restart wipe removed', async () => {
      const check = installedCheck();
      await expect(check([join(root, 'dev-1', 'u-1', 'report.pdf')])).resolves.toBe(false);
    });

    it('passes an upload that is still on disk', async () => {
      const file = writeUpload();
      await expect(installedCheck()([file])).resolves.toBe(true);
    });

    it('does not gate desktop or provider-lane paths outside the uploads root', async () => {
      const check = installedCheck();
      await expect(
        check([join(tmpdir(), 'absent-ptah-desktop-file.md'), `${root}-other/x.txt`]),
      ).resolves.toBe(true);
    });

    it('does not treat a path that climbs out of the root as an upload', async () => {
      await expect(installedCheck()([`${root}/../secrets.txt`])).resolves.toBe(true);
    });

    it('fails an upload path that is not a regular file', async () => {
      const dir = join(root, 'dev-1', 'u-1', 'report.pdf');
      mkdirSync(dir, { recursive: true });
      await expect(installedCheck()([dir])).resolves.toBe(false);
    });

    it('fails a list with one present and one missing upload', async () => {
      const file = writeUpload();
      await expect(
        installedCheck()([file, join(root, 'dev-1', 'u-2', 'gone.txt')]),
      ).resolves.toBe(false);
    });

    it('fails an upload whose device directory was swapped for a symlink to a same-named file', async () => {
      mkdirSync(join(outside, 'u-1'), { recursive: true });
      writeFileSync(join(outside, 'u-1', 'report.pdf'), 'replacement');
      symlinkSync(outside, join(root, 'dev-1'), 'dir');
      const file = join(root, 'dev-1', 'u-1', 'report.pdf');
      // A leaf-only lstat follows the swapped ancestor and sees a regular file.
      expect(lstatSync(file).isFile()).toBe(true);
      await expect(installedCheck()([file])).resolves.toBe(false);
    });
  });

  it('detaches every subscription and the liveness probe on dispose', () => {
    const h = harness();
    const retention = new RemoteUploadRetention(h.sources, h.claims);
    expect(h.turnStates.listeners.size).toBe(1);
    expect(h.queueStates.listeners.size).toBe(1);
    expect(h.turnFailures.listeners.size).toBe(1);

    retention.dispose();

    expect(h.turnStates.listeners.size).toBe(0);
    expect(h.queueStates.listeners.size).toBe(0);
    expect(h.turnFailures.listeners.size).toBe(0);
    expect(h.envelopeListeners.size).toBe(0);
    expect(h.probe()).toBeUndefined();
    expect(h.offHeldFiles).toHaveBeenCalledTimes(1);
    h.turnStates.emit({ tabId: 'tab-1', sessionId: 'session-1', event: turnEvent });
    h.turnFailures.emit(failedEvent);
    expect(h.claims.observeTurnState).not.toHaveBeenCalled();
    expect(h.claims.observeTurnFailed).not.toHaveBeenCalled();
  });

  it('is idempotent on a second dispose', () => {
    const h = harness();
    const retention = new RemoteUploadRetention(h.sources, h.claims);

    retention.dispose();

    expect(() => retention.dispose()).not.toThrow();
    expect(h.turnStates.listeners.size).toBe(0);
  });

  it('tolerates an adapter without queued follow-up states', () => {
    const h = harness({ queueStates: false });
    let retention: RemoteUploadRetention | undefined;

    expect(() => {
      retention = new RemoteUploadRetention(h.sources, h.claims);
    }).not.toThrow();
    expect(h.turnStates.listeners.size).toBe(1);
    expect(h.turnFailures.listeners.size).toBe(1);
    expect(h.probe()).toBeDefined();

    expect(() => retention?.dispose()).not.toThrow();
    expect(h.turnStates.listeners.size).toBe(0);
    expect(h.turnFailures.listeners.size).toBe(0);
    expect(h.probe()).toBeUndefined();
  });
});
