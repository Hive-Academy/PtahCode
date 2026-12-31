import { once } from 'node:events';
import type { MessageBoxOptions } from 'electron';
import { z } from 'zod';
import type { createStoredLoopbackCatalog } from '@ptah-extension/auth-providers';
import { currentRpcSource } from '@ptah-extension/rpc-handlers';
import type { ISettingsStore } from '@ptah-extension/settings-core';
import {
  DEFAULT_MODEL_PRICING,
  directAnthropicContextWindow,
  piDefaultOutputLimit,
  type PiSettingsChoice,
  type ProviderModelInfo,
  type PiSettingsModel,
  type PiSettingsResult,
} from '@ptah-extension/shared';
import type { createPiConnection } from './pi-connection';

const connectionId = z.string().regex(/^[a-z0-9][a-z0-9-]{0,255}$/);
const model = z.string().regex(/^[a-zA-Z0-9_.:@/-]{1,256}$/);
const tokens = z.number().int().positive();
const request = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('read') }),
  z.strictObject({ action: z.literal('models'), connectionId }),
  z.strictObject({ action: z.literal('withdraw'), connectionId }),
  z.strictObject({
    action: z.literal('save'),
    connectionId,
    model,
    contextWindow: tokens,
    outputLimit: tokens.optional(),
  }),
]);
type Connection = Pick<
  ReturnType<typeof createPiConnection>,
  | 'settingsChoice'
  | 'settingsSources'
  | 'settingsSource'
  | 'withdraw'
  | 'recover'
  | 'reportCatalogDialogFailure'
>;
const choiceKey = 'provider.ptah-pi.selection';

const catalogReasons = {
  'missing-key': 'Save the API key in connection settings, then reload models.',
  refused:
    'The server refused the saved key. Update it in connection settings and reload models.',
  unavailable:
    'Could not read the local model list. Check the server and connection address, then reload models.',
  stale: 'The connection changed. Reload its models.',
  empty:
    'The server has no usable models loaded. Load a model and reload the list. Check that the model ID has no spaces or plus signs.',
};

type ShowListDialog = (
  options: MessageBoxOptions,
) => Promise<number | 'no-window' | undefined>;

function dialogName(name: string): string {
  const plain = name.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, '').trim();
  return Array.from(plain).slice(0, 80).join('') || 'Unnamed connection';
}

async function askToList(
  show: ShowListDialog,
  origin: string,
  name: string,
  lifetime: AbortSignal,
  reportFailure: Connection['reportCatalogDialogFailure'],
) {
  const controller = new AbortController();
  const signal = AbortSignal.any([
    controller.signal,
    lifetime,
    AbortSignal.timeout(120000),
  ]);
  const start = Date.now();
  try {
    if (signal.aborted) return false;
    const answer = await Promise.race([
      once(signal, 'abort').then(() => undefined),
      show({
        type: 'question',
        buttons: ['Cancel', 'Allow'],
        defaultId: 0,
        cancelId: 0,
        noLink: true,
        signal,
        message: 'Allow Ptah to load models?',
        detail: `Ptah sends the saved key to ${origin} to read the model list. No chat text is sent.\nConnection: ${dialogName(name)}`,
      }),
    ]);
    if (answer === 'no-window') return 'no-window' as const;
    return answer === 1 && !signal.aborted && Date.now() - start < 120000;
  } catch {
    // degradation-audit: reported — reportCatalogDialogFailure warns unless consent already expired or was revoked.
    if (!signal.aborted) reportFailure();
    return false;
  } finally {
    controller.abort();
  }
}

export function createPiSettings(
  connection: () => Connection | undefined,
  store: Pick<ISettingsStore, 'writeGlobal'>,
  listStoredModels: ReturnType<typeof createStoredLoopbackCatalog>,
  show: ShowListDialog = async () => undefined,
) {
  const allowed = new WeakSet<AbortSignal>();
  const pending = new WeakMap<AbortSignal, ReturnType<typeof askToList>>();
  return async function handle(raw: unknown): Promise<PiSettingsResult> {
    const action = request.parse(raw);
    const unavailable: PiSettingsResult = {
      supported: true,
      sources: [],
      consent: false,
      status: 'unavailable',
    };
    const conn = connection();
    if (!conn)
      return { ...unavailable, reason: 'Pi settings are unavailable.' };
    const sources = conn.settingsSources();
    const { choice, exists } = conn.settingsChoice();
    const current = sources.find(
      (s) =>
        !s.reason &&
        s.connectionId === choice?.connectionId &&
        s.sourceId === choice?.sourceId,
    );
    const details = current && conn.settingsSource(current);
    const state: PiSettingsResult = {
      supported: true,
      sources: sources.map((source) => ({
        ...source,
        consent:
          (source === current ? details : conn.settingsSource(source))
            ?.consent ?? false,
      })),
      choice,
      consent: details?.consent ?? false,
      status: !choice
        ? exists
          ? 'stale'
          : 'unconfigured'
        : !details
          ? 'stale'
          : !details.present
            ? 'missing-key'
            : 'ready',
    };
    if (action.action === 'read') return state;
    if (action.action === 'save' && action.contextWindow > 2_000_000)
      return {
        ...state,
        reason: 'The context window cannot exceed 2,000,000 tokens.',
      };
    const source = sources.find((s) => s.connectionId === action.connectionId);
    if (!source)
      return {
        ...state,
        status: 'stale',
        reason: 'The stored connection is unavailable.',
      };
    if (action.action === 'withdraw') {
      if (!conn.withdraw(source.connectionId))
        return {
          ...state,
          status: 'unavailable',
          reason: 'Could not save consent withdrawal.',
        };
      return handle({ action: 'read' });
    }
    if (source.reason)
      return { ...state, status: 'stale', reason: source.reason };
    if (!conn.recover())
      return {
        ...state,
        status: 'unavailable',
        reason: 'Could not save the Pi permissions on this disk. Try again.',
      };
    const target = conn.settingsSource(source);
    if (!target)
      return { ...state, status: 'stale', reason: 'The connection changed.' };
    const lifetime = target.catalog;
    const isCurrent = () => {
      if (connection() !== conn || !lifetime || lifetime.aborted) return false;
      const latest = conn.settingsSource(source);
      return (
        latest?.catalog === lifetime &&
        latest.revision === target.revision &&
        latest.origin === target.origin &&
        (latest.consent || allowed.has(lifetime))
      );
    };
    let models: PiSettingsModel[];
    if (source.sourceId === 'anthropic') {
      models = Object.entries(DEFAULT_MODEL_PRICING)
        .filter(([, price]) => price.provider === 'anthropic')
        .map(([id]) => ({
          id,
          contextWindow: directAnthropicContextWindow(id),
        }));
    } else {
      if (!target.present)
        return {
          ...state,
          status: 'missing-key',
          reason: catalogReasons['missing-key'],
        };
      if (!lifetime || lifetime.aborted)
        return { ...state, status: 'stale', reason: catalogReasons.stale };
      if (!isCurrent()) {
        let answer = pending.get(lifetime);
        if (!answer) {
          // The question is a dialog on this computer. A paired device cannot answer it.
          if (currentRpcSource().kind === 'remote')
            return {
              ...state,
              reason:
                'Load the models of this connection in Ptah on your computer first. Then try again here.',
            };
          answer = askToList(
            show,
            target.origin,
            source.name,
            lifetime,
            conn.reportCatalogDialogFailure,
          ).finally(() => pending.delete(lifetime));
          pending.set(lifetime, answer);
        }
        const accepted = await answer;
        const latest = connection() === conn && conn.settingsSource(source);
        if (
          !latest ||
          latest.catalog !== lifetime ||
          lifetime.aborted ||
          latest.origin !== target.origin ||
          latest.revision !== target.revision
        )
          return { ...state, status: 'stale', reason: catalogReasons.stale };
        if (accepted === 'no-window')
          return {
            ...state,
            reason: 'Bring the Ptah window to the front and try again.',
          };
        if (!accepted) return { ...state, cancelled: true };
        allowed.add(lifetime);
      }
      if (!isCurrent())
        return { ...state, status: 'stale', reason: catalogReasons.stale };
      const result = await listStoredModels(
        source.connectionId,
        target.origin,
        isCurrent,
      );
      if (!isCurrent())
        return { ...state, status: 'stale', reason: catalogReasons.stale };
      if ('failure' in result) {
        const failure = result.failure;
        return {
          ...state,
          status:
            failure === 'stale' || failure === 'missing-key'
              ? failure
              : 'unavailable',
          reason: catalogReasons[failure],
        };
      }
      if (result.skippedIds) state.skippedIds = true;
      models = result.models;
    }
    if (!models.length)
      return {
        ...state,
        status: 'unavailable',
        reason: 'The server has no usable models loaded.',
      };
    if (action.action === 'models')
      // Consent can change while the dialog and the server answer.
      return {
        ...(await handle({ action: 'read' })),
        models,
        ...(state.skippedIds ? { skippedIds: true } : {}),
      };
    const found = models.find((m) => m.id === action.model);
    if (
      !found ||
      (found.contextWindow && action.contextWindow > found.contextWindow)
    )
      return {
        ...state,
        reason: 'The model or its loaded context window changed.',
      };
    const maxOutput = piDefaultOutputLimit(action.contextWindow);
    const outputLimit = action.outputLimit ?? maxOutput;
    if (
      outputLimit < 1 ||
      outputLimit > maxOutput ||
      action.contextWindow <= outputLimit + 512
    )
      return {
        ...state,
        reason: 'The output limit must leave room for the prompt and tools.',
      };
    const saved: PiSettingsChoice = {
      connectionId: source.connectionId,
      sourceId: source.sourceId,
      model: found.id,
      contextWindow: action.contextWindow,
      outputLimit,
      promptProfile:
        source.sourceId === 'anthropic' && action.contextWindow >= 16384
          ? 'full'
          : 'small',
      toolProfile: choice?.toolProfile ?? 'coding',
    };
    await store.writeGlobal(choiceKey, saved);
    return handle({ action: 'read' });
  };
}

export async function piPickerModels(
  settings: ReturnType<typeof createPiSettings>,
): Promise<ProviderModelInfo[]> {
  const state = await settings({ action: 'read' });
  if (!state.supported || !state.choice || state.status !== 'ready') return [];
  const { model, contextWindow, outputLimit, sourceId } = state.choice;
  if (
    contextWindow > 2_000_000 ||
    outputLimit > piDefaultOutputLimit(contextWindow) ||
    contextWindow <= outputLimit + 512 ||
    (sourceId === 'anthropic' &&
      contextWindow > directAnthropicContextWindow(model))
  )
    return [];
  return [
    {
      id: model,
      name: model,
      description: '',
      contextLength: contextWindow,
      supportsToolUse: false,
      toolUseUnknown: true,
    },
  ];
}
