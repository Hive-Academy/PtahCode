#!/usr/bin/env node
/**
 * verify-packed-pi.js
 *
 * Post-package gate. Loads the Pi chat worker and its external packages from
 * the app that electron-builder actually produced, with the packed Electron
 * version in Node mode.
 *
 * Why this exists: `pi-worker.mjs` imports the Pi packages at run time from
 * app.asar.unpacked/node_modules. A package that is missing there does not
 * stop the build. It fails only when a user starts a Pi chat.
 *
 * Each loaded file must be inside app.asar.unpacked. Without this rule, Node
 * would find a missing package in the node_modules folder of the repository,
 * because dist/release is below it.
 */

'use strict';

const fs = require('node:fs');
const path = require('node:path');
const asar = require('@electron/asar');
const { spawnSync } = require('node:child_process');
const { fileURLToPath, pathToFileURL } = require('node:url');

const RELEASE_DIR = path.resolve(__dirname, '../../../dist/release');
const WORKER = 'pi-worker.mjs';
const PI = '@earendil-works';
// Pi loads these adapters, with their provider SDK, on the first request.
const ADAPTERS = ['openai-completions.js', 'anthropic-messages.js'];

/** Find each app.asar under `dir`. */
function findArchives(dir, found = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) findArchives(full, found);
    else if (entry.name === 'app.asar') found.push(full);
  }
  return found;
}

/** Runs in the child process. Throws when a file is missing or outside. */
async function probe(unpacked) {
  const { registerHooks } = require('node:module');
  const root = fs.realpathSync.native(unpacked);
  const worker = path.join(root, WORKER);
  const externals = [
    ...new Set(
      [
        ...fs
          .readFileSync(worker, 'utf8')
          .matchAll(/\bimport\(\s*["'](@earendil-works\/[^"']+)["']/g),
      ].map((match) => match[1]),
    ),
  ];
  if (!externals.length) throw new Error(`${WORKER} imports no Pi package`);
  const own = pathToFileURL(__filename).href;
  registerHooks({
    resolve(name, context, next) {
      // Resolve the packages from the worker, not from this script.
      const result = next(
        name,
        context.parentURL === own && name.startsWith(PI)
          ? { ...context, parentURL: pathToFileURL(worker).href }
          : context,
      );
      if (result.url.startsWith('file:')) {
        // The real path shows a link that points out of the packed app.
        const file = fs.realpathSync.native(fileURLToPath(result.url));
        if (!file.startsWith(root + path.sep))
          throw new Error(
            `"${name}" is missing in the packed app (found only outside it)`,
          );
      }
      return result;
    },
  });
  // The worker stops at once without the port of an Electron utility process.
  Object.defineProperty(process, 'parentPort', {
    value: { on: () => undefined, postMessage: () => undefined },
  });
  await import(pathToFileURL(worker).href);
  for (const name of externals) await import(name);
  for (const file of ADAPTERS)
    await import(
      pathToFileURL(
        path.join(root, 'node_modules', PI, 'pi-ai', 'dist', 'api', file),
      ).href
    );
  return externals;
}

/** Return the problems of one packed app. */
function verify(archive, runtime) {
  const unpacked = `${archive}.unpacked`;
  if (!fs.existsSync(path.join(unpacked, WORKER)))
    return [`${WORKER} is not in app.asar.unpacked`];
  // The archive also lists the files that are stored beside it.
  const problems = asar
    .listPackage(archive)
    .some((file) => /[\\/]pi-tui[\\/]native[\\/]/.test(file))
    ? ['pi-tui has native files of other systems; the worker needs none']
    : [];
  // Loader options of the build machine must not change the result.
  const { NODE_OPTIONS: _options, ...env } = process.env;
  const child = spawnSync(runtime, [__filename, '--probe', unpacked], {
    encoding: 'utf8',
    env: { ...env, ELECTRON_RUN_AS_NODE: '1' },
    timeout: 120_000,
  });
  if (child.status !== 0 || !child.stdout.includes('PI_PROBE_OK'))
    problems.push(
      child.error?.message ||
        child.stderr.trim().split('\n').slice(0, 12).join('\n     ') ||
        `the check stopped with ${child.signal ?? child.status}`,
    );
  return problems;
}

function main(
  releaseDir = RELEASE_DIR,
  // In plain Node, the electron package exports the path of its binary.
  runtime = require('electron'),
) {
  const apps = fs.existsSync(releaseDir) ? findArchives(releaseDir) : [];
  if (!apps.length) throw new Error(`No app.asar found under ${releaseDir}`);
  const failures = apps.flatMap((app) =>
    verify(app, runtime).map(
      (problem) => `${path.relative(releaseDir, app)}: ${problem}`,
    ),
  );
  if (failures.length)
    throw new Error(
      'The packed app cannot start a Pi chat:\n' +
        failures.map((failure) => `   - ${failure}`).join('\n') +
        '\n   Fix: check the Pi entries of `files` and `asarUnpack` in electron-builder.yml.',
    );
  console.log(`✅ ${apps.length} packed app(s) can load the Pi worker.`);
}

module.exports = { main };

if (require.main === module) {
  if (process.argv[2] === '--probe')
    probe(process.argv[3]).then(
      () => {
        console.log('PI_PROBE_OK');
        process.exit(0);
      },
      (error) => {
        console.error(error instanceof Error ? error.message : String(error));
        process.exit(1);
      },
    );
  else {
    try {
      main();
    } catch (error) {
      // degradation-audit: reported — a failed check stops the packaging.
      console.error(`\n❌ ${error instanceof Error ? error.message : error}`);
      process.exitCode = 1;
    }
  }
}
