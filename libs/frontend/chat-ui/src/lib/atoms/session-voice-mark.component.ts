import {
  ChangeDetectionStrategy,
  Component,
  computed,
  input,
} from '@angular/core';
import type { SessionVoice } from '@ptah-extension/chat-state';
import { AudioLines, LucideAngularModule, Mic } from 'lucide-angular';

export function sessionVoiceLabel(voice: SessionVoice): string {
  return `Live voice — ${voice}`;
}

/** Marks the session that owns live voice. It sits beside the state dot and never replaces it. */
@Component({
  selector: 'ptah-session-voice-mark',
  standalone: true,
  imports: [LucideAngularModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    role: 'img',
    '[attr.aria-label]': 'label()',
    '[attr.title]': 'label()',
    '[attr.data-voice]': 'voice()',
    '[class.speaking]': "voice() === 'speaking'",
  },
  styles: `
    :host {
      display: inline-flex;
      flex: none;
      color: var(--ptah-state-you);
    }
    @media (prefers-reduced-motion: no-preference) {
      :host(.speaking) {
        animation: session-voice 1.2s ease-in-out infinite alternate;
      }
    }
    @keyframes session-voice {
      to {
        opacity: 0.6;
      }
    }
  `,
  template: `
    <lucide-angular
      [img]="voice() === 'speaking' ? AudioLinesIcon : MicIcon"
      class="h-3.5 w-3.5"
      [strokeWidth]="2.5"
      aria-hidden="true"
    />
  `,
})
export class SessionVoiceMarkComponent {
  readonly voice = input.required<SessionVoice>();
  protected readonly label = computed(() => sessionVoiceLabel(this.voice()));
  protected readonly AudioLinesIcon = AudioLines;
  protected readonly MicIcon = Mic;
}
