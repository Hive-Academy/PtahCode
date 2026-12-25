import { createHash, randomInt, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import * as fs from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import type { MessageBoxOptions } from 'electron';
import { z } from 'zod';
import {
  bindPiModel,
  PI_MODEL_SOURCES,
  piSourceOrigin,
  type PiModelBinding,
} from '@ptah-extension/auth-providers';
import {
  PROVIDER_KEY_SECRET_PREFIX,
  type ISecretStorage,
} from '@ptah-extension/platform-core';
import type {
  PiChatRuntimePort,
  PiProviderSessionOpenRequest,
} from '@ptah-extension/provider-session-contracts';
import {
  CUSTOM_PROVIDER_ENTRIES_KEY,
  type CustomProviderStore,
  type ISettingsStore,
} from '@ptah-extension/settings-core';
import {
  directAnthropicContextWindow,
  CustomProviderEntrySchema,
  UNSLOTH_PROVIDER_ENTRY,
  type PiSettingsSource,
} from '@ptah-extension/shared';
import {
  PiInferenceError,
  sendWithConsent,
  type PiGrantStore,
  type PiSendHost,
} from './pi-consent';
import { createPiChoiceCopier } from './pi-branch';
import { isPrivateMode } from './pi-files';

const selectionKey = 'provider.ptah-pi.selection';
const positive = z.number().int().positive();
const identity = {
  sourceId: z.enum(['unsloth-local', 'anthropic']),
  connectionId: z.string().regex(/^[a-z0-9][a-z0-9-]{0,255}$/),
};
type Identity = Pick<Choice, 'sourceId' | 'connectionId'>;
const validIdentity = ({ sourceId, connectionId }: Identity) =>
  (sourceId === 'anthropic') === (connectionId === 'anthropic');
const choiceSchema = z.strictObject({
  ...identity,
  model: z.string().regex(/^[a-zA-Z0-9_.:@/-]{1,256}$/),
  contextWindow: positive,
  outputLimit: positive,
  toolProfile: z.enum(['coding', 'apps', 'disabled']),
  promptProfile: z.enum(['small', 'full']),
});
type Choice = z.infer<typeof choiceSchema>;
/** Pi is in use only while a readable model choice is saved for it. */
export const isPiChoice = (value: unknown) =>
  choiceSchema.safeParse(value).success;
const grantSchema = z.strictObject({
  ...identity,
  origin: z.string().max(256),
  endpoint: z.string().max(256),
  endpointRevision: positive,
  keyRevision: positive,
  consentRevision: positive,
});
type Grant = z.infer<typeof grantSchema>;
const slotSchema = z
  .strictObject({
    ...identity,
    present: z.boolean(),
    storageRevision: z.string().optional(),
    keyRevision: positive,
  })
  .refine(validIdentity);
type Slot = z.infer<typeof slotSchema>;
const ledger = z.strictObject({
  version: z.literal(2),
  slots: z.array(slotSchema).max(1024),
  grants: z.array(grantSchema).max(1024),
});
const savedChat = z.strictObject({
  version: z.literal(1),
  owner: z.string(),
  choice: choiceSchema,
});
type Input = Parameters<PiChatRuntimePort['selection']>[0];
type Request = Pick<
  PiProviderSessionOpenRequest,
  'runId' | 'model' | 'source' | 'attach' | 'workspaceAlias'
> & { policy: { cwd: string } };
type Owner = {
  /** Aborted by main on close, navigation or loss of the initiating selection. */
  signal: AbortSignal;
  showMessageBox(
    options: MessageBoxOptions,
  ): Promise<{ response: number } | undefined>;
};
interface Ports {
  userData: string;
  settings: Pick<ISettingsStore, 'readGlobal' | 'watchGlobal'>;
  connections: Pick<CustomProviderStore, 'get'>;
  secrets: Pick<
    ISecretStorage,
    'onDidChange' | 'getValueProtection' | 'getValueRevision'
  >;
  keys: PiSendHost['keys'];
  fetch: typeof fetch;
  dialog(input: Input): Owner | undefined;
  now(): number;
  logger: { warn(message: string): void };
  onDisable(): void;
}
type Candidate = {
  choice: Choice;
  binding: PiModelBinding;
  grant: Grant;
  previous?: Choice;
};
type Live = Candidate & {
  workspaceAlias?: string;
  workspacePath: string;
  nativeSessionId?: string;
  controller: AbortController;
};

function slot(value: Identity) {
  return PI_MODEL_SOURCES[value.sourceId].slot === 'direct'
    ? 'ptah.auth.anthropicApiKey'
    : PROVIDER_KEY_SECRET_PREFIX + value.connectionId;
}
const revision = () => randomInt(1, 2 ** 48 - 1);
const hash = (value: string) =>
  createHash('sha256').update(value).digest('hex');
const ownerId = ({ runId, workspacePath, workspaceAlias }: Input) =>
  hash(JSON.stringify([runId, workspaceAlias ?? workspacePath]));
const filename = (id: string) => 'source-' + hash(id) + '.json';

// One main-process writer. No await between revalidation and atomic replacement.
function files({ userData, logger }: Ports) {
  let dir: string;
  try {
    dir = join(fs.realpathSync(userData), 'pi');
  } catch {
    logger.warn('PI_USER_DATA_UNRESOLVED');
    throw Error('Pi user data unavailable');
  }
  function check() {
    const stat = fs.lstatSync(dir);
    if (
      !stat.isDirectory() ||
      fs.realpathSync(dir) !== dir ||
      !isPrivateMode(stat.mode)
    )
      throw new Error('Unsafe Pi directory');
  }
  return {
    historyDirectory: join(dir, 'history'),
    read(name: string): unknown {
      try {
        check();
        const file = join(dir, name);
        const stat = fs.lstatSync(file);
        if (
          !stat.isFile() ||
          !isPrivateMode(stat.mode) ||
          stat.size > 1024 * 1024
        )
          throw new Error('Unsafe Pi state');
        return JSON.parse(fs.readFileSync(file, 'utf8'));
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT')
          return undefined;
        throw error;
      }
    },
    write(name: string, value: unknown) {
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      check();
      const temp = join(dir, randomUUID() + '.tmp');
      try {
        fs.writeFileSync(temp, JSON.stringify(value), {
          flag: 'wx',
          mode: 0o600,
          flush: true,
        });
        fs.renameSync(temp, join(dir, name));
      } finally {
        fs.rmSync(temp, { force: true });
      }
    },
    remove(name: string) {
      check();
      fs.rmSync(join(dir, name), { force: true });
    },
  };
}

function prompt(owner: Owner, binding: PiModelBinding, signal: AbortSignal) {
  const { record, connectionId, endpoint } = binding;
  const cost =
    record.pricing === 'metered'
      ? 'API use costs money. Anthropic charges your account.'
      : 'Local server, no provider fee.';
  return owner.showMessageBox({
    type: 'question',
    buttons: ['Cancel', 'Allow'],
    defaultId: 0,
    cancelId: 0,
    noLink: true,
    signal,
    title: 'Allow this Pi connection?',
    message: 'Allow Pi chats to use ' + record.label + '?',
    detail: [
      `Connection: ${connectionId} (stored API key ••••••••)`,
      endpoint,
      'Chat text and tool results will be sent to this address.',
      cost,
    ].join('\n'),
  });
}

export function createPiConnection(ports: Ports) {
  const disk = files(ports);
  const slots = new Map<string, Slot>();
  const approved = new Map<string, Grant>();
  const catalogs = new Map<
    string,
    {
      revision: number;
      keyRevision: number;
      origin: string;
      controller: AbortController;
    }
  >();
  function forgetCatalog(id: string) {
    catalogs.get(id)?.controller.abort();
    catalogs.delete(id);
  }
  function clearCatalogs() {
    for (const id of catalogs.keys()) forgetCatalog(id);
  }
  const proposed = new Map<string, Grant>();
  const live = new Map<string, Live>();
  const refusedChanges = new Set<string>();
  const opening = new Map<string, AbortController>();
  const asks = new Map<
    string,
    { controller: AbortController; answer: Promise<boolean | undefined> }
  >();
  let serial = 0;
  let enabled: number | undefined;
  let reason: string | undefined;
  let stopped = false;
  let failed = false;
  let revoked = false;
  let updating = false;
  const warn = () => ports.logger.warn('Pi connection state unavailable');
  function load() {
    try {
      const data = disk.read('consent.json');
      if (data === undefined) return;
      const { slots: states, grants } = ledger.parse(data);
      for (const state of states) slots.set(state.connectionId, state);
      for (const grant of grants) approved.set(grant.connectionId, grant);
      if (states.length !== slots.size || grants.length !== approved.size)
        throw new Error('Duplicate Pi connection');
    } catch {
      slots.clear();
      approved.clear();
      warn();
    }
  }

  function close(runId: string) {
    opening.get(runId)?.abort();
    opening.delete(runId);
    const chat = live.get(runId);
    live.delete(runId);
    chat?.controller.abort();
  }
  function cancel(id: string) {
    const ask = asks.get(id);
    asks.delete(id);
    proposed.delete(id);
    ask?.controller.abort();
  }
  function shutdown() {
    enabled = undefined;
    clearCatalogs();
    for (const runId of opening.keys()) close(runId);
    for (const id of asks.keys()) cancel(id);
    proposed.clear();
    for (const id of live.keys()) close(id);
    ports.onDisable();
  }
  const configured = () => isPiChoice(ports.settings.readGlobal(selectionKey));
  function generation() {
    if (stopped || failed || updating) return undefined;
    try {
      reason = undefined;
      if (configured()) {
        enabled ??= ++serial;
        return enabled;
      }
    } catch {
      reason = 'unavailable';
      warn();
    }
    if (enabled !== undefined) shutdown();
    return undefined;
  }
  function commit(next: Map<string, Grant>) {
    try {
      const state = {
        version: 2,
        slots: [...slots.values()],
        grants: [...next.values()],
      };
      disk.write('consent.json', ledger.parse(state));
      failed = false;
      revoked = false;
    } catch {
      // degradation-audit: reported — commit logs PI_CONSENT_PERSIST_FAILED before shutting down.
      failed = true;
      reason = 'consent-storage';
      ports.logger.warn('PI_CONSENT_PERSIST_FAILED');
      shutdown();
      return false;
    }
    return true;
  }
  /** Tries the failed consent write again. */
  function recover() {
    if (!failed) return true;
    // Key changes were not recorded while the file could not be written, so
    // every connection must ask again.
    approved.clear();
    for (const state of slots.values()) {
      state.keyRevision = revision();
      state.present = present(state);
      state.storageRevision = storageRevision(state);
    }
    return commit(approved);
  }
  function revoke(id: string) {
    forgetCatalog(id);
    cancel(id);
    const changed = approved.delete(id);
    revoked ||= changed;
    for (const [run, chat] of live)
      if (chat.choice.connectionId === id) close(run);
    return changed;
  }
  function withdraw(id: string) {
    const changed = revoke(id);
    return !failed && (!changed || commit(approved));
  }

  // Electron reports ordinary encrypted entries as "unknown" and absence as "missing".
  // Presence never requires a read or a decryption.
  function present(state: Identity) {
    try {
      const protection = ports.secrets.getValueProtection?.(slot(state));
      return protection !== undefined && protection !== 'missing';
    } catch {
      // degradation-audit: reported — warn() logs the secret protection lookup failure without reading the key.
      warn();
      return false;
    }
  }
  function storageRevision(state: Identity) {
    try {
      return ports.secrets.getValueRevision?.(slot(state));
    } catch {
      // degradation-audit: reported — warn() logs the failure. Without a revision a new approval is necessary.
      warn();
      return undefined;
    }
  }
  function invalidate(states: Slot[]) {
    if (!states.length || failed || stopped) return;
    updating = true;
    try {
      for (const state of states) {
        state.keyRevision = revision();
        state.present = present(state);
        state.storageRevision = storageRevision(state);
        revoke(state.connectionId);
      }
      commit(approved);
    } finally {
      updating = false;
    }
  }
  function changedSecret(event: { key: string; bulk?: boolean }) {
    const states = [...slots.values()];
    const changed = states.find((state) => slot(state) === event?.key);
    if (!changed && !event.bulk) return;
    // Prefix deletes publish one event per key after the entire deletion.
    const bulk =
      event?.bulk ||
      states.some((s) => s !== changed && s.present !== present(s));
    invalidate(bulk || !changed ? states : [changed]);
  }
  function revisionFor(choice: Identity) {
    const { sourceId, connectionId } = choice;
    let state = slots.get(connectionId);
    if (!state) {
      state = {
        sourceId,
        connectionId,
        keyRevision: revision(),
        present: present(choice),
        storageRevision: storageRevision(choice),
      };
      slots.set(connectionId, state);
    } else if (state.present !== present(state)) {
      state.present = present(state);
      state.storageRevision = storageRevision(state);
      state.keyRevision = revision();
    }
    return !failed && state.present && state.sourceId === sourceId
      ? state.keyRevision
      : undefined;
  }

  function destination(value: Identity) {
    if (!validIdentity(value)) return undefined;
    const record = PI_MODEL_SOURCES[value.sourceId];
    let apiRoot: string;
    let stored: unknown;
    if (record.selector === 'anthropic') {
      apiRoot = record.origin + record.root;
    } else if (value.connectionId === UNSLOTH_PROVIDER_ENTRY.id) {
      const { id, baseUrl } = UNSLOTH_PROVIDER_ENTRY;
      const saved = ports.settings.readGlobal<unknown>(
        `provider.${id}.baseUrl`,
      );
      const base = typeof saved === 'string' && saved.trim();
      apiRoot = (base || baseUrl).replace(/\/(v1\/?)?$/, '') + record.root;
    } else {
      const entry = ports.connections.get(value.connectionId);
      if (entry?.id !== value.connectionId || entry.lane !== 'openai')
        return undefined;
      apiRoot = entry.baseUrl;
      stored = entry;
    }
    // A recreated custom connection can reuse both its id and its URL.
    const stamp = hash(JSON.stringify([apiRoot, stored]));
    return {
      apiRoot,
      endpointRevision: 1 + Number.parseInt(stamp.slice(0, 12), 16),
    };
  }
  function valid(grant: Grant) {
    try {
      const target = destination(grant);
      const record = PI_MODEL_SOURCES[grant.sourceId];
      const state = slots.get(grant.connectionId);
      return (
        target?.endpointRevision === grant.endpointRevision &&
        new URL(target.apiRoot).origin === grant.origin &&
        grant.endpoint === grant.origin + record.root + record.route &&
        state?.sourceId === grant.sourceId &&
        state.present &&
        state.keyRevision === grant.keyRevision &&
        present(state)
      );
    } catch {
      // degradation-audit: reported — warn() logs unavailable connection state before rejecting the grant.
      warn();
      return false;
    }
  }
  function refresh() {
    for (const [id, catalog] of catalogs) {
      const target = destination({
        sourceId: 'unsloth-local',
        connectionId: id,
      });
      if (target?.endpointRevision !== catalog.revision) forgetCatalog(id);
    }
    for (const grant of [...approved.values(), ...proposed.values()])
      if (!valid(grant)) revoke(grant.connectionId);
    if (revoked && !failed) commit(approved);
  }

  function resolve(choice: Choice): Candidate | undefined {
    const { sourceId, connectionId, model, contextWindow } = choice;
    const record = PI_MODEL_SOURCES[sourceId];
    if (
      record.models === 'direct-catalog' &&
      contextWindow > directAnthropicContextWindow(model)
    )
      return undefined;
    const target = destination(choice);
    if (!target) return undefined;
    const { apiRoot, endpointRevision } = target;
    let grant = approved.get(connectionId) ?? proposed.get(connectionId);
    if (grant && !valid(grant)) {
      revoke(connectionId);
      grant = undefined;
    }
    const keyRevision = revisionFor(choice);
    if (!keyRevision) return undefined;
    const revisions = {
      keyRevision,
      endpointRevision,
      consentRevision: grant?.consentRevision ?? revision(),
    };
    const binding = bindPiModel({
      ...choice,
      ...revisions,
      protocol: record.protocol,
      auth: 'api-key',
      apiRoot,
    });
    const { endpoint } = binding;
    const expected = {
      sourceId,
      connectionId,
      origin: new URL(endpoint).origin,
      endpoint,
      ...revisions,
    };
    if (grant && !isDeepStrictEqual(grant, expected)) return undefined;
    if (!grant) {
      grant = expected;
      proposed.set(connectionId, grant);
    }
    return { choice, binding, grant };
  }
  function currentChat(runId: string) {
    if (generation() === undefined) return undefined;
    const chat = live.get(runId);
    if (!chat) return undefined;
    if (
      !valid(chat.grant) ||
      approved.get(chat.choice.connectionId) !== chat.grant
    ) {
      revoke(chat.choice.connectionId);
      return undefined;
    }
    return chat;
  }
  function nextChoice(saved: Choice, native: string): Candidate | undefined {
    const setting = choiceSchema.safeParse(
      ports.settings.readGlobal(selectionKey),
    );
    if (!setting.success || refusedChanges.has(native)) return;
    const { sourceId, connectionId, model, contextWindow, outputLimit } =
      setting.data;
    if (
      sourceId !== saved.sourceId ||
      connectionId !== saved.connectionId ||
      model === saved.model
    )
      return;
    const next = resolve({ ...saved, model, contextWindow, outputLimit });
    if (next) return { ...next, previous: saved };
    return;
  }
  function candidate(input: Input): Candidate | undefined {
    const { runId, workspacePath, nativeSessionId, model } = input;
    if (!runId || !workspacePath || generation() === undefined)
      return undefined;
    try {
      if (
        input.workspaceAlias &&
        fs.realpathSync(input.workspaceAlias) !== workspacePath
      )
        return undefined;
      const active = currentChat(runId);
      if (active) {
        if (
          active.workspacePath !== workspacePath ||
          (nativeSessionId !== undefined &&
            active.nativeSessionId !== nativeSessionId)
        )
          return undefined;
        if (nativeSessionId && !model)
          return nextChoice(active.choice, nativeSessionId) ?? active;
        return !model || active.choice.model === model ? active : undefined;
      }
      let choice: Choice;
      if (nativeSessionId !== undefined) {
        if (!nativeSessionId) return undefined;
        const saved = savedChat.parse(disk.read(filename(nativeSessionId)));
        if (saved.owner !== ownerId(input)) return undefined;
        choice = saved.choice;
        const change = nextChoice(choice, nativeSessionId);
        if (change)
          return !model || model === change.choice.model ? change : undefined;
      } else
        choice = choiceSchema.parse(ports.settings.readGlobal(selectionKey));
      if (model && choice.model !== model) return undefined;
      return resolve(choice);
    } catch {
      // degradation-audit: reported — warn() logs the failed choice lookup before returning no candidate.
      warn();
      return undefined;
    }
  }
  const selection: PiChatRuntimePort['selection'] = (input) => {
    const result = candidate(input);
    if (!result) return undefined;
    const { sourceId, connectionId, keyRevision, consentRevision, model } =
      result.binding;
    return {
      model,
      source: { sourceId, connectionId, keyRevision, consentRevision },
    };
  };
  function matches(request: Request, binding: PiModelBinding) {
    const { source } = request;
    return (
      request.model === binding.model &&
      source.sourceId === binding.sourceId &&
      source.connectionId === binding.connectionId &&
      source.keyRevision === binding.keyRevision &&
      source.consentRevision === binding.consentRevision
    );
  }
  async function confirm(
    input: Input,
    selected: Candidate,
    owner: Owner,
    signal: AbortSignal,
  ) {
    const { grant, binding } = selected;
    const id = grant.connectionId;
    const started = ports.now();
    try {
      if (signal.aborted) return false;
      const cancelled = once(signal, 'abort').then(() => undefined);
      const answer = await Promise.race([
        prompt(owner, binding, signal),
        cancelled,
      ]);
      if (!answer || signal.aborted) return undefined;
      if (
        answer.response !== 1 ||
        ports.now() - started >= 120000 ||
        candidate(input)?.grant !== grant ||
        !valid(grant)
      )
        return false;
      if (!commit(new Map(approved).set(id, grant))) return false;
      approved.set(id, grant);
      proposed.delete(id);
      return true;
    } catch {
      // degradation-audit: reported — warn() logs the consent prompt failure before denying approval.
      warn();
      return false;
    }
  }
  function savedChildConsent(workspacePath: string, runId?: string) {
    if (!workspacePath || generation() === undefined) return undefined;
    try {
      const chat = runId === undefined ? undefined : currentChat(runId);
      if (runId !== undefined && chat?.workspacePath !== workspacePath)
        return undefined;
      const choice =
        chat?.choice ??
        choiceSchema.parse(ports.settings.readGlobal(selectionKey));
      const { sourceId, connectionId, model } = choice;
      const grant = approved.get(connectionId);
      if (!grant || grant.sourceId !== sourceId || !valid(grant))
        return undefined;
      if (!chat && resolve(choice)?.grant !== grant) return undefined;
      const { keyRevision, endpointRevision, consentRevision } = grant;
      return {
        sourceId,
        connectionId,
        model,
        keyRevision,
        endpointRevision,
        consentRevision,
      };
    } catch {
      // degradation-audit: reported — warn() logs the failed child consent lookup before withholding the grant.
      warn();
      return undefined;
    }
  }

  async function authorize(
    request: Request,
    signal?: AbortSignal,
    savedOnly = false,
  ) {
    const input = {
      runId: request.runId,
      workspacePath: request.policy.cwd,
      workspaceAlias: request.workspaceAlias,
      model: request.model,
      nativeSessionId: request.attach?.nativeSessionId,
    };
    const selected = candidate(input);
    if (
      !selected ||
      !matches(request, selected.binding) ||
      signal?.aborted ||
      opening.has(input.runId)
    )
      return false;
    const attempt = new AbortController();
    opening.set(input.runId, attempt);
    const { grant, choice } = selected;
    const id = grant.connectionId;
    try {
      if (savedOnly && approved.get(id) !== grant) return false;
      const owner = ports.dialog(input);
      if (!owner || owner.signal.aborted || attempt.signal.aborted)
        return false;
      if (approved.get(id) !== grant) {
        if (savedOnly) return false;
        for (let retry = 0; retry < 2; retry++) {
          if (
            attempt.signal.aborted ||
            signal?.aborted ||
            owner.signal.aborted ||
            candidate(input)?.grant !== grant
          )
            return false;
          let ask = asks.get(id);
          const joined = !!ask;
          if (!ask) {
            const controller = new AbortController();
            const pending = AbortSignal.any([
              controller.signal,
              attempt.signal,
              owner.signal,
              AbortSignal.timeout(120000),
              ...(signal ? [signal] : []),
            ]);
            const answer = confirm(input, selected, owner, pending).finally(
              () => {
                if (asks.get(id)?.controller === controller) asks.delete(id);
                controller.abort();
              },
            );
            ask = { controller, answer };
            asks.set(id, ask);
          }
          const allowed = await ask.answer;
          if (allowed) break;
          if (!joined || allowed === false) return false;
        }
      }
      const next = candidate(input);
      if (
        attempt.signal.aborted ||
        signal?.aborted ||
        owner.signal.aborted ||
        next?.grant !== grant ||
        approved.get(id) !== grant ||
        !isDeepStrictEqual(next.choice, choice)
      )
        return false;
      if (!live.has(input.runId))
        live.set(input.runId, {
          ...selected,
          workspacePath: input.workspacePath,
          workspaceAlias: input.workspaceAlias,
          nativeSessionId: input.nativeSessionId,
          controller: new AbortController(),
        });
      return true;
    } catch {
      // degradation-audit: reported — warn() logs the authorization failure before refusing the session.
      warn();
      return false;
    } finally {
      if (opening.get(input.runId) === attempt) opening.delete(input.runId);
    }
  }
  function remember(
    runId: string,
    nativeSessionId: string,
    acceptModel?: () => void,
  ) {
    const chat = currentChat(runId);
    if (
      !chat ||
      !nativeSessionId ||
      (chat.nativeSessionId && chat.nativeSessionId !== nativeSessionId)
    )
      return false;
    try {
      const path = filename(nativeSessionId);
      const owner = ownerId({
        runId,
        workspacePath: chat.workspacePath,
        workspaceAlias: chat.workspaceAlias,
      });
      const existing = disk.read(path);
      const data = { version: 1, owner, choice: chat.choice };
      if (existing === undefined && chat.nativeSessionId) return false;
      if (existing === undefined) disk.write(path, data);
      else if (!isDeepStrictEqual(savedChat.parse(existing), data)) {
        if (
          !acceptModel ||
          !chat.previous ||
          !isDeepStrictEqual(savedChat.parse(existing), {
            ...data,
            choice: chat.previous,
          })
        )
          return false;
        acceptModel();
        disk.write(path, data);
        chat.previous = undefined;
      }
      chat.nativeSessionId = nativeSessionId;
      return true;
    } catch {
      // degradation-audit: reported — warn() logs the failed chat binding update before returning false.
      warn();
      return false;
    }
  }

  const grants: PiGrantStore = {
    current(runId, model) {
      const chat = currentChat(runId);
      if (chat?.binding.model !== model) return undefined;
      return { ...chat.grant, signal: chat.controller.signal };
    },
  };
  // Let ElectronSecretStorage publish pending changes before sendWithConsent rechecks the lease.
  async function afterChanges(read: Promise<string | undefined>) {
    const key = await read;
    await new Promise<void>((resolve) => setImmediate(resolve));
    return key;
  }
  const host: PiSendHost = {
    grants,
    keys: {
      getCredential: (slot) => afterChanges(ports.keys.getCredential(slot)),
      getProviderKey: (id) => afterChanges(ports.keys.getProviderKey(id)),
    },
    fetch: ports.fetch,
  };
  function describe(request: Request) {
    const chat = currentChat(request.runId);
    if (
      !chat ||
      request.policy.cwd !== chat.workspacePath ||
      !matches(request, chat.binding) ||
      (request.attach &&
        chat.nativeSessionId !== request.attach.nativeSessionId)
    )
      throw new PiInferenceError('no-consent');
    const { toolProfile, promptProfile } = chat.choice;
    return {
      binding: chat.binding,
      toolProfile,
      promptProfile,
      previous: chat.previous,
    };
  }
  async function send(
    request: Request,
    payload: unknown,
    onChunk: Parameters<typeof sendWithConsent>[4],
    signal: AbortSignal,
    effort?: string,
  ) {
    const { binding } = describe(request);
    const id = request.runId;
    return sendWithConsent(host, id, binding, payload, onChunk, signal, effort);
  }
  const subscriptions = [
    ports.secrets.onDidChange(changedSecret),
    ports.settings.watchGlobal(selectionKey, () => {
      refusedChanges.clear();
      for (const id of asks.keys()) cancel(id);
      proposed.clear();
      if (!configured()) clearCatalogs();
      else recover();
      generation();
    }),
    ports.settings.watchGlobal(CUSTOM_PROVIDER_ENTRIES_KEY, refresh),
    ports.settings.watchGlobal(
      `provider.${UNSLOTH_PROVIDER_ENTRY.id}.baseUrl`,
      refresh,
    ),
  ];
  load();
  invalidate(
    [...slots.values()].filter(
      (state) =>
        state.present !== present(state) ||
        (state.present &&
          (!state.storageRevision ||
            state.storageRevision !== storageRevision(state))),
    ),
  );
  refresh();
  return {
    reportCatalogDialogFailure() {
      ports.logger.warn('PI_CATALOG_DIALOG_FAILED');
    },
    settingsSources(): PiSettingsSource[] {
      const result: PiSettingsSource[] = [
        { sourceId: 'anthropic', connectionId: 'anthropic', name: 'Anthropic' },
        {
          sourceId: 'unsloth-local',
          connectionId: UNSLOTH_PROVIDER_ENTRY.id,
          name: UNSLOTH_PROVIDER_ENTRY.name,
        },
      ];
      const entries = ports.settings.readGlobal<unknown>(
        CUSTOM_PROVIDER_ENTRIES_KEY,
      );
      const seen = new Set(result.map((source) => source.connectionId));
      for (const raw of Array.isArray(entries) ? entries : []) {
        const parsed = CustomProviderEntrySchema.safeParse(raw);
        if (!parsed.success || seen.has(parsed.data.id)) continue;
        const { id, lane, name, baseUrl } = parsed.data;
        seen.add(id);
        if (lane !== 'openai') continue;
        const source: PiSettingsSource = {
          sourceId: 'unsloth-local',
          connectionId: id,
          name: name.includes('@') ? id : name,
        };
        try {
          piSourceOrigin('unsloth-local', id, baseUrl);
        } catch {
          source.reason =
            'Use a local address such as http://127.0.0.1:<port>/v1 instead of a hostname or a different path.';
        }
        result.push(source);
      }
      return result;
    },
    settingsChoice() {
      const saved = ports.settings.readGlobal<unknown>(selectionKey);
      return {
        exists: saved != null,
        choice: choiceSchema.safeParse(saved).data,
      };
    },
    recover,
    settingsSource(source: Identity) {
      const target = destination(source);
      if (!target) return undefined;
      let origin: string;
      try {
        origin = piSourceOrigin(
          source.sourceId,
          source.connectionId,
          target.apiRoot,
        );
      } catch {
        // degradation-audit: optional-capability — Only origins accepted by piSourceOrigin qualify as settings sources.
        return undefined;
      }
      const id = source.connectionId;
      const grant = approved.get(id);
      const revision = target.endpointRevision;
      const keyRevision = revisionFor(source);
      let catalog = catalogs.get(id);
      if (
        catalog &&
        (catalog.origin !== origin ||
          catalog.revision !== revision ||
          catalog.keyRevision !== keyRevision)
      ) {
        forgetCatalog(id);
        catalog = undefined;
      }
      if (
        !catalog &&
        keyRevision &&
        !stopped &&
        source.sourceId === 'unsloth-local'
      ) {
        catalog = {
          origin,
          revision,
          keyRevision,
          controller: new AbortController(),
        };
        catalogs.set(id, catalog);
      }
      return {
        origin,
        revision,
        present: present(source),
        consent: !!grant && valid(grant),
        catalog: catalog?.controller.signal,
      };
    },
    historyDirectory: disk.historyDirectory,
    copyChoice: createPiChoiceCopier({
      disk,
      filename,
      ownerId,
      savedChat,
      resolve,
    }),
    retryChange(native: string) {
      refusedChanges.delete(native);
    },
    refuseChange(native: string) {
      refusedChanges.add(native);
    },
    generation,
    selection,
    savedChildConsent,
    authorize,
    describe,
    grants,
    send,
    withdraw,
    remember,
    close,
    unsupportedReason() {
      generation();
      return reason;
    },
    forget(nativeSessionId: string) {
      try {
        disk.remove(filename(nativeSessionId));
      } catch {
        // degradation-audit: reported — warn() logs the failed removal of the saved chat binding.
        warn();
        return false;
      }
      return true;
    },
    dispose() {
      stopped = true;
      clearCatalogs();
      for (const sub of subscriptions) sub.dispose();
      if (enabled !== undefined) shutdown();
    },
  };
}
