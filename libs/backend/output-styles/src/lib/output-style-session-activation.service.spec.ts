/**
 * `OutputStyleSessionActivationService` — the per-session activation composition
 * (TASK_2026_197 Batch 5, Req 5.1/5.2/5.3/5.6).
 *
 * The REAL `OutputStyleActivationResolver` is used rather than a mock: the
 * whole value of this class is that it feeds that predicate the right inputs
 * and maps its three-member result onto disjoint fields. Mocking the predicate
 * would test the mock.
 */

import 'reflect-metadata';

import { OutputStyleActivationResolver } from './output-style-activation.resolver';
import {
  OUTPUT_STYLE_SELECTED_NAME_DEF,
  type WorkspaceScopeResolver,
} from '@ptah-extension/settings-core';
import type { AuthEnv, OutputStyleEntry } from '@ptah-extension/shared';

import type { ActiveAuthEnvView, ClaudeAccountNamedResolvedResourceContext, ClaudeAccountNamedRoute } from '@ptah-extension/auth-providers-tokens';

import { OutputStyleAccountResourceError } from './output-style-discovery.service';
import { OutputStyleSessionActivationService } from './output-style-session-activation.service';

const SELECTED_KEY = OUTPUT_STYLE_SELECTED_NAME_DEF.key;
const LOCALHOST = 'http://127.0.0.1:51830';

function entry(patch: Partial<OutputStyleEntry> = {}): OutputStyleEntry {
  return {
    name: 'Terse',
    tier: 'user',
    description: 'Short answers.',
    keepCodingInstructions: false,
    editable: true,
    deletable: true,
    body: 'Answer tersely.',
    ...patch,
  };
}

interface Harness {
  service: OutputStyleSessionActivationService;
  discover: jest.Mock;
  warn: jest.Mock;
  /** Publish a new active entry (`null` = none published), as a configure does. */
  setActive: (env: AuthEnv | null) => void;
}

function makeService(options: {
  selected?: unknown;
  selectionThrows?: boolean;
  styles?: readonly OutputStyleEntry[];
  discoveryThrows?: boolean;
  baseUrl?: string;
  /** Build the service with no active auth view registered at all. */
  noView?: boolean;
  scopeResolver?: Pick<WorkspaceScopeResolver, 'read' | 'readForPath'>;
}): Harness {
  const warn = jest.fn();
  const logger = { warn, info: jest.fn(), debug: jest.fn(), error: jest.fn() };

  const discover = jest.fn(async () => {
    if (options.discoveryThrows) throw new Error('scan exploded');
    return { styles: options.styles ?? [], invalid: [], active: null };
  });

  const settingsStore = {
    readGlobal: jest.fn(() => {
      if (options.selectionThrows) throw new Error('store exploded');
      return options.selected;
    }),
  };

  let active: AuthEnv | null =
    options.baseUrl === undefined
      ? null
      : { ANTHROPIC_BASE_URL: options.baseUrl };
  const activeAuthView: ActiveAuthEnvView | undefined = options.noView
    ? undefined
    : { get: () => active, active: () => active, revision: () => 0 };

  const service = new OutputStyleSessionActivationService(
    logger as never,
    { discover } as never,
    new OutputStyleActivationResolver(),
    settingsStore as never,
    options.scopeResolver as WorkspaceScopeResolver | undefined,
    activeAuthView,
  );

  return {
    service,
    discover,
    warn,
    setActive: (env) => {
      active = env;
    },
  };
}

describe('OutputStyleSessionActivationService.resolveSessionFields', () => {
  const named: ClaudeAccountNamedResolvedResourceContext = {
    kind: 'named',
    route: {
      kind: 'named',
      provider: 'claude',
      profileId: 'test-profile',
      canonicalConfigDir: '/named',
      routeFingerprint: 'a'.repeat(64),
      routeRevision: 0,
      authEpoch: 0,
      runId: 'test-run',
    } as ClaudeAccountNamedRoute,
    accountDataDir: '/metadata',
    filesystemIdentity: { volumeId: 'volume', fileId: 'file' },
  };

  it.each(['default', '  default  ', '', '  '])(
    'treats explicit %j as no style even when a style is stored',
    async (selectedStyleName) => {
      const { service, discover } = makeService({ selected: 'Terse' });
      await expect(service.resolveSessionFields({
        selectedStyleName, injectIntoSystemPrompt: true,
      }, named)).resolves.toEqual({});
      expect(discover).not.toHaveBeenCalled();
    },
  );

  it('trims the explicit name and resolves it within the named account', async () => {
    const { service, discover } = makeService({ styles: [entry()] });
    await expect(service.resolveSessionFields({
      selectedStyleName: '  Terse  ', injectIntoSystemPrompt: true,
    }, named)).resolves.toEqual({ outputStyleBody: 'Answer tersely.' });
    expect(discover).toHaveBeenCalledWith(expect.objectContaining({ activeName: 'Terse' }), named);
  });

  it('marks a missing named-account style unavailable', async () => {
    const { service } = makeService({ selected: 'Terse' });
    await expect(service.resolveSessionFields({ injectIntoSystemPrompt: true }, named))
      .resolves.toEqual({ outputStyleUnavailable: true });
  });

  it('surfaces a named-account discovery failure', async () => {
    const { service } = makeService({ selected: 'Terse', discoveryThrows: true });
    await expect(service.resolveSessionFields({ injectIntoSystemPrompt: true }, named))
      .rejects.toThrow(OutputStyleAccountResourceError);
  });

  it.each(['Explanatory', 'Learning', 'Proactive'])(
    'injects the %s builtin guidance via the prompt only',
    async (name) => {
      const { service } = makeService({ styles: [entry({ name, tier: 'builtin', body: undefined })] });
      await expect(service.resolveSessionFields({
        selectedStyleName: name, injectIntoSystemPrompt: true,
      })).resolves.toEqual({ outputStyleBody: `Follow the ${name} output style. Short answers.` });
    },
  );

  it('returns the winning file body with no flag for a custom prompt', async () => {
    const { service } = makeService({
      selected: 'Terse',
      styles: [
        entry({ shadowed: true }),
        entry({ tier: 'project', body: 'Use the project style.' }),
      ],
    });
    await expect(service.resolveSessionFields({
      workspaceRoot: '/repo',
      injectIntoSystemPrompt: true,
    })).resolves.toEqual({ outputStyleBody: 'Use the project style.' });
  });

  describe('no style', () => {
    it('returns no fields when nothing is selected', async () => {
      const { service, discover } = makeService({ selected: '' });

      await expect(
        service.resolveSessionFields({ workspaceRoot: '/repo' }),
      ).resolves.toEqual({});
      // Not even a directory scan — nothing to resolve.
      expect(discover).not.toHaveBeenCalled();
    });

    it('treats the literal "default" as no selection (Req 2.4 / G4b)', async () => {
      const { service, discover } = makeService({ selected: 'default' });

      await expect(
        service.resolveSessionFields({ workspaceRoot: '/repo' }),
      ).resolves.toEqual({});
      expect(discover).not.toHaveBeenCalled();
    });

    it('returns no fields when the selection no longer resolves (E5)', async () => {
      const { service } = makeService({
        selected: 'Gone',
        styles: [entry({ name: 'Terse' })],
      });

      await expect(
        service.resolveSessionFields({ workspaceRoot: '/repo' }),
      ).resolves.toEqual({});
    });

    it('ignores a shadowed entry — the SDK would use the higher tier', async () => {
      const { service } = makeService({
        selected: 'Terse',
        styles: [entry({ tier: 'user', shadowed: true })],
      });

      await expect(
        service.resolveSessionFields({ workspaceRoot: '/repo' }),
      ).resolves.toEqual({});
    });
  });

  describe('flag path (the primary mechanism)', () => {
    it('sets only outputStyleName for a project-tier style', async () => {
      const { service } = makeService({
        selected: 'Terse',
        styles: [entry({ tier: 'project' })],
        baseUrl: LOCALHOST,
      });

      const fields = await service.resolveSessionFields({
        workspaceRoot: '/repo',
      });

      expect(fields).toEqual({ outputStyleName: 'Terse' });
      expect('outputStyleBody' in fields).toBe(false);
    });

    it('sets only outputStyleName for a user-tier style on a remote provider', async () => {
      const { service } = makeService({
        selected: 'Terse',
        styles: [entry({ tier: 'user' })],
        baseUrl: 'https://api.anthropic.com',
      });

      const fields = await service.resolveSessionFields({
        workspaceRoot: '/repo',
      });

      expect(fields).toEqual({ outputStyleName: 'Terse' });
    });

    it('treats an absent base URL as not-localhost', async () => {
      const { service } = makeService({
        selected: 'Terse',
        styles: [entry({ tier: 'user' })],
      });

      await expect(
        service.resolveSessionFields({ workspaceRoot: '/repo' }),
      ).resolves.toEqual({
        outputStyleName: 'Terse',
      });
    });

    it('sets outputStyleName for a built-in, which carries no body', async () => {
      const { service } = makeService({
        selected: 'Explanatory',
        styles: [
          entry({
            name: 'Explanatory',
            tier: 'builtin',
            body: undefined,
            editable: false,
            deletable: false,
          }),
        ],
        baseUrl: LOCALHOST,
      });

      await expect(
        service.resolveSessionFields({ workspaceRoot: '/repo' }),
      ).resolves.toEqual({
        outputStyleName: 'Explanatory',
      });
    });
  });

  describe('inject path (the narrow fallback)', () => {
    it('sets only outputStyleBody for a user-tier style on a localhost provider', async () => {
      const { service } = makeService({
        selected: 'Terse',
        styles: [entry({ tier: 'user', body: 'Answer tersely.' })],
        baseUrl: LOCALHOST,
      });

      const fields = await service.resolveSessionFields({
        workspaceRoot: '/repo',
      });

      expect(fields).toEqual({ outputStyleBody: 'Answer tersely.' });
      // R3: the two paths are complements of one boolean and must stay
      // physically disjoint all the way to the SDK.
      expect('outputStyleName' in fields).toBe(false);
    });

    it('follows an active provider switch published after construction', async () => {
      const { service, setActive } = makeService({
        selected: 'Terse',
        styles: [entry({ tier: 'user', body: 'Answer tersely.' })],
        baseUrl: 'https://api.anthropic.com',
      });
      await expect(
        service.resolveSessionFields({ workspaceRoot: '/repo' }),
      ).resolves.toEqual({ outputStyleName: 'Terse' });

      setActive({ ANTHROPIC_BASE_URL: LOCALHOST });

      await expect(
        service.resolveSessionFields({ workspaceRoot: '/repo' }),
      ).resolves.toEqual({ outputStyleBody: 'Answer tersely.' });
    });

    it('decides a missing active entry exactly like no auth view', async () => {
      const styles = [entry({ tier: 'user', body: 'Answer tersely.' })];
      const missing = makeService({ selected: 'Terse', styles });
      missing.setActive(null);
      const noView = makeService({ selected: 'Terse', styles, noView: true });

      const options = { workspaceRoot: '/repo' };
      expect(await missing.service.resolveSessionFields(options)).toEqual(
        await noView.service.resolveSessionFields(options),
      );
    });

    it('also matches a literal "localhost" base URL', async () => {
      const { service } = makeService({
        selected: 'Terse',
        styles: [entry({ tier: 'user' })],
        baseUrl: 'http://localhost:4000/v1',
      });

      const fields = await service.resolveSessionFields({
        workspaceRoot: '/repo',
      });

      expect(fields).toEqual({ outputStyleBody: 'Answer tersely.' });
    });

    it('returns no fields when the body would be empty', async () => {
      const { service } = makeService({
        selected: 'Terse',
        styles: [entry({ tier: 'user', body: '   ' })],
        baseUrl: LOCALHOST,
      });

      await expect(
        service.resolveSessionFields({ workspaceRoot: '/repo' }),
      ).resolves.toEqual({});
    });
  });

  describe('never fatal', () => {
    it('degrades to no style when discovery throws', async () => {
      const { service, warn } = makeService({
        selected: 'Terse',
        discoveryThrows: true,
      });

      await expect(
        service.resolveSessionFields({ workspaceRoot: '/repo' }),
      ).resolves.toEqual({});
      expect(warn).toHaveBeenCalled();
    });

    it('degrades to no style when the settings store throws', async () => {
      const { service, warn } = makeService({ selectionThrows: true });

      await expect(
        service.resolveSessionFields({ workspaceRoot: '/repo' }),
      ).resolves.toEqual({});
      expect(warn).toHaveBeenCalled();
    });

    it('degrades to no style when the stored value is not a string', async () => {
      const { service } = makeService({ selected: 42 });

      await expect(
        service.resolveSessionFields({ workspaceRoot: '/repo' }),
      ).resolves.toEqual({});
    });
  });

  describe('never cached (Req 5.6)', () => {
    it('re-reads the selection and re-scans on every call', async () => {
      const { service, discover } = makeService({
        selected: 'Terse',
        styles: [entry({ tier: 'project' })],
      });

      await service.resolveSessionFields({ workspaceRoot: '/repo' });
      await service.resolveSessionFields({ workspaceRoot: '/repo' });

      expect(discover).toHaveBeenCalledTimes(2);
    });

    it('scopes discovery to the workspace it was given', async () => {
      const { service, discover } = makeService({
        selected: 'Terse',
        styles: [entry({ tier: 'project' })],
      });

      await service.resolveSessionFields({ workspaceRoot: '/other-repo' });

      expect(discover).toHaveBeenCalledWith({
        workspaceRoot: '/other-repo',
        activeName: 'Terse',
      });
    });

    it('discovers the target workspace selection while another workspace is active', async () => {
      const workspaceRoot = '/target-repo';
      const scopeResolver = {
        read: jest.fn().mockReturnValue('Active style'),
        readForPath: jest.fn().mockReturnValue('Terse'),
      };
      const { service, discover } = makeService({
        scopeResolver,
        styles: [entry({ tier: 'project' })],
      });

      await expect(service.resolveSessionFields({
        workspaceRoot,
        selectionWorkspacePath: workspaceRoot,
      })).resolves.toEqual({ outputStyleName: 'Terse' });
      expect(scopeResolver.readForPath).toHaveBeenCalledWith(SELECTED_KEY, workspaceRoot);
      expect(scopeResolver.read).not.toHaveBeenCalled();
      expect(discover).toHaveBeenCalledWith({ workspaceRoot, activeName: 'Terse' });
    });
  });

  describe('callers that state their own settingSources (the spawn path)', () => {
    it('takes the flag path for a user-tier style even on a local proxy', async () => {
      const { service } = makeService({
        selected: 'Terse',
        styles: [entry({ tier: 'user' })],
        baseUrl: LOCALHOST,
      });

      const fields = await service.resolveSessionFields({
        workspaceRoot: '/repo',
        userSettingSourceIncluded: true,
      });

      // Derived from the base URL this is the inject branch. Injecting for a
      // caller that keeps the 'user' source would append the body ON TOP of
      // the file the SDK already reads — the style applied twice (R3).
      expect(fields).toEqual({ outputStyleName: 'Terse' });
      expect('outputStyleBody' in fields).toBe(false);
    });

    it('honours an explicit false even on a remote provider', async () => {
      const { service } = makeService({
        selected: 'Terse',
        styles: [entry({ tier: 'user' })],
        baseUrl: 'https://api.anthropic.com',
      });

      await expect(
        service.resolveSessionFields({ userSettingSourceIncluded: false }),
      ).resolves.toEqual({ outputStyleBody: 'Answer tersely.' });
    });
  });

  describe('derivation when the caller stays silent (the chat path)', () => {
    it('derives from the injected auth snapshot', async () => {
      const { service } = makeService({
        selected: 'Terse',
        styles: [entry({ tier: 'user' })],
        baseUrl: LOCALHOST,
      });

      await expect(service.resolveSessionFields()).resolves.toEqual({
        outputStyleBody: 'Answer tersely.',
      });
    });
  });
});
