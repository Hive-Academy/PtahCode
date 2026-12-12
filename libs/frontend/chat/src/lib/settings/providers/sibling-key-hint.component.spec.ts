import { TestBed } from '@angular/core/testing';
import {
  SiblingKeyHintComponent,
  type SiblingKeyHintVariant,
} from './sibling-key-hint.component';

function render(variant: SiblingKeyHintVariant, targetId = 'gemini-api') {
  const fixture = TestBed.createComponent(SiblingKeyHintComponent);
  fixture.componentRef.setInput('variant', variant);
  fixture.componentRef.setInput(
    'providerLabel',
    targetId === 'codex-api' ? 'Codex API' : 'Gemini API',
  );
  fixture.componentRef.setInput('targetId', targetId);
  const opened = jest.fn();
  fixture.componentInstance.openRequested.subscribe(opened);
  fixture.detectChanges();
  const host = fixture.nativeElement as HTMLElement;
  const text = () => (host.textContent ?? '').replace(/\s+/g, ' ').trim();
  return { host, opened, text };
}

describe('SiblingKeyHintComponent', () => {
  it.each<[SiblingKeyHintVariant, string, string]>([
    [
      'card',
      'gemini-api',
      'A Gemini API key is saved. Antigravity still uses your CLI sign-in. Open Gemini API',
    ],
    [
      'card',
      'codex-api',
      'A Codex API key is saved. OpenAI Codex still uses your ChatGPT sign-in. Open Codex API',
    ],
    [
      'alert',
      'gemini-api',
      'Gemini API key saved. Antigravity uses your CLI sign-in and never bills the key. To bill the key, choose Gemini API for the main agent or a role. Open Gemini API',
    ],
    [
      'alert',
      'codex-api',
      'Codex API key saved. OpenAI Codex uses your ChatGPT sign-in and never bills the key. To bill the key, choose Codex API and activate the key. Open Codex API',
    ],
    [
      'pointer',
      'gemini-api',
      'Gemini API key: moved to the Gemini API connection. Open Gemini API',
    ],
    [
      'pointer',
      'codex-api',
      'Codex API key: moved to the Codex API connection. Open Codex API',
    ],
  ])('%s copy for %s is exact', (variant, targetId, copy) => {
    expect(render(variant, targetId).text()).toBe(copy);
  });

  it.each<SiblingKeyHintVariant>(['card', 'alert', 'pointer'])(
    '%s: one named native button that only emits openRequested',
    (variant) => {
      const { host, opened } = render(variant);
      const buttons = host.querySelectorAll('button');
      expect(buttons).toHaveLength(1);
      expect(buttons[0].getAttribute('type')).toBe('button');
      expect(buttons[0].getAttribute('aria-label')).toBe(
        'Open Gemini API connection',
      );
      expect(opened).not.toHaveBeenCalled();
      buttons[0].click();
      expect(opened).toHaveBeenCalledWith('gemini-api');
    },
  );

  it('marks the info state with a hidden icon beside the text, not by colour alone', () => {
    const { host } = render('card');
    const icon = host.querySelector('lucide-angular');
    expect(icon?.getAttribute('aria-hidden')).toBe('true');
  });

  it('renders nothing for an unknown connection', () => {
    expect(render('card', 'z-ai').text()).toBe('');
  });
});
