import { Injectable, Injector, inject, signal } from '@angular/core';
import {
  VSCodeService,
  rpcCall,
  type FileLinkOpenRequest,
  type IFileLinkOpener,
} from '@ptah-extension/core';
import { TabManagerService } from '@ptah-extension/chat-state';
import type {
  MarkdownFileLinkHandler,
  MarkdownFileLinkTarget,
} from '@ptah-extension/markdown';
import type { FileOpenResult } from '@ptah-extension/shared';
import {
  DisplayDockRegistry,
  DisplayDockState,
  type DisplayFileKind,
} from './display-dock/display-dock.state';
import { ChangeSetActionsService } from './change-set/change-set-actions.service';
import { DisplayWindowSync } from './display-window/display-window-sync.service';

/**
 * The display kind for `path`'s extension. Never `null`: an extension this
 * function does not specifically recognize still gets a kind, `'text-file'`
 * — read as text and shown read-only, with a "cannot be previewed" fallback
 * when the read fails — so {@link FileLinkRouterService.open} always has
 * something to hand the display dock and never needs a different, Git-panel
 * surface to fall back to (issue #1524).
 */
export function displayKindForPath(path: string): DisplayFileKind {
  const extension = /\.([^.\\/]+)$/
    .exec(path.split(/[?#]/, 1)[0])?.[1]
    ?.toLowerCase();
  if (extension === 'md' || extension === 'markdown') return 'markdown-file';
  if (extension === 'pdf') return 'pdf-file';
  if (
    extension &&
    ['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp'].includes(extension)
  )
    return 'image-file';
  if (extension === 'html' || extension === 'htm') return 'html-file';
  if (extension && ['mp4', 'webm'].includes(extension)) return 'video-file';
  if (extension && ['mp3', 'wav', 'ogg'].includes(extension))
    return 'audio-file';
  return 'text-file';
}

const LOG_PREFIX = '[FileLinkRouter]';

/**
 * The tab id of the router's own dock, used when no chat view has registered
 * a dock for the resolved tab (Electron started on the standalone Tasks
 * surface). It is never a real chat tab id.
 */
export const STANDALONE_FILE_DOCK_TAB_ID = 'ptah-file-links';

/** Hosts rendered markdown. The context search deliberately starts OUTSIDE it. */
const MARKDOWN_HOST_SELECTOR = 'markdown, [markdown]';

/** Previewed-document context (git-ui file view) or agent-output tab context. */
const LINK_CONTEXT_SELECTOR = '[data-ptah-link-document], [data-ptah-tab-id]';

const DOCUMENT_ATTR = 'data-ptah-link-document';
const ROOT_ATTR = 'data-ptah-link-root';
const TAB_ID_ATTR = 'data-ptah-tab-id';

/** Everything the DOM can tell us about where a clicked link came from. */
interface LinkContext {
  /** The previewed markdown document the link was written in, if any. */
  readonly documentPath?: string;
  /** The workspace the path should resolve against, if one is known. */
  readonly workspaceRoot?: string;
  /**
   * The legitimate tab marker, if any — found the same "outside markdown"
   * way as the rest of this context, so a forged `data-ptah-tab-id` an agent
   * authored inside its own output can never pick which tab's display dock
   * a link opens into, any more than it can pick a wrong-root read.
   */
  readonly tabId?: string;
}

/**
 * Routes a clicked file link to the right surface for the host.
 *
 * It is the one implementation behind two ports:
 * - {@link IFileLinkOpener} (`FILE_LINK_OPENER`), used by the tool-call
 *   `FilePathLinkComponent` and the tasks board;
 * - `MarkdownFileLinkHandler` (`MARKDOWN_FILE_LINK_HANDLER`), used by the
 *   markdown library's document-level link listener.
 *
 * The composition root binds both tokens to this single instance, so every
 * entry point resolves context and routes identically.
 *
 * ## Why the context search starts outside `<markdown>`
 *
 * A path is usually workspace-relative, so it only means something against a
 * root. The root comes from a DOM marker written by an Angular host binding on
 * an agent-output container. Rendered agent markdown can contain arbitrary
 * attributes, so the search starts at the markdown host's PARENT: an attribute
 * the agent authored inside its own output is never the match. The backend
 * re-authorizes every path regardless — this only stops a wrong-root read.
 *
 * ## Why this never reaches git-ui
 *
 * The Git panel's spot editor is for reviewing and editing known file
 * CHANGES; it is not a general-purpose file preview. A chat or tool-call
 * link is never a change, so it is always routed to the display dock, never
 * to git-ui (issue #1524) — {@link displayKindForPath} always returns a
 * kind, so there is no "no kind matched" case left to fall back from.
 *
 * A remote client is the exception: the Display window belongs to the desktop,
 * so a link opens in the read-only file view of the review surface.
 */
@Injectable({ providedIn: 'root' })
export class FileLinkRouterService
  implements IFileLinkOpener, MarkdownFileLinkHandler
{
  private readonly vscode = inject(VSCodeService);
  private readonly tabManager = inject(TabManagerService);
  private readonly displayDocks = inject(DisplayDockRegistry);
  private readonly injector = inject(Injector);
  /** Created on first use; see {@link standaloneDock}. */
  private standalone: DisplayDockState | null = null;

  /**
   * `MarkdownFileLinkHandler`. The listener has already called
   * `preventDefault()`, so the navigation is gone whatever happens here; the
   * returned promise lets the listener log a rejection.
   */
  handleMarkdownFileLink(
    target: MarkdownFileLinkTarget,
    anchor: HTMLAnchorElement,
  ): Promise<void> {
    // Fields are copied one by one: an agent-authored link never picks a root.
    return this.open({
      path: target.path,
      line: target.line,
      column: target.column,
      origin: anchor,
    });
  }

  /**
   * `IFileLinkOpener`. Rejects when the file could not be routed, so a caller
   * that shows an error (the tasks board) shows it only on a real failure.
   * On Electron every link routes: with no registered dock for the resolved
   * tab it opens in the router's own dock ({@link standaloneDock}).
   *
   * A backend refusal is NOT a rejection on Electron: the dock renders a
   * blocked file with the reason, through the same error flow as any other
   * display-dock read failure. On VS Code the host shows a native warning.
   * A user who CANCELS the host's confirmation is not a failure either — that
   * outcome resolves (L-6).
   */
  async open(request: FileLinkOpenRequest): Promise<void> {
    const resolved = this.resolveContext(request.origin ?? null);
    // A caller-resolved root (a task read from a worktree) wins over the tab
    // root; the backend still authorizes it (`resolveForView`).
    const workspaceRoot = request.workspaceRoot;
    if (request.requireRegisteredTaskRoot && !workspaceRoot) {
      throw new Error('This task document needs a workspace root.');
    }
    const context: LinkContext = workspaceRoot
      ? {
          ...resolved,
          workspaceRoot,
          documentPath: request.requireRegisteredTaskRoot
            ? undefined
            : resolved.documentPath,
        }
      : resolved;
    if (!this.vscode.isAvailableRemotely('displayWindow:open')) {
      await this.injector.get(ChangeSetActionsService).openLinkedFile(
        {
          path: request.path,
          line: request.line,
          column: request.column,
          workspaceRoot: context.workspaceRoot,
          documentPath: context.documentPath,
          ...(request.requireRegisteredTaskRoot && {
            requireRegisteredTaskRoot: true,
          }),
        },
        request.origin instanceof HTMLElement ? request.origin : null,
      );
      return;
    }
    if (this.vscode.isElectron) {
      const activeTabId = context.tabId ?? this.tabManager.activeTabId();
      const registered = activeTabId
        ? this.displayDocks.get(activeTabId)
        : undefined;
      const [tabId, displayDock] =
        activeTabId && registered
          ? [activeTabId, registered]
          : [STANDALONE_FILE_DOCK_TAB_ID, this.standaloneDock()];
      displayDock.openFile(tabId, {
        kind: displayKindForPath(request.path),
        path: request.path,
        workspaceRoot: context.workspaceRoot,
        documentPath: context.documentPath,
        title:
          request.path.replace(/\\/g, '/').split('/').pop() ?? request.path,
        ...(request.line ? { line: request.line } : {}),
        ...(request.requireRegisteredTaskRoot && {
          requireRegisteredTaskRoot: true,
        }),
      });
      return;
    }
    await this.openInVsCode(request, context);
  }

  /**
   * The dock for a link opened while no chat view has registered one for the
   * resolved tab, e.g. a Tasks board artifact when Electron starts on the
   * standalone Tasks surface. It is bound once to the detached Display window
   * as a passive source, so its `openFile` request opens and fills that
   * window, the same surface a chat link uses; it never falls back to the Git
   * panel (issue #1524). `DisplayWindowSync` is resolved here, not eagerly,
   * so the VS Code path never constructs it.
   */
  private standaloneDock(): DisplayDockState {
    if (this.standalone) return this.standalone;
    const dock = new DisplayDockState();
    this.injector.get(DisplayWindowSync).bindSource({
      tabId: signal(STANDALONE_FILE_DOCK_TAB_ID).asReadonly(),
      dock,
      focusVersion: signal(0).asReadonly(),
      passive: true,
    });
    this.standalone = dock;
    return dock;
  }

  /**
   * The native editor opens the file after the host authorizes the path.
   */
  private async openInVsCode(
    request: FileLinkOpenRequest,
    context: LinkContext,
  ): Promise<void> {
    const result = await rpcCall<FileOpenResult>(this.vscode, 'file:open', {
      path: request.path,
      line: request.line,
      column: request.column,
      workspaceRoot: context.workspaceRoot,
      ...(request.requireRegisteredTaskRoot && {
        requireRegisteredTaskRoot: true,
      }),
    });
    // L-8: success is asserted, never assumed. A transport envelope whose
    // `data` is undefined (handler unregistered, response-shape drift) used to
    // satisfy `data?.success !== false` and be reported as "opened".
    if (result.success && result.data?.success === true) return;

    // L-6: the user declined the host's confirmation. Nothing opened, but
    // nothing failed either — resolve quietly so the tasks board shows no error
    // banner and `FilePathLinkComponent` logs no `console.error` for a
    // deliberate choice. The flag is the whole detection; the message is
    // display copy and is never matched on (SHARED CONTRACT, L-6).
    if (result.data?.cancelled === true) return;

    const reason =
      result.data?.error ?? result.error ?? `Failed to open ${request.path}`;
    console.error(`${LOG_PREFIX} ${reason}`);
    throw new Error(reason);
  }

  /**
   * Walk up from the click to the nearest context marker, starting outside any
   * rendered markdown.
   *
   * Order: a previewed document wins (its own directory is the base), then a
   * session tab's workspace — including a BACKGROUND workspace, which is why
   * the lookup is `findTabByIdAcrossWorkspaces` and not the active tab list —
   * then the active workspace root.
   */
  private resolveContext(origin: Element | null): LinkContext {
    const start =
      origin?.closest(MARKDOWN_HOST_SELECTOR)?.parentElement ?? origin;
    const marker = start?.closest(LINK_CONTEXT_SELECTOR) ?? null;
    const tabId = marker?.getAttribute(TAB_ID_ATTR) ?? undefined;

    const documentPath = marker?.getAttribute(DOCUMENT_ATTR) ?? null;
    if (documentPath) {
      return {
        documentPath,
        workspaceRoot:
          marker?.getAttribute(ROOT_ATTR) ?? this.activeWorkspaceRoot(),
        tabId,
      };
    }

    const tabRoot = tabId
      ? this.tabManager.findTabByIdAcrossWorkspaces(tabId)?.workspacePath
      : undefined;

    return { workspaceRoot: tabRoot ?? this.activeWorkspaceRoot(), tabId };
  }

  /** `WebviewConfig.workspaceRoot` defaults to `''`; an empty root is no root. */
  private activeWorkspaceRoot(): string | undefined {
    return this.vscode.config().workspaceRoot || undefined;
  }
}
