import { PROVIDER_BRAND_ART } from '@ptah-extension/ui/provider-brand-art';
import { PROVIDER_BRAND_SLUGS } from '@ptah-extension/ui';
import type { CommandWorkNode } from '../model/command-center.store';
import type { SceneInks } from './command-scene-renderer';
import {
  NODE_THEMES,
  STATE_LOOK,
  drawBadgeGlyph,
  type NodeLook,
} from './node-look';
export interface SpritePalette {
  readonly lit: string;
  readonly mid: string;
  readonly dark: string;
  readonly rim: string;
}

export type CanvasFactory = () => HTMLCanvasElement;

export interface SpriteRequest {
  readonly node: CommandWorkNode;
  readonly theme: 'light' | 'dark';
  readonly paletteName: string;
  readonly palette: SpritePalette;
  readonly size: number;
  readonly dpr: number;
  readonly inks: SceneInks;
  readonly silver?: string;
  readonly glyph?: string;
}

function monogram(label: string): string {
  const words = label.trim().split(/\s+/).filter(Boolean);
  return (
    words.length > 1 ? words[0][0] + words[1][0] : label.slice(0, 2)
  ).toUpperCase();
}

const LS = { halo: 0.18, mid: 0.06, contact: 0.06, wash: 0.12 };

function rgba(ink: string, alpha: number): string {
  // CSS custom properties can resolve to oklch as well as hex.
  if (!/^#[\da-f]{6}$/i.test(ink))
    return `color-mix(in srgb, ${ink} ${alpha * 100}%, transparent)`;
  const rgb = parseInt(ink.slice(1), 16);
  return `rgba(${rgb >> 16},${(rgb >> 8) & 255},${rgb & 255},${alpha})`;
}

function resolveSprite(request: SpriteRequest) {
  const { node, theme } = request;
  const colors = NODE_THEMES[theme];
  const look = STATE_LOOK[node.state];
  const ink = request.inks[look.ink];
  const r = Math.max(12, request.size) / 2;
  const dpr = Math.max(1, Math.min(2, request.dpr));
  const persisted =
    node.kind === 'child' && !node.tabId && node.state === 'unknown';
  const root = node.kind === 'root';
  const unknownChild = node.kind === 'child' && node.state === 'unknown';
  const slug =
    !root && !unknownChild && node.providerId
      ? (PROVIDER_BRAND_SLUGS[node.providerId] ?? '')
      : '';
  const mono = root
    ? 'P'
    : persisted
      ? 'CS'
      : node.kind === 'child'
        ? 'CC'
        : slug && PROVIDER_BRAND_ART[slug]
          ? ''
          : monogram(node.label);
  return {
    ...request,
    look,
    ink,
    r,
    dpr,
    persisted,
    root,
    slug,
    mono,
    colors,
    silver: request.silver ?? colors.silver,
    glyph: request.glyph ?? colors.glyph,
    haloKey: JSON.stringify([theme, ink, r, dpr]),
  };
}
type Sprite = ReturnType<typeof resolveSprite>;

function bodyKey(s: Sprite, logoReady: boolean): string {
  const { node, colors, palette } = s;
  return JSON.stringify([
    s.haloKey,
    node.kind,
    s.persisted,
    node.state,
    s.silver,
    s.glyph,
    colors.lensFill,
    colors.iconInk,
    colors.b1,
    s.paletteName,
    palette.lit,
    palette.mid,
    palette.dark,
    palette.rim,
    s.slug,
    s.mono,
    s.root && logoReady,
  ]);
}

function surface(factory: CanvasFactory, r: number, dpr: number) {
  const canvas = factory();
  const px = Math.ceil(r * 4.4 * dpr);
  canvas.width = canvas.height = px;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas 2D context unavailable');
  ctx.scale(dpr, dpr);
  return { canvas, ctx, px, c: px / (2 * dpr) };
}

function releaseUnused(
  cache: Map<string, HTMLCanvasElement>,
  live?: Set<string>,
): void {
  for (const [key, canvas] of cache) {
    if (live?.has(key)) continue;
    canvas.width = canvas.height = 0;
    cache.delete(key);
  }
}

/** Prepared once per changed node snapshot, never assembled in the render loop. */
export class SpriteCache {
  private readonly sprites = new Map<string, HTMLCanvasElement>();
  private readonly voiceHalos = new Map<string, HTMLCanvasElement>();
  private readonly halos = new Map<string, HTMLCanvasElement>();
  private readonly nodeKeys = new Map<
    string,
    {
      node: CommandWorkNode;
      key: string;
      haloKey: string;
      canvas: HTMLCanvasElement;
    }
  >();
  private theme: 'light' | 'dark' | null = null;
  private readonly logo: HTMLImageElement | null;
  private logoReady = false;

  public constructor(
    private readonly createCanvas: CanvasFactory,
    logoUri?: string,
    private readonly onLogoReady?: () => void,
    inherit?: SpriteCache,
  ) {
    this.logo =
      inherit?.logo ??
      (logoUri && typeof Image !== 'undefined' ? new Image() : null);
    if (this.logo) {
      if (inherit?.logo && this.logo.complete && this.logo.naturalWidth > 0) {
        this.logoReady = true;
        this.logo.onload = this.logo.onerror = null;
        return;
      }
      this.logo.onload = () => {
        this.logoReady = true;
        this.onLogoReady?.();
      };
      this.logo.onerror = () => {
        this.logoReady = false;
      };
      if (!inherit?.logo) this.logo.src = logoUri ?? '';
    }
  }
  private useTheme(theme: SpriteRequest['theme']): void {
    if (this.theme === theme) return;
    this.dispose();
    this.theme = theme;
  }

  public dispose(): void {
    releaseUnused(this.sprites);
    releaseUnused(this.halos);
    releaseUnused(this.voiceHalos);
    this.nodeKeys.clear();
  }

  public prune(liveNodeIds: ReadonlySet<string>): void {
    const bodies = new Set<string>(),
      halos = new Set<string>();
    for (const [id, entry] of this.nodeKeys) {
      if (!liveNodeIds.has(id)) {
        this.nodeKeys.delete(id);
        continue;
      }
      bodies.add(entry.key);
      if (entry.node.kind !== 'root') halos.add(entry.haloKey);
    }
    releaseUnused(this.sprites, bodies);
    releaseUnused(this.halos, halos);
  }

  public get(request: SpriteRequest): HTMLCanvasElement {
    this.useTheme(request.theme);
    const sprite = resolveSprite(request);
    const { node, haloKey } = sprite;
    const key = bodyKey(sprite, this.logoReady);
    const previous = this.nodeKeys.get(node.id);
    if (previous?.node === node && previous.key === key) return previous.canvas;
    let canvas = this.sprites.get(key);
    if (!canvas) {
      canvas = this.bake(sprite);
      this.sprites.set(key, canvas);
    }
    this.nodeKeys.set(node.id, { node, key, haloKey, canvas });
    return canvas;
  }

  public getHalo(request: SpriteRequest): HTMLCanvasElement {
    this.useTheme(request.theme);
    const { haloKey, ink: inkHex, r, dpr, theme } = resolveSprite(request);
    const hit = this.halos.get(haloKey);
    if (hit) return hit;
    const { canvas, ctx, c, px } = surface(this.createCanvas, r, dpr);
    if (theme === 'dark') {
      const g = ctx.createRadialGradient(c, c, r * 0.7, c, c, r * 2.1);
      g.addColorStop(0, rgba(inkHex, 1));
      g.addColorStop(0.35, rgba(inkHex, 0.42));
      g.addColorStop(1, rgba(inkHex, 0));
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, px, px);
    } else {
      // light theme: soft drop shadow under the sphere + faint ink wash instead of a glow
      let g = ctx.createRadialGradient(
        c,
        c + r * 0.34,
        r * 0.5,
        c,
        c + r * 0.34,
        r * 1.7,
      );
      g.addColorStop(0, `rgba(41,19,52,${LS.halo})`);
      g.addColorStop(0.5, `rgba(41,19,52,${LS.mid})`);
      g.addColorStop(1, 'rgba(41,19,52,0)');
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, px, px);
      g = ctx.createRadialGradient(c, c, r * 0.7, c, c, r * 1.7);
      g.addColorStop(0, rgba(inkHex, LS.wash));
      g.addColorStop(1, rgba(inkHex, 0));
      ctx.globalAlpha = 0.55;
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, px, px);
      ctx.globalAlpha = 1;
    }
    this.halos.set(haloKey, canvas);
    return canvas;
  }

  private bake(sprite: Sprite): HTMLCanvasElement {
    const { r, dpr, root, look } = sprite;
    const { canvas, ctx, c, px } = surface(this.createCanvas, r, dpr);
    const disc =
      look.dim === 1 || root ? null : surface(this.createCanvas, r, dpr);
    paintDisc(
      disc?.ctx ?? ctx,
      sprite,
      c,
      px,
      this.logoReady ? this.logo : null,
    );
    if (disc) {
      ctx.globalAlpha = look.dim;
      ctx.drawImage(disc.canvas, 0, 0, px / dpr, px / dpr);
      ctx.globalAlpha = 1;
      disc.canvas.width = disc.canvas.height = 0;
    }
    if (!root) paintStatus(ctx, sprite, c);
    return canvas;
  }

  /** Static soft halo; live microphone and speaker levels affect only the blit. */
  public getVoiceHalo(
    request: Pick<SpriteRequest, 'theme' | 'paletteName' | 'palette' | 'dpr'>,
  ): HTMLCanvasElement {
    this.useTheme(request.theme);
    const dpr = Math.max(1, Math.min(2, request.dpr));
    const key = [
      request.theme,
      request.paletteName,
      request.palette.rim,
      dpr,
    ].join('|');
    const cached = this.voiceHalos.get(key);
    if (cached) return cached;
    releaseUnused(this.voiceHalos);
    const canvas = this.createCanvas();
    canvas.width = Math.ceil(192 * dpr);
    canvas.height = Math.ceil(192 * dpr);
    const context = canvas.getContext('2d');
    if (!context) throw new Error('Canvas 2D context unavailable');
    context.scale(dpr, dpr);
    const glow = context.createRadialGradient(96, 96, 37, 96, 96, 96);
    glow.addColorStop(0, 'transparent');
    glow.addColorStop(0.49, request.palette.rim);
    glow.addColorStop(1, 'transparent');
    context.globalAlpha = 0.28;
    context.fillStyle = glow;
    context.fillRect(0, 0, 192, 192);
    this.voiceHalos.set(key, canvas);
    return canvas;
  }
}

function paintDisc(
  d: CanvasRenderingContext2D,
  sprite: Sprite,
  c: number,
  px: number,
  logo: HTMLImageElement | null,
): void {
  const {
    theme,
    colors: T,
    palette: pal,
    root: rootCoin,
    ink: inkHex,
    look,
    r,
  } = sprite;
  // 1 contact shadow (baked; dark theme keeps it subtle, light theme carries the depth)
  {
    const g = d.createRadialGradient(
      c + r * 0.06,
      c + r * 0.42,
      r * 0.2,
      c + r * 0.06,
      c + r * 0.42,
      r * 1.25,
    );
    g.addColorStop(
      0,
      `rgba(${T.shadow},${theme === 'dark' ? 0.3 : LS.contact})`,
    );
    g.addColorStop(1, `rgba(${T.shadow},0)`);
    d.fillStyle = g;
    d.beginPath();
    d.ellipse(
      c + r * 0.06,
      c + r * 0.46,
      r * 1.25,
      r * 1.05,
      0,
      0,
      Math.PI * 2,
    );
    d.fill();
  }
  // 2 body gradient (key light top-left, same as the existing sprite)
  {
    const g = d.createRadialGradient(
      c - r * 0.34,
      c - r * 0.4,
      r * 0.03,
      c + r * 0.16,
      c + r * 0.12,
      r * 1.18,
    );
    g.addColorStop(0, pal.lit);
    g.addColorStop(0.42, pal.mid);
    g.addColorStop(1, pal.dark);
    d.fillStyle = g;
    d.beginPath();
    d.arc(c, c, r, 0, Math.PI * 2);
    d.fill();
  }
  d.save();
  d.beginPath();
  d.arc(c, c, r, 0, Math.PI * 2);
  d.clip();
  // 3 fresnel rim light
  {
    const g = d.createRadialGradient(c, c, r * 0.78, c, c, r);
    g.addColorStop(0, 'rgba(255,255,255,0)');
    g.addColorStop(
      1,
      theme === 'dark' ? 'rgba(255,255,255,.34)' : 'rgba(255,255,255,.7)',
    );
    d.fillStyle = g;
    d.fillRect(0, 0, px, px);
  }
  // 4 bounce light: state ink leaks onto the lower-right terminator (dark: screen, light: faint wash)
  if (!rootCoin) {
    const g = d.createRadialGradient(
      c + r * 0.5,
      c + r * 0.55,
      0,
      c + r * 0.5,
      c + r * 0.55,
      r * 0.85,
    );
    g.addColorStop(
      0,
      rgba(
        inkHex,
        theme === 'dark' ? 0.42 * Math.min(1, look.glow * 2 + 0.2) : 0.22,
      ),
    );
    g.addColorStop(1, rgba(inkHex, 0));
    d.globalCompositeOperation = theme === 'dark' ? 'screen' : 'source-over';
    d.fillStyle = g;
    d.fillRect(0, 0, px, px);
    d.globalCompositeOperation = 'source-over';
  }
  d.restore();
  d.strokeStyle = pal.rim;
  d.lineWidth = 1.5;
  d.beginPath();
  d.arc(c, c, r, 0, Math.PI * 2);
  d.stroke();
  // 5 specular
  d.fillStyle =
    theme === 'dark' ? 'rgba(255,255,255,.30)' : 'rgba(255,255,255,.6)';
  d.beginPath();
  d.ellipse(
    c - r * 0.31,
    c - r * 0.48,
    r * 0.33,
    r * 0.14,
    -0.5,
    0,
    Math.PI * 2,
  );
  d.fill();
  if (rootCoin) {
    if (logo) {
      d.save();
      d.beginPath();
      d.arc(c, c, r * 0.91, 0, Math.PI * 2);
      d.clip();
      d.drawImage(logo, c - r * 0.91, c - r * 0.91, r * 1.82, r * 1.82);
      d.restore();
    } else {
      d.fillStyle = theme === 'dark' ? '#fff3ce' : '#2f241b';
      d.font = `600 ${Math.round(r * 0.93)}px Georgia, serif`;
      d.textAlign = 'center';
      d.textBaseline = 'middle';
      d.fillText('P', c, c + 2);
    }
    d.strokeStyle =
      theme === 'dark' ? 'rgba(60,45,20,.45)' : 'rgba(70,50,20,.4)';
    d.lineWidth = 1.2;
    d.beginPath();
    d.arc(c, c, r * 0.86, 0, Math.PI * 2);
    d.stroke();
  } else {
    // 6 lens: recessed disc, inner top shadow, inner ink glow, then icon (part of the disc: dimmed together with it)
    d.fillStyle = T.lensFill;
    d.beginPath();
    d.arc(c, c, r * 0.59, 0, Math.PI * 2);
    d.fill();
    d.save();
    d.beginPath();
    d.arc(c, c, r * 0.59, 0, Math.PI * 2);
    d.clip();
    let g = d.createLinearGradient(0, c - r * 0.59, 0, c + r * 0.2);
    g.addColorStop(0, 'rgba(0,0,0,.38)');
    g.addColorStop(1, 'rgba(0,0,0,0)');
    d.fillStyle = g;
    d.fillRect(0, 0, px, px);
    g = d.createRadialGradient(c, c, r * 0.28, c, c, r * 0.59);
    g.addColorStop(0, rgba(inkHex, 0));
    g.addColorStop(
      1,
      rgba(
        inkHex,
        theme === 'dark' ? 0.34 * Math.min(1, look.glow * 2 + 0.25) : 0.14,
      ),
    );
    d.fillStyle = g;
    d.fillRect(0, 0, px, px);
    d.restore();
    d.strokeStyle = pal.rim;
    d.lineWidth = 1;
    d.beginPath();
    d.arc(c, c, r * 0.59, 0, Math.PI * 2);
    d.stroke();
    paintMark(d, sprite, c);
  }
}

function paintMark(
  context: CanvasRenderingContext2D,
  sprite: Sprite,
  center: number,
): void {
  const { slug, r: radius, mono: fallback, palette, colors } = sprite;
  const artwork = slug ? PROVIDER_BRAND_ART[slug] : undefined;
  if (artwork) {
    const box = (artwork.viewBox ?? '0 0 24 24').split(' ').map(Number);
    const extent = Math.max(12, radius * 0.86);
    context.save();
    context.translate(center - extent / 2, center - extent / 2);
    context.scale(extent / box[2], extent / box[3]);
    context.translate(-box[0], -box[1]);
    for (const part of artwork.paths) {
      context.globalAlpha = part.opacity ?? 1;
      context.fillStyle = colors.iconInk ?? part.fill ?? palette.lit;
      context.fill(new Path2D(part.d), part.fillRule ?? 'nonzero');
    }
    context.restore();
  } else {
    context.fillStyle = colors.iconInk ?? palette.lit;
    context.font = `700 ${Math.max(11, Math.round(radius * 0.45))}px ui-monospace, monospace`;
    context.textAlign = 'center';
    context.textBaseline = 'middle';
    context.fillText(fallback, center, center + 1);
  }
}

function ringStyle(
  ctx: CanvasRenderingContext2D,
  kind: NodeLook['ring'],
  inkHex: string,
  theme: SpriteRequest['theme'],
): void {
  ctx.setLineDash([]);
  ctx.lineCap = 'butt';
  ctx.strokeStyle = inkHex;
  ctx.lineWidth = 2.5;
  switch (kind) {
    case 'solid':
      ctx.lineWidth = 1.5;
      ctx.strokeStyle = theme === 'dark' ? rgba(inkHex, 0.8) : inkHex;
      break;
    case 'dashed':
      ctx.lineWidth = 2;
      ctx.setLineDash([2, 5]);
      break;
    case 'dotted':
      ctx.lineCap = 'round';
      ctx.setLineDash([0.1, 6.5]);
      break;
    case 'long':
      ctx.lineWidth = 2;
      ctx.setLineDash([10, 7]);
      break;
    case 'segment':
      ctx.setLineDash([17, 5]);
      break;
    case 'arcS':
    case 'arcL':
      ctx.lineWidth = 2.5;
      ctx.strokeStyle = rgba(inkHex, 0.28);
      break; // faint track; arc drawn per frame
  }
}

function paintStatus(
  ctx: CanvasRenderingContext2D,
  sprite: Sprite,
  c: number,
): void {
  const {
    look,
    theme,
    ink: inkHex,
    colors: T,
    r,
    node,
    persisted,
    silver,
    glyph,
  } = sprite;
  ringStyle(ctx, look.ring, inkHex, theme);
  ctx.beginPath();
  ctx.arc(c, c, r + 6, 0, Math.PI * 2);
  ctx.stroke();
  ctx.setLineDash([]);
  ctx.lineCap = 'butt';
  if (node.kind === 'child') {
    ctx.strokeStyle = silver;
    ctx.lineWidth = 1;
    ctx.setLineDash(persisted ? [3, 5] : []);
    ctx.beginPath();
    ctx.arc(c, c, r + 13, 0, Math.PI * 2);
    ctx.stroke();
    ctx.setLineDash([]);
  }
  if (look.badge) {
    const bx = c + (r + 8) * Math.SQRT1_2,
      by = c - (r + 8) * Math.SQRT1_2;
    ctx.fillStyle = inkHex;
    ctx.strokeStyle = T.b1;
    ctx.lineWidth = 1.8;
    ctx.beginPath();
    if (look.badge === 'ask') {
      const dd = 10;
      ctx.moveTo(bx, by - dd);
      ctx.lineTo(bx + dd, by);
      ctx.lineTo(bx, by + dd);
      ctx.lineTo(bx - dd, by);
      ctx.closePath();
    } else ctx.arc(bx, by, 8, 0, Math.PI * 2);
    ctx.stroke();
    ctx.fill();
    drawBadgeGlyph(look.badge, ctx, bx, by, glyph);
  }
}
