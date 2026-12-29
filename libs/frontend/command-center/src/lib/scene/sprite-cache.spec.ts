import { SpriteCache } from './sprite-cache';
import type { CommandWorkNode } from '../model/command-center.store';
import { NODE_THEMES, STATE_LOOK, drawHalo } from './node-look';
import type { SpriteRequest } from './sprite-cache';
describe('SpriteCache root logo', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  function setupLogo() {
    const image = document.createElement('img');
    jest.spyOn(globalThis, 'Image').mockImplementation(() => image);
    const context = Object.assign({} as CanvasRenderingContext2D, {
      scale: jest.fn(),
      fillRect: jest.fn(),
      createRadialGradient: jest.fn(() => ({ addColorStop: jest.fn() })),
      beginPath: jest.fn(),
      arc: jest.fn(),
      fill: jest.fn(),
      stroke: jest.fn(),
      ellipse: jest.fn(),
      fillText: jest.fn(),
      save: jest.fn(),
      restore: jest.fn(),
      clip: jest.fn(),
      drawImage: jest.fn(),
    });
    const createCanvas = jest.fn(() => {
      const canvas = document.createElement('canvas');
      jest.spyOn(canvas, 'getContext').mockReturnValue(context);
      return canvas;
    });
    const ready = jest.fn();
    const cache = new SpriteCache(createCanvas, 'ptah.svg', ready);
    const node: CommandWorkNode = {
      id: 'root',
      kind: 'root',
      parentId: null,
      label: 'Ptah',
      providerId: null,
      state: 'completed',
    };
    const request = {
      node,
      theme: 'dark' as const,
      inks: NODE_THEMES.dark.ink,
      paletteName: 'gold',
      palette: { lit: '#fff', mid: '#aaa', dark: '#333', rim: '#fdc' },
      size: 60,
      dpr: 1,
    };
    return { image, context, createCanvas, ready, cache, request };
  }

  it('bakes the loaded logo on the first request after a cache swap', () => {
    const { image, context, createCanvas, cache, request } = setupLogo();
    Object.defineProperties(image, {
      complete: { value: true },
      naturalWidth: { value: 64 },
    });
    image.onload?.(new Event('load'));
    const next = new SpriteCache(createCanvas, 'ptah.svg', undefined, cache);
    next.get({ ...request, theme: 'light' });
    expect(context.drawImage.mock.calls[0][0]).toBe(image);
    expect(context.fillText).not.toHaveBeenCalled();
  });

  it('routes a pending logo load only to the inheriting cache', () => {
    const { image, createCanvas, ready, cache, context, request } = setupLogo();
    const nextReady = jest.fn();
    const next = new SpriteCache(createCanvas, 'ptah.svg', nextReady, cache);
    image.onload?.(new Event('load'));
    expect(nextReady).toHaveBeenCalledTimes(1);
    expect(ready).not.toHaveBeenCalled();
    next.get(request);
    expect(context.drawImage.mock.calls[0][0]).toBe(image);
  });

  it('uses the P fallback, then redraws the clipped logo after image load', () => {
    const { image, context, createCanvas, ready, cache, request } = setupLogo();
    const fallback = cache.get(request);
    expect(context.fillText).toHaveBeenCalledWith(
      'P',
      expect.any(Number),
      expect.any(Number),
    );
    expect(cache.get(request)).toBe(fallback);
    image.onload?.(new Event('load'));
    expect(ready).toHaveBeenCalledTimes(1);
    const logo = cache.get(request);
    expect(logo).not.toBe(fallback);
    expect(context.clip).toHaveBeenCalled();
    expect(context.drawImage).toHaveBeenCalledWith(
      image,
      expect.any(Number),
      expect.any(Number),
      expect.any(Number),
      expect.any(Number),
    );
    expect(createCanvas).toHaveBeenCalledTimes(2);
    image.onerror?.(new Event('error'));
    const afterError = cache.get(request);
    expect(afterError).toBe(fallback);
    expect(context.fillText).toHaveBeenCalledTimes(1);
  });
});

describe('SpriteCache voice halo', () => {
  it('reuses a theme, palette, and DPR sprite across live levels', () => {
    const gradient = { addColorStop: jest.fn() };
    const context = Object.assign({} as CanvasRenderingContext2D, {
      scale: jest.fn(),
      createRadialGradient: jest.fn(() => gradient),
      fillRect: jest.fn(),
    });
    const createCanvas = jest.fn(() => {
      const canvas = document.createElement('canvas');
      jest.spyOn(canvas, 'getContext').mockReturnValue(context);
      return canvas;
    });
    const cache = new SpriteCache(createCanvas);
    const palette = { lit: '#fff', mid: '#aaa', dark: '#333', rim: '#fdc' };
    const request = {
      theme: 'dark' as const,
      paletteName: 'gold',
      palette,
      dpr: 3,
    };
    const first = cache.getVoiceHalo(request);
    expect(first.width).toBe(384);
    expect(cache.getVoiceHalo({ ...request })).toBe(first);
    expect(createCanvas).toHaveBeenCalledTimes(1);
    expect(context.createRadialGradient).toHaveBeenCalledTimes(1);
    expect(cache.getVoiceHalo({ ...request, theme: 'light' })).not.toBe(first);
    expect(createCanvas).toHaveBeenCalledTimes(2);
  });

  it('evicts the prior halo when DPR changes', () => {
    const context = Object.assign({} as CanvasRenderingContext2D, {
      scale: jest.fn(),
      createRadialGradient: jest.fn(() => ({ addColorStop: jest.fn() })),
      fillRect: jest.fn(),
    });
    const createCanvas = jest.fn(() => {
      const canvas = document.createElement('canvas');
      jest.spyOn(canvas, 'getContext').mockReturnValue(context);
      return canvas;
    });
    const cache = new SpriteCache(createCanvas);
    const request = {
      theme: 'dark' as const,
      paletteName: 'gold',
      palette: { lit: '#fff', mid: '#aaa', dark: '#333', rim: '#fdc' },
      dpr: 1,
    };
    const first = cache.getVoiceHalo(request);
    const second = cache.getVoiceHalo({ ...request, dpr: 2 });
    expect(first.width).toBe(0);
    expect(first.height).toBe(0);
    expect(second.width).toBe(384);
    expect(cache.getVoiceHalo(request)).not.toBe(first);
    expect(createCanvas).toHaveBeenCalledTimes(3);
  });

  it('releases bodies, halos, and voice halos on dispose while prune keeps the active voice halo', () => {
    const { cache } = fixture();
    const req = request();
    const departed = {
      ...req,
      node: { ...req.node, id: 'departed', state: 'completed' as const },
    };
    const voiceRequest = {
      theme: 'dark' as const,
      paletteName: 'stone',
      palette: { lit: '#fff', mid: '#aaa', dark: '#333', rim: '#fdc' },
      dpr: 1,
    };
    const body = cache.get(req);
    const departedBody = cache.get(departed);
    const halo = cache.getHalo(req);
    const voiceHalo = cache.getVoiceHalo(voiceRequest);
    cache.prune(new Set([req.node.id]));
    expect([departedBody.width, departedBody.height]).toEqual([0, 0]);
    expect(body.width).toBeGreaterThan(0);
    expect(halo.width).toBeGreaterThan(0);
    expect(voiceHalo.width).toBeGreaterThan(0);
    expect(voiceHalo.height).toBeGreaterThan(0);
    expect(cache.getVoiceHalo(voiceRequest)).toBe(voiceHalo);
    cache.dispose();
    expect([body.width, body.height]).toEqual([0, 0]);
    expect([halo.width, halo.height]).toEqual([0, 0]);
    expect([voiceHalo.width, voiceHalo.height]).toEqual([0, 0]);
    const rebuilt = cache.getVoiceHalo(voiceRequest);
    expect(rebuilt).not.toBe(voiceHalo);
    expect(rebuilt.width).toBeGreaterThan(0);
  });
});

function request(): SpriteRequest {
  return {
    node: {
      id: 'c',
      parentId: 'r',
      kind: 'child',
      label: 'Child',
      state: 'unknown',
      providerId: null,
    },
    theme: 'dark',
    paletteName: 'silver',
    palette: {
      lit: '#e8e6f0',
      mid: '#898ba5',
      dark: '#41445d',
      rim: '#f1eff8',
    },
    size: 58,
    dpr: 2,
    inks: { ...NODE_THEMES.dark.ink },
  };
}

function fixture() {
  const paints: unknown[][] = [];
  const gradient = jest.fn(() => ({ addColorStop: jest.fn() }));
  const createCanvas = jest.fn(() => {
    const canvas = document.createElement('canvas');
    const ctx = {
      globalAlpha: 1,
      fillStyle: '',
      strokeStyle: '',
      createRadialGradient: gradient,
      createLinearGradient: gradient,
      save: jest.fn(),
      restore: jest.fn(),
      scale: jest.fn(),
      beginPath: jest.fn(),
      ellipse: jest.fn(),
      clip: jest.fn(),
      fillRect: jest.fn(),
      arc: jest.fn(),
      moveTo: jest.fn(),
      lineTo: jest.fn(),
      closePath: jest.fn(),
      setLineDash: (dash: number[]) => paints.push(['dash', dash]),
      drawImage: () => paints.push(['composite', ctx.globalAlpha]),
      fill: () => paints.push(['fill', ctx.fillStyle, ctx.globalAlpha]),
      stroke: () => paints.push(['stroke', ctx.strokeStyle, ctx.globalAlpha]),
      fillText: (label: string) =>
        paints.push(['text', label, ctx.fillStyle, ctx.globalAlpha]),
    };
    jest
      .spyOn(canvas, 'getContext')
      .mockReturnValue(ctx as unknown as CanvasRenderingContext2D);
    return canvas;
  });
  return {
    cache: new SpriteCache(createCanvas),
    paints,
    gradient,
    createCanvas,
  };
}

describe('AC-S2 body and halo cache', () => {
  it('validates pixel inputs before identity reuse and shares equal signatures', () => {
    const { cache } = fixture();
    const req = request();
    const first = cache.get(req);
    expect(cache.get(req)).toBe(first);
    expect(cache.get({ ...req, node: { ...req.node } })).toBe(first);
    let last = cache.get(req);
    const seen = new Set([last]);
    Object.assign(req.inks, { idle: '#aa0088' });
    expect(cache.get(req)).not.toBe(first);
    seen.add(cache.get(req));
    for (const change of [{ state: 'failed' }, { kind: 'agent' }]) {
      Object.assign(req.node, change);
      last = cache.get(req);
      expect(seen.has(last)).toBe(false);
      seen.add(last);
      expect(cache.get(req)).toBe(last);
    }
    const light = cache.get({ ...req, theme: 'light' });
    expect(light).not.toBe(last);
    expect(last.width).toBe(0);
  });
  it('changes CS and dashed ownership to CC and solid on the same child', () => {
    const { cache, paints } = fixture();
    const req = request();
    const persisted = cache.get(req);
    expect(paints).toContainEqual(['text', 'CS', req.palette.lit, 1]);
    expect(paints).toContainEqual(['dash', [3, 5]]);
    paints.length = 0;
    Object.assign(req.node, { tabId: 'live' });
    expect(cache.get(req)).not.toBe(persisted);
    expect(paints).toContainEqual(['text', 'CC', req.palette.lit, 1]);
    expect(paints).not.toContainEqual(['dash', [3, 5]]);
  });
  it.each(['silver', 'glyph'] as const)(
    'repaints %s in magenta and releases the obsolete canvas',
    (key) => {
      const { cache, paints } = fixture();
      const req = request();
      const old = cache.get(req);
      paints.length = 0;
      Object.assign(req, { [key]: '#ff00ff' });
      const next = cache.get(req);
      expect(next).not.toBe(old);
      expect(paints).toContainEqual(
        key === 'silver'
          ? ['stroke', '#ff00ff', 1]
          : ['text', '?', '#ff00ff', 1],
      );
      cache.prune(new Set(['c']));
      expect(old.width).toBe(0);
      expect(cache.get(req)).toBe(next);
      expect(cache.get(request())).not.toBe(old);
    },
  );
  it.each([
    ['unknown', 0.52],
    ['cancelled', 0.82],
  ] as const)(
    'composites %s once before full-strength status and badge',
    (state, alpha) => {
      const { cache, paints } = fixture();
      const req = request();
      cache.get({ ...req, node: { ...req.node, state } });
      expect(paints.filter((p) => p[0] === 'composite')).toEqual([
        ['composite', alpha],
      ]);
      const after = paints.slice(
        paints.findIndex((p) => p[0] === 'composite') + 1,
      );
      expect(after).toContainEqual(['stroke', NODE_THEMES.dark.ink.idle, 1]);
      expect(after).toContainEqual(['fill', NODE_THEMES.dark.ink.idle, 1]);
    },
  );
  it('prunes obsolete sizes, DPRs and departing nodes while retaining shared halos', () => {
    const { cache } = fixture();
    const req = request();
    for (const change of [{ size: 64 }, { dpr: 1 }]) {
      const body = cache.get(req),
        halo = cache.getHalo(req);
      Object.assign(req, change);
      const next = cache.get(req),
        light = cache.getHalo(req);
      cache.prune(new Set(['c']));
      expect(body.width).toBe(0);
      expect(halo.height).toBe(0);
      expect(next.width).toBeGreaterThan(0);
      expect(cache.getHalo(req)).toBe(light);
    }
    const other = { ...req, node: { ...req.node, id: 'other', tabId: 'live' } };
    const body = cache.get(other),
      halo = cache.getHalo(other);
    expect(cache.getHalo(req)).toBe(halo);
    cache.prune(new Set(['c']));
    expect(body.width).toBe(0);
    expect(halo.width).toBeGreaterThan(0);
    cache.prune(new Set());
    expect(halo.width).toBe(0);
  });
  it('AC-P1 reuses warm artwork for 25 completed nodes without gradients or effects', () => {
    const { cache, gradient, createCanvas } = fixture();
    const req = request();
    const nodes = Array.from({ length: 25 }, (_, i) => ({
      ...req,
      node: { ...req.node, id: String(i), state: 'completed' as const },
    }));
    for (const n of nodes) {
      cache.get(n);
      cache.getHalo(n);
    }
    gradient.mockClear();
    createCanvas.mockClear();
    const ctx = {
      save: jest.fn(),
      restore: jest.fn(),
      drawImage: jest.fn(),
      shadowBlur: 0,
      filter: 'none',
    } as unknown as CanvasRenderingContext2D;
    for (const n of nodes) {
      drawHalo(
        ctx,
        cache.getHalo(n),
        0,
        0,
        29,
        STATE_LOOK.completed,
        'dark',
        { f: 1, sc: 1 },
        0,
        false,
      );
      ctx.drawImage(cache.get(n), 0, 0);
    }
    expect(ctx.drawImage).toHaveBeenCalledTimes(50);
    expect(ctx.shadowBlur).toBe(0);
    expect(ctx.filter).toBe('none');
    expect(gradient).not.toHaveBeenCalled();
    expect(createCanvas).not.toHaveBeenCalled();
  });
});
