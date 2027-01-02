import { expandPiCodexCommand, type PiCodexGate } from './pi-codex-commands';
import { RpcUserError } from '@ptah-extension/vscode-core';
import { ProviderSessionChatAdapterError } from '@ptah-extension/agent-sdk';
import type { CommandDiscoveryService } from '@ptah-extension/workspace-intelligence';
import type { NativeToolSession } from '@ptah-extension/vscode-lm-tools';

export type PiDiscoverCommands = CommandDiscoveryService['discoverCommands'];

export function parsePiCommand(text: string) {
  const match = /^\/([a-zA-Z][\w:-]{0,127})(?:\s+([\s\S]*))?$/.exec(
    text.trim(),
  );
  return match ? { name: match[1], args: match[2] ?? '' } : undefined;
}

export async function expandPiCommand(
  text: string,
  workspaceRoot: string,
  discover: PiDiscoverCommands,
  skills: NativeToolSession['skills'],
  signal: AbortSignal,
  codexGate?: PiCodexGate,
): Promise<string> {
  const typed = parsePiCommand(text);
  if (!typed) {
    if (text.trim().startsWith('/codex:'))
      return expandPiCodexCommand('codex:', '', workspaceRoot);
    return text;
  }
  const { name, args } = typed;
  signal.throwIfAborted();
  if (name.startsWith('codex:')) {
    const expanded = expandPiCodexCommand(name, args, workspaceRoot, codexGate);
    if (name === 'codex:gate' && codexGate && args.trim() !== 'status')
      codexGate.enabled = args.trim() === 'on';
    return expanded;
  }
  const result = await discover(workspaceRoot);
  signal.throwIfAborted();
  if (!result.success)
    throw new ProviderSessionChatAdapterError(
      'unavailable',
      'Pi command discovery failed',
    );
  const command = result.commands?.find((candidate) => candidate.name === name);
  if (command?.source === 'builtin')
    throw new ProviderSessionChatAdapterError(
      'unsupported-option',
      'Pi does not support /' + name,
      { option: '/' + name },
    );
  let body: string | undefined;
  if (command?.source === 'command') body = command.template;
  else if (skills?.names.includes(name)) body = await skills.read(name, signal);
  if (!body?.trim())
    throw new RpcUserError(
      'Unknown Pi command. To send it as text, put a word before the slash.',
      'PROVIDER_SESSION_UNSUPPORTED_OPTION',
    );
  return body.includes('$ARGUMENTS')
    ? body.replaceAll('$ARGUMENTS', () => args)
    : [body, args].filter(Boolean).join('\n\n');
}
