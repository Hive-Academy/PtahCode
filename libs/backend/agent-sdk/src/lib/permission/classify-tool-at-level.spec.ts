import { classifyToolAtLevel } from './classify-tool-at-level';
import { AUTO_EDIT_TOOLS, SAFE_TOOLS } from './permission-tool-classifier';

describe('classifyToolAtLevel', () => {
  it.each([
    ['Read', 'allow', 'allow', 'allow'],
    ['ReadMcpResource', 'allow', 'allow', 'allow'],
    ['mcp__external__run', 'deny', 'ask', 'ask'],
    ['Task', 'deny', 'ask', 'ask'],
    ['Agent', 'deny', 'ask', 'ask'],
    ['Bash', 'deny', 'ask', 'ask'],
    ['AskUserQuestion', 'deny', 'ask', 'ask'],
    ['ExitPlanMode', 'deny', 'ask', 'ask'],
    ['TaskStop', 'deny', 'ask', 'ask'],
    ['Edit', 'deny', 'ask', 'allow'],
    ['unknown', 'deny', 'ask', 'ask'],
  ])('%s at all four levels', (tool, plan, ask, edit) => {
    expect(classifyToolAtLevel('plan', tool)).toBe(plan);
    expect(classifyToolAtLevel('ask', tool)).toBe(ask);
    expect(classifyToolAtLevel('auto-edit', tool)).toBe(edit);
    expect(classifyToolAtLevel('yolo', tool)).toBe('allow');
  });

  it.each(AUTO_EDIT_TOOLS)('inherits auto-edit for %s', (tool) => {
    expect(classifyToolAtLevel('auto-edit', tool)).toBe('allow');
    expect(classifyToolAtLevel('ask', tool)).toBe('ask');
  });

  it.each(SAFE_TOOLS)('checks handler shortcut %s for side effects', (tool) => {
    const changesState = [
      'TodoWrite',
      'EnterPlanMode',
      'KillShell',
      'TaskStop',
      'TaskCreate',
      'TaskUpdate',
      'Skill',
    ].includes(tool);
    expect(classifyToolAtLevel('plan', tool)).toBe(
      changesState ? 'deny' : 'allow',
    );
    expect(classifyToolAtLevel('ask', tool)).toBe(
      changesState ? 'ask' : 'allow',
    );
  });
});
