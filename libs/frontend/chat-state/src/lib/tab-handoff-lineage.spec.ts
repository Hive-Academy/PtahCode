import {
  TAB_HANDOFF_LINEAGE_MAX,
  type TabHandoffLink,
} from '@ptah-extension/chat-types';
import { SessionId } from '@ptah-extension/shared';
import {
  buildHandoffLineage,
  lineageOnSessionWrite,
  restoredHandoffLineage,
} from './tab-handoff-lineage';

const sourceLink = { tabId: 'A', aliasId: null, sessionId: null };

describe('buildHandoffLineage', () => {
  it('records the source with a null SDK id and no redundant alias', () => {
    expect(buildHandoffLineage('A', null, 'A', null)).toEqual([sourceLink]);
    expect(buildHandoffLineage('A', null, '', '')).toEqual([sourceLink]);
  });

  it('prepends the resolved source with a distinct alias and its SDK id', () => {
    expect(
      buildHandoffLineage('B', { handoffFrom: [sourceLink] }, 'alias-B', 'sdk-B'),
    ).toEqual([
      { tabId: 'B', aliasId: 'alias-B', sessionId: 'sdk-B' },
      sourceLink,
    ]);
  });

  it('caps a successor at eight links by dropping the oldest predecessor', () => {
    const handoffFrom = Array.from({ length: TAB_HANDOFF_LINEAGE_MAX }, (_, index) => ({
      ...sourceLink,
      tabId: `predecessor-${index}`,
    }));
    expect(buildHandoffLineage('A', { handoffFrom }, 'A', null)).toEqual([
      sourceLink,
      ...handoffFrom.slice(0, -1),
    ]);
  });
});

describe('lineageOnSessionWrite', () => {
  const sessionId = SessionId.from('44444444-4444-4444-8444-444444444444');
  const handoffFrom = [sourceLink];

  it.each([
    { name: 'first bind', current: null, next: sessionId },
    { name: 'first bind from an empty id', current: '' as SessionId, next: sessionId },
    { name: 'same-id write', current: sessionId, next: sessionId },
    { name: 'pending detach', current: null, next: null },
  ])('keeps the original lineage on $name', ({ current, next }) => {
    expect(lineageOnSessionWrite({ claudeSessionId: current, handoffFrom }, next))
      .toBe(handoffFrom);
  });

  it.each(['other-id', null])('clears the lineage when a bound id is replaced with %s', (next) => {
    expect(lineageOnSessionWrite({ claudeSessionId: sessionId, handoffFrom }, next))
      .toBeUndefined();
  });

  it('leaves lineage absent for a missing tab or a tab without lineage', () => {
    expect(lineageOnSessionWrite(undefined, sessionId)).toBeUndefined();
    expect(lineageOnSessionWrite({ claudeSessionId: null }, sessionId)).toBeUndefined();
  });
});

describe('restoredHandoffLineage', () => {
  it.each([
    { raw: sourceLink },
    { raw: [] },
    { raw: [null] },
    { raw: [{ ...sourceLink, tabId: '' }] },
    { raw: [{ ...sourceLink, aliasId: '' }] },
    { raw: [{ ...sourceLink, sessionId: 1 }] },
    { raw: [{ tabId: 'A', aliasId: null }] },
    { raw: [...Array<TabHandoffLink>(TAB_HANDOFF_LINEAGE_MAX).fill(sourceLink), null] },
  ])('drops invalid or empty stored lineage ($raw)', ({ raw }) => {
    expect(restoredHandoffLineage(raw)).toBeUndefined();
  });

  it('preserves repeated predecessor ids for the resolver to handle', () => {
    const repeated = [sourceLink, { ...sourceLink, sessionId: 'sdk-A' }];
    expect(restoredHandoffLineage(repeated)).toEqual(repeated);
  });
});
