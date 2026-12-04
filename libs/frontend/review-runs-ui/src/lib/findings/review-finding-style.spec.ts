import { FINDING_SEVERITY_STYLE, findingVerificationStyle } from './review-finding-style';

describe('review-finding-style', () => {
  it('maps cross-family verification to a verified label and anything else to the weaker label', () => {
    expect(findingVerificationStyle('cross-family').label).toBe('Cross-family verified');
    expect(findingVerificationStyle('same-family-weaker').label).toBe('Same-family · weaker');
  });
  it('gives every severity a distinct accent', () => {
    const accents = Object.values(FINDING_SEVERITY_STYLE).map(style => style.accent);
    expect(new Set(accents).size).toBe(4);
    expect(FINDING_SEVERITY_STYLE.Critical.accent).toBe('border-l-state-err');
  });
});
