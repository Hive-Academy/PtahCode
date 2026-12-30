/**
 * Output-Style RPC Handlers — the `outputStyle:` namespace (TASK_2026_197).
 *
 * Serves the output-style surface on all hosts (VS Code, Electron, CLI) with
 * `requires: []`: everything below needs only `IFileSystemProvider` and
 * `IWorkspaceProvider`, which every host has.
 *
 *   - outputStyle:list      — built-in + user + project tiers, invalid files included
 *   - outputStyle:get       — one style's body plus the E8 guard stamp
 *   - outputStyle:activate  — persist Ptah's own selection, report how it will apply
 *   - outputStyle:save      — upsert; renaming the active style rebinds it here
 *   - outputStyle:delete    — remove a file; deleting the active style clears it
 *   - outputStyle:diagnose  — re-resolve the decision, never read from a cache
 *   - outputStyle:setVisualReports — persist the global "Visual reports" switch
 *
 * ## This class owns exactly two things
 *
 * Everything about styles-as-files lives in `@ptah-extension/output-styles` and
 * is called, not re-implemented. What is genuinely this layer's job is:
 *
 *  1. **The trust boundary** — Zod at the door, one `INVALID_PARAMS` for every
 *     malformed payload, and a name guard that rejects traversal and reserved
 *     Windows device names BEFORE any filesystem call happens.
 *  2. **The selection** — reading and writing `outputStyle.selectedName` in
 *     Ptah's own settings. The writer deliberately has no `settings-core`
 *     access, so the Req 4.4 rebind ("renaming the active style updates the
 *     binding in the same call") and the Req 4.6 clear ("deleting the active
 *     style falls back to default") are decided HERE, from the writer's
 *     `renamedFrom` signal. `OutputStyleSaveResult.rebound` is this class's
 *     answer, not the writer's.
 *
 * ## Errors
 *
 * Two shapes, on purpose. A malformed REQUEST is a thrown `RpcUserError` —
 * there is no result to return. A failed OPERATION is a `success: false`
 * result carrying a typed `OutputStyleOperationError`, because the UI needs to
 * render it beside the list it already has. Both are display-ready: the lib's
 * messages are pre-formatted and its paths are `~`- or workspace-relative, and
 * `sanitize()` catches anything unexpected so no raw exception text and no
 * absolute host path can reach a client (Req 7.6).
 *
 * ## Parity is a SEPARATE, ADVISORY outcome (§4.1)
 *
 * `activate`'s optional `parity` argument mirrors the chosen style into a
 * co-owned `.claude/settings*.json` so a `claude` process the user starts
 * themselves sees it too. It is OPT-IN and default OFF: no `parity` object, or
 * `enabled: false`, and no settings file is touched at all.
 *
 * It is **not** how a style activates inside Ptah — that is the flag tier,
 * which involves no I/O and cannot fail. So the parity write is sequenced
 * AFTER the selection is already persisted, it is called OUTSIDE the try that
 * can reject this RPC, and `runParity` is total: it returns an outcome for
 * every input and throws for none. A parity failure therefore cannot roll back,
 * block, or alter the selection — structurally, not by convention.
 */
import * as path from 'node:path';
import { lstat } from 'node:fs/promises';
import {
  PLATFORM_TOKENS,
  type IWorkspaceProvider,
} from '@ptah-extension/platform-core';
import {
  isRemoteCaller,
  checkRemoteReadable,
  checkRemoteRoot,
  REMOTE_FILE_REFUSAL_MESSAGE,
} from '../remote-access/remote-file-access-policy';
import { injectable, inject } from 'tsyringe';
import { TOKENS, RpcUserError } from '@ptah-extension/vscode-core';
import type { Logger, RpcHandler } from '@ptah-extension/vscode-core';
import {
  OUTPUT_STYLE_TOKENS,
  outputStyleDirectoryFor,
  normalizeOutputStyleSelection,
  readOutputStyleSelection,
  readVisualReportsEnabled,
  writeVisualReportsEnabled,
  resolveProviderBaseUrl,
  writeOutputStyleSelection,
  type ClaudeSettingsWriter,
  type OutputStyleActivationResolver,
  type OutputStyleDiscoveryService,
  type OutputStyleFileLocation,
  type OutputStyleFileWriter,
  type OutputStyleSelectionContext,
} from '@ptah-extension/output-styles';
import {
  SETTINGS_TOKENS,
  type ISettingsStore,
  type WorkspaceScopeResolver,
} from '@ptah-extension/settings-core';
import {
  AUTH_PROVIDERS_TOKENS,
  type ActiveAuthEnvView,
} from '@ptah-extension/auth-providers-tokens';
import { includesUserSettingSource } from '@ptah-extension/shared';
import type {
  ActivationDecision,
  InvalidOutputStyle,
  OutputStyleDetail,
  OutputStyleEntry,
  OutputStyleOperationError,
  OutputStyleTier,
  WritableOutputStyleTier,
  RpcMethodName,
  OutputStyleListParams,
  OutputStyleListResult,
  OutputStyleGetParams,
  OutputStyleGetResult,
  OutputStyleActivateParams,
  OutputStyleActivateResult,
  OutputStyleSaveParams,
  OutputStyleSaveResult,
  OutputStyleDeleteParams,
  OutputStyleDeleteResult,
  OutputStyleDiagnoseParams,
  OutputStyleDiagnoseResult,
  OutputStyleSetVisualReportsParams,
  OutputStyleSetVisualReportsResult,
  OutputStyleParityOutcome,
  OutputStyleParityRequest,
} from '@ptah-extension/shared';
import {
  OutputStyleListParamsSchema,
  OutputStyleGetParamsSchema,
  OutputStyleActivateParamsSchema,
  OutputStyleSaveParamsSchema,
  OutputStyleDeleteParamsSchema,
  OutputStyleDiagnoseParamsSchema,
  OutputStyleSetVisualReportsParamsSchema,
} from './output-style-rpc.schema';

/** Stands for the stored selection when its style cannot be shown remotely. */
const HIDDEN_STYLE_NAME = 'Hidden style';

const REMOTE_STYLE_REFUSAL: OutputStyleOperationError = {
  code: 'IMMUTABLE',
  message: REMOTE_FILE_REFUSAL_MESSAGE,
};

/** A discovered style and the copy of it that a remote caller gets. */
interface RemoteStyle {
  readonly source: OutputStyleEntry;
  readonly visible: OutputStyleEntry;
}

@injectable()
export class OutputStyleRpcHandlers {
  /** RPC methods owned by this handler (manifest coverage invariant). */
  static readonly METHODS = [
    'outputStyle:list',
    'outputStyle:get',
    'outputStyle:activate',
    'outputStyle:save',
    'outputStyle:delete',
    'outputStyle:diagnose',
    'outputStyle:setVisualReports',
  ] as const satisfies readonly RpcMethodName[];

  constructor(
    @inject(TOKENS.LOGGER) private readonly logger: Logger,
    @inject(TOKENS.RPC_HANDLER) private readonly rpcHandler: RpcHandler,
    @inject(OUTPUT_STYLE_TOKENS.DISCOVERY)
    private readonly discovery: OutputStyleDiscoveryService,
    @inject(OUTPUT_STYLE_TOKENS.FILE_WRITER)
    private readonly fileWriter: OutputStyleFileWriter,
    @inject(OUTPUT_STYLE_TOKENS.ACTIVATION_RESOLVER)
    private readonly activation: OutputStyleActivationResolver,
    /**
     * Opt-in CLI parity only. Nothing on the activation path touches it, and
     * nothing it reports can change a selection that is already persisted.
     */
    @inject(OUTPUT_STYLE_TOKENS.CLAUDE_SETTINGS_WRITER)
    private readonly settingsWriter: ClaudeSettingsWriter,
    @inject(SETTINGS_TOKENS.SETTINGS_STORE)
    private readonly settingsStore: ISettingsStore,
    /**
     * Optional: a host that has not bound an `IActiveWorkspaceSource` never
     * registers this, so the selection falls back to a single unprefixed key.
     * That is a degraded scope, not a broken one — every read and write still
     * agrees with every other.
     */
    @inject(SETTINGS_TOKENS.WORKSPACE_SCOPE_RESOLVER, { isOptional: true })
    private readonly scopeResolver?: WorkspaceScopeResolver,
    /**
     * Optional: the active provider's published auth env, read per call.
     * Its `ANTHROPIC_BASE_URL` is the one input that can make the decision
     * `inject` instead of `flag`. Absent (a host without auth-providers, or a
     * unit harness) reads as "not localhost", which is the safe default — the
     * flag tier is the primary mechanism and injection is the narrow fallback.
     */
    @inject(AUTH_PROVIDERS_TOKENS.SDK_ACTIVE_AUTH_ENV_VIEW, {
      isOptional: true,
    })
    private readonly activeAuthView?: ActiveAuthEnvView,
    @inject(PLATFORM_TOKENS.WORKSPACE_PROVIDER, { isOptional: true })
    private readonly workspace?: IWorkspaceProvider,
  ) {}

  register(): void {
    this.registerList();
    this.registerGet();
    this.registerActivate();
    this.registerSave();
    this.registerDelete();
    this.registerDiagnose();
    this.registerSetVisualReports();
  }

  /** `outputStyle:list` — every tier, plus the files that failed to parse. */
  private registerList(): void {
    this.rpcHandler.registerMethod<
      OutputStyleListParams,
      OutputStyleListResult
    >('outputStyle:list', async (params) => {
      const remote = isRemoteCaller();
      const parsed = this.parse(OutputStyleListParamsSchema, params);
      try {
        const workspaceRoot = remote
          ? await this.checkRemoteStyleRoots(parsed.workspaceRoot)
          : parsed.workspaceRoot;
        const listed = await this.discovery.discover({
          workspaceRoot,
          activeName: this.readSelectedName(),
        });
        const visualReports = {
          enabled: readVisualReportsEnabled(this.selectionContext),
        };
        if (!remote) return { ...listed, visualReports };
        const styles = await this.remoteStyles(listed.styles, workspaceRoot);
        return {
          ...listed,
          styles: styles.map(({ visible }) => visible),
          active: {
            ...listed.active,
            name: this.remoteName(styles, listed.active.name),
          },
          invalid: await Promise.all(
            listed.invalid.map((entry) =>
              this.remoteInvalidStyle(entry, workspaceRoot),
            ),
          ),
          visualReports,
        };
      } catch (error: unknown) {
        throw this.sanitize(
          error,
          'outputStyle:list',
          'Failed to list output styles.',
        );
      }
    });
  }

  /**
   * `outputStyle:get` — one style, with its body and the E8 guard stamp.
   *
   * The stamp comes from `OutputStyleFileWriter.stat`, which locates the file
   * by frontmatter `name` exactly as `save` will. Deriving the path here
   * instead would give the editor a stamp for a file the writer might not
   * choose, which is the one way to make an optimistic-concurrency check lie.
   *
   * A missing stamp is not an error: built-ins have no file, and a file that
   * vanished between the scan and the stat is reported as `style: null` by the
   * lookup above rather than as a failure.
   */
  private registerGet(): void {
    this.rpcHandler.registerMethod<OutputStyleGetParams, OutputStyleGetResult>(
      'outputStyle:get',
      async (params) => {
        const remote = isRemoteCaller();
        const parsed = this.parse(OutputStyleGetParamsSchema, params);
        try {
          const workspaceRoot = remote
            ? await this.checkRemoteStyleRoots(parsed.workspaceRoot)
            : parsed.workspaceRoot;
          const { styles } = await this.discovery.discover({
            workspaceRoot,
            activeName: this.readSelectedName(),
          });

          // A remote caller asks by the name that the list gave it.
          const listed = remote
            ? await this.remoteStyles(styles, workspaceRoot)
            : styles.map((style) => ({ source: style, visible: style }));
          const matches = listed.filter(
            ({ visible }) =>
              visible.name === parsed.name && visible.tier === parsed.tier,
          );
          const match =
            matches.find(({ visible }) => !visible.contentHidden) ?? matches[0];
          if (match === undefined) return { style: null };
          const entry = match.visible;

          if (parsed.tier !== 'user' && parsed.tier !== 'project') {
            return { style: entry as OutputStyleDetail };
          }

          // Hidden content gets no stamp: nothing was read that a save could
          // be based on.
          if (entry.contentHidden) return { style: entry };

          const stamped = await this.fileWriter.stat({
            tier: parsed.tier,
            name: parsed.name,
            fileName: remote ? match.source.fileName : undefined,
            workspaceRoot,
          });

          const style = stamped.ok
            ? {
                ...entry,
                mtime: stamped.stamp.mtime,
                byteLength: stamped.stamp.byteLength,
              }
            : entry;
          return { style };
        } catch (error: unknown) {
          throw this.sanitize(
            error,
            'outputStyle:get',
            'Failed to open the output style.',
          );
        }
      },
    );
  }

  /**
   * Resolve the workspace root of a remote request and check the style roots.
   * The caller passes the returned root to every later step: the active
   * workspace can change during a request, and a second lookup would then check
   * another file than the one that was read.
   */
  private async checkRemoteStyleRoots(
    explicitRoot?: string,
  ): Promise<string | undefined> {
    const workspaceRoot = this.discovery.resolveWorkspaceRoot(explicitRoot);
    const userRoot = outputStyleDirectoryFor('user', workspaceRoot);
    for (const [root, registered] of [
      [workspaceRoot, this.workspace?.getWorkspaceFolders() ?? []],
      [userRoot, []],
    ] as const) {
      if (!root) continue;
      try {
        await lstat(root);
      } catch (error) {
        if (
          ['ENOENT', 'ENOTDIR'].includes(
            (error as NodeJS.ErrnoException).code ?? '',
          )
        )
          continue;
        throw new RpcUserError(REMOTE_FILE_REFUSAL_MESSAGE, 'INVALID_PARAMS');
      }
      if (!(await checkRemoteRoot(root, registered)))
        throw new RpcUserError(REMOTE_FILE_REFUSAL_MESSAGE, 'INVALID_PARAMS');
    }
    return workspaceRoot;
  }

  private async isRemoteStyleFileReadable(
    tier: OutputStyleTier,
    fileName: string | undefined,
    workspaceRoot: string | undefined,
    absolutePath?: string,
  ): Promise<boolean> {
    if (tier !== 'project' && tier !== 'user') return true;
    const directory = outputStyleDirectoryFor(tier, workspaceRoot);
    const root = tier === 'project' ? workspaceRoot : directory;
    const registeredFolders =
      tier === 'project' ? (this.workspace?.getWorkspaceFolders() ?? []) : [];
    return Boolean(
      root &&
      directory &&
      fileName &&
      (
        await checkRemoteReadable(
          root,
          [absolutePath ?? path.join(directory, fileName)],
          undefined,
          registeredFolders,
        )
      ).ok,
    );
  }

  /**
   * The check a remote save or delete applies to each file it would touch. It
   * reads the writer's own path: a file outside the root that was checked at
   * the start of the request is refused.
   */
  private remoteWriteCheck(
    tier: WritableOutputStyleTier,
    workspaceRoot: string | undefined,
  ): (
    location: OutputStyleFileLocation,
  ) => Promise<OutputStyleOperationError | null> {
    return async ({ fileName, absolutePath }) => {
      if (
        tier === 'user' &&
        (await this.isAbsent(path.dirname(absolutePath)))
      ) {
        // The first user style creates the directory, so no file is replaced.
        // An existing parent can still be a link to a restricted folder.
        return (await this.isNearestParentAllowed(path.dirname(absolutePath)))
          ? null
          : REMOTE_STYLE_REFUSAL;
      }
      return (await this.isRemoteStyleFileReadable(
        tier,
        fileName,
        workspaceRoot,
        absolutePath,
      ))
        ? null
        : REMOTE_STYLE_REFUSAL;
    };
  }

  /** Whether the closest existing parent of an absent directory is allowed. */
  private async isNearestParentAllowed(directory: string): Promise<boolean> {
    let parent = path.dirname(directory);
    while (parent !== path.dirname(parent) && (await this.isAbsent(parent)))
      parent = path.dirname(parent);
    return checkRemoteRoot(parent, []);
  }

  private async isAbsent(target: string): Promise<boolean> {
    try {
      await lstat(target);
      return false;
    } catch (error: unknown) {
      // degradation-audit: reported - any other failure counts as present, so
      // the read check runs and refuses the write.
      return (error as NodeJS.ErrnoException).code === 'ENOENT';
    }
  }

  /**
   * Every style with its copy for a remote caller. A hidden style is listed by
   * its file name. `shadowed` is computed again from the listed names, so it
   * does not tell which name is in a hidden file.
   */
  private async remoteStyles(
    styles: readonly OutputStyleEntry[],
    workspaceRoot: string | undefined,
  ): Promise<RemoteStyle[]> {
    const listed = await Promise.all(
      styles.map((source) => this.remoteStyle(source, workspaceRoot)),
    );
    // Discovery lists the styles from the lowest rank to the highest, and of
    // equal names the last one wins.
    const last = new Map(listed.map(({ name }, index) => [name, index]));
    return listed.map((visible, index) => ({
      source: styles[index],
      visible: { ...visible, shadowed: last.get(visible.name) !== index },
    }));
  }

  /**
   * The file that a remote save or delete by name is about. The name is one that
   * the list gave: the name in a hidden file counts as unknown, so a guess of it
   * is not confirmed.
   */
  private async remoteWriteTarget(
    tier: WritableOutputStyleTier,
    requested: string,
    workspaceRoot: string | undefined,
  ): Promise<
    | { readonly ok: false; readonly error: OutputStyleOperationError }
    | {
        readonly ok: true;
        readonly fileName: string | undefined;
        /** The name selects a hidden style, so a selection of it stays. */
        readonly selectsHidden: boolean;
      }
  > {
    const name = requested.trim();
    const { styles } = await this.discovery.discover({
      workspaceRoot,
      activeName: null,
    });
    const listed = await this.remoteStyles(styles, workspaceRoot);
    const matches = listed.filter(
      ({ visible }) => visible.name === name && visible.tier === tier,
    );
    if (matches.length === 0) {
      return {
        ok: false,
        error: {
          code: 'NOT_FOUND',
          message: `"${name}" was not found in this tier, so nothing was changed.`,
        },
      };
    }
    const readable = matches.find(({ visible }) => !visible.contentHidden);
    if (readable === undefined) {
      return { ok: false, error: REMOTE_STYLE_REFUSAL };
    }
    return {
      ok: true,
      fileName: readable.source.fileName,
      selectsHidden: listed.some(
        ({ source, visible }) =>
          source.name === name &&
          source.shadowed !== true &&
          visible.contentHidden === true,
      ),
    };
  }

  /**
   * The name a remote caller sees for the stored selection. A selection without
   * a style here can come from a hidden file of another folder.
   */
  private remoteName(
    styles: readonly RemoteStyle[],
    name: string | null,
  ): string | null {
    if (name === null) return null;
    const winner = styles.find(
      ({ source }) => source.name === name && source.shadowed !== true,
    );
    return winner?.visible.name ?? HIDDEN_STYLE_NAME;
  }

  private async remoteStyle(
    entry: OutputStyleEntry,
    workspaceRoot: string | undefined,
  ): Promise<OutputStyleEntry> {
    if (
      await this.isRemoteStyleFileReadable(
        entry.tier,
        entry.fileName,
        workspaceRoot,
      )
    )
      return entry;
    return {
      ...entry,
      // The parsed name and flag are text of the refused file.
      name: path.parse(entry.fileName ?? '').name,
      keepCodingInstructions: false,
      body: '',
      description: '',
      contentHidden: true,
      editable: false,
      deletable: false,
      immutableReason: REMOTE_FILE_REFUSAL_MESSAGE,
    };
  }

  private async remoteInvalidStyle(
    entry: InvalidOutputStyle,
    workspaceRoot: string | undefined,
  ): Promise<InvalidOutputStyle> {
    if (
      await this.isRemoteStyleFileReadable(
        entry.tier,
        entry.fileName,
        workspaceRoot,
      )
    )
      return entry;
    return {
      ...entry,
      error: {
        code: 'READ_FAILED',
        message: REMOTE_FILE_REFUSAL_MESSAGE,
      },
      openable: false,
    };
  }

  private remoteDecision(
    decision: ActivationDecision,
    visible: OutputStyleEntry,
  ): ActivationDecision {
    if (decision.path === 'none' || !visible.contentHidden) return decision;
    return decision.path === 'inject'
      ? { ...decision, styleName: visible.name, body: '' }
      : { ...decision, styleName: visible.name };
  }

  /**
   * `outputStyle:activate` — persist the selection and say how it will apply.
   *
   * The decision is REPORTED, never stored (Req 5.6). It describes what the
   * next session would do with today's provider; a provider change between now
   * and then re-resolves it from scratch at the session call site.
   *
   * ## Why the parity write is the LAST thing that happens, outside the `try`
   *
   * The selection is authoritative and the parity write is advisory (§4.1).
   * Structuring the method so the selection is fully resolved and persisted
   * before `runParity` is even called — and so that call sits outside the
   * `try` whose `catch` rejects this RPC — means there is no reachable path on
   * which a parity outcome influences `selection`. Not a rule to remember: an
   * unfailed selection is already returned by the time parity is consulted, and
   * the only field the parity result can occupy is `parity`.
   */
  private registerActivate(): void {
    this.rpcHandler.registerMethod<
      OutputStyleActivateParams,
      OutputStyleActivateResult
    >('outputStyle:activate', async (params) => {
      const remote = isRemoteCaller();
      const parsed = this.parse(OutputStyleActivateParamsSchema, params);
      const requested = this.normalizeSelection(parsed.name);

      let selection: OutputStyleActivateResult;
      let selectedName: string | null;
      let contentHidden: boolean;
      try {
        ({ selection, selectedName, contentHidden } = await this.applySelection(
          requested,
          parsed.workspaceRoot,
          remote,
        ));
      } catch (error: unknown) {
        throw this.sanitize(
          error,
          'outputStyle:activate',
          'Failed to activate the output style.',
        );
      }

      // A refused selection changed nothing, so there is nothing to mirror.
      if (!selection.success) return selection;

      // The mirror would write the name from the hidden file into a settings
      // file that the remote caller can read.
      if (contentHidden && parsed.parity?.enabled) {
        return {
          ...selection,
          parity: {
            written: false,
            tier: parsed.parity.tier,
            error: REMOTE_STYLE_REFUSAL,
          },
        };
      }

      return {
        ...selection,
        parity: await this.runParity(
          parsed.parity,
          selectedName,
          parsed.workspaceRoot,
        ),
      };
    });
  }

  /**
   * Persist the selection and report how it will reach the next session.
   *
   * Everything that can legitimately fail an activate lives here; the caller
   * turns a throw into a sanitized rejection. Knows nothing about parity.
   *
   * `selectedName` is the stored name. It differs from `requested` when a remote
   * caller selects a hidden style, which it knows only by its file name.
   * `contentHidden` is true for such a style.
   */
  private async applySelection(
    requested: string | null,
    requestedRoot: string | undefined,
    remote: boolean,
  ): Promise<{
    selection: OutputStyleActivateResult;
    selectedName: string | null;
    contentHidden: boolean;
  }> {
    if (requested === null) {
      await this.writeSelectedName(null);
      return {
        selection: { success: true, decision: { path: 'none' } },
        selectedName: null,
        contentHidden: false,
      };
    }

    const workspaceRoot = remote
      ? await this.checkRemoteStyleRoots(requestedRoot)
      : requestedRoot;
    const { styles } = await this.discovery.discover({
      workspaceRoot,
      activeName: requested,
    });

    const listed = remote
      ? await this.remoteStyles(styles, workspaceRoot)
      : styles.map((style) => ({ source: style, visible: style }));
    const winner = listed.find(
      ({ visible }) => visible.name === requested && visible.shadowed !== true,
    );
    if (winner === undefined) {
      // Selecting something that does not exist would create the E5 orphan
      // state on purpose. Refuse, and leave the previous selection intact.
      return {
        selection: {
          success: false,
          decision: { path: 'none' },
          error: {
            code: 'NOT_FOUND',
            message: `"${requested}" is no longer available, so it was not activated.`,
          },
        },
        selectedName: null,
        contentHidden: false,
      };
    }

    // A higher ranked style has the name in this file, so the selection would
    // start that other style. The refusal shows that the names are equal. That
    // is accepted: the caller must know that the style was not activated.
    if (remote && winner.source.shadowed) {
      return {
        selection: {
          success: false,
          decision: { path: 'none' },
          error: REMOTE_STYLE_REFUSAL,
        },
        selectedName: null,
        contentHidden: false,
      };
    }

    const selectedName = winner.source.name;
    await this.writeSelectedName(selectedName);

    return {
      selection: {
        success: true,
        decision: this.remoteDecision(
          this.decisionFor(winner.source),
          winner.visible,
        ),
      },
      selectedName,
      contentHidden: winner.visible.contentHidden === true,
    };
  }

  /**
   * Opt-in CLI parity (§4.1, §4.2, R6). Total by construction: every input
   * yields an outcome and none yields a throw.
   *
   *  - No request, or `enabled: false` → `undefined`, and **`ClaudeSettingsWriter`
   *    is never called**. A user who never ticks the box never has a
   *    `.claude/settings*.json` created or modified.
   *  - `styleName === null` clears the key, so opting in and then choosing
   *    `default` does not leave a stale value behind for the CLI to honour.
   *  - The writer already returns rather than throws; the `catch` is the
   *    belt-and-braces that keeps this method total even if that ever changes.
   *    It must never rethrow — a rethrow here would surface as a failed RPC
   *    and the frontend would roll the selection back, which is the exact
   *    outcome §4.1 forbids.
   */
  private async runParity(
    request: OutputStyleParityRequest | undefined,
    styleName: string | null,
    workspaceRoot: string | undefined,
  ): Promise<OutputStyleParityOutcome | undefined> {
    if (request === undefined || !request.enabled) return undefined;

    // G6, defensive. The schema already rejects a name containing `:`, so this
    // is unreachable today; it exists so that a future plugin tier cannot
    // silently write a `${plugin}:${style}` identifier into a settings file
    // the CLI would warn about and ignore.
    if (styleName !== null && styleName.includes(':')) {
      return {
        written: false,
        tier: request.tier,
        error: {
          code: 'IMMUTABLE',
          message:
            'A plugin-provided style cannot be mirrored into a settings file.',
        },
      };
    }

    try {
      return await this.settingsWriter.setOutputStyle({
        tier: request.tier,
        styleName,
        workspaceRoot,
      });
    } catch (error: unknown) {
      this.logger.error(
        '[OutputStyleRpc] parity write threw',
        error instanceof Error ? error : new Error(String(error)),
      );
      return {
        written: false,
        tier: request.tier,
        error: {
          code: 'WRITE_FAILED',
          message:
            'Your style is active in Ptah, but the settings file for the command line could not be updated.',
        },
      };
    }
  }

  /**
   * `outputStyle:save` — upsert, and rebind the selection when a rename moved
   * the active style's identity (Req 4.4).
   *
   * The rebind is one server-side operation because the writer reports
   * `renamedFrom` and the selection lives one layer up: the client never has to
   * issue save-then-activate and never has a window where the selection points
   * at a name that no longer exists.
   */
  private registerSave(): void {
    this.rpcHandler.registerMethod<
      OutputStyleSaveParams,
      OutputStyleSaveResult
    >('outputStyle:save', async (params) => {
      const remote = isRemoteCaller();
      const parsed = this.parse(OutputStyleSaveParamsSchema, params);
      try {
        const workspaceRoot = remote
          ? await this.checkRemoteStyleRoots(parsed.workspaceRoot)
          : parsed.workspaceRoot;
        const target =
          remote && parsed.originalName?.trim()
            ? await this.remoteWriteTarget(
                parsed.tier,
                parsed.originalName,
                workspaceRoot,
              )
            : undefined;
        if (target?.ok === false) {
          return { success: false, error: target.error };
        }
        const result = await this.fileWriter.save({
          tier: parsed.tier,
          name: parsed.name,
          description: parsed.description,
          keepCodingInstructions: parsed.keepCodingInstructions,
          body: parsed.body,
          originalName: parsed.originalName,
          originalFileName: target?.fileName,
          expectedMtime: parsed.expectedMtime,
          expectedByteLength: parsed.expectedByteLength,
          overwrite: parsed.overwrite,
          workspaceRoot,
          checkWrite: remote
            ? this.remoteWriteCheck(parsed.tier, workspaceRoot)
            : undefined,
        });

        if (!result.ok) return { success: false, error: result.error };

        const rebound = await this.rebindSelection(
          target?.selectsHidden ? undefined : result.renamedFrom,
          parsed.name.trim(),
        );

        return {
          success: true,
          path: result.location.displayPath,
          rebound,
        };
      } catch (error: unknown) {
        throw this.sanitize(
          error,
          'outputStyle:save',
          'Failed to save the output style.',
        );
      }
    });
  }

  /**
   * `outputStyle:delete` — remove the file, and clear the selection when the
   * style that just went away was the active one (Req 4.6).
   *
   * Order matters: the selection is only cleared AFTER the delete succeeded.
   * Clearing first would leave a user with no style and the file still there.
   */
  private registerDelete(): void {
    this.rpcHandler.registerMethod<
      OutputStyleDeleteParams,
      OutputStyleDeleteResult
    >('outputStyle:delete', async (params) => {
      const remote = isRemoteCaller();
      const parsed = this.parse(OutputStyleDeleteParamsSchema, params);
      try {
        const workspaceRoot = remote
          ? await this.checkRemoteStyleRoots(parsed.workspaceRoot)
          : parsed.workspaceRoot;
        const target = remote
          ? await this.remoteWriteTarget(
              parsed.tier,
              parsed.name,
              workspaceRoot,
            )
          : undefined;
        if (target?.ok === false) {
          return { success: false, clearedActive: false, error: target.error };
        }
        const result = await this.fileWriter.delete({
          tier: parsed.tier,
          name: parsed.name,
          fileName: target?.fileName,
          workspaceRoot,
          checkWrite: remote
            ? this.remoteWriteCheck(parsed.tier, workspaceRoot)
            : undefined,
        });

        if (!result.ok) {
          return { success: false, clearedActive: false, error: result.error };
        }

        const wasActive =
          !target?.selectsHidden && this.readSelectedName() === parsed.name;
        if (wasActive) await this.writeSelectedName(null);

        return { success: true, clearedActive: wasActive };
      } catch (error: unknown) {
        throw this.sanitize(
          error,
          'outputStyle:delete',
          'Failed to delete the output style.',
        );
      }
    });
  }

  /**
   * `outputStyle:diagnose` — what the NEXT session would do, resolved now.
   *
   * Nothing here is cached. That is the whole point (Req 5.6): the answer
   * depends on the provider in force at the moment it is asked, and a stored
   * answer would go stale the first time a user switched provider.
   */
  private registerDiagnose(): void {
    this.rpcHandler.registerMethod<
      OutputStyleDiagnoseParams,
      OutputStyleDiagnoseResult
    >('outputStyle:diagnose', async (params) => {
      const remote = isRemoteCaller();
      const parsed = this.parse(OutputStyleDiagnoseParamsSchema, params);
      const activeName = this.readSelectedName();

      try {
        const workspaceRoot = remote
          ? await this.checkRemoteStyleRoots(parsed.workspaceRoot)
          : parsed.workspaceRoot;
        const { styles } = await this.discovery.discover({
          workspaceRoot,
          activeName,
        });

        const winner =
          activeName === null ? null : this.winnerFor(styles, activeName);
        const decision = this.decisionFor(winner);
        const listed = remote
          ? await this.remoteStyles(styles, workspaceRoot)
          : [];
        const copy = listed.find(({ source }) => source === winner)?.visible;

        return {
          decision: copy ? this.remoteDecision(decision, copy) : decision,
          visibleTiers: this.visibleTiers(),
          activeName: remote ? this.remoteName(listed, activeName) : activeName,
          activeMissing: activeName !== null && winner === null,
        };
      } catch (error: unknown) {
        throw this.sanitize(
          error,
          'outputStyle:diagnose',
          'Failed to diagnose the output-style configuration.',
        );
      }
    });
  }

  /**
   * `outputStyle:setVisualReports` — the global "Visual reports" switch
   * (TASK_2026_2652). It applies to the next main chat start or resume.
   *
   * A write failure is an operation result, not a rejection, so the UI can
   * roll back its optimistic toggle to the stored value it gets here.
   */
  private registerSetVisualReports(): void {
    this.rpcHandler.registerMethod<
      OutputStyleSetVisualReportsParams,
      OutputStyleSetVisualReportsResult
    >('outputStyle:setVisualReports', async (params) => {
      const parsed = this.parse(
        OutputStyleSetVisualReportsParamsSchema,
        params,
      );
      try {
        await writeVisualReportsEnabled(this.selectionContext, parsed.enabled);
        return { success: true, enabled: parsed.enabled };
      } catch (error: unknown) {
        // degradation-audit: reported - `sanitize` logs the failure at error;
        // the client gets a generic message and the stored value to roll back to.
        const sanitized = this.sanitize(
          error,
          'outputStyle:setVisualReports',
          'Failed to save the Visual reports setting.',
        );
        return {
          success: false,
          enabled: readVisualReportsEnabled(this.selectionContext),
          error: { code: 'WRITE_FAILED', message: sanitized.message },
        };
      }
    });
  }

  // -------------------------------------------------------------------------
  // Selection — Ptah's own settings, never a `.claude/` file.
  //
  // Every read, write and normalisation below delegates to
  // `output-style-selection.ts` in `output-styles`, which
  // `OutputStyleSessionActivationService` also calls — for a chat session and
  // for a spawned CLI agent alike. That is deliberate and load-bearing: this
  // class's view of what
  // is ACTIVE drives the UI checkmark, and that service's view of what to
  // ACTIVATE drives the actual SDK call. One implementation is what stops the
  // picker from showing one style while a different one reaches the session.
  // -------------------------------------------------------------------------

  /** Dependencies the shared selection helpers need, in one place. */
  private get selectionContext(): OutputStyleSelectionContext {
    return {
      settingsStore: this.settingsStore,
      scopeResolver: this.scopeResolver,
      logger: this.logger,
      logTag: '[OutputStyleRpc]',
    };
  }

  /** The persisted selection, or `null` for "no style". */
  private readSelectedName(): string | null {
    return readOutputStyleSelection(this.selectionContext);
  }

  /** Persist the selection through the same path `readSelectedName` reads. */
  private async writeSelectedName(name: string | null): Promise<void> {
    await writeOutputStyleSelection(this.selectionContext, name);
  }

  /**
   * Req 4.4. `renamedFrom` is the writer's statement that a style's identity
   * moved; whether that mattered is a selection question, which is ours.
   */
  private async rebindSelection(
    renamedFrom: string | undefined,
    newName: string,
  ): Promise<boolean> {
    if (renamedFrom === undefined) return false;
    if (this.readSelectedName() !== renamedFrom) return false;
    await this.writeSelectedName(newName);
    return true;
  }

  /** `null` / `''` / `default` all mean "no style" (Req 2.4). */
  private normalizeSelection(name: string | null): string | null {
    return normalizeOutputStyleSelection(name);
  }

  // -------------------------------------------------------------------------
  // Activation reporting.
  // -------------------------------------------------------------------------

  /** The entry a name resolves to under the SDK merge order, or `null`. */
  private winnerFor(
    styles: readonly OutputStyleEntry[],
    name: string,
  ): OutputStyleEntry | null {
    return (
      styles.find((style) => style.name === name && style.shadowed !== true) ??
      null
    );
  }

  private decisionFor(style: OutputStyleEntry | null): ActivationDecision {
    return this.activation.resolve({
      style,
      userSettingSourceIncluded: this.userSettingSourceIncluded(),
    });
  }

  /**
   * Whether a chat session started right now would keep the `'user'` tier.
   *
   * This surface REPORTS on the interactive chat path, so it predicts that
   * path's `settingSources` the same way the path itself does — through the
   * shared `includesUserSettingSource`, which is also what
   * `SdkQueryOptionsBuilder` builds `settingSources` from. It never reports on
   * a spawned CLI agent, which keeps all three sources unconditionally.
   */
  private userSettingSourceIncluded(): boolean {
    return includesUserSettingSource(this.providerBaseUrl());
  }

  private providerBaseUrl(): string | undefined {
    // No published entry reads like the empty env it replaced: no base URL.
    return resolveProviderBaseUrl(this.activeAuthView?.active() ?? undefined);
  }

  /**
   * The tiers whose style FILES the current provider can see (E3).
   *
   * `builtin` is unconditional — those come from a hardcoded map inside the
   * binary, not a directory scan, so nothing can hide them. `user` is the one
   * tier a localhost-proxy provider drops. `plugin` is absent because Ptah does
   * not enumerate that tier at all (P5 deferred); reporting it as visible would
   * claim a capability the surface does not have.
   *
   * The predicate is the shared `includesUserSettingSource` — the same
   * function the resolver is fed from and the SDK builder builds
   * `settingSources` with. This only REPORTS; it never decides.
   */
  private visibleTiers(): readonly OutputStyleTier[] {
    return this.userSettingSourceIncluded()
      ? ['builtin', 'user', 'project']
      : ['builtin', 'project'];
  }

  // -------------------------------------------------------------------------
  // Boundary helpers — same shape as `TasksRpcHandlers`.
  // -------------------------------------------------------------------------

  /** Zod-parse or throw a structured INVALID_PARAMS user error. */
  private parse<T>(
    schema: { safeParse: (v: unknown) => { success: boolean; data?: T } },
    params: unknown,
  ): T {
    const result = schema.safeParse(params ?? {});
    if (!result.success || result.data === undefined) {
      throw new RpcUserError(
        'Invalid output-style request parameters.',
        'INVALID_PARAMS',
      );
    }
    return result.data;
  }

  /**
   * Convert an unexpected internal failure into a sanitized error. Typed user
   * errors pass through; anything else is logged server-side with its detail
   * and replaced by a generic message, so no absolute host path and no raw
   * exception text can reach a client (Req 7.6).
   */
  private sanitize(error: unknown, method: string, message: string): Error {
    if (error instanceof RpcUserError) return error;
    this.logger.error(
      `[OutputStyleRpc] ${method} failed`,
      error instanceof Error ? error : new Error(String(error)),
    );
    return new Error(message);
  }
}
