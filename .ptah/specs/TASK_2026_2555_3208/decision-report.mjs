// Summarizes real decision routes from a Ptah Electron log. Read-only, makes no calls.
// Usage: node decision-report.mjs [log file] [start time, for example 2026-12-20T06:00]
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';

const day = new Date().toISOString().slice(0, 10);
const file =
  process.argv[2] ?? `${homedir()}/.config/Ptah/logs/Ptah Electron-${day}.log`;
const since = process.argv[3] ?? '';
const calls = [];
const phases = [];
let routes = 0;
for (const line of readFileSync(file, 'utf8').split('\n')) {
  const match =
    /^\[([^\]]+)\].*\[lane-routing\] (decision call finished|route decided): (\{.*\})$/.exec(
      line,
    );
  if (!match || match[1] < since) continue;
  let entry;
  try {
    entry = JSON.parse(match[3]);
  } catch {
    console.warn(`skipped an unreadable line at ${match[1]}`);
    continue;
  }
  if (entry === null) continue;
  if (match[2] === 'decision call finished') calls.push(entry);
  // Pre-flight entries have no phases. They are not routes.
  else if (entry.caller === 'system-one' && Array.isArray(entry.phases)) {
    routes += 1;
    phases.push(...entry.phases.filter((phase) => phase.status === 'chosen'));
  }
}
const count = (values) =>
  Object.fromEntries(
    [...new Set(values)].map((v) => [v, values.filter((x) => x === v).length]),
  );
const unpinned = phases.filter((phase) => phase.source !== 'pin');
const decided = unpinned.filter((phase) => phase.source === 'model');
const confidence = decided
  .map((phase) => phase.confidence)
  .filter((value) => typeof value === 'number');
console.log(
  `routes: ${routes}, phases: ${phases.length}, pinned: ${phases.length - unpinned.length}`,
);
console.log(`decided by the model: ${decided.length} of ${unpinned.length}`);
console.log(
  `confidence: ${confidence.length ? `${Math.min(...confidence)} to ${Math.max(...confidence)}` : 'none'}`,
);
console.log(
  'causes of the other phases:',
  count(
    unpinned
      .filter((p) => p.source !== 'model')
      .map((p) => p.fallbackCause ?? 'NO CAUSE'),
  ),
);
for (const key of new Set(
  calls.map((call) => `${call.model} at ${call.timeoutMs} ms`),
)) {
  const group = calls.filter(
    (call) => `${call.model} at ${call.timeoutMs} ms` === key,
  );
  const ok = group
    .filter((call) => call.outcome === 'ok')
    .map((call) => call.durationMs)
    .sort((a, b) => a - b);
  const latency = ok.length
    ? `median ${ok[Math.floor((ok.length - 1) / 2)]} ms, worst ${ok.at(-1)} ms`
    : 'no successful call';
  console.log(
    `${key}: ${group.length} calls, ${latency}, outcomes`,
    count(group.map((call) => call.outcome)),
  );
}
