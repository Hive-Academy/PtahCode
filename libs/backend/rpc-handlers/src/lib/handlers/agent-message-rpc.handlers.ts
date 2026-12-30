import { inject, injectable } from 'tsyringe';
import { z } from 'zod';
import {
  AGENT_MESSAGE_MAX_CHARS,
  AgentId,
  LANE_TURN_MAX_FILES,
  LANE_TURN_MAX_IMAGES,
  MAX_IMAGE_SIZE_BYTES,
  isBase64Text,
  type AgentDeliveryReceipt,
  type AgentGetLaneComposerOptionsResult,
  type AgentGetQueuedMessageBodyResult,
  type AgentListMessageReceiptsResult,
  type AgentListParentDeliveriesResult,
  type AgentMessageOutcome,
  type AgentMessagePreview,
  type AgentMessageSender,
  type ParentDeliveryView,
} from '@ptah-extension/shared';
import {
  CLI_AGENT_RUNTIME_TOKENS,
  LaneCompletionNotifier,
  ParentDeliveryDrainerService,
  type AgentMessageCoordinator,
} from '@ptah-extension/cli-agent-runtime';
import { RpcHandler, RpcUserError, TOKENS } from '@ptah-extension/vscode-core';

const agentId = z.string().refine(AgentId.validate).transform(AgentId.from);
const messageId = z.string().uuid();
const parentSessionId = z.string().min(1).max(200);
/** Both current id formats, matched exactly (`lane-delivery:report:…` and `lane-delivery:<agentId>:<completedAt>`). */
const parentDeliveryId = z.custom<ParentDeliveryView['deliveryId']>(
  (value) =>
    typeof value === 'string' && /^lane-delivery:\S{1,480}$/.test(value),
);
const previewSchema = z
  .object({ agentId, delivery: z.enum(['queue', 'now']).optional() })
  .strict();
/**
 * Model and effort ids as providers list them: `claude-opus-4@1m`, `opus[1m]`,
 * `openai/gpt-5`, `gemini-4-hydrogen-low`, agy's `Gemini 3.1 Pro (High)`, `high`.
 * No control characters, no surrounding whitespace, and no leading `-`, so an
 * id handed to a CLI argument list cannot read as a flag.
 */
const turnSetting = z
  .string()
  .min(1)
  .max(200)
  .regex(/^(?!-)[^\p{Cc}]+$/u)
  .refine((value) => value.trim() === value);
/** Base64 text of one image at most `MAX_IMAGE_SIZE_BYTES` decoded. */
const MAX_IMAGE_BASE64_CHARS = Math.ceil((MAX_IMAGE_SIZE_BYTES * 4) / 3);
/** `abort`: zod v4 still runs later checks after a failed `max`; an oversize string must not reach the scan. */
const imageSchema = z
  .object({
    data: z
      .string()
      .min(1)
      .max(MAX_IMAGE_BASE64_CHARS, { abort: true })
      .refine((data) => isBase64Text(data, { requireData: true })),
    mediaType: z
      .string()
      .max(100)
      .regex(/^image\/[A-Za-z0-9.+-]+$/),
  })
  .strict();
const turnSchema = z
  .object({
    model: turnSetting.optional(),
    reasoningEffort: turnSetting.optional(),
    files: z
      .array(z.string().min(1).max(4096))
      .max(LANE_TURN_MAX_FILES)
      .optional(),
    images: z.array(imageSchema).max(LANE_TURN_MAX_IMAGES).optional(),
  })
  .strict();
/**
 * `agent:sendMessage`'s idempotencyKey length limit. A remote gateway's own
 * device-scoping of this key (P2 round 9) must refuse a key it cannot fit a
 * device namespace onto instead of truncating it, so it reuses this exact
 * number rather than a second copy that could drift from the regex below.
 */
export const SEND_MESSAGE_IDEMPOTENCY_KEY_MAX_CHARS = 128;
const sendSchema = z
  .object({
    agentId,
    message: z.string().max(AGENT_MESSAGE_MAX_CHARS),
    delivery: z.enum(['queue', 'now', 'steer']).optional(),
    allowPartialTurnLoss: z.boolean().optional(),
    idempotencyKey: z
      .string()
      .regex(
        new RegExp(
          `^[A-Za-z0-9._:-]{1,${SEND_MESSAGE_IDEMPOTENCY_KEY_MAX_CHARS}}$`,
        ),
      )
      .optional(),
    turn: turnSchema.optional(),
  })
  .strict()
  // Text, or images alone (an image-only message); never neither.
  .refine(
    (value) =>
      value.message.trim().length > 0 || (value.turn?.images?.length ?? 0) > 0,
  );
/**
 * Exported so a gateway's own duplicate pre-check (P2 round 9) can gate
 * itself on the exact same validation `agent:sendMessage` runs, instead of
 * a hand-rolled partial check that could accept params the real handler
 * would refuse.
 */
export function isValidSendMessageParams(params: unknown): boolean {
  return sendSchema.safeParse(params ?? {}).success;
}

const composerOptionsSchema = z.object({ agentId }).strict();
const receiptSchema = z.object({ agentId, messageId }).strict();
const listReceiptsSchema = z
  .object({
    agentId: agentId.optional(),
    parentSessionId: parentSessionId.optional(),
  })
  .strict();
const retryMessageSchema = z
  .object({ agentId, messageId, confirmDuplicateRisk: z.boolean().optional() })
  .strict();
const listParentSchema = z
  .object({ parentSessionId: parentSessionId.optional() })
  .strict();
const retryParentSchema = z
  .object({
    deliveryId: parentDeliveryId,
    confirmDuplicateRisk: z.boolean().optional(),
  })
  .strict();
const cancelParentSchema = z.object({ deliveryId: parentDeliveryId }).strict();

/** Settled and cancelled receipts kept in a list; undelivered ones are never cut. */
const MAX_FINISHED_RECEIPTS = 256;
const FINISHED_STATES = new Set<AgentDeliveryReceipt['state']>([
  'settled',
  'cancelled',
]);
/** The renderer is the user: it may see and act on every envelope. */
const USER: AgentMessageSender = { kind: 'user' };

function parse<T extends z.ZodType>(schema: T, input: unknown): z.output<T> {
  const result = schema.safeParse(input ?? {});
  if (!result.success)
    throw new RpcUserError(
      'Invalid agent message parameters.',
      'INVALID_PARAMS',
    );
  return result.data;
}

type ParentMutation = Awaited<
  ReturnType<ParentDeliveryDrainerService['retry']>
>;

/**
 * Renderer RPC for lane messages and parent deliveries (Component 12). Every
 * method validates its params with a strict schema; the sender is always the
 * user, never a param.
 */
@injectable()
export class AgentMessageRpcHandlers {
  static readonly METHODS = [
    'agent:previewMessage',
    'agent:sendMessage',
    'agent:getMessageReceipt',
    'agent:listMessageReceipts',
    'agent:getQueuedMessageBody',
    'agent:getLaneComposerOptions',
    'agent:retryMessage',
    'agent:cancelMessage',
    'agent:listParentDeliveries',
    'agent:retryParentDelivery',
    'agent:cancelParentDelivery',
  ] as const;

  constructor(
    @inject(TOKENS.RPC_HANDLER) private readonly rpc: RpcHandler,
    @inject(CLI_AGENT_RUNTIME_TOKENS.AGENT_MESSAGE_COORDINATOR)
    private readonly coordinator: AgentMessageCoordinator,
    @inject(ParentDeliveryDrainerService)
    private readonly parentDelivery: Pick<
      ParentDeliveryDrainerService,
      'list' | 'toView' | 'retry' | 'cancel'
    >,
    @inject(LaneCompletionNotifier)
    private readonly laneCompletion: Pick<
      LaneCompletionNotifier,
      'retryUnsaved'
    >,
  ) {}

  register(): void {
    this.rpc.registerMethod<unknown, AgentMessagePreview>(
      'agent:previewMessage',
      async (input) => this.coordinator.preview(parse(previewSchema, input)),
    );
    this.rpc.registerMethod<unknown, AgentMessageOutcome>(
      'agent:sendMessage',
      (input) => this.coordinator.send(parse(sendSchema, input), USER),
    );
    this.rpc.registerMethod<unknown, AgentDeliveryReceipt>(
      'agent:getMessageReceipt',
      (input) => {
        const params = parse(receiptSchema, input);
        return this.coordinator.getReceipt(
          params.agentId,
          params.messageId,
          USER,
        );
      },
    );
    this.rpc.registerMethod<unknown, AgentListMessageReceiptsResult>(
      'agent:listMessageReceipts',
      async (input) => {
        const receipts = await this.coordinator.listReceipts(
          parse(listReceiptsSchema, input),
        );
        return { receipts: newestFirstBounded(receipts) };
      },
    );
    this.rpc.registerMethod<unknown, AgentGetQueuedMessageBodyResult>(
      'agent:getQueuedMessageBody',
      async (input) => {
        const params = parse(receiptSchema, input);
        return this.coordinator.getMessage(
          params.agentId,
          params.messageId,
          USER,
        );
      },
    );
    this.rpc.registerMethod<unknown, AgentGetLaneComposerOptionsResult>(
      'agent:getLaneComposerOptions',
      async (input) =>
        this.composerOptions(parse(composerOptionsSchema, input).agentId),
    );
    this.rpc.registerMethod<unknown, AgentMessageOutcome>(
      'agent:retryMessage',
      (input) => {
        const params = parse(retryMessageSchema, input);
        return this.coordinator.retry(params.agentId, params.messageId, USER, {
          confirmDuplicateRisk: params.confirmDuplicateRisk,
        });
      },
    );
    this.rpc.registerMethod<unknown, AgentDeliveryReceipt>(
      'agent:cancelMessage',
      (input) => {
        const params = parse(receiptSchema, input);
        return this.coordinator.cancel(params.agentId, params.messageId, USER);
      },
    );
    this.rpc.registerMethod<unknown, AgentListParentDeliveriesResult>(
      'agent:listParentDeliveries',
      async (input) => {
        const params = parse(listParentSchema, input);
        const deliveries = this.parentDelivery
          .list(params.parentSessionId)
          .map((envelope) => this.parentDelivery.toView(envelope));
        return { deliveries };
      },
    );
    this.rpc.registerMethod<unknown, ParentDeliveryView>(
      'agent:retryParentDelivery',
      (input) => this.retryParentDelivery(parse(retryParentSchema, input)),
    );
    this.rpc.registerMethod<unknown, ParentDeliveryView>(
      'agent:cancelParentDelivery',
      async (input) => {
        const { deliveryId } = parse(cancelParentSchema, input);
        if (!this.holds(deliveryId)) throw notFound();
        return this.parentView(
          deliveryId,
          await this.parentDelivery.cancel(deliveryId),
        );
      },
    );
  }

  /**
   * The lane's models, efforts and commands. A failed lookup is a result
   * with `error` beside the lists the host still has, never a throw (the
   * composer shows both and offers Retry).
   */
  private async composerOptions(
    agentId: AgentId,
  ): Promise<AgentGetLaneComposerOptionsResult> {
    try {
      const view = await this.coordinator.turnOptions(agentId);
      return {
        models: view.models.map((model) => ({
          id: model.id,
          name: model.name,
          ...(model.isFallback ? { isFallback: true } : {}),
        })),
        efforts: [...view.efforts],
        ...(view.unsendableEfforts?.length
          ? { unsendableEfforts: [...view.unsendableEfforts] }
          : {}),
        ...(view.currentModel ? { currentModel: view.currentModel } : {}),
        ...(view.currentEffort ? { currentEffort: view.currentEffort } : {}),
        commands: view.commands.map((command) => ({
          name: command.name,
          group: command.group,
          ...(command.description ? { description: command.description } : {}),
        })),
        ...(view.error ? { error: view.error } : {}),
        ...(view.unavailableReason
          ? { unavailableReason: view.unavailableReason }
          : {}),
      };
    } catch {
      // degradation-audit: reported - the coordinator logs lookup failures; the composer shows `error`.
      return {
        models: [],
        efforts: [],
        commands: [],
        error: 'Lane options could not be read.',
      };
    }
  }

  /**
   * A stored delivery is retried in the store. An id with no store record may
   * name a completion that was never saved; the notifier saves it once.
   */
  private async retryParentDelivery(
    params: z.output<typeof retryParentSchema>,
  ): Promise<ParentDeliveryView> {
    if (!this.holds(params.deliveryId)) {
      const unsaved = await this.laneCompletion.retryUnsaved(params.deliveryId);
      if (!unsaved) throw notFound();
      return unsaved;
    }
    const result = await this.parentDelivery.retry(params.deliveryId, {
      confirmDuplicateRisk: params.confirmDuplicateRisk,
    });
    return this.parentView(params.deliveryId, result);
  }

  private holds(deliveryId: string): boolean {
    return this.parentDelivery
      .list()
      .some((envelope) => envelope.id === deliveryId);
  }

  private parentView(
    deliveryId: string,
    result: ParentMutation,
  ): ParentDeliveryView {
    if (!('refused' in result)) return this.parentDelivery.toView(result);
    switch (result.refused) {
      case 'confirmation-required':
        throw new RpcUserError(
          'This delivery may already have reached the parent. Retry with confirmDuplicateRisk to send it again.',
          'INVALID_PARAMS',
        );
      case 'parent-session-deleted':
        throw new RpcUserError(
          'The parent session is being deleted.',
          'SESSION_NOT_FOUND',
        );
      case 'storage-unavailable':
        // The store answers a missing id with this refusal too; a record removed meanwhile is not found.
        if (!this.holds(deliveryId)) throw notFound();
        throw new RpcUserError(
          'Parent delivery storage is unavailable.',
          'PERSISTENCE_UNAVAILABLE',
        );
      case 'parent-inbox-full':
        throw new RpcUserError(
          'The parent inbox is full.',
          'PERSISTENCE_UNAVAILABLE',
        );
    }
  }
}

function notFound(): RpcUserError {
  return new RpcUserError('Parent delivery not found.', 'MESSAGE_ID_NOT_FOUND');
}

/** Newest first: every undelivered receipt, plus at most 256 settled or cancelled ones. */
function newestFirstBounded(
  receipts: readonly AgentDeliveryReceipt[],
): AgentDeliveryReceipt[] {
  let finished = 0;
  return [...receipts]
    .sort((a, b) => b.createdAt - a.createdAt)
    .filter(
      (receipt) =>
        !FINISHED_STATES.has(receipt.state) ||
        ++finished <= MAX_FINISHED_RECEIPTS,
    );
}
