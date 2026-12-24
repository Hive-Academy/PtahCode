/**
 * Boundary schemas of the `github:*` methods. They check the shape and the
 * size; the setup service checks names, addresses, paths and ownership.
 */

import {
  WORKSPACE_PATH_MAX_CHARS,
  type GithubPageTarget,
  type GithubStartOperationParams,
} from '@ptah-extension/shared';
import { z } from 'zod';

const Id = z.uuid();
const Login = z.string().min(1).max(100);
const Generation = z.number().int().nonnegative();
const RepositoryName = z.string().min(1).max(100);

const StartBase = {
  requestId: Id,
  expectedLogin: Login,
  accountGeneration: Generation,
  destinationId: Id,
  expectedChildPath: z.string().min(1).max(WORKSPACE_PATH_MAX_CHARS),
};

export const GithubNoParamsSchema = z.strictObject({});
export const GithubReadinessParamsSchema = z.strictObject({
  refresh: z.boolean().optional(),
});
export const GithubInstallIdSchema = z.strictObject({ installId: Id });
export const GithubAttemptIdSchema = z.strictObject({ attemptId: Id });
export const GithubOperationIdSchema = z.strictObject({ operationId: Id });
export const GithubSignOutParamsSchema = z.strictObject({
  expectedLogin: Login,
  accountGeneration: Generation,
});
export const GithubPageTargetSchema: z.ZodType<GithubPageTarget> =
  z.discriminatedUnion('target', [
    z.strictObject({ target: z.enum(['sign-in', 'git-downloads']) }),
    z.strictObject({ target: z.literal('repository'), operationId: Id }),
  ]);
export const GithubListRepositoriesParamsSchema = z.strictObject({
  page: z.number().int().min(1),
  accountGeneration: Generation,
});
export const GithubListOwnersParamsSchema = z.strictObject({
  accountGeneration: Generation,
});
export const GithubStartOperationParamsSchema: z.ZodType<GithubStartOperationParams> =
  z.discriminatedUnion('kind', [
    z.strictObject({
      ...StartBase,
      kind: z.literal('clone'),
      repository: z.string().min(1).max(300),
    }),
    z.strictObject({
      ...StartBase,
      kind: z.literal('create'),
      owner: Login,
      ownerChoiceId: Id,
      retryId: Id.optional(),
      name: RepositoryName,
      description: z
        .string()
        .max(350)
        .regex(/^\P{Cc}*$/u)
        .optional(),
      visibility: z.enum(['private', 'public']),
    }),
    z.strictObject({
      ...StartBase,
      kind: z.literal('clone-created'),
      operationId: Id,
    }),
  ]);
export const GithubAnswerAccessParamsSchema = z.strictObject({
  operationId: Id,
  answer: z.enum(['allow', 'not-now']),
});
