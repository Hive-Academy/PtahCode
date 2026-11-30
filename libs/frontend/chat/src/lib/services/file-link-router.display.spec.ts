import { displayKindForPath } from './file-link-router.service';

describe('display file routing', () => {
  it.each([
    ['notes.md', 'markdown-file'],
    ['notes.markdown', 'markdown-file'],
    ['photo.png', 'image-file'],
    ['photo.JPG', 'image-file'],
    ['photo.jpeg', 'image-file'],
    ['photo.gif', 'image-file'],
    ['photo.webp', 'image-file'],
    ['photo.bmp', 'image-file'],
    ['report.pdf', 'pdf-file'],
    ['page.html', 'html-file'],
    ['page.HTM', 'html-file'],
    ['clip.mp4', 'video-file'],
    ['clip.webm', 'video-file'],
    ['song.mp3', 'audio-file'],
    ['song.wav', 'audio-file'],
    ['song.ogg', 'audio-file'],
    ['source.ts', 'unsupported-file'],
    ['icon.svg', 'unsupported-file'],
    ['no-extension', 'unsupported-file'],
  ])('maps %s to %s', (path, kind) => {
    expect(displayKindForPath(path)).toBe(kind);
  });
});
