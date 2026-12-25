/** Boundary schemas of `space:*`. Strict: an unknown field is an error. */

import { z } from 'zod';
import { SPACE_SERVER_URL_MAX_LENGTH } from '@ptah-extension/shared/mcp-apps-contracts';
import type { SpaceSaveConnectionParams } from '@ptah-extension/shared';

const ConnectionIdSchema = z.uuid();

const NameSchema = z
  .string()
  .trim()
  .min(1)
  .max(200)
  .regex(/^\P{Cc}*$/u);

/** The key goes into an HTTP header, so it is visible ASCII only. */
const KeySchema = z
  .string()
  .max(4096)
  .regex(/^[\x21-\x7e]+$/);

export const SpaceNoParamsSchema = z.strictObject({});

/** An update has no `serverUrl`: a new URL needs a new connection. */
export const SpaceSaveConnectionParamsSchema: z.ZodType<SpaceSaveConnectionParams> =
  z.union([
    z.strictObject({
      name: NameSchema,
      serverUrl: z.string().min(1).max(SPACE_SERVER_URL_MAX_LENGTH),
      key: KeySchema.optional(),
    }),
    z
      .strictObject({
        connectionId: ConnectionIdSchema,
        name: NameSchema.optional(),
        key: KeySchema.optional(),
      })
      .refine((value) => value.name !== undefined || value.key !== undefined),
  ]);

export const SpaceRemoveConnectionParamsSchema = z.strictObject({
  connectionId: ConnectionIdSchema,
});
