import { GithubApi } from './github-api';
import { GithubAccount, GithubCommands } from './github-readiness';
import type {
  GhCreateInput,
  GhProcessPort,
  GhResolution,
  OwnedProcess,
} from './github-ports';

const signal = new AbortController().signal;
const controllerSignal = () => new AbortController().signal;
const user = { login: 'ada', node_id: 'ACTOR' };
const ready: GhResolution = {
  kind: 'ready',
  path: '/tools/gh',
  guard: {},
  version: '2.108.0',
  origin: 'ptah',
};
const input: GhCreateInput = {
  owner: 'ada',
  ownerId: 'ACTOR',
  actorId: 'ACTOR',
  login: 'ada',
  accountGeneration: 1,
  name: 'demo',
  requestId: 'req-1',
  ownerKind: 'user',
  visibility: 'private',
};
const repo = {
  id: 'REPO',
  name: 'demo',
  nameWithOwner: 'ada/demo',
  url: 'https://github.com/ada/demo',
  visibility: 'PRIVATE',
  owner: { id: 'ACTOR', login: 'ada', __typename: 'User', isViewer: true },
};
const restRepo = {
  node_id: 'REPO',
  name: 'demo',
  html_url: repo.url,
  visibility: 'internal',
  owner: user,
  private: true,
  permissions: { push: true },
  pushed_at: null,
  size: 0,
};
const mutationBody = (candidate: unknown = repo) => ({
  data: {
    createRepository: { clientMutationId: 'req-1', repository: candidate },
  },
});
type Start = Parameters<GhProcessPort['start']>[0];
type Responder = (start: Start) => {
  status?: number;
  body?: unknown;
  header?: string;
  code?: number;
  noHttp?: boolean;
};
function gate() {
  let open!: () => void;
  const wait = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { wait, open };
}
async function* bytes(value: string) {
  yield Buffer.from(value);
}
function fixture(
  respond: Responder,
  options: { holdAt?: number; delayMutation?: boolean } = {},
) {
  const acquired = gate(),
    released = gate(),
    launched = gate(),
    complete = gate();
  let leases = 0;
  const lock = {
    acquireExclusive: jest.fn(),
    acquireShared: async () => {
      if (++leases === options.holdAt) {
        acquired.open();
        await released.wait;
      }
      return { release: jest.fn() };
    },
  };
  const resolver = { resolve: async () => ready, invalidate: jest.fn() };
  const start = jest.fn((call: Start): OwnedProcess => {
    expect(call.args).toContain('--include');
    expect(call.args[call.args.indexOf('--hostname') + 1]).toBe('github.com');
    const answer = respond(call);
    const write = call.stdin?.toString().includes('mutation Create');
    if (write) launched.open();
    const response = answer.noHttp
      ? ''
      : 'HTTP/2 ' +
        (answer.status ?? 200) +
        ' OK\r\n' +
        (answer.header ? answer.header + '\r\n' : '') +
        '\r\n' +
        JSON.stringify(answer.body);
    const end = (
      write && options.delayMutation ? complete.wait : Promise.resolve()
    ).then(() => ({ kind: 'closed' as const, code: answer.code ?? 0 }));
    return {
      stdout: bytes(response),
      stderr: bytes(''),
      end,
      stop: async () => 'confirmed',
    };
  });
  const commands = new GithubCommands({
    gh: resolver,
    git: resolver,
    processes: {
      start,
      terminateAll: jest.fn(),
      retryFenced: async () => 'confirmed',
    },
    lock,
    cwd: '/tools',
  });
  const account = new GithubAccount();
  account.observe({ login: user.login, nodeId: user.node_id });
  return {
    api: new GithubApi(commands, account),
    start,
    account,
    acquired,
    released,
    launched,
    complete,
    writes: () =>
      start.mock.calls
        .map(([call]) => call)
        .filter((call) => call.stdin?.toString().includes('mutation Create')),
  };
}

function standard(call: Start) {
  if (call.args.includes('user')) return { body: user };
  if (call.args.some((arg) => arg.startsWith('repos/'))) return { status: 404 };
  return { body: mutationBody() };
}

describe('GithubApi reads', () => {
  it('distinguishes 401 and transport failure without returning process text', async () => {
    expect(
      await fixture(() => ({ status: 401, code: 1 })).api.identity(signal),
    ).toEqual({ kind: 'http', status: 401 });
    expect(
      await fixture(() => ({ noHttp: true, code: 1 })).api.identity(signal),
    ).toEqual({ kind: 'network' });
  });
  it('returns one pinned repository page including internal visibility and next page metadata', async () => {
    const f = fixture((call) =>
      call.args.includes('user')
        ? { body: user }
        : {
            body: [restRepo],
            header:
              'Link: <https://api.github.com/user/repos?page=3>; rel="next"',
          },
    );
    expect(await f.api.repositories(signal, 2)).toMatchObject({
      kind: 'ok',
      value: {
        nextPage: 3,
        login: 'ada',
        accountGeneration: 1,
        repositories: [{ visibility: 'internal', canPush: true }],
      },
    });
    expect(f.start.mock.calls[1][0].args).toContain(
      'user/repos?sort=pushed&per_page=50&page=2&affiliation=owner,collaborator,organization_member',
    );
  });
  it('rejects signed repository URLs and stale reads after A to B to A', async () => {
    expect(
      await fixture(() => ({
        body: { ...restRepo, html_url: repo.url + '?temporary=value' },
      })).api.repository(input, signal),
    ).toEqual({ kind: 'unreadable' });
    const f = fixture((call) => {
      if (call.args.includes('user')) return { body: user };
      f.account.observe({ login: 'bob', nodeId: 'B' });
      f.account.observe({ login: 'ada', nodeId: 'ACTOR' });
      return { body: [restRepo] };
    });
    expect(await f.api.repositories(signal)).toEqual({ kind: 'cancelled' });
  });
  it('follows all active membership pages and binds each opaque owner choice to its window and generation', async () => {
    const org = (i: number) => ({
      state: 'active',
      organization: { login: 'org-' + i, node_id: 'ORG-' + i },
    });
    const f = fixture((call) => {
      if (call.args.includes('user')) return { body: user };
      if (call.args.at(-1)?.endsWith('page=1'))
        return {
          body: Array.from({ length: 100 }, (_, i) => org(i)),
          header:
            'Link: <https://api.github.com/user/memberships/orgs?page=2>; rel="next"',
        };
      return { body: [org(100)] };
    });
    const result = await f.api.owners(12, signal);
    if (result.kind !== 'ok') throw Error('Expected owners');
    expect(result.value.owners).toHaveLength(102);
    const choice = result.value.owners[101];
    expect(Object.keys(choice).sort()).toEqual([
      'kind',
      'login',
      'ownerChoiceId',
    ]);
    expect(f.api.ownerChoice(12, choice.ownerChoiceId)).toMatchObject({
      owner: 'org-100',
      ownerId: 'ORG-100',
      actorId: 'ACTOR',
    });
    expect(f.api.ownerChoice(13, choice.ownerChoiceId)).toBeNull();
    f.account.transition();
    expect(f.api.ownerChoice(12, choice.ownerChoiceId)).toBeNull();
  });
  it('skips invalid repository and organization items on a page instead of failing the whole list (M3)', async () => {
    const badRepo = { ...restRepo, name: '-bad-name' };
    const goodRepo = {
      ...restRepo,
      name: 'good-repo',
      html_url: 'https://github.com/ada/good-repo',
    };
    const badOrg = {
      state: 'active',
      organization: { login: '-bad-org', node_id: 'BAD' },
    };
    const goodOrg = {
      state: 'active',
      organization: { login: 'good-org', node_id: 'GOOD' },
    };
    const f = fixture((call) => {
      if (call.args.includes('user')) return { body: user };
      if (call.args.some((arg) => arg.startsWith('user/repos')))
        return { body: [badRepo, goodRepo] };
      return { body: [badOrg, goodOrg] };
    });
    const repos = await f.api.repositories(signal, 1);
    expect(repos).toMatchObject({
      kind: 'ok',
      value: { repositories: [{ owner: 'ada', name: 'good-repo' }] },
    });
    const owners = await f.api.owners(7, signal);
    expect(owners).toMatchObject({
      kind: 'ok',
      value: {
        organizationsFailed: false,
        owners: [
          { login: 'ada', kind: 'user' },
          { login: 'good-org', kind: 'organization' },
        ],
      },
    });
  });
  it('keeps the personal choice and marks organizationsFailed on organization read failure (minor 6)', async () => {
    const f = fixture((call) =>
      call.args.includes('user') ? { body: user } : { status: 503 },
    );
    expect(await f.api.owners(5, signal)).toMatchObject({
      value: {
        owners: [{ login: 'ada', kind: 'user' }],
        organizationsFailed: true,
      },
    });
  });
  it('uses the node GraphQL query with stdin for ID recovery and maps missing nodes to 404', async () => {
    const f = fixture(() => ({ body: { data: { node: null } } }));
    expect(await f.api.repository({ nodeId: 'REPO' }, signal)).toEqual({
      kind: 'http',
      status: 404,
    });
    expect(JSON.parse(String(f.start.mock.calls[0][0].stdin))).toMatchObject({
      variables: { id: 'REPO' },
      query: expect.stringContaining('node(id: $id)'),
    });
  });
});

describe('GithubApi create dispatch', () => {
  it('cancels while the mutation lease is held with zero write starts', async () => {
    const f = fixture(standard, { holdAt: 3 });
    const cancel = new AbortController();
    const pending = f.api.createRepository(input, cancel.signal);
    await f.acquired.wait;
    cancel.abort();
    f.released.open();
    expect(await pending).toEqual({
      kind: 'not-dispatched',
      reason: 'cancelled',
    });
    expect(f.writes()).toHaveLength(0);
  });
  it('keeps response evidence when cancellation arrives after start and sends one literal mutation', async () => {
    const f = fixture(standard, { delayMutation: true });
    const cancel = new AbortController();
    const pending = f.api.createRepository(input, cancel.signal);
    await f.launched.wait;
    cancel.abort();
    expect(f.writes()[0].signal.aborted).toBe(false);
    f.complete.open();
    expect(await pending).toMatchObject({
      kind: 'created',
      repository: { nodeId: 'REPO', ownerId: 'ACTOR' },
      verifiedActorId: 'ACTOR',
    });
    expect(f.writes()).toHaveLength(1);
    const call = f.writes()[0];
    expect(call.args).toEqual([
      'api',
      'graphql',
      '--hostname',
      'github.com',
      '--include',
      '--method',
      'POST',
      '--input',
      '-',
    ]);
    const payload = JSON.parse(String(call.stdin));
    expect(payload.query.replace(/\s+/g, ' ').trim()).toBe(
      'mutation Create($input: CreateRepositoryInput!) { createRepository(input: $input) { clientMutationId repository { id name nameWithOwner visibility url owner { id login __typename ... on User { isViewer } } } } }',
    );
    expect(payload.variables.input).toEqual({
      ownerId: 'ACTOR',
      name: 'demo',
      visibility: 'PRIVATE',
      clientMutationId: 'req-1',
    });
  });
  it.each([
    ['owner ID', { ...repo, owner: { ...repo.owner, id: 'OTHER' } }],
    ['isViewer', { ...repo, owner: { ...repo.owner, isViewer: false } }],
    ['name', { ...repo, name: 'different' }],
    ['visibility', { ...repo, visibility: 'PUBLIC' }],
    ['URL', { ...repo, url: repo.url + '?temporary=value' }],
  ])('records a contradiction on mismatched %s', async (_label, candidate) => {
    const f = fixture((call) =>
      call.stdin ? { body: mutationBody(candidate) } : standard(call),
    );
    const result = await f.api.createRepository(input, signal);
    expect(result).toMatchObject({
      kind: 'unconfirmed',
      repositoryId: 'REPO',
      contradiction: true,
    });
    expect(JSON.stringify(result)).not.toContain('?temporary');
  });
  it('retains partial data and treats ambiguous errors under HTTP 200 as unconfirmed even with nonzero exit', async () => {
    const f = fixture((call) =>
      call.stdin
        ? {
            code: 1,
            body: {
              ...mutationBody({ id: 'REPO' }),
              errors: [{ message: 'uncertain' }],
            },
          }
        : standard(call),
    );
    expect(await f.api.createRepository(input, signal)).toEqual({
      kind: 'unconfirmed',
      repositoryId: 'REPO',
      contradiction: false,
    });
  });
  it('recognizes an explicit name rejection with no repository data', async () => {
    const f = fixture((call) =>
      call.stdin
        ? {
            code: 1,
            body: {
              data: { createRepository: null },
              errors: [{ message: 'Name already exists on this account' }],
            },
          }
        : standard(call),
    );
    expect(await f.api.createRepository(input, signal)).toEqual({
      kind: 'refused',
      code: 'name-taken',
    });
  });
  it('checks active organization membership at dispatch and records actor drift after the response', async () => {
    let dispatched = false;
    const org = { login: 'acme', node_id: 'ORG' };
    const f = fixture((call) => {
      if (call.args.includes('user/memberships/orgs/acme'))
        return { body: { state: 'active', organization: org } };
      if (call.stdin) {
        dispatched = true;
        return {
          body: mutationBody({
            ...repo,
            nameWithOwner: 'acme/demo',
            url: 'https://github.com/acme/demo',
            owner: { login: 'acme', id: 'ORG', __typename: 'Organization' },
          }),
        };
      }
      if (dispatched) return { body: { login: 'bob', node_id: 'OTHER' } };
      return standard(call);
    });
    expect(
      await f.api.createRepository(
        { ...input, owner: 'acme', ownerId: 'ORG', ownerKind: 'organization' },
        controllerSignal(),
      ),
    ).toMatchObject({
      kind: 'unconfirmed',
      repositoryId: 'REPO',
      contradiction: true,
    });
    expect(f.account.actor?.login).toBe('bob');
  });
  it('returns api-failed with the API failure when create preflight fails before dispatch (M2)', async () => {
    const fRepo = fixture((call) =>
      call.args.some((arg) => arg.startsWith('repos/'))
        ? { noHttp: true, code: 1 }
        : standard(call),
    );
    expect(await fRepo.api.createRepository(input, controllerSignal())).toEqual(
      {
        kind: 'not-dispatched',
        reason: 'api-failed',
        failure: { kind: 'network' },
      },
    );

    const fOrg = fixture((call) =>
      call.args.includes('user/memberships/orgs/acme')
        ? { status: 503, code: 1 }
        : standard(call),
    );
    expect(
      await fOrg.api.createRepository(
        { ...input, owner: 'acme', ownerId: 'ORG', ownerKind: 'organization' },
        controllerSignal(),
      ),
    ).toEqual({
      kind: 'not-dispatched',
      reason: 'api-failed',
      failure: { kind: 'http', status: 503 },
    });

    const fUser = fixture((call) =>
      call.args.includes('user') ? { noHttp: true, code: 1 } : standard(call),
    );
    expect(await fUser.api.createRepository(input, controllerSignal())).toEqual(
      {
        kind: 'not-dispatched',
        reason: 'api-failed',
        failure: { kind: 'network' },
      },
    );

    const fUserChanged = fixture((call) =>
      call.args.includes('user')
        ? { body: { login: 'bob', node_id: 'OTHER' } }
        : standard(call),
    );
    expect(
      await fUserChanged.api.createRepository(input, controllerSignal()),
    ).toEqual({
      kind: 'not-dispatched',
      reason: 'stale',
    });
  });
  it('preserves stop-failed across abort in page reads and createRepository (S1)', async () => {
    const stopGate = gate();
    const startedStopChild = gate();
    const lock = {
      acquireExclusive: jest.fn(),
      acquireShared: async () => ({ release: jest.fn() }),
    };
    const resolver = { resolve: async () => ready, invalidate: jest.fn() };
    const processes: GhProcessPort = {
      start: () => {
        startedStopChild.open();
        return {
          stdout: bytes(''),
          stderr: bytes(''),
          end: stopGate.wait.then(() => ({ kind: 'closed' as const, code: 1 })),
          stop: async () => {
            stopGate.open();
            return 'unconfirmed';
          },
        };
      },
      terminateAll: jest.fn(),
      retryFenced: async () => 'confirmed',
    };
    const account = new GithubAccount();
    account.observe({ login: user.login, nodeId: user.node_id });
    const api = new GithubApi(
      new GithubCommands({
        gh: resolver,
        git: resolver,
        processes,
        lock,
        cwd: '/tools',
      }),
      account,
    );

    const cancelRead = new AbortController();
    const readPending = api.identity(cancelRead.signal);
    await startedStopChild.wait;
    cancelRead.abort();
    expect(await readPending).toEqual({ kind: 'stop-failed' });
    // Preflight 1 (repository) hits stop-failed when aborted.
    const startedPreflightStop = gate();
    const preflightStopGate = gate();
    const preflightProcesses: GhProcessPort = {
      start: () => {
        startedPreflightStop.open();
        return {
          stdout: bytes(''),
          stderr: bytes(''),
          end: preflightStopGate.wait.then(() => ({
            kind: 'closed' as const,
            code: 1,
          })),
          stop: async () => {
            preflightStopGate.open();
            return 'unconfirmed';
          },
        };
      },
      terminateAll: jest.fn(),
      retryFenced: async () => 'confirmed',
    };
    const apiPreflightStop = new GithubApi(
      new GithubCommands({
        gh: resolver,
        git: resolver,
        processes: preflightProcesses,
        lock,
        cwd: '/tools',
      }),
      account,
    );
    const cancelCreate = new AbortController();
    const createPreflightPending = apiPreflightStop.createRepository(
      input,
      cancelCreate.signal,
    );
    await startedPreflightStop.wait;
    cancelCreate.abort();
    expect(await createPreflightPending).toEqual({
      kind: 'not-dispatched',
      reason: 'stop-failed',
    });

    // Mutation ok then org post-create identity read returns stop-failed -> keeps repositoryId & stopFailed: true.
    let step = 0;
    const postStopProcesses: GhProcessPort = {
      start: (call) => {
        step++;
        if (call.args.includes('user/memberships/orgs/acme')) {
          return {
            stdout: bytes(
              'HTTP/2 200 OK\r\n\r\n' +
                JSON.stringify({
                  state: 'active',
                  organization: { login: 'acme', node_id: 'ORG' },
                }),
            ),
            stderr: bytes(''),
            end: Promise.resolve({ kind: 'closed', code: 0 }),
            stop: async () => 'confirmed',
          };
        }
        if (call.stdin) {
          return {
            stdout: bytes(
              'HTTP/2 200 OK\r\n\r\n' +
                JSON.stringify(
                  mutationBody({
                    ...repo,
                    id: 'REPO_ORG',
                    nameWithOwner: 'acme/demo',
                    url: 'https://github.com/acme/demo',
                    owner: {
                      login: 'acme',
                      id: 'ORG',
                      __typename: 'Organization',
                    },
                  }),
                ),
            ),
            stderr: bytes(''),
            end: Promise.resolve({ kind: 'closed', code: 0 }),
            stop: async () => 'confirmed',
          };
        }
        if (step <= 4) {
          const isRepoCheck = call.args.some((a) => a.startsWith('repos/'));
          return {
            stdout: bytes(
              isRepoCheck
                ? 'HTTP/2 404 Not Found\r\n\r\n{}'
                : 'HTTP/2 200 OK\r\n\r\n' + JSON.stringify(user),
            ),
            stderr: bytes(''),
            end: Promise.resolve({ kind: 'closed', code: 0 }),
            stop: async () => 'confirmed',
          };
        }
        return {
          stdout: bytes(''),
          stderr: bytes(''),
          end: Promise.resolve({ kind: 'closed', code: 0 }),
          stop: async () => 'unconfirmed',
        };
      },
      terminateAll: jest.fn(),
      retryFenced: async () => 'confirmed',
    };
    const apiPostStop = new GithubApi(
      new GithubCommands({
        gh: resolver,
        git: resolver,
        processes: postStopProcesses,
        lock,
        cwd: '/tools',
      }),
      account,
    );
    expect(
      await apiPostStop.createRepository(
        { ...input, owner: 'acme', ownerId: 'ORG', ownerKind: 'organization' },
        controllerSignal(),
      ),
    ).toMatchObject({
      kind: 'unconfirmed',
      repositoryId: 'REPO_ORG',
      stopFailed: true,
    });
  });
});
