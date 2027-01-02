/**
 * Spaces (issue 2016): JSON-RPC 2.0 messages between a Space frame and Ptah
 * (`implementation-plan.md` 3.4; MCP Apps spec 2026-01-26 lines 411-485,
 * 960-1220; issue section 4).
 *
 * `parseSpaceInbound` applies bridge rule 5 (shape). The sender, origin, size,
 * rate and order rules (1-4, 6) belong to the bridge itself, which runs them
 * before this parse. A notification never gets a reply, also not an error.
 */
import { z } from 'zod';
import { McpToolNameSchema } from './space-launch-meta.schemas';
import { SpacePathSchema } from './space-path';

export const SPACE_BRIDGE_PROTOCOL_VERSION = '2026-01-26';
export const SPACE_BRIDGE_MAX_MESSAGE_BYTES = 256 * 1024;

/** Announced in `hostCapabilities.experimental` of the `ui/initialize` result. */
export const SPACE_HOST_EXTENSION = {
  'ptah.live/space': { version: 1, prompt: true },
} as const;

export const SPACE_BRIDGE_ERROR = {
  invalidRequest: -32600,
  methodNotFound: -32601,
  invalidParams: -32602,
  internalError: -32603,
  rateLimited: -32000,
  chatUnavailable: -32002,
  superseded: -32003,
} as const;

/** Rule 6: before `ui/notifications/initialized`, only these are accepted. */
export const SPACE_BRIDGE_PRE_INIT_METHODS: ReadonlySet<string> = new Set([
  'ui/initialize',
  'ping',
  'ui/notifications/initialized',
]);

export const SPACE_SELECTION_LIMITS = {
  itemsMax: 200,
  labelMax: 200,
  typeMax: 100,
  idMax: 200,
  titleMax: 200,
} as const;

export const SPACE_PROMPT_LIMITS = {
  promptMax: 4000,
  itemsMax: 50,
  /** Most characters of the Space composer draft after an app adds text; the dock refuses to add beyond it. */
  draftMax: 8000,
} as const;

const UI_MESSAGE_BLOCKS_MAX = 20;

const EmptyParamsSchema = z.looseObject({}).optional();

const InitializeParamsSchema = z.looseObject({
  protocolVersion: z.string().max(64).optional(),
  appInfo: z.looseObject({}).optional(),
  appCapabilities: z.looseObject({}).optional(),
});

const ToolsCallParamsSchema = z.looseObject({
  name: McpToolNameSchema,
  arguments: z.record(z.string(), z.unknown()).optional(),
});

const ResourcesReadParamsSchema = z.looseObject({
  uri: z.string().min(1).max(2048),
});

const OpenLinkParamsSchema = z.looseObject({
  url: z.string().min(1).max(2048),
});

export const SpaceLocationChangedParamsSchema = z.looseObject({
  path: SpacePathSchema,
  title: z.string().max(SPACE_SELECTION_LIMITS.titleMax),
});

export const SpaceSelectionItemSchema = z.looseObject({
  type: z.string().min(1).max(SPACE_SELECTION_LIMITS.typeMax),
  id: z.string().min(1).max(SPACE_SELECTION_LIMITS.idMax),
  label: z.string().max(SPACE_SELECTION_LIMITS.labelMax),
});

export const SpaceSelectionChangedParamsSchema = z.looseObject({
  items: z.array(SpaceSelectionItemSchema).max(SPACE_SELECTION_LIMITS.itemsMax),
});

export const SpaceSharedSnapshotSchema = z.strictObject({
  space: z.strictObject({
    title: z.string().max(SPACE_SELECTION_LIMITS.titleMax),
    origin: z.string().min(1).max(2048),
  }),
  path: SpacePathSchema,
  title: z.string().max(SPACE_SELECTION_LIMITS.titleMax),
  selection: z
    .array(SpaceSelectionItemSchema.strict())
    .max(SPACE_SELECTION_LIMITS.itemsMax),
});

export const SpaceTurnContextSchema = z.strictObject({
  spaceInstanceId: z.uuid(),
  snapshot: SpaceSharedSnapshotSchema,
});

const SizeChangedParamsSchema = z.looseObject({
  width: z.number().optional(),
  height: z.number().optional(),
});

const LogMessageParamsSchema = z.looseObject({});

const PromptTextSchema = z
  .string()
  .min(1)
  .max(SPACE_PROMPT_LIMITS.promptMax)
  .refine((value) => value.trim().length > 0, {
    message: 'Prompt must not be only whitespace',
  });

export const SpaceSubmitPromptParamsSchema = z.looseObject({
  prompt: PromptTextSchema,
  path: SpacePathSchema.optional(),
  items: z
    .array(SpaceSelectionItemSchema)
    .max(SPACE_PROMPT_LIMITS.itemsMax)
    .optional(),
});

const TextContentBlockSchema = z.looseObject({
  type: z.literal('text'),
  text: z.string(),
});

const OtherContentBlockSchema = z.looseObject({
  type: z.string().refine((value) => value !== 'text'),
});

const ContentBlockSchema = z.union([
  TextContentBlockSchema,
  OtherContentBlockSchema,
]);

export const SpaceUiMessageParamsSchema = z
  .looseObject({
    role: z.literal('user'),
    content: z.union([
      TextContentBlockSchema,
      z.array(ContentBlockSchema).max(UI_MESSAGE_BLOCKS_MAX),
    ]),
  })
  .transform(({ content }) => {
    const blocks = Array.isArray(content) ? content : [content];
    const prompt = blocks
      .filter(
        (block): block is z.infer<typeof TextContentBlockSchema> =>
          block.type === 'text',
      )
      .map((block) => block.text)
      .join('\n');
    return { prompt };
  })
  .pipe(
    z.object({
      prompt: PromptTextSchema,
    }),
  );

/** App to Ptah requests. */
const REQUEST_PARAMS: Readonly<Record<string, z.ZodType>> = {
  'ui/initialize': InitializeParamsSchema,
  ping: EmptyParamsSchema,
  'tools/call': ToolsCallParamsSchema,
  'resources/read': ResourcesReadParamsSchema,
  'ui/open-link': OpenLinkParamsSchema,
  'ui/message': SpaceUiMessageParamsSchema,
  'ptah/space/submit-prompt': SpaceSubmitPromptParamsSchema,
};

/** App to Ptah notifications in milestone 1. */
const NOTIFICATION_PARAMS: Readonly<Record<string, z.ZodType>> = {
  'ui/notifications/initialized': EmptyParamsSchema,
  'ptah/space/location-changed': SpaceLocationChangedParamsSchema,
  'ptah/space/selection-changed': SpaceSelectionChangedParamsSchema,
  'ptah/space/menu-changed': EmptyParamsSchema,
  'ui/notifications/size-changed': SizeChangedParamsSchema,
  'notifications/message': LogMessageParamsSchema,
};

/** Ptah to app: `ptah/space/navigate` request params and result. */
export const SpaceHighlightSchema = z.looseObject({
  type: z.string().min(1).max(SPACE_SELECTION_LIMITS.typeMax),
  id: z.string().min(1).max(SPACE_SELECTION_LIMITS.idMax),
});
export const SpaceNavigateParamsSchema = z.strictObject({
  path: SpacePathSchema,
  highlight: z
    .array(SpaceHighlightSchema)
    .max(SPACE_SELECTION_LIMITS.itemsMax)
    .optional(),
});
export const SpaceNavigateResultSchema = z.looseObject({
  path: SpacePathSchema,
});

/** Ptah to app: `ptah/space/visibility-changed` params. */
export const SpaceVisibilityChangedParamsSchema = z.strictObject({
  visible: z.boolean(),
});

export type SpaceBridgeId = string | number;
export type SpaceLocationChangedParams = z.infer<
  typeof SpaceLocationChangedParamsSchema
>;
export type SpaceSelectionItem = z.infer<typeof SpaceSelectionItemSchema>;
export type SpacePromptRequest = {
  readonly prompt: string;
  readonly path?: string;
  readonly items?: readonly { type: string; id: string; label: string }[];
};
export type SpaceNavigateParams = z.infer<typeof SpaceNavigateParamsSchema>;
export type SpaceNavigateResult = z.infer<typeof SpaceNavigateResultSchema>;

export interface SpaceBridgeErrorObject {
  readonly code: number;
  readonly message: string;
  readonly data?: unknown;
}

export type SpaceInboundParse =
  | {
      readonly ok: true;
      readonly kind: 'request';
      readonly id: SpaceBridgeId;
      readonly method: string;
      readonly params: unknown;
    }
  | {
      readonly ok: true;
      readonly kind: 'notification';
      readonly method: string;
      readonly params: unknown;
    }
  | {
      readonly ok: true;
      readonly kind: 'response';
      readonly id: SpaceBridgeId;
      readonly result: unknown;
    }
  | {
      readonly ok: true;
      readonly kind: 'response';
      readonly id: SpaceBridgeId;
      readonly error: SpaceBridgeErrorObject;
    }
  | {
      readonly ok: false;
      /** The error reply to send, or null when the message gets no reply. */
      readonly reply: {
        readonly id: SpaceBridgeId;
        readonly code: number;
        readonly message: string;
      } | null;
    };

export const SpaceBridgeIdSchema = z.union([
  z.string().min(1).max(200),
  z.number().int().safe(),
]);
const ErrorObjectSchema = z.looseObject({
  code: z.number().int(),
  message: z.string().max(4096),
  data: z.unknown().optional(),
});

const DROP: SpaceInboundParse = { ok: false, reply: null };

const hasOwn = (table: object, key: string): boolean =>
  Object.prototype.hasOwnProperty.call(table, key);

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** Bridge rule 5: checks the JSON-RPC envelope and the params of each method. */
export function parseSpaceInbound(message: unknown): SpaceInboundParse {
  if (!isRecord(message) || message['jsonrpc'] !== '2.0') return DROP;
  const hasId = 'id' in message;
  const hasMethod = 'method' in message;

  if (!hasMethod) {
    const id = SpaceBridgeIdSchema.safeParse(message['id']);
    if (!id.success) return DROP;
    const hasResult = 'result' in message;
    const hasError = 'error' in message;
    if (hasResult === hasError) return DROP;
    if (hasResult)
      return {
        ok: true,
        kind: 'response',
        id: id.data,
        result: message['result'],
      };
    const error = ErrorObjectSchema.safeParse(message['error']);
    return error.success
      ? { ok: true, kind: 'response', id: id.data, error: error.data }
      : DROP;
  }

  const method = message['method'];
  if (typeof method !== 'string' || method.length === 0 || method.length > 200)
    return DROP;
  const params = message['params'];

  if (!hasId) {
    const schema = hasOwn(NOTIFICATION_PARAMS, method)
      ? NOTIFICATION_PARAMS[method]
      : undefined;
    if (!schema) return DROP;
    const parsed = schema.safeParse(params);
    return parsed.success
      ? { ok: true, kind: 'notification', method, params: parsed.data }
      : DROP;
  }

  const id = SpaceBridgeIdSchema.safeParse(message['id']);
  if (!id.success) return DROP;
  const schema = hasOwn(REQUEST_PARAMS, method)
    ? REQUEST_PARAMS[method]
    : undefined;
  if (!schema) {
    return {
      ok: false,
      reply: {
        id: id.data,
        code: SPACE_BRIDGE_ERROR.methodNotFound,
        message: 'Method not found',
      },
    };
  }
  const parsed = schema.safeParse(params);
  if (!parsed.success) {
    return {
      ok: false,
      reply: {
        id: id.data,
        code: SPACE_BRIDGE_ERROR.invalidParams,
        message: 'Invalid params',
      },
    };
  }
  return {
    ok: true,
    kind: 'request',
    id: id.data,
    method,
    params: parsed.data,
  };
}
