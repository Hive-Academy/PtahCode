// A spec with `@jest-environment node` has no DOM and no Angular. Loading the
// zone setup there patches the Node `MessagePort` and fails when the Jest cache
// is cold, so load it only in a DOM environment.
if (typeof window !== 'undefined') {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { setupZoneTestEnv } = require('jest-preset-angular/setup-env/zone');
  setupZoneTestEnv({
    errorOnUnknownElements: true,
    errorOnUnknownProperties: true,
  });
}
