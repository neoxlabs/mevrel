import { describe, it, expect } from 'vitest';
import { cleanWordText, legacyDocText } from '../legacyDocText';

describe('legacyDocText', () => {
  it('cleans Word binary control codes and strips field instructions', () => {
    const raw = 'Hello\x13 HYPERLINK "https://x" \x14World\x15\rNext\x07Cell';
    expect(cleanWordText(raw)).toBe('HelloWorld\nNext\tCell');
  });

  it('extracts text from RTF disguised as .doc (including Unicode escapes)', () => {
    const rtf = '{\\rtf1\\ansi{\\fonttbl{\\f0 Arial;}}Hello \\u20013?\\u25991?\\par Line 2}';
    const text = legacyDocText(Buffer.from(rtf, 'latin1'));
    expect(text).toContain('Hello 中文');
    expect(text).toContain('Line 2');
  });

  it('extracts text from HTML disguised as .doc', () => {
    const html = '<!DOCTYPE html><html><head><title>T</title><style>p{color:red}</style></head><body><h1>标题</h1><p>正文内容</p></body></html>';
    const text = legacyDocText(Buffer.from(html, 'utf8'));
    expect(text).toContain('标题');
    expect(text).toContain('正文内容');
    expect(text).not.toContain('color:red');
  });

  it('returns null for unknown binary content', () => {
    expect(legacyDocText(Buffer.from([1, 2, 3, 4, 5, 6, 7, 8]))).toBeNull();
  });
});
