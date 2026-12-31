import 'reflect-metadata';
import { DANGEROUS_TOOLS } from '@ptah-extension/agent-sdk';
import { BOT_DRAFT_DANGEROUS_TOOLS } from '@ptah-extension/shared';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Logger } from '@ptah-extension/vscode-core';
import { SkillConsentService } from './skill-consent.service';

describe('script consent inventory', () => {
  let dir: string;
  const service = new SkillConsentService({
    warn: jest.fn(),
  } as unknown as Logger);
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'skill-scan-'));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));
  it.each([
    {
      files: { 'SKILL.md': '---\nhooks:\n  start: echo hello\n---' },
      expected: ['SKILL.md'],
    },
    {
      files: { 'SKILL.md': '---\nhooks: {}\n---', 'helper.js': '// helper' },
      expected: ['SKILL.md', 'helper.js'],
    },
    { files: { run: '#!/bin/sh\necho hello' }, expected: ['run'] },
    {
      files: { 'package.json': '{"scripts":{"install":"echo hello"}}' },
      expected: ['package.json'],
    },
    { files: { 'SKILL.md': '# Instructions' }, expected: [] },
  ])('lists every executable surface: $expected', ({ files, expected }) => {
    for (const [name, content] of Object.entries(files))
      writeFileSync(join(dir, name), content as string);
    expect(service.inspectScripts(dir)).toEqual({
      hasScripts: expected.length > 0,
      scriptFiles: expected,
    });
    expect(service.hasScripts(dir)).toBe(expected.length > 0);
  });
  it('lists a package.json that it cannot parse, next to the other scripts', () => {
    writeFileSync(join(dir, 'package.json'), '{');
    writeFileSync(join(dir, 'run.sh'), 'echo hello');
    expect(service.inspectScripts(dir)).toEqual({
      hasScripts: true,
      scriptFiles: ['package.json', 'run.sh'],
    });
  });
  it('fails closed with an empty inventory on scan failure', () => {
    expect(service.inspectScripts(join(dir, 'missing'))).toEqual({
      hasScripts: true,
      scriptFiles: [],
    });
  });
});

it('keeps dangerous draft grants aligned with the run policy', () => {
  expect(BOT_DRAFT_DANGEROUS_TOOLS).toEqual(DANGEROUS_TOOLS);
});
