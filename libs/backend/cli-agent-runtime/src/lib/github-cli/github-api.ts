import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type {
  GithubCommands,
  CommandOptions,
  GithubAccount,
} from './github-readiness';
import type {
  GithubApiPort,
  GhApiResult,
  GhCreateInput,
  GhCreateOutcome,
  GhRepository,
  OwnerChoiceGrant,
  OwnerWindowId,
} from './github-ports';

const owner = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,38}$/);
const name = z
  .string()
  .regex(/^[A-Za-z0-9._][A-Za-z0-9._-]{0,99}$/)
  .refine((value) => value !== '.' && value !== '..');
const id = z
  .string()
  .min(1)
  .max(1024)
  .regex(/^[a-zA-Z0-9_+/=-]+$/);
const timestamp = z.string().datetime({ offset: true }).nullable();
const actor = z.object({ login: owner, node_id: id });
const membership = z.object({
  state: z.enum(['active', 'pending']),
  organization: actor,
});
const visibility = z.enum(['private', 'public', 'internal']);
const graphVisibility = z
  .enum(['PRIVATE', 'PUBLIC', 'INTERNAL'])
  .transform((v) => visibility.parse(v.toLowerCase()));
const repo = z
  .object({
    node_id: id,
    name,
    owner: actor,
    html_url: z.string(),
    visibility: visibility.optional(),
    private: z.boolean(),
    permissions: z.object({ push: z.boolean() }).optional(),
    pushed_at: timestamp.optional(),
    size: z.number().nonnegative().optional(),
  })
  .refine((r) => canonical(r.html_url, r.owner.login, r.name))
  .transform((r): GhRepository => ({
    nodeId: r.node_id,
    name: r.name,
    owner: r.owner.login,
    ownerId: r.owner.node_id,
    url: r.html_url,
    visibility: r.visibility ?? (r.private ? 'private' : 'public'),
    canPush: r.permissions?.push === true,
    pushedAt: r.pushed_at ?? null,
    empty: r.size === 0 && r.pushed_at === null,
  }));

function canonical(url: string, login: string, repository: string) {
  return url === 'https://github.com/' + login + '/' + repository;
}

const CREATE = `mutation Create($input: CreateRepositoryInput!) {
  createRepository(input: $input) {
    clientMutationId
    repository {
      id name nameWithOwner visibility url
      owner { id login __typename ... on User { isViewer } }
    }
  }
}`;
const BY_ID = `query RepositoryById($id: ID!) {
  node(id: $id) { ... on Repository { id name nameWithOwner url visibility isEmpty pushedAt viewerPermission owner { id login } } }
}`;
const graphArgs = [
  'api',
  'graphql',
  '--hostname',
  'github.com',
  '--include',
  '--method',
  'POST',
  '--input',
  '-',
];
const graphRepo = z
  .object({
    id,
    name,
    nameWithOwner: z.string(),
    url: z.string(),
    visibility: graphVisibility,
    owner: z.object({ id, login: owner }),
    isEmpty: z.boolean(),
    pushedAt: timestamp,
    viewerPermission: z
      .enum(['ADMIN', 'MAINTAIN', 'WRITE', 'TRIAGE', 'READ'])
      .nullable(),
  })
  .refine(
    (r) =>
      canonical(r.url, r.owner.login, r.name) &&
      r.nameWithOwner === r.owner.login + '/' + r.name,
  );

type Reply = {
  status: number;
  body: unknown;
  next: boolean;
  code: number | null;
};
function included(stdout: string, code: number | null): Reply | null {
  const split = /\r?\n\r?\n/.exec(stdout);
  if (!split) return null;
  const headers = stdout.slice(0, split.index).split(/\r?\n/);
  const status = /^HTTP\/\d+(?:\.\d+)?\s+(\d{3})(?:\s|$)/i.exec(headers[0]);
  if (!status) return null;
  let body: unknown;
  try {
    body = JSON.parse(stdout.slice(split.index + split[0].length));
  } catch {
    body = undefined;
  }
  const next = headers.some(
    (line) => /^link:/i.test(line) && /<[^>]+>\s*;\s*rel="next"/i.test(line),
  );
  return { status: Number(status[1]), body, next, code };
}

type Page<T> = { items: T; next: boolean };
const ok = <T>(value: T): GhApiResult<T> => ({ kind: 'ok', value });
type CreateEvidence = Extract<GhCreateOutcome, { kind: 'unconfirmed' }>;
const graphEnvelope = z.object({
  data: z
    .object({ createRepository: z.unknown().optional() })
    .nullable()
    .optional(),
  errors: z.array(z.unknown()).optional(),
});
const partialFields = z.object({
  clientMutationId: z.unknown().optional(),
  repository: z.unknown().optional(),
});
const candidateFields = z.object({
  id: z.unknown().optional(),
  name: z.unknown().optional(),
  nameWithOwner: z.unknown().optional(),
  visibility: z.unknown().optional(),
  url: z.unknown().optional(),
  owner: z
    .object({
      id: z.unknown().optional(),
      login: z.unknown().optional(),
      __typename: z.unknown().optional(),
      isViewer: z.unknown().optional(),
    })
    .nullish(),
});
function differs(value: unknown, expected: string, fold = false) {
  if (value === undefined || value === null) return false;
  return (
    typeof value !== 'string' ||
    (fold ? value.toLowerCase() !== expected.toLowerCase() : value !== expected)
  );
}

function rejected(
  status: number,
  errors: unknown[],
): GhCreateOutcome | undefined {
  if (status === 401) return { kind: 'refused', code: 'signed-out' };
  if (status === 429) return { kind: 'refused', code: 'rate-limited' };
  if (errors.length !== 1) return undefined;
  const error = z
    .object({ type: z.string().optional(), message: z.string() })
    .safeParse(errors[0]);
  if (!error.success) return undefined;
  const { type, message } = error.data;
  if (type === 'RATE_LIMITED') return { kind: 'refused', code: 'rate-limited' };
  if (type === 'FORBIDDEN')
    return {
      kind: 'refused',
      code: /visibility|public repositor/i.test(message)
        ? 'visibility-forbidden'
        : 'owner-denied',
    };
  if (
    /name already exists on this account|name has already been taken/i.test(
      message,
    )
  )
    return { kind: 'refused', code: 'name-taken' };
  if (
    type === 'UNPROCESSABLE' &&
    /invalid repository name|name is invalid/i.test(message)
  )
    return { kind: 'refused', code: 'invalid-name' };
  return undefined;
}

type Mutation = {
  outcome: GhCreateOutcome;
  candidate?: Extract<GhCreateOutcome, { kind: 'created' }>['repository'];
  full: boolean;
};
function mutation(reply: Reply | null, input: GhCreateInput): Mutation {
  const evidence: CreateEvidence = {
    kind: 'unconfirmed',
    contradiction: false,
  };
  const unknown = { outcome: evidence, full: false };
  if (!reply) return unknown;
  const parsed = graphEnvelope.safeParse(reply.body);
  if (!parsed.success) return unknown;
  const payload = parsed.data.data?.createRepository;
  if (payload == null)
    return {
      outcome: rejected(reply.status, parsed.data.errors ?? []) ?? evidence,
      full: false,
    };
  const item = partialFields.safeParse(payload);
  if (!item.success) return unknown;
  evidence.contradiction = differs(item.data.clientMutationId, input.requestId);
  const data = candidateFields.safeParse(item.data.repository);
  if (!data.success) return unknown;
  const r = data.data;
  const actualOwner = r.owner;
  const personal = input.ownerKind === 'user';
  const kind = personal ? 'User' : 'Organization';
  const expectedName = input.owner + '/' + input.name;
  const ownerMatches =
    actualOwner?.id === input.ownerId &&
    actualOwner?.__typename === kind &&
    typeof actualOwner.login === 'string' &&
    actualOwner.login.toLowerCase() === input.owner.toLowerCase();
  evidence.contradiction ||=
    differs(actualOwner?.id, input.ownerId) ||
    differs(actualOwner?.login, input.owner, true) ||
    differs(actualOwner?.__typename, kind) ||
    differs(r.name, input.name, true) ||
    differs(r.nameWithOwner, expectedName, true) ||
    differs(r.visibility, input.visibility.toUpperCase()) ||
    (personal && actualOwner?.isViewer === false);
  const repositoryId = id.safeParse(r.id);
  if (repositoryId.success) evidence.repositoryId = repositoryId.data;
  if (personal && ownerMatches && actualOwner?.isViewer === true)
    evidence.verifiedActorId = input.actorId;
  const observed = z
    .object({ owner, name, url: z.string(), visibility: graphVisibility })
    .safeParse({
      owner: actualOwner?.login,
      name: r.name,
      url: r.url,
      visibility: r.visibility,
    });
  if (
    observed.success &&
    canonical(observed.data.url, observed.data.owner, observed.data.name)
  )
    evidence.observed = observed.data;
  else if (r.url != null) evidence.contradiction = true;
  const candidate =
    evidence.observed && evidence.repositoryId && ownerMatches
      ? {
          ...evidence.observed,
          nodeId: evidence.repositoryId,
          ownerId: input.ownerId,
        }
      : undefined;
  const full =
    !!candidate &&
    !evidence.contradiction &&
    !parsed.data.errors?.length &&
    reply.code === 0 &&
    reply.status === 200 &&
    item.data.clientMutationId === input.requestId &&
    typeof r.nameWithOwner === 'string' &&
    (!personal || !!evidence.verifiedActorId);
  return { outcome: evidence, candidate, full };
}

export class GithubApi implements GithubApiPort {
  private readonly grants = new Map<string, OwnerChoiceGrant>();
  private readonly ownerReads = new Map<OwnerWindowId, symbol>();
  constructor(
    private readonly commands: Pick<GithubCommands, 'run'>,
    private readonly account: GithubAccount,
    private readonly randomId: () => string = randomUUID,
  ) {}

  private async page<T>(
    args: readonly string[],
    options: CommandOptions,
    parse: (body: unknown) => GhApiResult<T>,
  ): Promise<GhApiResult<Page<T>>> {
    const generation = this.account.generation;
    const result = await this.commands.run(
      'gh',
      args,
      options,
      (out, _err, code): GhApiResult<Page<T>> => {
        const reply = included(out, code);
        if (!reply) return { kind: code === 0 ? 'unreadable' : 'network' };
        if (reply.status !== 200) return { kind: 'http', status: reply.status };
        if (code !== 0) return { kind: 'unreadable' };
        const items = parse(reply.body);
        return items.kind === 'ok'
          ? ok({ items: items.value, next: reply.next })
          : items;
      },
    );
    if (result.kind === 'stop-failed') return { kind: 'stop-failed' };
    if (options.signal.aborted || this.account.generation !== generation)
      return { kind: 'cancelled' };
    if (result.kind === 'ok') return result.value;
    if (result.kind === 'cancelled' || result.kind === 'timeout')
      return { kind: result.kind };
    return { kind: 'unreadable' };
  }

  private get<T>(endpoint: string, signal: AbortSignal, schema: z.ZodType<T>) {
    return this.page(
      ['api', '--hostname', 'github.com', '--include', endpoint],
      { signal },
      (body) => {
        const parsed = schema.safeParse(body);
        return parsed.success ? ok(parsed.data) : { kind: 'unreadable' };
      },
    );
  }

  async identity(signal: AbortSignal) {
    const result = await this.get('user', signal, actor);
    return result.kind === 'ok'
      ? ok({
          login: result.value.items.login,
          nodeId: result.value.items.node_id,
        })
      : result;
  }

  private async verified(signal: AbortSignal) {
    const generation = this.account.generation;
    const result = await this.identity(signal);
    if (result.kind === 'stop-failed') return result;
    if (generation !== this.account.generation || signal.aborted)
      return { kind: 'cancelled' } as const;
    if (result.kind !== 'ok') {
      this.account.observe(null);
      return result;
    }
    this.account.observe(result.value);
    return this.account.generation === generation
      ? result
      : ({ kind: 'cancelled' } as const);
  }

  async repositories(signal: AbortSignal, page = 1) {
    if (!Number.isSafeInteger(page) || page < 1)
      return { kind: 'unreadable' } as const;
    const generation = this.account.generation;
    const me = await this.verified(signal);
    if (me.kind !== 'ok') return me;
    const result = await this.get(
      'user/repos?sort=pushed&per_page=50&page=' +
        page +
        '&affiliation=owner,collaborator,organization_member',
      signal,
      z.array(z.unknown()),
    );
    if (result.kind !== 'ok') return result;
    if (this.account.generation !== generation)
      return { kind: 'cancelled' } as const;
    const repositories: GhRepository[] = [];
    for (const rawItem of result.value.items) {
      const parsed = repo.safeParse(rawItem);
      if (parsed.success) repositories.push(parsed.data);
    }
    return ok({
      repositories,
      page,
      nextPage: result.value.next ? page + 1 : null,
      login: me.value.login,
      accountGeneration: generation,
    });
  }

  async repository(
    ref: { owner: string; name: string } | { nodeId: string },
    signal: AbortSignal,
  ): Promise<GhApiResult<GhRepository>> {
    if ('nodeId' in ref) {
      if (!id.safeParse(ref.nodeId).success) return { kind: 'unreadable' };
      const result = await this.page(
        graphArgs,
        {
          signal,
          stdin: JSON.stringify({
            query: BY_ID,
            variables: { id: ref.nodeId },
          }),
        },
        (body) => {
          const parsed = z
            .object({
              data: z.object({ node: graphRepo.nullable() }),
              errors: z.array(z.unknown()).optional(),
            })
            .safeParse(body);
          if (!parsed.success || parsed.data.errors?.length)
            return { kind: 'unreadable' };
          const node = parsed.data.data.node;
          if (!node) return { kind: 'http', status: 404 };
          if (node.id !== ref.nodeId) return { kind: 'unreadable' };
          return ok({
            nodeId: node.id,
            name: node.name,
            owner: node.owner.login,
            ownerId: node.owner.id,
            url: node.url,
            visibility: node.visibility,
            pushedAt: node.pushedAt,
            empty: node.isEmpty,
            canPush: ['ADMIN', 'MAINTAIN', 'WRITE'].includes(
              node.viewerPermission ?? '',
            ),
          });
        },
      );
      return result.kind === 'ok' ? ok(result.value.items) : result;
    }
    if (
      !owner.safeParse(ref.owner).success ||
      !name.safeParse(ref.name).success
    )
      return { kind: 'http', status: 400 };
    const result = await this.get(
      'repos/' + ref.owner + '/' + ref.name,
      signal,
      repo,
    );
    return result.kind === 'ok' ? ok(result.value.items) : result;
  }

  async activeMembership(org: string, signal: AbortSignal) {
    if (!owner.safeParse(org).success)
      return { kind: 'http', status: 400 } as const;
    const result = await this.get(
      'user/memberships/orgs/' + org,
      signal,
      membership,
    );
    if (result.kind !== 'ok') return result;
    const item = result.value.items;
    return ok({
      active:
        item.state === 'active' &&
        item.organization.login.toLowerCase() === org.toLowerCase(),
      ownerId: item.organization.node_id,
    });
  }

  revokeWindow(windowId: OwnerWindowId) {
    this.ownerReads.delete(windowId);
    for (const [key, choice] of this.grants)
      if (choice.ownerWindowId === windowId) this.grants.delete(key);
  }

  ownerChoice(windowId: OwnerWindowId, id: string) {
    const grant = this.grants.get(id);
    return grant?.ownerWindowId === windowId &&
      grant.accountGeneration === this.account.generation &&
      grant.actorId === this.account.actor?.nodeId
      ? { ...grant }
      : null;
  }

  async owners(windowId: OwnerWindowId, signal: AbortSignal) {
    const read = Symbol();
    this.ownerReads.set(windowId, read);
    const generation = this.account.generation;
    const me = await this.verified(signal);
    if (me.kind !== 'ok') return me;
    const choices: {
      login: string;
      nodeId: string;
      kind: 'user' | 'organization';
    }[] = [{ ...me.value, kind: 'user' }];
    let organizationsFailed = false;
    for (let page = 1; ; page++) {
      const result = await this.get(
        'user/memberships/orgs?state=active&per_page=100&page=' + page,
        signal,
        z.array(z.unknown()),
      );
      if (result.kind === 'stop-failed') return result;
      if (this.account.generation !== generation || signal.aborted)
        return { kind: 'cancelled' } as const;
      if (result.kind === 'cancelled') return result;
      if (result.kind !== 'ok') {
        organizationsFailed = true;
        break;
      }
      for (const rawItem of result.value.items) {
        const parsed = membership.safeParse(rawItem);
        if (!parsed.success) continue;
        const item = parsed.data;
        if (item.state === 'active')
          choices.push({
            login: item.organization.login,
            nodeId: item.organization.node_id,
            kind: 'organization',
          });
      }
      if (!result.value.next) break;
    }
    if (this.ownerReads.get(windowId) !== read)
      return { kind: 'cancelled' } as const;
    this.revokeWindow(windowId);
    const owners = choices.map((choice) => {
      const ownerChoiceId = this.randomId();
      this.grants.set(ownerChoiceId, {
        ownerWindowId: windowId,
        ownerChoiceId,
        ownerId: choice.nodeId,
        owner: choice.login,
        ownerKind: choice.kind,
        actorId: me.value.nodeId,
        login: me.value.login,
        accountGeneration: generation,
      });
      return { ownerChoiceId, login: choice.login, kind: choice.kind };
    });
    return ok({
      owners,
      login: me.value.login,
      accountGeneration: generation,
      organizationsFailed,
    });
  }

  async createRepository(
    input: GhCreateInput,
    beforeDispatch: AbortSignal,
  ): Promise<GhCreateOutcome> {
    const stale = () =>
      this.account.generation !== input.accountGeneration ||
      this.account.actor?.nodeId !== input.actorId ||
      this.account.actor?.login !== input.login;
    const stopped = (): GhCreateOutcome => ({
      kind: 'not-dispatched',
      reason: beforeDispatch.aborted ? 'cancelled' : 'stale',
    });
    if (beforeDispatch.aborted || stale()) return stopped();
    if (
      !name.safeParse(input.name).success ||
      /\.git$/i.test(input.name) ||
      !owner.safeParse(input.owner).success
    )
      return { kind: 'refused', code: 'invalid-name' };
    if (
      input.ownerKind === 'user' &&
      (input.ownerId !== input.actorId ||
        input.owner.toLowerCase() !== input.login.toLowerCase())
    )
      return stopped();
    const existing = await this.repository(input, beforeDispatch);
    if (existing.kind === 'stop-failed')
      return { kind: 'not-dispatched', reason: 'stop-failed' };
    if (beforeDispatch.aborted || stale()) return stopped();
    if (existing.kind === 'ok') return { kind: 'refused', code: 'name-taken' };
    if (existing.kind !== 'http' || existing.status !== 404)
      return existing.kind === 'cancelled'
        ? { kind: 'not-dispatched', reason: 'cancelled' }
        : { kind: 'not-dispatched', reason: 'api-failed', failure: existing };
    if (input.ownerKind === 'organization') {
      const org = await this.activeMembership(input.owner, beforeDispatch);
      if (org.kind === 'stop-failed')
        return { kind: 'not-dispatched', reason: 'stop-failed' };
      if (beforeDispatch.aborted || stale()) return stopped();
      if (org.kind !== 'ok')
        return org.kind === 'cancelled'
          ? { kind: 'not-dispatched', reason: 'cancelled' }
          : { kind: 'not-dispatched', reason: 'api-failed', failure: org };
      if (!org.value.active || org.value.ownerId !== input.ownerId)
        return { kind: 'not-dispatched', reason: 'stale' };
    }
    const actor = await this.verified(beforeDispatch);
    if (actor.kind === 'stop-failed')
      return { kind: 'not-dispatched', reason: 'stop-failed' };
    if (beforeDispatch.aborted)
      return { kind: 'not-dispatched', reason: 'cancelled' };
    if (actor.kind === 'cancelled')
      return stale()
        ? { kind: 'not-dispatched', reason: 'stale' }
        : { kind: 'not-dispatched', reason: 'cancelled' };
    if (actor.kind !== 'ok')
      return { kind: 'not-dispatched', reason: 'api-failed', failure: actor };
    if (stale()) return { kind: 'not-dispatched', reason: 'stale' };
    const variables = {
      input: {
        ownerId: input.ownerId,
        name: input.name,
        visibility: input.visibility.toUpperCase(),
        description: input.description,
        clientMutationId: input.requestId,
      },
    };
    const result = await this.commands.run(
      'gh',
      graphArgs,
      {
        signal: new AbortController().signal,
        beforeDispatch,
        beforeStart: () => !stale(),
        stdin: JSON.stringify({ query: CREATE, variables }),
      },
      (out, _err, code) => mutation(included(out, code), input),
    );
    if (result.kind === 'stale' || result.kind === 'cancelled')
      return { kind: 'not-dispatched', reason: result.kind };
    if (result.kind === 'not-started')
      return { kind: 'not-dispatched', reason: 'spawn-failed' };
    if (result.kind !== 'ok')
      return {
        kind: 'unconfirmed',
        contradiction: false,
        ...(result.kind === 'stop-failed' ? { stopFailed: true } : {}),
      };
    const { candidate, full, outcome } = result.value;
    if (outcome.kind !== 'unconfirmed') return outcome;
    if (input.ownerKind === 'organization' && outcome.repositoryId) {
      const after = await this.identity(new AbortController().signal);
      if (after.kind === 'stop-failed') {
        if (!stale()) this.account.observe(null);
        return { ...outcome, stopFailed: true };
      }
      if (after.kind !== 'ok') {
        if (!stale()) this.account.observe(null);
        return outcome;
      }
      if (!stale()) this.account.observe(after.value);
      if (
        stale() ||
        after.value.nodeId !== input.actorId ||
        after.value.login !== input.login
      )
        return { ...outcome, contradiction: true };
      outcome.verifiedActorId = after.value.nodeId;
    }
    return full && candidate && outcome.verifiedActorId
      ? {
          kind: 'created',
          repository: candidate,
          verifiedActorId: outcome.verifiedActorId,
        }
      : outcome;
  }
}
