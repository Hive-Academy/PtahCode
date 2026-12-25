/**
 * Spaces (issue 2016): the port between a Space frame and the main process
 * (`implementation-plan.md` 3.4, rows with the handler "main").
 *
 * The app that shows a Space provides `SPACE_HOST_PORT`. The library has no
 * default, so a frame host without a provider fails when it is created.
 */
import { InjectionToken } from '@angular/core';
import type {
  SpaceBridgeErrorObject,
  SpaceSelectionItem,
} from '@ptah-extension/shared/mcp-apps-contracts';

/** One Space of one app connection. */
export interface SpaceRef {
  readonly host: string;
  readonly spaceKey: string;
}

/** What the launch gives to the renderer. A new object is a new launch. */
export interface SpaceLaunch extends SpaceRef {
  /** Accessible name of the frame. */
  readonly title: string;
  readonly path: string;
  /** The whole `CallToolResult` of the launch tool. The renderer never reads it. */
  readonly launchResult: unknown;
  /** `hostContext.toolInfo` of the MCP Apps spec. */
  readonly toolInfo?: unknown;
  /** Ptah version, for `hostInfo` in the `ui/initialize` result. */
  readonly hostVersion: string;
}

export type SpaceAppRequest =
  | {
      readonly method: 'tools/call';
      readonly params: {
        readonly name: string;
        readonly arguments?: Readonly<Record<string, unknown>>;
      };
    }
  | {
      readonly method: 'resources/read';
      readonly params: { readonly uri: string };
    };

/** The error goes to the app unchanged, so main sends only what the app may see. */
export type SpaceAppOutcome =
  | { readonly ok: true; readonly result: unknown }
  | { readonly ok: false; readonly error: SpaceBridgeErrorObject };

export type SpaceReport =
  | {
      readonly kind: 'location';
      readonly path: string;
      readonly title: string;
    }
  | {
      readonly kind: 'selection';
      readonly items: readonly SpaceSelectionItem[];
    }
  | { readonly kind: 'menu' };

export interface SpaceHostPort {
  /** One upstream request for each call. It never sends a request again. */
  appRequest(
    space: SpaceRef,
    request: SpaceAppRequest,
  ): Promise<SpaceAppOutcome>;
  /** Main checks the URL and applies the `ui/open-link` limit. */
  openLink(space: SpaceRef, url: string): Promise<SpaceAppOutcome>;
  report(space: SpaceRef, report: SpaceReport): void;
  /**
   * Main tells that the frame of this Space must go. The listener does not run
   * during this call. Returns the unsubscribe.
   */
  onTeardown(space: SpaceRef, listener: () => void): () => void;
}

export const SPACE_HOST_PORT = new InjectionToken<SpaceHostPort>(
  'SPACE_HOST_PORT',
);
