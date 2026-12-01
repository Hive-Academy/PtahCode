import {
  decodeBase64,
  HTML_PREVIEW_CSP,
  withHtmlPreviewCsp,
} from './display-file-decode';

describe('decodeBase64', () => {
  const bytes = [0, 1, 127, 128, 254, 255];
  const base64 = btoa(String.fromCharCode(...bytes));

  it('decodes with the loop fallback when no native decoder exists', () => {
    expect(Array.from(decodeBase64(base64, null))).toEqual(bytes);
  });

  it('uses the native decoder when it exists', () => {
    const native = jest.fn((value: string) => {
      expect(value).toBe(base64);
      return new Uint8Array([9]);
    });
    expect(Array.from(decodeBase64(base64, native))).toEqual([9]);
    expect(native).toHaveBeenCalledTimes(1);
  });

  it('decodes an empty payload', () => {
    expect(decodeBase64('', null)).toHaveLength(0);
  });
});

describe('withHtmlPreviewCsp', () => {
  it('puts a CSP that blocks network loads before the document', () => {
    const html = withHtmlPreviewCsp('<img src="https://tracker.example/p.gif">');
    expect(
      html.startsWith(
        `<meta http-equiv="Content-Security-Policy" content="${HTML_PREVIEW_CSP}">`,
      ),
    ).toBe(true);
    expect(html.endsWith('<img src="https://tracker.example/p.gif">')).toBe(true);
    expect(HTML_PREVIEW_CSP).toContain("default-src 'none'");
    expect(HTML_PREVIEW_CSP).not.toMatch(/https?:|\*/);
  });

  it.each([
    ['<!DOCTYPE html><html><body>x</body></html>', '<!DOCTYPE html>'],
    ['  \n<!doctype html>\n<p>x</p>', '  \n<!doctype html>'],
    ['﻿<!DocType html><p>x</p>', '﻿<!DocType html>'],
  ])('keeps a leading doctype first and puts the CSP right after it: %j', (source, doctype) => {
    const meta = `<meta http-equiv="Content-Security-Policy" content="${HTML_PREVIEW_CSP}">`;
    expect(withHtmlPreviewCsp(source)).toBe(`${doctype}${meta}${source.slice(doctype.length)}`);
  });

  it('does not treat a doctype after non-HTML whitespace (NBSP) as leading', () => {
    const html = withHtmlPreviewCsp(' <!doctype html><p>x</p>');
    expect(html.startsWith('<meta http-equiv="Content-Security-Policy"')).toBe(true);
  });

  it('does not treat a doctype after other content as leading', () => {
    const html = withHtmlPreviewCsp('<p>a</p><!doctype html>');
    expect(html.startsWith('<meta http-equiv="Content-Security-Policy"')).toBe(true);
  });
});
