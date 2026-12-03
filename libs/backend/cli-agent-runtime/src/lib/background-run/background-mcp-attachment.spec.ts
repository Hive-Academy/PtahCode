import { BackgroundRunOwner } from '@ptah-extension/agent-sdk';
import {
  acquireBackgroundMcpAttachment,
  createBackgroundMcpAttachment,
  toAcpAttachment,
  toCodexMcpSecrets,
  type BackgroundMcpAttachment,
} from './background-mcp-attachment';

const bearer = 'test-scoped-bearer';
const workspaceRoot = 'C:\\Projects\\Ptah Workspace';
const url = 'http://localhost:4321/agent/job/workspace/C%3A%5CProjects%5CPtah%20Workspace';

function captureError(action: () => unknown): unknown {
  try {
    action();
  } catch (error) {
    return error;
  }
  throw new Error('Expected operation to fail');
}

describe('background Ptah MCP attachments', () => {
  const owners: BackgroundRunOwner[] = [];

  function openOwner(signal = new AbortController().signal): BackgroundRunOwner {
    const owner = new BackgroundRunOwner({
      providerId: 'test-provider',
      timeoutMs: 5_000,
      maxToolEvents: 10,
      signal,
    });
    owners.push(owner);
    return owner;
  }

  afterEach(async () => {
    await Promise.all(owners.splice(0).map((owner) => owner.settle()));
  });

  it('uses the job URL and authorization header for ACP', () => {
    const attachment = createBackgroundMcpAttachment(url, bearer, jest.fn());
    expect(toAcpAttachment(attachment)).toEqual({
      name: 'ptah',
      url,
      headers: [{ name: 'Authorization', value: `Bearer ${bearer}` }],
    });
    expect(String(attachment)).not.toContain(bearer);
    expect(JSON.stringify(attachment)).not.toContain(bearer);
  });

  it('maps the unprefixed bearer to the Codex profile auth reference', () => {
    const attachment = createBackgroundMcpAttachment(url, bearer, jest.fn());
    const secrets = toCodexMcpSecrets(attachment);
    expect([...secrets]).toEqual([['mcp.ptah.authorization', bearer]]);
    expect(String(secrets)).not.toContain(bearer);
    expect(JSON.stringify(secrets)).not.toContain(bearer);
  });

  it.each([toAcpAttachment, toCodexMcpSecrets])(
    'rejects an invalid authorization value without exposing it (%p)',
    (convert) => {
      const attachment = createBackgroundMcpAttachment(url, `${bearer}\r\n`, jest.fn());
      const error = captureError(() => convert(attachment));
      expect(error).toBeInstanceOf(Error);
      expect(String(error)).not.toContain(bearer);
      expect(JSON.stringify(error)).not.toContain(bearer);
    },
  );

  it('passes matching scope to the factory and revokes once at settlement', async () => {
    const owner = openOwner();
    const revoke = jest.fn();
    const acquire = jest.fn(async () => createBackgroundMcpAttachment(url, bearer, revoke));

    const attachment = await acquireBackgroundMcpAttachment({
      workspaceRoot, ptahMcp: 'required',
    }, owner, { acquire });
    expect(acquire).toHaveBeenCalledWith({ jobId: owner.jobId, workspaceRoot, signal: owner.signal });
    expect(revoke).not.toHaveBeenCalled();

    await owner.settle();
    await attachment?.release();
    expect(revoke).toHaveBeenCalledTimes(1);
  });

  it('awaits a late attachment and revokes it when the job is cancelled', async () => {
    const controller = new AbortController();
    const owner = openOwner(controller.signal);
    const revoke = jest.fn();
    let finish!: (attachment: BackgroundMcpAttachment) => void;
    const acquire = jest.fn(() => new Promise<BackgroundMcpAttachment>((resolve) => { finish = resolve; }));
    const acquisition = acquireBackgroundMcpAttachment({
      workspaceRoot, ptahMcp: 'required',
    }, owner, { acquire });

    await Promise.resolve();
    controller.abort();
    const settled = owner.settle();
    finish(createBackgroundMcpAttachment(url, bearer, revoke));

    await expect(acquisition).rejects.toMatchObject({ cause: 'cancelled' });
    await settled;
    expect(revoke).toHaveBeenCalledTimes(1);
  });

  it('skips acquisition when off and allows unavailable optional MCP', async () => {
    const owner = openOwner();
    const acquire = jest.fn(async () => { throw new Error(bearer); });
    await expect(acquireBackgroundMcpAttachment({
      workspaceRoot, ptahMcp: 'off',
    }, owner, { acquire })).resolves.toBeNull();
    expect(acquire).not.toHaveBeenCalled();
    await expect(acquireBackgroundMcpAttachment({
      workspaceRoot, ptahMcp: 'optional',
    }, owner, { acquire })).resolves.toBeNull();
    expect(acquire).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['missing server', async (): Promise<null> => null],
    ['issuer failure', async (): Promise<never> => { throw new Error(bearer); }],
  ] as const)('fails a required attachment safely on %s', async (_label, acquire) => {
    const owner = openOwner();
    const acquisition = acquireBackgroundMcpAttachment({
      workspaceRoot, ptahMcp: 'required',
    }, owner, { acquire });

    await expect(acquisition).rejects.toMatchObject({
      cause: 'unreachable', stage: 'acquire', code: 'ptah-mcp-unavailable', jobId: owner.jobId,
    });
    const error: unknown = await acquisition.catch((failure: unknown) => failure);
    expect(String(error)).not.toContain(bearer);
    expect(JSON.stringify(error)).not.toContain(bearer);
  });

  it('shares a single safe failure when revocation rejects', async () => {
    const revoke = jest.fn(async () => { throw new Error(bearer); });
    const attachment = createBackgroundMcpAttachment(url, bearer, revoke);
    const first = attachment.release();
    expect(attachment.release()).toBe(first);
    await expect(first).rejects.toThrow('Failed to revoke the background Ptah MCP credential');
    const error: unknown = await first.catch((failure: unknown) => failure);
    expect(String(error)).not.toContain(bearer);
    expect(JSON.stringify(error)).not.toContain(bearer);
    expect(revoke).toHaveBeenCalledTimes(1);
  });
});
