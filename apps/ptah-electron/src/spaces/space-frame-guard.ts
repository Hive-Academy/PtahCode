/**
 * Spaces (issue 2016): navigation rules of the Space frames
 * (`implementation-plan.md` 3.3).
 *
 * A `ptah-space:` document loads one time: the shell mounts it into an empty
 * child frame of its own. Every later navigation of that frame, or one that it
 * starts, is cancelled, and the owner of the Space removes the frame.
 */
import {
  webFrameMain,
  type Event,
  type WebContents,
  type WebContentsWillFrameNavigateEventParams,
} from 'electron';
import {
  parseSpaceDocumentUrl,
  SPACE_PROTOCOL_SCHEME,
} from '@ptah-extension/shared/mcp-apps-contracts';
import type { SpaceDocumentSource } from './space-document-source';

/** `pass` leaves the decision to the other shell navigation rules. */
export type SpaceNavigationDecision = 'allow' | 'deny' | 'pass';

export interface SpaceFrameGuard {
  decide(
    event: Event<WebContentsWillFrameNavigateEventParams>,
  ): SpaceNavigationDecision;
}

interface MountedSpace {
  readonly host: string;
  readonly spaceKey: string;
  torn: boolean;
}

const EMPTY_FRAME_URLS = new Set(['', 'about:blank']);

function isSpaceUrl(url: string | undefined): boolean {
  return url?.toLowerCase().startsWith(`${SPACE_PROTOCOL_SCHEME}:`) ?? false;
}

export function createSpaceFrameGuard(
  contents: WebContents,
  source: SpaceDocumentSource,
): SpaceFrameGuard {
  // Keyed by frame tree node: the id stays when the frame changes its process.
  const mounted = new Map<number, MountedSpace>();

  const track = (node: number, url: string): MountedSpace | undefined => {
    const known = mounted.get(node);
    if (known) return known;
    const target = parseSpaceDocumentUrl(url);
    if (!target) return undefined;
    const space = { ...target, torn: false };
    mounted.set(node, space);
    return space;
  };

  const tearDown = (space: MountedSpace): void => {
    if (space.torn) return;
    space.torn = true;
    source.notifyTeardown(space.host, space.spaceKey);
  };

  const nodeOf = (processId: number, routingId: number): number | undefined =>
    webFrameMain.fromId(processId, routingId)?.frameTreeNodeId;

  contents.on(
    'did-frame-navigate',
    (_event, url, httpResponseCode, _status, isMainFrame, pid, rid) => {
      if (isMainFrame) return;
      const node = nodeOf(pid, rid);
      if (node === undefined) return;
      const known = mounted.get(node);
      if (known) {
        tearDown(known);
        return;
      }
      const space = track(node, url);
      if (space && httpResponseCode !== 200) tearDown(space);
    },
  );

  contents.on(
    'did-fail-load',
    (_event, _code, _description, url, isMainFrame, pid, rid) => {
      if (isMainFrame) return;
      const node = nodeOf(pid, rid);
      if (node === undefined) return;
      const space = track(node, url);
      if (space) tearDown(space);
    },
  );

  return {
    decide(event) {
      const toSpace = isSpaceUrl(event.url);
      if (event.isMainFrame) return toSpace ? 'deny' : 'pass';

      const frame = event.frame;
      const initiator = event.initiator;
      // Without the frame the guard cannot tell what it holds.
      if (!frame) return 'deny';
      const holder =
        mounted.get(frame.frameTreeNodeId) ??
        (isSpaceUrl(frame.url)
          ? track(frame.frameTreeNodeId, frame.url)
          : undefined);
      if (holder) {
        tearDown(holder);
        return 'deny';
      }
      if (initiator && isSpaceUrl(initiator.url)) {
        const starter = track(initiator.frameTreeNodeId, initiator.url);
        if (starter) tearDown(starter);
        return 'deny';
      }
      if (!toSpace) return 'pass';

      const shell = contents.mainFrame.frameTreeNodeId;
      const target = parseSpaceDocumentUrl(event.url);
      return target &&
        initiator?.frameTreeNodeId === shell &&
        frame.parent?.frameTreeNodeId === shell &&
        EMPTY_FRAME_URLS.has(frame.url) &&
        source.isOpen(target.host, target.spaceKey)
        ? 'allow'
        : 'deny';
    },
  };
}
