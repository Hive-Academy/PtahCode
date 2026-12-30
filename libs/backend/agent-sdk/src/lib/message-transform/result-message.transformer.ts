import type { FlatStreamEventUnion } from '@ptah-extension/shared';

import type {
  SDKMessage,
  SDKResultMessage,
} from '../types/sdk-types/claude-sdk.types';
import {
  isResultMessage,
  narrowTerminalReason,
} from '../types/sdk-types/claude-sdk.types';
import {
  toTurnStateEvent,
  type TurnEndOrigin,
} from '../helpers/session-turn-state.registry';
import type { SdkAdapterEvents } from '../helpers/sdk-adapter-events.service';
import type { TransformerSessionId } from './transformer-state';
import type { TransformerHelpers } from './transformer-helpers';

/**
 * The `result` message is the turn boundary ON the stream. It settles the
 * session's turn state from the snapshots the Stop / StopFailure hooks left
 * and emits exactly one `turn_state` event, ordered after every chunk of the
 * turn it closes (TASK_2026_360 §2.2).
 *
 * An error result that no Stop / StopFailure hook announced (for example the
 * SDK turn cap, `error_max_turns`) would otherwise reach no `turnFailed`
 * listener, so the turn never settles for a parent session. This transformer
 * emits that `turnFailed` itself (TASK_2026_2378).
 */
export class ResultMessageTransformer {
  constructor(private readonly adapterEvents?: SdkAdapterEvents) {}

  transform(
    sdkMessage: SDKMessage,
    helpers: TransformerHelpers,
    sessionId?: TransformerSessionId,
    origin?: TurnEndOrigin,
  ): FlatStreamEventUnion[] {
    // A turn state with no session cannot be routed — skip the registry.
    if (!sessionId || !isResultMessage(sdkMessage)) {
      return [];
    }
    if (
      sdkMessage.subtype !== 'success' &&
      this.adapterEvents &&
      // A StopFailure snapshot's `error` (SDKAssistantMessageError) has no
      // `max_turns` member, so it can never represent this subtype — a prior
      // snapshot must not block the one correction that matters
      // (TASK_2026_2378 review finding 2).
      (!helpers.turnState.hasHookSnapshot(sessionId) ||
        sdkMessage.subtype === 'error_max_turns')
    ) {
      this.emitUnhookedFailure(
        this.adapterEvents,
        sdkMessage,
        helpers,
        sessionId,
      );
    }
    return [
      toTurnStateEvent(
        sessionId,
        helpers.turnState.settleTurn(
          sessionId,
          narrowTerminalReason(sdkMessage),
          origin,
        ),
      ),
    ];
  }

  private emitUnhookedFailure(
    adapterEvents: SdkAdapterEvents,
    message: SDKResultMessage,
    helpers: TransformerHelpers,
    sessionId: TransformerSessionId,
  ): void {
    const eventSessionId = message.session_id || sessionId;
    const cwd =
      helpers.sessionLifecycle.getSessionWorkspace(eventSessionId) ??
      helpers.sessionLifecycle.getSessionWorkspace(sessionId);
    if (!cwd) {
      helpers.logger.warn(
        '[ResultMessageTransformer] error result without a workspace, skipping turnFailed emit',
        { sessionId: eventSessionId, subtype: message.subtype },
      );
      return;
    }
    const errors = 'errors' in message ? message.errors : undefined;
    const stopCause = adapterEvents.takeStopCause(eventSessionId);
    // The turn's stable id (TASK_2026_2378 D11). Prefer the result's own
    // session id's ALREADY-OPEN turn (peek: read-only, so trying this alias
    // first cannot itself allocate an id under it); `settleTurn` below
    // always closes the record keyed by `sessionId`, so that is the only
    // alias allowed to OPEN a turn here — opening under `eventSessionId`
    // instead would hand out an id unrelated to the turn this call settles.
    const turnRevision =
      helpers.turnState.peekOpenTurn(eventSessionId) ??
      helpers.turnState.openTurn(sessionId);
    adapterEvents.emitTurnFailed({
      sessionId: eventSessionId,
      cwd,
      lastAssistantMessage: null,
      error: 'unknown',
      errorDetails: errors?.length ? errors.join('; ') : message.subtype,
      // `error_max_turns` is this fix's reason to exist; it must win over
      // whatever incidental `terminal_reason` the SDK result also carries
      // (review TASK_2026_2378 finding 4).
      terminalReason:
        message.subtype === 'error_max_turns'
          ? 'max_turns'
          : narrowTerminalReason(message),
      ...(stopCause ? { stopCause } : {}),
      turnRevision,
      source: 'result',
      timestamp: Date.now(),
    });
  }
}
