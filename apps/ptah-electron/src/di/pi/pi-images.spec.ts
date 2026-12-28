import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { fitToolImages, promptImages } from './pi-images';
import { acceptsImages, thinkingMode } from './pi-capabilities';

const png = {
  mimeType: 'image/png',
  data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
};
it('matches the pinned catalog and refuses local and unknown model IDs', () => {
  const rows: {
    id: string;
    input: string[];
    reasoning: boolean;
    compat: { forceAdaptiveThinking?: boolean };
    thinkingLevelMap?: { xhigh?: string };
  }[] = JSON.parse(
    execFileSync(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        `
      import { MODELS } from './node_modules/@earendil-works/pi-ai/dist/models.generated.js';
      console.log(JSON.stringify(Object.values(MODELS.anthropic)));
    `,
      ],
      { encoding: 'utf8', cwd: resolve(__dirname, '../../../../..') },
    ),
  );
  expect(rows.length).toBeGreaterThan(0);
  for (const { id, input, reasoning, compat, thinkingLevelMap } of rows) {
    expect(reasoning).toBe(true);
    expect(thinkingMode('anthropic', id, 8192)).toBe(
      compat.forceAdaptiveThinking
        ? thinkingLevelMap?.xhigh
          ? 'xhigh'
          : 'adaptive'
        : 'budget',
    );
    expect(acceptsImages('anthropic', id)).toBe(input.includes('image'));
    expect(acceptsImages('unsloth-local', id)).toBe(false);
    expect(acceptsImages('anthropic', id + '-other')).toBe(false);
  }
});

it('rejects malformed, mislabeled, excessive and oversized attachments', () => {
  const large = {
    ...png,
    data: Buffer.concat([
      Buffer.from(png.data, 'base64'),
      Buffer.alloc(270 * 1024),
    ]).toString('base64'),
  };
  for (const input of [
    [{ ...png, data: png.data + '!!!!' }],
    [{ ...png, mimeType: 'image/jpeg' }],
    [{ ...png, mimeType: 'image/svg+xml' }],
    Array(5).fill(png),
    [{ ...large, data: large.data.repeat(2) }],
    [large, large],
  ])
    expect(() => promptImages(true, input)).toThrow(/images/);
  expect(promptImages(true, [png])).toEqual([{ type: 'image', ...png }]);
});

it('keeps the images of a tool result that fit and reports the others', () => {
  expect(fitToolImages([])).toEqual({ images: [], note: '' });
  expect(fitToolImages([png])).toEqual({ images: [png], note: '' });
  const large = {
    mimeType: 'image/png',
    data: Buffer.concat([
      Buffer.from(png.data, 'base64'),
      Buffer.alloc(384 * 1024),
    ]).toString('base64'),
  };
  const mixed = fitToolImages([large, png]);
  expect(mixed.images).toEqual([png]);
  expect(mixed.note).toContain('1 image(s) omitted');
  expect(fitToolImages(Array(6).fill(png)).images).toHaveLength(4);
});
