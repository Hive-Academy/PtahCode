import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const nxJson = JSON.parse(
  readFileSync(new URL('../../nx.json', import.meta.url), 'utf8'),
);

test('the shared Nx cache has a size limit and no own folder', () => {
  // The format that parseMaxCacheSize of Nx accepts, with a unit.
  assert.match(nxJson.maxCacheSize, /^\d+(\.\d+)?\s?[KMG]?B$/);
  assert.equal('cacheDirectory' in nxJson, false);
});
