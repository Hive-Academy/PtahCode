/**
 * Boundary schemas of the `browserProfile:*` methods. They check the shape;
 * the policy parser behind them checks each origin and id again.
 */

import type { BrowserProfileSaveParams } from '@ptah-extension/shared';
import { z } from 'zod';

const ProfileId = z.string().regex(/^[a-z0-9][a-z0-9-]{0,31}$/);
/** The fixed choice "temporary sandbox browser" is an empty string. */
const SelectedProfile = z.union([z.literal(''), ProfileId]);
const Origins = z.array(z.string().max(2048)).max(1000);
const Fingerprint = z.string().min(1).max(1024);

const Rights = z.strictObject({
  readOrigins: Origins,
  actOrigins: Origins,
  evaluateOrigins: Origins,
  allowDownloads: z.boolean(),
});
const Access = z.strictObject({
  profile: SelectedProfile,
  maxCapability: z.enum(['read', 'act', 'act-evaluate']),
});
const Approval = z.strictObject({
  clickType: z.enum(['always', 'first-per-origin', 'never']),
  evaluate: z.enum(['always', 'never']),
});
const perKind = <T extends z.ZodType>(schema: T) =>
  z.strictObject({ main: schema, child: schema, unattended: schema });

export const NoParamsSchema = z.strictObject({});
export const SeenFingerprintSchema = z.strictObject({
  seenFingerprint: Fingerprint,
});
export const ProfileIdParamsSchema = z.strictObject({ profileId: ProfileId });
export const SaveParamsSchema: z.ZodType<BrowserProfileSaveParams> =
  z.strictObject({
    policy: z.strictObject({
      enabled: z.boolean(),
      profiles: z.array(ProfileId).max(100),
      chromePath: z.string().max(4096),
      auditRetentionDays: z.number().int(),
      profile: z.record(ProfileId, Rights),
      access: perKind(Access),
      approval: perKind(Approval),
    }),
    seenFingerprint: Fingerprint,
    confirmedWidenings: z.array(z.string()).max(10_000).optional(),
  });
