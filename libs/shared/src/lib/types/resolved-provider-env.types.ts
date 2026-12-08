/**
 * The immutable result of resolving provider auth for one scope (#1715,
 * batch B4).
 *
 * ## Why a value object and not a `Record`
 *
 * The thing this replaces is a `Record<string, string | undefined>` whose
 * `undefined` entries carried meaning: "blank this variable out". That
 * contract broke in four ways across a worker boundary, because an
 * `undefined` value is a **present key** to `Object.keys`, to spread, and to
 * `JSON.stringify`/`structuredClone` round-trips — so a variable that was
 * meant to be blanked came back set, or a variable that was meant to be set
 * arrived blank, depending on which side of the boundary did the merge.
 *
 * {@link ResolvedProviderEnv} is therefore **positive only**: `vars` holds
 * the variables the scope *should* have, and nothing else. Removal is the
 * composer's job, driven by the strip set, not by sentinel values. The
 * no-`undefined` rule is enforced at construction rather than by convention,
 * because the old rule was a convention and that is exactly how it was lost.
 *
 * A frozen plain object, not a class instance: it must survive
 * `structuredClone` and a JSON round-trip losslessly, since it crosses the
 * off-thread spawner boundary.
 */

/** Which scope an env was resolved for. Carried for diagnostics and caching. */
export type AuthScopeKind =
  | 'chat-session'
  | 'one-shot'
  | 'lane'
  | 'background'
  | 'probe';

/**
 * What is being authenticated: the unit of resolution, and the unit of
 * caching.
 *
 * Two fields exist because precedence rules 3 and 4 are otherwise
 * **undecidable** for the two busiest scope kinds, and the resolver would
 * have to read global state to compensate — which is exactly the impurity
 * this redesign removes:
 *
 * - `chat-session` carries `workspacePath`, because the declared provider of
 *   a chat session comes from that workspace's stored profile.
 * - `lane` carries `providerId`, because a lane's provider is chosen when the
 *   lane is created, not derived from anything ambient.
 */
export type AuthScope =
  | {
      readonly kind: 'chat-session';
      readonly sessionId: string;
      readonly workspacePath: string;
    }
  | { readonly kind: 'lane'; readonly laneId: string; readonly providerId: string }
  | { readonly kind: 'one-shot'; readonly providerId: string }
  | { readonly kind: 'background'; readonly providerId: string }
  | { readonly kind: 'probe'; readonly providerId: string };

/**
 * A stable cache key for a scope. Two scopes with the same key resolve to the
 * same env; two with different keys never share one.
 */
export function authScopeCacheKey(scope: AuthScope): string {
  switch (scope.kind) {
    case 'chat-session':
      return `chat-session:${scope.sessionId}:${scope.workspacePath}`;
    case 'lane':
      return `lane:${scope.laneId}:${scope.providerId}`;
    default:
      return `${scope.kind}:${scope.providerId}`;
  }
}

/**
 * A resolved provider environment: the variables one scope's child should
 * receive, and nothing more.
 */
export interface ResolvedProviderEnv {
  /** The provider this env authenticates against. */
  readonly providerId: string;
  /** The scope kind it was resolved for. */
  readonly scopeKind: AuthScopeKind;
  /**
   * The variables to apply. Positive only — never an `undefined` value, and
   * never a sentinel meaning "unset this".
   */
  readonly vars: Readonly<Record<string, string>>;
  /**
   * Why `vars` is empty, when it is. An empty env is a **first-class
   * result**, not a failure: Codex and the native-subscription Ptah-CLI
   * providers legitimately resolve to no variables at all. A reason makes
   * "resolved to nothing on purpose" distinguishable from "resolution
   * silently produced nothing".
   */
  readonly emptyReason?: string;
}

/** Thrown when a caller tries to build an env that breaks the positive rule. */
export class InvalidResolvedProviderEnvError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'InvalidResolvedProviderEnvError';
  }
}

/**
 * Build a {@link ResolvedProviderEnv}, validating and freezing it.
 *
 * The only sanctioned way to make one. Rejects an `undefined` or non-string
 * value rather than carrying it, so the present-`undefined` contract cannot
 * come back by accident.
 *
 * @throws InvalidResolvedProviderEnvError on a non-string value or a blank
 * variable name.
 */
export function createResolvedProviderEnv(input: {
  readonly providerId: string;
  readonly scopeKind: AuthScopeKind;
  readonly vars?: Readonly<Record<string, string | undefined>>;
  readonly emptyReason?: string;
}): ResolvedProviderEnv {
  const vars: Record<string, string> = {};
  for (const [key, value] of Object.entries(input.vars ?? {})) {
    if (!key.trim()) {
      throw new InvalidResolvedProviderEnvError(
        'A resolved provider env cannot carry a blank variable name.',
      );
    }
    if (typeof value !== 'string') {
      throw new InvalidResolvedProviderEnvError(
        `Variable '${key}' has a ${
          value === undefined ? 'undefined' : typeof value
        } value. A resolved provider env is positive only: omit the variable ` +
          'instead of unsetting it, and let the strip set remove it.',
      );
    }
    vars[key] = value;
  }
  return Object.freeze({
    providerId: input.providerId,
    scopeKind: input.scopeKind,
    vars: Object.freeze(vars),
    ...(input.emptyReason === undefined
      ? {}
      : { emptyReason: input.emptyReason }),
  });
}

/**
 * An env that resolved to nothing, on purpose.
 *
 * @param reason why — required, so an accidental empty is never mistaken for
 * a deliberate one.
 */
export function emptyResolvedProviderEnv(
  providerId: string,
  scopeKind: AuthScopeKind,
  reason: string,
): ResolvedProviderEnv {
  return createResolvedProviderEnv({
    providerId,
    scopeKind,
    emptyReason: reason,
  });
}
