import { DOCUMENT } from '@angular/common';
import {
  DestroyRef,
  Injectable,
  effect,
  inject,
  untracked,
} from '@angular/core';
import {
  VoiceOwnerService,
  TabManagerService,
  workspaceLabelFromPath,
} from '@ptah-extension/chat-state';
import {
  AgentMonitorStore,
  PermissionHandlerService,
} from '@ptah-extension/chat-streaming';
import {
  approvalTextParts,
  isPiInput,
  needsFullApprovalCard,
} from '@ptah-extension/chat-ui';
import {
  AttentionItem,
  NotificationService,
  SURFACE_FOCUS_ROUTER,
  VSCodeService,
} from '@ptah-extension/core';
import {
  attentionRequestKey,
  connectionDisplayName,
} from '@ptah-extension/shared';
import type {
  AgentPermissionRequest,
  AskUserQuestionRequest,
  PermissionRequest,
} from '@ptah-extension/shared';
import {
  attentionContext,
  isUnsafeAttentionContext,
} from './attention-context.util';

export type ChatAttentionRequest =
  | { kind: 'permission'; request: PermissionRequest; tabId?: string }
  | { kind: 'question'; request: AskUserQuestionRequest; tabId?: string }
  | {
      kind: 'lane-permission';
      request: AgentPermissionRequest;
      agentId: string;
      tabId?: string;
    };

interface LiveAttention {
  item: AttentionItem;
  target: ChatAttentionRequest;
}

// Extra name parts must start with `_` or `-`, so `author` or `tokens` are not secret keys.
const SECRET_NAME =
  '(?:[A-Za-z0-9]+[_-])*(?:password|passwd|secret|token|api[_-]?key|auth)(?:[_-][A-Za-z0-9]+)*';
const ASSIGNED_SECRET = new RegExp(
  `(\\b${SECRET_NAME}\\s*=\\s*)(?:"[^"]*"|'[^']*'|[^\\s]+)`,
  'gi',
);
const FLAG_SECRET = new RegExp(
  `(--${SECRET_NAME}\\s+)(?:"[^"]*"|'[^']*'|[^\\s]+)`,
  'gi',
);
const EXPLICIT_TOKEN_SHAPE =
  /\b(?:sk-[\w-]{8,}|AKIA[0-9A-Z]{16}|ghp_[A-Za-z0-9_]+|xoxb-[A-Za-z0-9-]+|[0-9a-f]{32,})\b/gi;
const GENERIC_TOKEN_SHAPE = /\b[A-Za-z0-9+/_-]{40,}={0,2}\b/g;

function collapsePreviewWhitespace(value: string): string {
  return value
    .replace(/[\n\t]+/g, ' ')
    .replace(/ +/g, ' ')
    .trim();
}

function markHiddenText(value: string): string {
  return approvalTextParts(value, { keepCarriageReturn: true })
    .map((part) => (part.marker ? `[${part.text}]` : part.text))
    .join('');
}

function shortSegmentTag(segment: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < segment.length; i++) {
    hash ^= segment.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0').slice(0, 4);
}

function redactPreviewText(text: string): string {
  const collapsed = collapsePreviewWhitespace(text);
  const redacted = collapsed
    .replace(ASSIGNED_SECRET, '$1***')
    .replace(FLAG_SECRET, '$1***')
    .replace(EXPLICIT_TOKEN_SHAPE, '***')
    .replace(GENERIC_TOKEN_SHAPE, '***');
  return markHiddenText(redacted);
}

function redactPathSegment(segment: string): string {
  const redacted = segment
    .replace(ASSIGNED_SECRET, '$1***')
    .replace(FLAG_SECRET, '$1***')
    .replace(EXPLICIT_TOKEN_SHAPE, '***')
    .replace(GENERIC_TOKEN_SHAPE, (match) =>
      /[+/=]/.test(match)
        ? '***'
        : `${match.slice(0, 4)}***${shortSegmentTag(match)}***${match.slice(-4)}`,
    );
  return markHiddenText(redacted);
}

function safePreview(text: string, limit: number): string {
  const redacted = redactPreviewText(text);
  return redacted.length > limit ? `${redacted.slice(0, limit)}...` : redacted;
}

function shortenPreviewPath(rawPath: string): string {
  const parts = rawPath.replace(/\\/g, '/').split('/');
  return parts.length > 2 ? `.../${parts.slice(-2).join('/')}` : rawPath;
}

function truncateMiddlePath(text: string, limit: number): string {
  if (text.length <= limit) return text;
  if (limit <= 3) return text.slice(0, limit);
  const lastSlash = text.lastIndexOf('/');
  const tailFile = lastSlash >= 0 ? text.slice(lastSlash) : '';
  const minHead = Math.min(12, Math.floor((limit - 3) / 3));
  const maxTail = Math.max(0, limit - 3 - minHead);
  const tailLen =
    tailFile && tailFile.length <= maxTail
      ? Math.max(tailFile.length, Math.floor((limit - 3) / 2))
      : tailFile
        ? maxTail
        : Math.floor((limit - 3) / 2);
  const headLen = limit - 3 - tailLen;
  return `${text.slice(0, headLen)}...${text.slice(text.length - tailLen)}`;
}

function safePathPreview(rawPath: string, limit: number): string {
  const collapsed = collapsePreviewWhitespace(rawPath);
  const hasSep = collapsed.includes('/') || collapsed.includes('\\');
  const shortened = hasSep ? shortenPreviewPath(collapsed) : collapsed;
  const sep = shortened.includes('/')
    ? '/'
    : shortened.includes('\\')
      ? '\\'
      : null;
  const redacted = sep
    ? shortened
        .split(sep)
        .map((segment) =>
          segment === '...' ? segment : redactPathSegment(segment),
        )
        .join(sep)
    : redactPathSegment(shortened);
  return truncateMiddlePath(redacted, limit);
}

function shortenPreviewId(rawId: string): string {
  const collapsed = collapsePreviewWhitespace(rawId);
  if (!collapsed) return '';
  const redacted = redactPreviewText(collapsed);
  return redacted.length > 20
    ? `${redacted.slice(0, 8)}...${redacted.slice(-6)}`
    : redacted;
}

function piPermissionPreview(
  request: PermissionRequest,
  input: Record<string, unknown>,
): string {
  const operation =
    safePreview(request.description, 40) ||
    (typeof input['action'] === 'string'
      ? safePreview(input['action'], 30)
      : '');
  let target = '';
  if (typeof input['command'] === 'string') {
    target = safePreview(input['command'], 50);
  } else if (typeof input['target'] === 'string' && input['target'].trim()) {
    const raw = input['target'].trim();
    target =
      raw.includes('/') || raw.includes('\\')
        ? safePathPreview(raw, 60)
        : safePreview(raw, 60);
  } else if (typeof input['file_path'] === 'string') {
    target = safePathPreview(input['file_path'], 60);
  } else if (typeof input['path'] === 'string') {
    target = safePathPreview(input['path'], 60);
  } else if (typeof input['url'] === 'string') {
    target = safePreview(input['url'], 60);
  } else if (typeof input['query'] === 'string') {
    target = safePreview(input['query'], 50);
  }
  const targetId =
    typeof input['targetId'] === 'string' && input['targetId'].trim()
      ? shortenPreviewId(input['targetId'])
      : '';
  const summary = [
    operation,
    target,
    targetId && targetId !== target ? targetId : '',
  ]
    .filter(Boolean)
    .join(' · ');
  return (summary || safePreview(request.toolName, 40)).slice(0, 160);
}

/** Mirrors the old card's compact input fields, with control characters and sensitive values removed. */
function permissionPreview(request: PermissionRequest): string {
  const input = request.toolInput;
  if (isPiInput(input)) {
    return piPermissionPreview(request, input);
  }
  let value: string;
  if (typeof input['command'] === 'string')
    value = safePreview(input['command'], 40);
  else if (typeof input['file_path'] === 'string') {
    value = safePreview(shortenPreviewPath(input['file_path']), 50);
  } else if (typeof input['pattern'] === 'string')
    value = safePreview(input['pattern'], 30);
  else
    value = Object.entries(input)
      .slice(0, 3)
      .map(([key, entry]) => {
        if (/secret|token|password|key|credential/i.test(key))
          return `${key}: [redacted]`;
        if (typeof entry === 'string')
          return `${key}: ${safePreview(entry, 30)}`;
        if (typeof entry === 'number' || typeof entry === 'boolean')
          return `${key}: ${entry}`;
        return `${key}: [structured input]`;
      })
      .join(', ');
  const description = safePreview(request.description, 50);
  return [
    value ? `Input: ${value}` : 'Input: {}',
    description && `Description: ${description}`,
  ]
    .filter(Boolean)
    .join(' · ')
    .slice(0, 160);
}

/** Reconciles authoritative prompt queues with the shared attention model. */
@Injectable({ providedIn: 'root' })
export class ChatAttentionSourceService {
  private readonly permissions = inject(PermissionHandlerService);
  private readonly agents = inject(AgentMonitorStore);
  private readonly tabs = inject(TabManagerService);
  private readonly voice = inject(VoiceOwnerService);
  private readonly notifications = inject(NotificationService);
  private readonly vscode = inject(VSCodeService);
  private readonly document = inject(DOCUMENT);
  private readonly destroyRef = inject(DestroyRef);
  private readonly surfaceRouters =
    inject(SURFACE_FOCUS_ROUTER, { optional: true }) ?? [];
  private readonly live = new Map<string, LiveAttention>();
  private readonly sessionWorkspaces = new Map<string, string>();
  private generationSequence = 0;

  constructor() {
    const refresh = () => untracked(() => this.refreshSuppression());
    this.document.addEventListener('visibilitychange', refresh);
    this.document.defaultView?.addEventListener('focus', refresh);
    this.document.defaultView?.addEventListener('blur', refresh);
    this.destroyRef.onDestroy(() => {
      this.document.removeEventListener('visibilitychange', refresh);
      this.document.defaultView?.removeEventListener('focus', refresh);
      this.document.defaultView?.removeEventListener('blur', refresh);
    });
    effect(() => {
      this.permissions.permissionRequests();
      this.permissions.questionRequests();
      this.permissions.routingTargetRevision();
      this.agents.pendingPermissions();
      this.tabs.tabs();
      this.tabs.activeWorkspacePath$();
      this.vscode.config();
      this.tabs.activeTabId();
      this.tabs.visibleTabIds();
      untracked(() => this.reconcile());
    });
  }

  getLive(key: string, generation: number): LiveAttention | undefined {
    const entry = this.live.get(key);
    return entry?.item.generation === generation ? entry : undefined;
  }

  private reconcile(): void {
    const next = new Map<string, LiveAttention>();
    for (const request of this.permissions.permissionRequests()) {
      const tabId = this.findTabId(
        request.tabId,
        request.sessionId,
        this.permissions.targetTabsFor(request.id),
      );
      this.add(
        next,
        'permission',
        request.id,
        request.sessionId,
        tabId,
        { kind: 'permission', request, tabId },
        !!request.toolName,
        request.toolName
          ? `Permission: ${request.toolName}`
          : 'Permission required',
        request.surfaceMode,
      );
    }
    for (const request of this.permissions.questionRequests()) {
      const tabId = this.findTabId(
        request.tabId,
        request.sessionId,
        this.permissions.questionTargetTabsFor(request.id),
      );
      this.add(
        next,
        'question',
        request.id,
        request.sessionId,
        tabId,
        { kind: 'question', request, tabId },
        false,
        'Question needs an answer',
        request.surfaceMode,
      );
    }
    for (const agent of this.agents.pendingPermissions()) {
      const tabId = this.findTabId(undefined, agent.parentSessionId, []);
      for (const request of agent.permissionQueue) {
        this.add(
          next,
          'lane-permission',
          request.requestId,
          agent.parentSessionId,
          tabId,
          { kind: 'lane-permission', request, agentId: agent.agentId, tabId },
          !!request.toolName,
          request.toolName
            ? `Lane permission: ${request.toolName}`
            : 'Lane permission required',
        );
      }
    }
    const previousLive = new Map(this.live);
    for (const [key, previous] of previousLive) {
      if (!next.has(key)) {
        this.notifications.setSnackbarSuppressed(key, false, 'inline');
        this.notifications.resolve(key, previous.item.generation, 'chat');
      }
    }
    this.live.clear();
    for (const [key, entry] of next) {
      const previous = previousLive.get(key);
      this.live.set(key, entry);
      if (
        !previous ||
        JSON.stringify(previous.item) !== JSON.stringify(entry.item)
      )
        this.notifications.upsert(entry.item);
      // The host's native notification covers a request that arrives while the window is in the
      // background, so returning to the app shows it in the bell and the rail, not a snackbar too.
      if (!previous && !this.document.hasFocus())
        this.notifications.dismissPresentation(key);
    }
    this.refreshSuppression();
  }

  private refreshSuppression(): void {
    for (const [key, entry] of this.live) {
      const visible =
        !!entry.item.tabId &&
        (this.tabs.activeTabId() === entry.item.tabId ||
          this.tabs.visibleTabIds().has(entry.item.tabId)) &&
        this.document.visibilityState === 'visible' &&
        this.document.hasFocus();
      this.notifications.setSnackbarSuppressed(key, visible, 'inline');
    }
  }

  private findTabId(
    direct: string | undefined,
    sessionId: string | undefined,
    targets: readonly string[],
  ): string | undefined {
    const target = targets.find((id) =>
      this.tabs.findTabByIdAcrossWorkspaces(id),
    );
    if (target) return target;
    const directTab = direct
      ? this.tabs.findTabByIdAcrossWorkspaces(direct)?.tab
      : undefined;
    if (
      directTab &&
      (!sessionId ||
        directTab.claudeSessionId === sessionId ||
        directTab.id === sessionId)
    )
      return direct;
    return sessionId
      ? this.tabs.findTabBySessionIdAcrossWorkspaces(sessionId)?.tab.id
      : undefined;
  }

  private add(
    next: Map<string, LiveAttention>,
    kind: 'permission' | 'question' | 'lane-permission',
    requestId: string,
    sessionId: string | undefined,
    tabId: string | undefined,
    target: ChatAttentionRequest,
    canAllow: boolean,
    title: string,
    surfaceMode = false,
  ): void {
    const owner = tabId
      ? this.tabs.findTabByIdAcrossWorkspaces(tabId)
      : sessionId
        ? this.tabs.findTabBySessionIdAcrossWorkspaces(sessionId)
        : null;
    if (owner?.workspacePath && sessionId)
      this.sessionWorkspaces.set(sessionId, owner.workspacePath);
    const workspacePath =
      owner?.workspacePath ??
      (sessionId ? this.sessionWorkspaces.get(sessionId) : undefined) ??
      '';
    const labelPath =
      workspacePath ||
      (owner
        ? (this.tabs.activeWorkspacePath ??
          this.vscode.config().workspaceRoot ??
          '')
        : '');
    const key = attentionRequestKey(kind, requestId);
    if (next.has(key)) return;
    const previous = this.live.get(key);
    const sameRequestMoved = [...this.live.values()].some(
      (entry) =>
        entry.item.kind === kind &&
        entry.item.key !== key &&
        (entry.target.kind === 'lane-permission'
          ? entry.target.request.requestId
          : entry.target.request.id) === requestId,
    );
    const generation = previous?.item.generation ?? ++this.generationSequence;
    const resolvedSessionId =
      sessionId || owner?.tab.claudeSessionId || owner?.tab.id;
    const tab = owner?.tab;
    const sessionTitle =
      tab?.title?.trim() &&
      tab.titleOrigin !== 'default' &&
      !/^(new chat|new session|untitled|permission required|question needs an answer|lane permission required)$/i.test(
        tab.title.trim(),
      )
        ? tab.title.trim()
        : '';
    const safeTitle =
      sessionTitle && !isUnsafeAttentionContext(sessionTitle)
        ? sessionTitle.slice(0, 80)
        : '';
    const provider =
      connectionDisplayName(tab?.providerId ?? '') ??
      (tab?.providerId === 'ptah-cli'
        ? 'Ptah CLI'
        : tab?.providerId === 'vscode-lm'
          ? 'VS Code'
          : '');
    const toolName =
      typeof target.request.toolName === 'string'
        ? target.request.toolName.trim()
        : '';
    const safeTool = /^[\w .:-]{1,50}$/.test(toolName) ? toolName : '';
    const question =
      target.kind === 'question'
        ? (target.request.questions[0]?.question.replace(/\s+/g, ' ').trim() ??
          '')
        : '';
    const safeQuestion =
      question && !isUnsafeAttentionContext(question)
        ? question.length > 80
          ? `${question.slice(0, 79)}…`
          : question
        : '';
    const context = attentionContext([
      provider,
      safeTitle,
      target.kind === 'question'
        ? safeQuestion
        : safeTool
          ? `Tool: ${safeTool}`
          : '',
    ]);
    const surfaceOwner = this.surfaceRouters.find(
      (router) => !!resolvedSessionId && router.canFocus(resolvedSessionId),
    );
    if (!owner && !surfaceOwner && kind !== 'lane-permission') return;
    const surfaceOwned = !!surfaceOwner && (surfaceMode || !owner);
    const open =
      !!resolvedSessionId && (surfaceOwned || (!!owner && !surfaceMode));
    // A notification shows a short preview only. Open leads to the full approval card.
    const fullCardOnly =
      target.kind === 'permission' && needsFullApprovalCard(target.request);
    const actions: AttentionItem['actions'][number][] =
      kind === 'question'
        ? [
            {
              id: 'answer',
              label: 'Answer',
              ...(!open && { disabledReason: 'Session unavailable' }),
            },
          ]
        : [
            ...(fullCardOnly
              ? []
              : [
                  {
                    id: 'allow',
                    label: 'Allow',
                    ...(kind !== 'permission' &&
                      (!tabId || !canAllow) && {
                        disabledReason: !tabId
                          ? 'Session unavailable'
                          : 'Unknown tool',
                      }),
                  },
                ]),
            ...(!fullCardOnly &&
            kind === 'permission' &&
            target.kind === 'permission' &&
            target.request.sessionId &&
            target.request.canAlwaysAllow !== false &&
            this.vscode.alwaysAllowAvailable
              ? [{ id: 'always_allow', label: 'Always allow in session' }]
              : []),
            {
              id: 'deny',
              label: 'Deny',
              ...(kind !== 'permission' &&
                !tabId && { disabledReason: 'Session unavailable' }),
            },
          ];
    if (kind === 'permission')
      actions.push({ id: 'deny_with_message', label: 'Deny with message' });
    actions.push({
      id: 'open',
      label: surfaceOwned || surfaceMode ? 'Open' : 'Show in canvas',
      ...(!open && { disabledReason: 'Session unavailable' }),
    });
    const item: AttentionItem = {
      key,
      generation,
      kind,
      source: 'chat',
      workspacePath,
      workspaceName: labelPath
        ? workspaceLabelFromPath(labelPath)
        : 'Unknown workspace',
      sessionId: resolvedSessionId || undefined,
      tabId: owner?.tab.id,
      ownerSurface: surfaceOwned || surfaceMode ? 'surface' : 'chat',
      severity: 'warning',
      title,
      context: context || undefined,
      sessionTitle: safeTitle || undefined,
      provider: provider || undefined,
      detail:
        target.kind === 'question'
          ? safeQuestion || undefined
          : safeTool
            ? `Tool: ${safeTool}`
            : undefined,
      permissionPreview:
        target.kind === 'permission'
          ? permissionPreview(target.request)
          : undefined,
      actions,
      actionable: true,
      soundEligible:
        !sameRequestMoved && !this.voice.isActive(owner?.tab.id ?? ''),
    };
    next.set(key, { item, target });
  }
}
