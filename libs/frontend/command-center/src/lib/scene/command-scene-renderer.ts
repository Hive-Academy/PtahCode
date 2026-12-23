import type {
  CommandVoiceState,
  CommandWorkState,
} from '../model/command-center.store';
import {
  type SceneLayout,
  type SceneNode,
  type SceneRect,
} from './scene-layout';
import { drawRootGlow, drawSceneDecoration } from './command-scene-decoration';
import {
  breathingDepthFactor,
  drawStatus,
  drawVoiceRing,
} from './command-scene-status';
import {
  drawHalo,
  FAILED_ATTENTION_MS,
  motionOf,
  nodePhase,
  NODE_THEMES,
  STATE_LOOK,
} from './node-look';
import { VoiceRippleEmitter } from './command-scene-ripples';
import { drawBackdropTwinkle } from './command-scene-twinkle';
import { DelegationPulseEmitter } from './command-scene-pulses';

export interface SceneSprite {
  readonly id: string;
  readonly image: CanvasImageSource;
  readonly halo?: CanvasImageSource;
  readonly rim?: string;
}

export interface SceneLabel {
  readonly id: string;
  readonly element: HTMLElement;
  readonly width: number;
  readonly height: number;
}

export interface SceneRenderSnapshot {
  readonly layout: SceneLayout;
  /** Includes failed nodes temporarily excluded by placement or the admission cap. */
  readonly projectedFailedIds?: ReadonlySet<string>;
  readonly contextRevision?: number;
  readonly sceneRect?: SceneRect;
  readonly sprites: readonly SceneSprite[];
  readonly labels: readonly SceneLabel[];
  readonly selectedId: string | null;
  readonly hoveredId: string | null;
  readonly inks: SceneInks;
  readonly voiceState: CommandVoiceState;
  readonly inputLevel: number;
  readonly outputLevel: number;
  readonly reducedMotion: boolean;
  readonly theme: 'light' | 'dark';
  readonly voiceHalo?: CanvasImageSource;
}

export interface SceneInks {
  readonly run: string;
  readonly need: string;
  readonly err: string;
  readonly done: string;
  readonly idle: string;
}

export type SceneVoiceSnapshot = Pick<
  SceneRenderSnapshot,
  'voiceState' | 'inputLevel' | 'outputLevel'
>;

// Leave 3 ms of jitter margin so an early second frame at 60 Hz still paints.
const MIN_PAINT_INTERVAL_MS = 30;

/** Voice states that keep the root animating even when it is alone. */
const LIVE_VOICE_STATES: ReadonlySet<CommandVoiceState> = new Set([
  'listening',
  'thinking',
  'speaking',
]);

const ACTIVE_NODE_STATES: ReadonlySet<CommandWorkState> = new Set([
  'starting',
  'running',
  'awaiting input',
]);

/** Graphic ink for child rings, orbits and ownership tethers. */
export const CHILD_SILVER_INK = {
  dark: '#898ba5',
  light: '#777a91',
} as const;

export class CommandSceneRenderer {
  private snapshot: SceneRenderSnapshot | null = null;
  private voice: SceneVoiceSnapshot = {
    voiceState: 'idle',
    inputLevel: 0,
    outputLevel: 0,
  };
  private frameId = 0;
  private hidden = false;
  private disposed = false;
  private active = false;
  // A null timestamp means the current failure has yet to be painted.
  private readonly failedSince = new Map<string, number | null>();
  private ambientTime = 0;
  private ambientClockRunning = false;
  private loopRunning = false;
  private needsPaint = true;
  private lastPaintTime = Number.NEGATIVE_INFINITY;
  private anchor: HTMLElement | null = null;
  private anchorNodeId: string | null = null;
  private readonly spriteById = new Map<string, SceneSprite>();
  private hoveredId: string | null = null;
  private plateHoverId: string | null = null;
  private focusedId: string | null = null;
  private pinnedId: string | null = null;
  private readonly hoverMix = new Map<string, number>();
  private delegates: { node: SceneNode; scale: number }[] = [];
  private readonly labelById = new Map<string, SceneLabel>();
  private readonly labelStyles = new Map<
    HTMLElement,
    { display: string; transform: string }
  >();
  private readonly nodeById = new Map<string, SceneNode>();
  private readonly tetheredIds = new Set<string>();
  private readonly links = new Map<string, CanvasGradient>();
  private readonly ripples = new VoiceRippleEmitter();
  private readonly pulses = new DelegationPulseEmitter();
  private linkSignature = '';
  private backdrop: HTMLCanvasElement | null = null;
  private backdropSignature = '';
  private meter: HTMLElement | null = null;
  private lastMeterTime = 0;
  private lastFrameTime = 0;
  private lastAnchorTransform: string | null = null;

  public constructor(
    private readonly canvas: HTMLCanvasElement,
    private readonly context: CanvasRenderingContext2D,
    // Wrapped: `this.requestFrame(...)` would call the native function with the
    // renderer as receiver, which Chromium rejects ("Illegal invocation") now
    // that zone.js no longer patches these globals.
    private readonly requestFrame: (
      callback: FrameRequestCallback,
    ) => number = (callback) => requestAnimationFrame(callback),
    private readonly cancelFrame: (id: number) => void = (id) =>
      cancelAnimationFrame(id),
    private readonly createCanvas: () => HTMLCanvasElement = () =>
      document.createElement('canvas'),
  ) {}

  public setSnapshot(snapshot: SceneRenderSnapshot): void {
    if (
      this.voice.voiceState !== snapshot.voiceState ||
      (this.snapshot?.reducedMotion === false && snapshot.reducedMotion) ||
      (this.snapshot && this.snapshot.theme !== snapshot.theme)
    )
      this.ripples.clear();
    if (
      this.snapshot &&
      (this.snapshot.theme !== snapshot.theme ||
        this.snapshot.reducedMotion !== snapshot.reducedMotion)
    )
      this.pulses.clear();
    this.pulses.observe(snapshot.layout, this.hidden || snapshot.reducedMotion);
    this.prepareBackdrop(snapshot);
    this.snapshot = snapshot;
    this.voice = {
      voiceState: snapshot.voiceState,
      inputLevel: snapshot.inputLevel,
      outputLevel: snapshot.outputLevel,
    };
    this.spriteById.clear();
    this.labelById.clear();
    this.labelStyles.clear();
    this.nodeById.clear();
    this.tetheredIds.clear();
    for (const tether of snapshot.layout.tethers ?? [])
      this.tetheredIds.add(tether.fromId);
    for (const sprite of snapshot.sprites)
      this.spriteById.set(sprite.id, sprite);
    for (const label of snapshot.labels) this.labelById.set(label.id, label);
    for (const node of snapshot.layout.nodes) {
      this.nodeById.set(node.node.id, node);
      if (node.node.state === 'failed' && !this.failedSince.has(node.node.id))
        this.failedSince.set(node.node.id, null);
    }
    for (const id of this.failedSince.keys())
      if (
        this.nodeById.get(id)?.node.state !== 'failed' &&
        !snapshot.projectedFailedIds?.has(id)
      )
        this.failedSince.delete(id);
    this.prepareLinks(snapshot);
    this.hoveredId = snapshot.hoveredId;
    this.delegates = snapshot.layout.nodes
      .filter((n) => n.kind !== 'root')
      .map((node) => ({
        node: { ...node, radius: Math.round(node.radius * 2) / 2 },
        scale: 1,
      }));
    for (const id of this.hoverMix.keys())
      if (!this.nodeById.has(id)) this.hoverMix.delete(id);
    this.recomputeActive();
    this.invalidate();
  }

  public setVoice(voice: SceneVoiceSnapshot): void {
    const stateChanged = this.voice.voiceState !== voice.voiceState;
    if (stateChanged) this.ripples.clear();
    this.voice = voice;
    if (!this.snapshot) return;
    if (stateChanged) this.recomputeActive();
    if (!stateChanged && this.snapshot.reducedMotion) return;
    this.invalidate(stateChanged);
  }

  public setHoveredId(id: string | null): void {
    if (this.hoveredId === id) return;
    this.hoveredId = id;
    this.invalidate();
  }

  public setPlateHoverId(id: string | null): void {
    if (this.plateHoverId === id) return;
    this.plateHoverId = id;
    this.invalidate();
  }

  public setFocusedId(id: string | null): void {
    if (this.focusedId === id) return;
    this.focusedId = id;
    this.invalidate();
  }

  public setPinnedId(id: string | null): void {
    if (this.pinnedId === id) return;
    this.pinnedId = id;
    this.invalidate();
  }

  public setCardAnchor(
    element: HTMLElement | null,
    nodeId: string | null,
  ): void {
    if (this.anchor !== element && this.anchor)
      this.anchor.style.transform = '';
    if (this.anchor !== element) this.lastAnchorTransform = null;
    this.anchor = element;
    this.anchorNodeId = nodeId;
    if (element && nodeId === null && this.lastAnchorTransform !== '') {
      element.style.transform = '';
      this.lastAnchorTransform = '';
    }
    this.invalidate();
  }

  public setMeter(element: HTMLElement | null): void {
    this.meter = element;
  }

  public setHidden(hidden: boolean): void {
    this.hidden = hidden;
    if (hidden) {
      this.loopRunning = false;
      this.ambientClockRunning = false;
      this.pulses.clear();
      if (this.snapshot) this.pulses.observe(this.snapshot.layout, true);
    }
    if (hidden && this.frameId) {
      this.cancelFrame(this.frameId);
      this.frameId = 0;
    } else if (!hidden) this.invalidate();
  }

  public invalidate(immediate = true): void {
    this.needsPaint ||= immediate || !this.frameId;
    if (!this.hidden && !this.disposed && this.snapshot && !this.frameId)
      this.frameId = this.requestFrame(this.draw);
  }

  public hitTest(x: number, y: number): string | null {
    const nodes = this.snapshot?.layout.nodes;
    if (!nodes) return null;
    for (let index = nodes.length - 1; index >= 0; index--) {
      const node = nodes[index];
      const dx = x - node.x;
      const dy = y - node.y;
      // The smaller medallion keeps at least a 48px-wide hit circle.
      const radius = Math.max(node.radius + 8, 24);
      if (dx * dx + dy * dy <= radius * radius) return node.node.id;
    }
    // Give the original node targets priority over protruding badges.
    for (let i = this.delegates.length - 1; i >= 0; i--) {
      const { node, scale } = this.delegates[i];
      if (!STATE_LOOK[node.node.state].badge) continue;
      const offset = (node.radius + 8) * Math.SQRT1_2 * scale;
      if (Math.hypot(x - node.x - offset, y - node.y + offset) <= 11 * scale)
        return node.node.id;
    }
    return null;
  }

  public destroy(): void {
    this.disposed = true;
    this.ripples.clear();
    this.pulses.clear();
    if (this.frameId) this.cancelFrame(this.frameId);
    this.frameId = 0;
    this.spriteById.clear();
    this.labelById.clear();
    this.labelStyles.clear();
    this.nodeById.clear();
    this.links.clear();
    if (this.backdrop) {
      this.backdrop.width = 0;
      this.backdrop.height = 0;
      this.backdrop = null;
    }
    if (this.anchor) this.anchor.style.transform = '';
    this.delegates = [];
    this.hoverMix.clear();
    this.snapshot = null;
    this.failedSince.clear();
  }

  private recomputeActive(paintTime?: number): void {
    const snapshot = this.snapshot;
    let failureNeedsAttention = false;
    for (const {
      node: { id, state },
    } of snapshot?.layout.nodes ?? []) {
      if (state !== 'failed') continue;
      const since = this.failedSince.get(id) ?? null;
      if (since === null && paintTime !== undefined)
        this.failedSince.set(id, paintTime);
      if (
        since === null ||
        (paintTime ?? this.lastPaintTime) - since < FAILED_ATTENTION_MS
      )
        failureNeedsAttention = true;
    }
    this.active =
      !!snapshot &&
      !snapshot.reducedMotion &&
      (failureNeedsAttention ||
        LIVE_VOICE_STATES.has(this.voice.voiceState) ||
        snapshot.layout.nodes.some(({ node }) =>
          ACTIVE_NODE_STATES.has(node.state),
        ));
    if (!this.active) this.ambientClockRunning = false;
  }

  private prepareBackdrop(snapshot: SceneRenderSnapshot): void {
    const width = this.canvas.clientWidth;
    const height = this.canvas.clientHeight;
    const dpr = Math.min(
      2,
      Math.max(1, this.canvas.width / Math.max(1, width)),
    );
    const sceneRect = snapshot.sceneRect ?? {
      x: 0,
      y: 0,
      width,
      height,
    };
    const orbitCount = snapshot.layout.orbitCount;
    const signature = `${snapshot.contextRevision ?? 0}|${width}|${height}|${dpr}|${snapshot.theme}|${sceneRect.x},${sceneRect.y},${sceneRect.width},${sceneRect.height}|${orbitCount > 8 ? 2 : orbitCount > 0 ? 1 : 0}`;
    if (signature === this.backdropSignature) return;
    if (this.backdrop) {
      this.backdrop.width = 0;
      this.backdrop.height = 0;
      this.backdrop = null;
    }
    this.backdropSignature = signature;
    if (width < 1 || height < 1) return;
    const canvas = this.createCanvas();
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    const context = canvas.getContext('2d');
    if (!context) throw new Error('Canvas 2D context unavailable');
    context.setTransform(dpr, 0, 0, dpr, 0, 0);
    const { theme } = snapshot;
    drawSceneDecoration(context, width, height, theme, sceneRect, orbitCount);
    this.backdrop = canvas;
  }

  private prepareLinks(snapshot: SceneRenderSnapshot): void {
    const byId = this.nodeById;
    const rims = new Map(
      snapshot.sprites.map((sprite) => [sprite.id, sprite.rim]),
    );
    const signature =
      snapshot.layout.nodes
        .map((node) => {
          const parent = node.node.parentId
            ? byId.get(node.node.parentId)
            : null;
          return parent
            ? `${node.node.id}:${parent.x},${parent.y},${node.x},${node.y}:${rims.get(parent.node.id)},${rims.get(node.node.id)}`
            : '';
        })
        .join('|') + `|${snapshot.theme}|${this.backdropSignature}`;
    if (signature === this.linkSignature) return;
    this.links.clear();
    for (const node of snapshot.layout.nodes) {
      const parent = node.node.parentId ? byId.get(node.node.parentId) : null;
      if (!parent) continue;
      const gradient = this.context.createLinearGradient(
        parent.x,
        parent.y,
        node.x,
        node.y,
      );
      const fallback = snapshot.theme === 'dark' ? '#6b6388' : '#aaa1b1';
      gradient.addColorStop(0, rims.get(parent.node.id) || fallback);
      gradient.addColorStop(1, rims.get(node.node.id) || fallback);
      this.links.set(node.node.id, gradient);
    }
    this.linkSignature = signature;
  }

  private drawBody(node: SceneNode, scale: number): void {
    const sprite = this.spriteById.get(node.node.id);
    if (!sprite) return;
    const size = node.radius * 4.4 * scale;
    const { x, y } = node;
    this.context.drawImage(
      sprite.image,
      x - size / 2,
      y - size / 2,
      size,
      size,
    );
  }

  private protectNeighbours(node: SceneNode, layout: SceneLayout): void {
    const ctx = this.context;
    const reach = node.radius + (node.kind === 'root' ? 36 : 22);
    const exclude = (x: number, y: number, r: number) => {
      if ((x - node.x) ** 2 + (y - node.y) ** 2 > (reach + r) ** 2) return;
      ctx.beginPath();
      ctx.rect(node.x - reach, node.y - reach, reach * 2, reach * 2);
      ctx.moveTo(x + r, y);
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.clip('evenodd');
    };
    for (const other of layout.nodes) {
      if (other === node || other.kind === 'root') continue;
      const look = STATE_LOOK[other.node.state];
      const peak =
        look.motion === 'pulse' ? 1.06 : look.motion === 'breathe' ? 1.04 : 1;
      const scale = peak * (1 + 0.04 * (this.hoverMix.get(other.node.id) ?? 0));
      const r = Math.round(other.radius * 2) / 2;
      exclude(
        other.x,
        other.y,
        (r + (other.node.kind === 'child' ? 13.5 : 10.75)) * scale + 2,
      );
      if (look.badge) {
        const offset = (r + 8) * scale * Math.SQRT1_2;
        exclude(other.x + offset, other.y - offset, 11 * scale + 2);
      }
    }
  }

  private drawInteraction(
    node: SceneNode,
    snapshot: SceneRenderSnapshot,
  ): void {
    const id = node.node.id;
    const mix = this.hoverMix.get(id) ?? 0;
    const pinned = id === this.pinnedId;
    const selected = id === snapshot.selectedId;
    const focused = id === this.focusedId;
    if (mix <= 0.02 && !pinned && !selected && !focused) return;
    const ctx = this.context;
    const theme = NODE_THEMES[snapshot.theme];
    const root = node.kind === 'root';
    const ring = (offset: number, width: number, ink: string) => {
      ctx.strokeStyle = ink;
      ctx.lineWidth = width;
      ctx.beginPath();
      ctx.arc(node.x, node.y, node.radius + offset, 0, Math.PI * 2);
      ctx.stroke();
    };
    ctx.save();
    this.protectNeighbours(node, snapshot.layout);
    if (mix > 0.02) {
      ctx.globalAlpha = mix;
      ring(root ? 31 : 16, 1.5, snapshot.inks.idle);
      ctx.globalAlpha = 1;
    }
    if (selected || pinned) {
      ctx.setLineDash(pinned ? [] : [2, 6]);
      ctx.lineDashOffset =
        snapshot.reducedMotion || pinned ? 0 : -this.ambientTime * 0.004;
      ring(root ? 26 : 17, 1.6, theme.gold);
      ctx.setLineDash([]);
      ctx.lineDashOffset = 0;
      if (!root) {
        ctx.lineWidth = 2;
        ctx.beginPath();
        const { x, y, radius: r } = node;
        for (const sign of [-1, 1]) {
          ctx.moveTo(x + sign * (r + 13), y);
          ctx.lineTo(x + sign * (r + 20), y);
          ctx.moveTo(x, y + sign * (r + 13));
          ctx.lineTo(x, y + sign * (r + 20));
        }
        ctx.stroke();
      }
    }
    if (focused) {
      ring(root ? 34 : 20.5, root ? 4 : 3, theme.b1);
      ring(root ? 34 : 20.5, 2, theme.bc);
    }
    ctx.restore();
  }

  private readonly draw = (time: number): void => {
    this.frameId = 0;
    const snapshot = this.snapshot;
    if (!snapshot || this.hidden || this.disposed) return;
    if (time < this.lastPaintTime) {
      const shift = time - this.lastPaintTime;
      for (const [id, since] of this.failedSince) {
        if (since !== null) this.failedSince.set(id, since + shift);
      }
      this.lastPaintTime = time;
      this.lastMeterTime = time;
      this.needsPaint = true;
    }
    if (!this.needsPaint && time - this.lastPaintTime < MIN_PAINT_INTERVAL_MS) {
      this.frameId = this.requestFrame(this.draw);
      return;
    }
    this.needsPaint = false;
    if (this.failedSince.size) this.recomputeActive(time);
    const dt = Number.isFinite(this.lastPaintTime)
      ? Math.min(100, time - this.lastPaintTime)
      : 16;
    this.lastPaintTime = time;
    const started = performance.now();
    const width = this.canvas.clientWidth;
    const height = this.canvas.clientHeight;
    const context = this.context;
    const dpr = Math.min(
      2,
      Math.max(1, this.canvas.width / Math.max(1, width)),
    );
    context.setTransform(dpr, 0, 0, dpr, 0, 0);
    context.clearRect(0, 0, width, height);
    if (this.backdrop && this.backdrop.width > 0 && this.backdrop.height > 0)
      context.drawImage(this.backdrop, 0, 0, width, height);
    if (this.active)
      drawBackdropTwinkle(context, width, height, snapshot.theme, time);
    context.lineWidth = 1;
    context.strokeStyle = snapshot.theme === 'dark' ? '#6b6388' : '#aaa1b1';
    const tethers = snapshot.layout.tethers ?? [];
    const silver = CHILD_SILVER_INK[snapshot.theme];
    if (this.active && this.ambientClockRunning) this.ambientTime += dt;
    this.ambientClockRunning = this.active;
    const dashOffset = snapshot.reducedMotion ? 0 : -this.ambientTime * 0.012;
    context.setLineDash([3, 7]);
    context.lineDashOffset = dashOffset;
    for (const node of snapshot.layout.nodes) {
      if (!node.node.parentId) continue;
      if (this.tetheredIds.has(node.node.id)) continue;
      const parent = this.nodeById.get(node.node.parentId);
      if (!parent) continue;
      context.strokeStyle = this.links.get(node.node.id) ?? snapshot.inks.idle;
      context.beginPath();
      context.moveTo(parent.x, parent.y);
      context.bezierCurveTo(
        parent.x,
        (parent.y + node.y) / 2,
        node.x,
        (parent.y + node.y) / 2,
        node.x,
        node.y,
      );
      context.stroke();
      if (node.node.state === 'running' || node.node.state === 'starting') {
        context.strokeStyle = snapshot.inks.run;
        context.lineWidth = 2;
        context.stroke();
        context.lineWidth = 1;
      }
      // Tangent of the cubic at t=0.68, pointing from parent to child.
      const t = 0.68;
      const vx = node.x - parent.x;
      const vy = node.y - parent.y;
      const x = parent.x + vx * t * t * (3 - 2 * t);
      const y = parent.y + vy * (1.5 * t * (1 - t) + t ** 3);
      const dx = 6 * t * (1 - t) * vx;
      const dy = 1.5 * ((1 - t) ** 2 + t * t) * vy;
      const length = Math.hypot(dx, dy) || 1;
      const ux = dx / length;
      const uy = dy / length;
      context.fillStyle = snapshot.inks.idle;
      context.beginPath();
      context.moveTo(x + ux * 5, y + uy * 5);
      context.lineTo(x - ux * 4 - uy * 3.5, y - uy * 4 + ux * 3.5);
      context.lineTo(x - ux * 4 + uy * 3.5, y - uy * 4 - ux * 3.5);
      context.closePath();
      context.fill();
    }
    context.strokeStyle = silver;
    context.lineWidth = 1;
    for (const tether of tethers) {
      context.beginPath();
      context.moveTo(tether.toX, tether.toY);
      context.lineTo(tether.fromX, tether.fromY);
      context.stroke();
    }
    context.setLineDash([]);
    context.lineDashOffset = 0;
    const orbits = new Set<string>();
    for (const { toId, toX, toY, orbitRadius } of tethers) {
      if (orbitRadius === undefined) continue;
      const key = toId + ':' + orbitRadius;
      if (orbits.has(key)) continue;
      orbits.add(key);
      context.globalAlpha = 0.5;
      context.setLineDash([2, 6]);
      context.beginPath();
      context.arc(toX, toY, orbitRadius, 0, Math.PI * 2);
      context.stroke();
      context.setLineDash([]);
      context.globalAlpha = 1;
    }
    const root = snapshot.layout.nodes.find((node) => node.kind === 'root');
    if (root)
      drawRootGlow(
        context,
        root.x,
        root.y,
        root.radius,
        Math.max(this.voice.inputLevel, this.voice.outputLevel),
        snapshot.theme,
        snapshot.reducedMotion,
      );
    if (root?.labelRect) {
      const rect = root.labelRect;
      const edgeX = Math.max(rect.x, Math.min(root.x, rect.x + rect.width));
      const edgeY = Math.max(rect.y, Math.min(root.y, rect.y + rect.height));
      if (Math.hypot(edgeX - root.x, edgeY - root.y) > root.radius + 24) {
        context.strokeStyle = snapshot.theme === 'dark' ? '#6b6388' : '#aaa1b1';
        context.lineWidth = 1;
        context.beginPath();
        context.moveTo(root.x, root.y);
        context.lineTo(edgeX, edgeY);
        context.stroke();
      }
    }
    let particles = 0;
    if (this.active) {
      for (const node of snapshot.layout.nodes) {
        if (particles >= 16) break;
        if (node.node.state !== 'running' && node.node.state !== 'starting')
          continue;
        const parent = node.node.parentId
          ? this.nodeById.get(node.node.parentId)
          : null;
        if (!parent) continue;
        const t = (time * 0.00025 + particles * 0.19) % 1;
        const px = parent.x + (node.x - parent.x) * t * t * (3 - 2 * t);
        const py =
          parent.y + (node.y - parent.y) * (1.5 * t * (1 - t) + t ** 3);
        context.fillStyle = '#e7bd74';
        context.fillRect(px, py, 2, 2);
        particles++;
      }
    }
    if (this.pulses.count || this.pulses.pendingCount) {
      this.pulses.update(time);
      this.pulses.draw(context, time, snapshot.inks);
    }
    let runningCount = 0;
    for (const node of snapshot.layout.nodes)
      if (node.node.state === 'running') runningCount++;
    const calm = breathingDepthFactor(runningCount);
    const hover = this.hoveredId ?? this.plateHoverId;
    const hoverDt = this.loopRunning ? dt : 16;
    let easing = false;
    for (const node of snapshot.layout.nodes) {
      const { id } = node.node;
      const target = id === hover ? 1 : 0;
      const current = this.hoverMix.get(id) ?? 0;
      let mix = snapshot.reducedMotion
        ? target
        : target + (current - target) * Math.exp(-hoverDt / 70);
      if (Math.abs(target - mix) < 0.01) mix = target;
      else easing = true;
      this.hoverMix.set(id, mix);
    }
    const { reducedMotion, theme, selectedId, voiceHalo } = snapshot;
    for (const entry of this.delegates) {
      const { node } = entry;
      const { id, state } = node.node;
      const mix = this.hoverMix.get(id) ?? 0;
      const look = STATE_LOOK[state];
      const failureAge = time - (this.failedSince.get(id) ?? time);
      const motion = motionOf(
        look,
        time,
        nodePhase(id),
        reducedMotion,
        calm,
        failureAge,
      );
      entry.scale = motion.sc * (1 + 0.04 * mix);
      const halo = this.spriteById.get(id)?.halo;
      const active = id === selectedId || id === this.pinnedId;
      const { x, y, radius: r } = node;
      if (halo)
        drawHalo(context, halo, x, y, r, look, theme, motion, mix, active);
    }

    // Complete the halo pass before any opaque surface covers it.
    for (const { node, scale } of this.delegates) {
      this.drawBody(node, scale);
      drawStatus(context, node, time, snapshot, scale);
    }
    if (root) {
      const node = root;
      if (voiceHalo && this.voice.voiceState !== 'idle') {
        const { voiceState, outputLevel, inputLevel } = this.voice;
        const level = Math.max(
          0,
          Math.min(1, voiceState === 'speaking' ? outputLevel : inputLevel),
        );
        const size =
          (node.radius + 37) * 2 * (reducedMotion ? 1 : 1 + level * 0.08);
        context.globalAlpha = reducedMotion ? 0.18 : 0.12 + level * 0.3;
        const { x, y } = node;
        context.drawImage(voiceHalo, x - size / 2, y - size / 2, size, size);
        context.globalAlpha = 1;
      }
      this.drawBody(node, 1);
      context.strokeStyle = NODE_THEMES[snapshot.theme].rootGold;
      context.lineWidth = 1.5;
      context.beginPath();
      context.arc(node.x, node.y, node.radius + 8, 0, Math.PI * 2);
      context.stroke();
      if (this.voice.voiceState !== 'idle') {
        context.setLineDash([1, 6]);
        context.beginPath();
        context.arc(node.x, node.y, node.radius + 24, 0, Math.PI * 2);
        context.stroke();
        context.setLineDash([]);
      }

      this.ripples.update(this.voice, snapshot.inks, reducedMotion, time);
      this.ripples.draw(context, node.x, node.y, node.radius, time);
      drawVoiceRing(context, this.voice, node, time, snapshot);
    }

    for (const node of snapshot.layout.nodes) {
      this.drawInteraction(node, snapshot);
      const label = this.labelById.get(node.node.id);
      if (label) {
        const display = node.labelRect ? '' : 'none';
        const transform = node.labelRect
          ? `translate3d(${Math.round(node.labelRect.x)}px,${Math.round(node.labelRect.y)}px,0)`
          : (this.labelStyles.get(label.element)?.transform ?? '');
        const previous = this.labelStyles.get(label.element);
        if (previous?.display !== display)
          label.element.style.display = display;
        if (node.labelRect && previous?.transform !== transform)
          label.element.style.transform = transform;
        if (previous?.display !== display || previous?.transform !== transform)
          this.labelStyles.set(label.element, { display, transform });
      }
    }
    if (this.anchor) {
      const node = this.anchorNodeId
        ? this.nodeById.get(this.anchorNodeId)
        : null;
      const transform = node
        ? `translate3d(${Math.round(node.x)}px,${Math.round(node.y)}px,0)`
        : '';
      if (this.lastAnchorTransform !== transform) {
        this.anchor.style.transform = transform;
        this.lastAnchorTransform = transform;
      }
    }
    const continuing =
      this.active ||
      easing ||
      this.pulses.count > 0 ||
      this.pulses.pendingCount > 0;
    if (this.meter && (!continuing || time - this.lastMeterTime >= 500)) {
      this.meter.textContent =
        continuing && this.lastFrameTime > 0
          ? `${Math.round(1000 / Math.max(1, time - this.lastFrameTime))} FPS · ${Math.round((performance.now() - started) * 10) / 10} ms`
          : 'FPS idle';
      this.lastMeterTime = time;
    }
    this.lastFrameTime = time;
    this.loopRunning = continuing;
    if (continuing) this.frameId = this.requestFrame(this.draw);
  };
}
