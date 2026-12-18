import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * TASK_2026_2493: the transcript scroller must be the containing block of its
 * positioned descendants. Without it a `.sr-only` span (position: absolute)
 * resolved against the `relative` host, escaped the scroller's clip and made
 * the Command Center rail show a second scrollbar. jsdom has no layout, so the
 * contract is pinned on the stylesheet; the Electron shot
 * `command-center-rail-scroll.shot.ts` measures the rendered result.
 */
describe('ChatTranscriptComponent scroll containment', () => {
  const css = readFileSync(
    join(__dirname, 'chat-transcript.component.css'),
    'utf8',
  );
  // The scroller's own rule; the selector list it shares with
  // `.overflow-y-auto` (scrollbar colours) also starts a line, so join both.
  const scroller = [
    ...css.matchAll(/^\.chat-scroll-container\s*\{([^}]*)\}/gm),
  ]
    .map((match) => match[1])
    .join('\n');

  it('makes the scroller the containing block of positioned content', () => {
    expect(scroller).toContain('position: relative');
  });

  it('keeps the scroller the bounded vertical scroll owner', () => {
    expect(scroller).toContain('overflow-y: auto');
    expect(scroller).toContain('min-height: 0');
    expect(scroller).toContain('flex: 1 1 0%');
    expect(scroller).toContain('overflow-anchor: auto');
  });

  it('keeps the template scroller wrapping the message column', () => {
    const html = readFileSync(
      join(__dirname, 'chat-transcript.component.html'),
      'utf8',
    );
    expect(html).toMatch(
      /^<div\s+class="flex-1 chat-scroll-container"[\s\S]*?data-testid="chat-transcript-scroller"[\s\S]*?>\s*<div #messageContent class="chat-scroll-content">/,
    );
  });
});
