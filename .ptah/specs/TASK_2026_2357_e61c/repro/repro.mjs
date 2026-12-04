import { query } from '@anthropic-ai/claude-agent-sdk';

import { spawn, execFileSync } from 'node:child_process';
import { appendFileSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const [variant, run] = process.argv.slice(2);
if (!['A', 'B', 'C'].includes(variant) || !/^[1-3]$/.test(run)) {
  throw new Error('Usage: node repro.mjs A|B|C 1|2|3');
}
const root = fileURLToPath(new URL('.', import.meta.url));
const cwd = join(root, 'cwd');
const profile = process.env.USERPROFILE;
const executable = join(profile, '.local/bin/claude.exe');

const model = process.env.REPRO_MODEL ?? 'claude-haiku-5-5';
const output = join(root, 'out-' + variant + '.jsonl');
const log = (kind, value) => appendFileSync(output, JSON.stringify({
  run: Number(run), at: new Date().toISOString(), kind, value,
}) + '\n');
const controller = new AbortController();
const instruction = 'Call Bash with command "sleep 8 && echo done", description "Test background task", and run_in_background: true. Then end your turn immediately without polling or waiting via any tool. A subsequent native task-notification will tell you the task completed. Upon receiving that notification, call Bash with command "echo after" and then finish. Do not run echo after before the notification.';
const env = { ...process.env, CLAUDE_CODE_GIT_BASH_PATH: 'C:/Program Files/Git/bin/bash.exe' };
delete env.CLAUDECODE;
delete env.CLAUDE_CONFIG_DIR;
let release;
const keepOpen = new Promise(resolve => { release = resolve; });
async function* input() {
  yield { type: 'user', message: { role: 'user', content: instruction }, parent_tool_use_id: null };
  await keepOpen;
}
const sessions = new Set();
const toolIds = new Set();
let afterId;
let afterResult = false;
let stop;
const stopRun = reason => {
  if (stop) return;
  stop = reason;
  release();
  controller.abort();
};
log('start', {
  cwd, model, executable, node: process.version,
  sdk: JSON.parse(readFileSync(new URL('./package.json', import.meta.resolve('@anthropic-ai/claude-agent-sdk')), 'utf8')).version,
  claude: execFileSync(executable, ['--version'], { encoding: 'utf8', timeout: 10000 }).trim(),
  permissionMode: 'default', settingSources: ['user', 'project', 'local'],
});
const deadline = setTimeout(() => stopRun('180-second deadline'), 175000);
try {
  const messages = query({
    prompt: variant === 'C' ? instruction : input(),
    options: {
      cwd, env, model, maxTurns: 5, abortController: controller,
      permissionMode: 'default', settingSources: ['user', 'project', 'local'],
      pathToClaudeCodeExecutable: executable,
      tools: ['Bash'], strictMcpConfig: true, persistSession: true,
      includePartialMessages: true,
      debugFile: join(root, 'debug-' + variant + '-' + run + '.log'),
      ...(variant === 'B' ? {
        settings: { permissions: { ask: ['Bash'] } },
        canUseTool: async (tool, toolInput, context) => {
          log('canUseTool', { tool, input: toolInput, id: context.toolUseID, aborted: context.signal.aborted });
          return { behavior: 'allow', updatedInput: toolInput };
        },
      } : { allowedTools: ['Bash'] }),
      stderr: line => log('stderr', line),
      spawnClaudeCodeProcess: options => {
        log('spawn', { command: options.command, cwd: options.cwd, flags: options.args.filter(arg => arg.startsWith('--')) });
        return spawn(options.command, options.args, {
          cwd: options.cwd, env: options.env, signal: options.signal,
          stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true,
        });
      },
    },
  });
  for await (const message of messages) {
    log('sdk', message);
    if (message.session_id) sessions.add(message.session_id);
    const content = message.message?.content;
    if (Array.isArray(content)) {
      for (const block of content) {
        if (block.type === 'tool_use') {
          toolIds.add(block.id);
          if (block.name === 'Bash' && block.input?.command === 'echo after') afterId = block.id;
        }
        if (block.type === 'tool_result' && afterId && block.tool_use_id === afterId) afterResult = true;
      }
    }
    if (message.type === 'result' && (afterResult || message.is_error)) {
      stop = afterResult ? 'follow-up turn complete' : 'SDK error result';
      release();
      break;
    }
  }
} catch (error) {
  log('exception', String(error));
} finally {
  clearTimeout(deadline);
  release();
  log('end', { reason: stop ?? 'SDK stream closed', sessions: [...sessions], toolIds: [...toolIds], afterId, afterResult });
  const projects = join(profile, '.claude', 'projects');
  const slug = cwd.replace(/[^a-zA-Z0-9-]/g, '-');
  for (const session of sessions) {
    if (!/^[a-f0-9-]{36}$/i.test(session)) continue;
    let path = join(projects, slug, session + '.jsonl');
    try {
      let raw;
      try {
        raw = readFileSync(path, 'utf8');
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
        for (const directory of readdirSync(projects).filter(name => name.toLowerCase().startsWith(slug.slice(0, 55).toLowerCase()))) {
          path = join(projects, directory, session + '.jsonl');
          try {
            raw = readFileSync(path, 'utf8');
            break;
          } catch (candidateError) {
            if (candidateError.code !== 'ENOENT') throw candidateError;
          }
        }
        if (raw === undefined) throw error;
      }
      const capture = join(root, 'transcript-' + variant + '-' + run + '-' + session + '.jsonl');
      raw.split(/\r?\n/).forEach((line, index) => {
        if ([...toolIds].some(id => line.includes(id)) || line.includes('<task-notification>')) {
          appendFileSync(capture, JSON.stringify({ line: index + 1, record: JSON.parse(line) }) + '\n');
        }
      });
      log('transcript', { path, capture });
    } catch (error) {
      log('transcript-error', String(error));
    }
  }
}


