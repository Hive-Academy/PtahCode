import { UserLanePinRegistry, userLaneInventory } from './user-lane-pin.registry';

const codex = { id: 'codex', displayName: 'Codex' };
const api = { id: 'codex-api', cli: 'ptah-cli', name: 'Codex (API)+' };
const agy = { id: 'antigravity' };
const twin = { id: 'other', cli: 'ptah-cli' };
const lanes = [codex, api, agy, twin];

describe('UserLanePinRegistry', () => {
  const tabId = 'tab';
  let registry: UserLanePinRegistry;
  const note = (text: string) => registry.noteUserMessage({ tabId, text }, lanes);
  beforeEach(() => { registry = new UserLanePinRegistry(); });

  it.each([
    ['codex-api', api, codex],
    ['codex', codex, api],
    ['عربيCODEX (API)+عربي', api, codex],
    ['do not use GeMiNi', agy, api],
    ['/codex fix this', codex, api],
    ['Use Codex. Then stop.', codex, api],
    ['x'.repeat(100_000) + ' CODEX', codex, api],
  ] as const)('matches complete lane names (%#)', (text, named, absent) => {
    note(text);
    expect(registry.verify([tabId], named, lanes)).toBe('named');
    expect(registry.verify([tabId], absent, lanes)).toBe('not-named');
  });

  it.each([
    'Follow CODEX.md and fix the bug', 'see ~/.codex/config.toml', 'open src/codex/run.ts',
    'C:\\repo\\codex', 'edit .codex', 'libs/codex',
  ])('does not read a file or a path as a lane name: %s', (text) => {
    note(text);
    expect(registry.verify([tabId], codex, lanes)).toBe('not-named');
  });

  it('rejects shared names, partial identifiers and newly ambiguous names', () => {
    note('ptah-cli mycodex codex-tools _codex');
    for (const lane of lanes) expect(registry.verify([tabId], lane, lanes)).toBe('not-named');
    note('codex');
    expect(registry.verify([tabId], codex, [...lanes, { id: 'new', name: 'codex' }])).toBe('not-named');
  });

  it('rotates aliases, isolates forks and clears through any current alias', () => {
    note('codex');
    registry.setHostRouteSession(tabId, 'sdk', 'native');
    for (const id of [tabId, 'sdk', 'native']) expect(registry.verify([id], codex, lanes)).toBe('named');
    registry.noteUserMessage({ tabId, sessionId: 'new-sdk', text: 'codex' }, lanes);
    for (const id of ['sdk', 'fork']) expect(registry.verify([id], codex, lanes)).toBe('not-named');
    expect(registry.verify(['new-sdk', 'native'], codex, lanes)).toBe('named');
    registry.clearSession('native');
    expect(registry.verify([tabId], codex, lanes)).toBe('not-named');
  });

  it('restores only its own replacement and never overrides a newer record', () => {
    const first = note('codex');
    const second = note('gemini');
    expect(registry.verify([tabId], codex, lanes)).toBe('not-named');
    first.undo();
    expect(registry.verify([tabId], agy, lanes)).toBe('named');
    second.undo();
    for (const lane of [codex, agy]) expect(registry.verify([tabId], lane, lanes)).toBe('not-named');
    note('codex');
    note('gemini').undo();
    expect(registry.verify([tabId], codex, lanes)).toBe('named');
    const failed = note('');
    registry.clearSession(tabId);
    failed.undo();
    expect(registry.verify([tabId], codex, lanes)).toBe('not-named');
  });

  it('evicts old sessions and their aliases', () => {
    registry.noteUserMessage({ tabId, sessionId: 'sdk', text: 'codex' }, lanes);
    for (let i = 0; i < 256; i++) registry.noteUserMessage({ tabId: String(i), text: 'codex' }, lanes);
    expect(registry.verify(['sdk'], codex, lanes)).toBe('not-named');
    expect(registry.verify(['255'], codex, lanes)).toBe('named');
  });

  it('verifies system lanes and configured agents through the shared inventory', () => {
    const inventory = userLaneInventory([{ id: 'pc-1', name: 'llama code' }]);
    registry.noteUserMessage({ tabId, text: 'use Gemini and llama code' }, inventory);
    const of = (id: string) => inventory.find((lane) => lane.id === id) ?? { id };
    expect(registry.verify([tabId], of('antigravity'), inventory)).toBe('named');
    expect(registry.verify([tabId], of('pc-1'), inventory)).toBe('named');
    expect(registry.verify([tabId], of('codex'), inventory)).toBe('not-named');
  });
});
