import { CanvasRailRenameSessions } from './canvas-rail-rename-sessions';

describe('CanvasRailRenameSessions', () => {
  it('keeps draft, composition and pending submission keyed by tab id', async () => {
    const sessions = new CanvasRailRenameSessions();
    const tokenA = sessions.open('a', 'A');
    const tokenB = sessions.open('b', 'B');
    sessions.setDraft('a', tokenA, 'new A');
    sessions.setComposing('a', tokenA, true);
    const run = jest.fn(async () => 'renamed' as const);
    sessions.submit('a', tokenA, run);
    expect(run).not.toHaveBeenCalled();
    expect(sessions.composing()).toEqual(new Set(['a']));
    sessions.setComposing('a', tokenA, false);

    sessions.submit('a', tokenA, run);
    sessions.submit('a', tokenA, run);
    expect(run).toHaveBeenCalledTimes(1);
    expect(run).toHaveBeenCalledWith('new A');
    expect(sessions.entry('a')()).toMatchObject({ draft: 'new A', renaming: true });
    expect(sessions.entry('b')()).toMatchObject({ draft: 'B', token: tokenB, renaming: false });
    expect(sessions.composing().size).toBe(0);
    await Promise.resolve();
    expect(sessions.entry('a')()).toBeNull();
  });

  it('ignores old tokens and late completions after closing and reopening', async () => {
    const sessions = new CanvasRailRenameSessions();
    const old = sessions.open('a', 'Old');
    const run = jest.fn(async () => 'failed' as const);
    sessions.submit('a', old, run);
    sessions.close('a', old);
    const next = sessions.open('a', 'Next');
    sessions.setDraft('a', old, 'stale');
    sessions.setComposing('a', old, true);
    sessions.close('a', old);
    sessions.submit('a', old, run);
    await Promise.resolve();

    expect(run).toHaveBeenCalledTimes(1);
    expect(sessions.entry('a')()).toEqual({
      tabId: 'a', token: next, draft: 'Next', error: '', renaming: false, composing: false,
    });
  });

  it('keeps a failed draft and makes a retry use a fresh token', async () => {
    const sessions = new CanvasRailRenameSessions();
    const first = sessions.open('a', 'Draft');
    const fail = jest.fn(async () => 'failed' as const);
    sessions.submit('a', first, fail);
    await Promise.resolve();
    const entry = sessions.entry('a')();
    if (!entry) throw new Error('A failed rename should keep its entry');
    expect(entry).toMatchObject({ draft: 'Draft', error: "Couldn't rename. Try again.", renaming: false });
    expect(entry.token).not.toBe(first);
    sessions.submit('a', first, fail);
    expect(fail).toHaveBeenCalledTimes(1);

    const retry = jest.fn(async () => 'unchanged' as const);
    sessions.submit('a', entry.token, retry);
    expect(retry).toHaveBeenCalledWith('Draft');
    await Promise.resolve();
    expect(sessions.entry('a')()).toBeNull();
  });

  it('reopens with the error when a submit fails after its panel was dismissed (G1)', async () => {
    const sessions = new CanvasRailRenameSessions();
    const token = sessions.open('a', 'Draft');
    let reject!: () => void;
    sessions.submit('a', token, () => new Promise((_, fail) => { reject = () => fail(new Error('rpc')); }));
    sessions.close('a', token);
    expect(sessions.entry('a')()).toBeNull();

    reject();
    await Promise.resolve();
    await Promise.resolve();
    const reopened = sessions.entry('a')();
    expect(reopened).toMatchObject({
      draft: 'Draft', error: "Couldn't rename. Try again.", renaming: false, composing: false,
    });
    expect(reopened?.token).not.toBe(token);
  });

  it('stays closed when a dismissed submit succeeds or its tab is removed (G1)', async () => {
    const sessions = new CanvasRailRenameSessions();
    const ok = sessions.open('a', 'A');
    sessions.submit('a', ok, async () => 'renamed');
    sessions.close('a', ok);
    const gone = sessions.open('b', 'B');
    sessions.submit('b', gone, async () => 'failed');
    sessions.close('b', gone);
    sessions.retain(new Set(['a']));
    await Promise.resolve();
    expect(sessions.entry('a')()).toBeNull();
    expect(sessions.entry('b')()).toBeNull();
  });

  it('keeps an in-flight submit when Rename opens again for the same tab (G2)', async () => {
    const sessions = new CanvasRailRenameSessions();
    const first = sessions.open('a', 'First');
    let resolve!: () => void;
    const run = jest.fn(() => new Promise<'renamed'>((done) => { resolve = () => done('renamed'); }));
    sessions.submit('a', first, run);
    expect(sessions.open('a', 'Second')).toBe(first);
    expect(sessions.entry('a')()).toMatchObject({ draft: 'First', renaming: true });
    sessions.submit('a', first, run);
    expect(run).toHaveBeenCalledTimes(1);

    resolve();
    await Promise.resolve();
    await Promise.resolve();
    expect(sessions.entry('a')()).toBeNull();
  });

  it('retain drops removed tabs and their composition or pending completion', async () => {
    const sessions = new CanvasRailRenameSessions();
    const token = sessions.open('a', 'Pending');
    sessions.open('b', 'Kept');
    const composingToken = sessions.open('c', 'Composing');
    sessions.setComposing('c', composingToken, true);
    sessions.submit('a', token, async () => 'failed');
    const entryA = sessions.entry('a');
    sessions.retain(new Set(['b']));
    expect(entryA()).toBeNull();
    expect(sessions.entry('b')()?.draft).toBe('Kept');
    expect(sessions.entry('c')()).toBeNull();
    expect(sessions.composing().size).toBe(0);
    await Promise.resolve();
    expect(entryA()).toBeNull();
  });
});
