import { TestBed } from '@angular/core/testing';
import {
  resolveMachineSecurityProfile,
  type MachinePairingSelection,
  type MachineSecurityProfile,
} from '@ptah-extension/shared';
import type { MachineSecurityFlowViewModel } from '../../services/machines-store';
import { MachineWorkspacesStepComponent } from './machine-workspaces-step.component';

type WorkspaceState = MachineSecurityFlowViewModel['workspaces'];

const FIRST = 'ws_000000000001';
const SECOND = 'ws_000000000002';
const THIRD = 'ws_000000000003';
const INVENTORY = {
  status: 'available',
  inventoryId: 'inventory-1',
  draftId: 'draft-1',
  revision: 1,
  workspaces: [
    { workspaceId: FIRST, name: 'App', path: '/srv/app' },
    { workspaceId: SECOND, name: 'Scripts', path: '/srv/scripts' },
  ],
} as const;
const READY: WorkspaceState = {
  inventory: { ...INVENTORY, workspaces: [...INVENTORY.workspaces] },
  selection: null,
};

function render(
  initial = READY,
  profile: MachineSecurityProfile = { preset: 'trusted-lan', overrides: {} },
) {
  const fixture = TestBed.createComponent(MachineWorkspacesStepComponent);
  const root: HTMLElement = fixture.nativeElement;
  let state = initial;
  const setState = (next: WorkspaceState) => {
    state = next;
    fixture.componentRef.setInput('state', next);
    fixture.detectChanges();
  };
  const effective = resolveMachineSecurityProfile(profile).effective;
  fixture.componentRef.setInput('scope', effective.workspaceScope);
  fixture.componentRef.setInput('accessMode', effective.workspaceAccess);
  const selectionChange = jest.fn(
    (selection: MachinePairingSelection | null) => {
      setState({ ...state, selection });
    },
  );
  const refreshRequested = jest.fn();
  const continueRequested = jest.fn();
  fixture.componentInstance.selectionChange.subscribe(selectionChange);
  fixture.componentInstance.refreshRequested.subscribe(refreshRequested);
  fixture.componentInstance.continueRequested.subscribe(continueRequested);
  setState(initial);
  const button = (label: string) => {
    const match = Array.from(root.querySelectorAll('button')).find(
      (element) => element.textContent?.trim() === label,
    );
    if (!match) throw new Error('Missing button ' + label);
    return match;
  };
  const checkboxes = () =>
    Array.from(
      root.querySelectorAll<HTMLInputElement>('input[type="checkbox"]'),
    );
  const review = () =>
    Array.from(
      root.querySelectorAll('[aria-label="Requested workspace IDs"] code'),
      (element) => element.textContent,
    );
  const submitManual = (value: string) => {
    const field = root.querySelector<HTMLInputElement>('input[type="text"]');
    if (!field) throw new Error('Missing workspace ID input');
    field.value = value;
    field.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    button('Add to selection').click();
    fixture.detectChanges();
  };
  return {
    fixture,
    root,
    button,
    setState,
    checkboxes,
    review,
    submitManual,
    selectionChange,
    refreshRequested,
    continueRequested,
  };
}

describe('MachineWorkspacesStepComponent', () => {
  it('starts untouched, reviews exactly the selected IDs and blocks an empty set', () => {
    const view = render();
    const [all, app, scripts] = view.checkboxes();
    expect([all.checked, app.checked, scripts.checked]).toEqual([
      false,
      false,
      false,
    ]);
    expect(view.button('Continue').disabled).toBe(true);
    view.button('Continue').click();
    expect(view.continueRequested).not.toHaveBeenCalled();

    scripts.click();
    expect(view.selectionChange).toHaveBeenLastCalledWith({
      mode: 'selected',
      workspaceIds: [SECOND],
    });
    expect(view.review()).toEqual([SECOND]);
    app.click();
    expect(all.checked).toBe(false);
    expect(view.review()).toEqual([FIRST, SECOND]);
    view.button('Continue').click();
    expect(view.continueRequested).toHaveBeenCalledTimes(1);

    app.click();
    scripts.click();
    expect(view.selectionChange).toHaveBeenLastCalledWith(null);
    expect(view.review()).toEqual([]);
    expect(view.button('Continue').disabled).toBe(true);
  });

  it('requires a fresh explicit All after discovery changes, including an addition', () => {
    const view = render();
    view.checkboxes()[0].click();
    const oldSelection: MachinePairingSelection = {
      mode: 'all',
      inventoryId: INVENTORY.inventoryId,
      workspaceIds: [FIRST, SECOND],
    };
    expect(view.selectionChange).toHaveBeenLastCalledWith(oldSelection);
    expect(view.review()).toEqual([FIRST, SECOND]);
    view.button('Refresh list').click();
    expect(view.refreshRequested).toHaveBeenCalledTimes(1);

    view.fixture.componentRef.setInput('loading', true);
    view.setState({ inventory: null, selection: null });
    expect(view.root.querySelector('ptah-skeleton')).not.toBeNull();
    expect(view.button('Continue').disabled).toBe(true);

    view.fixture.componentRef.setInput('loading', false);
    view.setState({
      inventory: {
        ...INVENTORY,
        inventoryId: 'inventory-2',
        workspaces: [
          ...INVENTORY.workspaces,
          { workspaceId: THIRD, name: 'Docs', path: '/srv/docs' },
        ],
      },
      selection: oldSelection,
    });
    expect(view.checkboxes()[0].checked).toBe(false);
    expect(view.review()).toEqual([]);
    expect(view.button('Continue').disabled).toBe(true);

    view.checkboxes()[0].click();
    expect(view.selectionChange).toHaveBeenLastCalledWith({
      mode: 'all',
      inventoryId: 'inventory-2',
      workspaceIds: [FIRST, SECOND, THIRD],
    });
    expect(view.review()).toEqual([FIRST, SECOND, THIRD]);
    expect(view.button('Continue').disabled).toBe(false);
  });

  it.each(['remote-vps', 'strict'] as const)(
    'honors %s defaults and an explicit All override',
    (preset) => {
      const base = render(READY, { preset, overrides: {} });
      expect(base.checkboxes()[0].disabled).toBe(true);
      base.checkboxes()[0].click();
      expect(base.selectionChange).not.toHaveBeenCalled();
      if (preset === 'strict') {
        expect(base.root.textContent).toContain('Read-only');
        expect(base.root.textContent).toContain(
          'The current grant still allows read/write access.',
        );
      }
      expect(base.root.textContent).toContain(
        'Saved — enforced in a later update',
      );
      const overridden = render(READY, {
        preset,
        overrides: { workspaceScope: 'all-allowed' },
      });
      expect(overridden.checkboxes()[0].disabled).toBe(false);
      overridden.checkboxes()[0].click();
      expect(overridden.selectionChange).toHaveBeenCalledWith({
        mode: 'all',
        inventoryId: INVENTORY.inventoryId,
        workspaceIds: [FIRST, SECOND],
      });
    },
  );

  it('requires canonical IDs in the manual fallback and hides undiscovered All', () => {
    const view = render({
      inventory: { status: 'unavailable', draftId: 'draft-1', revision: 1 },
      selection: null,
    });
    expect(view.root.textContent).toContain('Workspace list unavailable');
    expect(view.checkboxes()).toHaveLength(0);
    expect(view.button('Continue').disabled).toBe(true);
    view.submitManual('/srv/app');
    expect(view.root.querySelector('[role="alert"]')?.textContent).toContain(
      'Enter a registered workspace ID',
    );
    expect(view.selectionChange).not.toHaveBeenCalled();

    view.submitManual(' ' + FIRST + ' ');
    view.submitManual(FIRST);
    expect(view.root.querySelector('[role="alert"]')?.textContent).toContain(
      'already selected',
    );
    view.submitManual(SECOND);
    expect(view.review()).toEqual([FIRST, SECOND]);
    expect(view.selectionChange).toHaveBeenLastCalledWith({
      mode: 'selected',
      workspaceIds: [FIRST, SECOND],
    });
    expect(view.button('Continue').disabled).toBe(false);
    const remove = view.root.querySelector<HTMLButtonElement>(
      'button[aria-label="Remove ' + FIRST + '"]',
    );
    if (!remove) throw new Error('Missing remove action');
    remove.click();
    expect(view.review()).toEqual([SECOND]);
  });

  it('distinguishes stale inventory from an empty list and blocks both', () => {
    const view = render({
      inventory: {
        status: 'stale',
        draftId: INVENTORY.draftId,
        revision: INVENTORY.revision,
      },
      selection: { mode: 'selected', workspaceIds: [FIRST] },
    });
    expect(view.root.textContent).toContain(
      'Refresh the list and confirm the workspaces again',
    );
    expect(view.button('Continue').disabled).toBe(true);
    expect(view.root.querySelector('input')).toBeNull();
    view.fixture.componentRef.setInput('inventoryChanged', true);
    view.setState({ inventory: null, selection: null });
    expect(view.root.textContent).toContain(
      'Workspace list changed or is stale',
    );

    view.setState({
      inventory: { ...INVENTORY, workspaces: [] },
      selection: null,
    });
    expect(view.root.textContent).toContain('No workspaces registered');
    expect(view.root.textContent).not.toContain(
      'Workspace list changed or is stale',
    );
    expect(view.button('Continue').disabled).toBe(true);
  });
});
