import { MOD_KEY, type OrbAction } from './orb-state';
import type {
  VoiceMicMode,
  VoiceMicState,
  VoiceOutputState,
} from './voice-state.types';

/** Mic states in which the device is open and words are being captured. */
const MIC_OPEN_STATES: readonly VoiceMicState[] = [
  'narrating',
  'narration-paused',
  'ptt-held',
  'hands-free-listening',
];
/** Ptah voice states in which Pause/Resume and Skip apply. */
export const OUTPUT_ACTIVE_STATES: readonly VoiceOutputState[] = [
  'speaking',
  'held',
  'paused',
];

/** Hands-free keeps the device open while a send is admitted (its clips park for the next draft). */
export function isMicOpen(state: VoiceMicState, mode?: VoiceMicMode): boolean {
  return (
    MIC_OPEN_STATES.includes(state) ||
    (state === 'sending' && mode === 'hands-free')
  );
}

/** A page-wide dock shortcut: Ctrl/Cmd+Shift plus one key (D37). */
export interface DockShortcut {
  readonly code: string;
  /** `aria-keyshortcuts` value. */
  readonly aria: string;
  /** Tooltip text. */
  readonly label: string;
}

/** Ctrl/Cmd+Shift+T: open or focus the typing field. */
export const TYPE_SHORTCUT: DockShortcut = {
  code: 'KeyT',
  aria: 'Control+Shift+T',
  label: `${MOD_KEY}+Shift+T`,
};
/**
 * Ctrl/Cmd+Shift+A: ask Ptah for status. Not Ctrl+Shift+I, which the Electron View menu's
 * toggleDevTools role owns on Windows and Linux (D37 follow-up).
 */
export const STATUS_SHORTCUT: DockShortcut = {
  code: 'KeyA',
  aria: 'Control+Shift+A',
  label: `${MOD_KEY}+Shift+A`,
};

/** An orb tap action the dock emits itself (`hold` is the page's push-to-talk instead). */
export type DockOrbKeyAction = Exclude<OrbAction, 'hold' | null>;

/** A dock intent the page keyboard map can trigger (dock spec §5, D37). */
export type DockKeyAction =
  | DockOrbKeyAction
  | 'cancelDraft'
  | 'pttStart'
  | 'pttEnd'
  | 'togglePause'
  | 'skip'
  | 'toggleMute'
  | 'openTyping'
  | 'requestStatus';

export interface DockKeyContext {
  readonly micMode: VoiceMicMode;
  readonly micState: VoiceMicState;
  readonly voiceOutputState: VoiceOutputState;
  readonly hasDraft: boolean;
  /** What tapping the orb does now (`CommandDockComponent.orb().action`); Ctrl/Cmd+Shift+Space does the same. */
  readonly orbAction: OrbAction;
  /** The page host; the background rules accept only it and the dock element. */
  readonly host: Element;
}

/** Elements that count as the page, stage or dock background for Space and Enter. */
const BACKGROUND_SELECTOR = '.command-dock, .stage, .stage-column, .deck';

function isBackground(target: EventTarget | null, host: Element): boolean {
  if (!(target instanceof Element)) return false;
  if (target === host) return true;
  if (!host.contains(target) || !target.matches(BACKGROUND_SELECTOR))
    return false;
  // The dock element is a labelled group; any other role or tabindex has its own key meaning.
  return (
    target.matches('.command-dock') ||
    (!target.hasAttribute('role') && !target.hasAttribute('tabindex'))
  );
}

function isComposing(event: KeyboardEvent): boolean {
  return event.isComposing || event.keyCode === 229;
}

/**
 * Resolves a page-host keydown to a dock intent. Stop work has no shortcut by
 * design; Escape from the typing field or the Stop confirm is consumed there
 * first, so it never reaches this map.
 */
export function resolveDockKeydown(
  event: KeyboardEvent,
  ctx: DockKeyContext,
): DockKeyAction | null {
  if (isComposing(event)) return null;
  const mod =
    (event.ctrlKey || event.metaKey) && event.shiftKey && !event.altKey;
  const state = ctx.micState;
  if (mod && event.code === 'Space') {
    // Exactly the orb tap in every orb state: a hold starts only from rest, and a busy orb does nothing.
    if (event.repeat || ctx.orbAction === null) return null;
    if (ctx.orbAction === 'hold')
      return state === 'idle' || state === 'error' ? 'pttStart' : null;
    return ctx.orbAction;
  }
  if (mod && event.code === TYPE_SHORTCUT.code)
    return event.repeat ? null : 'openTyping';
  if (mod && event.code === STATUS_SHORTCUT.code)
    return event.repeat ? null : 'requestStatus';
  if (mod && (event.code === 'Period' || event.code === 'KeyS')) {
    if (event.repeat || !OUTPUT_ACTIVE_STATES.includes(ctx.voiceOutputState))
      return null;
    return event.code === 'Period' ? 'togglePause' : 'skip';
  }
  if (mod && event.code === 'KeyM') return event.repeat ? null : 'toggleMute';
  if (event.ctrlKey || event.metaKey || event.altKey) return null;
  if (event.key === ' ' && !event.shiftKey) {
    if (ctx.micMode !== 'ptt' || !isBackground(event.target, ctx.host))
      return null;
    return !event.repeat && (state === 'idle' || state === 'error')
      ? 'pttStart'
      : null;
  }
  if (event.key === 'Enter' && !event.shiftKey) {
    if (
      event.repeat ||
      !isMicOpen(state) ||
      !isBackground(event.target, ctx.host)
    )
      return null;
    return state === 'ptt-held' ? null : 'finish';
  }
  if (event.key === 'Escape') {
    const capturing =
      state === 'narrating' ||
      state === 'narration-paused' ||
      state === 'ptt-held' ||
      (state === 'hands-free-listening' && ctx.hasDraft);
    return capturing ? 'cancelDraft' : null;
  }
  return null;
}

/** True when a Space keydown on the background should not scroll the page (PTT mode). */
export function isBackgroundSpace(
  event: KeyboardEvent,
  ctx: DockKeyContext,
): boolean {
  return (
    event.key === ' ' &&
    ctx.micMode === 'ptt' &&
    isBackground(event.target, ctx.host)
  );
}
