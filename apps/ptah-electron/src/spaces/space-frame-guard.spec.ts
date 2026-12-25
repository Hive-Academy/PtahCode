import type { WebContents } from 'electron';
import { createSpaceFrameGuard } from './space-frame-guard';
import type { SpaceDocumentSource } from './space-document-source';

const HOST = 'a'.repeat(26);
const KEY = 'b'.repeat(16);
const SPACE_URL = `ptah-space://${HOST}/s/${KEY}/index.html`;
const OTHER_URL = `ptah-space://${'c'.repeat(26)}/s/${KEY}/index.html`;

interface FakeFrame {
  frameTreeNodeId: number;
  url: string;
  parent: FakeFrame | null;
}

const frames = new Map<number, FakeFrame>();
jest.mock('electron', () => ({
  webFrameMain: {
    fromId: (_processId: number, routingId: number) => frames.get(routingId),
  },
}));

describe('Space frame guard', () => {
  const shell: FakeFrame = {
    frameTreeNodeId: 1,
    url: 'file:///app/index.html',
    parent: null,
  };
  let listeners: Record<string, (...args: unknown[]) => void>;
  let torn: string[];
  let open: boolean;
  let guard: ReturnType<typeof createSpaceFrameGuard>;

  const frame = (id: number, url = ''): FakeFrame => {
    const value = { frameTreeNodeId: id, url, parent: shell };
    frames.set(id, value);
    return value;
  };
  const navigate = (
    url: string,
    target: FakeFrame,
    initiator: FakeFrame | null = shell,
  ) =>
    guard.decide({
      url,
      isMainFrame: false,
      frame: target,
      initiator,
    } as never);
  const commit = (url: string, id: number, code = 200) =>
    listeners['did-frame-navigate']({}, url, code, 'OK', false, 9, id);
  const fail = (url: string, id: number) =>
    listeners['did-fail-load']({}, -30, 'blocked', url, false, 9, id);

  beforeEach(() => {
    frames.clear();
    listeners = {};
    torn = [];
    open = true;
    const source: SpaceDocumentSource = {
      isOpen: () => open,
      take: () => null,
      notifyTeardown: (host, spaceKey) => torn.push(`${host}/${spaceKey}`),
    };
    guard = createSpaceFrameGuard(
      {
        mainFrame: shell,
        on: (name: string, listener: (...args: unknown[]) => void) => {
          listeners[name] = listener;
        },
      } as unknown as WebContents,
      source,
    );
  });

  it.each(['', 'about:blank'])(
    'allows the first mount from the shell into an empty frame (%j)',
    (url) => {
      expect(navigate(SPACE_URL, frame(2, url))).toBe('allow');
    },
  );

  it('leaves a navigation that has no Space part to the shell rules', () => {
    expect(navigate('ptah-artifact://x/index.html', frame(2))).toBe('pass');
  });

  it('denies a child frame navigation with no frame', () => {
    expect(
      guard.decide({
        url: 'blob:file:///1',
        isMainFrame: false,
        frame: null,
        initiator: null,
      } as never),
    ).toBe('deny');
  });

  it('denies a mount with no open document', () => {
    open = false;
    expect(navigate(SPACE_URL, frame(2))).toBe('deny');
  });

  it('denies a mount that is not an exact document URL', () => {
    expect(navigate(`${SPACE_URL}?a=1`, frame(2))).toBe('deny');
  });

  it('denies a mount that another frame starts', () => {
    const other = frame(3, 'file:///other');
    expect(navigate(SPACE_URL, frame(2), other)).toBe('deny');
    expect(navigate(SPACE_URL, frame(4), null)).toBe('deny');
  });

  it('denies a mount into a nested frame', () => {
    const nested = { ...frame(3), parent: frame(2, 'file:///x') };
    expect(navigate(SPACE_URL, nested)).toBe('deny');
  });

  it('denies a mount in the top frame', () => {
    expect(guard.decide({ url: SPACE_URL, isMainFrame: true } as never)).toBe(
      'deny',
    );
  });

  it.each([
    SPACE_URL,
    OTHER_URL,
    'https://example.com/',
    'ptah-artifact://abcdefghijklmnop/index.html',
    'blob:file:///1',
  ])(
    'cancels %s from a frame that holds a Space and tears it down once',
    (url) => {
      const target = frame(2);
      navigate(SPACE_URL, target);
      commit(SPACE_URL, 2);
      target.url = SPACE_URL;

      expect(navigate(url, target, target)).toBe('deny');
      expect(navigate(url, target, target)).toBe('deny');
      expect(torn).toEqual([`${HOST}/${KEY}`]);
    },
  );

  it('cancels a navigation that a Space frame starts before its commit is seen', () => {
    const target = frame(2, SPACE_URL);

    expect(navigate(OTHER_URL, target, target)).toBe('deny');
    expect(torn).toEqual([`${HOST}/${KEY}`]);
  });

  it('cancels a shell change of the URL of a mounted Space frame', () => {
    const target = frame(2);
    commit(SPACE_URL, 2);

    expect(navigate(SPACE_URL, target, shell)).toBe('deny');
    expect(torn).toEqual([`${HOST}/${KEY}`]);
  });

  it.each([
    ['a second commit', () => commit('about:blank', 2)],
    ['a reload commit', () => commit(SPACE_URL, 2)],
    ['a failed load', () => fail('https://example.com/', 2)],
  ])('tears down on %s', (_name, act) => {
    frame(2);
    commit(SPACE_URL, 2);
    act();

    expect(torn).toEqual([`${HOST}/${KEY}`]);
  });

  it('tears down when the first commit is not a 200', () => {
    frame(2);
    commit(SPACE_URL, 2, 404);

    expect(torn).toEqual([`${HOST}/${KEY}`]);
  });

  it('ignores commits of the top frame and of other frames', () => {
    frame(2);
    listeners['did-frame-navigate']({}, SPACE_URL, 200, 'OK', true, 9, 2);
    commit('blob:file:///1', 2);
    commit('blob:file:///2', 2);

    expect(torn).toEqual([]);
  });
});
