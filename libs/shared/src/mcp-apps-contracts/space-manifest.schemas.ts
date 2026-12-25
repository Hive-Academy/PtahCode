/**
 * Spaces (issue 2016): the manifest that an app's `manifestTool` returns as
 * `structuredContent` (issue section 3, `implementation-plan.md` 4.3 and 8).
 */
import { z } from 'zod';
import { SpacePathSchema } from './space-path';

export const SPACE_MANIFEST_LIMITS = {
  labelMax: 200,
  idMax: 100,
  iconMax: 64,
  localesMax: 20,
  groupsMax: 20,
  itemsMax: 100,
  countMax: 1_000_000_000,
} as const;

/** BCP 47 style locale key, for example `en`, `ar`, `ar-EG`, `zh-Hant-TW`. */
const LocaleKeySchema = z.string().regex(/^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*$/);

export const SpaceLocalizedTextSchema = z
  .record(
    LocaleKeySchema,
    z.string().trim().min(1).max(SPACE_MANIFEST_LIMITS.labelMax),
  )
  .refine((value) => {
    const size = Object.keys(value).length;
    return size >= 1 && size <= SPACE_MANIFEST_LIMITS.localesMax;
  }, 'Localized text needs 1-20 locales');

const IdSchema = z.string().min(1).max(SPACE_MANIFEST_LIMITS.idMax);

export const SpaceMenuItemSchema = z.looseObject({
  id: IdSchema,
  path: SpacePathSchema,
  label: SpaceLocalizedTextSchema,
  /** A Lucide icon name. An unknown name gets a default icon in the host. */
  icon: z.string().min(1).max(SPACE_MANIFEST_LIMITS.iconMax).optional(),
  /** Optional. A missing count means unknown; the host never shows it as zero. */
  count: z.number().int().min(0).max(SPACE_MANIFEST_LIMITS.countMax).optional(),
});

export const SpaceMenuGroupSchema = z.looseObject({
  id: IdSchema,
  label: SpaceLocalizedTextSchema,
  items: z.array(SpaceMenuItemSchema).max(SPACE_MANIFEST_LIMITS.itemsMax),
});

export const SpaceManifestSchema = z
  .looseObject({
    version: z.literal(1),
    title: SpaceLocalizedTextSchema,
    home: SpacePathSchema,
    menu: z.array(SpaceMenuGroupSchema).max(SPACE_MANIFEST_LIMITS.groupsMax),
  })
  .refine(
    (manifest) =>
      manifest.menu.reduce((total, group) => total + group.items.length, 0) <=
      SPACE_MANIFEST_LIMITS.itemsMax,
    'Too many menu items',
  );

export type SpaceLocalizedText = z.infer<typeof SpaceLocalizedTextSchema>;
export type SpaceMenuItem = z.infer<typeof SpaceMenuItemSchema>;
export type SpaceMenuGroup = z.infer<typeof SpaceMenuGroupSchema>;
export type SpaceManifest = z.infer<typeof SpaceManifestSchema>;

/**
 * Picks the text for a locale: exact locale (`ar-EG`), then language (`ar`),
 * then `en`, then the first key (`implementation-plan.md` 8). Keys compare
 * without case.
 */
export function resolveSpaceText(
  text: SpaceLocalizedText,
  locale: string,
): string {
  const entries = Object.entries(text);
  const find = (key: string): string | undefined =>
    entries.find(
      ([candidate]) => candidate.toLowerCase() === key.toLowerCase(),
    )?.[1];
  const language = locale.split('-')[0];
  return find(locale) ?? find(language) ?? find('en') ?? entries[0]?.[1] ?? '';
}
