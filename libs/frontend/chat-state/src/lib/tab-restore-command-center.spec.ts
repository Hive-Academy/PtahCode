import type { TabState } from '@ptah-extension/chat-types';
import { TabId } from '@ptah-extension/shared';
import { projectTabForPersist, sanitizeRestoredTab } from './tab-persistence';

const baseTab = {
  id: TabId.create(),
  claudeSessionId: null,
  name: 'New Chat',
  title: 'New Chat',
  order: 0,
  status: 'fresh',
  isDirty: false,
  lastActivityAt: 0,
  messages: [],
  streamingState: null,
} as TabState;

describe('Command Center tab marker restore', () => {
  it('persists and restores a valid marker', () => {
    const marker = {
      workspaceId: '/workspace',
      createdAt: 123,
      version: 1,
    } as const;
    const stored = projectTabForPersist({
      ...baseTab,
      commandCenterOrigin: marker,
      commandCenterHandsOn: true,
      commandCenterRoleUnenforced: true,
      commandCenterRolePending: true,
    });
    expect(stored.commandCenterRoleUnenforced).toBeUndefined();
    expect(stored.commandCenterRolePending).toBeUndefined();
    const restored = sanitizeRestoredTab({
      ...stored,
      commandCenterRoleUnenforced: true,
      commandCenterRolePending: true,
    });
    expect(restored.commandCenterRolePending).toBeUndefined();
    expect(restored.commandCenterRoleUnenforced).toBeUndefined();
    expect(restored.commandCenterHandsOn).toBe(true);
    expect(stored.commandCenterOrigin).toEqual(marker);
    expect(sanitizeRestoredTab(stored).commandCenterOrigin).toEqual(marker);
  });

  it.each([
    null,
    {},
    { workspaceId: '', createdAt: 123, version: 1 },
    { workspaceId: '/workspace', createdAt: '123', version: 1 },
    { workspaceId: '/workspace', createdAt: 123, version: 2 },
  ])('drops malformed marker %p', (marker) => {
    const stored = { ...baseTab, commandCenterOrigin: marker } as TabState;
    expect(sanitizeRestoredTab(stored).commandCenterOrigin).toBeUndefined();
  });

  it('leaves an unmarked tab ordinary', () => {
    expect(sanitizeRestoredTab(baseTab).commandCenterOrigin).toBeUndefined();
    expect(sanitizeRestoredTab(baseTab).delegateFirst).toBeUndefined();
  });

  it('persists and restores per-tab delegateFirst only for non-Command-Center tabs', () => {
    const enabled = projectTabForPersist({ ...baseTab, delegateFirst: true });
    expect(enabled.delegateFirst).toBe(true);
    expect(sanitizeRestoredTab(enabled).delegateFirst).toBe(true);

    const disabled = projectTabForPersist({ ...baseTab, delegateFirst: false });
    expect(sanitizeRestoredTab(disabled).delegateFirst).toBe(false);

    const ccTab = projectTabForPersist({
      ...baseTab,
      commandCenterOrigin: {
        workspaceId: '/workspace',
        createdAt: 1,
        version: 1,
      },
      delegateFirst: true,
    });
    expect(sanitizeRestoredTab(ccTab).delegateFirst).toBeUndefined();

    const childTab = projectTabForPersist({
      ...baseTab,
      isChildSession: true,
      delegateFirst: true,
    });
    expect(sanitizeRestoredTab(childTab).isChildSession).toBe(true);
    expect(sanitizeRestoredTab(childTab).delegateFirst).toBeUndefined();
  });
});
