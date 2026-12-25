import { TestBed } from '@angular/core/testing';
import type { ProjectSimpleText, ProjectTerm } from '@ptah-extension/shared';
import { SimpleTextComponent } from './simple-text.component';
import { splitTerms } from './split-terms';

const TERMS: ProjectTerm[] = [
  { id: 't-db', term: 'database', plain: 'Where records are kept.' },
  {
    id: 't-lock',
    term: 'vendor lock-in',
    plain: 'When leaving costs a rewrite.',
  },
];

function render(text: ProjectSimpleText, terms: ProjectTerm[] = TERMS) {
  const fixture = TestBed.createComponent(SimpleTextComponent);
  fixture.componentRef.setInput('text', text);
  fixture.componentRef.setInput('terms', terms);
  fixture.detectChanges();
  return fixture.nativeElement as HTMLElement;
}

describe('SimpleTextComponent', () => {
  it('shows each present field under a plain label and skips empty ones', () => {
    const root = render({
      what: 'How people sign in.',
      meaning: 'Joining is easy.',
      why: '  ',
    });
    const labels = [...root.querySelectorAll('dt')].map((el) =>
      el.textContent?.trim(),
    );
    expect(labels).toEqual(['What it is', 'What it means for you']);
    expect(root.textContent).toContain('How people sign in.');
  });

  it('wraps listed terms, including a plural, and keeps the other words', () => {
    const root = render({
      what: 'Your database holds records.',
      meaning: 'Two databases cost more. Avoid vendor lock-in.',
    });
    const buttons = [...root.querySelectorAll('ptah-term-button button')].map(
      (b) => b.textContent?.trim(),
    );
    expect(buttons).toEqual(['database', 'databases', 'vendor lock-in']);
    expect(root.textContent).toContain('holds records.');
  });

  it('never turns text into markup', () => {
    const root = render({
      what: '<img src=x onerror=alert(1)> and <b>database</b>',
      meaning: 'm',
    });
    expect(root.querySelector('img')).toBeNull();
    expect(root.querySelector('b')).toBeNull();
    expect(root.textContent).toContain('<img src=x onerror=alert(1)>');
  });

  it('shows plain text when the glossary is empty', () => {
    const root = render({ what: 'A database.', meaning: 'm' }, []);
    expect(root.querySelector('ptah-term-button')).toBeNull();
  });
});

describe('splitTerms', () => {
  it('does not match inside a longer word', () => {
    expect(splitTerms('databasex and mydatabase', TERMS)).toEqual([
      { kind: 'text', text: 'databasex and mydatabase' },
    ]);
  });
  it('returns nothing for empty text', () => {
    expect(splitTerms('', TERMS)).toEqual([]);
  });
});
