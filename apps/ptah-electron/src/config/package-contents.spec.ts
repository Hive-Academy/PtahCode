import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';

const root = join(__dirname, '..', '..', '..', '..');
const app = join(root, 'apps', 'ptah-electron');

interface PlatformConfig {
  files?: string[];
}
const builder = parse(
  readFileSync(join(app, 'electron-builder.yml'), 'utf8'),
) as {
  files: string[];
  mac: PlatformConfig;
  win: PlatformConfig;
  linux: PlatformConfig & { synopsis?: string; description?: string };
  deb: { fpm: string[] };
};

const ONNX = '!**/node_modules/onnxruntime-node/bin/napi-v6';
const SQLITE = '!**/node_modules/better-sqlite3/prebuilds';
const ADDONS = [
  'linux-x64',
  'linux-arm64',
  'linuxmusl-x64',
  'linuxmusl-arm64',
  'darwin-x64',
  'darwin-arm64',
  'win32-x64',
  'win32-arm64',
];

describe('packaged file selection', () => {
  it.each([
    ['mac', ['darwin-x64', 'darwin-arm64']],
    ['win', ['win32-x64', 'win32-arm64']],
    ['linux', ['linux-x64']],
  ] as const)('%s keeps only its own SQLite addons', (platform, kept) => {
    const files = builder[platform].files ?? [];
    const excluded = ADDONS.filter((name) =>
      files.includes(`${SQLITE}/${name}.node`),
    );
    expect(excluded).toEqual(
      ADDONS.filter((name) => !(kept as readonly string[]).includes(name)),
    );
  });

  it.each([
    ['mac', ['linux', 'win32'], 'darwin'],
    ['win', ['linux', 'darwin'], 'win32'],
    ['linux', ['darwin', 'win32', 'linux/arm64'], 'linux'],
  ] as const)(
    '%s excludes the ONNX runtimes of other systems',
    (platform, excluded, own) => {
      const files = builder[platform].files ?? [];
      for (const name of excluded) {
        expect(files).toContain(`${ONNX}/${name}/**`);
      }
      expect(files).not.toContain(`${ONNX}/${own}/**`);
    },
  );

  it('excludes the GPU providers but keeps the ONNX CPU runtime on Linux', () => {
    const providers = (builder.linux.files ?? []).filter((file) =>
      file.startsWith(`${ONNX}/linux/x64/`),
    );
    expect(providers).toEqual([
      `${ONNX}/linux/x64/libonnxruntime_providers_cuda.so`,
      `${ONNX}/linux/x64/libonnxruntime_providers_tensorrt.so`,
    ]);
  });
});

describe('.deb metadata', () => {
  it('declares a license and a description', () => {
    const manifest = JSON.parse(
      readFileSync(join(app, 'package.json'), 'utf8'),
    ) as { license?: string };
    expect(manifest.license).toBe('MIT');
    expect(builder.linux.synopsis).toBeTruthy();
    expect(builder.linux.description).toBeTruthy();
  });

  it('installs the AppStream file and the license from existing sources', () => {
    const payload = builder.deb.fpm
      .filter((argument) => argument.includes('='))
      .map((argument) => argument.split('='));
    expect(payload.map(([, target]) => target)).toEqual([
      '/usr/share/metainfo/com.ptah.desktop.metainfo.xml',
      '/usr/share/doc/ptah-desktop/copyright',
    ]);
    for (const [source] of payload) {
      expect(existsSync(join(root, source))).toBe(true);
    }
  });
});
