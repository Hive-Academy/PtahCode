import 'reflect-metadata';
import { inspect } from 'node:util';
import { container } from 'tsyringe';
import { PLATFORM_TOKENS } from '@ptah-extension/platform-core';
import { createElectronBackgroundMcpAttachmentFactory } from './background-mcp-attachment-factory';

const TEST_BEARER = 'synthetic-background-credential';
const jobId = 'background/job-1';
const workspaceRoot = 'C:\\projects\\workspace with spaces';

function setup(port: number | null) {
  const scope = container.createChildContainer();
  const issue = jest.fn(() => TEST_BEARER);
  const revokeSubject = jest.fn();
  const getPort = jest.fn(() => port);
  scope.registerInstance(PLATFORM_TOKENS.MCP_SERVER_STATUS, { getPort });
  scope.registerInstance(PLATFORM_TOKENS.MCP_CALLER_CREDENTIALS, { issue, revokeSubject });
  const controller = new AbortController();
  const factory = createElectronBackgroundMcpAttachmentFactory(scope);
  return {
    acquire: () => factory.acquire({ jobId, workspaceRoot, signal: controller.signal }),
    controller,
    getPort,
    issue,
    revokeSubject,
  };
}

describe('Electron background Ptah MCP attachment', () => {
  afterEach(() => jest.restoreAllMocks());

  it('issues matching agent and workspace claims and revokes the job subject once', async () => {
    const { acquire, issue, revokeSubject } = setup(51820);
    const attachment = await acquire();
    if (!attachment) throw new Error('Expected a scoped attachment');
    const url = new URL(attachment.url);
    const [, agent, encodedJobId, workspace, encodedWorkspaceRoot] = url.pathname.split('/');
    expect(url.origin).toBe('http://localhost:51820');
    expect([agent, workspace]).toEqual(['agent', 'workspace']);
    expect(decodeURIComponent(encodedJobId)).toBe(jobId);
    expect(decodeURIComponent(encodedWorkspaceRoot)).toBe(workspaceRoot);
    expect(issue).toHaveBeenCalledTimes(1);
    expect(issue).toHaveBeenCalledWith(
      { kind: 'agent', agentId: jobId, workspaceRoot, capability: 'privileged' },
      jobId,
      expect.any(Number),
    );
    expect(attachment.serverName).toBe('ptah');
    expect(attachment.bearer === TEST_BEARER).toBe(true);
    expect(JSON.stringify(attachment).includes(TEST_BEARER)).toBe(false);
    expect(inspect(attachment).includes(TEST_BEARER)).toBe(false);
    expect(revokeSubject).not.toHaveBeenCalled();
    const released = attachment.release();
    expect(attachment.release()).toBe(released);
    await released;
    expect(revokeSubject).toHaveBeenCalledTimes(1);
    expect(revokeSubject).toHaveBeenCalledWith(jobId);
  });

  it('returns null when the server is stopped and skips issuance after cancellation', async () => {
    const { acquire, controller, getPort, issue } = setup(null);
    await expect(acquire()).resolves.toBeNull();
    controller.abort(new Error(TEST_BEARER));
    await expect(acquire()).rejects.toThrow(/^Background Ptah MCP acquisition cancelled$/);
    expect(getPort).toHaveBeenCalledTimes(1);
    expect(issue).not.toHaveBeenCalled();
  });

  it('keeps issuer and revocation details out of errors and logs', async () => {
    const logs = (['log', 'debug', 'info', 'warn', 'error'] as const)
      .map((level) => jest.spyOn(console, level).mockImplementation(() => undefined));
    const { acquire, issue, revokeSubject } = setup(51820);
    issue.mockImplementationOnce(() => { throw new Error(TEST_BEARER); });
    revokeSubject.mockImplementationOnce(() => { throw new Error(TEST_BEARER); });

    const issueError = await acquire().catch((error: unknown) => error);
    expect(issueError).toEqual(new Error('Failed to issue the background Ptah MCP credential'));
    expect(inspect(issueError).includes(TEST_BEARER)).toBe(false);

    const attachment = await acquire();
    if (!attachment) throw new Error('Expected a scoped attachment');
    const revokeError = await attachment.release().catch((error: unknown) => error);
    expect(revokeError).toEqual(new Error('Failed to revoke the background Ptah MCP credential'));
    expect(inspect(revokeError).includes(TEST_BEARER)).toBe(false);
    expect(logs.every((log) => log.mock.calls.length === 0)).toBe(true);
  });
});
