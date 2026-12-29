import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

// Assigns Electron E2E spec files to shards by measured duration, so each
// shard gets a similar load. Playwright's own --shard splits by test count,
// which left one shard at twice the time of another.
//
// Usage: node tools/ci/assign-e2e-shard.mjs <shard> <count>
// Prints one spec path per line on stdout and per-shard loads on stderr.

const shard = Number(process.argv[2]);
const shardCount = Number(process.argv[3]);
if (!Number.isInteger(shardCount) || shardCount < 1 ||
    !Number.isInteger(shard) || shard < 1 || shard > shardCount) {
  throw new Error('Usage: node tools/ci/assign-e2e-shard.mjs <shard> <count>');
}

const root = new URL('../../', import.meta.url);
const specRoot = 'apps/ptah-electron-e2e/src/specs';

// Same discovery as Playwright's testDir + testMatch (**/*.spec.ts).
const specs = [];
const walk = (dir) => {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) walk(full);
    else if (name.endsWith('.spec.ts')) specs.push(relative(root.pathname, full).split(sep).join('/'));
  }
};
walk(new URL(specRoot + '/', root).pathname);
specs.sort();

const weights = JSON.parse(readFileSync(new URL('../../.github/ci/e2e-weights.json', import.meta.url), 'utf8'));
if (!Number.isFinite(weights.defaultSeconds) || weights.defaultSeconds <= 0) {
  throw new Error('e2e-weights.json defaultSeconds must be a positive number');
}
const weightOf = (file) => Object.hasOwn(weights.files, file) ? weights.files[file] : weights.defaultSeconds;

// Longest first, then least-loaded bucket: stable and identical in every shard job.
const ordered = [...specs].sort((a, b) => weightOf(b) - weightOf(a) || (a < b ? -1 : a > b ? 1 : 0));
const buckets = Array.from({ length: shardCount }, () => ({ files: [], seconds: 0 }));
for (const file of ordered) {
  const bucket = buckets.reduce((least, candidate) => (candidate.seconds < least.seconds ? candidate : least));
  bucket.files.push(file);
  bucket.seconds += weightOf(file);
}

console.error(`Spec files: ${specs.length}. Estimated shard loads: ${buckets.map((b) => b.seconds.toFixed(1)).join(', ')} seconds`);
for (const file of buckets[shard - 1].files) console.log(file);
