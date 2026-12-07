import {
  isAllowedArtifactFrameUrl,
  isAllowedPdfViewerFrameUrl,
  isAllowedRendererBlobFrameUrl,
} from './artifact-frame-guard';

describe('isAllowedPdfViewerFrameUrl', () => {
  const viewer = 'chrome-extension://mhjfbmdgcfjbbpaeojofohoefgiehjai';

  it('allows the built-in PDF viewer stream frame', () => {
    expect(
      isAllowedPdfViewerFrameUrl(`${viewer}/d651c29e-91f3-41b8-8be7-c8b864cbaacf`),
    ).toBe(true);
  });

  it.each([
    'chrome-extension://aaaabbbbccccddddeeeeffffgggghhhh/d651c29e-91f3-41b8-8be7-c8b864cbaacf',
    `${viewer}/index.html`,
    `${viewer}/d651c29e-91f3-41b8-8be7-c8b864cbaacf?x=1`,
    `${viewer}/d651c29e-91f3-41b8-8be7-c8b864cbaacf#frag`,
    `${viewer}/d651c29e-91f3-41b8-8be7-c8b864cbaacf/extra`,
    `${viewer}/d651c29e-91f3-41b8-8be7-c8b864cbaacf/`,
    `${viewer}/D651C29E-91F3-41B8-8BE7-C8B864CBAACF`,
    'chrome-extension://MHJFBMDGCFJBBPAEOJOFOHOEFGIEHJAI/d651c29e-91f3-41b8-8be7-c8b864cbaacf',
    'chrome-extension://user@mhjfbmdgcfjbbpaeojofohoefgiehjai/d651c29e-91f3-41b8-8be7-c8b864cbaacf',
    'chrome-extension://mhjfbmdgcfjbbpaeojofohoefgiehjai:8080/d651c29e-91f3-41b8-8be7-c8b864cbaacf',
    'https://mhjfbmdgcfjbbpaeojofohoefgiehjai/d651c29e-91f3-41b8-8be7-c8b864cbaacf',
    'not a url',
  ])('blocks subframe navigation to %s', (target) => {
    expect(isAllowedPdfViewerFrameUrl(target)).toBe(false);
  });
});

describe('isAllowedRendererBlobFrameUrl', () => {
  it('allows a blob the renderer file: document created', () => {
    expect(
      isAllowedRendererBlobFrameUrl('blob:file:///123e4567-e89b-12d3-a456-426614174000'),
    ).toBe(true);
  });

  it.each([
    'blob:ptah-artifact://123e4567-e89b-12d3-a456-426614174000/abc',
    'blob:https://unauthorized-attacker.example.com/abc',
    'blob:null/abc',
    'blob:file://remote-host/abc',
    'blob:file:///abc#frag',
    'file:///tmp/secrets',
    'not a url',
  ])('blocks subframe navigation to %s', (target) => {
    expect(isAllowedRendererBlobFrameUrl(target)).toBe(false);
  });
});

describe('isAllowedArtifactFrameUrl', () => {
  const artifact = 'ptah-artifact://123e4567-e89b-12d3-a456-426614174000/index.html';

  it('allows the exact artifact document', () => {
    expect(isAllowedArtifactFrameUrl(artifact)).toBe(true);
  });

  it.each([
    'https://unauthorized-attacker.example.com/x?leak=1',
    'file:///tmp/secrets',
    'about:blank',
    `${artifact}?leak=1`,
    'ptah-artifact://short/index.html',
    'ptah-artifact://123e4567-e89b-12d3-a456-426614174000/other.html',
  ])('blocks subframe navigation to %s', (target) => {
    expect(isAllowedArtifactFrameUrl(target)).toBe(false);
  });
});
