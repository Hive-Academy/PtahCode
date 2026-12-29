import {
  SPACE_APP_MIME_TYPE,
  type SpaceDocument,
} from './space-document-source';
import {
  SPACE_REGISTRY_MAX_BYTES,
  SpaceDocumentRegistry,
} from './space-document-registry';

const HOST_A = 'a'.repeat(26);
const HOST_B = 'b'.repeat(26);
const KEY_1 = 'c'.repeat(16);
const KEY_2 = 'd'.repeat(16);

function makeDoc(overrides: Partial<SpaceDocument> = {}): SpaceDocument {
  return {
    body: new TextEncoder().encode('<p>hello</p>'),
    mimeType: SPACE_APP_MIME_TYPE,
    serverUrl: 'https://app.example.com/mcp',
    csp: undefined,
    ...overrides,
  };
}

describe('SpaceDocumentRegistry', () => {
  it('registers, checks isOpen, and serves each document once (one-shot)', () => {
    const registry = new SpaceDocumentRegistry();
    expect(registry.isOpen(HOST_A, KEY_1)).toBe(false);
    expect(registry.take(HOST_A, KEY_1)).toBeNull();

    registry.register(HOST_A, KEY_1, makeDoc());
    expect(registry.isOpen(HOST_A, KEY_1)).toBe(true);
    expect(registry.size).toBe(1);

    const taken = registry.take(HOST_A, KEY_1);
    expect(taken?.mimeType).toBe(SPACE_APP_MIME_TYPE);
    expect(new TextDecoder().decode(taken?.body)).toBe('<p>hello</p>');

    expect(registry.isOpen(HOST_A, KEY_1)).toBe(false);
    expect(registry.take(HOST_A, KEY_1)).toBeNull();
    expect(registry.size).toBe(0);
  });

  it('supports multiple Spaces per host independently', () => {
    const registry = new SpaceDocumentRegistry();
    registry.register(
      HOST_A,
      KEY_1,
      makeDoc({ body: new TextEncoder().encode('1') }),
    );
    registry.register(
      HOST_A,
      KEY_2,
      makeDoc({ body: new TextEncoder().encode('2') }),
    );
    registry.register(
      HOST_B,
      KEY_1,
      makeDoc({ body: new TextEncoder().encode('3') }),
    );

    expect(registry.size).toBe(3);
    expect(new TextDecoder().decode(registry.take(HOST_A, KEY_1)?.body)).toBe(
      '1',
    );
    expect(registry.isOpen(HOST_A, KEY_2)).toBe(true);
    expect(registry.isOpen(HOST_B, KEY_1)).toBe(true);
  });

  it('enforces mimeType === text/html;profile=mcp-app and <= 5 MiB', () => {
    const registry = new SpaceDocumentRegistry();
    expect(() =>
      registry.register(HOST_A, KEY_1, makeDoc({ mimeType: 'text/html' })),
    ).toThrow(/MIME/);
    expect(() =>
      registry.register(
        HOST_A,
        KEY_1,
        makeDoc({ body: new Uint8Array(SPACE_REGISTRY_MAX_BYTES + 1) }),
      ),
    ).toThrow(/size/);

    registry.register(
      HOST_A,
      KEY_1,
      makeDoc({ body: new Uint8Array(SPACE_REGISTRY_MAX_BYTES) }),
    );
    expect(registry.take(HOST_A, KEY_1)?.body.byteLength).toBe(
      SPACE_REGISTRY_MAX_BYTES,
    );
  });

  it('rejects invalid host or spaceKey', () => {
    const registry = new SpaceDocumentRegistry();
    expect(() => registry.register('bad', KEY_1, makeDoc())).toThrow(TypeError);
    expect(() => registry.register(HOST_A, 'bad', makeDoc())).toThrow(
      TypeError,
    );
    expect(registry.isOpen('bad', KEY_1)).toBe(false);
    expect(registry.take('bad', KEY_1)).toBeNull();
  });

  it('notifyTeardown evicts the entry and invokes listeners', () => {
    const events: string[] = [];
    const registry = new SpaceDocumentRegistry({
      onTeardown: (host, key) => events.push(`ctor:${host}/${key}`),
    });
    const unsub = registry.subscribeTeardown((host, key) =>
      events.push(`sub:${host}/${key}`),
    );
    registry.register(HOST_A, KEY_1, makeDoc());

    registry.notifyTeardown(HOST_A, KEY_1);
    expect(registry.isOpen(HOST_A, KEY_1)).toBe(false);
    expect(events).toEqual([
      `ctor:${HOST_A}/${KEY_1}`,
      `sub:${HOST_A}/${KEY_1}`,
    ]);

    unsub();
    registry.notifyTeardown(HOST_A, KEY_1);
    expect(events).toHaveLength(3);
  });

  it('evictHost removes all entries for one host while keeping others intact', () => {
    const registry = new SpaceDocumentRegistry();
    registry.register(HOST_A, KEY_1, makeDoc());
    registry.register(HOST_A, KEY_2, makeDoc());
    registry.register(HOST_B, KEY_1, makeDoc());

    expect(registry.evictHost(HOST_A)).toBe(2);
    expect(registry.isOpen(HOST_A, KEY_1)).toBe(false);
    expect(registry.isOpen(HOST_A, KEY_2)).toBe(false);
    expect(registry.isOpen(HOST_B, KEY_1)).toBe(true);
  });
});
