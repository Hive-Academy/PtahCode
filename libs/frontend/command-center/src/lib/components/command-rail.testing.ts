import { Component, input, output, signal } from '@angular/core';
import { ArtifactStore, type DisplayDockState } from '@ptah-extension/chat';
import {
  AgentMonitorStore,
  type MonitoredAgent,
  type SubagentRecord,
} from '@ptah-extension/chat-streaming';
import type { ArtifactRecord } from '@ptah-extension/shared';
import type { CommandRailBinding } from './command-live-panel.component';
import { CommandLivePanelComponent } from './command-live-panel.component';
import {
  CommandRailDisplayComponent,
  type RailBindingKind,
  type RailNoneReason,
} from './command-rail-display.component';

/** What the Live stub prints: the bound tab id, or `<kind>:<nodeId>` for other bindings. */
function bindingText(binding: CommandRailBinding): string {
  if (binding.kind === 'tab') return binding.tabId;
  return `${binding.kind}:${binding.nodeId ?? ''}`;
}

/** Stands in for the Live tab so page tests do not boot a full chat view. */
@Component({
  selector: 'ptah-command-live-panel',
  standalone: true,
  template: '<p data-testid="live-target">{{ text(binding()) }}</p>',
})
export class LivePanelStubComponent {
  public readonly binding = input.required<CommandRailBinding>();
  protected readonly text = bindingText;
  public readonly visible = input(true);
  public readonly focused = input(true);
  public readonly hasSession = input(false);
  public readonly reducedMotion = input(false);
  public readonly displayDock = input<DisplayDockState | null>(null);
  public readonly showOrchestrator = output<void>();
  public readonly openLane = output<string>();
  public readonly openSession = output<void>();
}

/** Stands in for the Display tab so page tests do not load the lazy panel. */
@Component({
  selector: 'ptah-command-rail-display',
  standalone: true,
  template: '<p data-testid="display-target">{{ tabId() }}</p>',
})
export class RailDisplayStubComponent {
  public readonly tabId = input<string | null>(null);
  public readonly dock = input<DisplayDockState | null>(null);
  public readonly bindingKind = input<RailBindingKind>('none');
  public readonly noneReason = input<RailNoneReason | null>(null);
  public readonly seenKeys = input<ReadonlySet<string>>(new Set());
  public readonly now = input.required<number>();
  public readonly showOrchestrator = output<void>();
}

/** The monitor signals the page reads to bind SDK subagents and CLI lanes. */
export function agentMonitorStub(): Pick<
  AgentMonitorStore,
  'agents' | 'subagents'
> & {
  readonly agentList: ReturnType<typeof signal<MonitoredAgent[]>>;
  readonly subagentMap: ReturnType<
    typeof signal<ReadonlyMap<string, SubagentRecord>>
  >;
} {
  const agentList = signal<MonitoredAgent[]>([]);
  const subagentMap = signal<ReadonlyMap<string, SubagentRecord>>(new Map());
  return {
    agentList,
    subagentMap,
    agents: agentList.asReadonly() as AgentMonitorStore['agents'],
    subagents: subagentMap.asReadonly(),
  };
}

export function artifactStoreStub(
  records: Record<string, readonly ArtifactRecord[]> = {},
): Pick<ArtifactStore, 'records' | 'lastError'> {
  return {
    records: signal<Readonly<Record<string, readonly ArtifactRecord[]>>>(
      records,
    ),
    lastError: signal<string | null>(null),
  };
}

/** `TestBed.overrideComponent` pieces that swap the rail's heavy children for stubs. */
export const RAIL_STUB_OVERRIDE = {
  remove: [CommandLivePanelComponent, CommandRailDisplayComponent],
  add: [LivePanelStubComponent, RailDisplayStubComponent],
} as const;

export function railStubProviders(
  records: Record<string, readonly ArtifactRecord[]> = {},
) {
  return [{ provide: ArtifactStore, useValue: artifactStoreStub(records) }];
}

/** Provides the page's `AgentMonitorStore` (harnesses with their own monitor skip this). */
export function agentMonitorStubProvider(
  monitor: ReturnType<typeof agentMonitorStub> = agentMonitorStub(),
) {
  return { provide: AgentMonitorStore, useValue: monitor };
}
