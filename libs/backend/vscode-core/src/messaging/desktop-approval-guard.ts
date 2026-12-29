/**
 * Approval guard of desktop control.
 *
 * While an agent holds the desktop, the host cannot tell a click of the user
 * from a click of the agent. So the host refuses each approval until the grant
 * ends. Stop (`desktopControl:revoke`) never goes through this guard.
 *
 * The lists are here, in the lowest library that has `RpcUserError` and that
 * the RPC handlers, the agent SDK, the MCP server and the Electron app import.
 */

import { MESSAGE_TYPES, type RpcMethodName } from '@ptah-extension/shared';
import { RpcUserError } from './rpc-types';

/**
 * Kind of the approval that waits because a grant is active. The same union
 * as `DesktopWaitingApprovalKind` of `@ptah-extension/desktop-control-contracts`,
 * which this library cannot import.
 */
export type DesktopControlWaitingApproval =
  | 'permission'
  | 'question'
  | 'settings'
  | 'skill-draft'
  | 'bot-draft'
  | 'approval';

/** RPC methods that approve something or give an agent more power. */
const APPROVAL_RPC_METHODS = {
  'agent:permissionResponse': 'permission',
  'machines:permission.respond': 'permission',
  'settings:set': 'settings',
  'settings:import': 'settings',
  'config:model-set': 'settings',
  'config:autopilot-toggle': 'settings',
  'agent:setConfig': 'settings',
  'capabilities:setEnabled': 'settings',
  'mcpDirectory:setStdioApproval': 'settings',
  'mcpDirectory:makeGlobal': 'settings',
  'browserProfile:save': 'settings',
  'harness:apply': 'approval',
  'harness:create-skill': 'approval',
  'harness:repairBlocked': 'approval',
  'mcpDirectory:install': 'approval',
  'plugins:install-external': 'approval',
  'plugins:add-marketplace': 'approval',
  'skillsSh:install': 'approval',
  'wizard:install-skills-with-consent': 'approval',
  'skillSynthesis:applyProposal': 'approval',
  'agent:installCli': 'approval',
  'github:installCli': 'approval',
  'machines:tunnel.install': 'approval',
  'machines:profile.apply': 'approval',
  'machines:pair': 'approval',
  'machines:pairViaSsh': 'approval',
  'machines:hostKey.confirm': 'approval',
  'gateway:approveBinding': 'approval',
  'gateway:blockBinding': 'approval',
  'gateway:setAllowList': 'approval',
  'gateway:attachSession': 'approval',
  'remoteAccess:enable': 'approval',
  'remoteAccess:createPairingCode': 'approval',
  'remoteAccess:resumePairing': 'approval',
  'remoteAccess:confirmManualMappingTarget': 'approval',
  'bots:create': 'approval',
  'bots:update': 'approval',
  'bots:set-enabled': 'approval',
  'github:answerGitAccess': 'approval',
  'browserProfile:confirmPending': 'approval',
  'diagnostics:go-vet-consent-set': 'approval',
  'auth:setCodexActiveAccountConsent': 'approval',
  'indexing:acknowledgeDisclosure': 'approval',
} as const satisfies Partial<
  Record<RpcMethodName, DesktopControlWaitingApproval>
>;

/** Fire-and-forget renderer messages and MCP tools that approve something. */
const APPROVAL_MESSAGES_AND_TOOLS = {
  [MESSAGE_TYPES.SDK_PERMISSION_RESPONSE]: 'permission',
  [MESSAGE_TYPES.MCP_PERMISSION_RESPONSE]: 'permission',
  [MESSAGE_TYPES.AGENT_MONITOR_PERMISSION_RESPONSE]: 'permission',
  [MESSAGE_TYPES.ASK_USER_QUESTION_RESPONSE]: 'question',
  approval_prompt: 'permission',
  ptah_harness_install_mcp_server: 'approval',
  ptah_harness_create_skill: 'approval',
  ptah_harness_propose_config: 'approval',
} as const satisfies Record<string, DesktopControlWaitingApproval>;

export const DESKTOP_GRANT_APPROVAL_METHODS: Readonly<
  Record<string, DesktopControlWaitingApproval>
> = Object.freeze({ ...APPROVAL_RPC_METHODS, ...APPROVAL_MESSAGES_AND_TOOLS });

/**
 * Approval names of features that are not on `main` yet. The guard refuses
 * them before a handler exists, so the feature cannot land without the guard.
 */
export const PENDING_APPROVAL_METHOD_NAMES: Readonly<
  Record<string, DesktopControlWaitingApproval>
> = Object.freeze({
  'bots:draft-accept': 'bot-draft',
  'bots:draft-enable': 'bot-draft',
  'harness:skill-draft-accept': 'skill-draft',
  'desktopControl:setEnabled': 'settings',
  'desktopControl:grant': 'approval',
});

/** Names that look like an approval, or are close to one, and are not. */
export const NON_APPROVAL_METHOD_NAMES: Readonly<Record<string, string>> =
  Object.freeze({
    [MESSAGE_TYPES.SDK_PERMISSION_CLOSE]:
      'Only denies: it closes an expired or unroutable request.',
    'bots:draft-get': 'Read only.',
    'bots:draft-check-name': 'Read only.',
    'bots:draft-reject': 'Lowers the risk: it removes a draft.',
    'bots:draft-renew':
      'Creates a new pending draft that needs a full review again.',
    'desktopControl:revoke': 'Stop only lowers the risk.',
    'desktopControl:getState': 'Read only.',
    'desktopControl:resume':
      'Ends a handoff. Agent input is blocked for the whole handoff.',
    'desktopControl:cancelHandoff':
      'Ends a handoff. Agent input is blocked for the whole handoff.',
    'wizard:preview-skills-for-consent':
      'Read only: lists what a later consent covers.',
    'wizard:cancel-skill-install': 'Stops an installation.',
    'plugins:uninstall-external': 'Removes a plugin.',
    'agent:cancelCliInstall': 'Stops an installation.',
    'agent:getCliInstallState': 'Read only.',
    'agent:pendingPermissions': 'Read only.',
    'agent:e2eSeedPermission':
      'Test seam: it opens a request and answers none.',
    'skillsSh:listInstalled': 'Read only.',
    'skillsSh:uninstall': 'Removes a skill.',
    'mcpDirectory:uninstall': 'Removes a server.',
    'mcpDirectory:listInstalled': 'Read only.',
    'git:applyHunks':
      'Applies a diff of the working tree. It approves nothing.',
    'git:stashApply': 'Restores a stash. It approves nothing.',
    'harness:get-install-migration-notice': 'Read only.',
    'harness:dismiss-install-migration-notice': 'Hides a notice.',
    'review:respondToFinding': 'Writes a review reply. It approves nothing.',
    'diagnostics:go-vet-consent-get': 'Read only.',
    'tasks:hygieneApply': 'Repairs task records. It approves nothing.',
    'remoteAccess:cancelPairingCode': 'Ends a pairing code.',
    'github:cancelInstall': 'Stops an installation.',
    [MESSAGE_TYPES.PERMISSION_REQUEST]: 'Host to renderer: opens a card.',
    [MESSAGE_TYPES.PERMISSION_AUTO_RESOLVED]:
      'Host to renderer: closes a card.',
    [MESSAGE_TYPES.PERMISSION_SESSION_CLEANUP]:
      'Host to renderer: closes the cards of a session.',
    [MESSAGE_TYPES.PERMISSION_PROMPT_CANCELLED]:
      'Host to renderer: closes a card.',
    [MESSAGE_TYPES.AGENT_MONITOR_PERMISSION_REQUEST]:
      'Host to renderer: opens a card.',
    [MESSAGE_TYPES.CLI_INSTALL_PROGRESS]: 'Host to renderer: progress.',
    [MESSAGE_TYPES.REMOTE_ACCESS_DEVICE_PAIRED]: 'Host to renderer: a notice.',
    [MESSAGE_TYPES.REMOTE_ACCESS_PAIRING_CODE_ENDED]:
      'Host to renderer: a notice.',
  });

/** Setters where only "on" is an approval. "Off" lowers the risk. */
const ENABLE_ONLY_METHODS: ReadonlySet<string> = new Set([
  'bots:set-enabled',
  'desktopControl:setEnabled',
]);

/** The places that must call the guard before a grant is possible. */
export const DESKTOP_APPROVAL_GUARD_SITES = [
  'renderer-dispatcher',
  'approval-prompt',
  'sdk-permission',
  'ask-user-question',
] as const;
export type DesktopApprovalGuardSite =
  (typeof DESKTOP_APPROVAL_GUARD_SITES)[number];

/**
 * Why the guard refuses. The host maps its grant state to this plain value:
 * `restart-required` when desktop control did not stop cleanly, so Stop
 * cannot end the refusal.
 */
export type DesktopApprovalRefusalReason = 'grant-active' | 'restart-required';

/**
 * The one text of a refusal, for the user and for the model: the message of
 * the refused call and the reason of each deny the guard builds. The SDK ends
 * the turn on a deny, so the text does not promise that the request waits.
 */
const REFUSAL_TEXT: Readonly<Record<DesktopApprovalRefusalReason, string>> =
  Object.freeze({
    'grant-active':
      'An agent controls the desktop, so Ptah refused this. Ask again after Stop.',
    'restart-required':
      'Desktop control did not stop cleanly. Restart Ptah to answer approvals.',
  });

/**
 * Permission answers that carry a `decision`, and the shape of their deny.
 * A plain `deny` approves nothing, so the guard lets it through and the
 * request settles. `deny_with_message` is refused: its text could come from
 * the agent that holds the desktop.
 *
 * During a grant each deny, passed or converted, is rebuilt from `ids` alone
 * (the fields its schema requires), so no caller text or input (`reason`,
 * `modifiedInput`, ...) reaches the agent. `reason: true` adds the host
 * refusal text as the reason.
 */
interface DenyShape {
  readonly ids: readonly string[];
  readonly reason: boolean;
}
const DENY_SHAPES: Readonly<Record<string, DenyShape>> = Object.freeze({
  [MESSAGE_TYPES.SDK_PERMISSION_RESPONSE]: { ids: ['id'], reason: true },
  [MESSAGE_TYPES.MCP_PERMISSION_RESPONSE]: { ids: ['id'], reason: true },
  [MESSAGE_TYPES.AGENT_MONITOR_PERMISSION_RESPONSE]: {
    ids: ['requestId'],
    reason: true,
  },
  'agent:permissionResponse': { ids: ['requestId'], reason: true },
  // `MachinesPermissionRespondParamsSchema` requires the three ids.
  'machines:permission.respond': {
    ids: ['machineId', 'sessionId', 'requestId'],
    reason: false,
  },
});

/**
 * Fire-and-forget answers that the host can decline, and the field that holds
 * the id of the request. A refused answer of these types declines the request.
 */
const DECLINE_ID_FIELDS: Readonly<Record<string, 'id'>> = Object.freeze({
  [MESSAGE_TYPES.ASK_USER_QUESTION_RESPONSE]: 'id',
});

/**
 * What the renderer dispatcher does with a fire-and-forget answer:
 * - `pass`: send it on unchanged (no grant, or not an approval);
 * - `deny`: send `answer`, a minimal deny of the same request, in its place.
 *   `refused` is false when the answer was already a plain deny;
 * - `decline`: refused; the caller declines the request `id`;
 * - `drop`: refused, and the type has no deny shape. The caller drops it.
 */
export type DesktopGuardedAnswer =
  | { readonly outcome: 'pass' }
  | {
      readonly outcome: 'deny';
      readonly answer: Readonly<Record<string, unknown>>;
      readonly refused: boolean;
    }
  | { readonly outcome: 'decline'; readonly id: string }
  | { readonly outcome: 'drop' };

function lookUp(
  names: Readonly<Record<string, DesktopControlWaitingApproval>>,
  method: string,
): DesktopControlWaitingApproval | undefined {
  return Object.hasOwn(names, method) ? names[method] : undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function nonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0;
}

function onlyDenies(method: string, params: unknown): boolean {
  return (
    Object.hasOwn(DENY_SHAPES, method) &&
    isRecord(params) &&
    params['decision'] === 'deny'
  );
}

/**
 * The minimal deny of the same request, or undefined for a type without a
 * deny shape or a payload without its ids.
 */
function denyOf(
  type: string,
  payload: unknown,
  reason: string,
): Readonly<Record<string, unknown>> | undefined {
  const shape = Object.hasOwn(DENY_SHAPES, type) ? DENY_SHAPES[type] : null;
  if (!shape || !isRecord(payload)) return undefined;
  const deny: Record<string, unknown> = {};
  for (const field of shape.ids) {
    const id = payload[field];
    if (!nonEmptyString(id)) return undefined;
    deny[field] = id;
  }
  deny['decision'] = 'deny';
  if (shape.reason) deny['reason'] = reason;
  return deny;
}

/** The id of a request the host can decline, or undefined. */
function declineIdOf(type: string, payload: unknown): string | undefined {
  const field = Object.hasOwn(DECLINE_ID_FIELDS, type)
    ? DECLINE_ID_FIELDS[type]
    : undefined;
  if (field === undefined || !isRecord(payload)) return undefined;
  const id = payload[field];
  return nonEmptyString(id) ? id : undefined;
}

function turnsOff(params: unknown): boolean {
  return (
    typeof params === 'object' &&
    params !== null &&
    Object.hasOwn(params, 'enabled') &&
    (params as { enabled?: unknown }).enabled === false
  );
}

export class DesktopApprovalGuard {
  private readonly sites = new Set<DesktopApprovalGuardSite>();
  private readonly refusalListeners = new Set<
    (kind: DesktopControlWaitingApproval) => void
  >();
  private isActive: (() => boolean) | undefined;
  private refusalReason: (() => DesktopApprovalRefusalReason) | undefined;

  /** Each call site registers when it is built. */
  registerSite(site: DesktopApprovalGuardSite): void {
    this.sites.add(site);
  }

  /**
   * The host binds the grant state, and optionally why it refuses (read only
   * while the grant is active). Returns the release function.
   */
  bindGrantActivity(
    isActive: () => boolean,
    refusalReason?: () => DesktopApprovalRefusalReason,
  ): () => void {
    this.isActive = isActive;
    this.refusalReason = refusalReason;
    return () => {
      if (this.isActive !== isActive) return;
      this.isActive = undefined;
      this.refusalReason = undefined;
    };
  }

  /** `DesktopApprovalGuardProbe`: no grant is possible until this is true. */
  isReady(): boolean {
    return (
      this.isActive !== undefined &&
      DESKTOP_APPROVAL_GUARD_SITES.every((site) => this.sites.has(site))
    );
  }

  isGrantActive(): boolean {
    return this.activity() !== undefined;
  }

  /** The text of a refusal now, for the user and the model. */
  refusalText(): string {
    return REFUSAL_TEXT[this.activity() ?? 'grant-active'];
  }

  /** Why approvals are refused now, or undefined when they are not. */
  private activity(): DesktopApprovalRefusalReason | undefined {
    if (!this.isActive) return undefined;
    try {
      if (!this.isActive()) return undefined;
      return this.refusalReason?.() === 'restart-required'
        ? 'restart-required'
        : 'grant-active';
    } catch {
      // degradation-audit: reported - fails closed: an unknown grant state
      // refuses each approval, and the caller gets DESKTOP_GRANT_ACTIVE.
      return 'grant-active';
    }
  }

  onRefused(
    listener: (kind: DesktopControlWaitingApproval) => void,
  ): () => void {
    this.refusalListeners.add(listener);
    return () => {
      this.refusalListeners.delete(listener);
    };
  }

  assert(method: string, params?: unknown): void {
    const kind = this.refusedKind(method, params);
    if (kind !== undefined) {
      // The request still waits, so the banner names it.
      this.noteWaiting(kind);
      throw new RpcUserError(this.refusalText(), 'DESKTOP_GRANT_ACTIVE');
    }
  }

  /**
   * Guards the params of an RPC call. Throws for a refused call. During a
   * grant a plain deny is returned rebuilt to its minimal shape; any other
   * call returns `params` unchanged.
   *
   * @throws RpcUserError with code `DESKTOP_GRANT_ACTIVE`
   */
  guardRpcParams(method: string, params: unknown): unknown {
    this.assert(method, params);
    if (!onlyDenies(method, params) || !this.isGrantActive()) return params;
    const deny = denyOf(method, params, this.refusalText());
    if (!deny) {
      throw new RpcUserError(this.refusalText(), 'DESKTOP_GRANT_ACTIVE');
    }
    return deny;
  }

  /**
   * Guards a fire-and-forget answer of the renderer. During a grant a refused
   * answer becomes a minimal deny of the same request where the type has one,
   * or a decline of a request the host can decline, so the request settles
   * and nothing is approved. A plain deny is rebuilt to the minimal shape.
   */
  guardAnswer(type: string, payload: unknown): DesktopGuardedAnswer {
    const kind = this.refusedKind(type, payload);
    if (kind !== undefined) {
      // A deny or a decline settles the request; only a dropped answer
      // leaves it waiting, so only then the banner names it.
      const answer = denyOf(type, payload, this.refusalText());
      if (answer) return { outcome: 'deny', answer, refused: true };
      const id = declineIdOf(type, payload);
      if (id) return { outcome: 'decline', id };
      this.noteWaiting(kind);
      return { outcome: 'drop' };
    }
    if (!onlyDenies(type, payload) || !this.isGrantActive()) {
      return { outcome: 'pass' };
    }
    const answer = denyOf(type, payload, this.refusalText());
    return answer
      ? { outcome: 'deny', answer, refused: false }
      : { outcome: 'drop' };
  }

  /** The kind of approval when the call is refused, else undefined. */
  private refusedKind(
    method: string,
    params: unknown,
  ): DesktopControlWaitingApproval | undefined {
    const kind =
      lookUp(DESKTOP_GRANT_APPROVAL_METHODS, method) ??
      lookUp(PENDING_APPROVAL_METHOD_NAMES, method);
    if (kind === undefined) return undefined;
    if (ENABLE_ONLY_METHODS.has(method) && turnsOff(params)) return undefined;
    if (onlyDenies(method, params)) return undefined;
    if (!this.isGrantActive()) return undefined;
    return kind;
  }

  /** The listeners name the approval that waits in the banner. */
  private noteWaiting(kind: DesktopControlWaitingApproval): void {
    for (const listener of this.refusalListeners) {
      try {
        listener(kind);
      } catch {
        // degradation-audit: optional-capability - the listener only names the
        // waiting approval in the banner. The refusal still happens.
      }
    }
  }
}

/** One guard for the process: the grant arbiter is host-wide too. */
export const desktopApprovalGuard = new DesktopApprovalGuard();

/**
 * Refuses an approval while a desktop grant is active.
 *
 * @throws RpcUserError with code `DESKTOP_GRANT_ACTIVE`
 */
export function assertNoAgentApprovalWhileDesktopGrant(
  method: string,
  params?: unknown,
): void {
  desktopApprovalGuard.assert(method, params);
}
