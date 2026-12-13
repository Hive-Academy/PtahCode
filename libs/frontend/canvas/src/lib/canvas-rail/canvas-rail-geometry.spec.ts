import { COMPACT_RAIL_CARD_HEIGHT } from '@ptah-extension/chat-ui';
import {
  checkRailGeometry,
  railAnchorScrollTop,
  railCardHeight,
  railGeometryOrderMatches,
  sampleRailGeometry,
} from './canvas-rail-geometry';

describe('rail geometry', () => {
  it('anchors a card above, below or inside the viewport', () => {
    expect(railAnchorScrollTop(0, 56, 200, 100)).toBe(0);
    expect(railAnchorScrollTop(3, 56, 200, 0)).toBe(48);
    expect(railAnchorScrollTop(1, 56, 200, 0)).toBe(0);
  });

  it('uses the shared heights and collapsed height', () => {
    expect(railCardHeight('comfortable', false)).toBe(
      COMPACT_RAIL_CARD_HEIGHT.comfortable,
    );
    expect(railCardHeight('dense', false)).toBe(COMPACT_RAIL_CARD_HEIGHT.dense);
    expect(railCardHeight('dense', true)).toBe(56);
  });

  it('resets on a new key and counts reordered or incorrectly sized cards', () => {
    const initial = {
      key: 'dense|false',
      order: ['a', 'b'],
      heights: [56, 56],
    };
    const first = checkRailGeometry(null, initial, 56);
    expect(first.shifts).toBe(0);
    expect(checkRailGeometry(first.baseline, initial, 56).shifts).toBe(0);
    expect(
      checkRailGeometry(
        first.baseline,
        { ...initial, order: ['b', 'a'], heights: [56, 55] },
        56,
      ).shifts,
    ).toBe(2);
    expect(
      checkRailGeometry(
        first.baseline,
        { ...initial, key: 'comfortable|false' },
        128,
      ).shifts,
    ).toBe(0);
  });

  it('samples rendered cards in DOM order and subtracts attention and workflow extras', () => {
    const host = document.createElement('section');
    host.innerHTML = `
      <div data-tab-id="z" data-attention-extra="12" data-workflow-extra="20"></div>
      <div hidden><div data-tab-id="folded"></div></div>
      <div data-tab-id="no-rect"></div>
      <div data-tab-id="a"></div>`;
    const cards = [...host.querySelectorAll<HTMLElement>('[data-tab-id]')];
    for (const [index, card] of cards.entries()) {
      jest.spyOn(card, 'getClientRects').mockReturnValue({ length: index === 2 ? 0 : 1 } as DOMRectList);
      jest.spyOn(card, 'getBoundingClientRect').mockReturnValue({ height: index === 0 ? 88 : 56 } as DOMRect);
    }
    expect(sampleRailGeometry(cards, 'layout')).toEqual({ key: 'layout', order: ['z', 'a'], heights: [56, 56] });
    expect(cards[1].getBoundingClientRect).not.toHaveBeenCalled();
    expect(cards[2].getBoundingClientRect).not.toHaveBeenCalled();
  });

  it('requires the same length and order for geometry completion', () => {
    expect(railGeometryOrderMatches(['z', 'a'], ['z', 'a'])).toBe(true);
    expect(railGeometryOrderMatches(['a', 'z'], ['z', 'a'])).toBe(false);
    expect(railGeometryOrderMatches(['z'], ['z', 'a'])).toBe(false);
    expect(railGeometryOrderMatches([], [])).toBe(true);
  });

  it('rejects a permutation as the first baseline and waits for a complete frame after a key reset', () => {
    const ids = ['z', 'a'];
    const initial = { key: 'layout', order: ids, heights: [56, 56] };
    const permuted = { ...initial, order: ['a', 'z'] };
    expect(checkRailGeometry(null, permuted, 56, ids)).toEqual({ baseline: null, shifts: 0, orderMismatches: 1 });
    const first = checkRailGeometry(null, initial, 56, ids);
    expect(first).toEqual({ baseline: { key: 'layout', order: ids }, shifts: 0, orderMismatches: 0 });
    expect(checkRailGeometry(first.baseline, permuted, 56, ids)).toEqual({ ...first, orderMismatches: 1 });

    const folded = { key: 'folded', order: ['z'], heights: [56] };
    const missing = checkRailGeometry(first.baseline, { ...folded, order: [] }, 56, folded.order);
    expect(missing).toEqual({ baseline: null, shifts: 0, orderMismatches: 1 });
    const complete = checkRailGeometry(missing.baseline, folded, 56, folded.order);
    expect(complete).toEqual({ baseline: { key: 'folded', order: ['z'] }, shifts: 0, orderMismatches: 0 });
    expect(checkRailGeometry(complete.baseline, folded, 56, folded.order)).toEqual(complete);
    expect(checkRailGeometry(complete.baseline, { ...folded, heights: [55] }, 56, folded.order))
      .toEqual({ ...complete, shifts: 1 });
  });
});
