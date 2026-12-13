import type { SceneNode } from './scene-layout';
import type {
  SceneRenderSnapshot,
  SceneVoiceSnapshot,
} from './command-scene-renderer';
import { motionOf, nodePhase, STATE_LOOK } from './node-look';

const snapshotTimes = new WeakMap<SceneRenderSnapshot, number>();
function elapsedFraction(
  snapshot: SceneRenderSnapshot,
  time: number,
  startedAt: number,
): number {
  let now = performance.timeOrigin + time;
  if (snapshot.reducedMotion) {
    const sampled = snapshotTimes.get(snapshot);
    if (sampled === undefined) snapshotTimes.set(snapshot, now);
    else now = sampled;
  }
  return Math.min(1, Math.max(0, (now - startedAt) / 300000));
}

export function drawStatus(
  context: CanvasRenderingContext2D,
  node: SceneNode,
  time: number,
  snapshot: SceneRenderSnapshot,
  scale = 1,
): void {
  const { x, y, radius, node: work } = node;
  if (
    node.kind === 'root' ||
    (work.state !== 'running' && work.state !== 'starting')
  )
    return;
  const running = work.state === 'running';
  const top = -Math.PI / 2;
  const angle = snapshot.reducedMotion
    ? top
    : top +
      time * (running ? RUNNING_RING_RAD_PER_MS : 0.0042) +
      nodePhase(work.id) * Math.PI * 2;
  const offset = (radius + 8) * scale * Math.SQRT1_2;
  const extent = (radius + 40) * scale;
  context.save();
  context.beginPath();
  context.rect(x - extent, y - extent, extent * 2, extent * 2);
  context.moveTo(x + offset + 11 * scale, y - offset);
  context.arc(x + offset, y - offset, 11 * scale, 0, Math.PI * 2);
  context.clip('evenodd');
  context.strokeStyle = snapshot.inks.run;
  context.lineWidth = 2.5;
  context.lineCap = 'round';
  context.beginPath();
  context.arc(
    x,
    y,
    (radius + 6) * scale,
    angle,
    angle + (running ? 2.25 : 1.05),
  );
  context.stroke();
  if (running && work.startedAt !== undefined) {
    const elapsed = elapsedFraction(snapshot, time, work.startedAt);
    if (elapsed > 0) {
      context.lineWidth = 1.5;
      context.beginPath();
      context.arc(
        x,
        y,
        (radius + 10) * scale,
        top,
        top + Math.PI * 2 * elapsed,
      );
      context.stroke();
    }
  }
  context.restore();
}

/** Running ring: 0.15 turn per second. */
export const RUNNING_RING_RAD_PER_MS = (0.15 * Math.PI * 2) / 1000;
/** Up to this many running nodes breathe at full depth. */
export const BREATHING_NODE_LIMIT = 8;
/** From the limit to this count the depth ramps down to zero; above it nodes hold still. */
export const BREATHING_NODE_STILL = 16;

/** Breathing depth share for `runningCount` running nodes: 1 up to the limit, 0 at the still count. */
export function breathingDepthFactor(runningCount: number): number {
  if (runningCount <= BREATHING_NODE_LIMIT) return 1;
  if (runningCount >= BREATHING_NODE_STILL) return 0;
  return (
    (BREATHING_NODE_STILL - runningCount) /
    (BREATHING_NODE_STILL - BREATHING_NODE_LIMIT)
  );
}

/**
 * Sprite scale for a running delegate: 1.00 to 1.04 and back every 2.4s.
 * Static under reduced motion and for the root. Past eight running nodes the
 * depth shrinks with each extra node, so the stage calms instead of snapping still.
 */
export function breathScale(
  node: SceneNode,
  time: number,
  snapshot: SceneRenderSnapshot,
  runningCount: number,
): number {
  if (
    snapshot.reducedMotion ||
    node.kind === 'root' ||
    node.node.state !== 'running'
  )
    return 1;
  return motionOf(
    STATE_LOOK.running,
    time,
    0,
    false,
    breathingDepthFactor(runningCount),
  ).sc;
}

export function drawVoiceRing(
  context: CanvasRenderingContext2D,
  voiceSnapshot: SceneVoiceSnapshot,
  node: SceneNode,
  time: number,
  snapshot: SceneRenderSnapshot,
): void {
  const voice = voiceSnapshot.voiceState;
  context.strokeStyle =
    voice === 'error'
      ? snapshot.inks.err
      : voice === 'muted' || voice === 'stopped'
        ? snapshot.inks.idle
        : voice === 'listening'
          ? snapshot.inks.done
          : voice === 'thinking'
            ? snapshot.inks.run
            : voice === 'speaking'
              ? snapshot.inks.need
              : snapshot.inks.idle;
  context.lineWidth = 3;
  context.lineCap = voice === 'stopped' ? 'round' : 'butt';
  context.setLineDash(
    voice === 'stopped'
      ? [1, 7]
      : voice === 'error'
        ? [17, 3, 3, 3]
        : voice === 'muted'
          ? [6, 8]
          : voice === 'speaking'
            ? [17, 7]
            : [],
  );
  const pulse = snapshot.reducedMotion
    ? 0
    : voice === 'listening'
      ? Math.max(0, Math.min(1, voiceSnapshot.inputLevel)) * 4
      : voice === 'speaking'
        ? Math.max(0, Math.min(1, voiceSnapshot.outputLevel)) * 4
        : 0;
  const angle =
    voice === 'thinking' && !snapshot.reducedMotion
      ? time * 0.0017
      : -Math.PI / 2;
  context.beginPath();
  context.arc(
    node.x,
    node.y,
    node.radius + 16 + pulse,
    angle,
    angle + (voice === 'thinking' ? 2.25 : Math.PI * 2),
  );
  context.stroke();
  context.setLineDash([]);
  context.lineCap = 'butt';
}
