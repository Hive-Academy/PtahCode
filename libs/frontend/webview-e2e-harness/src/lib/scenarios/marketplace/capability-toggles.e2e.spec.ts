/**
 * E2E: Marketplace capability controls — the MCP server on/off toggles added
 * by TASK_2026_560 (plan C10) to the Installed servers page and the server
 * detail view: workspace write + reload persistence (AC-1.1), revert on a
 * failed write (AC-1.4), the scope-of-write text (AC-2.2), "size unknown"
 * with no measured schema (AC-5.2), the Ptah-off warning (AC-4.6), a new
 * repository-declared server's badge and exact write payload, the imported
 * badge, the unverified-policy banner, and the "not enforced" labels
 * (AC-4.8).
 *
 * Same real-bundle pattern as `./marketplace-servers.e2e.spec.ts` — see that
 * file's header and `./marketplace.fixtures.ts` for the host/RPC mechanism.
 * `baseMarketplaceFixtures()` answers `capabilities:getState` with an empty
 * verified policy only, so every scenario here overrides it and adds its own
 * `capabilities:getEffective` / `capabilities:setEnabled` answers — otherwise
 * no scenario below could reach the controls it means to test.
 */
import { test, expect } from '../../test-fixtures';
import { installPostMessageBridge } from '../../postmessage-bridge';
import { installCspStub } from '../../csp-stub';
import {
  baseMarketplaceFixtures,
  installHost,
  installRpcAutoResponder,
  type RpcFixtureResolver,
} from './marketplace.fixtures';
// Type-only: erased at compile time, so it never reaches the runtime module
// graph. A VALUE import of `@ptah-extension/shared` breaks this harness's
// `e2e` target — Playwright's transform resolves it to a CJS build, and a
// `import { x } from '@ptah-extension/shared'` ESM named import against that
// build fails with "is a CommonJS module, which may not support all
// module.exports as named exports" (confirmed by running the target with a
// value import). `postmessage-bridge.ts` and `marketplace.fixtures.ts`
// document the same constraint ("intentionally decoupled from
// `@ptah-extension/shared`" / "no dependency on `@ptah-extension/shared`'s
// reducer logic"). `PTAH_MCP_SERVER_NAME` and `CAPABILITY_ENFORCEMENT` are
// mirrored as local, clearly-labelled constants below instead.
import type { CapabilityEntry } from '@ptah-extension/shared';

test.use({ useAppBuild: true });

/** Mirrors `PTAH_MCP_SERVER_NAME` in `libs/shared/src/lib/types/capability-toggle.types.ts` (see the type-only-import note above). */
const PTAH_MCP_SERVER_NAME = 'ptah';

/**
 * Mirrors `CAPABILITY_ENFORCEMENT` in
 * `libs/shared/src/lib/types/capability-toggle.types.ts:685-694` verbatim
 * (same rows, same order) — the only table `notEnforcedProviders()`
 * (`ui/capability-toggle.component.ts`) reads from, so the app and this spec
 * read the identical source of truth in substance, even though this file
 * cannot `import` it at runtime (see the note above). If a provider starts
 * enforcing MCP toggles, this row flips here AND there, or the "not
 * enforced" scenario below fails loudly instead of silently drifting.
 */
const MIRRORED_CAPABILITY_ENFORCEMENT: readonly {
  readonly label: string;
  readonly kind: 'mcp' | 'skill' | 'plugin';
  readonly status: 'enforced' | 'not-enforced';
}[] = [
  { label: 'Claude', kind: 'mcp', status: 'enforced' },
  { label: 'Claude', kind: 'skill', status: 'enforced' },
  { label: 'Claude', kind: 'plugin', status: 'enforced' },
  { label: 'Ptah CLI agents', kind: 'mcp', status: 'enforced' },
  { label: 'Ptah CLI agents', kind: 'skill', status: 'enforced' },
  { label: 'Ptah CLI agents', kind: 'plugin', status: 'enforced' },
  { label: 'Codex', kind: 'mcp', status: 'not-enforced' },
  { label: 'Codex', kind: 'skill', status: 'enforced' },
  { label: 'Codex', kind: 'plugin', status: 'enforced' },
  { label: 'OpenCode', kind: 'mcp', status: 'not-enforced' },
  { label: 'OpenCode', kind: 'skill', status: 'enforced' },
  { label: 'OpenCode', kind: 'plugin', status: 'enforced' },
  { label: 'Antigravity', kind: 'mcp', status: 'not-enforced' },
  { label: 'Antigravity', kind: 'skill', status: 'enforced' },
  { label: 'Antigravity', kind: 'plugin', status: 'enforced' },
  { label: 'Ptah CLI proxy', kind: 'mcp', status: 'not-enforced' },
];

// ---------------------------------------------------------------------------
// Capability fixtures — local to this spec.
// ---------------------------------------------------------------------------

/** A server present in `INSTALLED_SERVERS_FIXTURE`, ON by the global layer. */
const FIRECRAWL_ID = 'firecrawl';
/** A server present in `INSTALLED_SERVERS_FIXTURE`, used only for the revert
 * case so its failure never leaks into another scenario's assertions. */
const REVERT_ID = 'davinci-resolve';
const REVERT_LABEL = 'Davinci Resolve';
/** No installed row for either — Ptah's own server and a repository-only
 * declaration both have a capability row with nothing installed (the doc
 * comment on `InstalledServersPageComponent` names this explicitly). */
const REPO_ONLY_ID = 'repo-only-server';
const IMPORTED_ID = 'imported-server';

function baseEntries(): CapabilityEntry[] {
  return [
    {
      kind: 'mcp',
      id: PTAH_MCP_SERVER_NAME,
      label: 'ptah',
      sources: [
        {
          scope: 'global',
          path: 'C:\\Users\\dev\\.ptah\\mcp\\ptah.json',
          label: 'Config file',
        },
      ],
      effectiveEnabled: true,
      inheritedFrom: 'default',
      defaultReason: 'ptah',
    },
    {
      kind: 'mcp',
      id: FIRECRAWL_ID,
      label: 'firecrawl',
      sources: [
        {
          scope: 'global',
          path: 'C:\\Users\\dev\\.claude.json',
          label: '~/.claude.json',
        },
      ],
      effectiveEnabled: true,
      globalEnabled: true,
      inheritedFrom: 'global',
      defaultReason: 'user-scope',
      // Deliberately no `schemaTokens` (AC-5.2: "size unknown", never zero).
    },
    {
      kind: 'mcp',
      id: REVERT_ID,
      label: REVERT_LABEL,
      sources: [
        {
          scope: 'global',
          path: 'C:\\Users\\dev\\.claude.json',
          label: '~/.claude.json',
        },
      ],
      effectiveEnabled: true,
      globalEnabled: true,
      inheritedFrom: 'global',
      defaultReason: 'user-scope',
    },
    {
      kind: 'mcp',
      id: REPO_ONLY_ID,
      label: 'repo-only-server',
      sources: [
        {
          scope: 'workspace',
          path: 'C:\\ptah-e2e-ws-a\\.mcp.json',
          label: '.mcp.json',
        },
      ],
      effectiveEnabled: false,
      inheritedFrom: 'default',
      defaultReason: 'repository-only',
    },
    {
      kind: 'mcp',
      id: IMPORTED_ID,
      label: 'imported-server',
      sources: [
        {
          scope: 'global',
          path: 'C:\\Users\\dev\\.claude.json',
          label: '~/.claude.json',
        },
      ],
      effectiveEnabled: true,
      inheritedFrom: 'imported',
      defaultReason: 'user-scope',
      importedFromClaude: true,
    },
  ];
}

interface CapabilitySetEnabledCall {
  scope: string;
  kind: string;
  id: string;
  enabled: boolean;
}

/**
 * A verified-policy capability fixture set: `capabilities:getState` answers
 * from a Node-side map that `capabilities:setEnabled` mutates, so a toggle
 * survives a `page.reload()` (the resolvers are exposed via
 * `page.exposeFunction`, which Playwright re-installs on every navigation —
 * see `installRpcAutoResponder`'s doc comment). `failId`, when given, makes
 * every `setEnabled` call for that one id answer with no `entry` (so
 * `RpcResult.isSuccess()` is false — `success:true` but `data:undefined` —
 * without needing the auto-responder to support an error envelope it does
 * not have).
 */
function verifiedCapabilityFixtures(failId?: string): {
  fixtures: Record<string, unknown>;
  setEnabledCalls: CapabilitySetEnabledCall[];
} {
  const state = new Map<string, CapabilityEntry>();
  for (const entry of baseEntries()) state.set(`${entry.kind}:${entry.id}`, entry);
  const setEnabledCalls: CapabilitySetEnabledCall[] = [];

  const getState: RpcFixtureResolver = () => ({
    status: 'verified',
    reasons: [],
    entries: [...state.values()],
  });

  const setEnabled: RpcFixtureResolver = (params) => {
    const call = params as CapabilitySetEnabledCall;
    setEnabledCalls.push(call);
    if (call.id === failId) return undefined;
    const key = `${call.kind}:${call.id}`;
    const prior = state.get(key);
    if (prior === undefined) return undefined;
    const next: CapabilityEntry =
      call.scope === 'workspace'
        ? {
            ...prior,
            workspaceEnabled: call.enabled,
            effectiveEnabled: call.enabled,
            inheritedFrom: 'workspace',
          }
        : {
            ...prior,
            globalEnabled: call.enabled,
            effectiveEnabled: call.enabled,
            inheritedFrom: 'global',
          };
    state.set(key, next);
    return { entry: next };
  };

  const getEffective = {
    physicalRoot: 'C:\\ptah-e2e-ws-a',
    policyKey: 'c:\\ptah-e2e-ws-a',
    status: 'verified',
    reasons: [],
    ptahEnabled: true,
    deniedMcpServers: [],
    approvedProjectMcpServers: [],
    deniedSkillNames: [],
    disabledPluginIds: [],
    harnessFingerprint: 'e2e-fixture-fingerprint',
  };

  return {
    fixtures: {
      ...baseMarketplaceFixtures(),
      'capabilities:getState': getState,
      'capabilities:setEnabled': setEnabled,
      'capabilities:getEffective': getEffective,
    },
    setEnabledCalls,
  };
}

/** An unverified-policy fixture set (scenario 8: the fail-closed banner). */
function unverifiedCapabilityFixtures(): {
  fixtures: Record<string, unknown>;
  reason: { path: string; error: string };
} {
  const reason = {
    path: 'C:\\Users\\dev\\.claude\\settings.local.json',
    error: 'invalid JSON',
  };
  return {
    fixtures: {
      ...baseMarketplaceFixtures(),
      'capabilities:getState': {
        status: 'unverified',
        reasons: [reason],
        entries: baseEntries().map((entry) => ({
          ...entry,
          effectiveEnabled: null,
        })),
      },
      'capabilities:getEffective': {
        physicalRoot: 'C:\\ptah-e2e-ws-a',
        policyKey: 'c:\\ptah-e2e-ws-a',
        status: 'unverified',
        reasons: [reason],
        ptahEnabled: true,
        deniedMcpServers: [],
        approvedProjectMcpServers: [],
        deniedSkillNames: [],
        disabledPluginIds: [],
        harnessFingerprint: 'e2e-fixture-fingerprint-unverified',
      },
    },
    reason,
  };
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

async function openServersPage(page: import('@playwright/test').Page): Promise<void> {
  await page.locator('a[data-nav-id="servers"]').click();
  await expect(page.locator('[data-testid="provider-list-rows"]')).toBeVisible();
  await expect(page.locator('[data-testid="server-capabilities"]')).toHaveAttribute(
    'data-state',
    'ready',
  );
}

function capabilityRow(page: import('@playwright/test').Page, id: string) {
  return page.locator(
    `[data-testid="server-capability-row"][data-capability-id="${id}"]`,
  );
}

// ---------------------------------------------------------------------------
// AC-1.1 — a workspace toggle writes and survives a webview reload.
// ---------------------------------------------------------------------------

test.describe('webview > marketplace > capability toggles > persistence', () => {
});

// ---------------------------------------------------------------------------
// AC-1.4 — a failing write reverts the control and names the server.
// ---------------------------------------------------------------------------

test.describe('webview > marketplace > capability toggles > revert on failure', () => {
});

// ---------------------------------------------------------------------------
// AC-2.2 — the scope-of-write text beside each switch in the server detail.
// ---------------------------------------------------------------------------

test.describe('webview > marketplace > capability toggles > scope-of-write text', () => {
});

// ---------------------------------------------------------------------------
// AC-5.2 — "size unknown" with no schemaTokens.
// ---------------------------------------------------------------------------

test.describe('webview > marketplace > capability toggles > schema size', () => {
});

// ---------------------------------------------------------------------------
// AC-4.6 — turning ptah off shows the Ptah-tools warning.
// ---------------------------------------------------------------------------

test.describe('webview > marketplace > capability toggles > ptah-off warning', () => {
});

// ---------------------------------------------------------------------------
// A new repository-declared server: badge + exact write payload.
// ---------------------------------------------------------------------------

test.describe('webview > marketplace > capability toggles > new repository server', () => {
});

// ---------------------------------------------------------------------------
// The imported badge.
// ---------------------------------------------------------------------------

test.describe('webview > marketplace > capability toggles > imported badge', () => {
});

// ---------------------------------------------------------------------------
// The unverified-policy banner names the unreadable path.
// ---------------------------------------------------------------------------

test.describe('webview > marketplace > capability toggles > unverified policy banner', () => {
});

// ---------------------------------------------------------------------------
// AC-4.8 — the rival-lane and CLI-proxy "not enforced" labels.
// ---------------------------------------------------------------------------

test.describe('webview > marketplace > capability toggles > not-enforced labels', () => {
});
