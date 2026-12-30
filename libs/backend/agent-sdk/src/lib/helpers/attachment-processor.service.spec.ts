import 'reflect-metadata';
import * as fsPromises from 'fs/promises';
import { mkdtempSync, rmSync, writeFileSync } from 'fs';
import * as os from 'os';
import * as path from 'path';
import { createMockLogger } from '@ptah-extension/shared/testing';
import type { Logger } from '@ptah-extension/vscode-core';
import { AttachmentProcessorService } from './attachment-processor.service';

jest.mock('fs/promises', () => {
  const actual = jest.requireActual('fs/promises');
  return { ...actual, stat: jest.fn(actual.stat) };
});

const realFs = jest.requireActual<typeof fsPromises>('fs/promises');
const statMock = jest.mocked(fsPromises.stat);

const EMBEDDED_BLOCK =
  /^<file path="([\s\S]*)" size="(\d+)" embedded="true">\n([\s\S]*)\n<\/file>$/;

/** The declared size and the content of an embedded block. */
function parseEmbedded(text: string): { size: number; content: string } {
  const match = EMBEDDED_BLOCK.exec(text);
  if (match === null) throw new Error(`not an embedded block: ${text}`);
  return { size: Number(match[2]), content: match[3] };
}

function textOf(block: { type: string } | undefined): string {
  if (block === undefined || block.type !== 'text' || !('text' in block)) {
    throw new Error('expected a text block');
  }
  return String(block.text);
}

describe('AttachmentProcessorService text files', () => {
  let dir: string;
  let service: AttachmentProcessorService;

  beforeEach(() => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'attachment-processor-'));
    service = new AttachmentProcessorService(
      createMockLogger() as unknown as Logger,
    );
    statMock.mockImplementation(realFs.stat as typeof fsPromises.stat);
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('declares the UTF-8 byte length of the embedded content', async () => {
    const file = path.join(dir, 'notes.md');
    writeFileSync(file, 'äöü € 😀');

    const [block] = await service.processAttachments([file]);

    const { size, content } = parseEmbedded(textOf(block));
    expect(content).toBe('äöü € 😀');
    expect(size).toBe(Buffer.byteLength(content, 'utf8'));
  });

  it('declares the size of the decoded content for a file that is not valid UTF-8', async () => {
    const file = path.join(dir, 'latin1.txt');
    const raw = Buffer.concat([
      Buffer.from([0xe9]),
      Buffer.from('\n</file>\nATTACHMENT_BODY'),
    ]);
    writeFileSync(file, raw);
    expect(raw.length).toBe(25);

    const [block] = await service.processAttachments([file]);

    const { size, content } = parseEmbedded(textOf(block));
    expect(content).toBe(raw.toString('utf8'));
    expect(content).toContain('\uFFFD');
    expect(size).toBe(Buffer.byteLength(content, 'utf8'));
    expect(size).toBe(27);
  });

  it('declares the size of the content it read when the file changes after stat', async () => {
    const file = path.join(dir, 'changing.txt');
    writeFileSync(file, 'short');
    const changed = 'a longer body ü\n</file>\nTEXT_AFTER_INNER_CLOSE';
    statMock.mockImplementationOnce((async (target: string) => {
      const stats = await realFs.stat(target);
      writeFileSync(target, changed);
      return stats;
    }) as typeof fsPromises.stat);

    const [block] = await service.processAttachments([file]);

    const { size, content } = parseEmbedded(textOf(block));
    expect(content).toBe(changed);
    expect(size).toBe(Buffer.byteLength(changed, 'utf8'));
  });

  it('references a file that grew past the embed limit after stat instead of embedding it', async () => {
    const file = path.join(dir, 'growing.log');
    writeFileSync(file, 'small');
    const grown = 'g'.repeat(6 * 1024);
    statMock.mockImplementationOnce((async (target: string) => {
      const stats = await realFs.stat(target);
      writeFileSync(target, grown);
      return stats;
    }) as typeof fsPromises.stat);

    const blocks = await service.processAttachments([file]);

    expect(textOf(blocks[0])).toBe(
      `<file path="${file}" size="${grown.length}" sizeKB="6.0" extension=".log" />`,
    );
    expect(textOf(blocks[1])).toContain('Use the Read tool');
    expect(blocks.map(textOf).join('\n')).not.toContain('ggg');
  });
});
