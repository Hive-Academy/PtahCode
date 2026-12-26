/**
 * The gate in front of every browser tool call: caller identity, policy,
 * approval by a person, audit line, and only then permission to act.
 */

import {
  isGatewayRoutingId,
  type McpCallerBinding,
} from '@ptah-extension/platform-core';
import type {
  BrowserAuditDecision,
  BrowserAuditEvent,
  BrowserAuditLog,
} from './browser-audit-log';
import {
  TOOL_CAPABILITY,
  type BrowserPolicyLogger,
  type BrowserSessionKind,
  type BrowserTool,
} from './browser-policy.types';
import type {
  BrowserAccess,
  BrowserPolicyDenyRule,
  BrowserPolicyEngine,
  BrowserPolicyState,
} from './browser-policy-engine';
import { originOf } from './origin-pattern';

export type BrowserApprovalOutcome = 'approved' | 'rejected' | 'unavailable';

export interface BrowserApprovalRequest {
  readonly sessionId: string;
  readonly tool: BrowserTool;
  readonly origin: string;
  /** What the person is asked to approve. */
  readonly summary: string;
  readonly signal?: AbortSignal;
}

export interface BrowserApprovalPort {
  prompt(request: BrowserApprovalRequest): Promise<BrowserApprovalOutcome>;
}

/** Tool input for the approval card and the audit log. */
export interface BrowserActionDetail {
  readonly selector?: string;
  readonly text?: string;
  readonly expression?: string;
}

export interface BrowserAuthorizeRequest {
  readonly tool: BrowserTool;
  /** The target URL of `navigate`; the current page URL of every other tool. */
  readonly url: string | undefined;
  readonly detail?: BrowserActionDetail;
  readonly signal?: AbortSignal;
}

export type BrowserGuardDenyRule =
  | BrowserPolicyDenyRule
  | 'approval-required-no-person'
  | 'approval-rejected'
  | 'approval-unavailable'
  | 'policy-changed-during-approval'
  | 'page-changed-before-action'
  | 'cancelled'
  | 'audit-log-unavailable'
  | 'policy-check-failed';

export type BrowserAuthorization =
  | {
      readonly allowed: true;
      /** Run the action in THIS browser, not in one that was opened earlier. */
      readonly access: BrowserAccess;
      /**
       * The origin that was checked. The page can navigate while a prompt is
       * open, so the driver must compare it with the live page before it acts.
       */
      readonly origin: string | undefined;
      /**
       * Set when a person approved this one call: the approval is for this exact
       * page address. Absent for a right that covers the whole site.
       */
      readonly approvedUrl?: string;
    }
  | {
      readonly allowed: false;
      readonly rule: BrowserGuardDenyRule;
      /** `Blocked by browser policy: <rule>` and a hint. */
      readonly message: string;
    };

export type BrowserRefusal = Extract<BrowserAuthorization, { allowed: false }>;

/** The session that uses a browser. */
export interface BrowserCaller {
  readonly binding: McpCallerBinding | undefined;
  readonly kind: BrowserSessionKind;
}

export interface BrowserSessionResolution {
  readonly binding: McpCallerBinding | undefined;
  readonly kind: BrowserSessionKind;
  readonly access: BrowserAccess;
  /** The state that `access` comes from. Decide with it, not with a newer one. */
  readonly state: BrowserPolicyState;
}

export interface BrowserPolicyGuardDeps {
  readonly resolveBinding: () => McpCallerBinding | undefined;
  /** A throw means that nobody knows; real profiles are then refused. */
  readonly isChildSession: (sessionId: string) => boolean;
  readonly engine: Pick<
    BrowserPolicyEngine,
    'refresh' | 'current' | 'accessFor' | 'decide'
  >;
  readonly audit: Pick<BrowserAuditLog, 'append'>;
  readonly approval?: BrowserApprovalPort;
  readonly logger?: BrowserPolicyLogger;
}

const HINTS: Readonly<Record<BrowserGuardDenyRule, string>> = {
  'real-profile-disabled':
    'Real browser profiles are turned off for this session.',
  'no-current-origin': 'Navigate to an allowed page first.',
  'sign-in-or-account-security-url':
    'Agents never use sign-in or account-security pages. Ask the user to do this step.',
  'session-kind-max-capability':
    'This type of session does not have the right to use this tool.',
  'origin-not-listed':
    'The user must add this origin to the profile in the browser settings.',
  'approval-required-no-person':
    'This action needs an approval, and nobody can answer in this session.',
  'approval-rejected': 'The user rejected this action. Do not try it again.',
  'approval-unavailable': 'The approval prompt did not get an answer.',
  'policy-changed-during-approval':
    'The browser settings changed while this call was waiting.',
  'page-changed-before-action':
    'The page changed while this call was waiting. Read the page again.',
  cancelled: 'The call was cancelled.',
  'audit-log-unavailable':
    'The audit log cannot be written, so no action is allowed.',
  'policy-check-failed': 'The policy could not be checked.',
};

/** The oldest entry is dropped at this size; its origin is then asked again. */
const MAX_REMEMBERED_APPROVALS = 500;

export type BrowserProfileAccess = Extract<BrowserAccess, { mode: 'profile' }>;

interface CallContext {
  readonly request: BrowserAuthorizeRequest;
  readonly binding: McpCallerBinding | undefined;
  readonly kind: BrowserSessionKind;
}

type ApprovalStep =
  | {
      readonly passed: true;
      readonly audit: { decision: BrowserAuditDecision; rule?: string };
    }
  | { readonly passed: false; readonly rule: BrowserGuardDenyRule };

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export class BrowserPolicyGuard {
  private readonly rememberedApprovals = new Set<string>();

  constructor(private readonly deps: BrowserPolicyGuardDeps) {}

  sessionKindOf(binding: McpCallerBinding | undefined): BrowserSessionKind {
    if (binding?.kind !== 'session' || !binding.sessionId) return 'unattended';
    // A sender in a messaging app started it, not the person at this computer.
    if (isGatewayRoutingId(binding.sessionId)) return 'unattended';
    return this.deps.isChildSession(binding.sessionId) ? 'child' : 'main';
  }

  /** The browser that the current caller gets. */
  async resolveSession(): Promise<BrowserSessionResolution> {
    // Read the binding before the first await: it belongs to this call.
    const binding = this.deps.resolveBinding();
    const state = await this.deps.engine.refresh();
    if (!state.effective.enabled) this.rememberedApprovals.clear();
    const kind = this.kindFor(binding, state);
    const access = this.deps.engine.accessFor(kind, state);
    return { binding, kind, access, state };
  }

  /** The kill switch also revokes the approvals that were given before it. */
  forgetApprovals(): void {
    this.rememberedApprovals.clear();
  }

  /**
   * The last check, directly before the driver acts. Waiting for a person or
   * for another caller takes time: the page, the settings or the caller can
   * change meanwhile. `request.url` is the live URL (the target for
   * `navigate`). Returns undefined when the action may still run.
   */
  recheck(
    request: BrowserAuthorizeRequest,
    granted: {
      readonly access: BrowserProfileAccess;
      readonly origin: string | undefined;
      readonly approvedUrl?: string;
    },
    caller: BrowserCaller,
  ): BrowserRefusal | undefined {
    const { engine } = this.deps;
    const call: CallContext = { request, ...caller };
    const { access } = granted;
    const { tool, url } = request;
    if (request.signal?.aborted) return this.denied(call, access, 'cancelled');
    const state = engine.current();
    const latest = engine.accessFor(caller.kind, state);
    if (
      latest.mode !== 'profile' ||
      latest.profileId !== access.profileId ||
      latest.chromePath !== access.chromePath ||
      latest.profilePolicy.allowDownloads !==
        access.profilePolicy.allowDownloads ||
      latest.approval.clickType !== access.approval.clickType ||
      latest.approval.evaluate !== access.approval.evaluate
    ) {
      return this.denied(call, access, 'policy-changed-during-approval');
    }
    const decision = engine.decide({ kind: caller.kind, tool, url, state });
    if (!decision.allowed) return this.denied(call, latest, decision.rule);
    const origin = url === undefined ? undefined : originOf(url);
    // The full address, also the fragment: many sites select the page in it.
    const samePage =
      origin === granted.origin &&
      (granted.approvedUrl === undefined || url === granted.approvedUrl);
    return samePage
      ? undefined
      : this.denied(call, latest, 'page-changed-before-action');
  }

  /** Never rejects. Any unexpected failure is a denial. */
  async authorize(
    request: BrowserAuthorizeRequest,
  ): Promise<BrowserAuthorization> {
    try {
      return await this.check(request);
    } catch (error: unknown) {
      this.deps.logger?.warn(
        `Browser policy check failed: ${messageOf(error)}`,
      );
      return deny('policy-check-failed');
    }
  }

  /**
   * Logs a navigation that the browser reports (redirects and page-started ones
   * included). `caller` is the session that used the browser last: a browser
   * event has no caller of its own. A failure does not throw.
   */
  recordNavigation(navigation: {
    readonly url: string;
    readonly popup: boolean;
    readonly profileId: string;
    readonly caller: BrowserCaller | undefined;
  }): void {
    const { url, popup, profileId, caller } = navigation;
    try {
      this.deps.audit.append({
        ...callerFields(caller?.binding),
        sessionKind: caller?.kind ?? 'unattended',
        profileId,
        tool: 'navigation',
        url,
        popup,
        decision: 'observed',
        rule: 'browser-navigation',
      });
    } catch (error: unknown) {
      this.deps.logger?.warn(
        `Browser navigation was not audited: ${messageOf(error)}`,
      );
    }
  }

  /** The driver refused a field after this guard had allowed the `type` call. */
  recordCredentialFieldRefused(refusal: {
    readonly profileId: string;
    readonly caller: BrowserCaller | undefined;
  }): void {
    const { profileId, caller } = refusal;
    try {
      this.deps.audit.append({
        ...callerFields(caller?.binding),
        sessionKind: caller?.kind ?? 'unattended',
        profileId,
        tool: 'type',
        decision: 'denied',
        rule: 'credential-field',
      });
    } catch (error: unknown) {
      this.deps.logger?.warn(
        `A refused credential field was not audited: ${messageOf(error)}`,
      );
    }
  }

  private async check(
    request: BrowserAuthorizeRequest,
  ): Promise<BrowserAuthorization> {
    const { engine } = this.deps;
    const { binding, kind, access, state } = await this.resolveSession();
    const origin =
      request.url === undefined ? undefined : originOf(request.url);
    if (access.mode === 'sandbox') return { allowed: true, access, origin };

    const call: CallContext = { request, binding, kind };
    const { tool, url } = request;
    // Closing gives nobody a right, so nothing may prevent it: no broken log
    // and no caller that stopped waiting.
    if (TOOL_CAPABILITY[tool] === 'none') {
      this.auditBestEffort(
        this.event(call, access, 'allowed', 'close-allowed'),
      );
      return { allowed: true, access, origin };
    }
    if (request.signal?.aborted) return this.denied(call, access, 'cancelled');
    const first = engine.decide({ kind, tool, url, state });
    if (!first.allowed) return this.denied(call, access, first.rule);

    const rememberKey = JSON.stringify([
      binding?.sessionId,
      access.profileId,
      origin,
    ]);
    const approval = await this.approve(call, access, origin, rememberKey);
    if (!approval.passed) return this.denied(call, access, approval.rule);

    let current = access;
    let rule: string = first.rule;
    if (approval.audit.decision === 'approved') {
      // The policy can change while the prompt is open.
      const newState = await engine.refresh();
      const latest = engine.accessFor(kind, newState);
      if (
        latest.mode !== 'profile' ||
        latest.profileId !== access.profileId ||
        latest.chromePath !== access.chromePath
      ) {
        return this.denied(call, access, 'policy-changed-during-approval');
      }
      const second = engine.decide({ kind, tool, url, state: newState });
      if (!second.allowed) return this.denied(call, latest, second.rule);
      if (request.signal?.aborted) {
        return this.denied(call, latest, 'cancelled');
      }
      current = latest;
      rule = second.rule;
    }

    try {
      this.deps.audit.append(
        this.event(
          call,
          current,
          approval.audit.decision,
          approval.audit.rule ?? rule,
        ),
      );
    } catch (error: unknown) {
      this.deps.logger?.warn(
        `Browser audit log write failed: ${messageOf(error)}`,
      );
      return deny('audit-log-unavailable');
    }
    if (approval.audit.decision !== 'approved') {
      return { allowed: true, access: current, origin };
    }
    // The card promised the whole site only if the user had selected that scope.
    if (
      TOOL_CAPABILITY[tool] === 'act' &&
      access.approval.clickType === 'first-per-origin' &&
      current.approval.clickType === 'first-per-origin'
    ) {
      this.remember(rememberKey);
      return { allowed: true, access: current, origin };
    }
    return { allowed: true, access: current, origin, approvedUrl: url };
  }

  private async approve(
    call: CallContext,
    access: BrowserProfileAccess,
    origin: string | undefined,
    rememberKey: string,
  ): Promise<ApprovalStep> {
    const { binding, kind, request } = call;
    const capability = TOOL_CAPABILITY[request.tool];
    const mode =
      capability === 'act'
        ? access.approval.clickType
        : capability === 'evaluate'
          ? access.approval.evaluate
          : 'never';
    if (mode === 'never') {
      return { passed: true, audit: { decision: 'allowed' } };
    }
    const sessionId = binding?.sessionId;
    if (
      kind === 'unattended' ||
      binding?.browserApproval !== true ||
      !this.deps.approval ||
      !sessionId ||
      origin === undefined
    ) {
      return { passed: false, rule: 'approval-required-no-person' };
    }
    if (
      mode === 'first-per-origin' &&
      this.rememberedApprovals.has(rememberKey)
    ) {
      return {
        passed: true,
        audit: { decision: 'allowed', rule: 'approved-before-for-origin' },
      };
    }

    const outcome = await this.ask(this.deps.approval, {
      sessionId,
      tool: request.tool,
      origin,
      // First line: no page and no agent can write or push away this part.
      summary: `${KIND_NAME[kind]} (session ${sessionId}) asks to use your browser profile "${access.profileId}"${mode === 'first-per-origin' ? '. If you allow it, Ptah does not ask again in this session before it clicks or types on this site.' : ' once.'}\n${summaryOf(request, origin)}`,
      signal: request.signal,
    });
    if (request.signal?.aborted) return { passed: false, rule: 'cancelled' };
    if (outcome === 'approved') {
      return { passed: true, audit: { decision: 'approved' } };
    }
    return {
      passed: false,
      rule:
        outcome === 'rejected' ? 'approval-rejected' : 'approval-unavailable',
    };
  }

  private async ask(
    port: BrowserApprovalPort,
    request: BrowserApprovalRequest,
  ): Promise<BrowserApprovalOutcome> {
    try {
      return await port.prompt(request);
    } catch (error: unknown) {
      // degradation-audit: reported - no answer denies the action.
      this.deps.logger?.warn(
        `Browser approval prompt failed: ${messageOf(error)}`,
      );
      return 'unavailable';
    }
  }

  private remember(key: string): void {
    this.rememberedApprovals.add(key);
    if (this.rememberedApprovals.size > MAX_REMEMBERED_APPROVALS) {
      const [oldest] = this.rememberedApprovals;
      this.rememberedApprovals.delete(oldest);
    }
  }

  /** The action is denied with or without its audit line. */
  private denied(
    call: CallContext,
    access: BrowserProfileAccess,
    rule: BrowserGuardDenyRule,
  ): BrowserRefusal {
    this.auditBestEffort(
      this.event(
        call,
        access,
        rule === 'approval-rejected' ? 'rejected' : 'denied',
        rule,
      ),
    );
    return deny(rule);
  }

  /** Only for a denial or a close: neither gives a right. */
  private auditBestEffort(event: BrowserAuditEvent): void {
    try {
      this.deps.audit.append(event);
    } catch (error: unknown) {
      this.deps.logger?.warn(
        `Browser ${event.tool} (${event.decision}) was not audited: ${messageOf(error)}`,
      );
    }
  }

  private kindFor(
    binding: McpCallerBinding | undefined,
    state: BrowserPolicyState,
  ): BrowserSessionKind {
    try {
      return this.sessionKindOf(binding);
    } catch (error: unknown) {
      const { engine } = this.deps;
      const onlySandbox = (['main', 'child'] as const).every(
        (kind) => engine.accessFor(kind, state).mode === 'sandbox',
      );
      // Neither kind is always the stricter one: the user sets each of them.
      if (!onlySandbox) throw error;
      return 'child';
    }
  }

  private event(
    call: CallContext,
    access: BrowserProfileAccess,
    decision: BrowserAuditDecision,
    rule: string,
  ): BrowserAuditEvent {
    const { request, binding, kind } = call;
    return {
      ...callerFields(binding),
      sessionKind: kind,
      profileId: access.profileId,
      tool: request.tool,
      url: request.url,
      selector: request.detail?.selector,
      text: request.detail?.text,
      expression: request.detail?.expression,
      decision,
      rule,
    };
  }
}

function deny(rule: BrowserGuardDenyRule): BrowserRefusal {
  return {
    allowed: false,
    rule,
    message: `Blocked by browser policy: ${rule}. ${HINTS[rule]}`,
  };
}

function callerFields(
  binding: McpCallerBinding | undefined,
): Pick<
  BrowserAuditEvent,
  'credentialKind' | 'sessionId' | 'agentId' | 'phaseKind'
> {
  return {
    credentialKind: binding?.kind,
    sessionId: binding?.sessionId,
    agentId: binding?.agentId,
    phaseKind: binding?.phaseKind,
  };
}

/** Shows the full input: the person must see everything that will run. */
const KIND_NAME: Readonly<Record<BrowserSessionKind, string>> = {
  main: 'The agent of a main chat',
  child: 'The agent of a child session',
  unattended: 'Unattended work',
};

function summaryOf(request: BrowserAuthorizeRequest, origin: string): string {
  const { selector, text, expression } = request.detail ?? {};
  const target = selector === undefined ? '' : ` ${JSON.stringify(selector)}`;
  switch (request.tool) {
    case 'click':
      return `Click${target} on ${origin}`;
    case 'type':
      return `Type ${JSON.stringify(text ?? '')} into${target || ' the page'} on ${origin}`;
    case 'evaluate':
      return `Run JavaScript on ${origin}:\n${expression ?? ''}`;
    default:
      return `${request.tool} on ${origin}`;
  }
}
