import { createHash } from 'node:crypto';
import {
  GATEWAY_ALIAS_MAX,
  GATEWAY_TOOL_NAME_MAX,
  RESERVED_GATEWAY_ALIAS,
  assignGatewayAliases,
  assignGatewayToolNames,
  configAliasBase,
  connectorAliasBase,
  gatewayToolName,
  isValidGatewayToolName,
  sanitizeGatewayAlias,
} from './gateway-tool-naming';

const hex = (value: string, length: number): string =>
  createHash('sha256').update(value, 'utf8').digest('hex').slice(0, length);
const saltedHex = (tool: string, step: number, length: number): string =>
  createHash('sha256')
    .update(Buffer.from(`${tool}\u0000${step}`, 'utf16le'))
    .digest('hex')
    .slice(0, length);

describe('gateway tool naming', () => {
  it('fits mcp__ptah__ plus the name into the 64-char Codex/OpenAI limit', () => {
    expect('mcp__ptah__'.length + GATEWAY_TOOL_NAME_MAX).toBe(64);
  });

  describe('sanitizeGatewayAlias', () => {
    it('lowercases to [a-z0-9_] and collapses separators', () => {
      expect(sanitizeGatewayAlias('My_Server.Name!!')).toBe('my_server_name');
      expect(sanitizeGatewayAlias('--a__b--')).toBe('a_b');
    });

    it('caps the alias at 20 chars without a trailing underscore', () => {
      const alias = sanitizeGatewayAlias('abcdefghijklmnopqrs-tuvwxyz');
      expect(alias).toBe('abcdefghijklmnopqrs');
      expect(sanitizeGatewayAlias('x'.repeat(40))).toHaveLength(
        GATEWAY_ALIAS_MAX,
      );
    });

    it('falls back to mcp when nothing is left', () => {
      expect(sanitizeGatewayAlias('***')).toBe('mcp');
      expect(sanitizeGatewayAlias('')).toBe('mcp');
    });
  });

  describe('connectorAliasBase', () => {
    it('derives zernio from the OAuth connector key', () => {
      expect(connectorAliasBase('oauth-mcp.zernio.com-mcp')).toBe('zernio');
    });

    it('prefers the URL host when one is given', () => {
      expect(
        connectorAliasBase('oauth-whatever', 'https://mcp.zernio.com/mcp'),
      ).toBe('zernio');
    });

    it('drops leading mcp./api./www. labels and the public suffix', () => {
      expect(connectorAliasBase('oauth-api.github.com-mcp')).toBe('github');
      expect(connectorAliasBase('oauth-www.example.co.uk-v1-mcp')).toBe(
        'example',
      );
      expect(connectorAliasBase('k', 'https://tools.acme.io/mcp')).toBe(
        'tools_acme',
      );
      expect(connectorAliasBase('k', 'https://mcp.my-host.dev:8443/x')).toBe(
        'my_host',
      );
    });

    it('keeps a dotless host and an IP address readable', () => {
      expect(connectorAliasBase('oauth-localhost-8080-mcp')).toBe(
        'localhost_8080_mcp',
      );
      expect(connectorAliasBase('k', 'http://127.0.0.1:3000/mcp')).toBe(
        '127_0_0_1',
      );
    });
  });

  describe('configAliasBase', () => {
    it('sanitizes the config key', () => {
      expect(configAliasBase('Linear Tools')).toBe('linear_tools');
    });
  });

  describe('assignGatewayAliases', () => {
    const smaller = 'https://mcp.zernio.com/mcp';
    const larger = 'https://zernio.example.org/mcp';

    it('gives every distinct claimant a keyed suffix', () => {
      const aliases = assignGatewayAliases([
        { key: larger, baseAlias: 'zernio' },
        { key: smaller, baseAlias: 'zernio' },
      ]);
      expect(aliases.get(smaller)).toBe(`zernio_${hex(smaller, 4)}`);
      expect(aliases.get(larger)).toBe(`zernio_${hex(larger, 4)}`);
    });

    it('keeps a bare alias when repeated entries have the same key', () => {
      expect(assignGatewayAliases([
        { key: 'only', baseAlias: 'My Server' },
        { key: 'only', baseAlias: 'my-server' },
      ])).toEqual(new Map([['only', 'my_server']]));
    });

    it('is stable under reordering and additions without new candidate collisions', () => {
      const first = assignGatewayAliases([
        { key: smaller, baseAlias: 'zernio' },
        { key: larger, baseAlias: 'zernio' },
      ]);
      const later = assignGatewayAliases([
        { key: 'https://other.dev/mcp', baseAlias: 'other' },
        { key: larger, baseAlias: 'zernio' },
        { key: 'https://zzz.zernio.net/mcp', baseAlias: 'zernio' },
        { key: smaller, baseAlias: 'zernio' },
      ]);
      expect(later.get(smaller)).toBe(first.get(smaller));
      expect(later.get(larger)).toBe(first.get(larger));
      expect(later.get('https://other.dev/mcp')).toBe('other');
    });

    it('never gives the reserved ptah alias bare', () => {
      const key = 'https://ptah.example.com/mcp';
      const aliases = assignGatewayAliases([
        { key, baseAlias: RESERVED_GATEWAY_ALIAS },
      ]);
      expect(aliases.get(key)).toBe(`ptah_${hex(key, 4)}`);
    });

    it('retires a suffix shared with another server’s literal base alias', () => {
      const contested = `zernio_${hex(larger, 4)}`;
      const candidates = [
        { key: smaller, baseAlias: 'zernio' },
        { key: larger, baseAlias: 'zernio' },
        { key: 'literal', baseAlias: contested },
      ];
      const aliases = assignGatewayAliases(candidates);
      expect(aliases).toEqual(new Map([
        [smaller, `zernio_${hex(smaller, 4)}`],
        [larger, `zernio_${hex(larger, 8)}`],
        ['literal', `${contested}_${hex('literal', 4)}`],
      ]));
      expect(assignGatewayAliases([...candidates].reverse())).toEqual(aliases);
    });

    it('reserves a shared base alias against suffix candidates from other groups', () => {
      const contested = `zernio_${hex(larger, 4)}`;
      const candidates = [
        { key: smaller, baseAlias: 'zernio' },
        { key: larger, baseAlias: 'zernio' },
        { key: 'literal-a', baseAlias: contested },
        { key: 'literal-b', baseAlias: contested },
      ];
      const aliases = assignGatewayAliases(candidates);
      expect(aliases).toEqual(new Map([
        [smaller, `zernio_${hex(smaller, 4)}`],
        [larger, `zernio_${hex(larger, 8)}`],
        ['literal-a', `${contested}_${hex('literal-a', 4)}`],
        ['literal-b', `${contested}_${hex('literal-b', 4)}`],
      ]));
      expect(assignGatewayAliases([...candidates].reverse())).toEqual(aliases);
    });

    it('retires a literal alias contested by the reserved alias suffix', () => {
      const key = 'reserved';
      const contested = `ptah_${hex(key, 4)}`;
      const aliases = assignGatewayAliases([
        { key, baseAlias: RESERVED_GATEWAY_ALIAS },
        { key: 'literal', baseAlias: contested },
      ]);
      expect(aliases).toEqual(new Map([
        [key, `ptah_${hex(key, 8)}`],
        ['literal', `${contested}_${hex('literal', 4)}`],
      ]));
    });

    it('fits every alias within 25 characters through repeated collisions', () => {
      const baseAlias = 'a'.repeat(GATEWAY_ALIAS_MAX);
      const key = 'b';
      const aliases = assignGatewayAliases([
        { key: 'a', baseAlias },
        { key, baseAlias },
      ]);
      expect(aliases.get(key)).toBe(`${baseAlias}_${hex(key, 4)}`);
      expect(aliases.get(key)).toHaveLength(25);

      const shortBase = 'ab';
      const escalated = assignGatewayAliases([
        { key: 'a', baseAlias: shortBase },
        { key, baseAlias: shortBase },
        ...[4, 8, 16].map((length) => ({
          key: `literal${length}`,
          baseAlias: `${shortBase}_${hex(key, length)}`,
        })),
      ]);
      expect(escalated.get(key)).toBe(hex(key, 24));
      expect(escalated.size).toBe(5);
      for (const alias of [...aliases.values(), ...escalated.values()]) {
        expect(alias.length).toBeLessThanOrEqual(25);
        expect(alias).toMatch(/^[a-z0-9]+(?:_[a-z0-9]+)*$/);
      }
    });

    it('sanitizes base aliases before grouping', () => {
      const aliases = assignGatewayAliases([
        { key: 'b', baseAlias: 'Zernio' },
        { key: 'a', baseAlias: 'zernio' },
      ]);
      expect(aliases.get('a')).toBe(`zernio_${hex('a', 4)}`);
      expect(aliases.get('b')).toBe(`zernio_${hex('b', 4)}`);
    });
  });

  describe('gatewayToolName', () => {
    it('joins alias and tool with __', () => {
      expect(gatewayToolName('zernio', 'create_post')).toBe(
        'zernio__create_post',
      );
    });

    it('is stable for the same input', () => {
      expect(gatewayToolName('zernio', 'x'.repeat(80))).toBe(
        gatewayToolName('zernio', 'x'.repeat(80)),
      );
    });

    it('keeps a tool that exactly fills the 53-char budget', () => {
      const tool = 't'.repeat(GATEWAY_TOOL_NAME_MAX - 'zernio__'.length);
      const name = gatewayToolName('zernio', tool);
      expect(name).toBe(`zernio__${tool}`);
      expect(name).toHaveLength(GATEWAY_TOOL_NAME_MAX);
    });

    it('truncates an over-budget tool and appends _ plus 6 hex', () => {
      const tool = 'a'.repeat(60);
      const name = gatewayToolName('zernio_ab12', tool);
      expect(name).toHaveLength(GATEWAY_TOOL_NAME_MAX);
      expect(name.endsWith(`_${hex(tool, 6)}`)).toBe(true);
      expect(name.startsWith('zernio_ab12__aaa')).toBe(true);
      expect(isValidGatewayToolName(name)).toBe(true);
    });

    it('keeps two long tools with a shared prefix distinct', () => {
      const base = 'b'.repeat(60);
      expect(gatewayToolName('zernio', `${base}_one`)).not.toBe(
        gatewayToolName('zernio', `${base}_two`),
      );
    });

    it('caps the name at 53 chars for the longest suffixed alias', () => {
      const alias = `${'a'.repeat(GATEWAY_ALIAS_MAX)}_abcd`;
      const name = gatewayToolName(alias, 'some_very_long_upstream_tool_name');
      expect(name.length).toBeLessThanOrEqual(GATEWAY_TOOL_NAME_MAX);
      expect(isValidGatewayToolName(name)).toBe(true);
    });

    it('replaces hyphens and other invalid characters with underscores', () => {
      const alias = configAliasBase('parity-echo');
      expect(gatewayToolName(alias, 'query-docs')).toBe('parity_echo__query_docs');
      expect(gatewayToolName('github', 'repo.list')).toBe('github__repo_list');
    });

    it('hashes the original names when sanitized names collide', () => {
      const dotted = gatewayToolName('github', 'repo.list', true);
      const spaced = gatewayToolName('github', 'repo list', true);
      expect(dotted).toBe(`github__repo_list_${hex('repo.list', 6)}`);
      expect(dotted).not.toBe(spaced);
      expect(isValidGatewayToolName(dotted)).toBe(true);
    });
  });

  describe('assignGatewayToolNames', () => {
    it('returns the generated name when it is not a host tool name', () => {
      expect(
        assignGatewayToolNames('zernio', ['create_post'], new Set(['ptah_grep']))
          .get('create_post'),
      ).toBe('zernio__create_post');
    });

    it('moves a tool that would shadow a host tool to its suffixed name', () => {
      const names = assignGatewayToolNames(
        'zernio',
        ['create_post'],
        new Set(['zernio__create_post']),
      );
      expect(names.get('create_post')).toBe(gatewayToolName('zernio', 'create_post', true));
    });

    it.each(['', 'a_', 'a__b', 'bad alias', 'a'.repeat(GATEWAY_ALIAS_MAX + 6)])(
      'rejects malformed alias %j',
      (alias) => {
        expect(assignGatewayToolNames(alias, ['x'], new Set()).size).toBe(0);
      },
    );

    it('retires the six-hex fallback when a host collision sends a tool to it', () => {
      const alias = 'github';
      const dotted = 'repo.list';
      const literal = `repo_list_${hex(dotted, 6)}`;
      const hostNames = new Set(['github__repo_list']);

      expect(assignGatewayToolNames(alias, [dotted, literal], hostNames)).toEqual(
        new Map([
          [dotted, `github__repo_list_${hex(dotted, 12)}`],
          [literal, gatewayToolName(alias, literal, true)],
        ]),
      );
    });

    it('retires both the bare name and the suffix mimicked by a literal tool', () => {
      const alias = 'github';
      const dotted = 'repo.list';
      const bare = 'repo_list';
      const literal = `${bare}_${hex(dotted, 6)}`;
      const names = assignGatewayToolNames(alias, [dotted, bare, literal], new Set());
      expect(names).toEqual(new Map([
        [dotted, `github__repo_list_${hex(dotted, 12)}`],
        [bare, gatewayToolName(alias, bare, true)],
        [literal, gatewayToolName(alias, literal, true)],
      ]));
    });

    it('retires the truncated and hashed name contested by a literal tool', () => {
      const alias = 'github';
      const long = 'a'.repeat(100);
      const contested = gatewayToolName(alias, long);
      const literal = contested.slice('github__'.length);
      const names = assignGatewayToolNames(alias, [long, literal], new Set());

      expect(names.size).toBe(2);
      expect(new Set(names.values()).size).toBe(2);
      expect(names.get(long)?.endsWith(`_${hex(long, 12)}`)).toBe(true);
      expect([...names.values()]).not.toContain(contested);
    });

    it('resolves multiple rounds of collisions independently of upstream order', () => {
      const alias = `${'a'.repeat(GATEWAY_ALIAS_MAX)}_abcd`;
      const dotted = 'a.b';
      const literal6 = `a_b_${hex(dotted, 6)}`;
      const literal12 = `a_b_${hex(dotted, 12)}`;
      const upstream = [dotted, 'a b', 'a-b', 'a_b', literal6, literal12];
      const names = assignGatewayToolNames(alias, upstream, new Set());

      expect(names.size).toBe(upstream.length);
      expect(new Set(names.values()).size).toBe(upstream.length);
      expect(names.get(dotted)).toBe(`${alias}___${hex(dotted, 25)}`);
      for (const retired of ['a_b', literal6, literal12]) {
        expect([...names.values()]).not.toContain(`${alias}__${retired}`);
      }
      const permutations = [
        [...upstream].reverse(),
        [...upstream.slice(2), ...upstream.slice(0, 2)],
      ];
      for (const permutation of permutations) {
        expect(assignGatewayToolNames(alias, permutation, new Set())).toEqual(names);
      }
      for (const name of names.values()) {
        expect(isValidGatewayToolName(name)).toBe(true);
        expect(name.length).toBeLessThanOrEqual(53);
      }
    });

    it.each([
      { upstream: 'repo.list', bare: ['repo_list'], stem: 'repo_list', blockFirstSalt: true },
      { upstream: 'a'.repeat(60), bare: [], stem: 'a'.repeat(60), blockFirstSalt: false },
    ])('serves $upstream after literal siblings claim every fixed candidate', (testCase) => {
      const { upstream, bare, stem, blockFirstSalt } = testCase;
      const alias = 'github';
      const budget = GATEWAY_TOOL_NAME_MAX - 'github__'.length;
      const literals = [
        ...bare,
        `${stem.slice(0, budget - 7)}_${hex(upstream, 6)}`,
        `${stem.slice(0, budget - 13)}_${hex(upstream, 12)}`,
        `_${hex(upstream, budget - 1)}`,
      ];
      const salted = (step: number) => `_${saltedHex(upstream, step, budget - 1)}`;
      const firstSalt = literals.length;
      if (blockFirstSalt) literals.push(salted(firstSalt));

      const tools = [upstream, ...literals];
      const names = assignGatewayToolNames(alias, tools, new Set());

      expect(names.size).toBe(tools.length);
      expect(new Set(names.values()).size).toBe(tools.length);
      expect(names.get(upstream)).toBe(`github__${salted(literals.length)}`);
      expect(assignGatewayToolNames(alias, tools.reverse(), new Set())).toEqual(names);
      for (const name of names.values()) {
        expect(isValidGatewayToolName(name)).toBe(true);
        expect(name.length).toBeLessThanOrEqual(53);
      }
    });

    it('serves a tool after crafted siblings claim a long chain of salted candidates', () => {
      const upstream = 'repo.list';
      const budget = GATEWAY_TOOL_NAME_MAX - 'github__'.length;
      const salted = (step: number) => `_${saltedHex(upstream, step, budget - 1)}`;
      const literals = [
        'repo_list',
        `repo_list_${hex(upstream, 6)}`,
        `repo_list_${hex(upstream, 12)}`,
        `_${hex(upstream, budget - 1)}`,
      ];
      for (let step = 4; step < 3000; step++) literals.push(salted(step));
      const tools = [upstream, ...literals];

      const names = assignGatewayToolNames('github', tools, new Set());

      expect(names.size).toBe(tools.length);
      expect(new Set(names.values()).size).toBe(tools.length);
      expect(names.get(upstream)).toBe(`github__${salted(3000)}`);
    });

    it('ends and serves every tool when names differ only in lone surrogates', () => {
      const tools = ['\uD800', '\uD801', '�', 'search_\uD800', 'search_�'];
      const names = assignGatewayToolNames('github', tools, new Set());

      expect(names.size).toBe(tools.length);
      expect(new Set(names.values()).size).toBe(tools.length);
      expect(assignGatewayToolNames('github', [...tools].reverse(), new Set())).toEqual(names);
      for (const name of names.values()) {
        expect(isValidGatewayToolName(name)).toBe(true);
        expect(name.length).toBeLessThanOrEqual(53);
      }
    });

    it('preserves names and fits long, empty and non-ASCII tools with the longest alias', () => {
      const alias = `${'a'.repeat(GATEWAY_ALIAS_MAX)}_abcd`;
      const distinct = ['create_post', 'x'.repeat(500), '', '工具😃'];
      const names = assignGatewayToolNames(alias, [...distinct, ...distinct], new Set());

      expect(names.size).toBe(distinct.length);
      expect(new Set(names.values()).size).toBe(distinct.length);
      for (const upstream of distinct) {
        const name = names.get(upstream) ?? '';
        expect(name).toBe(gatewayToolName(alias, upstream));
        expect(isValidGatewayToolName(name)).toBe(true);
        expect(name.length).toBeLessThanOrEqual(53);
      }
    });
  });

  describe('isValidGatewayToolName', () => {
    it('accepts [A-Za-z0-9_] up to 53 chars only', () => {
      expect(isValidGatewayToolName('a__B_1')).toBe(true);
      expect(isValidGatewayToolName('a__B-1')).toBe(false);
      expect(isValidGatewayToolName('')).toBe(false);
      expect(isValidGatewayToolName('a.b')).toBe(false);
      expect(isValidGatewayToolName('a'.repeat(54))).toBe(false);
    });
  });
});
