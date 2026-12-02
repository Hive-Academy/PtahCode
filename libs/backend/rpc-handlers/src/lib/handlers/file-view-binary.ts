/**
 * Magic-byte sniff for `file:viewBinary`.
 *
 * The extension and any caller-supplied MIME are ignored. SVG is not in the
 * allowlist: it has no raster signature, and a file that merely starts with
 * `<svg` stays `null`.
 */

import {
  FILE_VIEW_BINARY_AUDIO_MAX_BYTES,
  FILE_VIEW_BINARY_IMAGE_MAX_BYTES,
  FILE_VIEW_BINARY_PDF_MAX_BYTES,
  FILE_VIEW_BINARY_VIDEO_MAX_BYTES,
  type FileViewBinaryMime,
} from '@ptah-extension/shared';

/**
 * Longest signature below is the 8-byte PNG header; 16 covers WebP's RIFF box
 * and the MP4 `ftyp` box, which starts at offset 4.
 */
export const BINARY_SNIFF_BYTES = 16;

/** BITMAPFILEHEADER is 14 bytes. A bare `BM` prefix is not a BMP. */
const BMP_HEADER_BYTES = 14;

const PNG_SIGNATURE = [
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
] as const;
const JPEG_SIGNATURE = [0xff, 0xd8, 0xff] as const;
const GIF87_SIGNATURE = [0x47, 0x49, 0x46, 0x38, 0x37, 0x61] as const;
const GIF89_SIGNATURE = [0x47, 0x49, 0x46, 0x38, 0x39, 0x61] as const;
const PDF_SIGNATURE = [0x25, 0x50, 0x44, 0x46, 0x2d] as const; // %PDF-
const EBML_SIGNATURE = [0x1a, 0x45, 0xdf, 0xa3] as const; // WebM/Matroska
const OGG_SIGNATURE = [0x4f, 0x67, 0x67, 0x53] as const; // "OggS"
const ID3_SIGNATURE = [0x49, 0x44, 0x33] as const; // "ID3" tag

function startsWith(bytes: Buffer, signature: readonly number[]): boolean {
  if (bytes.length < signature.length) return false;
  for (let i = 0; i < signature.length; i += 1) {
    if (bytes[i] !== signature[i]) return false;
  }
  return true;
}

function isWebp(bytes: Buffer): boolean {
  return (
    bytes.length >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  );
}

function isBmp(bytes: Buffer): boolean {
  return (
    bytes.length >= BMP_HEADER_BYTES && bytes[0] === 0x42 && bytes[1] === 0x4d
  );
}

/** The ISO base media `ftyp` box, at offset 4 for every MP4 variant. */
function isMp4(bytes: Buffer): boolean {
  return (
    bytes.length >= 8 &&
    bytes[4] === 0x66 &&
    bytes[5] === 0x74 &&
    bytes[6] === 0x79 &&
    bytes[7] === 0x70
  );
}

/** `RIFF....WAVE`, the same box shape as {@link isWebp}'s `RIFF....WEBP`. */
function isWav(bytes: Buffer): boolean {
  return (
    bytes.length >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x41 &&
    bytes[10] === 0x56 &&
    bytes[11] === 0x45
  );
}

/**
 * An MP3 either carries an `ID3` tag or starts straight at an MPEG audio
 * frame: 11 sync bits (`0xff`, then the top 3 bits of the next byte set) with
 * a non-reserved layer. The frame-sync check is the least specific signature
 * in this file, so it stays last in {@link sniffFileViewBinary}.
 */
function isMp3(bytes: Buffer): boolean {
  if (startsWith(bytes, ID3_SIGNATURE)) return true;
  return bytes.length >= 2 && bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0;
}

/**
 * Allowlisted MIME for `bytes`, or `null` when the prefix matches nothing.
 *
 * Signatures are required at offset 0 (MP4's `ftyp` box is the one exception,
 * fixed at offset 4 by the container format itself). A PDF whose header is
 * not at the start is refused: accepting a scan of the first kilobyte would
 * also accept a polyglot that hides `%PDF-` behind another payload.
 */
export function sniffFileViewBinary(bytes: Buffer): FileViewBinaryMime | null {
  if (startsWith(bytes, PNG_SIGNATURE)) return 'image/png';
  if (startsWith(bytes, JPEG_SIGNATURE)) return 'image/jpeg';
  if (startsWith(bytes, GIF87_SIGNATURE) || startsWith(bytes, GIF89_SIGNATURE)) {
    return 'image/gif';
  }
  if (startsWith(bytes, PDF_SIGNATURE)) return 'application/pdf';
  if (isWebp(bytes)) return 'image/webp';
  if (isBmp(bytes)) return 'image/bmp';
  if (startsWith(bytes, EBML_SIGNATURE)) return 'video/webm';
  if (isMp4(bytes)) return 'video/mp4';
  if (startsWith(bytes, OGG_SIGNATURE)) return 'audio/ogg';
  if (isWav(bytes)) return 'audio/wav';
  if (isMp3(bytes)) return 'audio/mpeg';
  return null;
}

/** Inclusive body ceiling for a sniffed type. */
export function fileViewBinaryCap(mime: FileViewBinaryMime): number {
  if (mime === 'application/pdf') return FILE_VIEW_BINARY_PDF_MAX_BYTES;
  if (mime === 'video/mp4' || mime === 'video/webm') {
    return FILE_VIEW_BINARY_VIDEO_MAX_BYTES;
  }
  if (mime === 'audio/mpeg' || mime === 'audio/wav' || mime === 'audio/ogg') {
    return FILE_VIEW_BINARY_AUDIO_MAX_BYTES;
  }
  return FILE_VIEW_BINARY_IMAGE_MAX_BYTES;
}

/**
 * The largest of the four per-type caps: the pre-sniff ceiling, since the
 * handler has not read the signature yet when it first bounds a read.
 */
export function fileViewBinaryMaxCapBytes(): number {
  return Math.max(
    FILE_VIEW_BINARY_PDF_MAX_BYTES,
    FILE_VIEW_BINARY_IMAGE_MAX_BYTES,
    FILE_VIEW_BINARY_VIDEO_MAX_BYTES,
    FILE_VIEW_BINARY_AUDIO_MAX_BYTES,
  );
}

export function binaryPayloadWithinCap(
  byteLength: number,
  mime: FileViewBinaryMime,
): boolean {
  return byteLength <= fileViewBinaryCap(mime);
}

/** The `file:viewBinary` result `kind` for a sniffed MIME. */
export function fileViewBinaryKind(
  mime: FileViewBinaryMime,
): 'image' | 'pdf' | 'video' | 'audio' {
  if (mime === 'application/pdf') return 'pdf';
  if (mime === 'video/mp4' || mime === 'video/webm') return 'video';
  if (mime === 'audio/mpeg' || mime === 'audio/wav' || mime === 'audio/ogg') {
    return 'audio';
  }
  return 'image';
}
