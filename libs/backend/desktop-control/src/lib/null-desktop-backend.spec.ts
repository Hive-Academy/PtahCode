import type {
  DesktopApprovalGuardProbe,
  DesktopAuditWriter,
  DesktopGrantSource,
  DesktopPlatform,
} from '@ptah-extension/desktop-control-contracts';
import { DesktopControlService } from './desktop-control.service';
import { DesktopGrantService } from './desktop-grant.service';
import { NullDesktopBackend } from './null-desktop-backend';
import { DESKTOP_OPERATIONS } from './operations';
import { toSessionHandle } from './session-handle';

const DESKTOP_SOURCE: DesktopGrantSource = { kind: 'desktop' };
const READY_PROBE: DesktopApprovalGuardProbe = { isReady: () => true };

function createNoopAuditLog(): DesktopAuditWriter {
  return {
    append: async () => undefined,
  };
}

describe('NullDesktopBackend', () => {
  const session = toSessionHandle('session-1');

  it('reports no-backend for every DesktopOperation', async () => {
    const backend = new NullDesktopBackend();
    const caps = await backend.getCapabilities();
    expect(Object.keys(caps)).toHaveLength(DESKTOP_OPERATIONS.length);
    for (const op of DESKTOP_OPERATIONS) {
      expect(caps[op]).toBe('no-backend');
    }
  });

  it('returns unsupported for every backend operation', async () => {
    const backend = new NullDesktopBackend();
    const dummyMonitor = {
      nativeId: 'n0',
      isPrimary: true,
      bounds: { x: 0, y: 0, width: 100, height: 100 },
      physicalSize: { width: 100, height: 100 },
      scaleFactor: 1,
    };

    const results = await Promise.all([
      backend.listMonitors(session),
      backend.captureScreen(session, dummyMonitor),
      backend.captureRegion(session, dummyMonitor, {
        x: 0,
        y: 0,
        width: 10,
        height: 10,
      }),
      backend.movePointer(session, { point: { x: 1, y: 1 } }, [dummyMonitor]),
      backend.click(session, { button: 'left', clickCount: 1 }),
      backend.scroll(session, { deltaX: 0, deltaY: 10 }),
      backend.drag(
        session,
        {
          button: 'left',
          path: [
            { x: 0, y: 0 },
            { x: 10, y: 10 },
          ],
        },
        [dummyMonitor],
      ),
      backend.pressKeys(session, { keys: ['Enter'] }),
      backend.typeText(session, { text: 'hi' }),
    ]);

    expect(results).toHaveLength(DESKTOP_OPERATIONS.length);
    for (const res of results) {
      expect(res).toEqual({ ok: false, code: 'unsupported' });
    }

    expect(await backend.readActiveWindow()).toEqual({
      ok: false,
      code: 'unsupported',
    });
    expect(await backend.closeSession(session)).toEqual({
      ok: true,
      value: undefined,
    });
    expect(await backend.drainInput(session)).toEqual({
      ok: true,
      value: undefined,
    });
  });

  describe.each<DesktopPlatform>(['linux', 'win32', 'darwin', 'other'])(
    'with DesktopControlService on platform %s',
    (platform) => {
      it('returns nine no-backend capabilities with non-blank host reasons and unsupported results', async () => {
        const backend = new NullDesktopBackend();
        const auditLog = createNoopAuditLog();
        const grantService = new DesktopGrantService({
          backend,
          approvalGuardProbe: READY_PROBE,
          auditLog,
        });
        const challenge = grantService.requestChallenge(
          { session, sessionGeneration: 1, classes: ['capture', 'input'] },
          DESKTOP_SOURCE,
        );
        if (!challenge.ok) throw new Error(challenge.refusal.reason);
        const answer = grantService.answerChallenge(
          {
            challengeId: challenge.value.challengeId,
            session,
            sessionGeneration: 1,
            classes: ['capture', 'input'],
            epoch: challenge.value.epoch,
          },
          DESKTOP_SOURCE,
        );
        if (!answer.ok) throw new Error(answer.refusal.reason);

        const service = new DesktopControlService(
          backend,
          platform,
          grantService.asGate(),
          {
            auditLog,
            getSessionGeneration: (s) => grantService.getSessionGeneration(s),
          },
        );
        const caps = await service.getCapabilities();
        expect(caps.platform).toBe(platform);
        expect(Object.keys(caps.operations)).toHaveLength(9);

        for (const op of DESKTOP_OPERATIONS) {
          const cap = caps.operations[op];
          expect(cap.supported).toBe(false);
          if (!cap.supported) {
            expect(cap.category).toBe('no-backend');
            expect(cap.reason.trim().length).toBeGreaterThan(0);
          }
        }

        const results = await Promise.all([
          service.listMonitors(session),
          service.captureScreen(session, { monitorId: 'm00000000' }),
          service.captureRegion(session, {
            monitorId: 'm00000000',
            region: { x: 0, y: 0, width: 10, height: 10 },
          }),
          service.movePointer(session, { point: { x: 1, y: 1 } }),
          service.click(session, { button: 'left', clickCount: 1 }),
          service.scroll(session, { deltaX: 0, deltaY: 10 }),
          service.drag(session, {
            button: 'left',
            path: [
              { x: 0, y: 0 },
              { x: 10, y: 10 },
            ],
          }),
          service.pressKeys(session, { keys: ['Enter'] }),
          service.typeText(session, { text: 'hi' }),
        ]);

        results.forEach((res, idx) => {
          expect(res.ok).toBe(false);
          if (!res.ok) {
            expect(res.error.code).toBe('unsupported');
            expect(res.error.operation).toBe(DESKTOP_OPERATIONS[idx]);
            expect(res.error.message.trim().length).toBeGreaterThan(0);
          }
        });
      });
    },
  );
});
