/**
 * Count the tool calls of one intern lane from its CLI transcript.
 *
 *   node lane-tools.mjs <cliSessionId>
 *
 * The transcript replays entries after a context compaction, so every call
 * is de-duplicated by its `tool_use_id`. Reads only; writes nothing.
 */
import { createReadStream } from 'node:fs';
import { createInterface } from 'node:readline';
import { homedir } from 'node:os';
import { join } from 'node:path';

const sessionId = process.argv[2];
if (!sessionId) {
  console.error('usage: node lane-tools.mjs <cliSessionId>');
  process.exit(2);
}
const dir = join(
  homedir(),
  '.claude/projects/-home-abdo-projects-PtahCode--claude-worktrees-feat-chat-stats-sidebar-compact-eaeb447d8f1a',
);
const file = join(dir, `${sessionId}.jsonl`);

const calls = new Map(); // tool_use_id -> { name, head }
const results = new Map(); // tool_use_id -> { error, text }

const rl = createInterface({ input: createReadStream(file), crlfDelay: Infinity });
for await (const line of rl) {
  if (!line.trim()) continue;
  let entry;
  try {
    entry = JSON.parse(line);
  } catch {
    continue;
  }
  const content = entry?.message?.content;
  if (!Array.isArray(content)) continue;
  for (const part of content) {
    if (part?.type === 'tool_use' && part.id) {
      const args = JSON.stringify(part.input ?? {});
      if (!calls.has(part.id)) calls.set(part.id, { name: part.name, head: args.slice(0, 300), size: args.length });
    }
    if (part?.type === 'tool_result' && part.tool_use_id) {
      const text = Array.isArray(part.content)
        ? part.content.map((c) => c?.text ?? '').join('')
        : typeof part.content === 'string'
          ? part.content
          : '';
      if (!results.has(part.tool_use_id)) {
        results.set(part.tool_use_id, { error: part.is_error === true, text: text.slice(0, 400) });
      }
    }
  }
}

const byName = new Map();
const malformed = [];
const failures = [];
const bash = [];
for (const [id, call] of calls) {
  byName.set(call.name, (byName.get(call.name) ?? 0) + 1);
  const res = results.get(id);
  if (!res) continue;
  if (/could not be parsed as JSON|InputValidationError/.test(res.text)) {
    malformed.push({ id, ...call, error: res.text.split('\n')[0] });
  } else if (res.error) {
    failures.push({ id, ...call, error: res.text.split('\n')[0] });
  }
  if (call.name === 'Bash') bash.push({ ...call, failed: res.error });
}

console.log(`session ${sessionId}`);
console.log(`total tool calls (de-duplicated): ${calls.size}`);
console.log(`malformed (schema or JSON): ${malformed.length}`);
console.log(`failed (ran, returned an error): ${failures.length}`);
console.log('\nby tool:');
for (const [name, n] of [...byName].sort((a, b) => b[1] - a[1])) console.log(`  ${n.toString().padStart(3)}  ${name}`);
console.log('\nmalformed calls:');
// The stored argument object is the rejection wrapper, not the payload the
// model sent. The true payload size appears in the rejection message as
// "You sent (first N of M bytes)". Quote that, never the stored length.
for (const m of malformed) {
  const real = /first \d+ of (\d+) bytes/.exec(results.get(m.id)?.text ?? '');
  const size = real ? `${real[1]} B payload` : `${m.size} B stored wrapper`;
  console.log(`  ${m.name} [${size}] ${m.error}\n      args: ${m.head.slice(0, 160)}`);
}
console.log('\nfailed calls:');
for (const f of failures) console.log(`  ${f.name} ${f.error}\n      args: ${f.head.slice(0, 160)}`);
console.log('\nBash commands:');
for (const b of bash) console.log(`  ${b.failed ? 'ERR ' : 'ok  '}${b.head.slice(0, 200)}`);
