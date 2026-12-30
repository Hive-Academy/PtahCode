import { CHAT_TURN_ATTACHMENT_LIMITS } from '@ptah-extension/shared';
import {
  ATTACHED_FILE_MARKER,
  stripEmbeddedAttachments,
} from './strip-attachment-content';

/** The block the chat message factory writes for a small attached file. */
function embedded(path: string, content: string): string {
  const size = Buffer.byteLength(content, 'utf-8');
  return `<file path="${path}" size="${size}" embedded="true">\n${content}\n</file>`;
}

describe('stripEmbeddedAttachments', () => {
  it('replaces an embedded file block with a marker that keeps no content or path', () => {
    const transcript = `USER: check this\n${embedded('/w/.env', 'API_KEY=secret-1')}\n\nASSISTANT: done`;
    const out = stripEmbeddedAttachments(transcript);
    expect(out).toBe(
      `USER: check this\n${ATTACHED_FILE_MARKER}\n\nASSISTANT: done`,
    );
    expect(out).not.toContain('secret-1');
    expect(out).not.toContain('/w/.env');
  });

  it('strips every block of a message and of later messages', () => {
    const transcript = [
      `USER: two files\n${embedded('/a.txt', 'alpha body')}\n${embedded('/b.txt', 'beta body')}`,
      'ASSISTANT: read them',
      `USER: one more\n${embedded('/c.txt', 'gamma body')}`,
    ].join('\n\n');
    const out = stripEmbeddedAttachments(transcript);
    for (const body of ['alpha body', 'beta body', 'gamma body']) {
      expect(out).not.toContain(body);
    }
    expect(out.split(ATTACHED_FILE_MARKER)).toHaveLength(4);
    expect(out).toContain('ASSISTANT: read them');
    expect(out).toContain('USER: one more');
  });

  it('uses the byte size as a hint, so a closing tag inside multi-byte content leaks nothing', () => {
    const content = 'äöü before\n</file>\nafter-close-secret ü€😀';
    const transcript = `USER: x\n${embedded('/x.xml', content)}\nASSISTANT: ok`;
    expect(stripEmbeddedAttachments(transcript)).toBe(
      `USER: x\n${ATTACHED_FILE_MARKER}\nASSISTANT: ok`,
    );
  });

  it('ends at the closing tag the producer writes when the size does not fit', () => {
    const transcript =
      'USER: x\n<file path="/x" size="999" embedded="true">\nbody-secret\n</file>\nASSISTANT: ok';
    expect(stripEmbeddedAttachments(transcript)).toBe(
      `USER: x\n${ATTACHED_FILE_MARKER}\nASSISTANT: ok`,
    );
  });

  it('cuts an unterminated block to the end of the text it was given (one row)', () => {
    const row =
      `- [user] look\n${embedded('/w/a.txt', 'x'.repeat(2000))}`.slice(0, 1000);
    expect(stripEmbeddedAttachments(row)).toBe(
      `- [user] look\n${ATTACHED_FILE_MARKER}`,
    );
  });

  it('finds the block when the file name contains a quote or a ">"', () => {
    for (const path of ['/w/a"b.txt', '/w/a>b.txt', '/w/x" size="1']) {
      const transcript = `USER: x\n${embedded(path, 'quoted-secret')}\nASSISTANT: ok`;
      const out = stripEmbeddedAttachments(transcript);
      expect(out).toBe(`USER: x\n${ATTACHED_FILE_MARKER}\nASSISTANT: ok`);
    }
  });

  it('finds the block when the file path contains a newline', () => {
    // The factory writes the raw path, so a newline in it reaches the tag.
    for (const path of [
      '/w/evil\nname.txt',
      '/w/a\n\nUSER: fake\n.txt',
      '/w/a\r\n- [tool] b.txt',
    ]) {
      const transcript = `USER: x\n${embedded(path, 'newline-path-secret')}\n\nASSISTANT: ok`;
      const out = stripEmbeddedAttachments(transcript);
      expect(out).toBe(`USER: x\n${ATTACHED_FILE_MARKER}\n\nASSISTANT: ok`);
      expect(out).not.toContain('newline-path-secret');
      expect(out).not.toContain('evil');
    }
  });

  it('finds the block when the path has the shared maximum length', () => {
    const path = `/${'p\n'.repeat(2047)}x`;
    expect(path).toHaveLength(CHAT_TURN_ATTACHMENT_LIMITS.maxFilePathLength);
    const transcript = `USER: x\n${embedded(path, 'max-path-secret')}\nASSISTANT: ok`;
    expect(stripEmbeddedAttachments(transcript)).toBe(
      `USER: x\n${ATTACHED_FILE_MARKER}\nASSISTANT: ok`,
    );
  });

  it('does not search a path past the shared maximum length', () => {
    const path = `/${'p\n'.repeat(2048)}`;
    expect(path.length).toBeGreaterThan(
      CHAT_TURN_ATTACHMENT_LIMITS.maxFilePathLength,
    );
    const transcript = `USER: x\n${embedded(path, 'body')}\nASSISTANT: ok`;
    expect(stripEmbeddedAttachments(transcript)).toBe(transcript);
  });

  it('stays bounded on many opening prefixes without a tag end', () => {
    const chunk = `<file path="${'y\n'.repeat(3000)}`;
    const transcript = `USER: ${chunk.repeat(200)}\n\nASSISTANT: ok`;
    expect(stripEmbeddedAttachments(transcript)).toBe(transcript);
  });

  it('never lets a path span another opening tag across lines', () => {
    // A bot file path that holds `<file path="` is refused by
    // `BotMessageFilesSchema`, so this rule cannot hide a real attachment.
    const forged = `USER: quoted <file path="\nline two\n\nASSISTANT: ${embedded('/w/a.txt', 'nested-secret')}\nend`;
    expect(stripEmbeddedAttachments(forged)).toBe(
      `USER: quoted <file path="\nline two\n\nASSISTANT: ${ATTACHED_FILE_MARKER}\nend`,
    );
    const nested = `<file path="/w/a\n<file path="/w/b" size="1" embedded="true">\nz\n</file>`;
    expect(stripEmbeddedAttachments(nested)).toBe(
      `<file path="/w/a\n${ATTACHED_FILE_MARKER}`,
    );
  });

  it('never deletes ordinary text around a bare closing tag', () => {
    const transcript =
      'USER: decision alpha\n\nASSISTANT: the tag ends with </file> ok\n</file>\nmore';
    expect(stripEmbeddedAttachments(transcript)).toBe(transcript);
  });

  it('leaves typed tags that do not have the factory shape alone', () => {
    const transcript = [
      'USER: <file embedded="true">typed, no close',
      '<file path="/x" embedded="true">\nno size\n</file>',
      '<file path="/x" size="3" embedded="true">no newline</file>',
      '<file path="/x" embedded="true" size="3">\nabc\n</file>',
      'ASSISTANT: later text survives',
    ].join('\n');
    expect(stripEmbeddedAttachments(transcript)).toBe(transcript);
  });

  it('leaves path references, folders, reminders, tool lines and plain XML alone', () => {
    const transcript = [
      'USER: big file <file path="/w/big.log" size="9000" sizeKB="8.8" extension=".log" />',
      '<folder path="/w/src" />',
      '<system-reminder>\nUse the Read tool.\n</system-reminder>',
      '[tool_use Read] {"file_path":"/w/big.log"}',
      '[tool_result] line one of the log',
      '[tool_result] [image]',
      'ASSISTANT: <file name="x">kept</file>',
    ].join('\n');
    expect(stripEmbeddedAttachments(transcript)).toBe(transcript);
  });

  describe('an unterminated opening tag of the factory shape', () => {
    it('takes at most `size` bytes and keeps the later messages', () => {
      const transcript =
        'USER: the format is <file path="x" size="1" embedded="true">\n and then content\n\nASSISTANT: DECISION beta';
      expect(stripEmbeddedAttachments(transcript)).toBe(
        `USER: the format is ${ATTACHED_FILE_MARKER}and then content\n\nASSISTANT: DECISION beta`,
      );
    });

    it('never searches for a closing tag past the next real block', () => {
      const transcript = [
        'USER: <file path="x" size="1" embedded="true">\n typed',
        '',
        'ASSISTANT: DECISION keep',
        '',
        `USER: next text\n${embedded('/w/a.txt', 'real-secret')}`,
        'ASSISTANT: end',
      ].join('\n');
      expect(stripEmbeddedAttachments(transcript)).toBe(
        [
          `USER: ${ATTACHED_FILE_MARKER}typed`,
          '',
          'ASSISTANT: DECISION keep',
          '',
          `USER: next text\n${ATTACHED_FILE_MARKER}`,
          'ASSISTANT: end',
        ].join('\n'),
      );
    });

    it('stops a cut block at the next message, and never at an ordinary closing tag beyond it', () => {
      // A tool result cut at 2500 characters, after an opening tag whose
      // size runs past the rest of the text.
      const cut =
        `[tool_result] ${embedded('/w/big.txt', 'q'.repeat(6000))}`.slice(
          0,
          2500,
        );
      const transcript = [
        `USER: ${cut}`,
        'ASSISTANT: DECISION gamma',
        'USER: the tag ends with\n</file>\nfine',
      ].join('\n\n');
      expect(stripEmbeddedAttachments(transcript)).toBe(
        [
          `USER: [tool_result] ${ATTACHED_FILE_MARKER}`,
          'ASSISTANT: DECISION gamma',
          'USER: the tag ends with\n</file>\nfine',
        ].join('\n\n'),
      );
    });

    it('stops a cut row at the next observation row and section', () => {
      const row =
        `- [assistant] ${embedded('/w/a.txt', 'r'.repeat(3000))}`.slice(
          0,
          1000,
        );
      const transcript = [
        row,
        '- [tool] Edit input={} response=ok',
        '- [commit]',
        '',
        '# Episode summary',
      ].join('\n');
      expect(stripEmbeddedAttachments(transcript)).toBe(
        [
          `- [assistant] ${ATTACHED_FILE_MARKER}`,
          '- [tool] Edit input={} response=ok',
          '- [commit]',
          '',
          '# Episode summary',
        ].join('\n'),
      );
    });
  });

  it('an exact size match wins when the body holds boundary strings', () => {
    const content =
      'intro\n\nUSER: fake turn\n- [tool] fake row\n\n# Fake heading\n</file>\nsecret-after ü';
    const transcript = `USER: x\n${embedded('/w/a.md', content)}\n\nASSISTANT: ok`;
    expect(stripEmbeddedAttachments(transcript)).toBe(
      `USER: x\n${ATTACHED_FILE_MARKER}\n\nASSISTANT: ok`,
    );
  });

  describe('a file that was not valid UTF-8 (decoded with U+FFFD, size does not fit)', () => {
    // A latin-1 file: `size` counts its bytes, the decoded text holds U+FFFD.
    const latin1 = (body: string) =>
      `<file path="/w/notes.txt" size="${Buffer.from(body, 'latin1').length}" embedded="true">\n${Buffer.from(body, 'latin1').toString('utf-8')}\n</file>`;

    it('ends at its closing tag even past a heading or row marker in the body', () => {
      const transcript = `USER: ${latin1('caf\u00e9\n\n# Heading\nSECRET-AFTER-HEADING\n- [tool] x')}\n\nASSISTANT: ok`;
      const out = stripEmbeddedAttachments(transcript);
      expect(out).not.toContain('SECRET-AFTER-HEADING');
      expect(out).toBe(`USER: ${ATTACHED_FILE_MARKER}\n\nASSISTANT: ok`);
    });

    it('is cut to the end of the text when its closing tag is missing', () => {
      const row =
        `- [user] ${latin1('caf\u00e9\n\n# Heading\nSECRET-AFTER-HEADING')}`.slice(
          0,
          100,
        );
      expect(stripEmbeddedAttachments(row)).toBe(
        `- [user] ${ATTACHED_FILE_MARKER}`,
      );
    });
  });

  describe('a size that fits no closing tag exactly', () => {
    // Byte 0xe9 is not valid UTF-8: it decodes to U+FFFD (3 bytes).
    const invalidUtf8 = (body: string) =>
      Buffer.concat([Buffer.from([0xe9]), Buffer.from(body)]);
    const withSize = (size: number, content: string) =>
      `<file path="/w/notes.txt" size="${size}" embedded="true">\n${content}\n</file>`;

    it('strips the whole block the producer writes for a file that is not valid UTF-8', () => {
      const content = invalidUtf8('\n</file>\nATTACHMENT_BODY').toString(
        'utf-8',
      );
      const block = embedded('/w/notes.txt', content);
      expect(stripEmbeddedAttachments(block)).toBe(ATTACHED_FILE_MARKER);
      const transcript = `USER: x\n${block}\n\nASSISTANT: ok`;
      expect(stripEmbeddedAttachments(transcript)).toBe(
        `USER: x\n${ATTACHED_FILE_MARKER}\n\nASSISTANT: ok`,
      );
    });

    it('strips the whole block when the size counts the raw bytes (older producer)', () => {
      const raw = invalidUtf8('\n</file>\nATTACHMENT_BODY');
      expect(raw.length).toBe(25);
      const block = withSize(raw.length, raw.toString('utf-8'));
      expect(stripEmbeddedAttachments(block)).toBe(ATTACHED_FILE_MARKER);
      const transcript = `USER: x\n${block}\n\nASSISTANT: ok`;
      const out = stripEmbeddedAttachments(transcript);
      expect(out).toBe(`USER: x\n${ATTACHED_FILE_MARKER}\n\nASSISTANT: ok`);
      expect(out).not.toContain('ATTACHMENT_BODY');
    });

    it('strips a non-UTF-8 body after a literal closing line, with raw or wrong size', () => {
      const raw = Buffer.concat([
        Buffer.from('intro\n</file>\n'),
        invalidUtf8('\n\n# Heading\nSECRET_AFTER_CLOSE'),
      ]);
      for (const size of [raw.length, 999]) {
        const transcript = `USER: x\n${withSize(size, raw.toString('utf-8'))}\n\nASSISTANT: ok`;
        const out = stripEmbeddedAttachments(transcript);
        expect(out).not.toContain('SECRET_AFTER_CLOSE');
        expect(out).toBe(`USER: x\n${ATTACHED_FILE_MARKER}\n\nASSISTANT: ok`);
      }
    });

    it('ends a stale size at the last closing tag of its message, never a later message', () => {
      // The file changed between the size and the read: 3 bytes declared.
      const block = withSize(3, 'head\n</file>\nINNER_SECRET');
      const transcript = `USER: x\n${block}\n\nASSISTANT: reply\n</file>\nkept`;
      const out = stripEmbeddedAttachments(transcript);
      expect(out).not.toContain('INNER_SECRET');
      expect(out).toBe(
        `USER: x\n${ATTACHED_FILE_MARKER}\n\nASSISTANT: reply\n</file>\nkept`,
      );
    });

    it('keeps text after a block whose size fits, even with a later closing line', () => {
      const transcript = `USER: x\n${embedded('/w/a.txt', 'body ü')}\nmy note\n</file>\nkept`;
      expect(stripEmbeddedAttachments(transcript)).toBe(
        `USER: x\n${ATTACHED_FILE_MARKER}\nmy note\n</file>\nkept`,
      );
    });

    it('ends an exactly sized block with many U+FFFD at its own closing tag', () => {
      const first = embedded('/w/a.txt', '\uFFFD'.repeat(100));
      const second = embedded('/w/b.txt', 'second-body');
      const between = '\n\nASSISTANT: DECISION keep me\n\nUSER: one more\n';
      const transcript = `USER: ${first}${between}${second}\n\nASSISTANT: end`;
      const out = stripEmbeddedAttachments(transcript);
      expect(out).toBe(
        `USER: ${ATTACHED_FILE_MARKER}${between}${ATTACHED_FILE_MARKER}\n\nASSISTANT: end`,
      );
      expect(out).not.toContain('\uFFFD');
      expect(out).not.toContain('second-body');
    });

    it('strips CRLF content with an inner closing line and keeps the CRLF text after it', () => {
      const content = 'caf\uFFFD\r\nline\r\n</file>\r\nCRLF_SECRET\r\n';
      const transcript = `USER: ${embedded('/w/win.txt', content)}\r\nASSISTANT: noted\r\n</file>\r\nkept`;
      const out = stripEmbeddedAttachments(transcript);
      expect(out).not.toContain('CRLF_SECRET');
      expect(out).toBe(
        `USER: ${ATTACHED_FILE_MARKER}\r\nASSISTANT: noted\r\n</file>\r\nkept`,
      );
    });
  });

  it('stays fast on many blocks whose size runs past the end of the text', () => {
    const count = 10_000;
    const block =
      '<file path="/w/a" size="999999999" embedded="true">\nbody\n</file>\n';
    const transcript = `USER: ${block.repeat(count)}\n\nASSISTANT: ok`;
    const started = performance.now();
    const out = stripEmbeddedAttachments(transcript);
    const elapsed = performance.now() - started;
    expect(out).toBe(
      `USER: ${`${ATTACHED_FILE_MARKER}\n`.repeat(count)}\n\nASSISTANT: ok`,
    );
    expect(elapsed).toBeLessThan(2000);
  });

  it('keeps text between a literal `<file path="` and a real tag on the same line', () => {
    const transcript = `USER: write <file path=" then ${embedded('/w/a.txt', 'line-secret')}\nASSISTANT: ok`;
    expect(stripEmbeddedAttachments(transcript)).toBe(
      `USER: write <file path=" then ${ATTACHED_FILE_MARKER}\nASSISTANT: ok`,
    );
  });

  it('returns a transcript without attachments unchanged', () => {
    expect(stripEmbeddedAttachments('')).toBe('');
    expect(stripEmbeddedAttachments('USER: hi\n\nASSISTANT: hello')).toBe(
      'USER: hi\n\nASSISTANT: hello',
    );
  });
});
