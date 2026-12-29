/** @jest-environment jsdom */
import { DOCUMENT } from '@angular/common';
import { TestBed } from '@angular/core/testing';
import {
  FAQ_ITEMS,
  FAQ_JSONLD_ID,
  FaqSectionComponent,
  faqJsonLd,
} from './faq-section.component';

function mount() {
  TestBed.configureTestingModule({ imports: [FaqSectionComponent] });
  const fixture = TestBed.createComponent(FaqSectionComponent);
  fixture.detectChanges();
  return {
    fixture,
    root: fixture.nativeElement as HTMLElement,
    document: TestBed.inject(DOCUMENT),
  };
}

describe('FaqSectionComponent', () => {
  afterEach(() => {
    TestBed.resetTestingModule();
    document.getElementById(FAQ_JSONLD_ID)?.remove();
  });

  it('renders every question and answer as visible text', () => {
    const { root } = mount();
    expect(
      root.querySelector('section#faq')?.getAttribute('aria-labelledby'),
    ).toBe('faq-title');
    expect(root.querySelector('h2#faq-title')?.textContent?.trim()).toBe(
      'Questions about PtahCode',
    );
    const questions = Array.from(root.querySelectorAll('.faq-question')).map(
      (el) => el.textContent?.trim(),
    );
    const answers = Array.from(root.querySelectorAll('.faq-answer')).map((el) =>
      el.textContent?.trim(),
    );
    expect(questions).toEqual(FAQ_ITEMS.map((i) => i.question));
    expect(answers).toEqual(FAQ_ITEMS.map((i) => i.answer));
  });

  it('adds one FAQPage JSON-LD script whose text matches the page', () => {
    const { document } = mount();
    const scripts = document.querySelectorAll(`script#${FAQ_JSONLD_ID}`);
    expect(scripts).toHaveLength(1);
    expect(scripts[0].getAttribute('type')).toBe('application/ld+json');
    expect(JSON.parse(scripts[0].textContent ?? '')).toEqual(
      faqJsonLd(FAQ_ITEMS),
    );
  });

  it('reuses a prerendered script on hydration instead of adding a second, and refreshes its content', () => {
    const existing = document.createElement('script');
    existing.id = FAQ_JSONLD_ID;
    existing.type = 'application/ld+json';
    existing.textContent = '{}';
    document.head.appendChild(existing);

    mount();
    const scripts = document.querySelectorAll(`script#${FAQ_JSONLD_ID}`);
    expect(scripts).toHaveLength(1);
    expect(JSON.parse(scripts[0].textContent ?? '')).toEqual(
      faqJsonLd(FAQ_ITEMS),
    );
  });

  it('removes the script when the section is destroyed', () => {
    const { fixture } = mount();
    fixture.destroy();
    expect(document.getElementById(FAQ_JSONLD_ID)).toBeNull();
  });

  it('builds schema.org FAQPage data', () => {
    const data = faqJsonLd([{ question: 'Q?', answer: 'A.' }]);
    expect(data).toEqual({
      '@context': 'https://schema.org',
      '@type': 'FAQPage',
      '@id': 'https://ptah.live/#faq',
      mainEntity: [
        {
          '@type': 'Question',
          name: 'Q?',
          acceptedAnswer: { '@type': 'Answer', text: 'A.' },
        },
      ],
    });
  });
});
