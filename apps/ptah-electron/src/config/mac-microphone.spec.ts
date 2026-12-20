import { readFileSync } from 'fs';
import { resolve } from 'path';

/**
 * A signed macOS build with the hardened runtime gets no microphone unless the app has the
 * audio-input entitlement, and macOS shows no prompt without a usage string. Both are pinned
 * here because a missing one fails only on a signed macOS build, which no local run covers.
 */
const appDir = resolve(__dirname, '../..');
const builder = readFileSync(resolve(appDir, 'electron-builder.yml'), 'utf8');
const plist = readFileSync(
  resolve(appDir, 'src/assets/entitlements.mac.plist'),
  'utf8',
);

describe('macOS microphone access', () => {
  it('signs with the audio-input entitlement', () => {
    expect(plist).toContain('com.apple.security.device.audio-input');
    expect(builder).toContain('entitlements: assets/entitlements.mac.plist');
    expect(builder).toContain(
      'entitlementsInherit: assets/entitlements.mac.plist',
    );
  });

  it('keeps the electron-builder default hardened-runtime entitlements', () => {
    for (const key of [
      'com.apple.security.cs.allow-jit',
      'com.apple.security.cs.allow-unsigned-executable-memory',
      'com.apple.security.cs.disable-library-validation',
    ])
      expect(plist).toContain(key);
  });

  it('declares why the app uses the microphone', () => {
    expect(builder).toMatch(/NSMicrophoneUsageDescription:\s+\S.{20,}/);
  });
});
