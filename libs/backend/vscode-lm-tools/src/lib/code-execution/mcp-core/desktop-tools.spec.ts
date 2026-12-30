import {
  DESKTOP_CAPTURE_REGION_TOOL_NAME,
  DESKTOP_CAPTURE_SCREEN_TOOL_NAME,
  DESKTOP_CAPABILITIES_TOOL_NAME,
  DESKTOP_CLICK_TOOL_NAME,
  DESKTOP_DRAG_TOOL_NAME,
  DESKTOP_LIST_MONITORS_TOOL_NAME,
  DESKTOP_MOVE_POINTER_TOOL_NAME,
  DESKTOP_PRESS_KEYS_TOOL_NAME,
  DESKTOP_SCROLL_TOOL_NAME,
  DESKTOP_TOOL_NAMES,
  DESKTOP_TYPE_TEXT_TOOL_NAME,
  DesktopCapabilitiesInputSchema,
  DesktopCaptureRegionInputSchema,
  DesktopCaptureScreenInputSchema,
  DesktopClickInputSchema,
  DesktopDragInputSchema,
  DesktopListMonitorsInputSchema,
  DesktopMovePointerInputSchema,
  DesktopPressKeysInputSchema,
  DesktopScrollInputSchema,
  DesktopTypeTextInputSchema,
  buildDesktopTools,
  isDesktopGroupEnabled,
  isDesktopTool,
} from './desktop-tools';

describe('desktop-tools', () => {
  it('defines the ten ptah_desktop_* names and identifies them cleanly', () => {
    expect(DESKTOP_TOOL_NAMES).toEqual([
      DESKTOP_CAPABILITIES_TOOL_NAME,
      DESKTOP_LIST_MONITORS_TOOL_NAME,
      DESKTOP_CAPTURE_SCREEN_TOOL_NAME,
      DESKTOP_CAPTURE_REGION_TOOL_NAME,
      DESKTOP_MOVE_POINTER_TOOL_NAME,
      DESKTOP_CLICK_TOOL_NAME,
      DESKTOP_SCROLL_TOOL_NAME,
      DESKTOP_DRAG_TOOL_NAME,
      DESKTOP_PRESS_KEYS_TOOL_NAME,
      DESKTOP_TYPE_TEXT_TOOL_NAME,
    ]);
    for (const name of DESKTOP_TOOL_NAMES) {
      expect(isDesktopTool(name)).toBe(true);
    }
    expect(isDesktopTool('ptah_browser_click')).toBe(false);
    expect(isDesktopTool('ptah_desktop_unknown')).toBe(false);
  });

  it('enables the desktop group only when desktopControlEnabled is strictly true and desktop is not disabled', () => {
    expect(isDesktopGroupEnabled({})).toBe(false);
    expect(isDesktopGroupEnabled({ desktopControlEnabled: false })).toBe(false);
    expect(
      isDesktopGroupEnabled({
        desktopControlEnabled: 'true' as unknown as boolean,
      }),
    ).toBe(false);
    expect(
      isDesktopGroupEnabled({
        desktopControlEnabled: 1 as unknown as boolean,
      }),
    ).toBe(false);
    expect(isDesktopGroupEnabled({ disabledMcpNamespaces: ['git'] })).toBe(
      false,
    );
    expect(
      isDesktopGroupEnabled({
        desktopControlEnabled: true,
        disabledMcpNamespaces: ['desktop'],
      }),
    ).toBe(false);
    expect(
      isDesktopGroupEnabled({
        desktopControlEnabled: true,
        disabledMcpNamespaces: ['git'],
      }),
    ).toBe(true);
  });

  it('builds strict JSON schemas, annotations, and coordinate-space guidance', () => {
    const tools = buildDesktopTools();
    expect(tools).toHaveLength(10);

    for (const tool of tools) {
      expect(tool.inputSchema.type).toBe('object');
      expect(tool.inputSchema.additionalProperties).toBe(false);
    }

    const byName = new Map(tools.map((t) => [t.name, t]));
    for (const readOnlyName of DESKTOP_TOOL_NAMES.slice(0, 4)) {
      expect(byName.get(readOnlyName)?.annotations).toEqual({
        readOnlyHint: true,
      });
    }
    for (const destructiveName of DESKTOP_TOOL_NAMES.slice(4)) {
      expect(byName.get(destructiveName)?.annotations).toEqual({
        destructiveHint: true,
      });
    }

    for (const coordTool of [
      DESKTOP_LIST_MONITORS_TOOL_NAME,
      DESKTOP_CAPTURE_REGION_TOOL_NAME,
      DESKTOP_MOVE_POINTER_TOOL_NAME,
      DESKTOP_DRAG_TOOL_NAME,
    ]) {
      expect(byName.get(coordTool)?.description).toContain('logical');
    }

    const captureScreenProps = byName.get(DESKTOP_CAPTURE_SCREEN_TOOL_NAME)
      ?.inputSchema.properties as {
      monitorId?: { pattern?: string };
    };
    expect(captureScreenProps.monitorId?.pattern).toBe('^m[0-9a-f]{8}$');

    for (const tool of tools) {
      expect(tool.description).not.toMatch(/\bm0\b|\bm15\b/);
    }

    const typeTextDescription = byName.get(
      DESKTOP_TYPE_TEXT_TOOL_NAME,
    )?.description;
    expect(typeTextDescription).toContain(
      'Never put secrets into text: verified Ptah sinks mask the value, but the raw SDK transcript may keep the text that the model writes.',
    );
    expect(typeTextDescription).not.toContain(
      'Ptah stores keep a redacted marker.',
    );
    expect(typeTextDescription).not.toContain(
      'Typed text is recorded in session history.',
    );

    const pressKeysDescription = byName.get(
      DESKTOP_PRESS_KEYS_TOOL_NAME,
    )?.description;
    expect(pressKeysDescription).toContain(
      'Never put secrets into keys: verified Ptah sinks mask the value, but the raw SDK transcript may keep the text that the model writes.',
    );
    for (const tool of tools) {
      expect(tool.description).not.toContain('Ptah stores');
    }
  });

  it('validates strict schemas and enforces parameter bounds', () => {
    expect(DesktopCapabilitiesInputSchema.safeParse({}).success).toBe(true);
    expect(DesktopCapabilitiesInputSchema.safeParse({ extra: 1 }).success).toBe(
      false,
    );
    expect(DesktopListMonitorsInputSchema.safeParse({}).success).toBe(true);

    expect(
      DesktopCaptureScreenInputSchema.safeParse({ monitorId: 'm00000000' })
        .success,
    ).toBe(true);
    expect(
      DesktopCaptureScreenInputSchema.safeParse({ monitorId: 'mfe31c937' })
        .success,
    ).toBe(true);
    for (const invalidId of [
      'm0',
      'm15',
      'm0000000',
      'm000000000',
      'm0000000g',
      'M00000000',
      'SECRET42',
    ]) {
      expect(
        DesktopCaptureScreenInputSchema.safeParse({ monitorId: invalidId })
          .success,
      ).toBe(false);
    }

    expect(
      DesktopCaptureRegionInputSchema.safeParse({
        monitorId: 'mfe31c937',
        x: -100,
        y: 0,
        width: 100,
        height: 50,
      }).success,
    ).toBe(true);
    expect(
      DesktopCaptureRegionInputSchema.safeParse({
        monitorId: 'mfe31c937',
        x: 0,
        y: 0,
        width: 0,
        height: 50,
      }).success,
    ).toBe(false);

    expect(
      DesktopMovePointerInputSchema.safeParse({ x: 10, y: -20 }).success,
    ).toBe(true);
    expect(
      DesktopMovePointerInputSchema.safeParse({ x: Number.NaN, y: 0 }).success,
    ).toBe(false);

    const parsedClick = DesktopClickInputSchema.parse({});
    expect(parsedClick).toEqual({ button: 'left', clickCount: 1 });
    expect(DesktopClickInputSchema.safeParse({ clickCount: 4 }).success).toBe(
      false,
    );

    expect(
      DesktopScrollInputSchema.safeParse({ deltaX: 0, deltaY: 0 }).success,
    ).toBe(false);
    expect(DesktopScrollInputSchema.parse({ deltaY: -120 })).toEqual({
      deltaX: 0,
      deltaY: -120,
    });
    expect(DesktopScrollInputSchema.safeParse({ deltaX: 10_001 }).success).toBe(
      false,
    );

    expect(
      DesktopDragInputSchema.safeParse({
        path: [{ x: 0, y: 0 }],
      }).success,
    ).toBe(false);
    expect(
      DesktopDragInputSchema.safeParse({
        path: [
          { x: 0, y: 0, extra: 1 },
          { x: 10, y: 10 },
        ],
      }).success,
    ).toBe(false);
    expect(
      DesktopDragInputSchema.parse({
        path: [
          { x: 0, y: 0 },
          { x: 10, y: 10 },
        ],
      }),
    ).toEqual({
      button: 'left',
      path: [
        { x: 0, y: 0 },
        { x: 10, y: 10 },
      ],
    });

    expect(
      DesktopPressKeysInputSchema.safeParse({ keys: ['a', 'a'] }).success,
    ).toBe(false);
    expect(DesktopPressKeysInputSchema.safeParse({ keys: [] }).success).toBe(
      false,
    );
    expect(
      DesktopPressKeysInputSchema.safeParse({ keys: ['Control', 'c'] }).success,
    ).toBe(true);

    expect(DesktopTypeTextInputSchema.safeParse({ text: '' }).success).toBe(
      false,
    );
    expect(
      DesktopTypeTextInputSchema.safeParse({ text: 'abc\0def' }).success,
    ).toBe(false);
    expect(
      DesktopTypeTextInputSchema.safeParse({ text: 'hello' }).success,
    ).toBe(true);
    expect(DesktopClickInputSchema.safeParse(null).success).toBe(false);
    expect(DesktopCapabilitiesInputSchema.safeParse(null).success).toBe(false);
  });
});
