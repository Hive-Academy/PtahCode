import { VSCodeService } from '@ptah-extension/core';
import { TestBed } from '@angular/core/testing';
import {
  LOCAL_PROVIDER_CONFIG_ANSWER,
  createHarness,
} from './integration-harness.testing';

describe('Command Center delegation and status integration', () => {
  afterEach(() => TestBed.resetTestingModule());

  it('uses identical Electron start params for voice and typed drafts', async () => {
    const { fixture, tabs, rpc } = createHarness({ realSender: true });
    jest
      .spyOn(TestBed.inject(VSCodeService), 'isElectron', 'get')
      .mockReturnValue(true);
    const page = fixture.componentInstance.page;
    await page.open();
    tabs.update((items) =>
      items.map((tab) => ({ ...tab, claudeSessionId: '', messages: [] })),
    );
    page.coordinator.chooseCurrentTab();
    for (const source of ['voice', 'text'] as const) {
      expect(await page.submitDraft('Delegate the fix', source)).toBe('sent');
    }
    const starts = rpc.call.mock.calls.filter(
      ([method]) => method === 'chat:start',
    );
    expect(starts).toHaveLength(2);
    expect(starts[0][1]).toMatchObject({
      sessionRole: 'command-center',
      ptahUiFence: true,
      prompt: 'Delegate the fix',
    });
    const firstParams = starts[0][1] as Record<string, unknown>;
    const secondParams = starts[1][1] as Record<string, unknown>;
    expect(firstParams?.clientMessageId).toEqual(
      expect.stringMatching(/^msg_.+/),
    );
    expect(secondParams?.clientMessageId).toEqual(
      expect.stringMatching(/^msg_.+/),
    );
    expect(secondParams?.clientMessageId).not.toBe(
      firstParams?.clientMessageId,
    );
    expect(secondParams).toEqual({
      ...firstParams,
      clientMessageId: secondParams?.clientMessageId,
    });

    fixture.detectChanges();
    const toggle = fixture.nativeElement.querySelector(
      '[aria-label="Hands-on"]',
    ) as HTMLButtonElement;
    for (const enabled of [true, false]) {
      toggle.click();
      fixture.detectChanges();
      expect(await page.submitDraft('Delegate the fix', 'text')).toBe('sent');
      const params = rpc.call.mock.calls
        .filter(([method]) => method === 'chat:start')
        .at(-1)?.[1] as Record<string, unknown>;
      if (enabled) expect(params).not.toHaveProperty('sessionRole');
      else {
        expect(params?.clientMessageId).toEqual(
          expect.stringMatching(/^msg_.+/),
        );
        expect(params?.clientMessageId).not.toBe(firstParams?.clientMessageId);
        expect(params).toEqual({
          ...firstParams,
          clientMessageId: params?.clientMessageId,
        });
      }
    }
    fixture.destroy();
  });

  it('changes Hands-on on the marked tab only while idle', async () => {
    const { fixture, tabs } = createHarness();
    const page = fixture.componentInstance.page;
    await page.open();
    page.coordinator.chooseCurrentTab();
    fixture.detectChanges();
    const toggle = fixture.nativeElement.querySelector(
      '[aria-label="Hands-on"]',
    ) as HTMLButtonElement;
    toggle.click();
    fixture.detectChanges();
    expect(tabs()[0]).toHaveProperty('commandCenterHandsOn', true);
    tabs.update((items) =>
      items.map((tab) => ({ ...tab, status: 'streaming' })),
    );
    fixture.detectChanges();
    expect(toggle.disabled).toBe(true);
    fixture.destroy();
  });

  it('sends a delegated command to the owned chat root', async () => {
    const { fixture, sender } = createHarness();
    const page = fixture.componentInstance.page;
    await page.open();
    page.coordinator.chooseCurrentTab();
    await page.sendCommand('Delegate the fix to a CLI lane');
    expect(sender.send).toHaveBeenCalledTimes(1);
    expect(sender.send.mock.calls[0]?.[1]).not.toHaveProperty(
      'commandCenterStatusContext',
    );
    expect(page.store.sessionStatus()).toBe('running');
    fixture.destroy();
  });

  it('sends a status turn as the plain request with the owned projection on the private context', async () => {
    const { fixture, sender } = createHarness();
    const page = fixture.componentInstance.page;
    await page.open();
    page.coordinator.chooseCurrentTab();
    fixture.detectChanges();
    await page.coordinator.sendStatusTurn('Status');
    const [content, options] = sender.send.mock.calls.at(-1) ?? [];
    expect(content).toBe('Status');
    const context = (options as { commandCenterStatusContext?: string })
      ?.commandCenterStatusContext;
    expect(context).toMatch(
      /^<COMMAND_CENTER_STATUS_CONTEXT>\n[\s\S]*\n<\/COMMAND_CENTER_STATUS_CONTEXT>$/,
    );
    expect(context).toContain('root:22222222-2222-4222-8222-222222222222');
    expect(page.projection().nodes[0]?.id).toBe(
      'root:22222222-2222-4222-8222-222222222222',
    );
    fixture.destroy();
  });

  it('shows owned child and lane states while excluding unrelated work', async () => {
    const { fixture, projectionInput, tabs } = createHarness();
    const page = fixture.componentInstance.page;
    await page.open();
    page.coordinator.chooseCurrentTab();
    tabs.update((items) =>
      items.map((tab, index) =>
        index === 0 ? { ...tab, status: 'streaming' as const } : tab,
      ),
    );
    projectionInput.update((input) => ({
      ...input,
      children: [
        {
          tabId: 'child-tab',
          sessionId: 'child-session',
          parentSessionId: input.rootSessionId,
          state: 'completed',
          name: 'Implementation',
        },
      ],
      agents: [
        {
          agentId: 'lane-1',
          kind: 'cli',
          parentSessionId: 'child-session',
          state: 'failed',
        },
        {
          agentId: 'foreign',
          kind: 'cli',
          parentSessionId: 'other-session',
          state: 'running',
        },
      ],
    }));
    fixture.detectChanges();
    expect(page.projection().nodes.map((node) => node.state)).toEqual(
      expect.arrayContaining(['running', 'completed', 'failed']),
    );
    expect(
      page.projection().nodes.some((node) => node.id.includes('foreign')),
    ).toBe(false);
    expect(fixture.nativeElement.textContent).toContain('Implementation');
    fixture.destroy();
  });

  it('renders all seven lifecycle states with identity, type and parent, and keeps terminal nodes inspectable', async () => {
    const { fixture, projectionInput } = createHarness();
    const page = fixture.componentInstance.page;
    await page.open();
    page.coordinator.chooseCurrentTab();
    // The work list lives behind the rail's Work tab.
    fixture.componentInstance.activeTab.set('work');
    const rootSessionId = page.store.sessionId() ?? '';
    const rootNodeId = `root:${page.store.markedTabId()}`;
    projectionInput.update((input) => ({
      ...input,
      children: (
        ['queued', 'starting', 'running', 'awaiting input'] as const
      ).map((state) => ({
        tabId: `tab-${state}`,
        sessionId: `session-${state}`,
        parentSessionId: rootSessionId,
        state,
        name: `Child ${state}`,
      })),
      agents: [
        {
          agentId: 'done',
          kind: 'cli',
          parentSessionId: rootSessionId,
          state: 'completed',
          displayName: 'Lane completed',
        },
        {
          agentId: 'broken',
          kind: 'sdk',
          parentSessionId: 'session-running',
          state: 'failed',
          displayName: 'Agent failed',
        },
        {
          agentId: 'stopped',
          kind: 'cli',
          parentSessionId: rootSessionId,
          state: 'cancelled',
          displayName: 'Lane cancelled',
        },
      ],
    }));
    fixture.detectChanges();
    const expected = [
      ['Child queued', 'queued', 'child', rootNodeId],
      ['Child starting', 'starting', 'child', rootNodeId],
      ['Child running', 'running', 'child', rootNodeId],
      ['Child awaiting input', 'awaiting input', 'child', rootNodeId],
      ['Lane completed', 'completed', 'agent', rootNodeId],
      ['Agent failed', 'failed', 'agent', 'child:session-running'],
      ['Lane cancelled', 'cancelled', 'agent', rootNodeId],
    ] as const;
    const { nodes, edges } = page.projection();
    const rows: HTMLElement[] = Array.from(
      fixture.nativeElement.querySelectorAll(
        'ptah-command-work-list ul [role="button"]',
      ),
    );
    expect(rows).toHaveLength(expected.length);
    for (const [label, state, kind, parentId] of expected) {
      const node = nodes.find((item) => item.label === label);
      expect(node).toMatchObject({ state, kind, parentId });
      expect(edges).toContainEqual({ fromId: parentId, toId: node?.id });
      const row = rows.find((item) => item.textContent?.includes(label));
      expect(row?.textContent).toContain(state);
    }
    expect(nodes.find((node) => node.label === 'Agent failed')?.agentKind).toBe(
      'sdk',
    );
    rows.find((row) => row.textContent?.includes('Agent failed'))?.click();
    fixture.detectChanges();
    const selected = fixture.nativeElement.querySelector(
      '[aria-label="Selected work"]',
    );
    expect(selected?.textContent).toContain('Agent failed');
    expect(selected?.textContent).toContain('agent');
    expect(selected?.textContent).toContain('failed');
    fixture.destroy();
  });

  it('keeps an owned CLI lane in the visual indicator without speaking a template line for it', async () => {
    const { fixture, projectionInput, rpc, pulses } = createHarness();
    const page = fixture.componentInstance.page;
    await page.open();
    page.coordinator.chooseCurrentTab();
    expect(
      await page.voice['port'].beforeOpenCapture({
        valid: () => true,
        session: { valid: () => true },
      }),
    ).toBe(true);
    page.voice['active'] = true;
    let transcript = 'Status';
    rpc.call.mockImplementation(async (method: string) => {
      // The consent check reads the provider setup before a clip or a reply leaves.
      if (method === 'voice:getProviderConfig')
        return LOCAL_PROVIDER_CONFIG_ANSWER;
      return {
        success: method === 'voice:transcribe',
        data: method === 'voice:transcribe' ? { ok: true, transcript } : null,
      };
    });
    const rootSessionId = page.store.sessionId() ?? '';
    const advance = async (
      state: 'starting' | 'running' | 'completed',
      seq: number,
    ) => {
      projectionInput.update((input) => ({
        ...input,
        agents: [
          {
            agentId: 'owned-lane',
            kind: 'cli',
            parentSessionId: rootSessionId,
            state,
          },
          {
            agentId: 'foreign-lane',
            kind: 'cli',
            parentSessionId: 'other-session',
            state,
          },
        ],
      }));
      fixture.detectChanges();
      await page.voice['onClip']({
        audioBase64: 'AA==',
        mimeType: 'audio/wav',
      });
      pulses.set([
        {
          tabId: page.store.markedTabId() ?? '',
          seq,
          classification: 'success',
          lastAssistantMessage: 'Status.',
        },
      ]);
      fixture.detectChanges();
      await new Promise((resolve) => setTimeout(resolve, 0));
    };
    await advance('starting', 1);
    await advance('running', 2);
    await advance('completed', 3);
    // Positive control: with this setup an ordinary reply is sent for speech,
    // so an empty list of spoken text below is not a pass by default.
    transcript = 'Summarize the result.';
    await page.voice['onClip']({ audioBase64: 'AA==', mimeType: 'audio/wav' });
    expect(await page.voice.finishDraft()).toBe('sent');
    pulses.set([
      {
        tabId: page.store.markedTabId() ?? '',
        seq: 4,
        classification: 'success',
        lastAssistantMessage: 'The change is ready.',
      },
    ]);
    fixture.detectChanges();
    await new Promise((resolve) => setTimeout(resolve, 0));
    const spoken = rpc.call.mock.calls
      .filter(([method]) => method === 'voice:synthesize')
      .map(([, request]) => JSON.stringify(request));
    expect(spoken.join(' ')).toContain('The change is ready');
    expect(spoken.join(' ')).not.toContain('owned-lane');
    expect(spoken.join(' ')).not.toContain('foreign-lane');
    expect(
      page.projection().nodes.some((node) => node.id === 'cli:owned-lane'),
    ).toBe(true);
    expect(
      page.projection().nodes.some((node) => node.id === 'cli:foreign-lane'),
    ).toBe(false);
    fixture.destroy();
  });
});
