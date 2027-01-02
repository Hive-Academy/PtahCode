import { PI_CODEX_GATE_NOTICE } from './pi-codex-commands';
import type { DependencyContainer } from 'tsyringe';
import { redactDesktopToolInput } from '@ptah-extension/shared';
import { SDK_TOKENS, parseSessionEndCause } from '@ptah-extension/agent-sdk';
import type * as Sdk from '@ptah-extension/agent-sdk';
import type { Logger } from '@ptah-extension/vscode-core';

type Reg<T> = { readonly size?: number; notifyAll(payload: T): void };
type Payload<R> = R extends Reg<infer T> | undefined ? T : never;
type Session = { readonly sessionId: string; readonly workspaceRoot: string };

/** Registries with real subscribers not already fed by ProviderSessionChatAdapter. */
export interface PiHookRegistries {
  readonly postToolUse?: Reg<Sdk.PostToolUsePayload>;
  readonly toolFailure?: Reg<Sdk.ToolFailurePayload>;
  readonly userPromptSubmit?: Reg<Sdk.UserPromptSubmitPayload>;
  readonly userPromptExpansion?: Reg<Sdk.UserPromptExpansionPayload>;
  readonly sessionStart?: Reg<Sdk.SessionStartPayload>;
  readonly stop?: Reg<Sdk.StopPayload>;
  readonly sessionEnd?: Reg<Sdk.SessionEndPayload>;
  readonly compaction?: Reg<Parameters<Sdk.CompactionStartCallback>[0]>;
  readonly sessionActivity?: Reg<Sdk.SessionActivityPayload>;
}
export interface PiPromptExpansion {
  readonly skillSlug: string;
  readonly expansionType: Sdk.UserPromptExpansionPayload['expansionType'];
  readonly commandArgs: string;
}
export interface PiToolHookEvent {
  readonly toolName: string;
  readonly toolUseId: string;
  readonly toolInput: unknown;
  readonly outcome: 'completed' | 'failed' | 'denied' | 'cancelled';
  readonly output?: unknown;
  readonly exitCode?: number | null;
  readonly errorText?: string;
}
export interface PiTurnEndHookEvent {
  readonly turnId?: string;
  readonly status: 'completed' | 'failed' | 'interrupted';
  readonly lastAssistantMessage?: string | null;
  readonly effortLevel?: string | null;
  readonly hasBackgroundWork?: boolean;
  readonly filesChanged?: boolean;
}
export interface PiCompactionHookEvent {
  readonly trigger: 'manual' | 'auto';
  readonly preTokens?: number;
}
export type PiHooks = ReturnType<typeof createPiHooks>;

const TOOL_NAMES: Readonly<Record<string, string>> = {
  read: 'Read',
  bash: 'Bash',
  edit: 'Edit',
  write: 'Write',
  ptah_git_worktree_add: 'mcp__ptah__ptah_git_worktree_add',
  ptah_task_create: 'mcp__ptah__ptah_task_create',
};
const END_CAUSES: Readonly<Record<string, Sdk.SessionEndCause>> = {
  'tab-closed': 'tab-close',
  'session-ended': 'parent-stop',
  reset: 'config-reinit',
  broken: 'provider-error',
  disposed: 'host-shutdown',
};
const FAIL_MSG = {
  denied: 'Permission denied',
  cancelled: 'Tool execution cancelled',
  failed: 'Tool execution failed',
} as const;

function withFilePath(tool: string, input: unknown): unknown {
  if (
    !/^(?:Read|Edit|Write)$/.test(tool) ||
    !input ||
    typeof input !== 'object' ||
    Array.isArray(input)
  )
    return input;
  const r = input as Record<string, unknown>;
  return !r['file_path'] && typeof r['path'] === 'string' && r['path']
    ? { ...r, file_path: r['path'] }
    : input;
}

export function resolvePiHookRegistries(
  container: Pick<DependencyContainer, 'isRegistered' | 'resolve'>,
  logger?: Pick<Logger, 'warn'>,
): PiHookRegistries {
  const get = <T>(token: symbol): T | undefined => {
    if (!container.isRegistered(token, true)) return undefined;
    try {
      return container.resolve<T>(token);
    } catch {
      // degradation-audit: reported — logger.warn records the unresolved optional hook registry without failing Pi setup.
      logger?.warn('PI_HOOK_REGISTRY_RESOLVE_FAILED', {
        token: token.description,
      });
      return undefined;
    }
  };
  return {
    postToolUse: get(SDK_TOKENS.SDK_POST_TOOL_USE_CALLBACK_REGISTRY),
    toolFailure: get(SDK_TOKENS.SDK_TOOL_FAILURE_CALLBACK_REGISTRY),
    userPromptSubmit: get(SDK_TOKENS.SDK_USER_PROMPT_SUBMIT_CALLBACK_REGISTRY),
    userPromptExpansion: get(SDK_TOKENS.SDK_USER_PROMPT_EXPANSION_REGISTRY),
    sessionStart: get(SDK_TOKENS.SDK_SESSION_START_CALLBACK_REGISTRY),
    stop: get(SDK_TOKENS.SDK_STOP_CALLBACK_REGISTRY),
    sessionEnd: get(SDK_TOKENS.SDK_SESSION_END_CALLBACK_REGISTRY),
    compaction: get(SDK_TOKENS.SDK_COMPACTION_CALLBACK_REGISTRY),
    sessionActivity: get(SDK_TOKENS.SDK_SESSION_ACTIVITY_REGISTRY),
  };
}

export function createPiHooks(ports: {
  readonly codexGateEnabled?: (sessionId: string) => boolean;
  readonly registries: PiHookRegistries;
  readonly redact: (text: string) => string;
  readonly logger: Pick<Logger, 'warn'>;
}) {
  const { registries: regs, redact, logger } = ports;
  let disposed = false;
  const clean = (text: string): string => {
    try {
      return redact(text);
    } catch {
      // degradation-audit: reported — logger.warn records a failed redactor and fails closed to '[redacted]'.
      logger.warn('PI_HOOK_REDACTION_FAILED');
      return '[redacted]';
    }
  };
  const cleanValue = (v: unknown): unknown =>
    typeof v === 'string'
      ? clean(v)
      : Array.isArray(v)
        ? v.map(cleanValue)
        : v && typeof v === 'object'
          ? Object.fromEntries(
              Object.entries(v).map(([k, val]) => [clean(k), cleanValue(val)]),
            )
          : v;
  const stamp = ({ sessionId, workspaceRoot }: Session) => ({
    sessionId,
    workspaceRoot,
    timestamp: Date.now(),
  });
  function send<K extends keyof PiHookRegistries>(
    key: K,
    build: () => Payload<PiHookRegistries[K]>,
  ) {
    const reg = regs[key] as Reg<Payload<PiHookRegistries[K]>> | undefined;
    if (disposed || !reg || reg.size === 0) return;
    const payload = build();
    const handle = setImmediate(() => {
      try {
        const res: unknown = reg.notifyAll(payload);
        if (res instanceof Promise)
          void res.catch(() => {
            // degradation-audit: reported — logger.warn records async hook notification rejection without failing Pi.
            logger.warn('PI_HOOK_ASYNC_NOTIFY_FAILED', { eventName: key });
          });
      } catch {
        // degradation-audit: reported — logger.warn records hook notification failure without failing Pi.
        logger.warn('PI_HOOK_NOTIFY_FAILED', { eventName: key });
      }
    });
    handle.unref?.();
  }

  return {
    sessionStarted(e: Session & { source: Sdk.SessionStartSource }) {
      send('sessionStart', () => ({ ...stamp(e), source: e.source }));
    },
    promptSubmitted(
      e: Session & { prompt: string; expansion?: PiPromptExpansion },
    ) {
      const base = stamp(e);
      send('userPromptSubmit', () => ({ ...base, prompt: clean(e.prompt) }));
      const exp = e.expansion;
      if (exp)
        send('userPromptExpansion', () => ({
          ...base,
          ...exp,
          commandArgs: clean(exp.commandArgs),
        }));
      send('sessionActivity', () => ({ ...base, role: 'user' }));
    },
    toolCompleted(e: Session & PiToolHookEvent) {
      const toolName = Object.hasOwn(TOOL_NAMES, e.toolName)
        ? TOOL_NAMES[e.toolName]
        : e.toolName;
      const desktopProbe: Record<string, unknown> = {};
      const isDesktopSecret =
        redactDesktopToolInput(e.toolName, desktopProbe) !== desktopProbe ||
        redactDesktopToolInput(toolName, desktopProbe) !== desktopProbe;
      const scrubbedInput = redactDesktopToolInput(
        toolName,
        redactDesktopToolInput(e.toolName, e.toolInput),
      );
      if (e.outcome === 'completed') {
        send('postToolUse', () => {
          const out = isDesktopSecret
            ? { ok: true }
            : cleanValue(e.output ?? '');
          return {
            ...stamp(e),
            toolName,
            toolUseId: e.toolUseId,
            toolInput: withFilePath(toolName, cleanValue(scrubbedInput)),
            toolOutput:
              typeof out === 'string' && toolName.startsWith('mcp__ptah__')
                ? { content: [{ type: 'text', text: out }] }
                : out,
            exitCode: e.exitCode ?? (toolName === 'Bash' ? 0 : null),
            success: true,
          };
        });
        return;
      }
      const fallback = FAIL_MSG[e.outcome];
      send('toolFailure', () => ({
        ...stamp(e),
        toolName,
        toolInput: withFilePath(toolName, cleanValue(scrubbedInput)),
        error: isDesktopSecret
          ? fallback
          : clean(e.errorText?.trim() || fallback),
        isInterrupt: e.outcome === 'cancelled',
      }));
    },
    gateNotice(e: Session & PiTurnEndHookEvent) {
      let notice: string | undefined;
      try {
        if (
          !disposed &&
          e.filesChanged &&
          ports.codexGateEnabled?.(e.sessionId)
        )
          notice = PI_CODEX_GATE_NOTICE;
      } catch {
        logger.warn('PI_CODEX_GATE_FAILED');
        notice = 'Codex review gate unavailable. Run /codex:review manually.';
      }
      return notice;
    },
    turnEnded(e: Session & PiTurnEndHookEvent) {
      if (e.status !== 'completed') return;
      const base = stamp(e);
      const msg = e.lastAssistantMessage;
      send('stop', () => ({
        ...base,
        lastAssistantMessage: msg == null ? null : clean(msg),
        effortLevel: e.effortLevel ?? null,
        hasBackgroundWork: e.hasBackgroundWork === true,
      }));
      send('sessionActivity', () => ({ ...base, role: 'assistant' }));
    },
    compactionStarted(e: Session & PiCompactionHookEvent) {
      const { sessionId, workspaceRoot: cwd, trigger, preTokens = 0 } = e;
      send('compaction', () => ({
        sessionId,
        trigger,
        timestamp: Date.now(),
        preTokens,
        cwd,
      }));
    },
    sessionEnded(e: Session & { reason?: string }) {
      const { sessionId, workspaceRoot, reason } = e;
      const cause =
        reason && Object.hasOwn(END_CAUSES, reason)
          ? END_CAUSES[reason]
          : parseSessionEndCause(reason);
      send('sessionEnd', () => ({ sessionId, workspaceRoot, cause }));
    },
    dispose() {
      disposed = true;
    },
  };
}
