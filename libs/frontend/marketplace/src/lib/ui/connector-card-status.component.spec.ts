/** ConnectorCardStatusComponent specs: the [card-status] content of a connector card. */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Component, signal } from '@angular/core';
import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { PTAH_CONNECTORS, type PtahConnector } from '@ptah-extension/shared';

import {
  connectorCardState,
  type ConnectorCardInput,
  type ConnectorCardState,
} from './connector-card-state';
import { ConnectorCardStatusComponent } from './connector-card-status.component';

function connectorById(id: string): PtahConnector {
  const found = PTAH_CONNECTORS.find((c) => c.id === id);
  if (!found) throw new Error(`Catalog entry '${id}' is missing`);
  return found;
}

const SENTRY = connectorById('sentry'); // oauth-dcr, devops

const input = (
  overrides: Partial<ConnectorCardInput> = {},
): ConnectorCardInput => ({
  status: 'not-connected',
  busy: false,
  ...overrides,
});

@Component({
  standalone: true,
  imports: [ConnectorCardStatusComponent],
  template: `
    <ptah-connector-card-status
      [card]="card()"
      (dismissError)="dismissals = dismissals + 1"
    />
  `,
})
class HostComponent {
  public readonly card = signal<ConnectorCardState>(
    connectorCardState(SENTRY, input()),
  );
  public dismissals = 0;
}

describe('ConnectorCardStatusComponent', () => {
  let fixture: ComponentFixture<HostComponent>;
  let host: HostComponent;

  const q = (testId: string): HTMLElement | null =>
    (fixture.nativeElement as HTMLElement).querySelector(
      `[data-testid="${testId}"]`,
    );
  const show = (
    connector: PtahConnector,
    overrides: Partial<ConnectorCardInput>,
  ): void => {
    host.card.set(connectorCardState(connector, input(overrides)));
    fixture.detectChanges();
  };

  beforeEach(() => {
    TestBed.configureTestingModule({
      imports: [HostComponent],
    });
    fixture = TestBed.createComponent(HostComponent);
    host = fixture.componentInstance;
    fixture.detectChanges();
  });

  afterEach(() => TestBed.resetTestingModule());

  it('renders the pill and the reason', () => {
    show(SENTRY, {
      status: 'error',
      detail: 'The server reported an error.',
    });
    expect(q('status-pill')?.getAttribute('data-status')).toBe('failed');
    expect(q('connector-card-detail')?.textContent).toContain(
      'The server reported an error.',
    );
  });

  it('renders the in-flight line as a status', () => {
    show(SENTRY, { busy: true });
    const activity = q('connector-card-activity');
    expect(activity?.getAttribute('role')).toBe('status');
    expect(activity?.getAttribute('data-activity')).toBe('busy');
    expect(activity?.textContent).toContain('Working');
  });

  it('renders the action error as an alert whose Dismiss emits', () => {
    show(SENTRY, { error: 'Consent was denied' });
    const alert = q('connector-card-error');
    expect(alert?.getAttribute('role')).toBe('alert');
    expect(alert?.textContent).toContain('Consent was denied');
    q('connector-card-error-dismiss')?.click();
    expect(host.dismissals).toBe(1);
  });

  it('does not use innerHTML in the component source', () => {
    const source = readFileSync(
      join(__dirname, 'connector-card-status.component.ts'),
      'utf8',
    );
    expect(source).not.toMatch(/innerHTML/i);
  });
});
