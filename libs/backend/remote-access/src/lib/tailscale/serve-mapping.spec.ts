import { parseServeStatus } from './serve-config';
import type { OwnershipRecordV1 } from '../store/remote-access-settings-store';
import {
  ServeMapping,
  ManualMapping,
  type ManualMappingContext,
  type ApplyRequest,
} from './serve-mapping';
import {
  buildArgs,
  type TailscaleCli,
  type CliResult,
  type TailscaleCommand,
} from './tailscale-cli';

const dnsName = 'node.ts.net';
const target = 'http://127.0.0.1:47811';
const tailnetPort = 47812;
const localPort = 47811;
const argv = ['serve', '--bg', '--https=47812', target];
const record: OwnershipRecordV1 = {
  dnsName,
  target,
  tailnetPort,
  path: '/',
  cliPath: '/cli',
  addArgv: argv,
  state: 'applied',
  generation: 1,
  updatedAt: 1,
};
const ok = (stdout = ''): CliResult => ({ stdout, stderr: '', exitCode: 0 });
const timeout: CliResult = {
  exitCode: null,
  stdout: '',
  stderr: '',
  failure: 'timeout',
};
const free = ok('{}');
function web(port = tailnetPort, Proxy = target, extra = {}) {
  return ok(
    JSON.stringify({
      TCP: { [port]: { HTTPS: true } },
      Web: { [dnsName + ':' + port]: { Handlers: { '/': { Proxy } } } },
      ...extra,
    }),
  );
}
const owned = web();
const replaced = web(tailnetPort, target + '/changed');
const funnel = web(tailnetPort, target, {
  AllowFunnel: { 'node.ts.net:47812': true },
});

function setup(ownership: OwnershipRecordV1 | null, ...reads: CliResult[]) {
  const current = { ownership };
  const events: string[] = [];
  const store = {
    current,
    async update(patch: typeof current) {
      events.push(patch.ownership?.state ?? 'clear');
      current.ownership = patch.ownership;
    },
  };
  const observed = jest.fn();
  const mapping = new ServeMapping(store, { now: () => 10 }, observed);
  const request: ApplyRequest = {
    localPort,
    tailnetPort,
    generation: 2,
    isCurrent: () => true,
    listenerInstanceId: 'bound',
    snapshot: {
      version: '1.52',
      state: 'ready',
      entries: [],
      dnsName,
      consentUrl: null,
    },
  };
  const responses = { add: async () => ok(), off: ok(), version: ok('1.52') };
  const cli: TailscaleCli = {
    path: '/cli',
    async run(command: TailscaleCommand) {
      events.push(command.kind);
      switch (command.kind) {
        case 'serve-status': {
          const read = reads.shift();
          if (!read) throw Error('unexpected read');
          return read;
        }
        case 'version':
          return responses.version;
        case 'serve-add':
          expect(buildArgs(command)).toEqual(argv);
          return responses.add();
        case 'serve-off':
          expect(buildArgs(command)).toEqual([...argv, 'off']);
          return responses.off;
        default:
          throw Error('unexpected command');
      }
    },
  };
  const context: ManualMappingContext = {
    mode: 'manual',
    manual: { host: dnsName, port: 443 },
    record: ownership,
    localPort,
    tailnetPort,
    dnsName,
    revision: 7,
  };
  const manual = new ManualMapping(() => context, observed);
  return {
    cli,
    events,
    request,
    current,
    mapping,
    manual,
    context,
    responses,
    observed,
    store,
  };
}

it('saves before add and verifies before applied, preserving unrelated ports', async () => {
  const foreign = {
    Services: { svc: { TCP: { 22: { TCPForward: 'localhost:22' } } } },
  };
  const { mapping, cli, request, current, events } = setup(
    null,
    ok(JSON.stringify(foreign)),
    web(tailnetPort, target, foreign),
  );
  expect((await mapping.apply(cli, request)).kind).toBe('owned');
  expect(events).toEqual([
    'serve-status',
    'applying',
    'serve-add',
    'serve-status',
    'applied',
  ]);
  expect(current.ownership).toEqual({
    ...record,
    generation: 2,
    updatedAt: 10,
  });
});
it('does not mutate Serve if persisting the ownership record fails', async () => {
  const { mapping, cli, request, store, events } = setup(null, free);
  jest.spyOn(store, 'update').mockRejectedValueOnce(Error('disk'));
  await expect(mapping.apply(cli, request)).rejects.toThrow('disk');
  expect(events).toEqual(['serve-status']);
});
it.each(['applying', 'applied'] as const)(
  'recovers %s by reuse when on and verified removal when off',
  async (state) => {
    const on = setup({ ...record, state }, owned);
    expect((await on.mapping.apply(on.cli, on.request)).kind).toBe('owned');
    expect(on.current.ownership?.state).toBe('applied');
    expect(on.events).not.toContain('serve-add');
    const off = setup({ ...record, state }, owned, free);
    expect((await off.mapping.remove(off.cli)).kind).toBe('removed');
    expect(off.current.ownership).toBeNull();
    expect(off.events).toEqual([
      'version',
      'serve-status',
      'serve-off',
      'serve-status',
      'clear',
    ]);
  },
);
it('runs nothing while off without a record and never executes the persisted CLI path', async () => {
  const { mapping, cli, events } = setup(null);
  expect((await mapping.remove(cli)).kind).toBe('nothing');
  expect(events).toEqual([]);
});
it('blocks Funnel and leaves unknown, conflicting and discovered manual mappings untouched', async () => {
  for (const [status, kind] of [
    [funnel, 'blocked'],
    [replaced, 'conflict'],
    [owned, 'manual'],
    [timeout, 'local-only'],
    [ok('{'), 'local-only'],
  ] as const) {
    const { mapping, cli, events, request, current } = setup(null, status);
    expect((await mapping.apply(cli, request)).kind).toBe(kind);
    expect(events).toEqual(['serve-status']);
    expect(current.ownership).toBeNull();
  }
});
it('cannot remove a changed, duplicate, Funnel, incomplete or unreadable mapping', async () => {
  const duplicate = web(tailnetPort, target, {
    Foreground: { one: JSON.parse(owned.stdout) },
  });
  for (const status of [
    replaced,
    duplicate,
    funnel,
    free,
    timeout,
    ok('{'),
    ok('{"TCP":{"47812":{"HTTPS":true}}}'),
    web(tailnetPort, target, { Foreground: { other: null } }),
  ]) {
    const { mapping, cli, events, current } = setup(record, status);
    const result = await mapping.remove(cli);
    expect(result).toMatchObject({
      kind: 'exposure-unresolved',
      removal: {
        kind: 'removal-skipped',
        reason: [replaced, duplicate, funnel, free].includes(status)
          ? 'mapping-changed'
          : 'status-unknown',
      },
    });
    expect(result).not.toHaveProperty('offCommand');
    expect(current.ownership).toBe(record);
    expect(events).toEqual(['version', 'serve-status']);
  }
});
it('reports a refused add as permission-denied, not as an unresolved exposure', async () => {
  const { mapping, request, cli, events, responses, current } = setup(
    null,
    free,
    free,
  );
  responses.add = async () => ({
    exitCode: 1,
    stdout: '',
    stderr: 'sending serve config: Access denied: serve config denied',
  });
  expect(await mapping.apply(cli, request)).toMatchObject({
    kind: 'local-only',
    cleanup: { kind: 'nothing', removal: null },
    diagnostic: { state: 'permission-denied' },
  });
  expect(current.ownership).toBeNull();
  expect(events).not.toContain('serve-off');
});
it('keeps the record when an add fails for a reason other than permission', async () => {
  const { mapping, request, cli, responses, current } = setup(
    null,
    free,
    free,
    free,
  );
  responses.add = async () => ({
    exitCode: 1,
    stdout: '',
    stderr: 'unexpected failure',
  });
  expect((await mapping.apply(cli, request)).kind).toBe('exposure-unresolved');
  expect(current.ownership?.state).toBe('applying');
});
it('keeps the record when a killed add leaves the port free, because it can still complete', async () => {
  const { mapping, request, cli, responses, current } = setup(
    null,
    free,
    free,
    free,
  );
  responses.add = async () => timeout;
  expect((await mapping.apply(cli, request)).kind).toBe('exposure-unresolved');
  expect(current.ownership?.state).toBe('applying');
});
it('keeps the record of a timed-out add when a retry is refused, so a late completion can be removed', async () => {
  const { mapping, request, cli, responses, current } = setup(
    null,
    free,
    free,
    free,
    free,
    free,
    free,
    owned,
    free,
  );
  responses.add = async () => timeout;
  expect((await mapping.apply(cli, request)).kind).toBe('exposure-unresolved');
  expect(current.ownership?.state).toBe('applying');
  responses.add = async () => ({
    exitCode: 1,
    stdout: '',
    stderr: 'sending serve config: Access denied: serve config denied',
  });
  expect(await mapping.apply(cli, request)).toMatchObject({
    kind: 'exposure-unresolved',
    diagnostic: { state: 'permission-denied' },
  });
  expect(current.ownership).toMatchObject({ state: 'applying', dnsName });
  // The first add completes late. Disable still finds a record to remove.
  expect(await mapping.remove(cli, 'bound')).toMatchObject({
    kind: 'removed',
  });
  expect(current.ownership).toBeNull();
});
it('clears an applied record when its mapping is gone and a retry is refused', async () => {
  const { mapping, request, cli, responses, current } = setup(
    record,
    free,
    free,
  );
  responses.add = async () => ({
    exitCode: 1,
    stdout: '',
    stderr: 'sending serve config: Access denied: serve config denied',
  });
  expect(await mapping.apply(cli, request)).toMatchObject({
    kind: 'local-only',
    diagnostic: { state: 'permission-denied' },
  });
  expect(current.ownership).toBeNull();
});
it('keeps the record after command failure, remaining handler or unreadable verification', async () => {
  for (const reason of ['command-failed', 'handler-remains', null]) {
    const { mapping, cli, responses, current } = setup(
      record,
      owned,
      reason ? owned : timeout,
    );
    if (reason === 'command-failed') responses.off = { ...ok(), exitCode: 1 };
    expect(await mapping.remove(cli)).toEqual({
      kind: 'exposure-unresolved',
      removal: reason ? { kind: 'removal-failed', reason } : null,
    });
    expect(current.ownership).toBe(record);
  }
});
it('rolls back a delayed add only after another exact fresh read', async () => {
  for (const fresh of [owned, replaced]) {
    const { mapping, request, cli, events, responses, current } = setup(
      null,
      free,
      owned,
      fresh,
      free,
    );
    responses.add = async () => {
      request.isCurrent = () => false;
      return ok();
    };
    expect((await mapping.apply(cli, request)).kind).toBe('stale');
    expect(events.slice(0, 5)).toEqual([
      'serve-status',
      'applying',
      'serve-add',
      'serve-status',
      'serve-status',
    ]);
    expect(events.includes('serve-off')).toBe(fresh === owned);
    expect(current.ownership === null).toBe(fresh === owned);
  }
});
it('retains consent diagnostics on timeout and skips rollback if ownership cannot be proven', async () => {
  const { mapping, request, cli, events, responses } = setup(
    null,
    free,
    timeout,
    timeout,
  );
  responses.add = async () => ({
    ...timeout,
    stderr: 'https://login.tailscale.com/f/consent',
  });
  expect(await mapping.apply(cli, request)).toMatchObject({
    kind: 'exposure-unresolved',
    diagnostic: { state: 'https-disabled' },
  });
  expect(events).not.toContain('serve-off');
});
it('delivers the Funnel evidence even when admission changed during the add', async () => {
  const { mapping, request, cli, responses, observed } = setup(
    null,
    free,
    funnel,
  );
  responses.add = async () => {
    request.isCurrent = () => false;
    return ok();
  };
  expect((await mapping.apply(cli, request)).kind).toBe('blocked');
  expect(observed).toHaveBeenLastCalledWith(
    expect.objectContaining({
      decision: 'blocked',
      listenerInstanceId: 'bound',
      localPort,
      tailnetPort,
    }),
  );
});

const confirmation = { port: 443, target, revision: 7 };
const offCommand = 'tailscale serve --bg --https=443 ' + target + ' off';
it('offers manual removal after match or a single explicit unreadable-status confirmation only', async () => {
  const { manual, cli, events } = setup(
    null,
    web(443),
    timeout,
    web(443, target + '/other'),
    funnel,
  );
  expect(await manual.recheck(cli)).toEqual({
    result: 'match',
    ...confirmation,
    offCommand,
  });
  const unreadable = await manual.recheck(cli);
  expect(unreadable).toEqual({
    result: 'unreadable',
    ...confirmation,
    inspectCommand: 'tailscale serve status',
  });
  expect(manual.confirm(confirmation)).toEqual({ ok: true, offCommand });
  expect(manual.confirm(confirmation)).toEqual({ ok: false, reason: 'stale' });
  for (let i = 0; i < 2; i++) {
    const changed = await manual.recheck(cli);
    expect(changed).toEqual({
      result: 'changed',
      port: 443,
      inspectCommand: 'tailscale serve status',
    });
    expect(manual.confirm(confirmation).ok).toBe(false);
  }
  expect(events).toEqual(Array(4).fill('serve-status'));
});
it('rejects altered or stale confirmations and all offers while ownership is unresolved', async () => {
  const { manual, context, cli, events } = setup(null);
  for (const patch of [{ port: 444 }, { target: 'other' }, { revision: 8 }]) {
    await manual.recheck(null);
    expect(manual.confirm({ ...confirmation, ...patch }).ok).toBe(false);
  }
  await manual.recheck(null);
  context.revision++;
  expect(manual.confirm(confirmation)).toEqual({ ok: false, reason: 'stale' });
  context.record = record;
  expect(await manual.recheck(cli)).toEqual({ result: 'not-applicable' });
  expect(manual.confirm(confirmation)).toEqual({
    ok: false,
    reason: 'not-applicable',
  });
  expect(events).toEqual([]);
});

it('reports an already observed Funnel before checking generation freshness', async () => {
  const { mapping, request, cli, events, observed } = setup(null);
  request.isCurrent = () => false;
  request.snapshot.entries = parseServeStatus(JSON.parse(funnel.stdout));
  expect((await mapping.apply(cli, request)).kind).toBe('blocked');
  expect(observed).toHaveBeenCalledWith(
    expect.objectContaining({
      listenerInstanceId: 'bound',
      decision: 'blocked',
    }),
  );
  expect(events).toEqual([]);
});
it('never opens manual confirmation for a readable but unresolved Funnel', async () => {
  const uncertain = web(8443, 'bad-target', {
    AllowFunnel: { 'node.ts.net:8443': true },
  });
  const { manual, cli } = setup(null, uncertain);
  expect((await manual.recheck(cli)).result).toBe('changed');
  expect(manual.confirm(confirmation).ok).toBe(false);
});
