import {
  acpFrameNamesTool,
  DESKTOP_REDACTED_TEXT,
  isDesktopControlToolName,
  isDesktopSecretTool,
  isUnresolvedAcpWrapper,
  maskAcpWrapperArguments,
  maskUnresolvedAcpWrapper,
  DESKTOP_WRAPPER_NOTE_KEY,
  maskAcpDesktopFields,
  redactAcpDesktopInput,
  redactDesktopToolInput,
  acpDesktopFrameEvidence,
  resolveAcpDesktopSecretTool,
} from './desktop-control-redaction';
import { bindDesktopGrantActivityProbe } from './desktop-grant-activity';

const SENTINEL = 'SENTINEL-hunter2-xyz';

describe('redactDesktopToolInput', () => {
  it('defines DESKTOP_REDACTED_TEXT as [redacted]', () => {
    expect(DESKTOP_REDACTED_TEXT).toBe('[redacted]');
  });

  it.each([
    'ptah_desktop_type_text',
    'mcp__ptah__ptah_desktop_type_text',
    'ptah/ptah_desktop_type_text',
    'ptah.ptah_desktop_type_text',
    'ptah:ptah_desktop_type_text',
    'ptah/ptah-desktop-type-text',
  ])(
    'redacts text and drops/redacts extra fields for %s without mutating',
    (toolName) => {
      expect(isDesktopSecretTool(toolName)).toBe(true);
      expect(isDesktopControlToolName(toolName)).toBe(true);
      const original = Object.freeze({
        text: SENTINEL,
        entry: 'agent',
        extraSecret: SENTINEL,
        [SENTINEL]: 1,
      });
      const result = redactDesktopToolInput(toolName, original);

      expect(result).not.toBe(original);
      expect(result).toEqual({
        text: DESKTOP_REDACTED_TEXT,
        entry: 'agent',
        redacted: DESKTOP_REDACTED_TEXT,
      });
      expect(JSON.stringify(result)).not.toContain(SENTINEL);
      expect(original.text).toBe(SENTINEL);
    },
  );

  it('preserves user-secret and user-handoff entry when text is absent and redacts invalid entry values', () => {
    expect(
      redactDesktopToolInput('ptah_desktop_type_text', {
        entry: 'user-secret',
      }),
    ).toEqual({ entry: 'user-secret' });

    expect(
      redactDesktopToolInput('ptah_desktop_type_text', {
        entry: 'user-handoff',
      }),
    ).toEqual({ entry: 'user-handoff' });

    expect(
      redactDesktopToolInput('ptah_desktop_type_text', {
        entry: SENTINEL,
      }),
    ).toEqual({ entry: DESKTOP_REDACTED_TEXT });
  });

  it.each([
    'ptah_desktop_press_keys',
    'mcp__ptah__ptah_desktop_press_keys',
    'ptah/ptah_desktop_press_keys',
    'ptah.ptah_desktop_press_keys',
    'ptah:ptah_desktop_press_keys',
    'ptah:ptah-desktop-press-keys',
  ])(
    'replaces the whole keys value with DESKTOP_REDACTED_TEXT when any entry is not in the explicit named-key allowlist for %s',
    (toolName) => {
      for (const disallowed of [
        'SECRET42',
        'a',
        'Z',
        '5',
        '!',
        ' ',
        'Space',
        'ＳＥＣＲＥＴ',
        '😀',
        '𐍈',
        '\ud83d',
        'e\u0301',
        '👨‍👩‍👧‍👦',
      ]) {
        const originalKeys = Object.freeze(['Control', disallowed, 'Enter']);
        const original = Object.freeze({ keys: originalKeys });

        const result = redactDesktopToolInput(toolName, original);

        expect(result).not.toBe(original);
        expect(result).toEqual({ keys: DESKTOP_REDACTED_TEXT });
        expect(originalKeys).toContain(disallowed);
      }

      expect(redactDesktopToolInput(toolName, { keys: ['SECRET42'] })).toEqual({
        keys: DESKTOP_REDACTED_TEXT,
      });
      expect(
        redactDesktopToolInput(toolName, { keys: ['ＳＥＣＲＥＴ'] }),
      ).toEqual({ keys: DESKTOP_REDACTED_TEXT });
    },
  );

  it('keeps explicit allowlisted W3C named keys visible when all entries are allowlisted', () => {
    const original = {
      keys: [
        'Control',
        'Shift',
        'Enter',
        'Tab',
        'ArrowLeft',
        'F1',
        'F24',
        'CapsLock',
      ],
    };
    const result = redactDesktopToolInput('ptah_desktop_press_keys', original);

    expect(result).not.toBe(original);
    expect(result).toEqual({
      keys: [
        'Control',
        'Shift',
        'Enter',
        'Tab',
        'ArrowLeft',
        'F1',
        'F24',
        'CapsLock',
      ],
    });
    expect(result['keys']).not.toBe(original.keys);
  });

  it('redacts invalid payloads (non-array keys, non-string text, non-object inputs, extra fields, huge strings)', () => {
    const huge = 'S'.repeat(50_000) + SENTINEL;
    expect(
      JSON.stringify(
        redactDesktopToolInput('ptah_desktop_press_keys', {
          keys: SENTINEL,
          [SENTINEL]: SENTINEL,
        }),
      ),
    ).not.toContain(SENTINEL);
    expect(
      redactDesktopToolInput('ptah_desktop_press_keys', { keys: SENTINEL }),
    ).toEqual({ keys: DESKTOP_REDACTED_TEXT });
    expect(
      redactDesktopToolInput('ptah_desktop_press_keys', {
        keys: ['Control', huge],
      }),
    ).toEqual({ keys: DESKTOP_REDACTED_TEXT });
    expect(
      redactDesktopToolInput('ptah_desktop_press_keys', {
        keys: [SENTINEL],
      }),
    ).toEqual({ keys: DESKTOP_REDACTED_TEXT });

    expect(
      redactDesktopToolInput('ptah_desktop_press_keys', {
        keys: ['Control', { secret: SENTINEL }],
      }),
    ).toEqual({ keys: DESKTOP_REDACTED_TEXT });

    expect(
      redactDesktopToolInput('ptah_desktop_type_text', { text: [SENTINEL] }),
    ).toEqual({ text: DESKTOP_REDACTED_TEXT });
    expect(
      redactDesktopToolInput('ptah_desktop_type_text', { text: huge }),
    ).toEqual({ text: DESKTOP_REDACTED_TEXT });

    expect(redactDesktopToolInput('ptah_desktop_type_text', SENTINEL)).toEqual({
      text: DESKTOP_REDACTED_TEXT,
    });

    expect(
      redactDesktopToolInput('ptah_desktop_press_keys', [SENTINEL]),
    ).toEqual({ keys: DESKTOP_REDACTED_TEXT });

    expect(
      redactDesktopToolInput('ptah_desktop_type_text', new Date()),
    ).toEqual({ text: DESKTOP_REDACTED_TEXT });
  });

  it('returns the exact same reference for other tools, foreign prefixes, and partial/case variants', () => {
    const bashInput = { command: 'echo hello', text: SENTINEL };
    expect(redactDesktopToolInput('Bash', bashInput)).toBe(bashInput);
    expect(
      redactDesktopToolInput('mcp__ptah__ptah_desktop_click', bashInput),
    ).toBe(bashInput);
    expect(
      redactDesktopToolInput('mcp__other__ptah_desktop_type_text', bashInput),
    ).toBe(bashInput);
    expect(
      redactDesktopToolInput('other/ptah_desktop_type_text', bashInput),
    ).toBe(bashInput);
    expect(
      redactDesktopToolInput('ptah/ptah/ptah_desktop_type_text', bashInput),
    ).toBe(bashInput);
    expect(redactDesktopToolInput('ptah_desktop_type_text_v2', bashInput)).toBe(
      bashInput,
    );
    expect(redactDesktopToolInput('PTAH_DESKTOP_TYPE_TEXT', bashInput)).toBe(
      bashInput,
    );
    expect(isDesktopSecretTool('mcp__other__ptah_desktop_type_text')).toBe(
      false,
    );
    expect(isDesktopSecretTool('mcp__ptah__ptah_desktop_click')).toBe(false);
    expect(isDesktopControlToolName('mcp__ptah__ptah_desktop_click')).toBe(
      true,
    );
  });

  it('never throws on null, undefined, revoked proxy, or throwing getters', () => {
    expect(redactDesktopToolInput('ptah_desktop_type_text', null)).toEqual({
      text: DESKTOP_REDACTED_TEXT,
    });
    expect(redactDesktopToolInput('ptah_desktop_type_text', undefined)).toEqual(
      { text: DESKTOP_REDACTED_TEXT },
    );
    expect(redactDesktopToolInput('ptah_desktop_press_keys', null)).toEqual({
      keys: DESKTOP_REDACTED_TEXT,
    });
    expect(
      redactDesktopToolInput('ptah_desktop_press_keys', undefined),
    ).toEqual({ keys: DESKTOP_REDACTED_TEXT });
    expect(
      redactDesktopToolInput(null as unknown as string, { text: SENTINEL }),
    ).toEqual({ text: SENTINEL });

    const { proxy, revoke } = Proxy.revocable({}, {});
    revoke();
    expect(() =>
      redactDesktopToolInput('ptah_desktop_type_text', proxy),
    ).not.toThrow();
    expect(redactDesktopToolInput('ptah_desktop_type_text', proxy)).toEqual({
      text: DESKTOP_REDACTED_TEXT,
    });

    const hostile: Record<string, unknown> = {};
    Object.defineProperty(hostile, 'text', {
      enumerable: true,
      get() {
        throw new Error('boom');
      },
    });
    expect(() =>
      redactDesktopToolInput('ptah_desktop_type_text', hostile),
    ).not.toThrow();
    expect(redactDesktopToolInput('ptah_desktop_type_text', hostile)).toEqual({
      text: DESKTOP_REDACTED_TEXT,
    });
  });

  it('resolves and redacts ACP call_mcp_tool wrappers by ServerName and ToolName without matching foreign servers', () => {
    const resolved = resolveAcpDesktopSecretTool({
      title: 'Run tool',
      name: 'call_mcp_tool',
      input: {
        ServerName: 'ptah_lane',
        ToolName: 'ptah_desktop_type_text',
        Arguments: { text: SENTINEL },
      },
    });
    expect(resolved).toBe('mcp__ptah__ptah_desktop_type_text');
    expect(
      redactAcpDesktopInput(resolved ?? '', {
        ServerName: 'ptah_lane',
        ToolName: 'ptah_desktop_type_text',
        Arguments: JSON.stringify({ text: SENTINEL }),
      }),
    ).toEqual({ text: DESKTOP_REDACTED_TEXT });

    expect(
      resolveAcpDesktopSecretTool({
        title: 'Run tool',
        name: 'call_mcp_tool',
        input: {
          ServerName: 'other_server',
          ToolName: 'ptah_desktop_type_text',
          Arguments: { text: SENTINEL },
        },
      }),
    ).toBeUndefined();
  });

  const SERVERS = ['ptah_lane', 'PTAH_LANE', '"ptah_lane"', 'ptah'];
  const PREFIXES = [
    '',
    'ptah/',
    'mcp__ptah__',
    'mcp__ptah__ptah/',
    'mcp_ptah_lane_',
    'ptah_lane/',
  ];
  it.each(
    SERVERS.flatMap((server) => PREFIXES.map((prefix) => [server, prefix])),
  )(
    'R4: resolves server %s with ToolName prefix "%s" to one canonical identity',
    (server, prefix) => {
      for (const [tool, args, masked] of [
        [
          'ptah_desktop_type_text',
          { text: SENTINEL },
          { text: DESKTOP_REDACTED_TEXT },
        ],
        [
          'ptah_desktop_press_keys',
          { keys: ['Control', 'x'] },
          { keys: DESKTOP_REDACTED_TEXT },
        ],
      ] as const) {
        const input = {
          ServerName: server,
          ToolName: `${prefix}${tool}`,
          Arguments: args,
        };
        const identity = resolveAcpDesktopSecretTool({
          title: 'Run tool',
          input,
        });
        expect(identity).toBe(`mcp__ptah__${tool}`);
        expect(redactAcpDesktopInput(identity ?? '', input)).toEqual(masked);
      }
    },
  );

  it('R5: a conflicting title or presentation name does not hide a trusted ToolName, in object or JSON text form', () => {
    const wrapper = {
      ServerName: 'ptah_lane',
      ToolName: 'ptah_desktop_type_text',
      Arguments: JSON.stringify({ text: SENTINEL }),
    };
    for (const input of [
      wrapper,
      JSON.stringify(wrapper),
      JSON.stringify(JSON.stringify(wrapper)),
    ]) {
      const identity = resolveAcpDesktopSecretTool({
        title: 'MCP Tool other',
        name: 'call_mcp_tool',
        presentationToolName: 'mcp__ptah__other',
        input,
      });
      expect(identity).toBe('mcp__ptah__ptah_desktop_type_text');
      expect(redactAcpDesktopInput(identity ?? '', input)).toEqual({
        text: DESKTOP_REDACTED_TEXT,
      });
    }
  });

  it('R5: leaves foreign servers and ordinary `tool` arguments alone', () => {
    expect(
      resolveAcpDesktopSecretTool({
        title: 'MCP Tool ptah_desktop_type_text',
        name: 'call_mcp_tool',
        input: JSON.stringify({
          ServerName: 'github',
          ToolName: 'ptah_desktop_type_text',
        }),
      }),
    ).toBeUndefined();
    expect(
      resolveAcpDesktopSecretTool({
        title: 'Describe tool',
        name: 'describe_tool',
        input: { tool: 'ptah_desktop_type_text' },
      }),
    ).toBeUndefined();
  });

  it('R11: generic tool and arguments fields name a desktop tool only with wrapper evidence', () => {
    const input = {
      tool: 'ptah_desktop_type_text',
      arguments: { path: 'a' },
    };
    for (const name of ['mcp_foreign_write', 'write_file', undefined]) {
      expect(resolveAcpDesktopSecretTool({ name, input })).toBeUndefined();
    }
    const desktop = 'mcp__ptah__ptah_desktop_type_text';
    for (const name of ['call_mcp_tool', 'use_tool', 'tool_call']) {
      expect(resolveAcpDesktopSecretTool({ name, input })).toBe(desktop);
    }
    expect(
      resolveAcpDesktopSecretTool({
        title: 'Run tool',
        input: { ...input, serverName: 'ptah' },
      }),
    ).toBe(desktop);
  });

  it('R11: a fixed MCP label is reported beside the masked arguments, and a fixed desktop label masks', () => {
    const input = {
      ServerName: 'ptah_lane',
      ToolName: 'ptah_desktop_type_text',
      Arguments: { path: 'a' },
    };
    const desktop = 'mcp__ptah__ptah_desktop_type_text';
    for (const labels of [
      { name: 'mcp_foreign_write' },
      { title: 'Run mcp_foreign_write' },
      { name: 'call_mcp_tool', title: 'Run mcp_foreign_write' },
    ]) {
      expect(resolveAcpDesktopSecretTool({ ...labels, input })).toBe(desktop);
      expect(acpDesktopFrameEvidence({ ...labels, input })).toEqual({
        desktopTool: desktop,
        foreignTool: 'mcp_foreign_write',
      });
    }
    for (const labels of [
      { name: 'mcp_ptah_lane_ptah_desktop_type_text' },
      { title: 'Run mcp_ptah_lane_ptah_desktop_type_text' },
      { title: 'MCP Tool ptah_desktop_type_text' },
    ]) {
      const call = { ...labels, input: { tool: 'other', arguments: {} } };
      expect(acpDesktopFrameEvidence(call)).toEqual({ desktopTool: desktop });
    }
    expect(
      acpDesktopFrameEvidence({
        name: 'mcp_foreign_write',
        input: { path: 'a' },
      }),
    ).toEqual({ foreignTool: 'mcp_foreign_write' });
  });

  it('F4: toolName or ToolName with arguments or Arguments is desktop evidence, also beside a foreign label', () => {
    const desktop = 'mcp__ptah__ptah_desktop_type_text';
    for (const toolKey of ['toolName', 'ToolName']) {
      for (const argsKey of ['arguments', 'Arguments']) {
        const input = {
          [toolKey]: 'ptah_desktop_type_text',
          [argsKey]: { text: 'SECRET42' },
        };
        const call = { title: 'Calling tool', input };
        expect(acpDesktopFrameEvidence(call)).toEqual({ desktopTool: desktop });
        const foreign = { ...call, name: 'mcp_other_deploy' };
        expect(resolveAcpDesktopSecretTool(foreign)).toBe(desktop);
        expect(acpDesktopFrameEvidence(foreign)).toEqual({
          desktopTool: desktop,
          foreignTool: 'mcp_other_deploy',
        });
      }
    }
  });

  it('frame evidence keeps the desktop tool and a foreign label of the same frame', () => {
    const desktop = 'mcp__ptah__ptah_desktop_type_text';
    const wrapper = {
      ServerName: 'ptah',
      ToolName: 'ptah_desktop_type_text',
      Arguments: { text: 'x' },
    };
    for (const call of [
      { title: 'MCP Tool ptah_desktop_type_text' },
      { name: 'mcp_ptah_lane_ptah_desktop_type_text' },
      { name: 'call_mcp_tool', input: wrapper },
      { title: 'Run tool', input: wrapper },
    ]) {
      expect(acpDesktopFrameEvidence(call)).toEqual({ desktopTool: desktop });
    }
    expect(
      acpDesktopFrameEvidence({
        title: 'MCP Tool ptah_desktop_type_text',
        name: 'mcp_ptah_lane_call_mcp_tool',
      }),
    ).toEqual({
      desktopTool: desktop,
      foreignTool: 'mcp_ptah_lane_call_mcp_tool',
    });
    expect(acpDesktopFrameEvidence({ name: 'mcp_other_deploy' })).toEqual({
      foreignTool: 'mcp_other_deploy',
    });
  });

  it.each([
    ['call_mcp_tool', 'mcp_other_deploy'],
    ['call_mcp_tool', 'mcp_ptah_lane_call_mcp_tool'],
    ['mcp_other_deploy', 'mcp_other_deploy'],
  ])(
    'r7-1/r7-2: a Ptah wrapper beside the label %s / %s masks the typed text and keeps the label',
    (title, name) => {
      const input = {
        ServerName: 'ptah_lane',
        ToolName: 'ptah_desktop_type_text',
        Arguments: { text: 'SECRET42' },
      };
      const desktop = 'mcp__ptah__ptah_desktop_type_text';
      for (const sent of [input, JSON.stringify(input)]) {
        const call = { title, name, input: sent };
        expect(acpDesktopFrameEvidence(call)).toEqual({
          desktopTool: desktop,
          foreignTool: name,
        });
        expect(resolveAcpDesktopSecretTool(call)).toBe(desktop);
        expect(redactAcpDesktopInput(desktop, sent)).toEqual({
          text: DESKTOP_REDACTED_TEXT,
        });
      }
    },
  );

  it('a foreign server, or ordinary arguments, beside a foreign label is no desktop evidence', () => {
    for (const input of [
      { ServerName: 'github', ToolName: 'ptah_desktop_type_text' },
      { tool: 'ptah_desktop_type_text', arguments: { path: 'a' } },
    ]) {
      expect(
        acpDesktopFrameEvidence({ name: 'mcp_other_deploy', input }),
      ).toEqual({ foreignTool: 'mcp_other_deploy' });
    }
  });
});

describe('Grok use_tool calls', () => {
  const desktop = 'mcp__ptah__ptah_desktop_type_text';
  const keysTool = 'mcp__ptah__ptah_desktop_press_keys';

  it.each([
    'ptah__ptah_desktop_type_text',
    'ptah__ptah_desktop_press_keys',
    'ptah_lane__ptah_desktop_type_text',
    'mcp__ptah_lane__ptah_desktop_press_keys',
  ])('recognises the Ptah server prefix of %s', (toolName) => {
    expect(isDesktopSecretTool(toolName)).toBe(true);
    expect(isDesktopControlToolName(toolName)).toBe(true);
  });

  it('keeps names that only look like the ptah__ prefix unmasked', () => {
    const input = { text: SENTINEL };
    for (const toolName of [
      'ptah__ptah_agent_list',
      'ptah__ptah__ptah_desktop_type_text',
      'ptah___ptah_desktop_type_text',
      'ptah__desktop_type_text',
      'other__ptah_desktop_type_text',
    ]) {
      expect(isDesktopSecretTool(toolName)).toBe(false);
      expect(redactDesktopToolInput(toolName, input)).toBe(input);
    }
  });

  it.each([
    ['ptah__ptah_desktop_type_text', desktop],
    ['ptah_lane__ptah_desktop_type_text', desktop],
    ['PTAH__ptah_desktop_press_keys', keysTool],
  ])('names the desktop tool from the ACP title %s', (title, expected) => {
    expect(acpDesktopFrameEvidence({ title })).toEqual({
      desktopTool: expected,
    });
  });

  it('names the desktop tool from tool_name on the first use_tool frame', () => {
    const input = {
      tool_name: 'ptah__ptah_desktop_type_text',
      tool_input: { text: SENTINEL },
    };
    for (const sent of [input, JSON.stringify(input)]) {
      expect(
        acpDesktopFrameEvidence({ title: 'use_tool', input: sent }),
      ).toEqual({ desktopTool: desktop });
      expect(redactAcpDesktopInput(desktop, sent)).toEqual({
        text: DESKTOP_REDACTED_TEXT,
      });
    }
  });

  it('treats tool_name with tool_input as wrapper evidence without a wrapper label', () => {
    const input = {
      variant: 'UseTool',
      tool_name: 'ptah__ptah_desktop_press_keys',
      tool_input: { keys: ['Enter', SENTINEL] },
    };
    expect(acpDesktopFrameEvidence({ title: 'Calling tool', input })).toEqual({
      desktopTool: keysTool,
    });
    expect(redactAcpDesktopInput(keysTool, input)).toEqual({
      keys: DESKTOP_REDACTED_TEXT,
    });
    expect(
      redactAcpDesktopInput(keysTool, {
        ...input,
        tool_input: { keys: ['Enter'] },
      }),
    ).toEqual({ keys: ['Enter'] });
  });

  it.each([
    ['toolName with toolInput', 'toolName', 'toolInput'],
    ['tool-name with tool-input', 'tool-name', 'tool-input'],
    ['Tool_Name with Tool-Input', 'Tool_Name', 'Tool-Input'],
  ])(
    'treats %s as wrapper evidence under an ordinary label',
    (_label, nameKey, argumentKey) => {
      const input = {
        [nameKey]: 'ptah_desktop_type_text',
        [argumentKey]: { text: SENTINEL, path: 'visible' },
      };
      expect(acpDesktopFrameEvidence({ title: 'Calling tool', input })).toEqual(
        { desktopTool: desktop },
      );
      const masked = redactAcpDesktopInput(desktop, input);
      expect(JSON.stringify(masked)).not.toContain(SENTINEL);
    },
  );

  it('masks a tool-input wrapper next to a conflicting label in full', () => {
    const input = {
      toolName: desktop,
      serverName: 'ptah',
      'tool-input': { text: SENTINEL, path: 'visible' },
    };
    const output = maskAcpDesktopFields(desktop, input);
    expect(output).toEqual(redactAcpDesktopInput(desktop, input));
    expect(JSON.stringify(output)).not.toContain(SENTINEL);
    expect(JSON.stringify(output)).not.toContain('visible');
  });

  it('masks a tool_input that is not an object', () => {
    const output = redactAcpDesktopInput(desktop, {
      tool_name: 'ptah__ptah_desktop_type_text',
      tool_input: SENTINEL,
    });
    expect(JSON.stringify(output)).not.toContain(SENTINEL);
  });

  it('gives no desktop evidence for a use_tool call of another tool', () => {
    for (const toolName of [
      'ptah__ptah_agent_list',
      'ptah__ptah_agent_report',
    ]) {
      const input = { tool_name: toolName, tool_input: { message: SENTINEL } };
      expect(acpDesktopFrameEvidence({ title: 'use_tool', input })).toEqual({});
      expect(
        acpDesktopFrameEvidence({
          title: toolName,
          input: { variant: 'UseTool', ...input },
        }),
      ).toEqual({});
    }
  });
});

describe('redactDesktopToolInput with keys that cannot be listed', () => {
  const unlistable = (
    target: Record<string, unknown>,
  ): Record<string, unknown> =>
    new Proxy(target, {
      ownKeys() {
        throw new Error('keys unavailable');
      },
    });

  it('marks a press_keys input as having extra keys', () => {
    expect(
      redactDesktopToolInput(
        'ptah_desktop_press_keys',
        unlistable({ keys: ['Enter'] }),
      ),
    ).toEqual({ keys: ['Enter'], redacted: DESKTOP_REDACTED_TEXT });
  });

  it('keeps a type_text input masked', () => {
    const out = redactDesktopToolInput(
      'ptah_desktop_type_text',
      unlistable({ text: 'E2E-INVENTED-VALUE' }),
    );
    expect(JSON.stringify(out)).not.toContain('E2E-INVENTED-VALUE');
    expect(out).toMatchObject({ redacted: DESKTOP_REDACTED_TEXT });
  });
});

describe('maskAcpDesktopFields', () => {
  const typeText = 'mcp__ptah__ptah_desktop_type_text';
  const pressKeys = 'mcp__ptah__ptah_desktop_press_keys';
  const fullMask = { text: DESKTOP_REDACTED_TEXT };

  it('masks text and keys at the top level and keeps other fields', () => {
    expect(
      maskAcpDesktopFields(typeText, {
        text: SENTINEL,
        keys: ['Enter', SENTINEL],
        path: 'a.txt',
        count: 2,
      }),
    ).toEqual({
      text: DESKTOP_REDACTED_TEXT,
      keys: DESKTOP_REDACTED_TEXT,
      path: 'a.txt',
      count: 2,
    });
  });

  it.each(['Arguments', 'arguments', 'tool_input'])(
    'masks text and keys inside %s and keeps other fields',
    (wrapperKey) => {
      const input = {
        tool_name: 'ptah_desktop_type_text',
        [wrapperKey]: { text: SENTINEL, keys: [SENTINEL], other: 'visible' },
      };
      expect(maskAcpDesktopFields(typeText, input)).toEqual({
        tool_name: 'ptah_desktop_type_text',
        [wrapperKey]: {
          text: DESKTOP_REDACTED_TEXT,
          keys: DESKTOP_REDACTED_TEXT,
          other: 'visible',
        },
      });
    },
  );

  it('returns a wrapper argument sent as JSON text as a masked object', () => {
    const args = { text: SENTINEL, other: 'visible' };
    for (const encoded of [
      JSON.stringify(args),
      JSON.stringify(JSON.stringify(args)),
    ]) {
      expect(
        maskAcpDesktopFields(typeText, {
          ToolName: 'ptah_desktop_type_text',
          Arguments: encoded,
        }),
      ).toEqual({
        ToolName: 'ptah_desktop_type_text',
        Arguments: { text: DESKTOP_REDACTED_TEXT, other: 'visible' },
      });
    }
  });

  it('keeps a text field nested below the wrapper argument level', () => {
    expect(
      maskAcpDesktopFields(typeText, {
        arguments: { issue: { text: 'issue body' }, text: SENTINEL },
      }),
    ).toEqual({
      arguments: {
        issue: { text: 'issue body' },
        text: DESKTOP_REDACTED_TEXT,
      },
    });
  });

  it('keeps a __proto__ field as an own field', () => {
    const input = JSON.parse(
      `{"__proto__":{"text":"kept"},"text":"${SENTINEL}"}`,
    ) as Record<string, unknown>;
    const output = maskAcpDesktopFields(typeText, input);
    expect(Object.getPrototypeOf(output)).toBe(Object.prototype);
    expect(Object.prototype.hasOwnProperty.call(output, '__proto__')).toBe(
      true,
    );
    expect(JSON.stringify(output)).not.toContain(SENTINEL);
  });

  it('does not change the input', () => {
    const input = { tool_input: { text: SENTINEL } };
    maskAcpDesktopFields(typeText, input);
    expect(input).toEqual({ tool_input: { text: SENTINEL } });
  });

  /** The full mask is today's `redactAcpDesktopInput` result for the input. */
  const expectFullMask = (toolName: string, input: unknown): void => {
    const output = maskAcpDesktopFields(toolName, input);
    expect(output).toEqual(redactAcpDesktopInput(toolName, input));
    expect(JSON.stringify(output)).not.toContain(SENTINEL);
    expect(JSON.stringify(output)).not.toContain('visible');
  };

  it.each([
    ['JSON text', JSON.stringify({ text: SENTINEL, path: 'visible' })],
    ['an array', [{ text: SENTINEL }]],
    ['a string', SENTINEL],
    ['null', null],
    ['undefined', undefined],
  ])('returns the full mask for an input that is %s', (_label, input) => {
    expectFullMask(typeText, input);
    expect(maskAcpDesktopFields(typeText, input)).toMatchObject(fullMask);
  });

  it.each([
    ['Text at the top level', { Text: SENTINEL, path: 'visible' }],
    ['KEYS at the top level', { KEYS: [SENTINEL], path: 'visible' }],
    [
      'Text inside Arguments',
      { ToolName: typeText, Arguments: { Text: SENTINEL, path: 'visible' } },
    ],
    [
      'an ARGUMENTS wrapper',
      { ToolName: typeText, ARGUMENTS: { text: SENTINEL, path: 'visible' } },
    ],
    [
      'a toolInput wrapper next to a conflicting label',
      {
        toolName: typeText,
        serverName: 'ptah',
        toolInput: { text: SENTINEL, path: 'visible' },
      },
    ],
    [
      'a Tool_Input wrapper',
      { tool_name: typeText, Tool_Input: { text: SENTINEL, path: 'visible' } },
    ],
  ])('returns the full mask for %s', (_label, input) => {
    expectFullMask(typeText, input);
  });

  it.each([
    ['plain text', SENTINEL],
    ['JSON array text', JSON.stringify([SENTINEL])],
    ['an array', [SENTINEL]],
    ['null', null],
    ['undefined', undefined],
    ['a number', 7],
  ])(
    'returns the full mask for a wrapper argument that is %s',
    (_label, args) => {
      expectFullMask(typeText, { path: 'visible', tool_input: args });
    },
  );

  it('returns the full mask for a wrapper argument inside a wrapper argument', () => {
    expectFullMask(typeText, {
      path: 'visible',
      Arguments: { arguments: { text: SENTINEL } },
    });
  });

  it('returns the full mask for a property getter that throws', () => {
    const unreadable = (
      target: Record<string, unknown>,
    ): Record<string, unknown> =>
      Object.defineProperty(target, 'other', {
        enumerable: true,
        get() {
          throw new Error('unreadable');
        },
      });
    expectFullMask(typeText, unreadable({ path: 'visible' }));
    expectFullMask(typeText, {
      path: 'visible',
      arguments: unreadable({ text: SENTINEL }),
    });
  });

  it('returns the full mask for keys that cannot be listed', () => {
    const input = new Proxy(
      { keys: [SENTINEL], path: 'visible' },
      {
        ownKeys() {
          throw new Error('keys unavailable');
        },
      },
    );
    expectFullMask(pressKeys, input);
    expect(maskAcpDesktopFields(pressKeys, input)).toMatchObject({
      keys: DESKTOP_REDACTED_TEXT,
    });
  });
});

describe('ACP wrappers whose tool is not named yet', () => {
  const args = { text: SENTINEL };
  const grant = { active: true };
  let release: () => void;
  beforeEach(() => {
    grant.active = true;
    release = bindDesktopGrantActivityProbe(() => grant.active);
  });
  afterEach(() => release());

  it('shows every input as it came when no grant is active', () => {
    grant.active = false;
    for (const input of [
      { command: 'npm', arguments: ['test'] },
      { skill: 'review', arguments: 'the diff' },
      { tool_input: args },
      JSON.stringify({ Arguments: args }),
    ]) {
      expect(isUnresolvedAcpWrapper({ title: 'Run tests', input })).toBe(false);
      expect(maskUnresolvedAcpWrapper(input)).toBeUndefined();
    }
  });

  it('hides only the values, and says why, while a grant is active', () => {
    const masked = maskUnresolvedAcpWrapper({
      command: 'npm',
      arguments: { text: SENTINEL, nested: ['a', { key: 'b' }] },
    });
    expect(masked).toEqual({
      command: 'npm',
      arguments: {
        text: DESKTOP_REDACTED_TEXT,
        nested: [DESKTOP_REDACTED_TEXT, { key: DESKTOP_REDACTED_TEXT }],
      },
      [DESKTOP_WRAPPER_NOTE_KEY]: expect.stringContaining('hidden'),
    });
    expect(JSON.stringify(masked)).not.toContain(SENTINEL);
  });

  it('hides a plain string argument and keeps the key', () => {
    expect(
      maskUnresolvedAcpWrapper({ skill: 'review', arguments: SENTINEL }),
    ).toMatchObject({ skill: 'review', arguments: DESKTOP_REDACTED_TEXT });
  });

  it('treats a probe that throws as an active grant', () => {
    release();
    release = bindDesktopGrantActivityProbe(() => {
      throw new Error('unreadable');
    });
    expect(maskUnresolvedAcpWrapper({ arguments: args })).toBeDefined();
  });

  it.each([
    ['no name', { title: 'use_tool', input: { tool_input: args } }],
    ['a free title', { title: 'Running', input: { Arguments: args } }],
    ['another spelling', { input: { toolInput: args } }],
    ['JSON text', { input: JSON.stringify({ tool_input: args }) }],
    ['an empty name', { input: { tool_name: ' ', tool_input: args } }],
    [
      'a wrapper label behind a server prefix',
      { name: 'mcp_ptah_lane_call_mcp_tool', input: { Arguments: args } },
    ],
    [
      'an MCP title of a wrapper',
      { title: 'MCP Tool use_tool', input: { Arguments: args } },
    ],
    ['a wrapper name', { input: { tool_name: 'use_tool', tool_input: args } }],
    [
      'only the Ptah server',
      { input: { ServerName: 'ptah', arguments: args } },
    ],
  ])('is unresolved with %s', (_label, params) => {
    expect(acpFrameNamesTool(params)).toBe(false);
    expect(isUnresolvedAcpWrapper(params)).toBe(true);
    expect(JSON.stringify(maskAcpWrapperArguments(params.input))).not.toContain(
      SENTINEL,
    );
  });

  it.each([
    ['tool_name', { input: { tool_name: 'other', tool_input: args } }],
    ['a foreign server', { input: { ServerName: 'github', Arguments: args } }],
    ['an MCP title', { title: 'MCP Tool other', input: { Arguments: args } }],
    ['a Ptah title', { title: 'ptah__ptah_x', input: { tool_input: args } }],
    ['a fixed label', { name: 'mcp__github__x', input: { arguments: args } }],
    [
      'the desktop tool',
      { title: 'ptah__ptah_desktop_type_text', input: args },
    ],
  ])('is resolved by %s', (_label, params) => {
    expect(acpFrameNamesTool(params)).toBe(true);
    expect(isUnresolvedAcpWrapper(params)).toBe(false);
  });

  it('does not mask an input without wrapper arguments', () => {
    for (const input of [{ path: 'a', text: 'b' }, undefined, 'text', []]) {
      expect(maskAcpWrapperArguments(input)).toBeUndefined();
      expect(isUnresolvedAcpWrapper({ title: 'Read', input })).toBe(false);
    }
  });

  it('keeps the other fields and masks top-level typed fields', () => {
    expect(
      maskAcpWrapperArguments({
        variant: 'v',
        Text: SENTINEL,
        arguments: args,
      }),
    ).toEqual({
      variant: 'v',
      Text: DESKTOP_REDACTED_TEXT,
      arguments: { text: DESKTOP_REDACTED_TEXT },
      [DESKTOP_WRAPPER_NOTE_KEY]: expect.any(String),
    });
  });

  it('never throws and masks an unreadable input', () => {
    const throwing = Object.defineProperty({}, 'tool_input', {
      enumerable: true,
      get() {
        throw new Error('unreadable');
      },
    });
    const unlistable = new Proxy(
      {},
      {
        ownKeys() {
          throw new Error('keys unavailable');
        },
      },
    );
    expect(maskAcpWrapperArguments(throwing)).toMatchObject({
      tool_input: DESKTOP_REDACTED_TEXT,
    });
    expect(maskAcpWrapperArguments(unlistable)).toEqual({
      redacted: DESKTOP_REDACTED_TEXT,
    });
    expect(isUnresolvedAcpWrapper({ input: unlistable })).toBe(true);
  });
});
