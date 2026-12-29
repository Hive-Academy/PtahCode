import { readFileSync } from 'fs';
import { resolve } from 'path';
import { parse } from 'yaml';

/**
 * A signed macOS build with the hardened runtime gets no microphone unless the app has the
 * audio-input entitlement, and macOS shows no prompt without a usage string. Both are pinned
 * here because a missing one fails only on a signed macOS build, which no local run covers.
 */
const appDir = resolve(__dirname, '../..');
const repoRoot = resolve(appDir, '../..');
const builder = readFileSync(resolve(appDir, 'electron-builder.yml'), 'utf8');
const { mac } = parse(builder) as {
  mac: { entitlements: string; entitlementsInherit: string };
};
// codesign reads these paths from the repository root, where packaging runs.
const plist = readFileSync(resolve(repoRoot, mac.entitlements), 'utf8');

describe('macOS microphone access', () => {
  it('signs with the audio-input entitlement', () => {
    expect(plist).toContain('com.apple.security.device.audio-input');
    expect(mac.entitlementsInherit).toBe(mac.entitlements);
  });

  it('keeps the electron-builder default hardened-runtime entitlements', () => {
    for (const key of [
      'com.apple.security.cs.allow-jit',
      'com.apple.security.cs.allow-unsigned-executable-memory',
      'com.apple.security.cs.disable-library-validation',
    ])
      expect(plist).toContain(key);
  });

  it('signs a build without a certificate ad hoc, so a dry run tests codesign', () => {
    const workflow = readFileSync(
      resolve(repoRoot, '.github/workflows/publish-electron.yml'),
      'utf8',
    );
    expect(workflow).toContain(
      "steps.mac-sign.outputs.signed == 'false' && '-c.mac.identity=-' || ''",
    );
  });

  it('declares why the app uses the microphone', () => {
    expect(builder).toMatch(/NSMicrophoneUsageDescription:\s+\S.{20,}/);
  });
});
