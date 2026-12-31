import { provideZonelessChangeDetection } from '@angular/core';
import { type ComponentFixture, TestBed } from '@angular/core/testing';
import {
  NarrationDraft,
  type VoiceMicMode,
  type VoiceMicState,
  VoiceSurfaceStore,
} from '@ptah-extension/live-voice';
import {
  type ChatVoiceStageAction,
  ChatVoiceStageComponent,
} from './chat-voice-stage.component';

describe('ChatVoiceStageComponent microphone modes', () => {
  let fixture: ComponentFixture<ChatVoiceStageComponent>;
  let store: VoiceSurfaceStore;
  let actions: ChatVoiceStageAction[];
  let modes: VoiceMicMode[];

  const query = <T extends HTMLElement>(selector: string) =>
    (fixture.nativeElement as HTMLElement).querySelector<T>(selector);
  const cancel = () => query('[data-testid="chat-voice-cancel-draft"]');
  const option = (mode: VoiceMicMode) =>
    query<HTMLButtonElement>(`[data-mic-mode-option="${mode}"]`);

  function show(mode: VoiceMicMode, state: VoiceMicState, text = ''): void {
    const draft = new NarrationDraft();
    if (text) draft.edit(text);
    store.setMicMode(mode);
    store.setMicState(state);
    store.setDraft(draft.snapshot());
    fixture.detectChanges();
  }

  beforeEach(() => {
    TestBed.configureTestingModule({
      imports: [ChatVoiceStageComponent],
      providers: [provideZonelessChangeDetection()],
    });
    store = new VoiceSurfaceStore();
    store.setProvider({ transcription: true, synthesis: true });
    actions = [];
    modes = [];
    fixture = TestBed.createComponent(ChatVoiceStageComponent);
    fixture.componentRef.setInput('store', store);
    fixture.componentRef.setInput('draftId', 'draft');
    fixture.componentInstance.action.subscribe((next) => actions.push(next));
    fixture.componentInstance.modeChange.subscribe((next) => modes.push(next));
    fixture.detectChanges();
  });

  it('shows the three modes and emits the chosen one', () => {
    expect(option('tap')?.getAttribute('aria-pressed')).toBe('true');
    option('ptt')?.click();
    option('hands-free')?.click();
    expect(modes).toEqual(['ptt', 'hands-free']);
  });

  it('emits the hold of the orb in push-to-talk', () => {
    show('ptt', 'idle');
    const orb = query('[data-testid="orb-button"]');
    const key = (type: string) =>
      orb?.dispatchEvent(
        new KeyboardEvent(type, { key: ' ', code: 'Space', bubbles: true }),
      );
    key('keydown');
    key('keyup');
    key('keydown');
    orb?.dispatchEvent(new FocusEvent('blur'));
    expect(actions).toEqual(['pttStart', 'pttEnd', 'pttStart', 'pttCancel']);
  });

  it('does not promise the bare Space key in push-to-talk', () => {
    show('ptt', 'idle');
    const status = query('[data-testid="chat-voice-status"]')?.textContent;
    expect(status).toContain('Hold the orb or');
    expect(status).toContain('+Shift+Space to talk');
    expect(status).not.toContain('orb or Space');
  });

  it('does not promise the bare Space key on the push-to-talk button either', () => {
    show('tap', 'idle');
    const label = option('ptt')?.getAttribute('aria-label') ?? '';
    expect(label).toContain('+Shift+Space, release to send');
    expect(label).not.toContain('or Space');
  });

  it('offers Cancel in hands-free all the time it listens', () => {
    show('tap', 'narrating', 'words');
    expect(cancel()).toBeNull();
    show('hands-free', 'hands-free-paused', 'words');
    expect(cancel()).toBeNull();
    show('hands-free', 'sending', 'words');
    expect(cancel()).toBeNull();
    // The words reach the draft only when the send starts.
    show('hands-free', 'hands-free-listening');
    expect(cancel()?.textContent?.trim()).toBe('Cancel');
    cancel()?.click();
    expect(actions).toEqual(['cancelDraft']);
  });

  it('does not lock the mode for Cancel alone or for text the user only typed', () => {
    show('hands-free', 'hands-free-listening');
    expect(cancel()).not.toBeNull();
    option('tap')?.click();
    fixture.componentRef.setInput('keptText', 'typed');
    show('hands-free', 'hands-free-listening', 'typed');
    option('ptt')?.click();
    expect(modes).toEqual(['tap', 'ptt']);
    show('hands-free', 'hands-free-listening', 'typed and spoken');
    option('tap')?.click();
    expect(modes).toEqual(['tap', 'ptt']);
  });

  it('hides the modes on a client that has tap only', () => {
    fixture.componentRef.setInput('showModes', false);
    fixture.detectChanges();
    expect(option('tap')).toBeNull();
    expect(query('[data-testid="orb-button"]')).not.toBeNull();
  });

  it('locks the mode while a hands-free message waits, not over plain text', () => {
    show('hands-free', 'hands-free-listening', 'words');
    option('tap')?.click();
    expect(modes).toEqual([]);
    show('hands-free', 'hands-free-paused', 'words');
    option('tap')?.click();
    expect(modes).toEqual(['tap']);
  });
});
