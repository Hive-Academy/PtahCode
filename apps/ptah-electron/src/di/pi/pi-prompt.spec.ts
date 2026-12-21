import 'reflect-metadata';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { composeEffectiveToolList } from '@ptah-extension/vscode-lm-tools';
import { buildPiCatalog, PI_SMALL_EDIT_SCHEMA } from './pi-tools';
import {
  buildPiPrompt,
  serializePiFirstRequest,
  PI_FIRST_REQUEST_LIMIT,
  type PiPromptInput,
} from './pi-prompt';

const input: PiPromptInput = {
  profile: 'small',
  model: 'fixture-local',
  provider: 'ptah-local',
  cwd: '/work/PtahCode',
  skills: [],
  loadedWindow: 32768,
  outputReserve: 512,
  serializeFirstRequest: (instructions) => JSON.stringify({ instructions }),
};

// Capture the bytes handed to fetch by the pinned providers. No socket or SDK resource loader.
const capture = `
import {readFileSync} from 'node:fs';
const {api,systemPrompt,tools,smallEdit} = JSON.parse(readFileSync(0,'utf8'));
const path='./node_modules/@earendil-works/';
for(const [file,factory] of [['read','createReadToolDefinition'],['bash','createBashToolDefinition'],['edit','createEditToolDefinition'],['write','createWriteToolDefinition']]){
 const mod=await import(path+'pi-coding-agent/dist/core/tools/'+file+'.js');
 const {name,description,parameters}=mod[factory]('/work/PtahCode');
 tools.unshift({name,description,parameters: name==='edit' && smallEdit ? smallEdit : parameters});
}
const {toolSearchSchema}=await import(path+'pi-coding-agent/dist/extensions/tool-search/tool.js');
tools.push({name:'tool_search',description:'Find and load matching deferred tools for the next call.',parameters:toolSearchSchema});
const {stream}=await import(path+'pi-ai/dist/compat.js');
const model={id:'fixture-local',name:'fixture-local',api,provider:api==='anthropic-messages'?'anthropic':'openai',baseUrl:'https://fixture.invalid/v1',reasoning:false,input:['text'],contextWindow:32768,maxTokens:4096,cost:{input:0,output:0,cacheRead:0,cacheWrite:0}};
let body;
const fetch=async(request,init)=>{body=typeof init?.body==='string'?init.body:await request.text();return new Response('fixture',{status:400});};
await stream(model,{systemPrompt,tools,messages:[{role:'user',content:'Inspect the workspace',timestamp:0}]},{apiKey:'inert',maxTokens:4096,maxRetries:0,fetch}).result();
if(!body || JSON.parse(body).tools?.length!==12 || !body.includes('Wait for lane completion') || !body.includes('Inspect the workspace')) throw Error('Incomplete first request');
process.stdout.write(body);
`;

describe('Pi prompt', () => {
  it.each(['small', 'full'] as const)(
    'counts both complete first POST bodies for %s',
    (profile) => {
      const defs = composeEffectiveToolList(
        { kind: 'session', sessionId: 'owner' },
        'coding',
        'privileged',
        undefined,
        {},
      );
      const context = {
        ...input,
        outputReserve: 4096,
        role: 'Act as the coding assistant for this workspace.',
        workspace: 'Follow repository rules. '.repeat(65),
        skills: Array.from({ length: 40 }, (_, i) => ({
          name: 'skill-' + i,
          description: 'Review implementation details in the workspace.',
        })),
      };
      const tools = buildPiCatalog(defs, profile)
        .entries.filter((t) => !t.deferred)
        .map(({ name, description, parameters }) => ({
          name,
          description,
          parameters,
        }));
      expect(tools.map((tool) => tool.name)).toContain('AskUserQuestion');
      expect(tools.map((tool) => tool.name)).toContain('TodoWrite');
      expect(tools).toHaveLength(7);
      const home = mkdtempSync(join(tmpdir(), 'pi-prompt-'));
      try {
        for (const api of ['openai-completions', 'anthropic-messages']) {
          const prompt = buildPiPrompt({
            ...context,
            profile,
            serializeFirstRequest: (systemPrompt) =>
              execFileSync(
                process.execPath,
                ['--input-type=module', '-e', capture],
                {
                  cwd: join(__dirname, '../../../../..'),
                  env: { HOME: home, PATH: '/usr/bin:/bin' },
                  input: JSON.stringify({
                    api,
                    systemPrompt,
                    tools,
                    smallEdit:
                      profile === 'small' ? PI_SMALL_EDIT_SCHEMA : undefined,
                  }),
                  encoding: 'utf8',
                  timeout: 20000,
                },
              ),
          });
          const estimate = buildPiPrompt({
            ...context,
            profile,
            serializeFirstRequest: (instructions) =>
              serializePiFirstRequest(
                {
                  catalog: buildPiCatalog(defs, profile),
                  request: input,
                  toolProfile: 'coding',
                },
                api,
                context.outputReserve,
                instructions,
              ),
          });
          expect(estimate.instructions).toContain(context.role);
          expect(estimate.instructions).toContain('skill-0');
          expect(estimate.instructions).toContain(context.workspace.trim());
          expect(estimate.tokens * 1.3 + context.outputReserve).toBeLessThan(
            context.loadedWindow / 2,
          );
          expect(estimate.tokens).toBeGreaterThanOrEqual(prompt.tokens);
          expect(prompt.tokens).toBeLessThanOrEqual(
            PI_FIRST_REQUEST_LIMIT[profile],
          );
          process.stdout.write(
            'Pi first POST ' +
              profile +
              ' ' +
              api +
              ' ' +
              prompt.tokens +
              ' tokens\n',
          );
        }
      } finally {
        rmSync(home, { recursive: true, force: true });
      }
    },
    60000,
  );
  it('drops memory, skills and finally rules before using the remaining model window', () => {
    const attempts: string[] = [];
    const cwd = '/long-workspace-name'.repeat(80);
    const result = buildPiPrompt({
      ...input,
      cwd,
      workspace: 'workspace fixture',
      memory: 'memory fixture',
      skills: [{ name: 'skill-fixture', description: 'A skill' }],
      serializeFirstRequest: (instructions) => {
        attempts.push(instructions);
        return { body: instructions, reserve: 4000 };
      },
    });
    expect(attempts).toHaveLength(4);
    expect(attempts[1]).not.toContain('memory fixture');
    expect(attempts[1]).toContain('skill-fixture');
    expect(attempts[2]).not.toContain('skill-fixture');
    expect(attempts[2]).toContain('workspace fixture');
    expect(result.instructions).toContain('Read CLAUDE.md before editing');
    expect(result.instructions).toContain(cwd);
    expect(result.skippedSkills).toEqual([0]);
    expect(result.truncatedWorkspace).toBe(true);
    expect(result.omittedMemory).toBe(true);
  });

  it('counts literal special tokens and skips invalid or duplicate skill metadata', () => {
    const marker = '<|endoftext|>';
    const reply = buildPiPrompt({
      ...input,
      workspace: marker,
      memory: marker,
      skills: [
        { name: 'good', description: marker },
        { name: 'good', description: 'duplicate' },
        { name: 'invalid name', description: 'bad' },
        { name: 'large', description: 'x'.repeat(321) },
        { name: 'multi', description: 'a\nb' },
      ],
    });
    expect(reply.instructions).toContain(marker);
    expect(reply.instructions).toMatch(/retry.*cancel.*acknowledge/);
    expect(reply.instructions).not.toMatch(
      /duplicate|invalid name|large —|multi —/,
    );
    expect(reply.skippedSkills).toHaveLength(4);
  });
  it('reserves tokenizer headroom and suggests a fix for oversized rules', () => {
    const { tokens } = buildPiPrompt(input);
    expect(() =>
      buildPiPrompt({ ...input, loadedWindow: 1024 + tokens }),
    ).toThrow(/capacity/);
    expect(
      buildPiPrompt({ ...input, role: 'role '.repeat(500) }).instructions,
    ).toContain('Role instructions shortened.');
  });
  it.each(['small', 'full'] as const)(
    'retains complete leading sections of CLAUDE.md in %s',
    (profile) => {
      const workspace = readFileSync(
        join(__dirname, '../../../../../CLAUDE.md'),
        'utf8',
      );
      const { instructions, truncatedWorkspace } = buildPiPrompt({
        ...input,
        workspace,
        profile,
      });
      expect(truncatedWorkspace).toBe(true);
      expect(instructions).toContain('Read CLAUDE.md before editing');
      const prefix = instructions
        .split('Workspace\n')[1]
        .split('\nRead CLAUDE.md')[0];
      expect(prefix).toContain('# CLAUDE.md');
      expect(workspace.startsWith(prefix)).toBe(true);
      expect(workspace.slice(prefix.length)).toMatch(/^#{1,6} /);
    },
  );
  it('includes only enabled skill metadata and keeps layer order', () => {
    const skill = {
      name: 'unit-test',
      description: 'Test a unit.',
      content: 'PRIVATE_TEXT',
    };
    const { instructions } = buildPiPrompt({
      ...input,
      workspace: 'RULE',
      memory: 'MEMORY',
      role: 'ROLE',
      skills: [skill],
    });
    expect(instructions).toMatch(
      /RULE[\s\S]*MEMORY[\s\S]*ROLE[\s\S]*unit-test[\s\S]*ptah_skill_read[\s\S]*<model>[\s\S]*<cwd>/,
    );
    expect(instructions).not.toContain(skill.content);
  });
  it('preserves binding context and reports an actual capacity shortfall', () => {
    expect(
      buildPiPrompt({ ...input, workspace: 'rules '.repeat(5000) })
        .truncatedWorkspace,
    ).toBe(true);
    expect(() => buildPiPrompt({ ...input, loadedWindow: 1025 })).toThrow(
      /exceeds available capacity by \d+ tokens/,
    );
    expect(
      buildPiPrompt({ ...input, memory: 'optional '.repeat(500) })
        .omittedMemory,
    ).toBe(true);
  });
});
