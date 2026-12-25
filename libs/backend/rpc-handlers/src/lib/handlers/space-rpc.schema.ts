/** Boundary schemas of `space:*`. Strict: an unknown field is an error. */

import { z } from 'zod';
import {
  McpToolNameSchema,
  SPACE_SERVER_URL_MAX_LENGTH,
  SpacePathSchema,
  SpaceSharedSnapshotSchema,
} from '@ptah-extension/shared/mcp-apps-contracts';
import type {
  SpaceAppRequestParams,
  SpaceBindSessionParams,
  SpaceNavigateResultParams,
  SpaceCloseParams,
  SpaceListParams,
  SpaceOpenParams,
  SpaceReportStateParams,
  SpaceSaveConnectionParams,
} from '@ptah-extension/shared';

const ConnectionIdSchema = z.uuid();

const SpaceIdSchema = z
  .string()
  .min(38)
  .max(165)
  .regex(
    /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}:[A-Za-z0-9_.-]{1,128}$/,
  );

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

export const SpaceListParamsSchema: z.ZodType<SpaceListParams> = z.strictObject(
  {
    connectionId: ConnectionIdSchema.optional(),
  },
);

export const SpaceOpenParamsSchema: z.ZodType<SpaceOpenParams> = z.strictObject(
  {
    spaceId: SpaceIdSchema,
    path: SpacePathSchema.optional(),
  },
);

export const SpaceAppRequestParamsSchema: z.ZodType<SpaceAppRequestParams> =
  z.union([
    z.strictObject({
      instanceId: z.uuid(),
      connectionId: ConnectionIdSchema.optional(),
      method: z.literal('tools/call'),
      params: z.strictObject({
        name: McpToolNameSchema,
        arguments: z.record(z.string(), z.unknown()).optional(),
      }),
    }),
    z.strictObject({
      instanceId: z.uuid(),
      connectionId: ConnectionIdSchema.optional(),
      method: z.literal('resources/read'),
      params: z.strictObject({
        uri: z.string().min(1).max(2048),
      }),
    }),
  ]);

export const SpaceCloseParamsSchema: z.ZodType<SpaceCloseParams> =
  z.strictObject({
    instanceId: z.uuid(),
  });

export const SpaceBindSessionParamsSchema: z.ZodType<SpaceBindSessionParams> =
  z.strictObject({
    sessionId: z.uuid(),
    spaceInstanceId: z.uuid(),
    snapshot: SpaceSharedSnapshotSchema.optional(),
  });

export const SpaceNavigateResultParamsSchema: z.ZodType<SpaceNavigateResultParams> =
  z.union([
    z.strictObject({
      requestId: z.uuid(),
      result: z.strictObject({ path: SpacePathSchema }),
    }),
    z.strictObject({
      requestId: z.uuid(),
      error: z.strictObject({
        code: z.number().int(),
        message: z.string().max(4096),
      }),
    }),
  ]);

export const SpaceReportStateParamsSchema: z.ZodType<SpaceReportStateParams> =
  z.union([
    z.strictObject({ spaceId: SpaceIdSchema, path: SpacePathSchema }),
    z.strictObject({ spaceId: SpaceIdSchema, menuChanged: z.literal(true) }),
  ]);
