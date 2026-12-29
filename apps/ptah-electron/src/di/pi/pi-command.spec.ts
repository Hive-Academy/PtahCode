import { expandPiCommand, type PiDiscoverCommands } from './pi-command';

const root = '/workspace';
const signal = new AbortController().signal;
const project = {
  name: 'orchestrate',
  description: '',
  source: 'command',
  scope: 'project',
  template: '!shell @file $ARGUMENTS',
  model: 'unused',
  allowedTools: ['unused'],
} as const;
const discovery = jest.fn<
  ReturnType<PiDiscoverCommands>,
  Parameters<PiDiscoverCommands>
>();
const skills = { names: ['plugin'], read: jest.fn(async () => 'plugin body') };
const expand = (text: string) =>
  expandPiCommand(text, root, discovery, skills, signal);
beforeEach(() => {
  jest.clearAllMocks();
  discovery.mockResolvedValue({
    success: true,
    commands: [
      { ...project, allowedTools: ['unused'] },
      { ...project, allowedTools: [], scope: 'user', template: 'shadowed' },
      {
        ...project,
        allowedTools: [],
        scope: 'user',
        name: 'user-command',
        template: 'from user',
      },
      {
        ...project,
        allowedTools: [],
        scope: 'builtin',
        source: 'builtin',
        name: 'review',
      },
    ],
  });
});
it('uses discovery order and expands arguments literally without shell or includes', async () => {
  await expect(expand('/orchestrate $&')).resolves.toBe('!shell @file $&');
  await expect(expand('/user-command details')).resolves.toBe(
    'from user\n\ndetails',
  );
  expect(discovery).toHaveBeenCalledWith(root);
  expect(skills.read).not.toHaveBeenCalled();
});
it.each(['/workspace/a.ts crashes', '/etc/hosts?', ' /no.file'])(
  'keeps non-command %s literal',
  async (text) => {
    await expect(expand(text)).resolves.toBe(text);
    expect(discovery).not.toHaveBeenCalled();
  },
);
it('reads a selected plugin skill through the native reader', async () => {
  await expect(expand('/plugin')).resolves.toBe('plugin body');
  expect(skills.read).toHaveBeenCalledWith('plugin', signal);
});
it('refuses unsupported built-ins, unknown commands and failed discovery', async () => {
  await expect(expand('/review')).rejects.toThrow('does not support /review');
  await expect(expand('/missing')).rejects.toThrow(
    /Unknown Pi command.*word before the slash/,
  );
  await expect(expand('literal /missing')).resolves.toBe('literal /missing');
  discovery.mockResolvedValueOnce({ success: false });
  await expect(expand('/plugin')).rejects.toThrow('discovery failed');
  expect(skills.read).not.toHaveBeenCalled();
});
