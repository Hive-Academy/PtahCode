import {
  FILE_VIEW_BINARY_AUDIO_MAX_BYTES,
  FILE_VIEW_BINARY_IMAGE_MAX_BYTES,
  FILE_VIEW_BINARY_PDF_MAX_BYTES,
  FILE_VIEW_BINARY_VIDEO_MAX_BYTES,
} from '@ptah-extension/shared';

import {
  binaryPayloadWithinCap,
  fileViewBinaryKind,
  fileViewBinaryMaxCapBytes,
  sniffFileViewBinary,
} from './file-view-binary';

describe('sniffFileViewBinary', () => {
  it.each([
    ['png', Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), 'image/png'],
    ['jpeg', Buffer.from([0xff, 0xd8, 0xff, 0xe0]), 'image/jpeg'],
    ['gif87a', Buffer.from('GIF87a', 'ascii'), 'image/gif'],
    ['gif89a', Buffer.from('GIF89a', 'ascii'), 'image/gif'],
    [
      'webp',
      Buffer.concat([
        Buffer.from('RIFF', 'ascii'),
        Buffer.from([0, 0, 0, 0]),
        Buffer.from('WEBP', 'ascii'),
      ]),
      'image/webp',
    ],
    ['pdf', Buffer.from('%PDF-1.7', 'ascii'), 'application/pdf'],
    [
      'webm',
      Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0x00, 0x00, 0x00]),
      'video/webm',
    ],
    [
      'mp4',
      Buffer.from([0, 0, 0, 0x18, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d]),
      'video/mp4',
    ],
    ['ogg', Buffer.from('OggS', 'ascii'), 'audio/ogg'],
    [
      'wav',
      Buffer.concat([
        Buffer.from('RIFF', 'ascii'),
        Buffer.from([0, 0, 0, 0]),
        Buffer.from('WAVE', 'ascii'),
      ]),
      'audio/wav',
    ],
    ['mp3 with an ID3 tag', Buffer.from('ID3\x04\x00\x00\x00\x00\x00\x00', 'binary'), 'audio/mpeg'],
    ['mp3 frame sync with no ID3 tag', Buffer.from([0xff, 0xfb, 0x90, 0x00]), 'audio/mpeg'],
  ] as const)('recognises %s', (_label, bytes, mime) => {
    expect(sniffFileViewBinary(bytes)).toBe(mime);
  });

  it('recognises a BMP only once the 14-byte header is present', () => {
    const short = Buffer.alloc(13);
    short[0] = 0x42;
    short[1] = 0x4d;
    expect(sniffFileViewBinary(short)).toBeNull();

    const header = Buffer.alloc(14);
    header[0] = 0x42;
    header[1] = 0x4d;
    expect(sniffFileViewBinary(header)).toBe('image/bmp');
  });

  it.each([
    ['svg', Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>', 'utf8')],
    ['xml svg', Buffer.from('<?xml version="1.0"?><svg></svg>', 'utf8')],
    ['pdf not at offset 0', Buffer.concat([Buffer.from('note '), Buffer.from('%PDF-')])],
    ['empty', Buffer.alloc(0)],
    ['ftyp box not at offset 4', Buffer.from('xxxxxftypisom', 'ascii')],
  ])('rejects %s', (_label, bytes) => {
    expect(sniffFileViewBinary(bytes)).toBeNull();
  });

  it('caps images at 15 MiB, PDF and audio at 25 MiB, and video at 100 MiB, inclusive', () => {
    expect(binaryPayloadWithinCap(FILE_VIEW_BINARY_IMAGE_MAX_BYTES, 'image/png')).toBe(true);
    expect(binaryPayloadWithinCap(FILE_VIEW_BINARY_IMAGE_MAX_BYTES + 1, 'image/jpeg')).toBe(false);
    expect(binaryPayloadWithinCap(FILE_VIEW_BINARY_IMAGE_MAX_BYTES + 1, 'image/gif')).toBe(false);
    expect(binaryPayloadWithinCap(FILE_VIEW_BINARY_IMAGE_MAX_BYTES + 1, 'image/webp')).toBe(false);
    expect(binaryPayloadWithinCap(FILE_VIEW_BINARY_IMAGE_MAX_BYTES + 1, 'image/bmp')).toBe(false);
    expect(
      binaryPayloadWithinCap(FILE_VIEW_BINARY_IMAGE_MAX_BYTES + 1, 'application/pdf'),
    ).toBe(true);
    expect(binaryPayloadWithinCap(FILE_VIEW_BINARY_PDF_MAX_BYTES, 'application/pdf')).toBe(true);
    expect(
      binaryPayloadWithinCap(FILE_VIEW_BINARY_PDF_MAX_BYTES + 1, 'application/pdf'),
    ).toBe(false);
    expect(binaryPayloadWithinCap(FILE_VIEW_BINARY_AUDIO_MAX_BYTES, 'audio/mpeg')).toBe(true);
    expect(binaryPayloadWithinCap(FILE_VIEW_BINARY_AUDIO_MAX_BYTES + 1, 'audio/wav')).toBe(false);
    expect(binaryPayloadWithinCap(FILE_VIEW_BINARY_AUDIO_MAX_BYTES + 1, 'audio/ogg')).toBe(false);
    expect(binaryPayloadWithinCap(FILE_VIEW_BINARY_VIDEO_MAX_BYTES, 'video/mp4')).toBe(true);
    expect(binaryPayloadWithinCap(FILE_VIEW_BINARY_VIDEO_MAX_BYTES + 1, 'video/webm')).toBe(false);
  });

  it('uses the video cap, the largest of the four, as the pre-sniff ceiling', () => {
    expect(fileViewBinaryMaxCapBytes()).toBe(FILE_VIEW_BINARY_VIDEO_MAX_BYTES);
  });

  it.each([
    ['image/png', 'image'],
    ['application/pdf', 'pdf'],
    ['video/mp4', 'video'],
    ['video/webm', 'video'],
    ['audio/mpeg', 'audio'],
    ['audio/wav', 'audio'],
    ['audio/ogg', 'audio'],
  ] as const)('maps %s to kind %s', (mime, kind) => {
    expect(fileViewBinaryKind(mime)).toBe(kind);
  });
});
