import type {
  DesktopCapabilities,
  DesktopControlPort,
  DesktopOperation,
  OperationCapability,
  Result,
} from '@ptah-extension/desktop-control-contracts';
import { CapabilityFirstDesktopPort } from './capability-first-port';
import { formatUnsupportedReason } from './messages';
import { DESKTOP_OPERATIONS } from './operations';
import { toSessionHandle } from './session-handle';

const session = toSessionHandle('capability-first-session');

function capabilities(
  supported: ReadonlySet<DesktopOperation>,
): DesktopCapabilities {
  const operations = {} as Record<DesktopOperation, OperationCapability>;
  for (const op of DESKTOP_OPERATIONS) {
    operations[op] = supported.has(op)
      ? { supported: true }
      : {
          supported: false,
          category: 'no-backend',
          reason: formatUnsupportedReason('no-backend', 'linux'),
        };
  }
  return { platform: 'linux', operations };
}

function fakePort(supported: ReadonlySet<DesktopOperation>) {
  const ok = async (): Promise<Result<void>> => ({
    ok: true,
    value: undefined,
  });
  return {
    getCapabilities: jest.fn(async () => capabilities(supported)),
    listMonitors: jest.fn(async () => ({ ok: true as const, value: [] })),
    captureScreen: jest.fn(),
    captureRegion: jest.fn(),
    movePointer: jest.fn(ok),
    click: jest.fn(ok),
    scroll: jest.fn(ok),
    drag: jest.fn(ok),
    pressKeys: jest.fn(ok),
    typeText: jest.fn(ok),
  } satisfies DesktopControlPort;
}

describe('CapabilityFirstDesktopPort', () => {
  it('answers unsupported without calling the wrapped operation', async () => {
    const inner = fakePort(new Set());
    const port = new CapabilityFirstDesktopPort(inner);

    const results = [
      await port.listMonitors(session),
      await port.captureScreen(session, { monitorId: 'm00000000' }),
      await port.captureRegion(session, {
        monitorId: 'm00000000',
        region: { x: 0, y: 0, width: 1, height: 1 },
      }),
      await port.movePointer(session, { point: { x: 1, y: 1 } }),
      await port.click(session, { button: 'left', clickCount: 1 }),
      await port.scroll(session, { deltaX: 0, deltaY: 1 }),
      await port.drag(session, {
        button: 'left',
        path: [
          { x: 0, y: 0 },
          { x: 1, y: 1 },
        ],
      }),
      await port.pressKeys(session, { keys: ['Enter'] }),
      await port.typeText(session, { text: 'a' }),
    ];

    expect(
      results.map((result) => (result.ok ? 'ok' : result.error.code)),
    ).toEqual(DESKTOP_OPERATIONS.map(() => 'unsupported'));
    expect(
      results.map((result) => !result.ok && result.error.operation),
    ).toEqual([...DESKTOP_OPERATIONS]);
    for (const result of results) {
      if (!result.ok) {
        expect(result.error.message).toBe(
          formatUnsupportedReason('no-backend', 'linux'),
        );
      }
    }
    for (const op of DESKTOP_OPERATIONS) {
      expect(inner[op]).not.toHaveBeenCalled();
    }
  });

  it('passes a supported operation and its arguments to the wrapped port', async () => {
    const inner = fakePort(
      new Set<DesktopOperation>(['click', 'listMonitors']),
    );
    const port = new CapabilityFirstDesktopPort(inner);

    await expect(
      port.click(session, { button: 'right', clickCount: 2 }),
    ).resolves.toEqual({ ok: true, value: undefined });
    expect(inner.click).toHaveBeenCalledWith(session, {
      button: 'right',
      clickCount: 2,
    });
    await expect(port.listMonitors(session)).resolves.toEqual({
      ok: true,
      value: [],
    });

    const scrolled = await port.scroll(session, { deltaX: 0, deltaY: 1 });
    expect(scrolled.ok).toBe(false);
    expect(inner.scroll).not.toHaveBeenCalled();
  });

  it('reports the capabilities of the wrapped port', async () => {
    const inner = fakePort(new Set<DesktopOperation>(['typeText']));
    const port = new CapabilityFirstDesktopPort(inner);

    await expect(port.getCapabilities()).resolves.toEqual(
      capabilities(new Set<DesktopOperation>(['typeText'])),
    );
  });
});
