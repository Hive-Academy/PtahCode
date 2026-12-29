import { realpathSync, statSync } from 'node:fs';
import { resolve, relative, isAbsolute, extname, basename } from 'node:path';
export type CacheClass = 'no-store' | 'immutable' | 'no-cache';
export interface ResolvedFile {
  path: string;
  mime: string;
  cache: CacheClass;
}
export interface StaticResolver {
  resolve(
    root: 'renderer' | 'assets',
    segments: readonly string[],
  ): ResolvedFile | null;
}
const types = new Map(
  Object.entries({
    '.html': 'text/html; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.mjs': 'text/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.json': 'application/json',
    '.svg': 'image/svg+xml',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.gif': 'image/gif',
    '.webp': 'image/webp',
    '.avif': 'image/avif',
    '.ico': 'image/x-icon',
    '.woff': 'font/woff',
    '.woff2': 'font/woff2',
    '.ttf': 'font/ttf',
    '.wasm': 'application/wasm',
    '.txt': 'text/plain; charset=utf-8',
    '.webmanifest': 'application/manifest+json',
  }),
);
function inside(root: string, file: string) {
  const rel = relative(root, file);
  return !!rel && !rel.startsWith('..') && !isAbsolute(rel);
}
export function createStaticResolver(
  rendererDir: string,
  assetsDir: string,
): StaticResolver {
  return {
    resolve(root, segments) {
      if (
        segments.some((s) => !s || s === '.' || s === '..' || /[\\/:]/.test(s))
      )
        return null;
      const base = root === 'renderer' ? rendererDir : assetsDir;
      const candidate = resolve(base, ...segments);
      if (!inside(base, candidate)) return null;
      try {
        const path = realpathSync(candidate);
        if (!inside(realpathSync(base), path) || !statSync(path).isFile())
          return null;
        const ext = extname(path).toLowerCase();
        // Never expose the original Electron entry point through a filesystem alias.
        if (
          root === 'renderer' &&
          basename(path).toLowerCase() === 'index.html'
        )
          return null;
        const cache =
          root === 'assets' || ext === '.html'
            ? 'no-store'
            : /-[A-Z0-9]{8}\.(js|css)$/.test(path)
              ? 'immutable'
              : 'no-cache';
        return {
          path,
          mime: types.get(ext) ?? 'application/octet-stream',
          cache,
        };
      } catch {
        // degradation-audit: reported - an unresolvable asset is null and the host answers HTTP 404.
        return null;
      }
    },
  };
}
