import { RpcUserError } from '@ptah-extension/vscode-core';
import { z } from 'zod';
import type { PiToolImage } from './pi-protocol';

const maxBytes = 384 * 1024;
const signatures = {
  'image/png': '89504e470d0a1a0a',
  'image/jpeg': 'ffd8ff',
  'image/gif': '47494638',
  'image/webp': '52494646',
};
export const imageType = z.enum([
  'image/png',
  'image/jpeg',
  'image/gif',
  'image/webp',
]);
export const imageData = z
  .string()
  .min(4)
  .max((maxBytes * 4) / 3);
export const journalImage = z.strictObject({
  type: z.literal('image'),
  mimeType: imageType,
  data: imageData,
});
type Image = z.infer<typeof journalImage>;

export function validImages(images: Image[]) {
  if (images.length > 4) return false;
  let total = 0;
  for (const { mimeType, data } of images) {
    const bytes = Buffer.from(data, 'base64');
    total += bytes.length;
    if (
      total > 512 * 1024 ||
      bytes.length > maxBytes ||
      bytes.toString('base64') !== data ||
      !bytes.subarray(0, 8).toString('hex').startsWith(signatures[mimeType]) ||
      (mimeType === 'image/webp' && bytes.toString('ascii', 8, 12) !== 'WEBP')
    )
      return false;
  }
  return true;
}

const attachments = z.array(journalImage.omit({ type: true })).max(4);
export function promptImages(allowed: boolean, input: unknown) {
  if (input === undefined || (Array.isArray(input) && !input.length)) return;
  const parsed =
    allowed && Array.isArray(input) && input.length <= 4
      ? attachments.safeParse(input)
      : undefined;
  const images = parsed?.data?.map((image) => ({
    type: 'image' as const,
    ...image,
  }));
  if (!images || !validImages(images)) {
    throw new RpcUserError(
      allowed
        ? 'Attach up to four valid PNG, JPEG, GIF or WebP images, 384 KiB each and 512 KiB total.'
        : 'This Pi model does not support images.',
      'PROVIDER_SESSION_UNSUPPORTED_OPTION',
    );
  }
  return images;
}

/** Keep the images of a tool result that fit. The text of the result always stays. */
export function fitToolImages(images: readonly PiToolImage[]) {
  const kept: PiToolImage[] = [];
  for (const image of images) {
    const next = [...kept, image];
    const parsed = attachments.safeParse(next);
    if (
      parsed.success &&
      validImages(parsed.data.map((i) => ({ type: 'image' as const, ...i })))
    )
      kept.push(image);
  }
  const omitted = images.length - kept.length;
  return {
    images: kept,
    note: omitted
      ? `\n[${omitted} image(s) omitted: up to four images, 384 KiB each and 512 KiB total. Try JPEG, a lower quality or a smaller area.]`
      : '',
  };
}
