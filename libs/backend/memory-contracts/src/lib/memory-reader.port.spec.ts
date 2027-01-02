import { workspaceScope } from './memory-reader.port';

describe('workspaceScope', () => {
  it.each([undefined, null, '', '  ', '\t\n'])(
    'returns null for a missing or blank root (%j)',
    (root) => {
      expect(workspaceScope(root)).toBeNull();
    },
  );

  it.each(['/ws/project', 'D:/project', '/ws/with trailing space '])(
    'keeps the root as given (%j)',
    (root) => {
      expect(workspaceScope(root)).toEqual({ kind: 'workspace', root });
    },
  );
});
