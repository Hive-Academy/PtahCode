import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';

const frontend = resolve(__dirname, '../../../..');
const exceptions = new Set([
  resolve(__dirname, 'speech-send.ts'),
  join(frontend, 'chat/src/lib/settings/ptah-ai/local-tts-panel.component.ts'),
]);

function offenders(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory())
      return entry.name === 'testing' ? [] : offenders(path);
    if (
      !entry.isFile() ||
      entry.name.endsWith('.spec.ts') ||
      exceptions.has(path)
    )
      return [];
    return /voice:(transcribe|synthesize)/.test(readFileSync(path, 'utf8'))
      ? [relative(frontend, path)]
      : [];
  });
}

it('routes all chat, Command Center and live voice speech sends through the grant check', () => {
  expect(
    ['chat', 'command-center', 'live-voice'].flatMap((project) =>
      offenders(join(frontend, project, 'src')),
    ),
  ).toEqual([]);
});
