import {
  acpDesktopIdentityOfFrames,
  createAcpDesktopCallIdentities,
} from './acp-desktop-call-identities';

const TYPE_TEXT = 'mcp__ptah__ptah_desktop_type_text';
const labels = { title: 'MCP Tool ptah_desktop_type_text' };

describe('createAcpDesktopCallIdentities', () => {
  it('R10: keeps an identity until the call is released or everything is cleared', () => {
    const calls = createAcpDesktopCallIdentities();
    expect(calls.observe('a', labels)).toBe(TYPE_TEXT);
    expect(calls.observe('a', { title: 'Run tool' })).toBe(TYPE_TEXT);
    expect(calls.observe('b', { title: 'Run tool' })).toBeUndefined();
    calls.release('a');
    expect(calls.observe('a')).toBeUndefined();
    calls.observe('a', labels);
    calls.clear();
    expect(calls.observe('a')).toBeUndefined();
  });

  it('R10: sessions do not share identities and a permission frame can set one', () => {
    const first = createAcpDesktopCallIdentities();
    const second = createAcpDesktopCallIdentities();
    const toolCall = { toolCallId: 'a', ...labels };
    expect(first.observePermission({ toolCall })).toBe(TYPE_TEXT);
    expect(first.observe('a')).toBe(TYPE_TEXT);
    expect(second.observe('a')).toBeUndefined();
    expect(second.observePermission({ toolCall: null })).toBeUndefined();
  });

  it('R10: is bounded and drops the oldest call first', () => {
    const calls = createAcpDesktopCallIdentities();
    for (let i = 0; i <= 512; i += 1) calls.observe(`c${i}`, labels);
    expect(calls.observe('c0')).toBeUndefined();
    expect(calls.observe('c1')).toBe(TYPE_TEXT);
    expect(calls.observe('c512')).toBe(TYPE_TEXT);
  });

  const claim = {
    input: { ToolName: 'ptah_desktop_type_text', Arguments: { text: 'x' } },
  };
  const foreign = { name: 'mcp_other_deploy', title: 'mcp_other_deploy' };

  it('r7: a foreign label in any frame keeps arguments-only evidence masked and is reported', () => {
    for (const frames of [
      [foreign, claim],
      [claim, foreign],
    ]) {
      const calls = createAcpDesktopCallIdentities();
      for (const frame of frames) calls.observe('a', frame);
      expect(calls.observe('a')).toBe(TYPE_TEXT);
      expect(calls.identityOf('a')).toEqual({
        desktopToolName: TYPE_TEXT,
        conflictingToolName: 'mcp_other_deploy',
      });
    }
    expect(acpDesktopIdentityOfFrames(claim)).toEqual({
      desktopToolName: TYPE_TEXT,
    });
    expect(acpDesktopIdentityOfFrames(foreign, claim)).toEqual({
      desktopToolName: TYPE_TEXT,
      conflictingToolName: 'mcp_other_deploy',
    });
  });

  it('r7-1: a Ptah wrapper beside a foreign label masks in one frame and when split', () => {
    const wrapper = {
      ServerName: 'ptah_lane',
      ToolName: 'ptah_desktop_type_text',
      Arguments: { text: 'SECRET42' },
    };
    expect(
      acpDesktopIdentityOfFrames({
        title: 'call_mcp_tool',
        name: 'mcp_other_deploy',
        input: wrapper,
      }),
    ).toEqual({
      desktopToolName: TYPE_TEXT,
      conflictingToolName: 'mcp_other_deploy',
    });
    const calls = createAcpDesktopCallIdentities();
    calls.observe('a', { title: 'call_mcp_tool' });
    calls.observePermission({
      toolCall: { toolCallId: 'a', rawInput: wrapper },
    });
    expect(
      calls.observe('a', { name: 'mcp_other_deploy', input: wrapper }),
    ).toBe(TYPE_TEXT);
    expect(calls.identityOf('a')).toEqual({
      desktopToolName: TYPE_TEXT,
      conflictingToolName: 'mcp_other_deploy',
    });
  });

  it('F3: a desktop label keeps the call masked against a later foreign label', () => {
    const calls = createAcpDesktopCallIdentities();
    calls.observe('a', labels);
    expect(
      calls.observePermission({
        toolCall: {
          toolCallId: 'a',
          name: 'mcp_ptah_lane_call_mcp_tool',
          rawInput: { text: 'x' },
        },
      }),
    ).toBe(TYPE_TEXT);
    expect(calls.identityOf('a')).toEqual({
      desktopToolName: TYPE_TEXT,
      conflictingToolName: 'mcp_ptah_lane_call_mcp_tool',
    });
  });

  it('F1: a foreign label alone reports no conflict and is released with the call', () => {
    const calls = createAcpDesktopCallIdentities();
    calls.observe('a', foreign);
    expect(calls.identityOf('a')).toEqual({});
    calls.release('a');
    calls.observe('a', claim);
    expect(calls.identityOf('a')).toEqual({ desktopToolName: TYPE_TEXT });
    calls.clear();
    expect(calls.identityOf('a')).toEqual({});
  });
});
