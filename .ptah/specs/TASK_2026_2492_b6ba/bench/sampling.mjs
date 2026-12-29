/**
 * Read or set the Unsloth Studio sampling parameters, for the A/B only.
 *
 *   node bench/sampling.mjs show
 *   node bench/sampling.mjs set <temperature> <presencePenalty>
 *   node bench/sampling.mjs restore
 *
 * The Studio HTTP API has a settings endpoint, but it needs a key that is
 * stored only as a hash, and minting one is out of bounds. The application
 * keeps the value in its own settings row, so `set` writes that row and
 * nothing else.
 *
 * `set` saves the first value it replaces to `bench/sampling-original.json`
 * and never overwrites that file, so `restore` always returns the machine to
 * the state found before the experiment.
 *
 * A change here is only a request. Verify that it reached the model by
 * reading the newest llama-server log:
 *   grep -o 'temp = [0-9.]*\|presence_penalty = [0-9.]*' <log> | tail -2
 */
import { DatabaseSync } from 'node:sqlite';
import { readFile, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const dbPath = join(homedir(), '.unsloth/studio/studio.db');
const originalPath = join(here, 'sampling-original.json');
const KEY = 'inferenceParams';

const command = process.argv[2] ?? 'show';
const db = new DatabaseSync(dbPath);

const read = () => {
  const row = db.prepare('select value_json from chat_settings where key = ?').get(KEY);
  return row ? JSON.parse(row.value_json) : null;
};

const write = (value) => {
  db.prepare('update chat_settings set value_json = ?, updated_at = ? where key = ?').run(
    JSON.stringify(value),
    Date.now(),
    KEY,
  );
};

if (command === 'show') {
  console.log(JSON.stringify(read()));
} else if (command === 'set') {
  const temperature = Number(process.argv[3]);
  const presencePenalty = Number(process.argv[4]);
  if (!Number.isFinite(temperature) || !Number.isFinite(presencePenalty)) {
    console.error('usage: node bench/sampling.mjs set <temperature> <presencePenalty>');
    process.exit(2);
  }
  const current = read();
  if (!existsSync(originalPath)) {
    await writeFile(originalPath, JSON.stringify(current, null, 2) + '\n');
    console.log(`original saved to ${originalPath}: ${JSON.stringify(current)}`);
  }
  write({ ...current, temperature, presencePenalty });
  console.log(`now: ${JSON.stringify(read())}`);
} else if (command === 'restore') {
  const original = JSON.parse(await readFile(originalPath, 'utf8'));
  write(original);
  console.log(`restored: ${JSON.stringify(read())}`);
} else {
  console.error('usage: node bench/sampling.mjs show | set <temp> <presence> | restore');
  process.exit(2);
}

db.close();
