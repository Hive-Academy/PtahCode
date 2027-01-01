import { createPlanFileBook } from './plan-file';

describe('createPlanFileBook', () => {
  it('returns the same record for a session on every turn', () => {
    const book = createPlanFileBook();
    book.of('s1').add('/plans/a.md');
    expect(book.of('s1').has('/plans/a.md')).toBe(true);
    expect(book.of('s2').has('/plans/a.md')).toBe(false);
  });

  it('keeps the newest sessions only', () => {
    const book = createPlanFileBook(2);
    book.of('s1').add('/plans/a.md');
    book.of('s2').add('/plans/b.md');
    book.of('s1'); // s2 is now the oldest
    book.of('s3');
    expect(book.of('s1').has('/plans/a.md')).toBe(true);
    expect(book.of('s2').has('/plans/b.md')).toBe(false);
  });
});
