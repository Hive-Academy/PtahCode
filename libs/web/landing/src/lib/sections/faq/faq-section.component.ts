import { DOCUMENT } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  inject,
} from '@angular/core';
import { SectionHeaderComponent } from '../shared/section-header.component';

export interface FaqItem {
  readonly question: string;
  readonly answer: string;
}

/**
 * The questions people (and AI answer engines) ask about PtahCode. The same
 * text renders on the page and in the FAQPage JSON-LD: search engines ignore
 * FAQ markup whose answers are not visible, and scripts/seo/check-site.mjs
 * fails the build if they drift apart. Keep the answers in step with the
 * README and apps/ptah-landing-page/public/llms.txt.
 */
export const FAQ_ITEMS: readonly FaqItem[] = [
  {
    question: 'Is PtahCode free?',
    answer:
      'Yes. PtahCode is free and open source under the MIT license. There is no trial, no account, and no credit card.',
  },
  {
    question: 'Which models can I use?',
    answer:
      'Claude, Codex, GitHub Copilot, OpenRouter, local Ollama models, and other API providers such as Kimi and GLM.',
  },
  {
    question: 'Where do my keys and memory live?',
    answer:
      "On your machine. Keys are encrypted with the operating system's secure store where one is available (on Linux without a keyring they are saved as plain text), and project memory stays local. Code is sent only to the model providers you connect.",
  },
  {
    question: 'How is it different from an autocomplete tool?',
    answer:
      'PtahCode runs several agents in parallel, remembers your project between sessions, routes work across vendors, and can keep working while you are away from the desk.',
  },
  {
    question: 'Which operating systems are supported?',
    answer:
      'Windows (from the Microsoft Store), macOS on Apple Silicon, and Linux (AppImage or .deb).',
  },
];

/** The FAQPage JSON-LD for `items`, as schema.org expects it. */
export function faqJsonLd(items: readonly FaqItem[]): Record<string, unknown> {
  return {
    '@context': 'https://schema.org',
    '@type': 'FAQPage',
    '@id': 'https://ptah.live/#faq',
    mainEntity: items.map((item) => ({
      '@type': 'Question',
      name: item.question,
      acceptedAnswer: { '@type': 'Answer', text: item.answer },
    })),
  };
}

/** Id of the head script, so hydration reuses the prerendered one instead of adding a second. */
export const FAQ_JSONLD_ID = 'ptah-faq-jsonld';

/**
 * Plain question-and-answer section near the end of the home page. No scroll
 * animation: every answer is visible in the prerendered HTML and on first
 * paint, which is what answer engines quote.
 */
@Component({
  selector: 'ptah-faq-section',
  standalone: true,
  imports: [SectionHeaderComponent],
  template: `
    <section id="faq" class="section-frame" aria-labelledby="faq-title">
      <div class="frame-grain" aria-hidden="true"></div>
      <div class="frame-shell">
        <ptah-section-header
          titleId="faq-title"
          eyebrow="FAQ"
          headline="Questions about PtahCode"
          subline="The short answers. The docs cover the rest."
        />
        <dl class="faq-list">
          @for (item of items; track item.question) {
            <div class="faq-item">
              <dt class="faq-question">{{ item.question }}</dt>
              <dd class="faq-answer">{{ item.answer }}</dd>
            </div>
          }
        </dl>
      </div>
    </section>
  `,
  styleUrls: ['../shared/section-frame.css', './faq-section.component.css'],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class FaqSectionComponent {
  protected readonly items = FAQ_ITEMS;

  public constructor() {
    // Written during prerender so it ships in the static HTML; on hydration the
    // prerendered script is found by id and reused, with its type and content
    // set again so it always matches the visible FAQ. Removed when the home
    // page is left, so other routes do not carry the home page's FAQ.
    const document = inject(DOCUMENT);
    let script = document.getElementById(FAQ_JSONLD_ID);
    if (!script) {
      script = document.createElement('script');
      script.id = FAQ_JSONLD_ID;
      document.head.appendChild(script);
    }
    script.setAttribute('type', 'application/ld+json');
    script.textContent = JSON.stringify(faqJsonLd(FAQ_ITEMS));
    const added = script;
    inject(DestroyRef).onDestroy(() => added.remove());
  }
}
