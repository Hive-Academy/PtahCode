import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { Duplex } from 'node:stream';
import { sshOptions, validateSshAlias } from './ssh-alias';
import type { PinnedSshInvocation } from './ssh-host-trust';

function forwardConfig(proxyJump: string | null) {
  const destination = 'ptah-forward-' + randomUUID();
  const directory = mkdtempSync(join(tmpdir(), 'ptah-forward-'));
  const configPath = join(directory, 'config');
  const file =
    process.platform === 'win32' ? configPath.replace(/\\/g, '/') : configPath;
  const cleanup = () => rmSync(directory, { recursive: true, force: true });
  try {
    // OpenSSH inserts -F into its implicit ProxyJump command without quoting.
    if (proxyJump && !/^[a-zA-Z0-9_./:-]+$/.test(file))
      throw new Error('Invalid SSH forwarding config path');
    writeFileSync(
      file,
      proxyJump
        ? `Match originalhost *,!${destination}\n    Include ~/.ssh/config\n`
        : '',
      { mode: 0o600, flag: 'wx' },
    );
    return { destination, file, cleanup };
  } catch (error) {
    cleanup();
    throw error;
  }
}

export function createSshStdioTransport(
  invocation: PinnedSshInvocation,
  identityFile: string,
  port?: number,
  spawnChild?: typeof spawn,
): Duplex;
/** Transitional alias entry point for callers migrated in C07. */
export function createSshStdioTransport(
  alias: string,
  port?: number,
  spawnChild?: typeof spawn,
): Duplex;
export function createSshStdioTransport(
  invocation: PinnedSshInvocation | string,
  identityOrPort: string | number = 41873,
  portOrSpawn: number | typeof spawn = 41873,
  spawnChild: typeof spawn = spawn,
): Duplex {
  const pinned = typeof invocation === 'string' ? undefined : invocation;
  const alias = validateSshAlias(
    typeof invocation === 'string' ? invocation : invocation.route.alias,
  );
  const port = pinned ? portOrSpawn : identityOrPort;
  if (
    typeof port !== 'number' ||
    !Number.isInteger(port) ||
    port < 1 ||
    port > 65535
  )
    throw new Error('Invalid worker port');

  let config: ReturnType<typeof forwardConfig> | undefined;
  let connectionArgs = ['-o', 'BatchMode=yes'];
  if (pinned) {
    const identity =
      process.platform === 'win32' && typeof identityOrPort === 'string'
        ? identityOrPort.replaceAll('\\', '/')
        : identityOrPort;
    if (
      typeof identityOrPort !== 'string' ||
      typeof identity !== 'string' ||
      !isAbsolute(identityOrPort) ||
      /[\p{Cc}"\\%]|\$\{/u.test(identity)
    )
      throw new Error('Invalid SSH forwarding identity path');
    try {
      config = forwardConfig(pinned.route.proxyJump);
    } catch {
      throw new Error('Unable to prepare SSH forwarding config');
    }
    connectionArgs = [
      '-F',
      config.file,
      ...pinned.args,
      ...sshOptions([
        // Unlike -i, IdentityFile remains configured if the key is missing.
        `IdentityFile="${identity}"`,
        'IdentitiesOnly=yes',
        'IdentityAgent=none',
        'CertificateFile=none',
        'PubkeyAcceptedKeyTypes=-*-cert-v01@openssh.com,sk-*',
        'PKCS11Provider=none',
        'PreferredAuthentications=publickey',
        'PasswordAuthentication=no',
        'KbdInteractiveAuthentication=no',
        'HostbasedAuthentication=no',
        'GSSAPIAuthentication=no',
      ]),
    ];
  }
  const run = typeof portOrSpawn === 'function' ? portOrSpawn : spawnChild;
  let child: ChildProcessWithoutNullStreams;
  try {
    child = run(
      'ssh',
      [
        ...connectionArgs,
        ...sshOptions([
          'ServerAliveInterval=15',
          'ServerAliveCountMax=3',
          'ExitOnForwardFailure=yes',
        ]),
        '-W',
        `127.0.0.1:${port}`,
        '--',
        config?.destination ?? alias,
      ],
      { shell: false, stdio: ['pipe', 'pipe', 'pipe'] },
    );
  } catch {
    try {
      config?.cleanup();
    } catch {
      throw new Error(`SSH config cleanup failed for ${alias}.`);
    }
    throw new Error(`SSH transport failed for ${alias}.`);
  }
  let stderr = '';
  const transport = new Duplex({
    read() {
      child.stdout.resume();
    },
    write(chunk: Buffer, _encoding, callback) {
      child.stdin.write(chunk, callback);
    },
    final(callback) {
      child.stdin.end(callback);
    },
    destroy(error, callback) {
      child.kill();
      callback(error);
    },
  });
  child.stdout.on('data', (chunk: Buffer) => {
    if (!transport.push(chunk)) child.stdout.pause();
  });
  child.stdout.on('end', () => transport.push(null));
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (chunk: string) => {
    stderr = (stderr + chunk).slice(-4096);
  });
  const streamFailed = (part: string) => (_error: Error) => {
    if (!transport.destroyed)
      transport.destroy(new Error(`SSH ${part} failed for ${alias}.`));
  };
  child.stdin.on('error', streamFailed('stdin'));
  child.stdout.on('error', streamFailed('stdout'));
  child.stderr.on('error', streamFailed('stderr'));
  child.once('error', () =>
    transport.destroy(new Error(`SSH transport failed for ${alias}.`)),
  );
  child.once('close', (code) => {
    try {
      config?.cleanup();
    } catch {
      if (!transport.destroyed)
        transport.destroy(new Error(`SSH config cleanup failed for ${alias}.`));
    }
    if (transport.destroyed) return;
    if (code === 0) transport.push(null);
    else
      transport.destroy(
        Object.assign(
          new Error(`SSH transport closed for ${alias} (exit ${code}).`),
          { stderr: stderr.trim() },
        ),
      );
  });
  return transport;
}
