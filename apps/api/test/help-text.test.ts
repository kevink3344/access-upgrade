import { describe, expect, it } from 'vitest';
import { helpHtmlToText, isHelpHtmlEmpty, sanitizeHelpHtml } from '@pe/shared';
import * as serverHelpText from '../src/services/help-text.js';

/**
 * Help text is staff-supplied markup rendered on a public page, so the
 * sanitiser is the security boundary. These assertions are what stops a
 * pasted `<script>` or `javascript:` link reaching a visitor.
 */
describe('sanitizeHelpHtml', () => {
  it('keeps the formatting subset', () => {
    const html = '<p><b>Bold</b> <i>italic</i> <u>under</u></p><ul><li>one</li></ul>';
    expect(sanitizeHelpHtml(html)).toBe(html);
  });

  it('drops a script tag but keeps the text around it', () => {
    expect(sanitizeHelpHtml('before<script>alert(1)</script>after')).toBe(
      'beforealert(1)after',
    );
  });

  it('drops event-handler attributes', () => {
    expect(sanitizeHelpHtml('<b onclick="alert(1)">x</b>')).toBe('<b>x</b>');
  });

  it('drops a javascript: link but keeps the anchor text', () => {
    expect(sanitizeHelpHtml('<a href="javascript:alert(1)">x</a>')).toBe('<a>x</a>');
  });

  it('keeps http, https and mailto links', () => {
    expect(sanitizeHelpHtml('<a href="https://example.test/a?b=1">x</a>')).toBe(
      '<a href="https://example.test/a?b=1">x</a>',
    );
    expect(sanitizeHelpHtml('<a href="mailto:a@b.test">x</a>')).toBe(
      '<a href="mailto:a@b.test">x</a>',
    );
  });

  it('escapes text that looks like markup', () => {
    expect(sanitizeHelpHtml('5 < 6 and 7 > 6')).toBe('5 &lt; 6 and 7 &gt; 6');
  });

  it('treats an unterminated tag as text', () => {
    expect(sanitizeHelpHtml('a < b')).toBe('a &lt; b');
  });

  it('turns a newline the browser left in the markup into a line break', () => {
    expect(sanitizeHelpHtml('one\ntwo')).toBe('one<br>two');
    expect(sanitizeHelpHtml('<div>one</div><div>two</div>')).toBe('<div>one</div><div>two</div>');
  });

  it('does not double-escape an ampersand on a second pass', () => {
    const once = sanitizeHelpHtml('A &amp; B');
    expect(once).toBe('A &amp; B');
    expect(sanitizeHelpHtml(once)).toBe('A &amp; B');
  });

  it('returns an empty string for null and empty input', () => {
    expect(sanitizeHelpHtml(null)).toBe('');
    expect(sanitizeHelpHtml('')).toBe('');
  });
});

describe('helpHtmlToText', () => {
  it('flattens lists to one line per item', () => {
    expect(helpHtmlToText('<ul><li>one</li><li>two</li></ul>')).toBe('one\ntwo\n');
  });

  it('decodes the entities the sanitiser produces', () => {
    expect(helpHtmlToText('5 &lt; 6 &amp; 7 &gt; 6')).toBe('5 < 6 & 7 > 6');
  });

  it('does not double-decode an escaped ampersand', () => {
    expect(helpHtmlToText('&amp;lt;')).toBe('&lt;');
  });

  it('reports markup with no readable text as empty', () => {
    expect(isHelpHtmlEmpty('<p></p>')).toBe(true);
    expect(isHelpHtmlEmpty('<p>x</p>')).toBe(false);
  });
});

/**
 * The API runs compiled JavaScript with no workspace packages installed, so
 * it carries its own copy of the sanitiser. These cases pin the two copies
 * together: if the shared rules change and the server copy is not updated,
 * the API would accept markup the public page rejects.
 */
describe('server help-text copy', () => {
  const samples: Array<string | null | undefined> = [
    null,
    undefined,
    '',
    '<p><b>Bold</b> <i>italic</i> <u>under</u></p><ul><li>one</li></ul>',
    'before<script>alert(1)</script>after',
    '<b onclick="alert(1)">x</b>',
    '<a href="javascript:alert(1)">x</a>',
    '<a href="https://example.test/a?b=1">x</a>',
    '5 < 6 &amp; 7',
    'line one\nline two',
  ];

  it('sanitises identically to the shared module', () => {
    for (const sample of samples) {
      expect(serverHelpText.sanitizeHelpHtml(sample)).toBe(sanitizeHelpHtml(sample));
      expect(serverHelpText.helpHtmlToText(sample)).toBe(helpHtmlToText(sample));
      expect(serverHelpText.isHelpHtmlEmpty(sample)).toBe(isHelpHtmlEmpty(sample));
    }
  });
});
