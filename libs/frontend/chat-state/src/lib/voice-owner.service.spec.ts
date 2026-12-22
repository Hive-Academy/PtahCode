import {
  VOICE_RELEASE_TIMEOUT_MS,
  VoiceOwnerService,
  type VoiceClaim,
  type VoiceControls,
} from './voice-owner.service';

const listening = { state: 'listening', micOpen: true, muted: false } as const;

function controls(release: VoiceControls['release'] = async () => undefined) {
  return { toggleMute: jest.fn(), release: jest.fn(release) };
}

function tokenOf(claim: VoiceClaim): string {
  if (!claim.ok) throw new Error(`claim refused: ${claim.reason}`);
  return claim.token;
}

describe('VoiceOwnerService', () => {
  let voice: VoiceOwnerService;
  let warn: jest.SpyInstance;

  beforeEach(() => {
    voice = new VoiceOwnerService();
    warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
  });
  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it('starts with no owner and stores nothing', async () => {
    const write = jest.spyOn(Storage.prototype, 'setItem');
    expect(voice.owner()).toBeNull();
    const token = tokenOf(await voice.claim('chat', 'a', controls()));
    expect(voice.owner()).toEqual({ surface: 'chat', tabId: 'a', token });
    await voice.release(token, 'user');
    expect(voice.owner()).toBeNull();
    expect(write).not.toHaveBeenCalled();
  });

  it('returns the same token when the owner claims again', async () => {
    const own = controls();
    const first = await voice.claim('chat', 'a', own);
    const recreated = controls();
    expect(await voice.claim('chat', 'a', recreated)).toEqual(first);
    voice.stop();
    expect(recreated.release).toHaveBeenCalledWith('user');
    expect(own.release).not.toHaveBeenCalled();
  });

  it.each([
    ['command-center', 'root', 'chat', 'a'],
    ['chat', 'a', 'command-center', 'root'],
    ['chat', 'a', 'chat', 'b'],
  ] as const)(
    'hands %s %s over to %s %s only after its release',
    async (fromSurface, fromTab, toSurface, toTab) => {
      let finish: () => void = () => undefined;
      const first = controls(() => new Promise((r) => (finish = r)));
      const old = tokenOf(await voice.claim(fromSurface, fromTab, first));
      voice.publishPresence(old, listening);

      const next = voice.claim(toSurface, toTab, controls());
      expect(first.release).toHaveBeenCalledWith('preempted');
      expect(voice.isOwner(old)).toBe(false);
      expect(voice.presence()).toBeNull();
      expect(voice.owner()).toBeNull();
      expect(voice.handingOver()).toBe(true);

      finish();
      const token = tokenOf(await next);
      expect(voice.owner()).toEqual({
        surface: toSurface,
        tabId: toTab,
        token,
      });
      expect(voice.handingOver()).toBe(false);
    },
  );

  it('ignores every call that carries a stale token', async () => {
    const old = tokenOf(await voice.claim('chat', 'a', controls()));
    const own = controls();
    const token = tokenOf(await voice.claim('chat', 'b', own));
    voice.publishPresence(token, listening);

    voice.publishPresence(old, null);
    voice.rebind(old, 'c');
    await voice.release(old, 'user');

    expect(own.release).not.toHaveBeenCalled();
    expect(voice.isOwner(old)).toBe(false);
    expect(voice.owner()?.tabId).toBe('b');
    expect(voice.presence()).toEqual({
      ...listening,
      ownerTabId: 'b',
      surface: 'chat',
    });
  });

  it('still hands over when the release rejects or throws', async () => {
    await voice.claim(
      'chat',
      'a',
      controls(async () => {
        throw new Error('rejected');
      }),
    );
    await voice.claim(
      'chat',
      'b',
      controls(() => {
        throw new Error('thrown');
      }),
    );
    expect((await voice.claim('chat', 'c', controls())).ok).toBe(true);
    expect(voice.owner()?.tabId).toBe('c');
    expect(warn).toHaveBeenCalledTimes(2);
  });

  it('stops waiting for a release that hangs', async () => {
    jest.useFakeTimers();
    const old = tokenOf(
      await voice.claim(
        'chat',
        'a',
        controls(() => new Promise(() => undefined)),
      ),
    );
    const next = voice.claim('chat', 'b', controls());
    await jest.advanceTimersByTimeAsync(VOICE_RELEASE_TIMEOUT_MS - 1);
    expect(voice.owner()).toBeNull();
    await jest.advanceTimersByTimeAsync(1);
    expect((await next).ok).toBe(true);
    expect(voice.owner()?.tabId).toBe('b');
    expect(voice.isOwner(old)).toBe(false);
    expect(voice.handingOver()).toBe(false);
  });

  it('runs one release when it is requested twice', async () => {
    let finish: () => void = () => undefined;
    const own = controls(() => new Promise((r) => (finish = r)));
    const token = tokenOf(await voice.claim('chat', 'a', own));
    const both = Promise.all([
      voice.release(token, 'preempted'),
      voice.release(token, 'user'),
    ]);
    finish();
    await both;
    expect(own.release).toHaveBeenCalledTimes(1);
  });

  it('gives the voice to the newest of several waiting claims', async () => {
    let finish: () => void = () => undefined;
    await voice.claim(
      'chat',
      'a',
      controls(() => new Promise((r) => (finish = r))),
    );
    const second = voice.claim('chat', 'b', controls());
    const third = voice.claim('command-center', 'root', controls());
    finish();
    expect(await second).toEqual({ ok: false, reason: 'superseded' });
    expect((await third).ok).toBe(true);
    expect(voice.owner()?.tabId).toBe('root');
    expect(voice.handingOver()).toBe(false);
  });

  it('routes the shared controls to the owner', async () => {
    voice.stop();
    voice.toggleMute();
    const own = controls();
    await voice.claim('chat', 'a', own);
    voice.toggleMute();
    voice.stop();
    expect(own.toggleMute).toHaveBeenCalledTimes(1);
    expect(own.release).toHaveBeenCalledWith('user');
  });

  it('reports the owned tab as active, on either surface', async () => {
    const token = tokenOf(await voice.claim('command-center', '', controls()));
    expect(voice.isActive('')).toBe(false);
    voice.rebind(token, 'root');
    expect(voice.isActive('root')).toBe(true);
    expect(voice.isActive('other')).toBe(false);
    await voice.claim('chat', 'a', controls());
    expect(voice.isActive('a')).toBe(true);
    expect(voice.isActive('root')).toBe(false);
  });

  it('gives the voice mark to the owning tab only and clears it on a handover', async () => {
    const token = tokenOf(await voice.claim('chat', 'a', controls()));
    expect(voice.sessionVoice('a')).toBe('listening');
    voice.publishPresence(token, {
      state: 'speaking',
      micOpen: false,
      muted: false,
    });
    expect(voice.sessionVoice('a')).toBe('speaking');
    expect(voice.sessionVoice('b')).toBeNull();
    await voice.claim('chat', 'b', controls());
    expect(voice.sessionVoice('a')).toBeNull();
    expect(voice.sessionVoice('b')).toBe('listening');
  });
});
