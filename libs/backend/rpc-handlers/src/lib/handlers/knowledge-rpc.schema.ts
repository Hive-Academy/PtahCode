import { z } from 'zod';
import {
  KNOWLEDGE_RELEASE_BRANCHES,
  KNOWLEDGE_REVIEW_DECISIONS,
  KNOWLEDGE_SOURCE_KINDS,
} from '@ptah-extension/knowledge-contracts';

const id = z.string().trim().min(1);
const scope = {
  workspaceRoot: z.string().min(1).nullish(),
  sessionId: id.nullish(),
};
const source = z.strictObject({ sourceId: id });
const base = z.strictObject({ baseId: id });

export const KnowledgeListBasesParamsSchema = z.strictObject({});
export const KnowledgeCreateBaseParamsSchema = z.strictObject({
  name: z.string().trim().min(1),
  description: z.string().optional(),
});

export const KnowledgeAddSourceParamsSchema = z.strictObject({
  baseId: id,
  kind: z.enum(KNOWLEDGE_SOURCE_KINDS),
  title: z.string().trim().min(1),
  rootPath: z
    .string()
    .refine((path) => path.trim().length > 0 && !path.includes('\0')),
  sourceUrl: z.httpUrl().optional(),
  capturedDate: z.iso.date(),
});
export const KnowledgeListSourcesParamsSchema = base;

export const KnowledgePrepareSourceParamsSchema = source.extend({
  restart: z.boolean().optional(),
});
export const KnowledgeCancelPrepareParamsSchema = source;
export const KnowledgeGetReviewParamsSchema = source;
export const KnowledgeSetReviewDecisionParamsSchema = source.extend({
  documentId: id.optional(),
  decision: z.enum(KNOWLEDGE_REVIEW_DECISIONS),
  reason: z.string().optional(),
});
export const KnowledgeCommitSourceParamsSchema = source;
export const KnowledgeDeleteSourceParamsSchema = source;

export const KnowledgeGetBindingParamsSchema = z.strictObject(scope);
export const KnowledgeSetBindingParamsSchema = z.strictObject({
  ...scope,
  baseId: id,
  enabled: z.boolean(),
  disclosureAcknowledged: z.boolean().optional(),
  // Omitted leaves the stored decision state alone; there is no way to clear
  // one, because "not set" is the state a project starts in and going back to
  // it would only hide a choice the user already made.
  decisionBranch: z.enum(KNOWLEDGE_RELEASE_BRANCHES).optional(),
});

export const KnowledgeSearchParamsSchema = z.strictObject({
  ...scope,
  baseId: id.optional(),
  query: z.string().trim().min(1),
  limit: z.int().positive().optional(),
});
export const KnowledgeCoverageParamsSchema = base;
