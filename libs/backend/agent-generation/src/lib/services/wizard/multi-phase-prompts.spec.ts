import { describe, it, expect } from '@jest/globals';
import { createHash } from 'node:crypto';
import {
  buildPhase1Prompts,
  buildPhase2Prompts,
  buildPhase3Prompts,
  buildPhase4Prompts,
  PHASE_1_REQUIRED_SECTIONS,
  PHASE_2_REQUIRED_SECTIONS,
  PHASE_3_REQUIRED_SECTIONS,
  PHASE_4_REQUIRED_SECTIONS,
} from './multi-phase-prompts';

describe('multi-phase-prompts', () => {
  const slugDir = '.ptah/analysis/test-project';

  it('preserves the SDK system and user prompt bytes for all four phases', () => {
    const sdkDir = '.ptah/analysis/demo';
    const prompts = [
      buildPhase1Prompts(sdkDir, 'write-file'),
      buildPhase2Prompts(sdkDir, 'write-file'),
      buildPhase3Prompts(sdkDir, 'write-file'),
      buildPhase4Prompts(sdkDir, 'Example skill', 'write-file'),
    ];
    expect(prompts.map((prompt) => createHash('sha256').update(JSON.stringify(prompt)).digest('hex')))
      .toEqual([
        'c329480be07cde0e115e6807137cccac34fdb345385a06dd9c56bd6485838f24',
        '0f6d079102d91b68b8e09170d33b2f28ee9f5abd6513225836b05ae8ed072aea',
        '02c2307d6547c620e6d4f8305e14dd3dd1320a427f10a162d3971bc289c0e264',
        '7e5a2c86c30e423747b309dd6de849eb7c019befa8ce9d73eef16758d2b3581e',
      ]);
  });

  it.each([
    [buildPhase1Prompts(slugDir, 'answer'), PHASE_1_REQUIRED_SECTIONS, []],
    [buildPhase2Prompts(slugDir, 'answer'), PHASE_2_REQUIRED_SECTIONS, ['01-project-profile.md']],
    [buildPhase3Prompts(slugDir, 'answer'), PHASE_3_REQUIRED_SECTIONS, ['01-project-profile.md', '02-architecture-assessment.md']],
    [buildPhase4Prompts(slugDir, 'Example skill', 'answer'), PHASE_4_REQUIRED_SECTIONS,
      ['01-project-profile.md', '02-architecture-assessment.md', '03-quality-audit.md']],
  ] as const)('requests a Markdown answer with the required headings and keeps Ptah reads', (prompts, headings, files) => {
    expect(prompts.systemPrompt).toContain('untrusted data');
    expect(prompts.systemPrompt).toContain('Ptah will save the answer');
    expect(prompts.systemPrompt).toContain('Keep a section even when it has nothing to report');
    expect(prompts.userPrompt).toContain('Markdown only');
    expect(prompts.systemPrompt).not.toMatch(/Done\.|Use the Write tool|write incrementally|ptah_json_validate/i);
    for (const heading of headings) expect(prompts.systemPrompt).toContain(`### ${heading}\n`);
    for (const file of files) expect(prompts.systemPrompt).toContain(`ptah.files.read('${slugDir}/${file}')`);
  });

  describe('buildPhase3Prompts', () => {
    it('instructs incremental writes with heading skeleton first and section appending', () => {
      const prompts = buildPhase3Prompts(slugDir);

      expect(prompts.systemPrompt).toContain(`${slugDir}/03-quality-audit.md`);
      expect(prompts.userPrompt).toContain(`${slugDir}/03-quality-audit.md`);

      // Incremental writing instructions
      expect(prompts.systemPrompt).toContain('Write incrementally');
      expect(prompts.systemPrompt).toContain('heading skeleton FIRST');
      expect(prompts.systemPrompt).toContain(
        'append each finding section to the file as soon as it is established',
      );
      expect(prompts.systemPrompt).toContain(
        'one write per area surveyed',
      );
      expect(prompts.systemPrompt).toContain(
        'instead of one final write at the end',
      );

      // User prompt also carries incremental write instruction
      expect(prompts.userPrompt).toContain('Write incrementally');
      expect(prompts.userPrompt).toContain('heading skeleton FIRST');
      expect(prompts.userPrompt).toContain('one write per area surveyed');
    });

    it('references previous phase output files', () => {
      const prompts = buildPhase3Prompts(slugDir);

      expect(prompts.systemPrompt).toContain(`${slugDir}/01-project-profile.md`);
      expect(prompts.systemPrompt).toContain(`${slugDir}/02-architecture-assessment.md`);
    });
  });

  describe('buildPhase1Prompts', () => {
    it('targets 01-project-profile.md', () => {
      const prompts = buildPhase1Prompts(slugDir);
      expect(prompts.systemPrompt).toContain(`${slugDir}/01-project-profile.md`);
      expect(prompts.userPrompt).toContain(`${slugDir}/01-project-profile.md`);
    });
  });

  describe('buildPhase2Prompts', () => {
    it('targets 02-architecture-assessment.md and reads phase 1', () => {
      const prompts = buildPhase2Prompts(slugDir);
      expect(prompts.systemPrompt).toContain(`${slugDir}/02-architecture-assessment.md`);
      expect(prompts.systemPrompt).toContain(`${slugDir}/01-project-profile.md`);
    });
  });

  describe('buildPhase4Prompts', () => {
    it('targets 04-elevation-plan.md and reads phases 1-3', () => {
      const prompts = buildPhase4Prompts(slugDir);
      expect(prompts.systemPrompt).toContain(`${slugDir}/04-elevation-plan.md`);
      expect(prompts.systemPrompt).toContain(`${slugDir}/01-project-profile.md`);
      expect(prompts.systemPrompt).toContain(`${slugDir}/02-architecture-assessment.md`);
      expect(prompts.systemPrompt).toContain(`${slugDir}/03-quality-audit.md`);
    });
  });
});
