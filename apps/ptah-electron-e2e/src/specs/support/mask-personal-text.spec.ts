import { JSDOM } from 'jsdom';
import { test, expect } from '@playwright/test';
import { maskPersonalTextInPage } from '../../support/mask-personal-text';

/** Runs the in-page masker against a real DOM, with no browser process. */
function maskIn(
  html: string,
  secret: string,
  prepare: (doc: Document) => void = () => undefined,
): Document {
  const { window } = new JSDOM(`<body>${html}</body>`);
  prepare(window.document);
  const globals = globalThis as unknown as Record<string, unknown>;
  const keys = [
    'document',
    'NodeFilter',
    'HTMLInputElement',
    'HTMLTextAreaElement',
  ] as const;
  const saved = keys.map((key) => [key, globals[key]] as const);
  for (const key of keys) globals[key] = window[key];
  try {
    maskPersonalTextInPage(secret);
  } finally {
    for (const [key, value] of saved) globals[key] = value;
  }
  return window.document;
}

test('masks a user name that holds regular-expression characters', () => {
  const doc = maskIn(
    '<p>/home/a.b+(c)\\d/project and A.B+(C)\\D</p>',
    'a.b+(c)\\d',
  );
  expect(doc.body.textContent).toBe('/home/user/project and user');
});

test('does not let a dot match another character', () => {
  const doc = maskIn('<p>axb</p>', 'a.b');
  expect(doc.body.textContent).toBe('axb');
});

test('masks text without regard to case, every occurrence', () => {
  const doc = maskIn('<p>Abdo and ABDO and abdo</p>', 'abdo');
  expect(doc.body.textContent).toBe('user and user and user');
});

test('masks input values, textarea values and the named attributes', () => {
  const doc = maskIn(
    `<input id="i" value="/home/abdo/app" placeholder="abdo's folder">
     <textarea id="t">abdo</textarea>
     <button id="b" title="Open /Users/abdo" aria-label="abdo menu">x</button>`,
    'abdo',
  );
  const input = doc.getElementById('i') as HTMLInputElement;
  expect(input.value).toBe('/home/user/app');
  expect(input.getAttribute('placeholder')).toBe("user's folder");
  expect((doc.getElementById('t') as HTMLTextAreaElement).value).toBe('user');
  const button = doc.getElementById('b');
  expect(button?.getAttribute('title')).toBe('Open /Users/user');
  expect(button?.getAttribute('aria-label')).toBe('user menu');
});

test('masks a value set after load, which has no attribute', () => {
  const doc = maskIn('<input id="i">', 'abdo', (page) => {
    (page.getElementById('i') as HTMLInputElement).value =
      'C:\\Users\\abdo\\code';
  });
  expect((doc.getElementById('i') as HTMLInputElement).value).toBe(
    'C:\\Users\\user\\code',
  );
});

test('leaves the page alone for an empty name', () => {
  const doc = maskIn('<p>abdo</p>', '');
  expect(doc.body.textContent).toBe('abdo');
});
