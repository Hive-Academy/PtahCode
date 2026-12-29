import type { CommandWorkState } from '../model/command-center.store';
import type { SceneInks } from './command-scene-renderer';

export interface NodeLook {
  readonly ink: keyof SceneInks;
  readonly glow: number;
  readonly lift: number;
  readonly motion: 'none' | 'orbit' | 'breathe' | 'pulse' | 'flicker';
  readonly ring:
    | 'solid'
    | 'dashed'
    | 'dotted'
    | 'arcS'
    | 'arcL'
    | 'full'
    | 'segment'
    | 'long';
  readonly badge:
    | 'unknown'
    | 'queued'
    | 'spark'
    | 'play'
    | 'ask'
    | 'check'
    | 'x'
    | 'slash'
    | null;
  readonly dim: number;
  readonly reduced: number;
}

export const NODE_THEMES = {
  dark: {
    name: 'anubis',
    b1: '#131317',
    b2: '#1a1a20',
    bc: '#e8e6e1',
    bcm: '#989291',
    ink: {
      run: '#3b82f6',
      need: '#f97316',
      err: '#ef4444',
      done: '#16a34a',
      idle: '#9ca3af',
    },
    silver: '#898ba5',
    gold: '#f5d97d',
    rootGold: '#f7deaa',
    rootGlow: 'rgba(238,178,77,0.3)',
    glyph: '#131317',
    lensFill: 'rgba(10,15,23,0.69)',
    iconInk: null,
    shadow: '0,0,0',
  },
  light: {
    name: 'anubis-light',
    b1: '#faf7f5',
    b2: '#efeae6',
    bc: '#291334',
    bcm: '#745665',
    ink: {
      run: '#2a56c6',
      need: '#8f5200',
      err: '#b4232a',
      done: '#13713a',
      idle: '#6b6570',
    },
    silver: '#777a91',
    gold: '#8f5b13',
    rootGold: '#8f5b13',
    rootGlow: 'rgba(211,140,42,0.22)',
    glyph: '#ffffff',
    lensFill: 'rgba(255,252,245,0.8)',
    iconInk: '#2f241b',
    shadow: '41,19,52',
  },
} as const;

export const STATE_LOOK: Record<CommandWorkState, NodeLook> = {
  idle: {
    ink: 'idle',
    glow: 0.1,
    lift: 0.18,
    motion: 'none',
    ring: 'solid',
    badge: null,
    dim: 1,
    reduced: 1,
  },
  unknown: {
    ink: 'idle',
    glow: 0,
    lift: 0.1,
    motion: 'none',
    ring: 'dashed',
    badge: 'unknown',
    dim: 0.52,
    reduced: 1,
  },
  queued: {
    ink: 'idle',
    glow: 0.08,
    lift: 0.14,
    motion: 'none',
    ring: 'dotted',
    badge: 'queued',
    dim: 1,
    reduced: 1,
  },
  starting: {
    ink: 'run',
    glow: 0.38,
    lift: 0.26,
    motion: 'orbit',
    ring: 'arcS',
    badge: 'spark',
    dim: 1,
    reduced: 1,
  },
  running: {
    ink: 'run',
    glow: 0.5,
    lift: 0.3,
    motion: 'breathe',
    ring: 'arcL',
    badge: 'play',
    dim: 1,
    reduced: 0.8,
  },
  'awaiting input': {
    ink: 'need',
    glow: 0.55,
    lift: 0.28,
    motion: 'pulse',
    ring: 'full',
    badge: 'ask',
    dim: 1,
    reduced: 0.85,
  },
  completed: {
    ink: 'done',
    glow: 0.28,
    lift: 0.22,
    motion: 'none',
    ring: 'full',
    badge: 'check',
    dim: 1,
    reduced: 1,
  },
  failed: {
    ink: 'err',
    glow: 0.45,
    lift: 0.26,
    motion: 'flicker',
    ring: 'segment',
    badge: 'x',
    dim: 1,
    reduced: 0.9,
  },
  cancelled: {
    ink: 'idle',
    glow: 0,
    lift: 0.12,
    motion: 'none',
    ring: 'long',
    badge: 'slash',
    dim: 0.82,
    reduced: 1,
  },
};

export function nodePhase(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return ((h >>> 0) % 1000) / 1000;
}

export const FAILED_ATTENTION_MS = 10_000;
const FAILED_BLEND_MS = 1_500;

export function motionOf(
  look: NodeLook,
  time: number,
  phase: number,
  reducedMotion: boolean,
  calm: number,
  failureAgeMs = 0,
) {
  const m = look.motion;
  if (reducedMotion || (m === 'flicker' && failureAgeMs >= FAILED_ATTENTION_MS))
    return { f: look.reduced, sc: 1 };
  if (m === 'none' || m === 'orbit') return { f: 1, sc: 1 };
  const cycle = (period: number, offset = phase) =>
    2 * Math.PI * (time / period + offset);
  const u =
    m === 'flicker'
      ? 0.5 +
        0.5 *
          (0.85 * Math.sin(cycle(1300)) +
            0.15 * Math.sin(cycle(4100, phase * 0.7)))
      : 0.5 - 0.5 * Math.cos(cycle(m === 'breathe' ? 2400 : 1600));
  const depth = m === 'breathe' ? 0.4 : m === 'pulse' ? 0.45 : 0.26;
  const scale = m === 'breathe' ? 0.04 : m === 'pulse' ? 0.06 : 0;
  const f = 1 - depth * calm * (1 - u);
  if (m === 'flicker' && failureAgeMs > FAILED_ATTENTION_MS - FAILED_BLEND_MS) {
    const remaining = (FAILED_ATTENTION_MS - failureAgeMs) / FAILED_BLEND_MS;
    const weight = remaining * remaining * (3 - 2 * remaining);
    return { f: look.reduced + (f - look.reduced) * weight, sc: 1 };
  }
  return { f, sc: 1 + scale * calm * u };
}

export const DARK_HALO_CAP = 0.45;
const BOOST = { hover: 0.4, selected: 0.25 };
export const BOOST_MAX = 1 + BOOST.hover + BOOST.selected;

export function drawHalo(
  ctx: CanvasRenderingContext2D,
  image: CanvasImageSource,
  x: number,
  y: number,
  r: number,
  look: NodeLook,
  theme: keyof typeof NODE_THEMES,
  motion: ReturnType<typeof motionOf>,
  hover: number,
  selected: boolean,
): void {
  const dark = theme === 'dark';
  const alpha = (dark ? look.glow : look.lift) * motion.f;
  if (alpha <= 0.004) return;
  const boost = 1 + BOOST.hover * hover + (selected ? BOOST.selected : 0);
  const size = r * 4.4 * motion.sc * (1 + 0.06 * hover);
  ctx.save();
  ctx.globalCompositeOperation = dark ? 'lighter' : 'source-over';
  ctx.globalAlpha = Math.min(dark ? DARK_HALO_CAP : 1, alpha * boost);
  ctx.drawImage(image, x - size / 2, y - size / 2, size, size);
  ctx.restore();
}

export function drawBadgeGlyph(
  g: NonNullable<NodeLook['badge']>,
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  glyph: string,
): void {
  const u = g === 'ask' ? 6 : 6.2;
  ctx.strokeStyle = glyph;
  ctx.fillStyle = glyph;
  ctx.lineWidth = 1.7;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.beginPath();
  const M = (x: number, y: number) => ctx.moveTo(cx + x * u, cy + y * u),
    Li = (x: number, y: number) => ctx.lineTo(cx + x * u, cy + y * u);
  if (g === 'check') {
    M(-0.55, 0.02);
    Li(-0.15, 0.42);
    Li(0.58, -0.42);
    ctx.stroke();
  } else if (g === 'x') {
    M(-0.45, -0.45);
    Li(0.45, 0.45);
    M(0.45, -0.45);
    Li(-0.45, 0.45);
    ctx.stroke();
  } else if (g === 'slash') {
    ctx.arc(cx, cy, 0.58 * u, 0, Math.PI * 2);
    M(-0.42, 0.42);
    Li(0.42, -0.42);
    ctx.stroke();
  } else if (g === 'play') {
    M(-0.28, -0.5);
    Li(0.52, 0);
    Li(-0.28, 0.5);
    ctx.closePath();
    ctx.fill();
  } else if (g === 'spark') {
    M(0, -0.7);
    Li(0.2, -0.2);
    Li(0.7, 0);
    Li(0.2, 0.2);
    Li(0, 0.7);
    Li(-0.2, 0.2);
    Li(-0.7, 0);
    Li(-0.2, -0.2);
    ctx.closePath();
    ctx.fill();
  } else if (g === 'queued') {
    for (const dx of [-0.5, 0, 0.5]) {
      ctx.beginPath();
      ctx.arc(cx + dx * u, cy, 0.17 * u, 0, Math.PI * 2);
      ctx.fill();
    }
  } else {
    ctx.font = `700 ${Math.round(u * 1.5)}px system-ui`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('?', cx, cy + 0.5);
  }
}
